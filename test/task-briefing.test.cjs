'use strict';
const { test, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-brief-'));
process.env.DSH_HOME = home;
after(() => fs.rmSync(home, { recursive: true, force: true }));
const { handleMonitor } = require('../lib/mobile/monitor.js');
const { observeCompletionEvent } = require('../lib/mobile/completion.js');
const { recordLastTurn } = require('../lib/mobile/session-last-turn.js');
const { setWorkspaceScopeResolver } = require('../lib/mobile/sessions.js');
const { resetArchivedSessionIdsForTest } = require('../lib/mobile/session-flags.js');
const { STALL_MS } = require('../lib/mobile/task-progress.js');
const { briefWindow, buildBriefing } = require('../lib/mobile/briefing.js');

afterEach(() => { setWorkspaceScopeResolver(null); resetArchivedSessionIdsForTest(); });

const ok = value => ({ result: { ok: true, value } });
function host(items, history = () => ({ events: [] })) {
  const reads = [];
  return { reads, get: () => ({ list: () => [] }), apiProxy: {
    workspace: { list: () => ok({ items: [], archivedSessionIds: ['archived'] }) },
    sessions: { list: () => ok({ items }), history: async ({ payload }, signal) => {
      reads.push(payload.sessionId);
      return ok(await history(payload, signal));
    } },
  } };
}
function session(sessionId, overrides = {}) {
  return { sessionId, cwd: '/project', updatedAt: Date.now() - 5000,
    projections: { values: { title: sessionId } }, ...overrides };
}
async function get(ctx, query = '', expected = 200) {
  const res = { writeHead(status) { this.status = status; }, end(payload) { this.body = JSON.parse(payload); } };
  await handleMonitor(ctx, { headers: {}, url: '/api/mobile/v1/monitor' + query }, res);
  assert.equal(res.status, expected, JSON.stringify(res.body));
  return res.body;
}

test('十分钟无进展只触发一次 revision 更新，真实增量解除，等待确认不触发', async t => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  const row = session('long-running', { running: true, updatedAt: now - STALL_MS + 1 });
  const ctx = host([row]);
  const start = await get(ctx);
  assert.equal(start.items[0].stalledSince, undefined);
  t.mock.timers.tick(1);
  const idle = await get(ctx, '?rev=' + start.revision);
  assert.equal(idle.items[0].stalledSince, row.updatedAt);
  t.mock.timers.tick(30000);
  assert.equal((await get(ctx, '?rev=' + idle.revision)).unchanged, true);
  observeCompletionEvent(ctx, row.sessionId, { type: 'assistant/chunk' });
  assert.equal((await get(ctx, '?rev=' + idle.revision)).items[0].stalledSince, undefined);
  assert.deepEqual(ctx.reads, []);
  t.mock.timers.tick(STALL_MS);
  row.pendingInteraction = 'approval';
  assert.equal((await get(ctx)).items[0].stalledSince, undefined);
  delete row.pendingInteraction;
  assert.equal((await get(ctx)).items[0].stalledSince, undefined);
});

test('子代理的实时进展和等待答复会抑制父任务告警，按宿主隔离', async () => {
  const old = { updatedAt: Date.now() - STALL_MS * 2 };
  const list = [session('root', old), session('child', { ...old, origin: 'subagent', parentSessionId: 'root' }),
    session('grandchild', { ...old, origin: 'subagent', parentSessionId: 'child', running: true })];
  const ctx = host(list);
  observeCompletionEvent(ctx, 'grandchild', { type: 'tool/result', time: Date.now() });
  assert.equal((await get(ctx)).items[0].stalledSince, undefined);
  const other = host(list);
  assert.equal((await get(other)).items[0].stalledSince, old.updatedAt);
  list[2].pendingInteraction = 'question';
  assert.equal((await get(other)).items[0].stalledSince, undefined);
});

