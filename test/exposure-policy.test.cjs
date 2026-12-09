// 公网暴露策略：公司/受管环境默认禁止内网穿透（见 lib/shared/exposure-policy.cjs 文件头）。
// 这一组钉住「默认就禁」——它是合规边界，任何默认值或判定口径的改动都要先在这里变红。
'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  ENV_KEY,
  TRUE_VALUES,
  FALSE_VALUES,
  parseFlag,
  allowPublicTunnels,
  resolveAllowPublicTunnels,
  PUBLIC_TUNNEL_DISABLED_REASON,
} = require('../lib/shared/exposure-policy.cjs');

test('默认禁止：没设环境变量、空串、只有空白都不放行', () => {
  assert.equal(allowPublicTunnels({}), false);
  assert.equal(allowPublicTunnels({ [ENV_KEY]: '' }), false);
  assert.equal(allowPublicTunnels({ [ENV_KEY]: '   ' }), false);
  assert.equal(allowPublicTunnels(undefined), false, '没给 env 时按 process.env 读；测试进程没设就是禁');
});

test('显式放行：1 / true / yes / on / allow，大小写与首尾空白都不敏感', () => {
  for (const value of ['1', 'true', 'TRUE', ' yes ', 'On', 'allow', ' YES']) {
    assert.equal(allowPublicTunnels({ [ENV_KEY]: value }), true, value);
    assert.equal(parseFlag(value), true, value);
  }
});

test('显式禁止：0 / false / no / off / deny 与不设同义，但语义更清楚', () => {
  for (const value of ['0', 'false', 'No', 'off', 'DENY']) {
    assert.equal(allowPublicTunnels({ [ENV_KEY]: value }), false, value);
    assert.equal(parseFlag(value), false, value);
  }
});

test('拼错或不认识的值按禁止处理：写错一个字母不能意外把端口暴露到公网', () => {
  for (const value of ['ture', 'enable', 'yes please', '2', 'null']) {
    assert.equal(parseFlag(value), null, value);
    assert.equal(allowPublicTunnels({ [ENV_KEY]: value }), false, value);
  }
});

test('显式选项优先：测试与特殊宿主能把判定钉死，不受当前 env 影响', () => {
  assert.equal(resolveAllowPublicTunnels(true, {}), true);
  assert.equal(resolveAllowPublicTunnels(false, { [ENV_KEY]: '1' }), false);
  assert.equal(resolveAllowPublicTunnels(undefined, { [ENV_KEY]: '1' }), true);
  assert.equal(resolveAllowPublicTunnels(undefined, {}), false);
});

test('认作真/假的取值表不含空串：空值绝不能落进「放行」一侧', () => {
  assert.equal(TRUE_VALUES.has(''), false);
  assert.equal(FALSE_VALUES.has(''), false);
});

test('拒绝文案指向同一个环境变量，告诉用户怎么显式放开', () => {
  assert.match(PUBLIC_TUNNEL_DISABLED_REASON, new RegExp(ENV_KEY));
  assert.match(PUBLIC_TUNNEL_DISABLED_REASON, /内网穿透|公网/);
});
