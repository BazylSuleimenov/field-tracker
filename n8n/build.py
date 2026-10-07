#!/usr/bin/env python3
"""Сборка n8n-воркфлоу Field Tracker (SPEC §10).

Запуск:  python3 n8n/build.py
Результат: четыре JSON-файла в папке n8n/, импорт — Workflows → Import from File.

Версии нод выбраны так, чтобы файлы открывались в n8n 1.80+ и 2.x
(сверено с исходниками n8n-io/n8n, packages/nodes-base/nodes):
  scheduleTrigger 1.2, set 3.4, postgres 2.5, code 2, telegram 1.2, httpRequest 4.2, stickyNote 1.
Вся бизнес-логика — в SQL-функциях n8n_* (миграция 20261008000900_n8n.sql), n8n только оркеструет.
Дедупликация алертов — в БД (shift_events.notified_at), static data и Data Tables не используются.
"""
import json
import uuid
from pathlib import Path

OUT = Path(__file__).resolve().parent
NS = uuid.UUID("6f1c2a52-3c1e-4b7e-9a51-0c2f5e7d9a10")

V_SCHEDULE, V_SET, V_PG, V_CODE, V_TG, V_HTTP = 1.2, 3.4, 2.5, 2, 1.2, 4.2

PG_CRED = {"postgres": {"id": "REPLACE_ME", "name": "field-tracker n8n_service"}}
TG_CRED = {"telegramApi": {"id": "REPLACE_ME", "name": "field-tracker bot"}}
CRON_CRED = {"httpHeaderAuth": {"id": "REPLACE_ME", "name": "field-tracker cron secret"}}

# ---------------------------------------------------------------- JS для Code-нод
# Общий кусок: склейка блоков в сообщения Telegram до 3500 символов, режем только по целым блокам.
CHUNK_JS = r"""
function chunk(blocks, limit = 3500) {
  const out = [];
  let cur = { text: '', ids: [] };
  for (const b of blocks) {
    const sep = cur.text ? '\n\n' : '';
    if (cur.text && cur.text.length + sep.length + b.text.length > limit) {
      out.push(cur);
      cur = { text: '', ids: [] };
    }
    cur.text += (cur.text ? '\n\n' : '') + b.text;
    if (b.id !== undefined) cur.ids.push(b.id);
  }
  if (cur.text) out.push(cur);
  return out;
}
"""

ALERTS_TEXT_JS = r"""// Тексты алертов. Время — Asia/Almaty. Фото и токены в сообщения не попадают.
const TZ = 'Asia/Almaty';
const cfg = $('Конфиг').first().json;
const panel = String(cfg.panel_url || '').replace(/\/+$/, '');
const rows = $input.all().map((i) => i.json).filter((r) => r && r.id !== undefined && r.id !== null);
if (rows.length === 0) return [];

const fmt = (v) => (v ? DateTime.fromJSDate(new Date(v)).setZone(TZ).toFormat('HH:mm') : '—');
const kindText = (k) => (k === 'end' ? 'конец смены' : 'начало смены');
const who = (r) => `${r.full_name} (таб. ${r.tab_number})` + (r.zone_name ? `, зона «${r.zone_name}»` : '');
const link = (r) => (panel && r.shift_id ? `\n${panel}/shifts?shift=${r.shift_id}` : '');

function line(r) {
  const p = r.payload || {};
  switch (r.type) {
    case 'signal_lost':
      return `📵 Пропал сигнал: ${who(r)}. Нет данных ${p.minutes_silent ?? '?'} мин (последние в ${fmt(p.last_seen_at)}).`;
    case 'no_fix':
      return `🛰 Нет GPS: ${who(r)}. Телефон на связи, но координат нет ${p.minutes_without_gps ?? '?'} мин.`;
    case 'face_mismatch':
      return `🚫 Лицо не совпало с эталоном (${kindText(p.kind)}): ${who(r)}. Проверьте фото в панели.`;
    case 'face_no_face':
      return `🙈 Лицо на фото не распознано (${kindText(p.kind)}): ${who(r)}.`;
    case 'face_missing':
      return `📷 Нет фото (${kindText(p.kind)}): ${who(r)}.`;
    default:
      return `Событие ${r.type}: ${who(r)}.`;
  }
}
""" + CHUNK_JS + r"""
const blocks = rows
  .map((r) => ({ id: Number(r.id), text: line(r) + link(r) }))
  .filter((b) => Number.isInteger(b.id));
return chunk(blocks).map((m) => ({
  json: { chat_id: String(cfg.supervisor_chat_id), text: m.text, event_ids: m.ids },
}));
"""

