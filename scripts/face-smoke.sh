#!/usr/bin/env bash
# Проверка сервиса Verification CompreFace через публичный URL.
#   COMPREFACE_URL=https://face.example.kz COMPREFACE_API_KEY=... bash scripts/face-smoke.sh [фото1] [фото2] [фото3]
# По умолчанию берёт tests/fixtures/faces/me_1.jpg, me_2.jpg, other_1.jpg.
set -euo pipefail

: "${COMPREFACE_URL:?Задайте COMPREFACE_URL}"
: "${COMPREFACE_API_KEY:?Задайте COMPREFACE_API_KEY}"
DIR="$(cd "$(dirname "$0")/.." && pwd)/tests/fixtures/faces"
A="${1:-$DIR/me_1.jpg}"
B="${2:-$DIR/me_2.jpg}"
C="${3:-$DIR/other_1.jpg}"

verify() {
  curl -sS -X POST "${COMPREFACE_URL%/}/api/v1/verification/verify" \
    -H "x-api-key: ${COMPREFACE_API_KEY}" \
    -F "source_image=@$1" -F "target_image=@$2" |
    python3 -c 'import sys, json
d = json.load(sys.stdin)
if "result" not in d:
    print("ошибка:", d.get("message", d))
    sys.exit(0)
m = d["result"][0]["face_matches"]
if not m:
    print("лицо не найдено")
else:
    best = max(x["similarity"] for x in m)
    print("лиц на втором фото: %d, сходство: %.3f" % (len(m), best))'
}

echo "Свой — свой   ($(basename "$A") / $(basename "$B")):"; verify "$A" "$B"
echo "Свой — чужой  ($(basename "$A") / $(basename "$C")):"; verify "$A" "$C"
echo -n "Админка снаружи (ожидается 404): "
curl -s -o /dev/null -w "%{http_code}\n" "${COMPREFACE_URL%/}/"
