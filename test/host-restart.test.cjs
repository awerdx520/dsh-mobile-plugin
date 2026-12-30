'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { registerMobileRoutes } = require('../lib/routes/mobile-api');
const { createGuarded } = require('../lib/mobile/guarded');
const { resolvePermission, hasPermission } = require('../lib/mobile/permissions');

const url = '/api/mobile/v1/host/restart';
function client(ctx, permissions = ['manage']) {
  const routes = [];
  registerMobileRoutes({
    registerRoute: (route) => routes.push(route),
    registerUpgradeRoute() {},
    preview: { handleUpgrade() {} },
    guarded: createGuarded(ctx, () => ({ ok: true, record: { permissions } }), null, {
      permission: { resolve: resolvePermission, has: hasPermission },
    }),
    state: {}, hostMetadata: () => ({}), getSidecarSnapshot: () => null,
    safeLanCandidates: () => [], lanPortInUse: () => 0,
  });
  const route = routes.find(r => r.path === url);
  assert.ok(route);
  return async (method, body, sealed = true, query = '') => {
    const res = {
      writeHead(status) { this.status = status; },
      end(raw) { this.body = JSON.parse(String(raw)); },
    };
    await route.handler({ url: url + query, method, headers: {}, body, __dshE2ee: sealed }, res);
    return { status: res.status, body: res.body };
  };
}

test('只有管理权限和加密请求可以操作 DSH，GET 不发起重启，拒绝过期确认和额外参数', async () => {
  for (const method of ['GET', 'POST']) {
    assert.equal(resolvePermission(url, method), 'manage');
    assert.equal((await client({}, ['view', 'config'])(method)).status, 403);
    assert.equal((await client({})(method, {}, false)).status, 400);
  }
  const request = client({});
  const { body: { startedAt } } = await request('GET');
  assert.ok(Number.isSafeInteger(startedAt) && startedAt > 0);
  assert.equal((await request('DELETE')).status, 405);
  assert.equal((await request('POST', {})).status, 400);
  assert.equal((await request('POST', { confirm: false, startedAt })).status, 400);
  assert.equal((await request('POST', { confirm: true, startedAt, command: 'other' })).status, 400);
  assert.equal((await request('POST', { confirm: true, startedAt: startedAt - 1 })).status, 409);
  assert.equal((await request('POST', { confirm: true, startedAt })).status, 503);
});

test('只调用本机 toolkit 重启接口，区分已安排、重复、不可用和回执不明', async (t) => {
  const calls = [];
  let status = 200;
  let note = 'restart scheduled';
  const server = http.createServer((req, res) => {
    calls.push([req.method, req.url]);
    if (req.url === '/connect?token=test') {
      res.writeHead(302, { 'set-cookie': ['test=local; HttpOnly'] });
      return res.end();
    }
    res.writeHead(req.headers.cookie === 'test=local' ? status : 401);
    res.end(JSON.stringify({ ok: true, note, private: 'not forwarded' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const request = client({
    webServer: { port: server.address().port },
    get: () => ({ browserAuth: { launchToken: 'test' } }),
  });
  const { body: { startedAt } } = await request('GET');
  assert.deepEqual(calls, []);
  const submit = () => request('POST', { confirm: true, startedAt });
  assert.deepEqual(await submit(), { status: 202, body: { ok: true, scheduled: true, startedAt } });
  assert.deepEqual(calls, [['GET', '/connect?token=test'], ['POST', '/api/dsh-restart/restart']]);
  status = 202;
  assert.equal((await submit()).body.error.code, 'restart-pending');
  status = 404;
  assert.equal((await submit()).body.error.code, 'restart-unavailable');
  status = 200;
  note = 'unrecognized';
  assert.equal((await submit()).body.error.code, 'restart-unconfirmed');
  assert.equal(calls.length, 5);
});

test('预检只读同一 DSH 的状态，未配置、忙碌和实例不符时拒绝，不回传配置', async t => {
  const calls = [];
  const state = { ok: true, pid: process.pid, pending: false,
    settings: { restartMode: 'command', restartCommand: 'private', unit: 'private' } };
  const server = http.createServer((req, res) => {
    calls.push([req.method, req.url]);
    res.end(JSON.stringify(state));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const request = client({ webServer: { port: server.address().port } });
  const check = () => request('GET', undefined, true, '?check=1');
  const { body: { startedAt } } = await request('GET');
  assert.deepEqual(await check(), { status: 200, body: { ok: true, ready: true, startedAt } });
  state.pending = true;
  assert.equal((await check()).body.error.code, 'restart-pending');
  state.pending = false;
  state.settings.restartCommand = '  ';
  assert.equal((await check()).body.error.code, 'restart-unavailable');
  state.settings.restartMode = 'systemd';
  assert.equal((await check()).status, 200);
  state.pid++;
  assert.equal((await check()).body.error.code, 'restart-unavailable');
  assert.deepEqual(calls, Array(5).fill(['GET', '/api/dsh-restart/status']));
});
