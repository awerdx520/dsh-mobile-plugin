'use strict';
const { test, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-watch-'));
process.env.DSH_HOME = home;
after(() => fs.rmSync(home, { recursive: true, force: true }));
const { handleMonitor } = require('../lib/mobile/monitor.js');
const { handleSessionChanges } = require('../lib/mobile/session-changes.js');
const { setWorkspaceScopeResolver } = require('../lib/mobile/sessions.js');
const { resetArchivedSessionIdsForTest } = require('../lib/mobile/session-flags.js');
afterEach(() => { setWorkspaceScopeResolver(null); resetArchivedSessionIdsForTest(); });

const now = Date.now();
const start = now - 62 * 60000;
const e = (type, seq, data = {}) => ({ type, seq, time: start + seq * 100, data: { turn: 7, ...data } });
function call(seq, name, args, success = true) {
  return [e('tool/call', seq, { name, arguments: args, callId: 'id' + seq }),
    e('tool/result', seq + 1, { message: { toolCallId: 'id' + seq, content: [], isError: !success } })];
}
function history(file = 'src/x.ts') {
  return [e('turn/start', 1), e('request/header', 2, { header: { config: { provider: 'local', model: 'model-x' } } }),
    e('assistant/message', 3, { usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: 4 }, message: { role: 'assistant', content: [] } }),
    e('tool/result', 4, { message: { source: { callId: 'write-1' } }, meta: { diffs: [
      { path: file, oldText: 'first\nsecret', newText: 'first\nsecond\nthird' }] } }),
    ...call(5, 'todo_write', { todos: [{ status: 'completed', content: 'done' }, { status: 'pending', content: 'check' }] }),
    ...call(7, 'bash', { command: 'npm test', private: 'hidden' }, false),
    ...call(9, 'bash', { private: 'hidden', command: 'npm test' }, false),
    ...call(11, 'bash', { command: 'npm test', private: 'hidden' }, false)];
}
const ok = value => ({ result: { ok: true, value } });
function fixture(data) {
  const reads = [];
  const items = Object.keys(data).map(sessionId => ({ sessionId, updatedAt: now, running: true, cwd: '/ws',
    projections: { values: { title: 'title-' + sessionId } } }));
  return { reads, items, get: () => ({ list: () => [] }), apiProxy: {
    workspace: { list: () => ok({ items: [], archivedSessionIds: ['archive'] }) },
    sessions: { list: () => ok({ items }), history: async ({ payload }) => {
      reads.push(payload.sessionId);
      return ok({ events: data[payload.sessionId] });
    } },
  } };
}
async function get(ctx, query = 'watch=1', handler = handleMonitor, expected = 200) {
  const res = { writeHead(code) { this.status = code; }, end(raw) { this.body = JSON.parse(raw); } };
  await handler(ctx, { headers: {}, url: '/?' + query }, res);
  assert.equal(res.status, expected, JSON.stringify(res.body));
  return res.body;
}

