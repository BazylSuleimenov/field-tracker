# Плейбук MVP-0: 8 рабочих дней + 2 дня буфера

**Результат:** рабочий контур на Android на тестовых данных.
- Вход с привязкой к устройству.
- Селфи и сверка лица на старте и в конце смены.
- Старт только в зоне.
- Трек через Traccar SDK: работает при заблокированном экране, переживает авиарежим и перезагрузку.
- Веб-панель: карта, трек, смены с фото, табель.
- Алерты в Telegram.

Это ещё не пилот: реальных сотрудников подключаем после переезда на сервер в РК (раздел «После MVP-0»).
Темп рассчитан на полный рабочий день. Если день растянулся на полтора, это нормально. Буфер на дни 9–10 заложен под это.

| День | Результат | Задачи |
|---|---|---|
| 0 | Аккаунты, VPS, телефон | подготовка |
| 1 | БД: схема, RLS, RPC, тесты | 1.1–1.3 |
| 2 | Приём трека (`ingest`) + приложение на телефоне, SDK шлёт точки | 2.1–2.2 |
| 3 | Смена в зоне + фоновый трек + онбординг, полевой тест | 3.1–3.2 |
| 4 | Сервер сверки лиц на VPS + `verify-face` | 4.1–4.2 |
| 5 | Селфи в приложении + веб: карта и трек | 5.1–5.2 |
| 6 | Веб: смены с фото, табель, зоны, сотрудники, эталоны | 6.1–6.2 |
| 7 | n8n-алерты, ревью вторым агентом, исправления | 7.1–7.3 |
| 8 | Сквозная проверка, документация, демо | 8.1 |
| 9–10 | Буфер: исправления после полевого теста, калибровка порога лица, замер батареи | — |

---

## Как работать

**Где что запускается**

| Метка | Где | Как |
|---|---|---|
| [CC] | Claude Code | терминал (или Claude Code в десктоп-приложении) в папке `field-tracker` |
| [ТЫ] | руками | терминал, браузер, телефон |
| [VPS] | твой сервер в РК | по SSH, по инструкции из `infra/README.md` |
| [N8N] | твой n8n | Workflows → Import from File |
| [REVIEW] | Codex CLI или Gemini CLI | терминал в той же папке |

**Цикл на каждый промпт**
1. Новая сессия Claude Code: один промпт — одна сессия.
2. Вставляешь промпт целиком.
3. Claude Code показывает план. Читаешь и отвечаешь «ок» или правками.
4. Он делает, ты подтверждаешь команды.
5. Сам проверяешь пункт «Готово, когда». Не прошло — шаблон «Баг» в конце файла.
6. Коммит есть → следующий промпт.

**Правила**
- Секреты (ключи Supabase, ключ CompreFace, токен бота) вписываешь сам в `.env` и в `supabase secrets`. Не в промпт и не в чат.
- Не перескакивай чекпоинты: ошибка дня 1 всплывёт на дне 5 и обойдётся втрое дороже.
- Если сессия разрослась и агент «поплыл» — новая сессия и шаблон «Продолжение».

---

## День 0 — подготовка (~3 ч) [ТЫ]

1. Установи Node.js LTS, Git, Android Studio (нужны Android SDK и adb) и Claude Code по инструкции: https://docs.claude.com/en/docs/claude-code/overview
2. Заведи аккаунты: GitHub (приватный репозиторий `field-tracker`), Supabase (новый проект `field-tracker-dev`, только тестовые данные), Expo (expo.dev), Telegram-бот через @BotFather плюс чат супервайзера (узнай chat_id).
3. **VPS в РК:** Ubuntu 24.04, x86, 4 vCPU / 8 ГБ. Сразу проверь поддержку AVX командой `lscpu | grep avx` — без AVX CompreFace не запустится. Направь на VPS поддомен, например `face.твойдомен.kz`.
4. На телефоне Android включи режим разработчика, отладку по USB и установку из неизвестных источников.
5. **Фото для тестов лица** (с согласия людей): 2 твоих селфи, 1 селфи коллеги, 1 фото без лица, 1 фото с двумя лицами. Понадобятся в задаче 4.2.
6. Распакуй стартовый набор в папку `field-tracker`, затем `git init` и первый коммит.
7. Открой `docs/SPEC.md` §3 и впиши параметры заказчика. Чего не знаешь — оставь по умолчанию.
8. Выбери точку для полевого теста (офис или дом) и запиши её координаты: они понадобятся в промпте 1.3.

---

## День 1 — База данных

### 1.1 [CC] Каркас репозитория
```
Прочитай CLAUDE.md и docs/SPEC.md целиком. Это контекст проекта на всё время работы.

Задача 1.1 — каркас монорепозитория.
1. Создай структуру папок из CLAUDE.md (раздел «Структура»).
2. Инициализируй Supabase CLI в корне (папка supabase/) и свяжи с моим dev-проектом. Project ref и ключи я впишу сам: подготовь .env.example со всеми переменными проекта (Supabase, COMPREFACE_URL, COMPREFACE_API_KEY, CRON_SECRET, Telegram — значения пустые) и скажи, что куда вписать.
3. Корневой .gitignore: node_modules, .env* (кроме .env.example), mobile/android и mobile/ios (их генерирует prebuild), сборки, tests/fixtures/faces, .DS_Store.
4. Создай docs/PROGRESS.md (шаблон: Сделано / Как проверить / Дальше / Известные проблемы) и docs/DECISIONS.md (шаблон: дата — решение — причина).
5. Заполни в CLAUDE.md раздел «Команды» тем, что реально настроил.

Сначала покажи план и список команд, которые выполнишь. Жди «ок».
Готово, когда: supabase link прошёл, структура в git, PROGRESS.md обновлён, коммит сделан.
```
[ТЫ] Впиши ключи Supabase в `.env` по подсказке Claude Code.

