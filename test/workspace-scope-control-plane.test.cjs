// 按工作区授权的**电脑端**入口：`POST /api/relay/devices/workspaces`。
//
// 手机自助收窄只能变小，收窄之后想恢复成更大的范围或回到不限，只能在这里操作 ——
// 没有这条路由，用户一收窄就把自己锁死，功能等于不可恢复。
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-control-plane-'));
process.env.DSH_HOME = home;
process.env.DEVICE_CREDENTIALS_FILE = path.join(home, 'credentials.json');
process.env.DSH_MOBILE_WORKSPACE_SCOPES_FILE = path.join(home, 'scopes.json');

const store = require('../lib/shared/credentials-entry').credentialsEntry();
const core = require('../lib/relay/core');
const routing = require('../lib/http/routing');
const { sendJson } = require('../lib/shared/http-util');
const { registerControlPlaneRoutes } = require('../lib/routes/control-plane.js');
const { permissionsForTier } = require('../lib/mobile/permissions');
const { sharedWorkspaceScopes } = require('../lib/mobile/workspace-scope.js');

const scopes = sharedWorkspaceScopes();
const instanceId = 'cp-instance';
const deviceId = 'phone-1';

const state = { ...core.defaultState(), instanceId, enabled: true };
const routes = new Map();
store.issue(instanceId, { deviceId }, '', undefined, { permissions: permissionsForTier('full') });

registerControlPlaneRoutes({
  registerRoute: (route) => routes.set(route.path, route.handler),
  localOnly: routing.localOnly,
  trustedLocalUi: routing.trustedLocalUi,
  readJson: async (req) => req.body || {},
  sendJson,
  state,
  credentials: store,
  settings: {},
  status: () => ({}),
  syncSidecar: async () => {},
  getSidecar: () => ({ request: async () => ({}) }),
  lanPortInUse: () => 0,
  dropDeviceStreams: () => 0,
  dropAllDeviceStreams: () => 0,
});

async function call(body) {
  const handler = routes.get('/api/relay/devices/workspaces');
  assert.ok(handler, '电脑端的范围设置路由没有注册');
  const res = {
    status: 0,
    body: null,
    writeHead(status) { this.status = status; return this; },
    setHeader() {},
    end(text) { this.body = JSON.parse(text); },
  };
  await handler({ method: 'POST', url: '/api/relay/devices/workspaces', headers: {}, body }, res);
  return res;
}

test('缺 deviceId：400', async () => {
  const res = await call({ workspaces: ['/work/a'] });
  assert.equal(res.status, 400);
});

test('不认识的设备：404，不写出一条没人读的范围记录', async () => {
  const res = await call({ deviceId: 'no-such-phone', workspaces: ['/work/a'] });
  assert.equal(res.status, 404);
  assert.equal(scopes.allowedOf('no-such-phone'), null);
});

test('未知形状 / 相对路径：400', async () => {
  for (const workspaces of ['/work/a', ['relative/a'], [42]]) {
    const res = await call({ deviceId, workspaces });
    assert.equal(res.status, 400);
  }
});

test('设定范围：落盘并立刻生效', async () => {
  const res = await call({ deviceId, workspaces: ['/work/a', '/work/b'] });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.workspaces, ['/work/a', '/work/b']);
  assert.deepEqual(scopes.allowedOf(deviceId), ['/work/a', '/work/b']);
  assert.deepEqual(JSON.parse(fs.readFileSync(process.env.DSH_MOBILE_WORKSPACE_SCOPES_FILE, 'utf8')).scopes[deviceId], ['/work/a', '/work/b']);
});

test('设备清单把每台设备的范围一起带出来（面板靠它显示「被限过」）', async () => {
  // 另两台设备：一台设过范围、一台从没设过 —— 后者的那一格必须是 null，而不是缺字段。
  store.issue(instanceId, { deviceId: 'phone-2' }, '', undefined, { permissions: permissionsForTier('readonly') })
  store.issue(instanceId, { deviceId: 'phone-3' }, '', undefined, { permissions: permissionsForTier('readonly') })
  await call({ deviceId: 'phone-3', workspaces: ['/work/c'] })
  const handler = routes.get('/api/relay/devices')
  assert.ok(handler, '设备清单路由没有注册')
  const res = {
    status: 0,
    body: null,
    writeHead(status) { this.status = status; return this; },
    setHeader() {},
    end(text) { this.body = JSON.parse(text); },
  }
  await handler({ method: 'GET', url: '/api/relay/devices', headers: {} }, res)
  assert.equal(res.status, 200)
  assert.deepEqual(res.body.devices.find((device) => device.deviceId === 'phone-3').workspaces, ['/work/c'])
  assert.equal(res.body.devices.find((device) => device.deviceId === 'phone-2').workspaces, null)
})

test('传 null：清除限制，回到不限（手机收窄后的恢复出口）', async () => {
  assert.deepEqual(scopes.allowedOf(deviceId), ['/work/a', '/work/b']);
  const res = await call({ deviceId, workspaces: null });
  assert.equal(res.status, 200);
  assert.equal(res.body.workspaces, null);
  assert.equal(scopes.allowedOf(deviceId), null);
});