test('只在明确请求守护时读取运行轮，结果去重、复用并随 revision 更新', async () => {
  const events = history();
  const ctx = fixture({ a: [...events, events.at(-1)], stopped: history() });
  ctx.items[1].running = false;
  const plain = await get(ctx, '');
  assert.deepEqual(ctx.reads, []);
  const page = await get(ctx, 'watch=1&rev=' + plain.revision);
  const { watch } = page.items[0];
  assert.equal(watch.turn, 7);
  assert.equal(watch.failureCount, 3);
  assert.equal(watch.repeatCount, 3);
  assert.equal(watch.tokens, 34);
  assert.ok(watch.minutes >= 61);
  assert.doesNotMatch(JSON.stringify(page), /hidden|secret|npm test/);
  assert.equal((await get(ctx, 'watch=1&rev=' + page.revision)).unchanged, true);
  assert.deepEqual(ctx.reads, ['a']);
});
test('并行修改按实际路径比对，忽略失败写入、其它工作树、已归档和不可见会话', async () => {
  const ctx = fixture({ a: history(), b: history('/ws/src/x.ts'), c: history(), archive: history(), denied: history(),
    failed: [e('turn/start', 1), ...call(2, 'edit', { file_path: 'src/x.ts' }, false)] });
  ctx.items[2].cwd = '/ws/worktree';
  ctx.items[4].cwd = '/other';
  setWorkspaceScopeResolver(() => ['/ws']);
  const result = await get(ctx);
  const a = result.items.find(row => row.sessionId === 'a').watch;
  assert.equal(a.overlaps.length, 1);
  assert.equal(a.overlaps[0].sessionId, 'b');
  assert.equal(a.overlaps[0].turn, 7);
  assert.equal(a.overlaps[0].path, 'src/x.ts');
  assert.equal(a.overlaps[0].otherPath, '/ws/src/x.ts');
  assert.equal(result.items.find(row => row.sessionId === 'c').watch.overlaps, undefined);
  assert.ok(!ctx.reads.includes('denied') && !ctx.reads.includes('archive'));
  setWorkspaceScopeResolver(() => []);
  assert.deepEqual((await get(ctx)).items, []);
});
test('未结束的最新轮才计算守护，后续成功清除失败，参数不同不算重复', async () => {
  const ctx = fixture({ a: [...history(), ...call(15, 'bash', { command: 'go test' })],
    b: [...history(), e('turn/end', 15, { reason: { kind: 'completed' } })],
    c: [...history(), e('turn/start', 18, { turn: 8 })] });
  const { items } = await get(ctx);
  assert.equal(items[0].watch.failureCount, 0);
  assert.equal(items[0].watch.repeatCount, 1);
  assert.equal(items[0].watch.overlaps, undefined);
  assert.equal(items[1].watch, undefined);
  assert.equal(items[2].watch.turn, 8);
  assert.equal(items[2].watch.tokens, undefined);
});

test('报告按轮汇总模型、实际改动、耗时、工具重试、检查及未完成项，不含正文和参数', async () => {
  const events = [...history(), e('turn/end', 13, { reason: { kind: 'completed' } }),
    e('turn/start', 14, { turn: 8 }), e('assistant/message', 15, { turn: 8, usage: { inputTokens: 999 } })];
  const ctx = fixture({ a: events });
  const { report, files } = await get(ctx, 'sessionId=a&turn=7&report=only', handleSessionChanges);
  assert.equal(files, undefined);
  assert.equal(report.status, 'completed');
  assert.equal(report.durationMs, 1200);
  assert.equal(report.tokens, 34);
  assert.equal(report.models[0].model, 'model-x');
  assert.deepEqual(report.files, [{ path: 'src/x.ts', removed: 1, added: 2 }]);
  assert.deepEqual(report.checks, { passed: 0, failed: 3 });
  assert.deepEqual(report.failures, [{ tool: 'bash', count: 3, retries: 2 }]);
  assert.deepEqual(report.remaining, ['check']);
  assert.doesNotMatch(JSON.stringify(report), /secret|hidden|npm test/);
  const full = await get(ctx, 'sessionId=a&turn=7&report=1', handleSessionChanges);
  assert.equal(full.files[0].oldText, 'first\nsecret');
  assert.equal(full.report.tokens, 34);
  setWorkspaceScopeResolver(() => ['/unrelated']);
  await get(ctx, 'sessionId=a&turn=7&report=1', handleSessionChanges, 403);
});

test('单次检查限制并发与会话数，个别读取失败时清单仍然可用', async () => {
  const ctx = fixture(Object.fromEntries(Array.from({ length: 23 }, (_, i) => [String(i), history()])));
  let running = 0, peak = 0, count = 0;
  ctx.apiProxy.sessions.history = async () => {
    const id = ++count;
    peak = Math.max(peak, ++running);
    await new Promise(resolve => setImmediate(resolve));
    running--;
    if (id === 1) throw Error('offline');
    return ok({ events: history().slice(1) });
  };
  const { items } = await get(ctx);
  assert.equal(peak, 2);
  assert.equal(count, 16);
  assert.equal(items.filter(i => i.watchIncomplete).length, 8);
  assert.equal(items.filter(i => i.watch?.partial).length, 15);
  assert.ok(items.every(i => (i.watch?.overlaps?.length || 0) <= 12 && i.watch?.minutes === undefined));
});