### 1.2 [CC] Схема, RLS, Storage, RPC
```
Прочитай CLAUDE.md и docs/SPEC.md (§3, §5–7).

Задача 1.2 — схема БД, RLS, Storage и RPC для MVP-0. Всё оформляй миграциями в supabase/migrations/.
1. PostGIS в схеме extensions, как принято в Supabase.
2. Все таблицы из SPEC §5 с ограничениями и индексами оттуда же. Параметры из SPEC §3 вынеси в таблицу settings (ключ — значение с типом), чтобы менять их без миграций.
3. Хелпер app_role(). RLS на всех таблицах по правилам CLAUDE.md. Сотрудник НЕ пишет напрямую в shifts, track_points, face_checks, devices — только через RPC и Edge Functions.
4. Storage: приватные бакеты face-references и selfies с политиками из SPEC §5. Сотрудник загружает только в свою папку и ничего не читает; supervisor/admin читают.
5. RPC из SPEC §6 для мобилки и веба. Чистые функции расчёта (опоздание, ранний уход, отработано, статус лица смены по SPEC §7) вынеси отдельно — их будем тестировать.
6. SQL-функция ingest_point(...) по алгоритму из SPEC §6, её будет вызывать Edge Function ingest под service_role. Возвращает accepted / duplicate / heartbeat / rejected:<причина> и НИКОГДА не бросает исключение на плохих данных.
7. Триггер на track_points: заполняет in_zone и пишет zone_exit / zone_enter только при смене состояния.
8. Представление v_last_positions и функция timesheet(p_month date) по SPEC §7 и §9.

Сначала план: таблицы с полями, сигнатуры функций, политики RLS и Storage списком. Жди «ок». Потом миграции и supabase db push.
Готово, когда: миграции применились к dev-проекту без ошибок, PROGRESS.md обновлён, коммит.
```

### 1.3 [CC] Сид и тесты БД
```
Прочитай CLAUDE.md, docs/SPEC.md, docs/PROGRESS.md.

Задача 1.3 — тестовые данные и тесты бизнес-логики БД.
1. Скрипт сида scripts/seed.ts через Admin API (пользователей auth создаём так, а не SQL-ом): 1 админ, 1 супервайзер, 3 сотрудника (табельные 1001–1003, PIN из 6 цифр), график по SPEC §3. У 1001–1002 согласия приняты, у 1003 — нет. Синтетический email для входа по табельному зафиксируй в DECISIONS.md.
2. Зоны: спроси у меня координаты точки полевого теста. Зона А — квадрат ~500×500 м вокруг неё, назначь её всем сотрудникам. Зона Б — в 3+ км от неё, для негативных тестов.
3. Логины и PIN тестовых пользователей выведи в консоль после сида и запиши в .env.local (он в .gitignore). В код и в git — нет.
4. Тесты на vitest (tests/db) против dev-проекта, под тестовыми пользователями:
   - register_device: токен ≥32 символов; повторный вызов отзывает прежний и пишет device_changed;
   - start_shift: успех в зоне (время серверное); OUT_OF_ZONE с расстоянием; LOW_ACCURACY; MOCK_LOCATION; ACTIVE_SHIFT_EXISTS; NO_CONSENT (1003); NO_DEVICE; событие clock_skew при сдвиге часов на 10 мин;
   - ingest_point: точка ложится в смену; дубль → duplicate; heartbeat обновляет last_seen_at без точки; точка вне окна смены → rejected; точка, записанная до конца смены, но пришедшая после → принята в эту смену; отозванный токен: точка до отзыва принята, после — rejected; скорость из узлов сохраняется в м/с; скачок → suspicious_jump;
   - RLS: сотрудник не видит чужие смены, точки, face_checks и не может вставить в track_points напрямую;
   - end_shift считает worked_minutes;
   - чистые функции опоздания, раннего ухода и статуса лица — таблица случаев, включая допуск и границы.
   После тестов подчищай созданные данные.

Сначала план. Жди «ок».
Готово, когда: npm test зелёный, сид можно запускать повторно, коммит.
```

### Чекпоинт дня 1 [ТЫ]
- В Supabase Studio видны все таблицы и два приватных бакета, RLS включён везде.
- Тесты зелёные.
- Тестовые учётки лежат в `.env.local`.

---

## День 2 — Приём трека и приложение на телефоне

### 2.1 [CC] Edge Function `ingest` и симулятор телефона
```
Прочитай CLAUDE.md (особенно «Ловушки → Traccar SDK»), docs/SPEC.md (§6), docs/PROGRESS.md.

Задача 2.1 — Edge Function ingest и симулятор телефона.
1. supabase/functions/ingest: принимает POST application/x-www-form-urlencoded и GET с query (для тестов) с полями протокола OsmAnd из CLAUDE.md. Парсит, валидирует типы, вызывает ingest_point под service_role.
   Правило ответов: 200 на всё, кроме временной ошибки БД (тогда 503). Тело ответа короткое. В логах токен — только последние 4 символа.
   В supabase/config.toml для неё verify_jwt = false.
2. scripts/simulate-device.ts: берёт GPX и device_token и шлёт точки в ingest ровно как Traccar SDK (form POST, timestamp в секундах, speed в узлах). Режимы: обычный; «офлайн N минут» (копит точки и шлёт их подряд); heartbeat без координат; мусорный запрос.
3. Сгенерируй GPX по зонам из сида: (а) 20 мин внутри зоны А с выходом за границу на 5 мин и возвратом; (б) маршрут вне зон; (в) маршрут со скачком 2 км за 30 с.
4. Тесты tests/functions против задеплоенной функции: мусор → 200 и строка в ingest_rejects; дубль → 200; heartbeat; точка без смены → 200 и причина no_shift.
5. Задеплой функцию в dev-проект.

Сначала план. Жди «ок».
Готово, когда: тесты зелёные; симулятор по GPX (а) с активной сменой (смену стартуй RPC из скрипта) даёт точки в track_points и события zone_exit/zone_enter; инструкция по симулятору в docs/TESTING.md; коммит.
```

