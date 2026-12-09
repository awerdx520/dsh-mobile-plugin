'use strict';

/**
 * 移动端「这台设备上的移动端插件」自我管理：版本、来源、运行状态、更新与回滚结果。
 *
 * 只管 dsh-mobile-plugin 自己在这台电脑上的版本，不碰电脑上装的全部插件：动别人的插件会把
 * 承载 App 连接的那条链一起带走，而手机没有在电脑前的那双手。判定只有一份真源（外壳的
 * `dshMobilePluginRuntime`），这里只做投影与瘦身。
 *
 * 回滚是宿主自己做的，不是手机按的：装坏了 App 就连不上，那时手机上的回滚按钮发不出去。
 * 外壳装前备份、装完自检，不过就自己退回去；手机只读 `rolledBack` 如实显示，不重新判。
 *
 * 2026-12-10：应用内更新（查 / 装 / 自动开关）已移除 —— 插件改为手动装包。这里只留只读的
 * 版本现场与历史回滚事实，`supported` 恒为 false。
 */

const { sendJson, readJsonBody } = require('../shared/http-util');
const { readShellCompat } = require('../shell-compat.cjs');

/** 一次更新结果的合法状态（外壳给的 `state` 只有这几种取值，别的一律当未知）。 */
const APPLY_STATES = new Set([
  'succeeded',
  'failed',
  'installed-not-swapped',
  'skipped',
  'rolled-back',
  'rolled-back-partial',
]);

/** 来源枚举：npm / linked / file / workspace（声明在 profile 依赖里）。 */
const SOURCES = new Set(['npm', 'linked', 'file', 'workspace']);

/** 外壳服务；没有它（无头部署 / 实现被直接挂载）就是「这台没有升级能力」。 */
function runtimeOf(ctx) {
  try {
    return typeof ctx?.get === 'function' ? ctx.get('dshMobilePluginRuntime') || null : null;
  } catch {
    return null;
  }
}

function textOrNull(value, max = 200) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text ? text.slice(0, max) : null;
}

/**
 * 上一轮更新的账：只挑前端要用的几格。
 *
 * 刻意**不带** `check`（注册表原始响应）与 `command`（本机装法命令行）：都不是 App 该显示
 * 的东西，后端那条路由背了同样的规矩。
 */
function applyView(value) {
  if (!value || typeof value !== 'object') return null;
  const failure = value.failure && typeof value.failure === 'object'
    ? {
      code: textOrNull(value.failure.code, 64),
      message: typeof value.failure.message === 'string' ? value.failure.message : '',
    }
    : null;
  return {
    installed: value.installed === true,
    skipped: value.skipped === true,
    state: typeof value.state === 'string' && APPLY_STATES.has(value.state) ? value.state : null,
    beforeVersion: textOrNull(value.beforeVersion, 64),
    installedVersion: textOrNull(value.installedVersion, 64),
    swapped: value.swapped === true,
    retryable: value.retryable === true,
    /**
     * 装上了、但新版装起来之后自检没过，外壳自己退回了上一代。
     *
     * 这是「回滚」在手机端唯一的表达：它不是一颗按钮，是一条已经发生过的事实。
     */
    rolledBack: value.rolledBack === true,
    /** 退回之后跑着的是哪个版本（外壳只在真的退成功时给）。 */
    runningAfterRollback: textOrNull(value.runningAfterRollback, 64),
    failure,
  };
}

/**
 * 这一台的插件现场。
 *
 * `supported` = 有没有可就地换代的外壳。没有外壳时「装了也没法立刻生效」，界面上要说明
 * 清（无头部署 / 源码挂载的机器就是这种）。
 */
function snapshot(ctx) {
  const runtime = runtimeOf(ctx);
  if (!runtime || typeof runtime.status !== 'function') {
    return {
      supported: false,
      runningVersion: null,
      installedVersion: null,
      source: null,
      appliedAt: null,
      lastApply: null,
      shellChanged: false,
      /** 没有外壳就谈不上能力契约，按最老的外壳降级处理。 */
      shellApiVersion: 0,
      shellLegacy: true,
      /** 没有外壳就读不到这个标记；按「不用提示」处理。 */
      firstInstallPendingRestart: false,
    };
  }
  let raw = {};
  try {
    raw = runtime.status() || {};
  } catch {
    raw = {};
  }
  const source = textOrNull(raw.source, 32);
  const shellApi = readShellCompat(raw);
  return {
    supported: false, // 应用内更新已移除：只读版本现场，不再暴露「能不能就地装」。
    runningVersion: textOrNull(raw.version, 64),
    installedVersion: textOrNull(raw.installedVersion, 64),
    source: source && SOURCES.has(source) ? source : (source || null),
    appliedAt: textOrNull(raw.appliedAt, 64),
    lastApply: applyView(raw.lastApply),
    /** 这个版本连外壳一起改了：换得掉实现，外壳那部分要等下次启动 DSH。 */
    shellChanged: raw.shellChanged === true,
    /** 外壳能力契约：版本为 0 / legacy，说明跑着的外壳比当前代旧（某些新功能要等自然重启）。 */
    shellApiVersion: shellApi.apiVersion,
    shellLegacy: shellApi.legacy,
    /** 第一次装进一台正在跑的 DSH、还没重启过：App 据此要求用户回电脑重启一次。 */
    firstInstallPendingRestart: raw.firstInstallPendingRestart === true,
  };
}

/** `GET /api/mobile/v1/plugin/self` */
async function handlePluginSelf(ctx, _req, res) {
  sendJson(res, 200, { ok: true, plugin: snapshot(ctx) });
}

module.exports = {
  handlePluginSelf,
  snapshot,
  applyView,
  APPLY_STATES,
  SOURCES,
};
