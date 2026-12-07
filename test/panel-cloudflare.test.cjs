// Cloudflare 兜底隧道：ConnectionCard 入口行 + CloudflarePanel 开关/状态源码断言。
// 等待端口时两处都要带出局域网端口的真实错误，别让用户误判这条隧道。
// 接口与文案由 api.ts / panel.ts 钉住；管理弹窗与国际线路页共用 CloudflarePanel，不写两份实现。
// 2026-11-28 需求变更：错误文案按语言取词，回包与状态里的原文不再直接透出；断言跟着改，行为检查不放宽。
'use strict';

/**
 * Cloudflare 兜底隧道的面板这半段。
 *
 * 宿主侧的守护进程、路由另有测试钉着；这条只钉面板：
 *   1. 「连接状态」卡在 TCP 直连那一行下面新起一行「Cloudflare 兜底」，带一颗「管理」按钮；
 *   2. 点「管理」打开的 CloudflareDialog 里有开关，开调 `/api/cloudflare/start`、关调 `/stop`，
 *      请求中禁用、失败行内红字，状态行能读出「可用 / 运行中 / 错误」；
 *   3. 网络配置弹窗那扇已经搬走，不再留第二份实现；
 *   4. api.ts 提供接口与状态类型，中英等十一门语言词条齐平。
 */

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');

test('ConnectionCard 在 TCP 行下面新起一行 Cloudflare 兜底，带「管理」按钮', () => {
  const card = read('React', 'src', 'components', 'ConnectionCard.tsx');
  // 这一行放在 TCP 直连那行之后：先出现 panel.connection.tcp，再出现 panel.cloudflare.title。
  const tcpAt = card.indexOf('panel.connection.tcp');
  const cfAt = card.indexOf('panel.cloudflare.title');
  assert.ok(tcpAt > 0, '找不到 TCP 直连那一行');
  assert.ok(cfAt > tcpAt, 'Cloudflare 兜底这一行要在 TCP 直连下面');
  assert.match(card, /onManageCloudflare/, '要接上打开 Cloudflare 弹窗的回调');
  assert.match(card, /cloudflareTextKey/, '状态字要走状态映射');
  assert.match(card, /panel\.cloudflare\.disabled/, '未启用是一种状态');
  assert.match(card, /panel\.cloudflare\.running/, '运行中是一种状态');
  assert.match(card, /ToneValue/, '状态值复用现有的状态点组件');
  assert.match(card, /t\('panel\.(cf|tailcat)\.manage'\)|panel\.cloudflare\.manage/, '「管理」按钮文案走字典');
});

test('Cloudflare 管理组件已随控制台页删除，接口契约仍由 api.ts 提供', () => {
  // 2026-12-07：控制台页删除后，CloudflarePanel / CloudflareDialog 都没有挂载点了，
  // 一并清掉；开关与请求逻辑改由 DSH 设置页的 client.js 承担。
  for (const gone of ['CloudflarePanel.tsx', 'CloudflareDialog.tsx']) {
    assert.equal(fs.existsSync(path.join(ROOT, 'React', 'src', 'components', gone)), false, `${gone} 已删除`);
  }
  const routes = read('lib', 'routes', 'control-plane.js');
  assert.match(routes, /'\/api\/cloudflare\/start'/, '宿主启停路由保留，移动端与其它客户端仍可用');
  assert.match(routes, /'\/api\/cloudflare\/stop'/, '停止路由同样保留');
});

test('连接卡的 Cloudflare 行在等待端口时也带出局域网错误', () => {
  const card = read('React', 'src', 'components', 'ConnectionCard.tsx');
  assert.match(card, /cloudflare\?\.waitingForPort && status\.lan\?\.error \? \{ detail: apiMessageText\(status\.lan\.error\) \}/);
});

test('网络配置弹窗不再重复一份 Cloudflare 开关', () => {
  const dialog = read('React', 'src', 'components', 'RelayConfigDialog.tsx');
  assert.doesNotMatch(dialog, /panel\.cloudflare\./, 'Cloudflare 那一栏已挪到 ConnectionCard + CloudflareDialog，别留两份实现');
  assert.doesNotMatch(dialog, /cloudflareStart|cloudflareStop/, '网络配置弹窗不再直接调 Cloudflare 接口');
});

test('控制台页已删除：Cloudflare 管理入口只剩设置页那一份', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  assert.ok(
    !fs.existsSync(path.join(__dirname, '..', 'React', 'src', 'Console.tsx')),
    '控制台页 2026-12-07 删除，Cloudflare 开关只在 DSH 设置页',
  );
});

test('api.ts 提供 cloudflareStart / cloudflareStop，打对路径，并给状态类型', () => {
  const api = read('React', 'src', 'lib', 'api.ts');
  assert.match(api, /export function cloudflareStart\(\): Promise<CloudflareActionReply> \{\s*return apiPost\('\/api\/cloudflare\/start'\)/, '开启走 POST /api/cloudflare/start');
  assert.match(api, /export function cloudflareStop\(\): Promise<CloudflareActionReply> \{\s*return apiPost\('\/api\/cloudflare\/stop'\)/, '关闭走 POST /api/cloudflare/stop');
  assert.match(api, /export type CloudflareStatus = \{/, '要有 CloudflareStatus 类型');
  for (const field of ['available', 'enabled', 'running', 'url', 'error', 'startedAt', 'starting', 'retrying', 'waitingForPort']) {
    assert.match(api, new RegExp(`\\b${field}[?]?:`), `CloudflareStatus 要带 ${field}`);
  }
  assert.match(api, /cloudflare\?: CloudflareStatus \| null/, 'StatusView 要带上 cloudflare 这一格');
  const view = api.slice(api.indexOf('export type StatusView'));
  const at = view.indexOf('cloudflare?:');
  assert.ok(at > 0 && at < view.indexOf('}'), 'cloudflare 字段要在 StatusView 里');
});

test('Cloudflare 那批文案在十一门语言里都有', () => {
  const panel = read('React', 'src', 'lib', 'i18n', 'messages', 'panel.ts');
  for (const key of [
    'title',
    'state',
    'available',
    'unavailable',
    'running',
    'starting',
    'retrying',
    'waitingForPort',
    'url',
    'error',
    'disabled',
  ]) {
    const needle = `'panel.cloudflare.${key}':`;
    const count = panel.split(needle).length - 1;
    // 2026-11-26：新增土耳其语，界面语言数由 10 变 11，断言跟着抬。
    assert.equal(count, 11, `${needle} 要有十一门语言，实际 ${count}`);
  }
});

test('远程电脑线路里 cloudflare 通道有中文名，十一门语言齐平', () => {
  const remote = read('React', 'src', 'lib', 'i18n', 'messages', 'remote-computers.ts');
  const needle = "'panel.remote.channel.cloudflare':";
  // 2026-11-26：新增土耳其语，界面语言数由 10 变 11，断言跟着抬。
  assert.equal(remote.split(needle).length - 1, 11, `${needle} 要有十一门语言`);
  const card = read('React', 'src', 'components', 'RemoteComputersCard.tsx');
  assert.match(card, /cloudflare: 'cloudflare'/, 'channelText 的键映射要认得 cloudflare');
});
