// n8n-воркфлоу: структура JSON и код Code-нод на настоящих ответах SQL-функций n8n_*.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DateTime } from 'luxon';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROOT } from '../local/db';
import { asUser, Fixtures, makeFixtures, makeWorkerWithDevice, pool, q, startShiftAt } from '../local/helpers';

type Node = { name: string; type: string; typeVersion: number; parameters: any; credentials?: any; onError?: string };
type Workflow = { name: string; nodes: Node[]; connections: Record<string, { main: { node: string }[][] }>; settings: any };

const FILES = ['alerts.json', 'auto-close.json', 'daily-digest.json', 'cleanup-selfies.json'];
const load = (f: string): Workflow => JSON.parse(readFileSync(join(ROOT, 'n8n', f), 'utf8'));
const node = (wf: Workflow, name: string) => wf.nodes.find((n) => n.name === name)!;

type Item = { json: any };
/** Выполняет код Code-ноды так, как это делает n8n (режим «Run Once for All Items»). */
function runCode(js: string, input: Item[], refs: Record<string, Item[]>, paired?: (i: number) => Item): Item[] {
  const $input = { all: () => input, first: () => input[0] };
  const $ = (name: string) => {
    const items = refs[name];
    if (!items && !paired) throw new Error(`Referenced node doesn't exist: ${name}`);
    return { first: () => items[0], all: () => items, itemMatching: (i: number) => paired!(i) };
  };
  return new Function('$input', '$', 'DateTime', js)($input, $, DateTime);
}

const asN8n = <T>(sql: string) => asUser(null, async (c) => (await c.query(sql)).rows as T[], 'n8n_service');

let f: Fixtures;
beforeAll(async () => {
  f = await makeFixtures();
});
afterAll(() => pool.end());

describe('структура JSON', () => {
  it.each(FILES)('%s: версии нод, credentials-заглушки, ошибки уходят админу, часовой пояс', (file) => {
    const wf = load(file);
    expect(wf.settings.timezone).toBe('Asia/Almaty');
    const versions: Record<string, number> = {
      'n8n-nodes-base.scheduleTrigger': 1.2, 'n8n-nodes-base.set': 3.4, 'n8n-nodes-base.postgres': 2.5,
      'n8n-nodes-base.code': 2, 'n8n-nodes-base.telegram': 1.2, 'n8n-nodes-base.httpRequest': 4.2,
      'n8n-nodes-base.stickyNote': 1,
    };
    for (const n of wf.nodes) {
      expect(versions[n.type], `${n.name}: неизвестный тип ${n.type}`).toBe(n.typeVersion);
      for (const c of Object.values(n.credentials ?? {}) as { id: string }[]) expect(c.id).toBe('REPLACE_ME');
      if (['n8n-nodes-base.postgres', 'n8n-nodes-base.httpRequest'].includes(n.type)) {
        expect(n.onError).toBe('continueErrorOutput');
        expect(wf.connections[n.name].main[1].map((l) => l.node)).toContain('Ошибка → админу');
      }
    }
    // в файлах нет реальных секретов
    const raw = readFileSync(join(ROOT, 'n8n', file), 'utf8');
    expect(raw).not.toMatch(/\d{8,10}:[A-Za-z0-9_-]{30,}/); // токен бота
    expect(raw).not.toMatch(/eyJ[A-Za-z0-9_-]{20,}\./); // JWT
  });
});

describe('Алерты', () => {
  it('SQL → текст → id отправленных: один блок на событие, ссылка на смену, время по Астане', async () => {
    const wf = load('alerts.json');
    const w = await makeWorkerWithDevice(f);
    const started = await startShiftAt(w.id, w.token);
    expect(started.ok).toBe(true);
    const shift = started.shift as { id: string };
    // тишина 20 минут → «пропал сигнал»
    await q(`update shifts set started_at = now() - interval '20 minutes', last_seen_at = now() - interval '20 minutes',
             last_point_at = now() - interval '20 minutes' where id = $1`, [shift.id]);
    const [{ inserted }] = await asN8n<{ inserted: number }>(node(wf, 'Найти новые события').parameters.query);
    expect(inserted).toBeGreaterThanOrEqual(1);

    const rows = await asN8n<any>(node(wf, 'Неотправленные алерты').parameters.query);
    const mine = rows.filter((r) => r.shift_id === shift.id);
    expect(mine.map((r) => r.type)).toContain('signal_lost');

    const cfg = [{ json: { supervisor_chat_id: '-100123', admin_chat_id: '42', panel_url: 'https://panel.example.kz/' } }];
    const messages = runCode(node(wf, 'Текст алертов').parameters.jsCode, mine.map((json) => ({ json })), { 'Конфиг': cfg });
    expect(messages).toHaveLength(1);
    const text: string = messages[0].json.text;
    expect(text).toContain('Пропал сигнал');
    expect(text).toContain(`https://panel.example.kz/shifts?shift=${shift.id}`);
    expect(text).toMatch(/последние в \d{2}:\d{2}/);
    expect(messages[0].json.chat_id).toBe('-100123');
    expect(messages[0].json.event_ids.length).toBe(mine.length);

    // Telegram принял сообщение → собираем id → отмечаем → повторно не приходят
    const sent = runCode(node(wf, 'Собрать id').parameters.jsCode, [{ json: { ok: true } }], {}, () => messages[0]);
    expect(sent[0].json.ids).toEqual(messages[0].json.event_ids);
    const markSql = (node(wf, 'Отметить отправленными').parameters.query as string)
      .slice(1).replace("{{ $json.ids.join(',') }}", sent[0].json.ids.join(','));
    await asN8n(markSql);
    const again = (await asN8n<any>(node(wf, 'Неотправленные алерты').parameters.query)).filter((r) => r.shift_id === shift.id);
    expect(again).toHaveLength(0);
  });

  it('пустой ответ — ничего не шлём; много событий — режем на сообщения ≤ 3500 символов', () => {
    const js = load('alerts.json').nodes.find((n) => n.name === 'Текст алертов')!.parameters.jsCode;
    const cfg = { 'Конфиг': [{ json: { supervisor_chat_id: '1', panel_url: '' } }] };
    expect(runCode(js, [], cfg)).toEqual([]);
    const many = Array.from({ length: 80 }, (_, i) => ({
      json: { id: i + 1, type: i % 2 ? 'face_mismatch' : 'no_fix', full_name: `Сотрудник ${i}`, tab_number: String(1000 + i),
              zone_name: 'Север', shift_id: null, payload: { kind: 'start', minutes_without_gps: 12 } },
    }));
    const out = runCode(js, many, cfg);
    expect(out.length).toBeGreaterThan(1);
    for (const m of out) expect(m.json.text.length).toBeLessThanOrEqual(3500);
    expect(out.flatMap((m) => m.json.event_ids)).toHaveLength(80);
  });
});

