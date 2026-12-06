// 2026-11-30 需求变更：ZeroNews 改原地一键接入，旧配置页 / 国内列表页 / AuthToken 兜底撤掉，相关断言随之收窄。
// 2026-11-28 需求变更：「去订阅」改跳 ZeroNews 用户中心，不再去官网定价页；旧断言随之收窄。
// 2026-11-28 需求变更：网络配置首页改两张大入口卡，点进去展开对应区域、顶部可返回。
// 2026-11-27 用户反馈第七轮：公网地址/带宽/设备三项同一行，每项标题左值右。
// 2026-11-27 用户反馈第六轮：当前档按钮改「正在使用」，付费档识别回顾（套餐名精确匹配）。
// 2026-11-27 用户反馈第五轮：价格标周期、重点参数加粗标亮、顶部四格压成两格。
// 2026-11-27 用户反馈第四轮：套餐卡片精简——统一按钮/胶囊/去下划线/紧凑布局/加价格。
// 2026-11-27 用户反馈第三轮：排版重做——套餐对照、去标题、地址独行、文案人话化、断开后刷新、去控制台按钮。
// 2026-11-27 用户反馈第二轮：补退出/清除入口、套餐权益扩三档、四格改带宽/设备/在线/并发。
// 2026-11-27 用户按截图反馈：面板去掉重复状态与详细配置按钮、删红框内容、套餐账号搬到标题下做副标题。
// 2026-11-27 需求变更：国内服务商只留 ZeroNews，节点小宝与 FRP 的配置页及文案从面板撤掉，
// 宿主侧线路能力保留；下面相应断言随之收窄。
// 2026-11-27 用户反馈第八轮：未接入时面板给「登录」按钮，点进服务商页走一键接入。
// 网络配置独立页：hash 路由、隐藏顶栏、自建中转检测与明文 http 提示。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

test('网络配置是独立子页：用 hash 路由，刷新留在这一页，并隐藏顶部状态栏', () => {
  // 2026-11-23 需求变更：网络配置拆成三层（主配置页 / 地区页 / 服务商页），路由表搬进
  // lib/network-region.ts，Console 只按页面状态渲染。
  const consoleSrc = read('React', 'src', 'Console.tsx');
  assert.match(consoleSrc, /window\.location\.hash/, '视图要跟地址栏 hash 走');
  assert.match(consoleSrc, /pageFromHash/, '初始视图由 hash 决定（刷新不丢）');
  assert.match(consoleSrc, /'hashchange'/, '前进后退 / 手改 hash 要跟着切视图');
  assert.match(consoleSrc, /page !== 'home' \? null/, '在网络配置这一组页面里不显示顶部状态栏');
  const routes = read('React', 'src', 'lib', 'network-region.ts');
  // 2026-12-06 需求变更：用户要求只保留自定义中转配置，服务商地区页与服务商配置页从面板
  // 整体撤掉；地址栏 hash 只记「语音输入」这一独立页，旧地址一律回落首页。
  assert.ok(routes.includes("voice: 'voice'"), '语音输入页仍按 hash 记');
  assert.ok(!routes.includes('network/'), '地区 / 服务商页路由已撤掉');
});

test('自建中转有「检测」：确认是不是我们的中转、取版本与延迟', () => {
  const page = read('React', 'src', 'components', 'RelayConfigDialog.tsx');
  assert.match(page, /async function checkSelfRelay/, '要有检测函数');
  assert.match(page, /\/api\/relay\/probe-relays/, '复用宿主已有的中转探测端点');
  assert.match(page, /hit\.service === 'dsh-mobile-relay'/, '只认我们中转的服务标识');
  for (const key of ['panel.relay.detect', 'panel.relay.detectOk', 'panel.relay.detectNotOurs', 'panel.relay.detectFail']) {
    assert.ok(page.includes(`'${key}'`), `要用到 ${key}`);
  }
  const panel = read('React', 'src', 'lib', 'i18n', 'messages', 'panel.ts');
  for (const key of ['panel.relay.detect', 'panel.relay.detecting', 'panel.relay.detectOk', 'panel.relay.detectNotOurs', 'panel.relay.detectFail']) {
    // 2026-11-26：新增土耳其语，界面语言数由 10 变 11，断言跟着抬。
    assert.equal(panel.split(`'${key}':`).length - 1, 11, `${key} 要十一门齐全`);
  }
});

test('明文 http 的直连 / 自建中转给出 iPhone ATS 提醒', () => {
  const page = read('React', 'src', 'components', 'RelayConfigDialog.tsx');
  assert.match(page, /panel\.address\.plainHttpWarn/, '明文 http 要提示 ATS');
  const panel = read('React', 'src', 'lib', 'i18n', 'messages', 'panel.ts');
  // 2026-11-26：新增土耳其语，界面语言数由 10 变 11，断言跟着抬。
  assert.equal(panel.split("'panel.address.plainHttpWarn':").length - 1, 11, '提示文案十一门齐全');
});