test('取消调用终止连续失败，不误计为失败检查，未知轮次不生成空白报告', async () => {
  const pair = call(13, 'bash', { command: 'npm test' }, false);
  pair[1].data.error = { code: 'interrupted' };
  const ctx = fixture({ a: [...history(), ...pair] });
  const { items } = await get(ctx);
  assert.equal(items[0].watch.failureCount, 0);
  const { report } = await get(ctx, 'sessionId=a&turn=7&report=only', handleSessionChanges);
  assert.deepEqual(report.checks, { passed: 0, failed: 3 });
  assert.equal(report.status, 'open');
  assert.equal((await get(ctx, 'sessionId=a&turn=9&report=only', handleSessionChanges)).report, null);
});

test('分开统计测试、构建和类型检查，不用复合命令退出码冒充测试成功，先筛未完成再裁剪清单', async () => {
  function command(seq, cmd, exitCode) {
    const pair = call(seq, 'exec_command', { cmd });
    pair[1].data.meta = { exitCode };
    return pair;
  }
  const todos = [...Array(21).fill({ content: 'done', status: 'completed' }), { content: 'later', status: 'pending' }];
  const ctx = fixture({ a: [...history(), ...command(13, 'npm run build', 0), ...command(15, 'pnpm exec tsc --noEmit', 1),
    ...command(17, 'npm test || true', 0), ...command(19, 'go test', undefined), ...call(21, 'todo_write', { todos }),
    e('turn/end', 23, { reason: { kind: 'error' } })] });
  const { report } = await get(ctx, 'sessionId=a&turn=7&report=only', handleSessionChanges);
  assert.equal(report.status, 'failed');
  assert.deepEqual(report.remaining, ['later']);
  assert.deepEqual(report.checkGroups, [
    { kind: 'test', passed: 0, failed: 3 }, { kind: 'build', passed: 1, failed: 0 }, { kind: 'typecheck', passed: 0, failed: 1 },
  ]);
  assert.deepEqual(report.checks, { passed: 1, failed: 4 });
});

test('工作区限定同时裁剪报告和改动快照，缓存的重叠关系不能跨设备复用', async () => {
  const ctx = fixture({ a: history('../other/secret.ts'), b: history('/other/secret.ts') });
  const unrestricted = await get(ctx);
  assert.equal(unrestricted.items[0].watch.overlaps.length, 1);
  setWorkspaceScopeResolver(() => ['/ws']);
  const scoped = await get(ctx);
  assert.equal(scoped.items[0].watch.overlaps, undefined);
  const full = await get(ctx, 'sessionId=a&turn=7&report=1', handleSessionChanges);
  assert.deepEqual(full.files, []);
  assert.deepEqual(full.report.files, []);
  assert.equal(full.report.partial, true);
  assert.equal(full.truncated, true);
  assert.doesNotMatch(JSON.stringify(full), /secret/);
});

function terminal(seq, text, args = {}, name = 'bash') {
  const [start, end] = call(seq, name, JSON.stringify({ command: 'npm test', ...args }));
  end.data = {
    meta: { cwd: '/ws' },
    message: { role: 'tool', source: { kind: 'tool', callId: start.data.callId },
      isError: false, content: [{ type: 'text', text }] },
  };
  return [start, end];
}

test('DSH 前台退出标记在守护、报告与简报使用相同判据', async () => {
  const { buildBriefing } = require('../lib/mobile/briefing.js');
  const events = [e('turn/start', 1), ...[2, 4, 6].flatMap(i => terminal(i, 'failed\n[exit code: 1]'))];
  const ctx = fixture({ a: events });
  assert.equal((await get(ctx)).items[0].watch.failureCount, 3);
  const { report } = await get(ctx, 'sessionId=a&turn=7&report=only', handleSessionChanges);
  assert.deepEqual(report.failures, [{ tool: 'bash', count: 3, retries: 2 }]);
  assert.deepEqual(report.checks, { passed: 0, failed: 3 });
  const brief = await buildBriefing(ctx, ctx.items, { since: start, until: now }, () => undefined);
  assert.deepEqual(brief.rows[0].checks, report.checks);
});