### 2.2 [CC] Каркас мобилки, вход и проверка Traccar SDK
```
Прочитай CLAUDE.md (особенно «Ловушки → Traccar SDK» и «Запасной план»), docs/SPEC.md (§4.1, §8), docs/PROGRESS.md.

Задача 2.2 — каркас мобильного приложения, нативная конфигурация, вход и проверка Traccar SDK.
1. Expo-проект в mobile/ (TypeScript, expo-router). Пакеты ставь только через npx expo install.
2. Сразу поставь все нативные модули MVP, чтобы не пересобирать приложение каждый день: react-native-traccar-client-sdk, expo-location, expo-camera, expo-image-manipulator, expo-battery, expo-device, expo-intent-launcher, expo-secure-store, @react-native-community/netinfo, @react-native-async-storage/async-storage.
3. Прочитай README и исходники node_modules/react-native-traccar-client-sdk (включая android/build.gradle и манифест нативного SDK): что SDK объявляет сам, что нужно нам. Напиши config plugin mobile/plugins/with-traccar.js, который добавляет в android/build.gradle флаг Kotlin -Xskip-metadata-version-check так, как требует README пакета. Папку android/ руками не правь.
4. app.config: имя «Контроль смен», package kz.kemeltech.fieldtracker (спроси, если нужно иначе); русские пояснения к разрешениям камеры и геолокации; плагины. eas.json: профили development (development client, APK) и preview (APK).
5. supabase-js с сохранением сессии; URL и anon key — из EXPO_PUBLIC_*.
6. Экран входа: табельный номер + PIN → вход → register_device → device_token в expo-secure-store. Ошибки на русском.
7. mobile/src/location/: интерфейс LocationProvider и реализация TraccarProvider (init/setConfig/start/stop/isTracking; параметры трека — в config.ts по CLAUDE.md; serverUrl — URL функции ingest; deviceId — device_token).
8. Скрытый экран «Диагностика» (долгое нажатие на номер версии): старт и стоп трекера, isTracking, последние 50 строк getLogs().

Если сборка падает на версиях Gradle/Kotlin/AGP из пакета — не правь android/ и не меняй версии молча: покажи ошибку и 2–3 варианта решения.
Сначала план. Жди «ок».
Готово, когда: npx tsc без ошибок; npx expo prebuild --platform android --clean проходит; npx expo run:android собирает и ставит приложение на подключённый телефон; коммит. В конце дай точные команды сборки development build через EAS.
```

[ТЫ] Проверка SDK на телефоне (это главный риск проекта, проверяем сразу):
1. Войди сотрудником 1001 → «Диагностика» → «Старт», дай все разрешения.
2. В логах SDK должны появиться строки `Upload response 200`.
3. В Supabase, в таблице `ingest_rejects`, — строки с причиной `no_shift` и последними 4 символами твоего токена. Это нормально: смены пока нет, а сам факт, что точки доходят, доказывает, что SDK работает.
4. «Стоп».

**Если SDK не собирается полдня** (2–3 попытки по шаблону «Баг») — переходи на запасной план:
```
Traccar SDK не собирается, логи ниже. Переходим на «Запасной план» из CLAUDE.md.
Реализуй ExpoLocationProvider на expo-location + expo-task-manager + expo-sqlite (очередь) с отправкой в тот же ingest тем же форматом (form POST, timestamp в секундах, speed в узлах). Учти все ловушки запасного плана. Удали Traccar SDK и плагин, запиши решение в DECISIONS.md, добавь в «Диагностику» размер очереди.
Сначала план. Жди «ок».
Логи: ...
```

### Чекпоинт дня 2 [ТЫ]
- Симулятор кладёт трек в БД, события зоны пишутся.
- Приложение стоит на телефоне, вход работает, SDK (или запасной вариант) доставляет точки в `ingest`.

---

## День 3 — Смена и фоновый трек

### 3.1 [CC] Старт и завершение смены с треком
```
Прочитай CLAUDE.md, docs/SPEC.md (§4.3–4.6, §6), docs/PROGRESS.md.

Задача 3.1 — старт и завершение смены с треком. Селфи добавим в задаче 5.1: оставь в потоке явный шаг-заглушку captureSelfie().
1. mobile/src/api/ — тонкие типизированные обёртки над RPC. UI не вызывает supabase напрямую.
2. «Начать смену»: проверка, что GPS включён → разовая точка высокой точности через expo-location (ждём до 20 с, пока accuracy не станет не хуже порога; показываем «Уточняем местоположение…») → is_mock из location.mocked → start_shift(…, p_device_time = текущее время устройства) → LocationProvider.start().
3. Ошибки start_shift — понятным русским текстом по кодам из SPEC §6 (вне зоны: «Вы в 1,2 км от зоны «…»»).
4. Во время смены: время старта, таймер, кнопка «Завершить смену» с подтверждением → разовая точка → end_shift → LocationProvider.stop().
5. При запуске приложения и при возврате на экран — get_active_shift(). Если смена активна, а isTracking() = false → start() и log_event('app_restarted'). Если смены нет, а трекер работает → stop().
6. Выход из аккаунта: stop() трекера, удаление токена.

Сначала план. Жди «ок».
Готово, когда: tsc чисто; на телефоне сценарий «старт → 5 мин с заблокированным экраном → завершение» даёт точки в track_points; коммит.
```