ALERTS_IDS_JS = r"""// id событий из сообщений, которые Telegram принял. Неотправленные останутся и уйдут в следующий запуск.
const ids = [];
const items = $input.all();
for (let i = 0; i < items.length; i++) {
  const src = $('Текст алертов').itemMatching(i);
  for (const id of (src && src.json && src.json.event_ids) || []) {
    if (Number.isInteger(id)) ids.push(id);
  }
}
if (ids.length === 0) return [];
return [{ json: { ids } }];
"""

AUTOCLOSE_TEXT_JS = r"""// Сводка по автоматически закрытым сменам. Если закрытых нет — ничего не шлём.
const TZ = 'Asia/Almaty';
const cfg = $('Конфиг').first().json;
const rows = $input.all().map((i) => i.json).filter((r) => r && r.shift_id);
if (rows.length === 0) return [];
const fmt = (v) => (v ? DateTime.fromJSDate(new Date(v)).setZone(TZ).toFormat('dd.MM HH:mm') : '—');
""" + CHUNK_JS + r"""
const blocks = [{ text: `⏹ Закрыто забытых смен: ${rows.length}. Время окончания — по последней точке трека.` }].concat(
  rows.map((r) => ({ text: `• ${r.full_name} (таб. ${r.tab_number}): начало ${fmt(r.started_at)}, окончание ${fmt(r.ended_at)}` })),
);
return chunk(blocks).map((m) => ({ json: { chat_id: String(cfg.supervisor_chat_id), text: m.text } }));
"""

DIGEST_DATE_JS = r"""// До полудня — отчёт за вчера (запуск 09:30), после — за сегодня (запуск 18:30).
// Ручной запуск работает по тому же правилу.
const TZ = 'Asia/Almaty';
const now = DateTime.now().setZone(TZ);
const morning = now.hour < 12;
const day = morning ? now.minus({ days: 1 }) : now;
return [{ json: { report_date: day.toFormat('yyyy-MM-dd'), report_label: morning ? 'вчера' : `сегодня на ${now.toFormat('HH:mm')}` } }];
"""