test('前台命令区分正常返回、信号、超时、取消、后台任务和未知文本，结构化结果优先', async () => {
  const explicit = terminal(18, 'log\n[exit code: 2]');
  explicit[1].data.meta.exitCode = 0;
  const events = [e('turn/start', 1),
    ...terminal(2, 'ok'), ...terminal(4, 'log\n[killed by signal: SIGTERM]'),
    ...terminal(6, 'log\n[timed out after 50ms]', {}, 'pwsh'),
    ...terminal(8, 'log\n[stopped: cancelled]\n[killed by signal: SIGTERM]'),
    ...terminal(10, 'started background job 2', { run_in_background: true }),
    ...terminal(12, 'log\n[still running after 5ms; moved to background job 3]'),
    ...terminal(14, 'log\n[exit code: 1]\nmore'), ...call(16, 'bash', { command: 'npm test' }), ...explicit];
  const { report } = await get(fixture({ a: events }), 'sessionId=a&turn=7&report=only', handleSessionChanges);
  assert.deepEqual(report.checks, { passed: 3, failed: 2 });
});

test('失败后才开始的同参数调用才计为重试，同一调用的两种开始信封只计算一次', async () => {
  const [a, failed] = terminal(2, 'oops\n[exit code: 1]');
  const [b, ok] = terminal(4, 'ok');
  const announced = e('assistant/message', 3, { message: { content: [
    { type: 'tool-call', id: b.data.callId, name: b.data.name, arguments: b.data.arguments },
  ] } });
  const run = async parallel => {
    const events = [e('turn/start', 1), a, ...(parallel ? [announced] : []), { ...failed, seq: 4 },
      { ...b, seq: 5 }, { ...ok, seq: 6 }];
    const { report } = await get(fixture({ a: events }), 'sessionId=a&turn=7&report=only', handleSessionChanges);
    return report.failures[0].retries;
  };
  assert.equal(await run(true), 0);
  assert.equal(await run(false), 1);
});

test('跨页运行轮保留时长、已知路径和累计用量，重复页不叠加，下一轮从头开始', async t => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const usage = (seq, inputTokens) => e('assistant/message', seq, { usage: { inputTokens } });
  const data = { a: [...history().slice(0, 4), usage(5, 99964), usage(6, 1)], b: history() };
  const ctx = fixture(data);
  const read = async () => (await get(ctx)).items.find(i => i.sessionId === 'a').watch;
  assert.equal((await read()).tokens, 99999);
  t.mock.timers.tick(65000);
  data.a = [usage(6, 1), usage(7, 1), usage(7, 1)];
  const after = await read();
  assert.equal(after.tokens, 100000);
  assert.ok(after.minutes >= 62);
  assert.equal(after.partial, true);
  assert.equal(after.overlaps.length, 1);
  assert.equal(after.through, undefined);
  ctx.items[0].updatedAt++;
  assert.equal((await read()).tokens, 100000);
  ctx.items[0].updatedAt++;
  data.a = [e('turn/start', 8, { turn: 8 })];
  assert.equal((await read()).tokens, undefined);
  assert.equal((await read()).overlaps, undefined);
});