### 3.2 [CC] Согласия, онбординг, контроль во время смены
```
Прочитай CLAUDE.md, docs/SPEC.md (§4.2, §4.4, §8), docs/PROGRESS.md.

Задача 3.2 — согласия, онбординг разрешений, контроль во время смены.
1. Экран согласий: ПДн и биометрия — два отдельных чекбокса; тексты-заглушки в отдельных файлах (юрист заменит); accept_consent для каждого.
2. Экран «Проверка настроек» (при первом запуске и по кнопке на главной), по шагам, с объяснением ДО системного запроса:
   геолокация «при использовании» → «Разрешить всегда» (объясни зачем: трек при заблокированном экране) → физическая активность → уведомления → оптимизация батареи (кнопка открывает системные настройки; подсказки для Xiaomi, Huawei/Honor, Samsung, Oppo/Realme по expo-device) → GPS включён.
   Смену можно начать, только когда всё зелёное. Батарея — предупреждение, не блок.
3. При каждом возврате на экран во время смены: GPS выключен → log_event gps_off; разрешение отозвано → permission_revoked; разовая точка с mocked = true → mock_location. Событие пишется один раз за эпизод, на главной появляется красная плашка.
4. Плашки на главной: нет сети, GPS выключен, нет разрешения «всегда», трекер не работает.

Сначала план. Жди «ок».
Готово, когда: tsc чисто; на чистой установке онбординг проводит по всем шагам; выключенный GPS даёт событие; коммит.
```

### Полевой тест дня 3 [ТЫ]
Если Claude Code сказал, что нужна новая dev-сборка, сначала собери её. Потом:
1. Начни смену в зоне А и заблокируй экран.
2. Гуляй 20 мин, выйди за зону и вернись.
3. Посреди прогулки включи авиарежим на 5 мин.
4. Смахни приложение из недавних.
5. Перезагрузи телефон и 5 мин не открывай приложение.
6. Открой приложение и заверши смену.

**Чекпоинт:**
- Точки идут без дыр. Точки за время авиарежима дошли позже.
- После перезагрузки точки пошли сами, без открытия приложения.
- Есть события zone_exit и zone_enter, дублей нет.
- В ingest_rejects нет неожиданных причин.

---

## День 4 — Сервер сверки лиц

### 4.1 [CC] Инфраструктура CompreFace
```
Прочитай CLAUDE.md (раздел «Безопасность» и ловушку про CompreFace) и docs/SPEC.md (§11).

Задача 4.1 — инфраструктура сверки лиц на VPS. Ничего не запускай на сервере сам — только файлы и инструкции.
1. infra/compreface/: docker-compose на основе официального docker-compose CompreFace (сверь с репозиторием exadel-inc/CompreFace; версии образов зафиксируй, не latest) плюс Caddy с HTTPS для моего поддомена.
   Наружу через Caddy открыт ТОЛЬКО путь /api/v1/verification/*. Админка CompreFace слушает только 127.0.0.1, я захожу в неё через SSH-туннель.
   Пароль БД CompreFace и прочие секреты — из .env на сервере (пример в .env.example).
2. infra/README.md, пошагово для Ubuntu 24.04: проверка AVX (lscpu | grep avx), установка Docker, firewall (22, 80, 443), запуск, SSH-туннель к админке, создание приложения и сервиса типа Verification, где взять API-ключ, как обновить и как сделать бэкап.
3. scripts/face-smoke.sh: проверка verify через curl с двумя локальными фото по публичному URL.

Сначала план. Жди «ок».
Готово, когда: файлы в infra/, README понятен без меня, коммит.
```

[VPS] По `infra/README.md`:
1. Подними CompreFace.
2. Через SSH-туннель создай сервис Verification и скопируй API-ключ.
3. Прогони `face-smoke.sh`: два твоих фото должны дать высокое сходство, ты и коллега — низкое.

[ТЫ] Положи секреты в Supabase: `supabase secrets set COMPREFACE_URL=… COMPREFACE_API_KEY=…`

### 4.2 [CC] Edge Function `verify-face` и калибровка
```
Прочитай CLAUDE.md, docs/SPEC.md (§4.3, §5 — face_references и face_checks, §6, §7), docs/PROGRESS.md.

Задача 4.2 — Edge Function verify-face и данные для калибровки порога.
1. supabase/functions/verify-face по SPEC §6:
   - проверка JWT и того, что смена принадлежит вызывающему;
   - утверждённый эталон (нет → no_reference);
   - эталон и селфи скачиваются из Storage под service_role;
   - вызов CompreFace Verification: source_image = эталон, target_image = селфи; таймаут 8 с; до 2 повторов при сетевой ошибке;
   - статус по числу лиц и порогу из settings;
   - upsert face_checks с attempt; при mismatch / no_face — событие; пересчёт shifts.face_status;
   - ответ {status} без similarity: сотруднику сходство не показываем.
2. COMPREFACE_URL и COMPREFACE_API_KEY — из env функции. В логах — без фото и ключей.
3. Тесты tests/functions на фото из tests/fixtures/faces/ (папку я заполню сам: me_1.jpg, me_2.jpg, other_1.jpg, no_face.jpg, two_faces.jpg):
   - эталон me_1 + селфи me_2 → match;
   - other_1 → mismatch;
   - no_face → no_face;
   - two_faces → multiple_faces;
   - без эталона → no_reference;
   - чужая смена → 403.
4. scripts/face-calibrate.ts: прогоняет все пары фото из папки и печатает таблицу сходства — по ней выберем порог.
5. Задеплой функцию.

Сначала план. Жди «ок».
Готово, когда: тесты зелёные, таблица калибровки в PROGRESS.md, коммит.
```