test('简报使用独立时间窗口，保留先失败后成功，统计明确检查结果、文件与用量，过滤工作区', async () => {
  const now = Date.now();
  const event = (seq, type, data, time = now - 6000 + seq) => ({ seq, type, data: { turn: 2, ...data }, time });
  const data = [
    event(1, 'turn/end', { turn: 1, reason: { kind: 'error' } }),
    event(2, 'turn/start', {}),
    event(3, 'tool/call', { callId: 'run', name: 'bash', arguments: { command: 'npm test' } }),
    event(4, 'tool/result', { toolCallId: 'run', message: { content: [] }, meta: { exitCode: 0 } }),
    event(5, 'tool/result', { toolCallId: 'change', message: { content: [] },
      meta: { diffs: [{ path: 'private.txt', oldText: 'a', newText: 'b' }] } }),
    event(6, 'assistant/message', { usage: { inputTokens: 20, cacheReadTokens: 3, outputTokens: 4 },
      message: { role: 'assistant', content: [{ type: 'text', text: 'private message' }] } }),
    event(7, 'turn/end', { reason: { kind: 'completed' } }),
    event(8, 'turn/end', { turn: 3, reason: { kind: 'error' } }, now - 100),
    event(9, 'turn/end', { turn: 4, reason: { kind: 'error' } }, now - 100000),
  ];
  const ctx = host([session('s'), session('outside', { cwd: '/project2' }), session('archived'),
    session('child', { origin: 'subagent' }), session('old', { updatedAt: now - 100000, pendingInteraction: 'question' })],
    () => ({ events: [...data, data[5]].map(event => ({ event })) }));
  setWorkspaceScopeResolver(() => ['/project']);
  const { brief, items } = await get(ctx, '?briefAgeMs=30000&briefEndAgeMs=2000');
  assert.equal(items, undefined);
  assert.deepEqual(ctx.reads, ['s']);
  assert.equal(brief.partial, false);
  assert.equal(brief.rows.length, 2);
  const result = brief.rows.find(row => row.sessionId === 's');
  assert.equal(result.completed, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.tokens, 27);
  assert.equal(result.files, 1);
  assert.deepEqual(result.checks, { passed: 1, failed: 0 });
  assert.equal(brief.rows.find(row => row.sessionId === 'old').pending, 'question');
  assert.doesNotMatch(JSON.stringify(brief), /private|outside/);
  setWorkspaceScopeResolver(() => []);
  assert.deepEqual((await get(ctx)).items, []);
  assert.deepEqual((await get(ctx, '?briefAgeMs=30000')).brief.rows, []);
});

test('历史读取有上限，失败或截断显式说明，仍保留已知结局', async () => {
  const ctx = host(Array.from({ length: 20 }, (_, i) => session('task' + i)), payload => {
    if (payload.sessionId === 'task0') throw Error('unavailable');
    return { hasMore: true, events: [] };
  });
  recordLastTurn(ctx, 'task0', { turn: 1, endedAt: Date.now() - 1000, status: 'failed' });
  const { brief } = await get(ctx, '?briefAgeMs=60000');
  assert.equal(ctx.reads.length, 12);
  assert.equal(brief.partial, true);
  assert.equal(brief.rows.find(r => r.sessionId === 'task0').failed, 1);
  assert.equal(brief.rows.every(row => row.partial), true);
});

test('简报边界只接受近七天的有效区间，普通监控不扫描历史', async () => {
  const ctx = host([session('task')]);
  for (const query of ['?briefAgeMs=0', '?briefEndAgeMs=5', '?briefAgeMs=10&briefEndAgeMs=10',
    '?briefAgeMs=abc', '?briefAgeMs=604800001']) await get(ctx, query, 400);
  assert.deepEqual(briefWindow(new URLSearchParams('briefAgeMs=100&briefEndAgeMs=10'), 500), { since: 400, until: 490 });
  await get(ctx);
  assert.deepEqual(ctx.reads, []);
});

test('手机离开时停止扫描，即使历史接口没有响应取消信号', { timeout: 1000 }, async () => {
  const controller = new AbortController();
  const rows = [session('a'), session('b'), session('c')];
  const ctx = host(rows, () => new Promise(() => {}));
  const pending = buildBriefing(ctx, rows, { since: 0, until: Date.now() }, () => undefined, controller.signal);
  controller.abort();
  const result = await pending;
  assert.equal(result.partial, true);
  assert.equal(ctx.reads.length, 2);
});

test('文件按结果时间归入左开右闭的离开窗口，保留更早调用，缺失调用明确提示', async () => {
  const rows = [session('work', { running: true })];
  const events = [];
  for (const time of [10, 11, 20, 21]) {
    const id = String(time);
    events.push({ type: 'tool/call', time: 1, seq: time, data: { turn: 1, name: 'edit', callId: id,
      arguments: { file_path: id + '.md' } } });
    events.push({ type: 'tool/result', time, seq: time + 100, data: { turn: 1, message: { toolCallId: id } } });
  }
  const ctx = host(rows, () => ({ events }));
  const read = () => buildBriefing(ctx, rows, { since: 10, until: 20 }, () => undefined);
  const brief = await read();
  assert.equal(brief.rows[0].files, 2);
  assert.equal(brief.partial, false);
  events.splice(2, 1);
  const missing = await read();
  assert.equal(missing.rows[0].files, 1);
  assert.equal(missing.partial, true);
});

test('历史有同轮完整结局时简报不会被旧版缺帧记录覆盖', async () => {
  const end = Date.now() - 1000;
  const summary = session('legacy-incomplete-brief', { updatedAt: end });
  const ctx = host([summary], () => ({ events: [
    { type: 'turn/start', seq: 1, time: end - 200, data: { turn: 3 } },
    { type: 'assistant/message', seq: 2, time: end - 100, data: { turn: 3, message: { role: 'assistant', content: [] } } },
    { type: 'turn/end', seq: 3, time: end, data: { turn: 3, reason: { kind: 'completed' } } },
  ] }));
  recordLastTurn(ctx, summary.sessionId, { turn: 3, endedAt: end, status: 'incomplete' });
  const brief = await buildBriefing(ctx, [summary], { since: end - 300, until: end }, () => undefined);
  assert.deepEqual([brief.rows[0].completed, brief.rows[0].incomplete], [1, 0]);
});
