# Field Tracker — контроль линейных сотрудников

Читай этот файл в начале каждой сессии.
Полное ТЗ — `docs/SPEC.md`. Ход работ — `docs/PROGRESS.md`. Отступления от правил — `docs/DECISIONS.md`. Порядок задач — `docs/PROMPTS.md`.

## Продукт

Android-приложение для полевых сотрудников, веб-панель супервайзера и бэкенд на Supabase.
Смена начинается так: селфи → проверка геозоны → старт. Во время смены приложение передаёт трек. Смена завершается селфи. Лицо сверяется с эталоном.
По итогам считаются табель, опоздания и нарушения.

## Текущий этап: MVP-0

Работающий контур на Android на ТЕСТОВЫХ данных. Уровень проверки лица — 2 (сверка с эталоном, без liveness).
Сейчас НЕ делаем: iOS, Google Play, liveness/антиспуфинг, Sentry, 1С, казахский язык, мультиорганизацию.

## Стек

| Часть | Технологии |
|---|---|
| `supabase/` | Postgres + PostGIS, миграции Supabase CLI, RLS, RPC на plpgsql, Storage (приватные бакеты), Edge Functions (TypeScript/Deno) |
| `mobile/` | Expo (React Native, TypeScript, expo-router), development build через EAS (Expo Go не используем). Трек — `react-native-traccar-client-sdk`. Разовая точка и проверка подмены GPS — `expo-location`. Селфи — `expo-camera` + `expo-image-manipulator` |
| `web/` | Vite + React + TypeScript, react-router, react-leaflet, @geoman-io/leaflet-geoman-free, supabase-js |
| `infra/` | docker-compose для VPS: CompreFace (сверка лиц) + Caddy (HTTPS) |
| `n8n/` | JSON-воркфлоу: регламентные задачи и Telegram-алерты |
| `tests/` | vitest: бизнес-логика БД и Edge Functions |

Смена стека — только с моего «ок» и с записью в `docs/DECISIONS.md`.

## Архитектурные правила

1. Мобилка и веб ходят в Supabase через RPC + RLS. Исключения — две Edge Functions: `ingest` (приём трека) и `verify-face` (сверка лица). n8n НЕ принимает GPS-точки.
2. **Трек:** Traccar SDK шлёт каждую точку отдельным POST (form-urlencoded, протокол OsmAnd) в Edge Function `ingest`. Очередь, повторы и выживание после перезагрузки обеспечивает SDK. Своей очереди точек в мобилке нет.
3. **Авторизация трека.** SDK не умеет передавать заголовки, поэтому сотрудник опознаётся по параметру `id` = `device_token`. Это случайная строка из 32+ символов, привязанная к паре «сотрудник + устройство»; её выдаёт `register_device` при входе. Вход с нового устройства отзывает старый токен. В config.toml `verify_jwt = false` стоит только у `ingest` и у `cleanup-selfies`; вторую защищает заголовок `x-cron-secret`. У остальных функций JWT проверяется.
4. **Точка → смена:** `ingest` находит сотрудника по токену, а смену — по `recorded_at` (окно смены). Поэтому точки, дошедшие после завершения смены, попадают в правильную смену.
5. Начало и конец смены — серверное `now()`. Время устройства используется только как `recorded_at` точек; расхождение часов при старте пишется в смену.
6. Начать смену можно только онлайн, с селфи и в геозоне.
7. Бизнес-логика живёт в БД (plpgsql), UI тонкий. Чистые функции расчёта (опоздание, ранний уход, отработано, статус лица) вынесены отдельно и покрыты тестами.
8. В БД время хранится как `timestamptz` (UTC). Табель и отображение — в `Asia/Almaty` (UTC+5). Смена относится к дате `started_at` по Asia/Almaty.
9. Трекинг в мобилке спрятан за интерфейсом `LocationProvider` (`mobile/src/location/`): `start()`, `stop()`, `isRunning()`. Основная реализация — Traccar SDK, запасная — expo-location (см. «Запасной план»).
10. **Лицо:** селфи только с камеры. Сжимается до ~640 px JPEG и загружается в приватный бакет `selfies`. Затем `verify-face` сверяет его с утверждённым эталоном через CompreFace и пишет результат в `face_checks`. В MVP-0 несовпадение лица не блокирует смену, а ставит флаг и шлёт алерт (режим `flag` из SPEC §3).