### Чекпоинт дня 4 [ТЫ]
- CompreFace отвечает по HTTPS только с ключом, админка снаружи недоступна.
- Тесты `verify-face` зелёные, своё лицо даёт match, чужое — mismatch.

---

## День 5 — Селфи в приложении и веб-панель

### 5.1 [CC] Селфи в мобилке
```
Прочитай CLAUDE.md, docs/SPEC.md (§4.2–4.5, §8), docs/PROGRESS.md.

Задача 5.1 — селфи в приложении.
1. Компонент SelfieCamera: CameraView фронтальной камеры, овал-рамка, подсказка, обратный отсчёт 3 с, снимок, предпросмотр. Никакой галереи.
2. Сжатие через expo-image-manipulator до 640 px по длинной стороне, JPEG 0.7.
3. Эталон: экран после согласий — снимок → загрузка в face-references/{employee_id}/{uuid}.jpg → submit_face_reference. На главной статус эталона: на проверке / утверждён / отклонён (переснять).
4. Смена: замени заглушку captureSelfie().
   Порядок старта по SPEC §4.3: селфи → точка → start_shift → LocationProvider.start → загрузка в selfies/{employee_id}/{shift_id}_start.jpg → verify-face.
   При no_face/multiple_faces — «Лицо не распознано, переснимите» (до 2 пересъёмок, потом принимаем как есть). При match и mismatch — одинаково «Фото принято».
   Завершение по SPEC §4.5: селфи → точка → end_shift → stop → загрузка _end.jpg → verify-face.
5. Если загрузка или verify-face упали из-за сети, фото остаётся на телефоне и отправляется повторно при возврате сети и при открытии приложения (до успеха, но не дольше 24 ч).

Сначала план. Жди «ок».
Готово, когда: tsc чисто; на телефоне эталон отправлен → утверди его SQL-запросом → старт со своим лицом даёт match, с лицом коллеги — mismatch в face_checks; коммит. Если нужна новая dev-сборка — скажи.
```

### 5.2 [CC] Веб-панель: каркас, вход, онлайн-карта, трек
```
Прочитай CLAUDE.md, docs/SPEC.md (§9), docs/PROGRESS.md.

Задача 5.2 — веб-панель: каркас, вход, онлайн-карта, трек.
1. web/: Vite + React + TypeScript, react-router, react-leaflet, supabase-js. URL тайлов берётся из env, по умолчанию OSM.
2. Вход по email и паролю для supervisor/admin; worker в панель не пускать.
3. «Онлайн»: активные смены на карте из v_last_positions, обновление раз в 30 с, цвет маркера по SPEC §9 (серый — heartbeat идёт, а GPS нет), список справа. По клику — карточка: ФИО, старт, опоздание, батарея, события, селфи старта (signed URL на 5 мин).
4. «Трек»: выбор сотрудника и даты → линия, старт и финиш, зона, маркеры событий. Участки вне зоны — другим цветом, разрывы больше порога — пунктиром.
5. Интерфейс на русском, аккуратный и плотный: таблицы и фильтры, без лишней графики.

Сначала план. Жди «ок».
Готово, когда: tsc и сборка чистые; на реальных данных дня 3 и симулятора видна смена и трек; коммит.
```

---

## День 6 — Веб-панель: смены, табель, справочники

### 6.1 [CC] Смены с фото и табель
```
Прочитай CLAUDE.md, docs/SPEC.md (§7, §9), docs/PROGRESS.md.

Задача 6.1 — экраны «Смены» и «Табель».
1. «Смены»: таблица с фильтрами (период, сотрудник, статус, статус лица, только нарушения), колонки по SPEC §9, переход к треку.
   Карточка смены: эталон и селфи старта и конца рядом (signed URL на 5 мин), сходство в %, статус, события.
2. «Табель»: выбор месяца → сотрудники × дни по timesheet(); коды (включая ЛН) и цвета по SPEC §7; итоги по строке (дни, часы, опоздания, неявки, ЛН); подсказка при наведении на ячейку.
3. Экспорт табеля в CSV для Excel: UTF-8 с BOM, разделитель «;».
4. Сверка: на 3 тестовых сменах посчитай часы и опоздания вручную и сравни с табелем. Результат запиши в PROGRESS.md.

Сначала план. Жди «ок».
Готово, когда: CSV открывается в Excel без кракозябр, ручная сверка совпала, коммит.
```

### 6.2 [CC] Зоны, сотрудники, устройства, эталоны
```
Прочитай CLAUDE.md, docs/SPEC.md (§6, §9), docs/PROGRESS.md.

Задача 6.2 — экраны «Зоны», «Сотрудники» и «Эталоны лиц».
1. «Зоны»: список, создание и правка полигона на карте (@geoman-io/leaflet-geoman-free), буфер в метрах, переключатель «активна».
2. «Сотрудники»: список, создание и правка (табельный, ФИО, роль, график, зона, супервайзер, PIN). Пользователя auth создаёт Edge Function create-employee: она проверяет, что вызывающий — admin; service_role используется только внутри функции. Сброс PIN — через Edge Function reset-pin. Блок «Устройство»: модель, дата привязки, кнопка «Отвязать».
3. «Эталоны лиц»: очередь pending с фото, ФИО и табельным → «Утвердить» / «Отклонить» (approve_face_reference). Админ может загрузить эталон сам — он сразу утверждён.

Сначала план. Жди «ок».
Готово, когда: создал сотрудника в панели → вошёл им на телефоне → снял эталон → утвердил в панели → начал смену в новой нарисованной зоне → в карточке смены видны эталон и селфи. Коммит.
```