DIGEST_TEXT_JS = r"""// Текст дайджеста. Пустые разделы пропускаются; если пусто всё — «Нарушений нет».
const cfg = $('Конфиг').first().json;
const meta = $('Дата отчёта').first().json;
let d = $input.first().json.digest || {};
if (typeof d === 'string') d = JSON.parse(d);
const p = (r) => `${r.full_name} (таб. ${r.tab_number})`;
const faceLabel = { mismatch: 'лицо не совпало', no_face: 'лицо не распознано', missing: 'нет фото' };
const list = (arr) => (Array.isArray(arr) ? arr : []);

const sections = [
  ['⏰ Опоздания', list(d.late).map((r) => `• ${p(r)} — ${r.minutes} мин`)],
  ['🏃 Ранние уходы', list(d.early_leave).map((r) => `• ${p(r)} — ${r.minutes} мин`)],
  ['❌ Неявки', list(d.absent).map((r) => `• ${p(r)}`)],
  ['🧑 Лицо не подтверждено', list(d.face_not_confirmed).map((r) => `• ${p(r)} — ${faceLabel[r.face_status] || r.face_status}`)],
  ['⏹ Закрыты автоматически', list(d.auto_closed).map((r) => `• ${p(r)}`)],
  ['📱 Смена устройства', list(d.device_changed).map((r) => `• ${p(r)}${r.new_model ? ' — ' + r.new_model : ''}`)],
  ['⚡ Подозрительные скачки', list(d.suspicious_jump).map((r) => `• ${p(r)} — ${Math.round(Number(r.distance_m) || 0)} м, ${Math.round(Number(r.speed_kmh) || 0)} км/ч`)],
  ['🕒 Расхождение часов телефона', list(d.clock_skew).map((r) => `• ${p(r)} — ${Math.round((Number(r.skew_s) || 0) / 60)} мин`)],
].filter(([, lines]) => lines.length > 0);

const dateRu = DateTime.fromISO(String(meta.report_date)).toFormat('dd.MM.yyyy');
const blocks = [{ text: `📋 Дайджест за ${dateRu} (${meta.report_label})` }];
if (sections.length === 0) blocks.push({ text: '✅ Нарушений нет' });
for (const [title, lines] of sections) blocks.push({ text: `${title}: ${lines.length}\n${lines.join('\n')}` });
if (Number(d.ingest_internal_errors) > 0) {
  blocks.push({ text: `⚠️ Ошибок приёма точек: ${d.ingest_internal_errors}. Смотрите таблицу ingest_rejects.` });
}
""" + CHUNK_JS + r"""
return chunk(blocks).map((m) => ({ json: { chat_id: String(cfg.supervisor_chat_id), text: m.text } }));
"""

ADMIN_ERROR_TEXT = (
    "={{ '⚠️ Field Tracker / ' + $workflow.name + ': ошибка в ноде «' + $prevNode.name + '». ' + "
    "String(($json.error && ($json.error.message || $json.error.description)) || $json.error || $json.message || 'Подробности — во вкладке Executions.').slice(0, 800) }}"
)


# ---------------------------------------------------------------- конструктор
class Flow:
    def __init__(self, name: str, overview: str):
        self.name = name
        self.nodes: list[dict] = []
        self.connections: dict = {}
        self.overview = overview
        self._note_n = 0

    def _id(self, name: str) -> str:
        return str(uuid.uuid5(NS, f"{self.name}/{name}"))

    def node(self, name, type_, version, params, x, y=300, note=None, cred=None, on_error=None, **extra):
        n = {"parameters": params, "id": self._id(name), "name": name, "type": type_,
             "typeVersion": version, "position": [x, y]}
        if cred:
            n["credentials"] = cred
        if on_error:
            n["onError"] = on_error
        n.update(extra)
        self.nodes.append(n)
        if note:
            self.sticky(note, x - 30, y - 250, width=240, height=220)
        return name

    def sticky(self, text, x, y, width=240, height=220, color=7):
        self._note_n += 1
        self.nodes.append({"parameters": {"content": text, "height": height, "width": width, "color": color},
                           "id": self._id(f"note-{self._note_n}"), "name": f"Заметка {self._note_n}",
                           "type": "n8n-nodes-base.stickyNote", "typeVersion": 1, "position": [x, y]})

    def link(self, src, dst, output=0):
        outs = self.connections.setdefault(src, {"main": []})["main"]
        while len(outs) <= output:
            outs.append([])
        outs[output].append({"node": dst, "type": "main", "index": 0})

    def build(self):
        self.sticky(self.overview, -40, -330, width=760, height=260, color=4)
        wf = {"name": self.name, "nodes": self.nodes, "connections": self.connections, "active": False,
              "settings": {"executionOrder": "v1", "timezone": "Asia/Almaty", "saveManualExecutions": True},
              "pinData": {}, "meta": {"templateCredsSetupCompleted": False}, "tags": []}
        validate(wf)
        return wf


