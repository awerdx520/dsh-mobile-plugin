// 操作审计账本的单元测试：只测纯工厂（有界、截断、倒序、过滤敏感字段），不碰路由装配。
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { createAuditLog, AUDIT_LIMIT } = require('../lib/mobile/audit-log.cjs');

test('record 落一条、list 最新在前', () => {
  const audit = createAuditLog({ now: () => 1000 });
  audit.record('device-paired', { deviceId: 'dev-abcdef123456', permissions: 3, viaTicket: true });
  audit.record('device-revoked', { deviceId: 'dev-xyz', count: 1 });
  const entries = audit.list();
  assert.equal(entries.length, 2);
  assert.equal(entries[0].action, 'device-revoked', '最新在前');
  assert.equal(entries[1].action, 'device-paired');
  assert.equal(entries[0].at, 1000);
});

test('deviceId 超过 8 位截断，不落完整标识', () => {
  const audit = createAuditLog();
  audit.record('device-paired', { deviceId: 'device-1234567890-abcdef' });
  const [entry] = audit.list();
  assert.equal(entry.deviceId, 'device-1…', '前 8 位 + 省略号');
  assert.ok(!JSON.stringify(entry).includes('1234567890'), '完整 id 不进账');
});

test('短 deviceId 原样保留，空 deviceId 不写该格', () => {
  const audit = createAuditLog();
  audit.record('a', { deviceId: 'short' });
  audit.record('b', {});
  const entries = audit.list();
  assert.equal(entries[1].deviceId, 'short');
  assert.equal('deviceId' in entries[0], false, '没给 deviceId 就不写');
});

test('满上限丢最旧', () => {
  const audit = createAuditLog({ limit: 3 });
  for (let i = 0; i < 5; i++) audit.record('r', { count: i });
  const entries = audit.list();
  assert.equal(entries.length, 3);
  assert.equal(entries[0].count, 4, '最新保留');
  assert.equal(entries[2].count, 2, '最旧两条被丢');
});

test('只记判别位：敏感字段不落账', () => {
  const audit = createAuditLog();
  audit.record('device-paired', { token: 'secret-token', secret: 'x', deviceId: 'dev-123', permissions: 2 });
  const [entry] = audit.list();
  assert.equal('token' in entry, false);
  assert.equal('secret' in entry, false);
  assert.equal(entry.permissions, 2);
});

test('clear 清空账本', () => {
  const audit = createAuditLog();
  audit.record('r');
  audit.clear();
  assert.equal(audit.list().length, 0);
});

test('默认上限即 AUDIT_LIMIT', () => {
  const audit = createAuditLog();
  for (let i = 0; i < AUDIT_LIMIT + 10; i++) audit.record('r');
  assert.equal(audit.list().length, AUDIT_LIMIT);
});