test('跨批次关联只用近期仍可见的运行会话，暂缺后恢复，过期或结束后移除', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Math.floor(now / 72000) * 72000 });
  for (const n of [17, 32, 48]) {
    const data = Object.fromEntries(Array.from({ length: n }, (_, i) =>
      ['s' + i, history(i === 0 || i === n - 1 ? 'shared' : String(i)).slice(0, 4)]));
    const ctx = fixture(data);
    let matched = false;
    for (let i = 0; i < 4; i++) {
      const { items } = await get(ctx);
      if (items.some(item => item.watch?.overlaps?.length)) matched = true;
      t.mock.timers.tick(12000);
    }
    assert.equal(matched, true);
    assert.ok(ctx.reads.length <= 4 * 16);
  }
  const data = { a: history(), b: history() };
  const ctx = fixture(data);
  await get(ctx);
  data.b = null;
  ctx.items[1].updatedAt++;
  const gap = await get(ctx);
  assert.equal(gap.items[1].watchIncomplete, true);
  assert.equal(gap.items[0].watch.overlaps.length, 1);
  t.mock.timers.tick(60000);
  assert.equal((await get(ctx)).items[0].watch.overlaps, undefined);
  data.b = history();
  assert.equal((await get(ctx)).items[0].watch.overlaps.length, 1);
  ctx.items[1].running = false;
  assert.equal((await get(ctx)).items[0].watch.overlaps, undefined);
});

test('同版本两端共用历史读取，单端取消不影响另一端，全部退出会终止读取', async () => {
  const { watchTasks } = require('../lib/mobile/task-watch.js');
  const ctx = fixture({ a: [], b: [], c: [], d: [] });
  const summaries = new Map(ctx.items.map(item => [item.sessionId, item]));
  const scan = cancel => {
    const items = ctx.items.map(item => ({ ...item }));
    return watchTasks(ctx, items, summaries, undefined, cancel.signal).then(() => items);
  };
  const signals = [];
  let active = 0, peak = 0;
  ctx.apiProxy.sessions.history = async (_, signal) => {
    signals.push(signal);
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    assert.equal(signal.aborted, false);
    return ok({ events: history() });
  };
  const first = new AbortController();
  const pending = scan(first);
  const other = scan(new AbortController());
  first.abort();
  await pending;
  assert.ok((await other).every(item => item.watch?.turn === 7));
  assert.equal(signals.length, 4);
  assert.equal(peak, 2);
  const last = new AbortController();
  ctx.items.forEach(item => item.updatedAt++);
  ctx.apiProxy.sessions.history = (_, signal) => {
    signals.push(signal);
    return new Promise(() => {});
  };
  const stop = scan(last);
  last.abort();
  await stop;
  assert.ok(signals.slice(4).every(signal => signal.aborted));
});

test('准备超时后可带空退出码，单独的空码不算通过，取消与普通日志不误判', async () => {
  const { buildBriefing } = require('../lib/mobile/briefing.js');
  const events = [e('turn/start', 1),
    ...terminal(2, 'log\n[exit code: null]'), ...terminal(4, 'log\n[stopped: cancelled]\n[exit code: null]'),
    ...terminal(6, 'log\n[timed out after 1ms]\nmore'),
    ...[8, 10, 12].flatMap(i => terminal(i, '(no output)\n[timed out after 1000ms]\n[exit code: null]'))];
  const ctx = fixture({ a: events });
  const { report } = await get(ctx, 'sessionId=a&turn=7&report=only', handleSessionChanges);
  assert.deepEqual(report.checks, { passed: 1, failed: 3 });
  assert.equal((await get(ctx)).items[0].watch.failureCount, 3);
  const brief = await buildBriefing(ctx, ctx.items, { since: start, until: now }, () => undefined);
  assert.deepEqual(brief.rows[0].checks, report.checks);
});

test('补丁部分失败保留已写路径，纯中止不计失败或连续重复', async () => {
  for (const failed of [true, false]) {
    const pair = call(2, 'apply_patch', {});
    const text = 'Patch stopped after 1 of 2 operations.\nCompleted:\nA /ws/added.txt\n'
      + (failed ? 'Failed:\n- operation 2 (update /ws/file, patch line 4): missing' : 'Not executed:\n- operation 2 (update /ws/file)');
    pair[1].data.message.content = [{ type: 'text', text }];
    pair[1].data.meta = { stopped: true };
    const ctx = fixture({ a: [e('turn/start', 1), ...pair] });
    const { report } = await get(ctx, 'sessionId=a&turn=7&report=only', handleSessionChanges);
    assert.deepEqual(report.files, [{ path: '/ws/added.txt' }]);
    assert.equal(report.partial, true);
    assert.deepEqual(report.failures, failed ? [{ tool: 'apply_patch', count: 1, retries: 0 }] : []);
    const { watch } = (await get(ctx)).items[0];
    assert.equal(watch.failureCount, Number(failed));
    assert.equal(watch.repeatCount, Number(failed));
  }
});

