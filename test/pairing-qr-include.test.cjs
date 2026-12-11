// 2026-11-30：放大二维码的五类勾选回归：只留手填、全不选不出空码。
// 2026-12-12：缺省从「全选」改成「自建中转 + 局域网」；五类全给仍与不过滤逐字一致。
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  pairingPayload,
  pairingHasAddress,
  parsePairingInclude,
  filterPairingInclude,
  PAIRING_INCLUDE_KEYS,
  DEFAULT_PAIRING_INCLUDE_KEYS,
} = require('../lib/relay/pairing-payload.cjs');

const PORT = 18787;
const stateOf = (extra = {}) => ({
  name: 'host',
  instanceId: 'i1',
  pairingCode: '123456',
  pairingTicket: 'x'.repeat(43),
  enabled: true,
  relayUrl: 'https://relay.example.com',
  lanEnabled: true,
  lanPort: PORT,
  manualLanUrl: 'https://manual.example.com',
  manualIpv4Url: 'https://8.8.4.4',
  manualTcpUrl: 'tcp.example.com:9000',
  manualIpv6Url: 'http://[240e:338::998]:18787',
  ...extra,
});
const fresh = () => pairingPayload(stateOf(), PORT);

test('缺省只带自建中转与局域网：参数缺失即缺省集合，五类全给仍逐字不变', () => {
  const plain = fresh();
  const all = fresh();
  filterPairingInclude(all.payload, PAIRING_INCLUDE_KEYS.join(','), stateOf());
  assert.deepEqual([...parsePairingInclude(null)], [...DEFAULT_PAIRING_INCLUDE_KEYS], '参数缺失就是缺省集合');
  assert.deepEqual([...parsePairingInclude(undefined)], [...DEFAULT_PAIRING_INCLUDE_KEYS], 'undefined 同 null');
  assert.equal(parsePairingInclude(PAIRING_INCLUDE_KEYS.join(',')), null, '五类全给等价于不过滤');
  assert.deepEqual(all.payload, plain.payload);
  assert.equal(all.text, plain.text);
});

test('缺省码：手填直连 / 公网 IPv6 / TCP 桥都不进码，中转与自动发现照旧', () => {
  const { payload } = fresh();
  filterPairingInclude(payload, null, stateOf());
  assert.equal(payload.relayUrl, 'https://relay.example.com', '自建中转在缺省码里');
  assert.equal(payload.directUrl, undefined, '手填直连不在缺省码里');
  assert.equal(payload.tcpUrl, undefined, 'TCP 桥不在缺省码里');
  assert.equal(payload.ipv6Candidates, undefined, '公网 IPv6 不在缺省码里');
  assert.ok(!payload.lanUrls.includes('https://manual.example.com'), '手填直连不进缺省码的 lanUrls');
  assert.ok(!payload.lanUrls.includes('https://8.8.4.4'), '手填 IPv4 不进缺省码的 lanUrls');
  assert.ok(!payload.lanUrls.includes('http://tcp.example.com:9000'), 'TCP 桥不进缺省码的 lanUrls');
  assert.equal(pairingHasAddress(payload), true, '中转还在，缺省码仍能配对');
});

test('只留手填：手填直连与手填 IPv4 保留，中转 / 自动发现 / IPv6 / TCP 全剔', () => {
  const { payload } = fresh();
  filterPairingInclude(payload, 'direct', stateOf());
  assert.equal(payload.relayUrl, undefined);
  assert.equal(payload.relayUrls, undefined);
  assert.equal(payload.ipv6Candidates, undefined);
  assert.equal(payload.tcpUrl, undefined);
  assert.equal(payload.directUrl, 'https://manual.example.com');
  assert.deepEqual(payload.lanUrls, ['https://manual.example.com', 'https://8.8.4.4']);
  assert.equal(pairingHasAddress(payload), true, '留手填也还是一张能配对的码');
});

test('只留自动发现：手填 / 中转 / IPv6 / TCP 桥都不进码', () => {
  const { payload } = fresh();
  filterPairingInclude(payload, 'lan', stateOf());
  assert.equal(payload.relayUrl, undefined);
  assert.equal(payload.directUrl, undefined);
  assert.equal(payload.tcpUrl, undefined);
  assert.equal(payload.ipv6Candidates, undefined);
  assert.ok(!payload.lanUrls.includes('https://manual.example.com'));
  assert.ok(!payload.lanUrls.includes('https://8.8.4.4'));
  assert.ok(!payload.lanUrls.includes('http://tcp.example.com:9000'));
});

