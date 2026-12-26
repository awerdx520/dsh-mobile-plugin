// 按工作区授权：范围台账与判定。
//
// 这里钉的是三条语义（不限 / 空数组什么都不许 / 根与其子目录）以及那条最容易写错的前缀
// 判定：`/work/ab` 不在 `/work/a` 之下。改判定前先看这一份。
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createWorkspaceScopes, workspaceAllowed, MAX_ROOTS } = require('../lib/mobile/workspace-scope.js');

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-scope-'));
  return path.join(dir, 'scopes.json');
}

test('workspaceAllowed：没设过范围（null / undefined / 非数组）一律不限', () => {
  for (const allowed of [null, undefined, 'whatever', 0]) {
    assert.equal(workspaceAllowed(allowed, '/work/a'), true, `${String(allowed)} 应不限`);
    // 连路径都不给也不该拦：这一支代表「本功能与这台设备无关」。
    assert.equal(workspaceAllowed(allowed, ''), true);
  }
});

test('workspaceAllowed：空数组 = 明确什么都不许（fail-closed，不许退化成不限）', () => {
  assert.equal(workspaceAllowed([], '/work/a'), false);
  assert.equal(workspaceAllowed([], ''), false);
});

test('workspaceAllowed：等于根、或在根之下放行', () => {
  const allowed = ['/work/a'];
  assert.equal(workspaceAllowed(allowed, '/work/a'), true);
  assert.equal(workspaceAllowed(allowed, '/work/a/sub'), true);
  assert.equal(workspaceAllowed(allowed, '/work/a/sub/deep/file.txt'), true);
  // 带尾斜杠写成同一个路径也要认。
  assert.equal(workspaceAllowed(allowed, '/work/a/'), true);
});

test('workspaceAllowed：前缀相同的隔壁目录必须拒绝', () => {
  const allowed = ['/work/a'];
  assert.equal(workspaceAllowed(allowed, '/work/ab'), false, '/work/ab 不在 /work/a 之下');
  assert.equal(workspaceAllowed(allowed, '/work/abc/d'), false);
  assert.equal(workspaceAllowed(allowed, '/work/b'), false);
  // 外层目录也不是「之下」。
  assert.equal(workspaceAllowed(allowed, '/work'), false);
  assert.equal(workspaceAllowed(allowed, '/'), false);
});

test('workspaceAllowed：受限设备拿不到路径判否（未分组会话不可见）', () => {
  assert.equal(workspaceAllowed(['/work/a'], ''), false);
  assert.equal(workspaceAllowed(['/work/a'], null), false);
  assert.equal(workspaceAllowed(['/work/a'], undefined), false);
});

test('workspaceAllowed：多个根逐一判定，任一命中即放行', () => {
  const allowed = ['/work/a', '/work/b'];
  assert.equal(workspaceAllowed(allowed, '/work/a/x'), true);
  assert.equal(workspaceAllowed(allowed, '/work/b'), true);
  assert.equal(workspaceAllowed(allowed, '/work/c'), false);
});

test('台账：setAllowed / allowedOf 往返，落盘 0600', () => {
  const file = tempFile();
  const scopes = createWorkspaceScopes({ file: () => file });
  assert.equal(scopes.allowedOf('dev-1'), null, '没设过 = 不限');

  assert.equal(scopes.setAllowed('dev-1', ['/work/a', '/work/a', '/work/b']), true);
  assert.deepEqual(scopes.allowedOf('dev-1'), ['/work/a', '/work/b'], '去重');

  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(raw.scopes['dev-1'], ['/work/a', '/work/b']);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, '范围文件必须是 0600');

  // 新实例读同一份文件（另一个进程/重启后的形状）。
  const again = createWorkspaceScopes({ file: () => file });
  assert.deepEqual(again.allowedOf('dev-1'), ['/work/a', '/work/b']);
});

test('台账：空数组能存下来（= 明确收回全部），null 清除限制', () => {
  const file = tempFile();
  const scopes = createWorkspaceScopes({ file: () => file });
  scopes.setAllowed('dev-2', ['/work/a']);
  scopes.setAllowed('dev-2', []);
  assert.deepEqual(scopes.allowedOf('dev-2'), [], '空数组不是「没设过」');
  assert.equal(scopes.allows('dev-2', '/work/a'), false);

  scopes.setAllowed('dev-2', null);
  assert.equal(scopes.allowedOf('dev-2'), null, '清除后回到不限');
  assert.equal(scopes.allows('dev-2', '/work/a'), true);
});

test('台账：相对路径收成绝对路径，最多 MAX_ROOTS 条', () => {
  const file = tempFile();
  const scopes = createWorkspaceScopes({ file: () => file });
  const many = Array.from({ length: MAX_ROOTS + 8 }, (_, i) => `/work/w${i}`);
  scopes.setAllowed('dev-3', many);
  assert.equal(scopes.allowedOf('dev-3').length, MAX_ROOTS);

  scopes.setAllowed('dev-4', ['work/rel']);
  assert.deepEqual(scopes.allowedOf('dev-4'), [path.resolve('work/rel')]);
});

test('台账：文件缺失兼容旧设备，损坏时拒绝访问和覆盖，修复后可恢复', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-scope-'));
  const file = path.join(dir, 'scopes.json');

  const missing = createWorkspaceScopes({ file: () => file });
  assert.equal(missing.allowedOf('dev-5'), null);

  fs.writeFileSync(file, '{ this is not json');
  const broken = createWorkspaceScopes({ file: () => file });
  assert.deepEqual(broken.allowedOf('dev-5'), []);
  assert.equal(broken.setAllowed('dev-5', null), false);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ this is not json');


  fs.writeFileSync(file, JSON.stringify({ scopes: { 'dev-6': 'oops' } }));
  const wrong = createWorkspaceScopes({ file: () => file });
  assert.deepEqual(wrong.allowedOf('dev-6'), []);
  fs.writeFileSync(file, JSON.stringify({ scopes: {} }));
  assert.equal(wrong.allowedOf('dev-6'), null);
});

test('台账：没给 deviceId 时既不读也不写', () => {
  const file = tempFile();
  const scopes = createWorkspaceScopes({ file: () => file });
  assert.equal(scopes.allowedOf(''), null);
  assert.equal(scopes.setAllowed('', ['/work/a']), false);
});