test('更新文件的片段只差末尾换行时保留路径，重复结果不制造缺失调用', async () => {
  const { buildBriefing } = require('../lib/mobile/briefing.js');
  const path = '/ws/changed.txt';
  const pair = call(2, 'write', { file_path: path, content: 'test\n' });
  pair[1].data.meta = { path, operation: 'update', diffs: [{ path, oldText: 'test', newText: 'test' }] };
  const events = [e('turn/start', 1), ...pair];
  const ctx = fixture({ a: events });
  const { files, report } = await get(ctx, 'sessionId=a&turn=7&report=1', handleSessionChanges);
  assert.deepEqual(files, [{ path }]);
  assert.deepEqual(report.files, files);
  assert.equal(report.partial, true);
  const brief = async () => (await buildBriefing(ctx, ctx.items, { since: start, until: now }, () => undefined)).rows[0];
  const first = await brief();
  assert.equal(first.files, 1);
  events.push({ ...pair[1], seq: 4 });
  assert.equal((await brief()).partial, first.partial);
  pair[1].data.meta = { diffs: [{ path, oldText: 'same', newText: 'same' }] };
  assert.deepEqual((await get(ctx, 'sessionId=a&turn=7', handleSessionChanges)).files, []);
});

test('历史暂空时同轮直播仍能生成不完整报告，不借用其它轮次', async () => {
  const { noteLiveEvent } = require('../lib/mobile/live-steps.js');
  const ctx = fixture({ a: [] });
  for (const event of history().slice(0, 4)) noteLiveEvent(ctx, 'a', event);
  for (const mode of ['1', 'only']) {
    const { report } = await get(ctx, 'sessionId=a&turn=7&report=' + mode, handleSessionChanges);
    assert.equal(report?.partial, true);
    assert.equal(report.files[0].path, 'src/x.ts');
  }
  assert.equal((await get(ctx, 'sessionId=a&turn=8&report=only', handleSessionChanges)).report, null);
});

test('30 秒轮询覆盖全部运行会话，跨批次持续重叠不周期性丢失', async t => {
  t.mock.timers.enable({ apis: ['Date'], now });
  for (const n of [32, 40, 48]) {
    const ctx = fixture(Object.fromEntries(Array.from({ length: n }, (_, i) =>
      ['id' + i, history(i === 0 || i === n - 1 ? 'shared' : String(i)).slice(0, 4)])));
    for (let cycle = 1; cycle <= 10; cycle++) {
      const { items } = await get(ctx);
      if (cycle >= Math.ceil(n / 16)) {
        assert.equal(new Set(ctx.reads).size, n);
        assert.equal(items.filter(i => i.watch?.overlaps?.length).length, 2);
      }
      assert.ok(ctx.reads.length <= cycle * 16);
      t.mock.timers.tick(30010);
    }
  }
});

test('对端版本变化后读取失败，旧轮路径不能与新改动首次配对', async () => {
  const data = { a: history().slice(0, 3), b: history() };
  const ctx = fixture(data);
  await get(ctx);
  data.a = history();
  data.b = null;
  ctx.items.forEach(item => item.updatedAt++);
  const { items } = await get(ctx);
  assert.equal(items[1].watchIncomplete, true);
  assert.equal(items[0].watch.overlaps, undefined);
});