test('直连地址回环检测：打回宿主自己（service=dsh-mobile-plugin 且 instanceId 一致）', () => {
  const page = read('React', 'src', 'components', 'RelayConfigDialog.tsx');
  // 2026-11-22：检测抽成通用 probeLoop（各栏共用同一套回环口径），判据不变。
  assert.match(page, /async function probeLoop/, '要有回环检测函数');
  assert.match(page, /hit\.service === 'dsh-mobile-plugin'/, '要认宿主自己的服务标识');
  assert.match(page, /hit\.instanceId === status\.instanceId/, 'instanceId 与本机一致才算绕回本机');
  const panel = read('React', 'src', 'lib', 'i18n', 'messages', 'panel.ts');
  for (const key of ['panel.address.detectLoop', 'panel.address.detectLoopOk', 'panel.address.detectLoopOther', 'panel.address.detectLoopFail']) {
    // 2026-11-26：新增土耳其语，界面语言数由 10 变 11，断言跟着抬。
    assert.equal(panel.split(`'${key}':`).length - 1, 11, `${key} 要十一门齐全`);
  }
});

test('局域网 / IPv6 只选不手填，且能「添加地址」', () => {
  const page = read('React', 'src', 'components', 'RelayConfigDialog.tsx');
  assert.match(page, /readOnly/, '地址框设为只读（只能选）');
  assert.match(page, /function submitAdd/, '要有添加地址的处理');
  assert.match(page, /setAddOpen\('lan'\)/, '局域网能添加地址');
  assert.match(page, /setAddOpen\('ipv6'\)/, 'IPv6 能添加地址');
  assert.match(page, /extraLan/, '手动添加的局域网地址并入候选');
  // 2026-12-01：这一栏在宿主那边只挪候选顺序、不新增地址，网卡上没有的地址保存必被 400 拒。
  // 前端要按同一份候选先拦，并且只存裸地址（宿主按地址匹配，带端口永远匹配不上）。
  assert.match(page, /preferredCandidates/, '局域网那栏要按宿主检测到的候选先拦');
  assert.match(page, /preferredCandidates\.includes\(address\)/, '填的地址必须落在宿主检测到的候选里');
  assert.match(page, /setPreferredLan\(address\)/, '存进去的要是裸地址，不是用户敲的「主机:端口」');
  const panel = read('React', 'src', 'lib', 'i18n', 'messages', 'panel.ts');
  for (const key of ['panel.address.add', 'panel.address.addInvalid']) {
    // 2026-11-26：新增土耳其语，界面语言数由 10 变 11，断言跟着抬。
    assert.equal(panel.split(`'${key}':`).length - 1, 11, `${key} 要十一门齐全`);
  }
});

test('FRP 直连管理：读当前配置、保存并启动、停止', () => {
  const page = read('React', 'src', 'components', 'RelayConfigDialog.tsx');
  assert.match(page, /frpConfig\(\)/, '打开时读取当前 frpc 配置');
  assert.match(page, /async function saveFrp/, '保存并启动');
  assert.match(page, /async function stopFrpNow/, '停止');
  assert.match(page, /panel\.frp\.manageTitle/, '要有 FRP 管理区');
  const panel = read('React', 'src', 'lib', 'i18n', 'messages', 'panel.ts');
  for (const key of ['panel.frp.manageTitle', 'panel.frp.configLabel', 'panel.frp.saveStart', 'panel.frp.statusRun', 'panel.frp.statusStop']) {
    // 2026-11-26：新增土耳其语，界面语言数由 10 变 11，断言跟着抬。
    assert.equal(panel.split(`'${key}':`).length - 1, 11, `${key} 要十一门齐全`);
  }
});

test('宿主探测端点也认宿主自己的健康响应（供直连回环检测）', () => {
  const cp = read('lib', 'routes', 'control-plane.js');
  assert.match(cp, /who\.service === 'dsh-mobile-plugin'/, 'probe-relays 要识别宿主自身的健康响应');
  assert.match(cp, /instanceId: who\.instanceId/, '要把 instanceId 带回面板做回环比对');
  assert.match(cp, /path: '\/api\/relay\/frp\/config'/, '要有读取 frpc 配置的路由');
  assert.ok(/readConfig/.test(read('lib', 'frpc', 'runner.cjs')), 'runner 要暴露 readConfig');
});

test('公网 IPv4 有独立一栏，写 manualIpv4Url', () => {
  const page = read('React', 'src', 'components', 'RelayConfigDialog.tsx');
  assert.match(page, /panel\.address\.ipv4Url/, '要有公网 IPv4 一栏');
  assert.match(page, /patch\.manualIpv4Url\s*=/, '保存写 manualIpv4Url');
  assert.match(page, /addressBook\?\.manualIpv4/, '现值从地址库 manualIpv4 预填');
  const panel = read('React', 'src', 'lib', 'i18n', 'messages', 'panel.ts');
  for (const key of ['panel.address.ipv4Url', 'panel.address.ipv4Placeholder']) {
    // 2026-11-26：新增土耳其语，界面语言数由 10 变 11，断言跟着抬。
    assert.equal(panel.split(`'${key}':`).length - 1, 11, `${key} 要十一门齐全`);
  }
});

