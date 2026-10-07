# Сервер сверки лиц (CompreFace) на VPS в РК

CompreFace 1.2.0 — бесплатная система распознавания лиц с открытым кодом (Apache 2.0), разворачивается в Docker.
Проект не обновлялся с ноября 2023 года, но стабилен. Мы используем его как «чёрный ящик» — только сервис Verification (сравнение двух фото).

Схема: Edge Function `verify-face` → `https://<поддомен>/api/v1/verification/verify` (заголовок `x-api-key`) → CompreFace.
Наружу через Caddy открыт только этот путь. Админка CompreFace доступна только через SSH-туннель.

## Требования

- Ubuntu 24.04, x86_64 **с поддержкой AVX** (без AVX CompreFace не запустится);
- 4 vCPU и 8 ГБ ОЗУ (ориентир; при 16 ГБ поставьте `API_JAVA_OPTS=-Xmx6g`);
- 30 ГБ диска;
- поддомен (например, `face.example.kz`), A-запись которого указывает на IP сервера.

## 1. Проверка процессора

```bash
lscpu | grep -o -m1 avx || echo "НЕТ AVX — нужен другой сервер"
```

## 2. Docker и firewall

```bash
sudo apt update && sudo apt install -y ca-certificates curl ufw
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER   # перелогиньтесь после этой команды

sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw --force enable
```

Порт 8000 (админка) наружу не открываем: в docker-compose он привязан к `127.0.0.1`.

## 3. Запуск

Скопируйте папку `infra/compreface` на сервер (например, `scp -r infra/compreface user@IP:~/`), затем:

```bash
cd ~/compreface
cp .env.example .env
sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -base64 24 | tr -d '/+=')|" .env
nano .env            # впишите FACE_DOMAIN
docker compose up -d
docker compose ps    # через 2–3 минуты все сервисы должны быть Up, core — healthy
```

Caddy сам выпустит HTTPS-сертификат, как только DNS начнёт указывать на сервер.

## 4. Админка через SSH-туннель

На своём компьютере:

```bash
ssh -N -L 8000:127.0.0.1:8000 user@IP
```

Откройте http://localhost:8000:

1. Зарегистрируйте первого пользователя — он станет владельцем.
2. **Create application** → название `field-tracker`.
3. Внутри приложения: **Add service** → тип **Verification** → название `shifts`.
4. Скопируйте **API key** сервиса.

## 5. Проверка снаружи

На своём компьютере, в папке проекта (фото — в `tests/fixtures/faces/`):

```bash
COMPREFACE_URL=https://face.example.kz COMPREFACE_API_KEY=<ключ> bash scripts/face-smoke.sh
```

Два фото одного человека должны дать сходство выше 0,8, разные люди — заметно ниже.
Админка снаружи должна отвечать 404: `curl -i https://face.example.kz/` → `404`.

## 6. Секреты для Supabase

```bash
npx supabase secrets set COMPREFACE_URL=https://face.example.kz COMPREFACE_API_KEY=<ключ>
```

## Обслуживание

- Обновление: CompreFace больше не выпускает версий; обновляйте только систему (`sudo apt upgrade`) и Caddy (`docker compose pull caddy && docker compose up -d caddy`).
- Бэкап: сервис Verification ничего не хранит. В БД CompreFace только учётки админки и ключи — бэкап по желанию:
  `docker compose exec compreface-postgres-db pg_dump -U compreface frs > frs-$(date +%F).sql`.
- Логи: `docker compose logs -f --tail=100 compreface-api caddy`.
- Если `compreface-core` перезапускается по кругу — почти всегда нет AVX или не хватает памяти.