test('空页保留同轮水位，跨页连续失败和重复调用按序号接续，缺口与换轮重置', async () => {
  const failed = seq => call(seq, 'bash', { command: 'npm test', private: 'hidden' }, false);
  const data = { a: [...history(), ...failed(13)] };
  const ctx = fixture(data);
  async function next(page) {
    data.a = page;
    ctx.items[0].updatedAt++;
    return (await get(ctx)).items[0];
  }
  assert.equal((await next(data.a)).watch.failureCount, 4);
  assert.equal((await next([])).watchIncomplete, true);
  const page = [...failed(13), ...failed(15), e('assistant/message', 17, { usage: { inputTokens: 1 } })];
  for (let i = 0; i < 2; i++) {
    const { watch } = await next(page);
    assert.equal(watch.tokens, 35);
    assert.equal(watch.failureCount, 5);
    assert.equal(watch.repeatCount, 5);
    assert.doesNotMatch(JSON.stringify(watch), /lastKey|through|npm test/);
  }
  assert.equal((await next(failed(30))).watch.failureCount, 1);
  assert.equal((await next([e('turn/start', 32, { turn: 8 })])).watch.repeatCount, 0);
});

test('守护从历史确认的进展同步到常规监控与简报', async () => {
  const ctx = fixture({ a: [e('turn/start', 1), { ...e('assistant/message', 2), time: now - 5000 }] });
  ctx.items[0].updatedAt = now - 700000;
  assert.equal((await get(ctx)).items[0].stalledSince, undefined);
  assert.equal((await get(ctx, '')).items[0].stalledSince, undefined);
  assert.equal((await get(ctx, 'briefAgeMs=800000')).brief.rows[0].stalledSince, undefined);
});

test('已确认的重叠在双方交替短缺时延续，明确撤销后旧摘要不能复活', async () => {
  const data = { a: history(), b: history() };
  const ctx = fixture(data);
  const refresh = async (a, b) => {
    data.a = a;
    data.b = b;
    ctx.items.forEach(item => item.updatedAt++);
    return (await get(ctx)).items.filter(item => item.watch?.overlaps?.length).length;
  };
  assert.equal(await refresh(history(), history()), 2);
  assert.equal(await refresh(history(), null), 2);
  assert.equal(await refresh(null, history()), 2);
  assert.equal(await refresh(history('other'), null), 0);
  assert.equal(await refresh(history(), null), 0);
});

test('跨批会话持续更新时复核双方，超过四批时静态关联也不中断', async t => {
  t.mock.timers.enable({ apis: ['Date'], now });
  for (const [count, peer, moving] of [
    [32, 16, true], [64, 32, true], [96, 48, true], [80, 36, false], [96, 48, false], [160, 50, false],
  ]) {
    const ctx = fixture(Object.fromEntries(Array.from({ length: count }, (_, i) =>
      ['r' + i, history(i === 0 || i === peer ? 'shared' : String(i)).slice(0, 4)])));
    let seen = false;
    for (let i = 0; i < 12; i++) {
      if (moving) ctx.items.forEach(item => item.updatedAt++);
      const before = ctx.reads.length;
      const { items } = await get(ctx);
      const links = items.filter(row => row.watch?.overlaps?.length).length;
      assert.ok(ctx.reads.length - before <= 16);
      if (seen) assert.equal(links, 2, `${count} 个会话第 ${i + 1} 次扫描不应撤销已确认关系`);
      seen ||= links === 2;
      t.mock.timers.tick(30037);
    }
    assert.equal(seen, true);
    assert.equal(new Set(ctx.reads).size, count);
  }
});

test('超出展示期限的路径只作复核线索，双方还未确认时不展示旧路径或触发新提醒', async t => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const data = Object.fromEntries(Array.from({ length: 64 }, (_, i) =>
    ['s' + i, history(i === 0 || i === 32 ? 'shared' : String(i)).slice(0, 4)]));
  const ctx = fixture(data);
  const next = async () => {
    ctx.items.forEach(item => item.updatedAt++);
    const res = await get(ctx);
    t.mock.timers.tick(30000);
    return res.items;
  };
  await next();
  await next();
  const interim = await next();
  assert.equal(interim.find(row => row.sessionId === 's0').watch, undefined);
  assert.equal(interim.some(row => row.watch?.overlaps), false);
  data.s0 = [e('turn/start', 9, { turn: 8 })];
  const result = await next();
  assert.equal(result.find(row => row.sessionId === 's0').watch?.turn, 8);
  assert.equal(result.some(row => row.watch?.overlaps), false);
});

