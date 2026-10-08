#!/usr/bin/env bash
# Разворачивает бэкенд в облачный проект Supabase: миграции, Edge Functions, секреты функций.
#   bash scripts/deploy.sh            — всё
#   bash scripts/deploy.sh functions  — только функции (после правок в supabase/functions)
# Нужно: .env с SUPABASE_PROJECT_REF; один раз выполнить `npx supabase login`. Docker не нужен (--use-api).
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -f .env ]; then echo "Нет .env — скопируйте .env.example в .env и заполните"; exit 1; fi
set -a; . ./.env; set +a
: "${SUPABASE_PROJECT_REF:?Впишите SUPABASE_PROJECT_REF в .env (Project Settings → General → Reference ID)}"

FUNCTIONS=(ingest verify-face create-employee reset-pin cleanup-selfies)
only="${1:-all}"

if [ "$only" = "all" ]; then
  echo "== Привязка к проекту $SUPABASE_PROJECT_REF"
  npx supabase link --project-ref "$SUPABASE_PROJECT_REF"

  echo "== Миграции"
  npx supabase db push

  echo "== Секреты функций"
  secrets=()
  [ -n "${COMPREFACE_URL:-}" ] && [ "${COMPREFACE_URL}" != "https://face.example.kz" ] && secrets+=("COMPREFACE_URL=$COMPREFACE_URL")
  [ -n "${COMPREFACE_API_KEY:-}" ] && secrets+=("COMPREFACE_API_KEY=$COMPREFACE_API_KEY")
  [ -n "${CRON_SECRET:-}" ] && secrets+=("CRON_SECRET=$CRON_SECRET")
  if [ ${#secrets[@]} -gt 0 ]; then
    npx supabase secrets set --project-ref "$SUPABASE_PROJECT_REF" "${secrets[@]}"
  else
    echo "   (COMPREFACE_URL, COMPREFACE_API_KEY, CRON_SECRET пока пустые — пропускаю; сверка лица вернёт статус error)"
  fi
fi

echo "== Edge Functions"
for fn in "${FUNCTIONS[@]}"; do
  npx supabase functions deploy "$fn" --project-ref "$SUPABASE_PROJECT_REF" --use-api
done

echo
echo "Готово. Проверка: npx tsx scripts/e2e-smoke.ts"