def schedule(flow, name, interval, x, note):
    return flow.node(name, "n8n-nodes-base.scheduleTrigger", V_SCHEDULE, {"rule": {"interval": [interval]}}, x, note=note)


def config(flow, values: dict, x, note):
    assignments = [{"id": str(uuid.uuid5(NS, f"{flow.name}/cfg/{k}")), "name": k, "value": v, "type": "string"}
                   for k, v in values.items()]
    return flow.node("Конфиг", "n8n-nodes-base.set", V_SET, {"assignments": {"assignments": assignments}, "options": {}},
                     x, note=note)


def postgres(flow, name, query, x, note, **extra):
    return flow.node(name, "n8n-nodes-base.postgres", V_PG,
                     {"operation": "executeQuery", "query": query, "options": {}},
                     x, note=note, cred=PG_CRED, on_error="continueErrorOutput", **extra)


def code(flow, name, js, x, note):
    return flow.node(name, "n8n-nodes-base.code", V_CODE, {"jsCode": js}, x, note=note)


def telegram(flow, name, chat_expr, text_expr, x, note, y=300, on_error="continueErrorOutput"):
    return flow.node(name, "n8n-nodes-base.telegram", V_TG,
                     {"chatId": chat_expr, "text": text_expr,
                      "additionalFields": {"appendAttribution": False, "disable_web_page_preview": True}},
                     x, y=y, note=note, cred=TG_CRED, on_error=on_error)


def admin_error(flow, x, y=640):
    return telegram(flow, "Ошибка → админу", "={{ $('Конфиг').first().json.admin_chat_id }}", ADMIN_ERROR_TEXT, x,
                    y=y, on_error="continueRegularOutput",
                    note="**Ошибка → админу**\nСюда приходят ошибки Postgres, HTTP и Telegram.\n"
                         "Шлёт короткий текст в admin_chat_id.\nЕсли и это не дошло — проверьте токен бота "
                         "и что админ хоть раз написал боту.")


# ---------------------------------------------------------------- проверки
def validate(wf):
    names = [n["name"] for n in wf["nodes"]]
    assert len(names) == len(set(names)), "повтор имени ноды"
    for src, spec in wf["connections"].items():
        assert src in names, f"нет ноды-источника: {src}"
        for branch in spec["main"]:
            for link in branch:
                assert link["node"] in names, f"нет ноды-приёмника: {link['node']}"
    # каждая рабочая нода достижима от триггера
    triggers = [n["name"] for n in wf["nodes"] if n["type"].endswith("scheduleTrigger")]
    seen, stack = set(), list(triggers)
    while stack:
        cur = stack.pop()
        if cur in seen:
            continue
        seen.add(cur)
        for branch in wf["connections"].get(cur, {}).get("main", []):
            stack.extend(link["node"] for link in branch)
    for n in wf["nodes"]:
        if n["type"] != "n8n-nodes-base.stickyNote":
            assert n["name"] in seen, f"нода недостижима от триггера: {n['name']}"

    # выражения обязаны начинаться с «=»
    def walk(v, path):
        if isinstance(v, dict):
            for k, x in v.items():
                walk(x, f"{path}.{k}")
        elif isinstance(v, list):
            for i, x in enumerate(v):
                walk(x, f"{path}[{i}]")
        elif isinstance(v, str) and "{{" in v and not path.endswith("jsCode"):
            assert v.startswith("="), f"выражение без «=»: {path}"
    for n in wf["nodes"]:
        if n["type"] != "n8n-nodes-base.stickyNote":
            walk(n["parameters"], n["name"])