## Безопасность

- RLS включён на всех таблицах. worker читает только своё и пишет только через RPC. supervisor/admin читают всё, admin управляет справочниками.
- В каждой SECURITY DEFINER функции: `set search_path = public, extensions` и проверка `auth.uid()` внутри.
- `service_role`, ключ CompreFace и токен Telegram — только в секретах Edge Functions и n8n. Никогда в `mobile/` и `web/`.
- CompreFace доступен только по HTTPS и с API-ключом. Его админка закрыта от интернета (доступ по SSH-туннелю).
- Фото лиц — это биометрия. Бакеты приватные, доступ через короткие signed URL, сроки хранения по SPEC §3. Без отдельного согласия на биометрию селфи не принимаются.
- Секреты — только в `.env*` (они в .gitignore). В репозитории лежит `.env.example`.
- В логах и уведомлениях — без PIN, токенов, фото и лишних персональных данных. `device_token` в логах — только последние 4 символа.
- MVP-0 работает на облачном Supabase ТОЛЬКО с тестовыми данными: фото — только свои и коллег-тестировщиков с их согласия. Реальные сотрудники — после переезда на self-hosted в РК.

## Ловушки

**Traccar SDK (проверено по исходникам v1.1.1)**
- **Ошибка `ingest` блокирует очередь навсегда.** SDK держит FIFO-очередь и повторяет первую точку, пока не получит 2xx (бэкофф от 5 с до 5 мин); всё, что за ней, стоит. Поэтому `ingest` отвечает **200 на любой окончательный отказ** (чужой или отозванный токен, точка вне смены, дубль, мусор) и пишет причину в `ingest_rejects`. 5xx — только при временной ошибке БД.
- Поля запроса: `id`, `lat`, `lon`, `timestamp` (**секунды** epoch), `accuracy` (м), `altitude`, `speed` (**узлы**: м/с = узлы / 1,94384), `bearing`, `batt` (%), `charge` (true/false), `alarm`.
- **Heartbeat приходит без `lat`/`lon`.** Это сигнал «телефон жив». Он обновляет `shifts.last_seen_at`, но точкой трека не становится.
- **Флага подмены GPS SDK не передаёт.** Подмену ловим так: `mocked` из expo-location при старте, при конце смены и при каждом возврате приложения на экран, плюс серверная проверка скачков (SPEC §7).
- `deviceId` подставляется в момент отправки, а не в момент записи точки. Поэтому токен привязан к устройству, а не к смене.
- После перезагрузки SDK сам возобновляет трекинг (BootReceiver), если он был включён. Поэтому `stop()` обязателен при завершении смены и при выходе из аккаунта.
- `init()` идемпотентен: повторный вызов конфиг не меняет. Для изменения используй `setConfig()`.
- `start()` сам запрашивает разрешения: геолокацию, **фоновую геолокацию («Разрешить всегда»)**, распознавание активности, уведомления. Наш онбординг объясняет и запрашивает их заранее, чтобы `start()` не упал на отказе.
- Пакет — классический NativeModule без Expo config plugin. Для сборки нужен флаг Kotlin `-Xskip-metadata-version-check` в `android/build.gradle`. Добавляем его своим config plugin `mobile/plugins/with-traccar.js` через `withProjectBuildGradle`. Папку `android/` руками не правим: её перезаписывает prebuild.
- Параметры трека (SPEC §3): `accuracy: 'HIGH'`, `intervalSeconds: 30`, `distanceMeters: 50`, `stopDetection: false` (GPS не засыпает, точки идут, даже когда сотрудник стоит), `heartbeatIntervalSeconds: 300`, `wakeLock: true`, `buffer: true`, текст уведомления «Смена идёт».

