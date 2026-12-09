'use strict';

/**
 * 总控（地址目录）默认不启用：没配 `DSH_CONTROL_URL` 时这条腿整体静默。
 *
 * 这里验三件事：
 * 1. 常量层：`CONTROL_BASE_URL` 为空、`controlWsUrl()` 返回空串，不抛；
 * 2. 客户端层：建出来的客户端 `snapshot()` 是 `{ url: '', enabled: false }`，start/sync 都只是空转；
 * 3. 手机入口：`/relay/control-sync` 当场回「未启用」，不去催 syncControl，更不傻等 6 秒。
 *
 * 显式配置后的行为在 control-client.test.cjs / control-meta.test.cjs / relay-control.test.cjs。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// relay-control.js 在模块求值时就经 relay/core.js 算出状态文件路径，必须先把数据目录挪到临时目录。
process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-control-optin-'));
delete process.env.DSH_CONTROL_URL;

const CONTROL_PATH = require.resolve('../lib/relay/control.js');
const RELAY_CONTROL_PATH = require.resolve('../lib/mobile/relay-control.js');

test('未配置总控：常量为空、ws 地址为空串、客户端空转', () => {
  delete require.cache[CONTROL_PATH];
  const control = require('../lib/relay/control.js');
  assert.equal(control.CONTROL_BASE_URL, '', '不再内置任何服务商总控地址');
  assert.equal(control.CONTROL_ENABLED, false);
  assert.equal(control.controlWsUrl(), '');
  // 调用方自己塞了地址时仍照常转换（前端覆盖、诊断工具用得到）。
  assert.equal(control.controlWsUrl('https://control.example.com/findme'), 'wss://control.example.com/findme');
  assert.equal(control.controlWsUrl('http://127.0.0.1:8787'), 'ws://127.0.0.1:8787');

  const client = control.createControlClient({
    getState: () => ({ instanceId: 'inst-optin', controlReportEnabled: true }),
    persist: () => {},
    getPort: () => 18787,
    getHistoryKey: () => Buffer.alloc(32, 1).toString('base64url'),
    getDiagnostics: () => ({ ok: true }),
  });
  const snap = client.start();
  assert.equal(snap.url, '');
  assert.equal(snap.enabled, false);
  assert.equal(snap.connected, false);
  assert.equal(snap.published, false);
  // 没配地址时反复 sync/stop 不该抛，也不该建任何拨号。
  assert.doesNotThrow(() => client.sync());
  assert.doesNotThrow(() => client.stop());
  assert.equal(client.targetUrl, '');
});

test('未配置总控：立即同步当场回「未启用」，不催上报、不等回执', async () => {
  delete require.cache[RELAY_CONTROL_PATH];
  const { createRelayControlHandlers } = require('../lib/mobile/relay-control.js');
  const synced = [];
  const handlers = createRelayControlHandlers({
    state: { enabled: true, instanceId: 'inst-optin', controlReportEnabled: true },
    syncControl: () => { synced.push('sync'); },
    getControl: () => ({ url: '', enabled: false, connected: false, published: false, token: null }),
    controlAddresses: () => [{ kind: 'lan', url: 'http://192.168.1.5:18787' }],
  });
  const res = {
    status: 0,
    body: null,
    writeHead(status) { this.status = status; },
    end(chunk) { this.body = JSON.parse(String(chunk)); },
  };
  const started = Date.now();
  await handlers.handleControlSync({}, {}, res);
  assert.ok(Date.now() - started < 1000, '未启用时不该再等 CONTROL_SYNC_WAIT_MS');
  assert.deepEqual(synced, [], '没有总控可催，一次 syncControl 都不该调');
  assert.equal(res.body.ok, true);
  assert.equal(res.body.control.enabled, false);
  assert.equal(res.body.control.url, '');
  assert.equal(res.body.control.published, false);
  assert.equal(res.body.stored, null);
  // 明文地址清单照给：手机仍能用它判断「本机此刻会报什么」。
  assert.deepEqual(res.body.addresses, [{ kind: 'lan', url: 'http://192.168.1.5:18787' }]);
});

test('显式配置后启用：再 require 时 CONTROL_ENABLED 为 true', () => {
  process.env.DSH_CONTROL_URL = 'https://control.example.test/findme/';
  delete require.cache[CONTROL_PATH];
  const control = require('../lib/relay/control.js');
  assert.equal(control.CONTROL_ENABLED, true);
  assert.equal(control.CONTROL_BASE_URL, 'https://control.example.test/findme', '末尾斜杠要去掉');
  assert.equal(control.controlWsUrl(), 'wss://control.example.test/findme');
  delete process.env.DSH_CONTROL_URL;
  delete require.cache[CONTROL_PATH];
});
