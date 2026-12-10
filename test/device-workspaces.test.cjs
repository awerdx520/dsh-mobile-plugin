// 按工作区授权：手机自助收窄范围（`POST /device-credential/workspaces`）。
//
// 这里钉的是「只许收窄」：手机能把自己的可见面收小、能幂等地保持不限，但任何一项落在
// 当前范围之外的请求都必须当场 400 且不落盘 —— 放宽只许在电脑端做。
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { handleDeviceWorkspaces } = require('../lib/mobile/device-workspaces.js');
const { createWorkspaceScopes } = require('../lib/mobile/workspace-scope.js');

function tempScopes() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-handler-'));
  const file = path.join(dir, 'scopes.json');
  return createWorkspaceScopes({ file: () => file });
}

function fakeRes() {
  return {
    status: 0,
    body: null,
    writeHead(status) { this.status = status; return this; },
    setHeader() {},
    end(text) { this.body = JSON.parse(text); },
  };
}

function fakeReq(presented, body) {
  return {
    headers: presented ? { 'x-dsh-device-credential': presented } : {},
    body,
  };
}

function storeOf(record) {
  return { lookup: () => record || null };
}

async function call({ presented = 'tok', body, record = { deviceId: 'dev-1' }, scopes = tempScopes(), store } = {}) {
  const res = fakeRes();
  await handleDeviceWorkspaces(fakeReq(presented, body), res, {
    instanceId: 'instance-1',
    store: store || storeOf(record),
    scopes,
  });
  return { res, scopes };
}

test('缺凭据库或范围台账时如实 503，不静默放行', async () => {
  const res = fakeRes();
  await handleDeviceWorkspaces(fakeReq('tok', { workspaces: [] }), res, { instanceId: 'i', store: null, scopes: null });
  assert.equal(res.status, 503);
});

test('没有可管理的凭据记录：400 no-device-record', async () => {
  for (const presented of ['', 'tok']) {
    const { res } = await call({ presented, record: presented ? null : { deviceId: 'dev-1' } });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'no-device-record');
  }
});

test('缺 workspaces 字段 / 形状不对：400 bad-request', async () => {
  for (const body of [{}, { workspaces: '/work/a' }, { workspaces: 42 }]) {
    const { res } = await call({ body });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'bad-request');
  }
});

test('不限的设备传 null 是幂等成功（不改任何限制）', async () => {
  const { res, scopes } = await call({ body: { workspaces: null } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true, workspaces: null, unrestricted: true });
  assert.equal(scopes.allowedOf('dev-1'), null);
});

test('已受限的设备传 null = 放宽：400 且台账不变', async () => {
  const scopes = tempScopes();
  scopes.setAllowed('dev-1', ['/work/a']);
  const { res } = await call({ body: { workspaces: null }, scopes });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'workspace-escalation-denied');
  assert.deepEqual(scopes.allowedOf('dev-1'), ['/work/a']);
});

test('收窄到子集：200 并落盘', async () => {
  const scopes = tempScopes();
  scopes.setAllowed('dev-1', ['/work/a', '/work/b']);
  const { res } = await call({ body: { workspaces: ['/work/a'] }, scopes });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true, workspaces: ['/work/a'], unrestricted: false });
  assert.deepEqual(scopes.allowedOf('dev-1'), ['/work/a']);
});

test('请求里有一项在范围外：整单 400 且一条都不写', async () => {
  const scopes = tempScopes();
  scopes.setAllowed('dev-1', ['/work/a']);
  const { res } = await call({ body: { workspaces: ['/work/a', '/work/b'] }, scopes });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'workspace-escalation-denied');
  assert.deepEqual(res.body.error.outside, ['/work/b']);
  assert.deepEqual(scopes.allowedOf('dev-1'), ['/work/a'], '被拒的请求不能只写进去一半');
});

test('空数组 = 明确收回全部工作区（不是不限）', async () => {
  const scopes = tempScopes();
  scopes.setAllowed('dev-1', ['/work/a']);
  const { res } = await call({ body: { workspaces: [] }, scopes });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.workspaces, []);
  assert.deepEqual(scopes.allowedOf('dev-1'), [], '空数组要落成「什么都不许」');
});

test('空路径 / 非字符串 / 相对路径：400 bad-request', async () => {
  // 相对路径会在宿主进程的 cwd 下 resolve，「用户以为的 /work/a」会落到别处，范围与
  // 界面显示对不上 —— 这种含糊输入直接拒，不替它猜。
  for (const workspaces of [[''], ['   '], [42], [null], ['relative/work']]) {
    const { res } = await call({ body: { workspaces } });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'bad-request');
  }
});

test('写盘失败：500 persist-failed，不谎报成功', async () => {
  const scopes = {
    allowedOf: () => ['/work/a'],
    setAllowed: () => false,
  };
  const { res } = await call({ body: { workspaces: ['/work/a'] }, scopes });
  assert.equal(res.status, 500);
  assert.equal(res.body.error.code, 'persist-failed');
});