### Чекпоинт дня 6 [ТЫ]
- Видны вчерашний трек с выходом из зоны и смены с фото.
- Полный путь нового сотрудника работает: создание, вход, эталон, утверждение, смена.
- Табель показывает коды, включая ЛН для смены с чужим лицом. CSV открывается в Excel.

---

## День 7 — n8n, ревью, исправления

### 7.1 [CC] Автоматизации n8n
```
Read CLAUDE.md and docs/SPEC.md (§3, §7, §10). Task 7.1 — n8n automations for MVP-0.
Ask me for my n8n version first.

PART 1 — Database (new Supabase migration). All business logic lives in SQL; n8n only orchestrates and sends messages.
- Role n8n_service (LOGIN; I set the password manually later — never put a real password in the migration) with EXECUTE only on the functions below and no direct table access.
- n8n_detect_events(): for active shifts inserts, at most once per episode: 'no_fix' (heartbeats arrive but no points for the settings threshold), 'signal_lost' (no requests at all for the settings threshold), 'face_missing' (no face_check of the expected kind 15 min after shift start/end). Returns the number inserted.
- n8n_pending_alerts(p_types text[]): events with notified_at is null of the given types, joined with employee full_name, tab_number, zone name, shift started_at; ordered by occurred_at; limit 100.
- n8n_mark_notified(p_ids bigint[]).
- n8n_auto_close_shifts(): closes active shifts older than the settings threshold — status 'auto_closed', ended_at = last_point_at (or started_at), recompute worked_minutes and face_status, insert 'auto_closed'; returns the closed rows.
- n8n_daily_digest(p_date date): for the given Asia/Almaty date returns one JSON object with arrays: late, early_leave, absent (scheduled workday, active employee, no shift), face_not_confirmed, device_changed, suspicious_jump, clock_skew.

PART 2 — Edge Function cleanup-selfies: protected by header x-cron-secret compared with env CRON_SECRET (constant-time compare); deletes objects in bucket selfies older than the settings retention days; returns the count. verify_jwt = false in config.toml (the secret header is the protection). Deploy it.

PART 3 — Four n8n workflow JSON files in n8n/, generated by a Python build script n8n/build.py (not written by hand), json.dump with ensure_ascii=False, each validated by a json.load round-trip:
1. «Алерты» — Schedule every 5 min → «Конфиг» Set node (supervisor_chat_id, admin_chat_id, panel_url) → Postgres: select n8n_detect_events() → Postgres: n8n_pending_alerts(array['no_fix','signal_lost','face_mismatch','face_no_face','face_missing']) → stop if empty → Code node formats one Russian message per event (type-specific text, local time Asia/Almaty, link panel_url + /shifts/<shift_id>; never include photos or tokens) → Telegram to supervisor chat → Postgres n8n_mark_notified(ids of the sent events). If Telegram fails, do not mark as notified.
2. «Автозакрытие смен» — Schedule hourly → «Конфиг» → Postgres n8n_auto_close_shifts() → Telegram summary only if rows were closed.
3. «Дайджест за день» — two Schedule triggers: 09:30 (for yesterday) and 18:30 (for today), Asia/Almaty → «Конфиг» → Postgres n8n_daily_digest(date) → Code node builds one message with sections Опоздания, Ранние уходы, Неявки, Лицо не подтверждено, Смена устройства, Подозрительные скачки, Расхождение часов; empty sections omitted; if everything is empty — «Нарушений нет» → Telegram.
4. «Очистка селфи» — Schedule daily 03:00 Asia/Almaty → «Конфиг» (cleanup_url, cron_secret as placeholder) → HTTP Request POST with header x-cron-secret → Telegram to admin only on error.

TECHNICAL CONSTRAINTS:
- Workflow settings timezone = Asia/Almaty. Every date/time operation uses Luxon with zone Asia/Almaty; compute "now" and "yesterday" explicitly, never implicitly.
- «Конфиг» Set node right after each trigger; reference it downstream as {{ $('Конфиг').first().json.<key> }}.
- All expression fields must start with "=".
- Deduplication of alerts is done in the database via notified_at — do not use n8n static data or Data Tables.
- Credentials: placeholder ids "REPLACE_ME" with descriptive names (Postgres «field-tracker n8n_service», Telegram «field-tracker bot»). Do not invent credential ids. No real tokens, secrets or chat ids in the files.
- Error branch on every Postgres, HTTP Request and Telegram node → Telegram message to admin_chat_id.
- Telegram messages as plain text (no parse mode) to avoid escaping failures.
- Sticky notes IN RUSSIAN: one overview note per workflow plus one above each node (what it does, what to configure, what to check when it breaks).
- Verify every node's type and typeVersion against the n8n source (github.com/n8n-io/n8n, packages/nodes-base/nodes) for my n8n version instead of from memory. Confirm every node is reachable from its trigger.

Show the plan first and wait for my OK.
OUTPUT: migration applied via supabase db push; cleanup-selfies deployed; tests for the SQL functions in tests/db; four importable JSON files in n8n/; a numbered checklist IN RUSSIAN of what I must fill in manually (role password, Postgres connection via the Supabase Session pooler, Telegram token, chat ids, CRON_SECRET in Supabase secrets and in «Конфиг»). Commit.
```

