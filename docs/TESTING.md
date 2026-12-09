# Тестирование

## Уровни

| Что | Команда | Где работает |
|---|---|---|
| БД: схема, RLS, RPC, ingest_point, расчёты, табель, функции n8n | `npm test` (или `npm run test:db`) | локальный Postgres 16 + PostGIS с заглушками Supabase (`tests/local/supabase-stubs.sql`) |
| Edge Functions: разбор OsmAnd, ответы ingest, verify-face, админские | `npm run test:functions` | те же обработчики (`supabase/functions/_shared/*-handler.ts`) с внедрёнными зависимостями, на локальной БД |
| n8n: код Code-нод, связность воркфлоу, плейсхолдеры credential | `npm test` (`tests/n8n`) | Node |
| Типы | `npm run typecheck`, `cd web && npm run typecheck`, `cd mobile && npm run typecheck` | — |
| Плагин Expo (флаг Kotlin для Traccar SDK) | `cd mobile && npm test` | Node |
| Мобилка: чистые функции без React Native (перезапуск трекера) | `npm test` (`tests/mobile`) | Node |
| Сквозная проверка задеплоенного проекта | `npm run e2e` | облачный Supabase (нужен `.env`) |
| Нагрузка GPS: виртуальные устройства, очередь и latency | `npm run load:ingest -- ...` | локальная PostgreSQL; опционально локальная Edge Function |

`npm test` перед прогоном пересоздаёт базу `field_tracker_test` с нуля: заглушки и все миграции по порядку.

## Локальный Postgres для `npm test`

Ubuntu/WSL:
```bash
sudo apt install -y postgresql-16 postgresql-16-postgis-3
sudo -u postgres psql -c "alter user postgres password 'postgres';"
```
macOS: `brew install postgresql@16 postgis`. Без Homebrew и sudo: Postgres.app 16 (в нём есть PostGIS), кластер поднимается из терминала — `/Applications/Postgres.app/Contents/Versions/16/bin/initdb -D ~/.local/pgdata16 -U postgres -W` и `pg_ctl -D ~/.local/pgdata16 -o "-p 5432" start`. Затем создай пользователя `postgres` с паролем `postgres` или задай свои адреса:
```
LOCAL_DB_ADMIN_URL=postgres://user:pass@127.0.0.1:5432/postgres
LOCAL_DB_URL=postgres://user:pass@127.0.0.1:5432/field_tracker_test
```

## Сквозная проверка (`scripts/e2e-smoke.ts`)

Делает то же, что телефон, Traccar SDK и панель, — 32 проверки:
1. Админ создаёт сотрудника.
2. Вход, устройство, согласия, эталон в Storage, утверждение.
3. Старт вне зоны и с подменой GPS → отказы, старт в зоне.
4. Селфи и сверка, точки формой как у SDK: дубль, heartbeat, мусор.
5. Конец смены, поздняя точка из очереди.
6. Панель: смена, трек, signed URL селфи, табель.
7. Сброс PIN отзывает устройство, cleanup-selfies с чужим и верным секретом.

В конце прогон удаляет всё, что создал. С `E2E_KEEP=1` данные остаются, их можно посмотреть в панели.
`E2E_FACE_MOCK=1` — только для стенда с заглушкой CompreFace (метки ME/OTHER в байтах «фото»).

## Нагрузка ingest и партиций

Стенд `scripts/load-ingest.ts` создаёт отдельные тестовые учётки, устройства и активные смены, отправляет точки через `ingest_point`, печатает throughput и p50/p95/p99, затем удаляет свои данные. По умолчанию он принимает только loopback-адрес PostgreSQL, чтобы случайно не нагрузить production.

```bash
# быстрая проверка: 600 устройств × 20 точек, без искусственной задержки
npm run load:ingest -- --devices 600 --points 20 --concurrency 40

# расчётный объём восьмичасовой смены: 600 × 960 = 576 000 точек
npm run load:ingest -- --devices 600 --points 960 --concurrency 40

# реальный штатный темп 20 запросов/с (сократи points для короткого прогона)
npm run load:ingest -- --devices 600 --points 20 --rate 20

# повтор каждой десятой точки проверяет дедупликацию
npm run load:ingest -- --devices 100 --points 20 --duplicate-every 10
```

Переменная `LOAD_DB_URL` задаёт локальную тестовую БД. Флаг `--keep` оставляет созданные строки для анализа; без него очистка выполняется даже после ошибки.

Для полного локального Supabase-стенда можно передать `--ingest-url http://127.0.0.1:.../functions/v1/ingest`: тогда точки идут POST form-urlencoded через Edge Function, а подготовка и проверка выполняются в той же локальной БД. Удалённый URL намеренно запрещён; end-to-end нагрузка staging добавляется вместе с Production-платформой P2 после появления изолированного стенда.

Ожидается: только `accepted` и запрошенные `duplicate`, ноль строк в `track_points_default`, точки находятся в месячной партиции. Результаты с ноутбука показывают корректность и относительную регрессию, но не являются доказательством ёмкости будущего production-сервера.

Обслуживание разделов выполняется заранее от `service_role`:

```sql
select public.ensure_track_points_partitions(3);
select * from public.track_points_partition_status();
```

Первая функция создаёт текущий и три будущих месяца. Если подходящие строки уже попали в `track_points_default`, она ничего не перемещает и возвращает `default_not_empty`: это аварийный сигнал для ручного переноса, а не повод удалять точки. Автоматическое удаление старых разделов не включено, пока заказчик и юрист не утвердят срок хранения.

## Без телефона

```bash
# трек по GPX ровно как Traccar SDK (вход → устройство → старт → точки → конец)
npx tsx scripts/simulate-device.ts --gpx tests/fixtures/gpx/walk-with-exit.gpx --login 1001:<PIN> --consent --end
# офлайн-очередь: копить точки с 10-й по 30-ю и отправить пачкой
npx tsx scripts/simulate-device.ts --gpx ... --token <device_token> --offline 10:20
# свои GPX вокруг точки
npx tsx scripts/make-gpx.ts --lat 51.1282 --lng 71.4305
```

## Как проверялся MVP перед передачей

Кроме `npm test`, бэкенд прогонялся на локальном стенде из настоящих компонентов Supabase:
- Postgres 16 + PostGIS;
- GoTrue — вход;
- PostgREST;
- Storage API — с политиками на настоящей схеме `storage.objects`;
- пять Edge Functions на Deno за шлюзом с путями `/auth/v1`, `/rest/v1`, `/storage/v1`, `/functions/v1`;
- CompreFace заменён заглушкой с тем же форматом ответа.

На этом стенде `e2e-smoke` прошёл 32/32. Веб-панель открывалась в Chromium на демо-данных (`scripts/demo-data.ts`), все страницы проверены. Сборка Android и CompreFace вне стенда — шаги 4–5 в `docs/LAUNCH.md`.