test('读不到版本变化后的历史时，旧轮时长停留在最后一次确认的时间', async t => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const data = { s: [{ ...e('turn/start', 1), time: now - 3595000 }] };
  const ctx = fixture(data);
  assert.equal((await get(ctx)).items[0].watch.minutes, 59);
  t.mock.timers.tick(30000);
  data.s = [];
  ctx.items[0].updatedAt++;
  assert.equal((await get(ctx)).items[0].watch.minutes, 59);
});

test('可见范围不同的设备独立保留重叠记录，仍共用相同历史', async () => {
  const { buildMonitorState } = require('../lib/mobile/monitor.js');
  const data = { a: history('/ws/sub/shared'), b: history('shared') };
  const ctx = fixture(data);
  ctx.items[1].cwd = '/ws/sub';
  const read = async (key, dir) => (await buildMonitorState(ctx, key, null, null, { watch: true, allowed: [dir] }))
    .items.map(item => item.watch?.overlaps?.length ?? 0);
  assert.deepEqual(await read('full', '/ws'), [1, 1]);
  assert.deepEqual(await read('part', '/ws/sub'), [0]);
  assert.equal(ctx.reads.length, 2);
  ctx.items[1].updatedAt++;
  data.b = [];
  assert.deepEqual(await read('full', '/ws'), [1, 1]);
});

test('上一轮结束页与同轮旧页都不能覆盖较新的累计用量', async () => {
  const data = { a: history().slice(0, 4) };
  const ctx = fixture(data);
  const read = async page => {
    data.a = page;
    ctx.items[0].updatedAt++;
    return (await get(ctx)).items[0];
  };
  assert.equal((await read(data.a)).watch.tokens, 34);
  for (const older of [[e('turn/end', 1, { turn: 6 })], [e('turn/start', 1)]]) {
    const row = await read(older);
    assert.equal(row.watchIncomplete, true);
    assert.equal(row.watch.tokens, 34);
  }
  assert.equal((await read([e('assistant/message', 5, { usage: { inputTokens: 7 } })])).watch.tokens, 41);
});

test('后台提示出现在日志正文时仍识别末尾退出码，覆盖相同内容不会计为改动', async () => {
  const pair = call(6, 'write', { file_path: '/ws/x', content: 'x' });
  pair[1].data.meta = { operation: 'update', path: '/ws/x', diffs: [] };
  const data = { a: [e('turn/start', 1), ...terminal(2, 'start\nstarted background job 42\nend\n[exit code: 1]'),
    ...terminal(4, 'started background job 2\n[exit code: 2]'), ...pair] };
  const ctx = fixture(data);
  const report = async () => (await get(ctx, 'sessionId=a&turn=7&report=only', handleSessionChanges)).report;
  assert.equal((await report()).checks.failed, 2);
  assert.equal((await report()).files.length, 0);
  pair[1].data.meta.operation = 'create';
  assert.equal((await report()).files.length, 1);
});

test('同一批次有多组持续更新的相同路径，复核不能只照顾第一对', async t => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const data = Object.fromEntries(Array.from({ length: 64 }, (_, i) =>
    ['p' + i, history(String(i >= 32 && i < 36 ? i - 32 : i)).slice(0, 4)]));
  const ctx = fixture(data);
  const detected = new Set();
  for (let round = 0; round < 16; round++) {
    ctx.items.forEach(item => item.updatedAt++);
    const { items } = await get(ctx);
    for (const item of items) if (item.watch?.overlaps?.length) detected.add(item.sessionId);
    t.mock.timers.tick(30000);
  }
  assert.equal(detected.size, 8);
  assert.equal(new Set(ctx.reads).size, 64);
});
