'use strict';

/** 按需改动详情必须按轮且经过原会话寻址权限，窗口缺失不能伪装完整。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { handleSessionChanges, readTurnEvents } = require('../lib/mobile/session-changes.js');
const { noteLiveEvent } = require('../lib/mobile/live-steps.js');
const event = (type, seq, data = {}) => ({ type, seq, time: seq * 100, data: { turn: 1, ...data } });
function context(events, calls = []) {
  return { apiProxy: { sessions: { history: async (request) => {
    calls.push(request.payload);
    return { result: { ok: true, value: { events, hasMore: false } } };
  } } } };
}
async function call(ctx, query) {
  let status, body;
  await handleSessionChanges(ctx, { url: `/session/changes?${new URLSearchParams(query)}` }, {
    req: { headers: {} }, writeHead(code) { status = code; }, end(raw) { body = JSON.parse(String(raw)); },
  });
  return { status, body };
}

test('只返回点名轮的已应用文本，不读工作区', async () => {
  const events = [event('turn/start', 1), event('tool/result', 2, { message: { source: { callId: 'a' }, content: [] }, meta: { diffs: [{ path: 'a.md', oldText: 'old', newText: 'new' }] } }),
    event('turn/start', 3, { turn: 2 }), event('tool/result', 4, { turn: 2, message: { source: { callId: 'b' }, content: [] }, meta: { diffs: [{ path: 'b.md', oldText: '', newText: 'two' }] } })];
  const out = await call(context(events), { sessionId: 's', turn: '1' });
  assert.equal(out.status, 200);
  assert.deepEqual(out.body.files, [{ path: 'a.md', oldText: 'old', newText: 'new' }]);
});

test('子代理地址成对传给history，拒绝不完整地址和非整数轮号', async () => {
  const calls = [];
  const ctx = context([event('turn/start', 1)], calls);
  assert.equal((await call(ctx, { sessionId: 's', turn: '1', parentSessionId: 'parent', mode: 'one-shot' })).status, 200);
  assert.equal(calls[0].parentSessionId, 'parent');
  assert.equal(calls[0].mode, 'one-shot');
  assert.equal((await call(ctx, { sessionId: 's', turn: '1.5' })).status, 400);
  assert.equal((await call(ctx, { sessionId: 's', turn: '1', parentSessionId: 'parent' })).status, 400);
  assert.equal(calls.length, 1);
});

test('直播副本存在也必须先通过读会话权限', async () => {
  const ctx = { apiProxy: { sessions: { history: async () => ({ result: { ok: false, error: { code: 'subagent-unauthorized', message: 'denied' } } }) } } };
  noteLiveEvent(ctx, 's', event('turn/start', 1));
  const out = await call(ctx, { sessionId: 's', turn: '1', parentSessionId: 'wrong', mode: 'one-shot' });
  assert.equal(out.status, 403);
});

test('向前翻页定位轮首且游标停滞明确标不完整', async () => {
  const calls = [];
  const ctx = { apiProxy: { sessions: { history: async ({ payload }) => {
    calls.push(payload);
    return { result: { ok: true, value: { events: [event('assistant/message', 9, { message: { content: [] } })], hasMore: true } } };
  } } } };
  const out = await readTurnEvents(ctx, 's', 1);
  assert.equal(out.truncated, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].beforeSeq, 9);
});

test('结果中的实际路径取代相对调用路径，同一次编辑的上下文片段分别保留且不估算净行数', async () => {
  const path = '/ws/one.txt';
  const edit = event('tool/call', 2, { name: 'edit', callId: 'a', arguments: { file_path: 'one.txt' } });
  const hunks = [{ oldText: 'header\na', newText: 'header\nb' }, { oldText: 'c\nend', newText: 'd\nend' }];
  for (const count of [1, 2]) {
    const result = event('tool/result', 3, { message: { source: { callId: 'a' } },
      meta: { path, diffs: hunks.slice(0, count).map(h => ({ path, ...h })) } });
    const ctx = context([event('turn/start', 1), edit, result]);
    const { body } = await call(ctx, { sessionId: 's', turn: '1', report: '1' });
    assert.deepEqual(body.files, [count === 1 ? { path, fragment: true, ...hunks[0] } : { path, hunks }]);
    assert.equal(body.truncated, true);
    assert.deepEqual(body.report.files, [{ path }]);
    assert.equal(body.report.partial, true);
  }
  const failed = event('tool/result', 3, { message: { toolCallId: 'a' }, meta: { exitCode: 1 } });
  const { body } = await call(context([event('turn/start', 1), edit, failed]), { sessionId: 's', turn: '1', report: '1' });
  assert.deepEqual(body.files, []);
  assert.equal(body.report.failures[0].count, 1);
});

test('apply_patch 只计已确认的文件，不把请求路径或中断后的未执行项当成产出', async () => {
  const events = [event('turn/start', 1)];
  const add = (id, text, stopped) => {
    events.push(event('tool/call', events.length + 1, { name: 'apply_patch', callId: id,
      arguments: { input: '*** Add File: guess.txt' } }));
    events.push(event('tool/result', events.length + 1, { message: { toolCallId: id,
      content: [{ type: 'text', text }] }, meta: { stopped, diffs: [] } }));
  };
  add('a', 'Success. Updated the following files:\nA /ws/one.txt', false);
  add('b', 'Patch stopped after 1 of 2 operations.\nCompleted:\nD /ws/two.txt\nFailed:\nM /ws/three.txt', true);
  const { body } = await call(context(events), { sessionId: 's', turn: '1', report: '1' });
  assert.deepEqual(body.files, [{ path: '/ws/one.txt' }, { path: '/ws/two.txt' }]);
  assert.deepEqual(body.report.files, body.files);
  assert.equal(body.report.partial, true);
});

test('直播领先时两个报告入口与对照详情使用同一份文件事实，并标记统计尚未追平', async () => {
  const begin = event('turn/start', 1);
  const ctx = context([begin]);
  noteLiveEvent(ctx, 's', begin);
  noteLiveEvent(ctx, 's', event('tool/result', 2, { message: { source: { callId: 'a' } },
    meta: { diffs: [{ path: 'live', oldText: 'old', newText: 'new' }] } }));
  for (const report of ['1', 'only']) {
    const { body } = await call(ctx, { sessionId: 's', turn: '1', report });
    assert.deepEqual(body.report.files.map(f => f.path), ['live']);
    assert.equal(body.report.partial, true);
    if (report === '1') assert.equal(body.files[0].path, 'live');
    else assert.equal(body.files, undefined);
  }
});
