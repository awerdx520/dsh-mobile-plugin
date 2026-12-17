// 2026-12-12：设置页可改「总控上报地址」（relay.json 的 controlUrl）：空串回落环境变量 DSH_CONTROL_URL，
// 地址按 http(s) 收、没写协议补 https://，改完 control.sync() 即按新地址重拨。
'use strict';

/**
 * 「总控上报地址」的生效与落盘口径。
 *
 * 1. 生效地址 = relay.json 的 `controlUrl`（设置页自填，去尾斜杠）> 环境变量
 *    `DSH_CONTROL_URL`；两者都空时这条腿静默（不拨号、不上报）。
 * 2. `POST /api/relay/config` 收 `controlUrl`：空串合法（回落环境变量）；没写协议补
 *    `https://`；只认 http(s)，形状不对整次拒绝。
 * 3. 客户端每次现算地址：state 里改了 controlUrl，`snapshot()` / `targetUrl` 跟着变，
 *    不需要重建客户端；`status()` 回显的是用户存的原值，生效值看 controlReportTargetUrl。
 */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-control-url-'));
process.env.DSH_HOME = DSH_HOME;
delete process.env.DSH_CONTROL_URL;

const CONTROL_PATH = require.resolve('../lib/relay/control.js');

function freshControl() {
  delete require.cache[CONTROL_PATH];
  return require('../lib/relay/control.js');
}

test('生效地址：设置页存的 controlUrl 优先，空则回落环境变量', () => {
  let control = freshControl();
  assert.equal(control.resolveControlBaseUrl({}), '', '两边都空 = 静默');
  assert.equal(control.resolveControlBaseUrl(null), '', '没状态也不抛');
  assert.equal(control.resolveControlBaseUrl({ controlUrl: 'https://self.example/dir/' }), 'https://self.example/dir', '尾斜杠要去掉');
  assert.equal(control.resolveControlBaseUrl({ controlUrl: '  https://self.example  ' }), 'https://self.example', '两端空白要去掉');

  process.env.DSH_CONTROL_URL = 'https://env.example/findme/';
  control = freshControl();
  assert.equal(control.resolveControlBaseUrl({}), 'https://env.example/findme', '设置页没填时用环境变量');
  assert.equal(control.resolveControlBaseUrl({ controlUrl: 'https://self.example/dir' }), 'https://self.example/dir', '设置页填了就用它，环境变量让位');
  assert.equal(control.resolveControlBaseUrl({ controlUrl: '' }), 'https://env.example/findme', '存的是空串 = 回落到环境变量');

  delete process.env.DSH_CONTROL_URL;
  control = freshControl();
});

test('客户端每次现算地址：state 里改了 controlUrl，snapshot 与 targetUrl 跟着变', () => {
  const control = freshControl();
  const state = { instanceId: 'inst-url', controlReportEnabled: true, controlUrl: 'https://first.example/dir' };
  const client = control.createControlClient({
    getState: () => state,
    persist: () => {},
    getPort: () => 18787,
    getHistoryKey: () => Buffer.alloc(32, 1).toString('base64url'),
    getDiagnostics: () => ({ ok: true }),
  });
  assert.equal(client.snapshot().url, 'https://first.example/dir');
  assert.equal(client.snapshot().enabled, true);
  assert.equal(client.targetUrl, 'https://first.example/dir');

  state.controlUrl = 'https://second.example/dir/';
  assert.equal(client.snapshot().url, 'https://second.example/dir', '不重建客户端，改完下一发快照就是新地址');
  assert.equal(client.targetUrl, 'https://second.example/dir');

  state.controlUrl = '';
  assert.equal(client.snapshot().enabled, false, '清空且无环境变量 = 这条腿静默');
  assert.equal(client.snapshot().url, '');
  client.stop();
});

// ── /api/relay/config 收 controlUrl：校验与落盘 ──────────────────────────────

const core = require('../lib/relay/core.js');

/** 把控制面真挂一遍，只留「路径 → handler」。依赖给最小假体（照 relay-address-list.test 的写法）。 */
function controlRoute(state) {
  const { registerControlPlaneRoutes } = require('../lib/routes/control-plane.js');
  const table = new Map();
  registerControlPlaneRoutes({
    registerRoute: (route) => table.set(route.path, route.handler),
    localOnly: (_method, handler) => handler,
    trustedLocalUi: () => true,
    sendJson: (res, status, payload) => { res.status = status; res.body = payload; },
    readJson: async (req) => req.body || {},
    settings: {
      async update(patch) {
        for (const [key, value] of Object.entries(patch)) state[key] = value;
        return state;
      },
    },
    state,
    status: () => ({ controlUrl: typeof state.controlUrl === 'string' ? state.controlUrl : '' }),
    syncSidecar: async () => {},
    lanPortInUse: () => 18787,
    getLanPortAdjusted: () => false,
    resolveLanPort: async () => 18787,
  });
  return table;
}

async function postConfig(table, body) {
  const res = {};
  await table.get('/api/relay/config')({ method: 'POST', body }, res);
  return res;
}

test('/api/relay/config 收 controlUrl：空串合法、没写协议补 https、写盘后 status 回显原值', async () => {
  const state = { ...core.defaultState(), enabled: true };
  const table = controlRoute(state);

  const bare = await postConfig(table, { controlUrl: 'control.example.com/dir/' });
  assert.equal(bare.status, 200);
  assert.equal(state.controlUrl, 'https://control.example.com/dir', '没写协议补 https://，尾斜杠去掉');

  const shown = await postConfig(table, {});
  assert.equal(shown.status, 200);
  assert.equal(shown.body.controlUrl, 'https://control.example.com/dir', 'status 回显用户存的那一格');

  const withScheme = await postConfig(table, { controlUrl: 'http://127.0.0.1:8787/findme' });
  assert.equal(withScheme.status, 200);
  assert.equal(state.controlUrl, 'http://127.0.0.1:8787/findme', 'http 也合法（本地联调）');

  const cleared = await postConfig(table, { controlUrl: '' });
  assert.equal(cleared.status, 200);
  assert.equal(state.controlUrl, '', '空串 = 清掉，回落环境变量');
});

test('/api/relay/config 拒收形状不对的 controlUrl：非 http(s) / 超长，整发不动', async () => {
  const state = { ...core.defaultState(), enabled: true };
  const table = controlRoute(state);
  await postConfig(table, { controlUrl: 'https://keep.example/dir' });

  for (const bad of ['ftp://control.example/dir', 'javascript:alert(1)', 'https://' + 'a'.repeat(300)]) {
    const res = await postConfig(table, { controlUrl: bad });
    assert.equal(res.status, 400, `形状不对要拒：${bad}`);
    assert.equal(res.body.error.code, 'bad-request');
  }
  assert.equal(state.controlUrl, 'https://keep.example/dir', '被拒的整发不落盘，原来的地址一个字不动');
});