**Запасной план.** Если Traccar SDK не собирается с текущим Expo SDK за полдня или теряет трек на пилоте — реализуй `LocationProvider` на expo-location + expo-task-manager. Точки при этом идут в тот же `ingest` тем же форматом. Ловушки этого варианта: `TaskManager.defineTask` объявляется в глобальной области модуля, импортированного из точки входа; своя SQLite-очередь удаляет точку только после 2xx; `distanceInterval = 0`. Решение запиши в DECISIONS.md.

**Остальное**
- Селфи — только `CameraView` из expo-camera (фронтальная камера). Никакого image picker и галереи.
- Любое изменение нативного конфига (app.config, разрешения, нативные пакеты, config plugins) требует новой dev-сборки. Всегда говори мне об этом явно.
- PostGIS в Supabase живёт в схеме `extensions`. Используем `geography(Point|Polygon, 4326)`, расстояния в метрах считаем через `ST_Distance` / `ST_DWithin` по geography.
- `current_role` — зарезервированное слово SQL. Хелпер роли называется `app_role()`.
- CompreFace (сервис Verification): `POST /api/v1/verification/verify`, multipart, заголовок `x-api-key`. В `source_image` кладём эталон, в `target_image` — селфи. Число элементов в `result[0].face_matches` равно числу лиц на селфи, сходство лежит в `face_matches[i].similarity` (0..1). Нет лица на фото — ответ с ошибкой, это статус `no_face`. CompreFace требует x86 с AVX.
- n8n подключается к Supabase через Session pooler (IPv4) отдельной ролью `n8n_service` с минимальными правами.

## Правила работы

1. Перед кодом — короткий план: файлы, шаги, риски. Жди «ок».
2. Одна задача за раз. Не трогай модули вне задачи без спроса.
3. Пакеты ставь через `npx expo install` (mobile) и `npm install` (остальное). Версии не выдумывай, при сомнении сверяйся с документацией и исходниками пакета в node_modules.
4. Если в SPEC не хватает данных — спроси, не угадывай.
5. После задачи: tsc и тесты зелёные → обнови `docs/PROGRESS.md` (сделано / как проверить / дальше / проблемы) → коммит на русском вида `<область>: что сделано`.
6. Если отступил от этого файла — сделай запись в `docs/DECISIONS.md` (дата, решение, причина).
7. Интерфейсы — на русском. Код, идентификаторы и комментарии в коде — на английском.

## Структура

```
field-tracker/
  AGENTS.md
  docs/       SPEC.md, PROMPTS.md, PROGRESS.md, DECISIONS.md, TESTING.md
  supabase/   config.toml, migrations/, functions/ (ingest, verify-face, create-employee, reset-pin, cleanup-selfies)
  mobile/     Expo-приложение, plugins/with-traccar.js
  web/        веб-панель
  infra/      docker-compose CompreFace + Caddy, инструкция по VPS
  n8n/        воркфлоу JSON и скрипт их сборки
  scripts/    сид, симулятор устройства (GPX → ingest)
  tests/      db/, functions/
```

## Команды

```bash
npm test                      # БД + функции + n8n на локальном Postgres 16 + PostGIS (docs/TESTING.md)
npm run typecheck             # корневые скрипты и тесты
npm run deploy                # link → db push → секреты → 5 Edge Functions (--use-api); `deploy functions` — только функции
npm run e2e                   # сквозная проверка задеплоенного проекта (удаляет за собой)
npm run seed -- --lat .. --lng ..     # тестовые учётки и зоны → .env.local
npm run demo -- --lat .. --lng ..     # демо-данные; npm run demo:clean
npm run simulate -- --gpx tests/fixtures/gpx/walk-with-exit.gpx --login 1001:<PIN> --consent --end
npm run n8n:build             # пересобрать n8n/*.json
cd web && npm run dev | npm run build | npm run typecheck
cd mobile && npm run typecheck && npm test && npm run prebuild
cd mobile && npx eas-cli build -p android --profile development
```