describe('Дайджест', () => {
  it('дата отчёта: утром — вчера, вечером — сегодня', () => {
    const js = load('daily-digest.json').nodes.find((n) => n.name === 'Дата отчёта')!.parameters.jsCode;
    const [{ json }] = runCode(js, [], {});
    const now = DateTime.now().setZone('Asia/Almaty');
    const expected = (now.hour < 12 ? now.minus({ days: 1 }) : now).toFormat('yyyy-MM-dd');
    expect(json.report_date).toBe(expected);
  });

  it('текст из настоящего n8n_daily_digest: пустой день и день с нарушениями', async () => {
    const wf = load('daily-digest.json');
    const js = node(wf, 'Текст дайджеста').parameters.jsCode;
    const cfg = { 'Конфиг': [{ json: { supervisor_chat_id: '1' } }] };
    const sqlFor = (d: string) => (node(wf, 'Собрать дайджест').parameters.query as string).slice(1).replace('{{ $json.report_date }}', d);

    const [empty] = await asN8n<any>(sqlFor('2020-01-04')); // суббота, ещё никого нет
    const t1 = runCode(js, [{ json: empty }], { ...cfg, 'Дата отчёта': [{ json: { report_date: '2020-01-04', report_label: 'вчера' } }] });
    expect(t1[0].json.text).toContain('Дайджест за 04.01.2020');
    expect(t1[0].json.text).toContain('Нарушений нет');

    const fake = {
      digest: {
        late: [{ full_name: 'Иванов И.', tab_number: '1001', minutes: 25 }],
        early_leave: [], absent: [{ full_name: 'Петров П.', tab_number: '1002' }],
        face_not_confirmed: [{ full_name: 'Сидоров С.', tab_number: '1003', face_status: 'mismatch' }],
        auto_closed: [], device_changed: [], suspicious_jump: [{ full_name: 'Иванов И.', tab_number: '1001', distance_m: 2100.4, speed_kmh: 252.1 }],
        clock_skew: [], ingest_internal_errors: 2,
      },
    };
    const t2 = runCode(js, [{ json: fake }], { ...cfg, 'Дата отчёта': [{ json: { report_date: '2026-10-07', report_label: 'сегодня на 18:30' } }] });
    const text = t2.map((m) => m.json.text).join('\n');
    expect(text).toContain('Опоздания: 1');
    expect(text).toContain('Иванов И. (таб. 1001) — 25 мин');
    expect(text).toContain('Неявки: 1');
    expect(text).toContain('лицо не совпало');
    expect(text).toContain('2100 м, 252 км/ч');
    expect(text).toContain('Ошибок приёма точек: 2');
    expect(text).not.toContain('Ранние уходы');
  });
});

describe('Автозакрытие', () => {
  it('ничего не закрыто — нет сообщения; закрыто — сводка', () => {
    const js = load('auto-close.json').nodes.find((n) => n.name === 'Сводка')!.parameters.jsCode;
    const cfg = { 'Конфиг': [{ json: { supervisor_chat_id: '1' } }] };
    expect(runCode(js, [], cfg)).toEqual([]);
    const out = runCode(js, [{ json: { shift_id: 'x', full_name: 'Иванов И.', tab_number: '1001',
      started_at: new Date('2026-10-06T03:00:00Z'), ended_at: new Date('2026-10-06T12:30:00Z') } }], cfg);
    expect(out[0].json.text).toContain('Закрыто забытых смен: 1');
    expect(out[0].json.text).toContain('начало 06.10 08:00, окончание 06.10 17:30');
  });
});