test('宿主把公网 IPv4 单列一格并缀进候选（地址库与手机候选都覆盖）', () => {
  const cp = read('lib', 'routes', 'control-plane.js');
  assert.match(cp, /manualIpv4/, '地址库要带上公网 IPv4');
  assert.match(cp, /withManualIpv4Candidate/, '公网候选要缀上手填 IPv4');
  const lan = read('lib', 'relay', 'lan-network.cjs');
  assert.match(lan, /function manualIpv4Candidate/, '要有 manualIpv4Candidate（只认 IPv4 字面量）');
  assert.match(read('lib', 'routes', 'mobile-api.js'), /withManualIpv4Candidate/, '手机 connection-info 候选也要带上');
  assert.match(read('lib', 'relay', 'pairing-payload.cjs'), /withManualIpv4Candidate/, '二维码候选也要带上');
});

test('网络配置页分区：主配置页平铺字段，服务商入口已撤', () => {
  // 2026-11-22 需求变更：去掉会产生歧义的分组大标题，字段直接平铺。
  // 2026-12-06 需求变更：用户要求只保留自定义中转配置——配置首页不再挂服务商入口卡与
  // 服务商线路面板，地区页与服务商配置页整体撤掉，只保留自定义网络字段。
  const page = read('React', 'src', 'components', 'RelayConfigDialog.tsx');
  for (const key of ['panel.network.secRelay', 'panel.network.secDirect', 'panel.network.secLocal', 'panel.network.secFrp']) {
    assert.ok(!page.includes(`'${key}'`), `不再渲染分组标题 ${key}`);
  }
  assert.ok(!page.includes('NetworkRegions'), '配置首页不再挂服务商线路面板');
  assert.ok(!page.includes('panel.network.choice.'), '服务商入口卡与返回栏文案已删');
  assert.ok(!fs.existsSync(path.join(ROOT, 'React', 'src', 'components', 'NetworkRegions.tsx')), '服务商线路区组件已删除');
  assert.ok(!fs.existsSync(path.join(ROOT, 'React', 'src', 'components', 'ProviderRegionPanel.tsx')), '服务商面板组件已删除');
  assert.ok(!fs.existsSync(path.join(ROOT, 'React', 'src', 'lib', 'i18n', 'messages', 'provider-region.ts')), '服务商字典已删除');
  assert.ok(!page.includes('<JdxbLineCard />'), '节点小宝不在主配置页里');
  // 2026-12-06 需求变更：用户要求只保留自定义中转配置，服务商列表 / 配置页 / 命名隧道页
  // 从面板整体撤掉，宿主侧线路能力保留。
  for (const gone of ['ChinaLinesPage.tsx', 'ZeroNewsPage.tsx', 'GlobalLinesPage.tsx', 'CloudflarePage.tsx', 'ZeroNewsQuickLink.tsx', 'ProviderCard.tsx', 'ProviderLook.tsx', 'CloudflareNamedSection.tsx']) {
    assert.ok(!fs.existsSync(path.join(ROOT, 'React', 'src', 'components', gone)), `${gone} 已删除`);
  }
  assert.ok(!page.includes('ProviderCard'), '配置页不再引用服务商卡');
  for (const key of ['panel.address.direct', 'panel.address.tcp', 'panel.address.ipv4Url', 'panel.address.ipv6Url']) {
    assert.ok(page.includes(`'${key}'`), `要有字段 ${key}`);
  }
});

test('网络配置首页直接铺自定义字段：不再有服务商入口卡、选择态与返回栏', () => {
  // 2026-11-28 曾把首页改成两张大入口卡（服务商 / 自定义网络）。
  // 2026-12-06 用户要求删掉「推荐服务商」，入口卡与选择态一并撤掉，字段直接铺开。
  const page = read('React', 'src', 'components', 'RelayConfigDialog.tsx');
  assert.ok(!page.includes("useState<'choice'"), '不再有入口卡选择态');
  assert.ok(!page.includes('NetworkChoiceCard'), '入口卡组件已删');
  assert.ok(!page.includes('panel.network.choice.'), '入口卡文案已删');
  assert.ok(!page.includes('min-h-[220px]'), '不再渲染大入口卡');
  assert.match(page, /panel\.network\.customTitle/, '自定义网络标题还在');
  assert.match(page, /flex items-center justify-end gap-2 border-t border-border-muted p-3/, '保存栏常显');
});

test('FRP 断开/重置后刷新 status：回调经 RelayConfigDialog 与 Console 仍在', () => {
  const config = read('React', 'src', 'components', 'RelayConfigDialog.tsx');
  assert.match(config, /onProviderChanged\?: \(\) => void/, '回调仍由外层传入');
  const consoleSrc = read('React', 'src', 'Console.tsx');
  assert.match(consoleSrc, /onProviderChanged=\{\(\) => void loadStatus\(\)\}/, 'Console 收到回调后重读 status');
});