# ---------------------------------------------------------------- 1. Алерты
def alerts():
    f = Flow("Field Tracker — Алерты", (
        "## Field Tracker — Алерты (каждые 5 минут)\n\n"
        "Расписание → Конфиг → Найти новые события → Неотправленные алерты → Текст алертов → Telegram → "
        "Собрать id → Отметить отправленными\n\n"
        "Что ловит: пропал сигнал, нет GPS, лицо не совпало / не распознано / нет фото.\n"
        "Один алерт на эпизод: событие отмечается в БД (notified_at) только после успешной отправки. "
        "Не дошло — уйдёт в следующий запуск.\n\n"
        "**Настроить:** chat_id и panel_url в «Конфиг», credential Postgres (роль n8n_service) и Telegram."))
    x = 0
    t = schedule(f, "Каждые 5 минут", {"field": "minutes", "minutesInterval": 5}, x,
                 "**Расписание**\nРаз в 5 минут. Чаще не нужно: пороги «нет GPS» и «пропал сигнал» — 10 и 15 минут "
                 "(таблица settings).")
    c = config(f, {"supervisor_chat_id": "ВСТАВЬТЕ_CHAT_ID_СУПЕРВАЙЗЕРА",
                   "admin_chat_id": "ВСТАВЬТЕ_CHAT_ID_АДМИНА",
                   "panel_url": "https://panel.example.kz"}, x + 240,
               "**Конфиг**\nВсё, что меняется руками:\n• supervisor_chat_id — куда слать алерты;\n"
               "• admin_chat_id — куда слать ошибки;\n• panel_url — адрес веб-панели для ссылок на смену.")
    d = postgres(f, "Найти новые события", "select public.n8n_detect_events() as inserted;", x + 480,
                 "**Найти новые события**\nSQL сам находит «нет GPS», «пропал сигнал», «нет фото» и пишет их в "
                 "shift_events (один раз на эпизод).\nПадает — проверьте credential и что пароль роли n8n_service задан.")
    p = postgres(f, "Неотправленные алерты",
                 "select * from public.n8n_pending_alerts(array['no_fix','signal_lost','face_mismatch','face_no_face','face_missing']::text[]);",
                 x + 720,
                 "**Неотправленные алерты**\nСобытия с пустым notified_at за 2 дня, до 100 штук.\n"
                 "Пусто — поток дальше не идёт, это нормально.", executeOnce=True)
    tx = code(f, "Текст алертов", ALERTS_TEXT_JS, x + 960,
              "**Текст алертов**\nСклеивает события в сообщения до 3500 символов, время по Астане, "
              "ссылка на смену в панели. Фото в Telegram не отправляем.")
    tg = telegram(f, "Отправить супервайзеру", "={{ $json.chat_id }}", "={{ $json.text }}", x + 1200,
                  "**Отправить супервайзеру**\nОбычный текст, без parse mode — ничего не надо экранировать.\n"
                  "Бот не пишет первым: супервайзер должен один раз написать боту /start.")
    ids = code(f, "Собрать id", ALERTS_IDS_JS, x + 1440,
               "**Собрать id**\nБерёт id событий только из тех сообщений, которые Telegram принял.")
    m = postgres(f, "Отметить отправленными",
                 "=select public.n8n_mark_notified(ARRAY[{{ $json.ids.join(',') }}]::bigint[]) as marked;", x + 1680,
                 "**Отметить отправленными**\nСтавит notified_at. Повторно эти события не придут.")
    err = admin_error(f, x + 960)
    for a, b in [(t, c), (c, d), (d, p), (p, tx), (tx, tg), (tg, ids), (ids, m)]:
        f.link(a, b)
    for src in (d, p, tg, m):
        f.link(src, err, output=1)
    return f.build()


