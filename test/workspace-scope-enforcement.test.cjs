// 按工作区授权在**执行点**上的行为：会话清单 / 工作区清单被过滤，范围外的单会话回 403。
//
// 范围判定本身（`test/workspace-scope.test.cjs`）只证明「一条路径算不算在内」；这一份证明
// 那三条出口真的用了它 —— 少了这一层，判定再对也可能根本没接上。
'use strict';

const { Readable } = require('node:stream');
const test = require('node:test');
const assert = require('node:assert/strict');

const { handleSessions, handleSession, setWorkspaceScopeResolver } = require('../lib/mobile/sessions.js');
const { handleWorkspaces, setWorkspaceScopeResolver: setWorkspaceScopeResolverForWorkspaces } = require('../lib/mobile/workspaces.js');

function makeReq(url, deviceHeader) {
  const req = Readable.from([Buffer.from('{}')]);
  req.url = url || '/api/mobile/v1/sessions';
  req.headers = {};
  if (deviceHeader) req.headers['x-dsh-device'] = deviceHeader;
  return req;
}

function makeRes() {
  const res = { status: null, body: null };
  res.writeHead = (status) => { res.status = status; };
  res.end = (payload) => { res.body = JSON.parse(payload); };
  return res;
}

function mkSession(sessionId, title, cwd, updatedAt) {
  return {
    sessionId,
    cwd,
    updatedAt,
    running: false,
    blank: false,
    projections: { values: { title } },
  };
}

/**
 * 宿主里三条会话：`/ws/a` 在范围内，`/ws/ab` 与前缀相同却在范围外（最容易漏的那类），
 * `''` 是未分组会话（说不出属于哪个工作区）。
 */
const ITEMS = [
  mkSession('session-in', '范围里', '/ws/a', 3000),
  mkSession('session-prefix', '前缀陷阱', '/ws/ab', 2000),
  mkSession('session-out', '范围外', '/ws/b', 1000),
  mkSession('session-unscoped', '未分组', '', 500),
];

function makeCtx() {
  const items = ITEMS.slice();
  return {
    state: { items, archivedSessionIds: [] },
    apiProxy: {
      sessions: {
        list: async () => ({ result: { ok: true, value: { items } } }),
        history: async ({ sessionId }) => ({ result: { ok: true, value: { events: [], sessionId } } }),
      },
      workspace: {
        list: async () => ({
          result: {
            ok: true,
            value: {
              items: [
                { workspaceId: 'w1', path: '/ws/a', title: 'a' },
                { workspaceId: 'w2', path: '/ws/ab', title: 'ab' },
                { workspaceId: 'w3', path: '/ws/b', title: 'b' },
              ],
              archivedSessionIds: [],
            },
          },
        }),
      },
    },
  };
}

/** 用一次性 resolver 跑完一段再复原：resolver 是模块级状态，串味会污染别的测试文件。 */
async function withScope(allowed, fn) {
  setWorkspaceScopeResolver(() => allowed);
  setWorkspaceScopeResolverForWorkspaces(() => allowed);
  try {
    return await fn();
  } finally {
    setWorkspaceScopeResolver(null);
    setWorkspaceScopeResolverForWorkspaces(null);
  }
}

test('会话清单：受限设备只拿到范围内的会话，前缀邻居与未分组会话都被滤掉', async () => {
  const ctx = makeCtx();
  await withScope(['/ws/a'], async () => {
    const res = makeRes();
    await handleSessions(ctx, makeReq('/api/mobile/v1/sessions?fresh=1', 'dev-scope-1'), res);
    const ids = res.body.items.map((item) => item.sessionId);
    assert.deepEqual(ids, ['session-in'], `实际拿到 ${JSON.stringify(ids)}`);
  });
});

test('会话清单：不限（resolver 返回 null）时原样全量，行为与本功能出现前一致', async () => {
  const ctx = makeCtx();
  await withScope(null, async () => {
    const res = makeRes();
    await handleSessions(ctx, makeReq('/api/mobile/v1/sessions?fresh=1', 'dev-scope-2'), res);
    assert.equal(res.body.items.length, ITEMS.length);
  });
});

test('会话清单：resolver 抛错按受限处理（宁可看不见，也不静默放宽）', async () => {
  const ctx = makeCtx();
  setWorkspaceScopeResolver(() => { throw new Error('凭据库读失败'); });
  try {
    const res = makeRes();
    await handleSessions(ctx, makeReq('/api/mobile/v1/sessions?fresh=1', 'dev-scope-3'), res);
    assert.ok(Array.isArray(res.body.items));
    assert.equal(res.body.items.length, 0, '解析失败不能退回全量');
  } finally {
    setWorkspaceScopeResolver(null);
  }
});

test('会话清单：受限设备的子集被滤空时，emptyConfirmed 不能冒充「你真的没有会话」', async () => {
  const ctx = makeCtx();
  await withScope(['/nowhere'], async () => {
    const res = makeRes();
    await handleSessions(ctx, makeReq('/api/mobile/v1/sessions?fresh=1', 'dev-scope-4'), res);
    assert.equal(res.body.items.length, 0);
    assert.equal(res.body.emptyConfirmed, false);
  });
});

test('会话清单：受限设备带 ?rev= 也不回 unchanged（revision 是全量算的，与子集不同源）', async () => {
  const ctx = makeCtx();
  await withScope(['/ws/a'], async () => {
    const first = makeRes();
    await handleSessions(ctx, makeReq('/api/mobile/v1/sessions', 'dev-scope-5'), first);
    assert.ok(Array.isArray(first.body.items));
    const second = makeRes();
    await handleSessions(ctx, makeReq(`/api/mobile/v1/sessions?rev=${encodeURIComponent(first.body.revision)}`, 'dev-scope-5'), second);
    assert.equal(second.body.unchanged, undefined, '受限设备不该走条件刷新的短线');
    assert.deepEqual(second.body.items.map((item) => item.sessionId), ['session-in']);
  });
});

test('单会话：范围内的放行，范围外 / 未分组的回 403 workspace-forbidden', async () => {
  const ctx = makeCtx();
  await withScope(['/ws/a'], async () => {
    const ok = makeRes();
    await handleSession(ctx, makeReq('/api/mobile/v1/session?sessionId=session-in', 'dev-scope-6'), ok);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.session.sessionId, 'session-in');

    for (const sessionId of ['session-out', 'session-prefix', 'session-unscoped']) {
      const denied = makeRes();
      await handleSession(ctx, makeReq(`/api/mobile/v1/session?sessionId=${sessionId}`, 'dev-scope-6'), denied);
      assert.equal(denied.status, 403, `${sessionId} 应被拒`);
      assert.equal(denied.body.error.code, 'workspace-forbidden');
    }
  });
});

test('工作区清单：受限设备只看见范围内的工作区，未命中的前缀邻居不出现', async () => {
  const ctx = makeCtx();
  await withScope(['/ws/a'], async () => {
    const res = makeRes();
    await handleWorkspaces(ctx, makeReq('/api/mobile/v1/workspaces?fresh=1', 'dev-scope-7'), res);
    const paths = res.body.items.map((item) => item.path);
    assert.deepEqual(paths, ['/ws/a'], `实际拿到 ${JSON.stringify(paths)}`);
  });
});
