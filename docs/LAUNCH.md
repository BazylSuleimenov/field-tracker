# Запуск MVP-0: что сделать тебе

Код готов и проверен на локальном стенде, совместимом с Supabase. На стенде работают настоящие GoTrue (вход), PostgREST, Storage и Edge Functions на Deno; только CompreFace заменён заглушкой.
- **121 автотест** (БД, функции, n8n) — зелёные.
- **Сквозная проверка 32/32**: телефон → `ingest` → смена → селфи → панель → табель → админские функции.
- **Веб-панель** прогнана в браузере на демо-данных.

Остались шаги, для которых нужны твои аккаунты и телефон. Порядок важен: каждый следующий шаг опирается на предыдущий.

| Шаг | Время | Результат |
|---|---|---|
| 1. Supabase | 20 мин | бэкенд в облаке, `npm run e2e` зелёный |
| 2. Тестовые данные | 5 мин | учётки и (по желанию) демо на 3 недели |
| 3. Веб-панель | 10 мин | панель открывается, видны смены |
| 4. Приложение на телефоне | 1 ч | APK на телефоне, трек доходит до сервера |
| 5. Сервер сверки лиц | 1 ч | своё лицо — «совпало», чужое — «не совпало» |
| 6. n8n | 20 мин | алерты и дайджест в Telegram |

На компьютере нужны **Node.js 22+** и **Git**. Android Studio не обязателен: APK собирается в облаке EAS.

---

## 1. Supabase (≈20 мин)

1. На supabase.com создай проект `field-tracker-dev`. В нём **только тестовые данные**: реальных сотрудников подключаем после переезда на сервер в РК.
2. **Project Settings → API Keys**: скопируй публичный ключ (`sb_publishable_…` или legacy `anon`) и секретный (`sb_secret_…` или legacy `service_role`).
   **Project Settings → General**: скопируй Reference ID.
3. **Project Settings → Data API → Max rows** поставь `5000`: трек смены — до ~1500 точек.
4. В папке проекта:
   ```bash
   cp .env.example .env
   # впиши SUPABASE_PROJECT_REF, SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
   # CRON_SECRET — любая длинная случайная строка, например вывод команды: openssl rand -hex 32
   npm install
   npx supabase login        # один раз, откроется браузер
   npm run deploy            # миграции + 5 функций + секреты; Docker не нужен
   npm run e2e               # сквозная проверка облака
   ```
   Без CompreFace проверки лица в `e2e` пройдут в упрощённом виде: функция отвечает, но статус будет «переснимите» или «ошибка». Остальное должно быть зелёным.
   Если что-то красное — пришли мне вывод.

## 2. Тестовые данные (≈5 мин)

```bash
npm run seed -- --lat 51.1282 --lng 71.4305   # координаты точки полевого теста (офис/дом)
```
Команда создаёт:
- админа, супервайзера и сотрудников 1001–1003;
- зону А вокруг точки и зону Б в 3,5 км от неё.

Логины и PIN выводятся в консоль и пишутся в `.env.local`.

Для показа заказчику добавь демо: 8 сотрудников, ~3 недели смен с треками, опозданиями и проверками лица. Вместо фото там силуэты-заглушки.
```bash
npm run demo -- --lat 51.1282 --lng 71.4305
npm run demo:clean                              # удалить демо полностью
```

## 3. Веб-панель (≈10 мин)

```bash
cd web
cp .env.example .env        # VITE_SUPABASE_URL и VITE_SUPABASE_ANON_KEY — публичный ключ, НЕ секретный
npm install
npm run dev                 # http://localhost:5173 — вход супервайзером или админом из .env.local
```
Чтобы выложить панель: `npm run build` и папку `web/dist` залей на любой статический хостинг или в nginx на VPS. Нужно правило: все пути отдают `index.html`.

## 4. Приложение на телефоне (≈1 ч, сборка в облаке)