[N8N] Подключение:
1. В Supabase SQL Editor задай пароль роли `n8n_service` — сам, не через агента. Задай `CRON_SECRET` через `supabase secrets set`.
2. В n8n создай credentials: Postgres (параметры Session pooler, пользователь `n8n_service`) и Telegram (токен бота).
3. Импортируй четыре JSON, в каждой ноде выбери credentials, заполни «Конфиг», запусти вручную один раз, затем активируй.
4. Проверь:
   - смена со своим лицом и выключенный на 20 мин телефон дают алерт «пропал сигнал»;
   - смена с лицом коллеги даёт алерт «лицо не подтверждено».

### 7.2 [REVIEW] Независимое ревью (Codex CLI или Gemini CLI)
```
Ты делаешь независимое ревью репозитория MVP системы GPS-контроля полевых сотрудников со сверкой лица. Сначала прочитай CLAUDE.md и docs/SPEC.md, затем код в supabase/, mobile/, web/, infra/, n8n/.
Код не меняй. Результат — только файл docs/REVIEW-1.md на русском.

Проверь в первую очередь:
1. RLS, RPC и Storage: может ли сотрудник читать чужие данные и фото, писать в чужую смену, менять смены или точки в обход RPC, повысить себе роль. У всех SECURITY DEFINER функций задан search_path и проверяется auth.uid().
2. ingest: отвечает ли он 200 на ВСЕ окончательные отказы (иначе очередь Traccar SDK на телефоне блокируется навсегда); можно ли по чужому или отозванному токену записать точки; обработка мусора, узлов и секунд.
3. verify-face: авторизация, утечка similarity сотруднику, обработка ошибок CompreFace, повторы.
4. Биометрия и ПДн: срок жизни signed URL, фото и токены в логах и уведомлениях, открыта ли наружу админка CompreFace (infra/).
5. Время: нельзя подделать начало и конец смены временем устройства; табель и опоздания в Asia/Almaty без сдвигов; границы суток и месяца.
6. Утечки секретов: service_role, ключ CompreFace, CRON_SECRET в mobile/, web/, git.
7. Мобилка: остановка трекера при завершении смены и выходе; восстановление после перезапуска; повтор загрузки селфи.
8. n8n: дедупликация алертов, поведение при пустых результатах, обработка ошибок.

Формат: таблица «Критичность (critical/high/medium/low) — Где (файл:строка) — Проблема — Как исправить». Отдельно коротко: что сделано хорошо.
Не выдумывай проблем: каждое утверждение подкрепляй ссылкой на код.
```

### 7.3 [CC] Исправления по ревью
```
Прочитай CLAUDE.md, docs/REVIEW-1.md, docs/PROGRESS.md.

По каждому пункту ревью одной строкой: согласен или не согласен и почему.
Исправь все critical и high, по одному коммиту на пункт. Medium и low перенеси в docs/PROGRESS.md как техдолг.
Сначала покажи список с решениями. Жди «ок».
Готово, когда: все critical/high закрыты, тесты зелёные.
```

---

## День 8 — Сквозная проверка и сдача MVP-0

### 8.1 [CC] E2E, документация, демо
```
Прочитай CLAUDE.md, docs/SPEC.md (§12), docs/PROGRESS.md.

Задача 8.1 — сквозная проверка и сдача MVP-0.
1. docs/E2E.md: чек-лист приёмки по SPEC §12 — шаги, ожидаемый результат, где смотреть (экран или SQL-запрос). Пройди всё, что можно проверить без телефона (симулятором и тестами), и отметь результат.
2. README.md: что это, архитектура одной схемой (Mermaid: телефон → ingest / verify-face → Postgres / Storage → CompreFace, n8n → Telegram, веб-панель), как поднять с нуля, как собрать APK профиля preview, как развернуть CompreFace, как импортировать n8n.
3. docs/DEMO.md: сценарий демо для заказчика на 15 минут (старт смены с селфи, трек на карте, попытка старта вне зоны, смена с чужим лицом → алерт, табель).
4. Дай мне команду сборки APK профиля preview для тестировщиков.

Сначала план. Жди «ок».
Готово, когда: всё, что не требует телефона, в E2E.md отмечено пройденным; коммит с тегом mvp-0.
```

### Финал дня 8 [ТЫ]
1. Поставь preview APK на 2–3 телефона разных производителей (Samsung, Xiaomi, ещё один).
2. Пройди `docs/E2E.md` целиком.
3. Демо заказчику по `docs/DEMO.md`.

## Дни 9–10 — буфер [ТЫ + CC]
- Исправления по итогам полевого теста (шаблон «Баг»).
- Калибровка порога лица: собери 20–30 пар «свой — свой» с телефонов тестировщиков, выбери порог по `face-calibrate`, поменяй его в settings.
- Замер батареи за 8-часовую смену на каждом телефоне. Если расход больше 25% — попробуй `stopDetection: true` и подними пороги «нет GPS» и «пропал сигнал».

---

## Шаблоны

**Баг**
```
Баг. Не исправляй сразу.
Симптом: ...
Шаги: ...
Ожидал: ...
Получил: ...
Логи/скрин (для трека — вывод «Диагностики» и строки ingest_rejects): ...
1) Найди причину и покажи, где она (файл, строка, почему). 2) Предложи исправление. Жди «ок».
```

**Продолжение после перерыва или новой сессии**
```
Прочитай CLAUDE.md, docs/SPEC.md и docs/PROGRESS.md. Кратко: что сделано, что сломано и какой следующий шаг по docs/PROMPTS.md. Ничего не меняй.
```

**Застрял больше 30 минут на одном баге:** новая сессия, шаблон «Баг» и все логи. Если и это не помогло — тот же баг отдай агенту из [REVIEW].

---