# ---------------------------------------------------------------- 2. Автозакрытие
def autoclose():
    f = Flow("Field Tracker — Автозакрытие смен", (
        "## Field Tracker — Автозакрытие забытых смен (раз в час)\n\n"
        "Расписание → Конфиг → Закрыть забытые смены → Сводка → Telegram\n\n"
        "Смена, открытая дольше порога (settings.auto_close_hours, по умолчанию 14 ч), закрывается временем "
        "последней точки трека и получает код АЗ в табеле.\n"
        "Сообщение уходит, только если что-то закрыто.\n\n"
        "**Настроить:** chat_id в «Конфиг», credential Postgres и Telegram."))
    x = 0
    t = schedule(f, "Каждый час", {"field": "hours", "hoursInterval": 1, "triggerAtMinute": 7}, x,
                 "**Расписание**\nКаждый час в :07 — чтобы не совпадать с другими задачами в :00.")
    c = config(f, {"supervisor_chat_id": "ВСТАВЬТЕ_CHAT_ID_СУПЕРВАЙЗЕРА",
                   "admin_chat_id": "ВСТАВЬТЕ_CHAT_ID_АДМИНА"}, x + 240,
               "**Конфиг**\nКуда слать сводку и ошибки.")
    q = postgres(f, "Закрыть забытые смены", "select * from public.n8n_auto_close_shifts();", x + 480,
                 "**Закрыть забытые смены**\nSQL закрывает смены, пересчитывает часы и статус лица, пишет "
                 "событие auto_closed. Возвращает закрытые строки.")
    s = code(f, "Сводка", AUTOCLOSE_TEXT_JS, x + 720,
             "**Сводка**\nНичего не закрыто — поток останавливается без сообщения.")
    tg = telegram(f, "Отправить супервайзеру", "={{ $json.chat_id }}", "={{ $json.text }}", x + 960,
                  "**Отправить супервайзеру**\nОбычный текст.")
    err = admin_error(f, x + 720)
    for a, b in [(t, c), (c, q), (q, s), (s, tg)]:
        f.link(a, b)
    for src in (q, tg):
        f.link(src, err, output=1)
    return f.build()


# ---------------------------------------------------------------- 3. Дайджест
def digest():
    f = Flow("Field Tracker — Дайджест за день", (
        "## Field Tracker — Дайджест (09:30 за вчера, 18:30 за сегодня)\n\n"
        "Утро / Вечер → Конфиг → Дата отчёта → Собрать дайджест → Текст дайджеста → Telegram\n\n"
        "Разделы: опоздания, ранние уходы, неявки, лицо не подтверждено, автозакрытые смены, смена устройства, "
        "подозрительные скачки, расхождение часов, ошибки приёма точек. Пустые разделы не показываются.\n\n"
        "Часовой пояс воркфлоу — Asia/Almaty (Settings).\n"
        "**Настроить:** chat_id в «Конфиг», credential Postgres и Telegram."))
    x = 0
    t1 = schedule(f, "Утро 09:30", {"field": "days", "daysInterval": 1, "triggerAtHour": 9, "triggerAtMinute": 30}, x,
                  "**Утро 09:30**\nОтчёт за вчерашний день.")
    f.nodes[-2]["position"] = [x, 200]
    f.nodes[-1]["position"] = [x - 30, -50]
    t2 = f.node("Вечер 18:30", "n8n-nodes-base.scheduleTrigger", V_SCHEDULE,
                {"rule": {"interval": [{"field": "days", "daysInterval": 1, "triggerAtHour": 18, "triggerAtMinute": 30}]}},
                x, y=440)
    f.sticky("**Вечер 18:30**\nОтчёт за сегодня — до конца рабочего дня.", x - 30, 560, height=120)
    c = config(f, {"supervisor_chat_id": "ВСТАВЬТЕ_CHAT_ID_СУПЕРВАЙЗЕРА",
                   "admin_chat_id": "ВСТАВЬТЕ_CHAT_ID_АДМИНА"}, x + 240,
               "**Конфиг**\nКуда слать дайджест и ошибки.")
    dd = code(f, "Дата отчёта", DIGEST_DATE_JS, x + 480,
              "**Дата отчёта**\nДо 12:00 по Астане — вчера, после — сегодня. Ручной запуск работает так же.")
    q = postgres(f, "Собрать дайджест",
                 "=select public.n8n_daily_digest('{{ $json.report_date }}'::date) as digest;", x + 720,
                 "**Собрать дайджест**\nОдин JSON со всеми разделами. Дата приходит из «Дата отчёта» в формате "
                 "yyyy-MM-dd.")
    tx = code(f, "Текст дайджеста", DIGEST_TEXT_JS, x + 960,
              "**Текст дайджеста**\nСобирает разделы, пропускает пустые. Длинный дайджест режется на несколько "
              "сообщений по целым разделам.")
    tg = telegram(f, "Отправить супервайзеру", "={{ $json.chat_id }}", "={{ $json.text }}", x + 1200,
                  "**Отправить супервайзеру**\nОбычный текст.")
    err = admin_error(f, x + 960)
    for a, b in [(t1, c), (t2, c), (c, dd), (dd, q), (q, tx), (tx, tg)]:
        f.link(a, b)
    for src in (q, tg):
        f.link(src, err, output=1)
    return f.build()