```bash
cd mobile
npm install
npx eas-cli login                 # аккаунт expo.dev
npx eas-cli init                  # выдаст projectId → вставь его в mobile/app.config.ts (константа EAS_PROJECT_ID)
# адрес и ПУБЛИЧНЫЙ ключ Supabase для сборок:
npx eas-cli env:create --name EXPO_PUBLIC_SUPABASE_URL --value https://<ref>.supabase.co --environment development --visibility plaintext
npx eas-cli env:create --name EXPO_PUBLIC_SUPABASE_ANON_KEY --value <публичный ключ> --environment development --visibility plaintext
npx eas-cli build -p android --profile development   # 15–30 мин, в конце ссылка и QR на APK
```
1. Поставь APK на телефон (разреши установку из неизвестных источников).
2. Для разработки: `cp .env.example .env` (те же два значения), затем `npx expo start --dev-client`. Телефон и компьютер должны быть в одной Wi-Fi сети.
3. Войди сотрудником 1001: табельный номер и PIN из `.env.local`.

**Проверка главного риска — Traccar SDK:**
1. Долгое нажатие на номер версии → «Диагностика» → «Старт», дай все разрешения.
2. В логах должно быть `Upload response 200`.
3. В Supabase → Table Editor → `ingest_rejects` должны появиться строки `no_shift`: смены пока нет, но это доказывает, что точки доходят.

Если сборка падает на Traccar SDK, пришли мне лог сборки. Есть запасной вариант на expo-location, промпт в `docs/PROMPTS.md` (2.2).

Дальше — полевой тест: `docs/PROMPTS.md`, «Полевой тест дня 3». Для сборки тестировщикам повтори `env:create` с `--environment preview` и запусти `build --profile preview`.

## 5. Сервер сверки лиц (≈1 ч)

1. VPS в РК: Ubuntu 24.04, x86 **с AVX**, 4 vCPU / 8 ГБ, поддомен вида `face.твойдомен.kz`.
2. Всё по `infra/README.md`: Docker, CompreFace + Caddy, SSH-туннель к админке, сервис **Verification**, API-ключ.
3. Впиши `COMPREFACE_URL` и `COMPREFACE_API_KEY` в `.env`, затем `npm run deploy`. Функции переразвернутся с секретами.
4. Калибровка порога: положи фото в `tests/fixtures/faces/` (подробно в README там же), затем `npm run face:calibrate`. Порог меняется в таблице `settings` (ключ `face_similarity_threshold`), по умолчанию 0,80.

## 6. n8n (≈20 мин)

1. Supabase → SQL Editor: `alter role n8n_service with password '<длинный пароль>';`
2. В n8n создай три credential:
   - **Postgres**: Supabase → Connect → **Session pooler**. Host и порт оттуда, база `postgres`, пользователь `n8n_service.<project-ref>`, пароль из п. 1, SSL — require.
   - **Telegram**: токен бота от @BotFather.
   - **Header Auth**: имя `x-cron-secret`, значение — `CRON_SECRET` из `.env`.
3. Workflows → Import from File: четыре файла из `n8n/`. В каждом:
   - выбери credentials в нодах, где стоит `REPLACE_ME`;
   - заполни ноду «Конфиг»: `supervisor_chat_id`, `admin_chat_id`, `panel_url`, а в «Очистке селфи» — `cleanup_url = https://<ref>.supabase.co/functions/v1/cleanup-selfies`;
   - один раз запусти вручную, затем активируй.
4. Проверка: начни смену и выключи телефон на 20 мин — должен прийти алерт «пропал сигнал».

---

## Что здесь проверить было нельзя (проверяешь ты)

- **Сборка Android и поведение Traccar SDK на реальных телефонах:** из облачной среды нет доступа к Maven и Gradle. Это главный риск, поэтому он первым идёт в шаге 4.
- **Настоящий CompreFace:** на стенде был заглушкой с тем же форматом ответа. Проверка — шаг 5.
- **Облачный Supabase:** у него Postgres 17 и новые ключи, стенд был на Postgres 16. Проверка — `npm run e2e` после деплоя.

Дальше: приёмка по `docs/E2E.md`, показ заказчику по `docs/DEMO.md`.