## После MVP-0: 2–3 недели до пилота

1. Self-hosted Supabase на VPS в РК (Docker) — до первых реальных данных и фото. Перенос Edge Functions и бакетов.
2. Sentry в мобилке и вебе.
3. Тест на телефонах заказчика, подбор параметров трека.
4. Тексты согласий на ПДн и биометрию от юриста, release-сборка APK.
5. Решение по liveness (уровень 3): запросить цены у Regula и Verigram. Если заказчик берёт — +1–2 недели на интеграцию.
6. Пилот на 10–20 сотрудниках.

---

# Production-1: 500–600 сотрудников, Android + iOS

Этот раздел заменяет прежнюю оценку «2–3 недели до пилота». Задачи выполняются строго по порядку; конкретный облачный провайдер пока не выбирается. Каждая техническая задача начинается с плана и отдельного «ок».

## P0 — зафиксировать эксплуатационные требования

1. Согласовать срок хранения GPS-трека, селфи, эталонов и журналов.
2. Согласовать RPO/RTO, часы поддержки, бюджет и допустимый простой.
3. Получить у юриста тексты согласий, privacy policy и процедуру отзыва/удаления данных.
4. Выбрать площадку в РК по требованиям SPEC §14.3 и записать решение в `DECISIONS.md`.

Готово, когда: нет неизвестных, влияющих на хранение, резервирование и выбор production-инфраструктуры.

## P1 — масштабирование данных и ingest

1. Спроектировать месячное партиционирование `track_points` без потери RLS, уникальности и поздних точек.
2. Добавить управляемое создание будущих и обслуживание старых партиций.
3. Реализовать согласованное архивирование/удаление трека и `ingest_rejects`.
4. Добавить сценарий нагрузки на 600 устройств: штатные 20 запросов/с, пики и массовая догрузка очередей.
5. Проверить планы запросов онлайн-карты, трека, смен и табеля на production-подобном объёме.

Готово, когда: нагрузочный отчёт подтверждает отсутствие потерь и приемлемые задержки, а обслуживание партиций протестировано.

## P2 — production-платформа

1. Разделить staging и production, секреты и проекты EAS.
2. Добавить CI: typecheck, тесты, миграции на чистой БД, сборка веба и проверка generated n8n JSON.
3. Настроить автоматизированный деплой с ручным production-gate и процедурой отката.
4. Настроить PITR/эквивалент, отдельный backup Storage и регулярную проверку восстановления.
5. Добавить мониторинг, error tracking, метрики, алерты и runbook.
6. Защитить `ingest` rate limiting/WAF без нарушения OsmAnd-протокола и правила окончательного ответа 200.

Готово, когда: staging восстанавливается из backup, сбой критичного компонента виден дежурному, деплой можно откатить.

## P3 — безопасность и администрирование

1. MFA для supervisor/admin, управление сессиями и минимальные роли.
2. Серверная защита от перебора PIN и безопасный сброс доступа.
3. Неизменяемый аудит административных операций.
4. Повторное независимое ревью RLS, Storage, SECURITY DEFINER и Edge Functions.
5. Массовый импорт сотрудников с предварительной проверкой и отчётом ошибок.
6. Пагинация/виртуализация смен, сотрудников и табеля; снять зависимость от лимита 5000 строк.

Готово, когда: critical/high замечаний безопасности нет, действия администратора воспроизводимы по журналу.

## P4 — Android production

1. Собрать development и release на актуальном Expo/EAS без ручных правок generated `android/`.
2. Прогнать Samsung, Xiaomi, Huawei и Pixel: 8–12 часов, блокировка, смахивание, перезагрузка, энергосбережение, авиарежим и отзыв разрешений.
3. Замерить батарею и доставку точек; параметры менять только по результатам.
4. Подготовить privacy policy, prominent disclosure, Play Console declarations и staged rollout.

Готово, когда: матрица устройств и критерии SPEC §14.7 пройдены, сборка воспроизводима.

## P5 — iOS

1. Добавить iOS EAS-профили, permission strings, background location mode и privacy manifest.
2. Проверить линковку Traccar SDK и поведение очереди на iOS 15+.
3. Реализовать платформенные объяснения ограничений и диагностику.
4. Прогнать полевой чек-лист на нескольких версиях iOS и моделях iPhone.
5. Подготовить App Store privacy labels, review notes и демонстрационную учётку.

Готово, когда: release-сборка проходит TestFlight и полевой тест. Любое изменение нативного конфига требует новой dev-сборки.

## P6 — промышленная верификация лица

1. Собрать согласованный калибровочный набор только с письменным согласием тестировщиков.
2. Определить порог по ложным совпадениям/отказам и зафиксировать отчёт.
3. Нагрузить пик начала/конца смен, добавить метрики и ограничение конкуренции.
4. Добавить healthcheck, резервный экземпляр и процедуру переключения CompreFace.
5. Сравнить варианты liveness по безопасности, SDK, стоимости, размещению данных в РК и поддержке Android/iOS.
6. Внедрить выбранный liveness либо оформить ограниченный пилот уровня 2 как принятый риск.

Готово, когда: проверка лица измерима, восстанавливаема, выдерживает пик и имеет утверждённую модель угроз.

## P7 — поэтапный запуск

1. Внутреннее тестирование без реальных сотрудников.
2. Пилот 20–30 сотрудников минимум две недели.
3. Расширение до 100 сотрудников после закрытия critical/high дефектов.
4. Нагрузочная и операционная проверка перед 500–600 сотрудниками.
5. Постепенное подключение групп с возможностью остановить rollout.

Готово, когда: выполнены все критерии SPEC §14.7 и подписан акт готовности к массовому запуску.