test('全不选：削完没有任何地址，宿主不出空码；面板只提示不发请求', () => {
  const { payload } = fresh();
  filterPairingInclude(payload, '', stateOf());
  assert.deepEqual(payload.lanUrls, []);
  assert.equal(payload.relayUrl, undefined);
  assert.equal(payload.directUrl, undefined);
  assert.equal(payload.tcpUrl, undefined);
  assert.equal(payload.ipv6Candidates, undefined);
  assert.equal(pairingHasAddress(payload), false);

  const src = path.join(__dirname, '..', 'React', 'src');
  const card = fs.readFileSync(path.join(src, 'components', 'PairingCard.tsx'), 'utf8');
  assert.match(card, /if \(next\.length === 0\) return/, '空集合当场返回，不发取码请求');
  assert.match(card, /setQrInclude\(\[\.\.\.PAIRING_DEFAULT_QR_KEYS\]\)/, '每次打开弹窗回到缺省两项');
  assert.match(card, /useState<PairingQrKey\[\]>\(\[\.\.\.PAIRING_DEFAULT_QR_KEYS\]\)/, '初始勾选也是缺省两项');
  assert.match(card, /panel\.pairing\.qrIncludeNone/, '空集合给提示');
});

test('服务商线路不在这五类里：routes 与它进 lanUrls 的那份兼容副本照旧', () => {
  const { payload } = pairingPayload(stateOf({ frpUrl: 'https://zero.example.com' }), PORT);
  filterPairingInclude(payload, 'tcp', stateOf({ frpUrl: 'https://zero.example.com' }));
  assert.deepEqual(payload.routes.map((row) => row.url), ['https://zero.example.com']);
  assert.ok(payload.lanUrls.includes('https://zero.example.com'));
  assert.equal(payload.tcpUrl, 'tcp.example.com:9000');
});

test('出码路由：缺省也过滤，五类全给仍不过滤，取码那两行保持原样', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'routes', 'control-plane.js'), 'utf8');
  assert.match(src, /query\.get\('include'\)/);
  assert.match(src, /pairingPayload\.filterInclude\(payload, include, source\)/, '参数缺失也过滤');
  assert.equal(src.includes('if (include !== null)'), false, '旧的「缺省不过滤」写法已删');
  const snapshot = '    const source = previewUrl ? { ...state, relayUrl: previewUrl, relayUrls: [previewUrl] } : state\n    const { payload } = pairingPayload(source, lanPortInUse())\n';
  assert.ok(src.includes(snapshot), '票据复核的变异用例钉着这两行，不能改');
});

test('网页版与面板的缺省勾选同一组：中转 + 局域网', () => {
  const api = fs.readFileSync(
    path.join(__dirname, '..', 'React', 'src', 'lib', 'api.ts'), 'utf8');
  assert.match(api, /export const PAIRING_DEFAULT_QR_KEYS: readonly PairingQrKey\[\] = \['relay', 'lan'\]/);
  assert.match(api, /wanted === PAIRING_DEFAULT_QR_KEYS\.join\(','\)/, '缺省组合不带参数');

  const client = fs.readFileSync(path.join(__dirname, '..', 'lib', 'client.js'), 'utf8');
  assert.match(client, /const PAIRING_DEFAULT_KEYS = \['relay', 'lan'\]/);
  assert.match(client, /useState\(\[\.\.\.PAIRING_DEFAULT_KEYS\]\)/, '设置页初始勾选只有两项');
  assert.match(client, /sameAsDefault \? '' :/, '缺省组合不发 include 参数');
});

test('命令行与自检也按缺省集合出码 / 拨地址', () => {
  const cli = fs.readFileSync(path.join(__dirname, '..', 'lib', 'cli', 'pair.cjs'), 'utf8');
  assert.match(cli, /filterPairingInclude\(payload, null, state\)/, '终端码也按缺省集合过滤');
  assert.match(cli, /const text = pairingText\(payload\)/, '过滤后要重新拼 text');
  const check = fs.readFileSync(path.join(__dirname, '..', 'lib', 'relay', 'pairing-check.cjs'), 'utf8');
  assert.match(check, /filterPairingInclude\(payload, null, state\)/, '自检清单对齐缺省码');
});

test('五类勾选与全不选提示在十一门语言里都齐', () => {
  const text = fs.readFileSync(
    path.join(__dirname, '..', 'React', 'src', 'lib', 'i18n', 'messages', 'panel.ts'), 'utf8');
  for (const suffix of ['Title', 'Relay', 'Lan', 'Direct', 'Ipv6', 'Tcp', 'None']) {
    const key = `panel.pairing.qrInclude${suffix}`;
    const count = (text.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'g')) ?? []).length;
    assert.equal(count, 11, `${key} 要十一门语言都有`);
  }
});