# ---------------------------------------------------------------- 4. Очистка селфи
def cleanup():
    f = Flow("Field Tracker — Очистка селфи", (
        "## Field Tracker — Очистка селфи (каждую ночь в 03:00)\n\n"
        "Расписание → Конфиг → Удалить старые селфи (Edge Function cleanup-selfies)\n\n"
        "Удаляет фото смен старше срока хранения (settings.selfie_retention_days, по умолчанию 90 дней). "
        "Эталоны лиц не трогает.\n"
        "Сообщение админу — только при ошибке.\n\n"
        "**Настроить:** cleanup_url и admin_chat_id в «Конфиг»; credential Header Auth: "
        "имя x-cron-secret, значение — тот же CRON_SECRET, что в секретах Supabase; credential Telegram."))
    x = 0
    t = schedule(f, "Каждую ночь 03:00", {"field": "days", "daysInterval": 1, "triggerAtHour": 3, "triggerAtMinute": 0}, x,
                 "**Расписание**\nНочью, когда смен нет.")
    c = config(f, {"cleanup_url": "https://<project-ref>.supabase.co/functions/v1/cleanup-selfies",
                   "admin_chat_id": "ВСТАВЬТЕ_CHAT_ID_АДМИНА"}, x + 240,
               "**Конфиг**\ncleanup_url — адрес функции cleanup-selfies вашего проекта Supabase.\n"
               "Секрет сюда НЕ пишем — он в credential Header Auth.")
    h = f.node("Удалить старые селфи", "n8n-nodes-base.httpRequest", V_HTTP,
               {"method": "POST", "url": "={{ $json.cleanup_url }}",
                "authentication": "genericCredentialType", "genericAuthType": "httpHeaderAuth",
                "options": {"timeout": 120000}},
               x + 480, cred=CRON_CRED, on_error="continueErrorOutput",
               note="**Удалить старые селфи**\nPOST в cleanup-selfies с заголовком x-cron-secret.\n"
                    "Ответ {deleted: N}.\n401 — секрет в credential не совпадает с CRON_SECRET в Supabase.")
    err = admin_error(f, x + 720)
    for a, b in [(t, c), (c, h)]:
        f.link(a, b)
    f.link(h, err, output=1)
    return f.build()


def main():
    files = {
        "alerts.json": alerts(),
        "auto-close.json": autoclose(),
        "daily-digest.json": digest(),
        "cleanup-selfies.json": cleanup(),
    }
    for name, wf in files.items():
        path = OUT / name
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(wf, fh, ensure_ascii=False, indent=2)
            fh.write("\n")
        with open(path, encoding="utf-8") as fh:
            json.load(fh)  # round-trip
        print(f"OK {name}: {sum(1 for n in wf['nodes'] if n['type'] != 'n8n-nodes-base.stickyNote')} нод")


if __name__ == "__main__":
    main()
