# Ход работ

## Сделано

### День 1 — База данных (08.10.2026)
- Каркас репозитория, `.env.example`, `supabase/config.toml` (verify_jwt=false у ingest и cleanup-selfies, запрет саморегистрации).
- 9 миграций в `supabase/migrations/`: настройки, таблицы, RLS, расчёты, RPC мобилки, приём трека, сверка лиц и Storage, данные для панели, функции n8n.
- Локальный стенд: Postgres 16 + PostGIS + заглушки Supabase (`tests/local/`). Тесты: 93 зелёных (`npm test`).

## Как проверить
- `npm test` — пересоздаёт локальную БД из миграций и гоняет тесты (нужны Postgres 16 + PostGIS, см. docs/TESTING.md).
- В облаке: `npx supabase link` → `npx supabase db push` → в Studio видны таблицы и бакеты `face-references`, `selfies`.

## Дальше
- День 2: Edge Function `ingest`, симулятор телефона, каркас мобилки с Traccar SDK.

## Известные проблемы
- Миграции проверены на локальной Postgres 16; на облачном Supabase (Postgres 17) ещё не применялись — первая проверка при `db push`.
