# Контроль смен — Field Tracker

Система контроля линейных полевых сотрудников:
- старт смены с селфи и только в своей зоне;
- GPS-трек в течение смены;
- сверка лица с эталоном;
- автоматический табель с опозданиями и нарушениями;
- алерты супервайзеру в Telegram.

**Как начать:** `docs/LAUNCH.md` — пошагово, что сделать, чтобы всё заработало у тебя.

## Архитектура

```mermaid
flowchart LR
  subgraph Phone["Телефон сотрудника (Android)"]
    App["Приложение Expo"]
    SDK["Traccar SDK<br/>фоновый трек, очередь"]
  end
  subgraph Supabase
    Auth["Auth"]
    RPC["Postgres + PostGIS<br/>RPC, RLS, расчёты"]
    Storage["Storage<br/>эталоны и селфи"]
    Ingest["Edge Function<br/>ingest"]
    Verify["Edge Function<br/>verify-face"]
    Admin["create-employee<br/>reset-pin<br/>cleanup-selfies"]
  end
  CF["CompreFace<br/>VPS в РК"]
  Web["Веб-панель<br/>React + Leaflet"]
  N8N["n8n"]
  TG["Telegram супервайзера"]

  App -- "вход, старт/конец смены" --> RPC
  App -- "селфи" --> Storage
  App -- "сверка" --> Verify
  SDK -- "точки (OsmAnd form POST)" --> Ingest
  Ingest --> RPC
  Verify --> Storage
  Verify --> CF
  Verify --> RPC
  Web --> RPC
  Web --> Storage
  Web --> Admin
  N8N -- "SQL n8n_*" --> RPC
  N8N --> Admin
  N8N --> TG
```

**Ключевые решения:**
- **Трек ведёт Traccar SDK.** Он держит очередь точек, переживает авиарежим и перезагрузку и шлёт каждую точку в `ingest`.
- **Ответы `ingest`:** 200 на любой окончательный отказ (иначе очередь SDK на телефоне встанет навсегда), 503 — только при недоступной БД.
- **Авторизация трека:** SDK не умеет передавать заголовки, поэтому сотрудник опознаётся по `device_token`. Токен привязан к устройству, вход с другого телефона его отзывает.
- **Время** начала и конца смены ставит сервер.
- **Бизнес-логика** — в SQL: расчёты, табель, функции для n8n.
- **Сотрудник видит только своё** и только через RPC; результат сверки лица ему не показывается.

## Структура

| Папка | Что внутри |
|---|---|
| `supabase/migrations` | 9 миграций: схема, RLS, расчёты, RPC мобилки, приём трека, сверка лиц и Storage, панель, n8n |
| `supabase/functions` | `ingest`, `verify-face`, `create-employee`, `reset-pin`, `cleanup-selfies`; обработчики в `_shared` |
| `mobile` | Expo SDK 57: вход, согласия, эталон, проверка настроек, смена с селфи, трек, диагностика |
| `web` | Панель: Онлайн, Смены, Трек, Табель (CSV), Эталоны лиц, Зоны, Сотрудники |
| `n8n` | 4 воркфлоу (алерты, автозакрытие, дайджест, очистка селфи) и `build.py`, который их собирает |
| `infra` | CompreFace + Caddy для VPS и инструкция |
| `scripts` | деплой, сид, демо-данные, симулятор телефона, GPX, сквозная проверка, калибровка порога лица |
| `tests` | БД, функции, n8n; локальные заглушки Supabase |
| `docs` | `LAUNCH` (запуск), `SPEC` (ТЗ), `E2E` (приёмка), `DEMO` (показ), `TESTING`, `PROGRESS`, `DECISIONS`, `PROMPTS` |

## Команды

```bash
npm test                 # 121 тест (нужен локальный Postgres 16 + PostGIS, см. docs/TESTING.md)
npm run deploy           # миграции + функции + секреты в облачный Supabase
npm run e2e              # сквозная проверка задеплоенного проекта
npm run seed -- --lat .. --lng ..    # тестовые учётки и зоны
npm run demo -- --lat .. --lng ..    # демо-данные для показа; npm run demo:clean — удалить
npm run simulate -- --gpx tests/fixtures/gpx/walk-with-exit.gpx --login 1001:<PIN> --consent --end
cd web && npm run dev    # панель на http://localhost:5173
cd mobile && npx eas-cli build -p android --profile development
```

Правила разработки для Claude Code — `CLAUDE.md`.
