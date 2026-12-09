// 公网暴露策略：公司/受管环境默认禁止一切「把本机端口挂到公网」的内网穿透线路。
// 2026-12-10：安全审查发现 Cloudflare 兜底隧道会在没有任何用户动作的情况下自动起一条
// 公网随机域名（`cloudflared/runner.cjs` 的 `enabled: !exists(paths.disabled)`）。公司环境
// 明确不允许这种暴露，所以这里做成**默认拒绝**：想启用穿透必须由部署者显式设环境变量。
'use strict';

/**
 * 允许公网穿透的环境变量。值为真时才放行；未设置、空串、无法识别的值一律按禁止处理。
 *
 * 为什么用环境变量而不是面板开关：这是一条**合规边界**，不是体验偏好。面板上的开关会被
 * 误点、会被同步到别的机器、也会随旧配置一起被恢复；环境变量交给部署者（容器编排、服务器
 * 的 systemd 单元、启动脚本）控制，才不会被一次误操作推翻。
 */
const ENV_KEY = 'DSH_MOBILE_ALLOW_PUBLIC_TUNNELS';

/** 认作「是」的取值（大小写不敏感，容许首尾空白）。 */
const TRUE_VALUES = new Set(['1', 'true', 'yes', 'on', 'allow']);
/** 认作「否」的取值。显式写 0/false 的部署跟不写一样都是禁，但语义更清楚。 */
const FALSE_VALUES = new Set(['0', 'false', 'no', 'off', 'deny']);

/**
 * 解析一个开关值。返回 `true` / `false` / `null`（没写或认不出）。
 *
 * 认不出的值按 `null` 处理、最终落到「禁止」：拼错的变量名或值（`ture`、`enable`）不该
 * 意外把端口暴露出去。
 */
function parseFlag(value) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim().toLowerCase();
  if (!text) return null;
  if (TRUE_VALUES.has(text)) return true;
  if (FALSE_VALUES.has(text)) return false;
  return null;
}

/**
 * 此刻是否允许公网穿透线路（Cloudflare 快速/命名隧道、ZeroNews、节点小宝、frpc、tailcat、p2p）。
 *
 * 缺省 **false**：公司环境开箱即符合「不使用内网穿透」的要求；需要公网线路的部署显式设置
 * `DSH_MOBILE_ALLOW_PUBLIC_TUNNELS=1` 并重启 DSH。
 *
 * 注意这不包含**中转**（relay）：中转是本机主动出站连到中继服务器、由中继转发请求，不做
 * 端口映射；它是否可用由「远程控制」总开关（`state.enabled`）单独决定。若公司连中转也禁止，
 * 保持总开关关闭即可（它默认就是关的）。
 *
 * @param {NodeJS.ProcessEnv} [env] 便于测试注入；生产用 `process.env`。
 * @returns {boolean}
 */
function allowPublicTunnels(env = process.env) {
  return parseFlag(env && env[ENV_KEY]) === true;
}

/** 被拦下时给用户看的原因（面板错误、日志、拒绝响应共用同一句）。 */
const PUBLIC_TUNNEL_DISABLED_REASON = `已按安全策略禁用公网穿透（内网穿透会把本机端口暴露到公网）。
如确需启用，请设置环境变量 ${ENV_KEY}=1 后重启 DSH；公司环境请保持默认。`;

/**
 * 各模块共用的判定：显式选项优先（测试与特殊宿主可注入），否则读环境变量。
 *
 * @param {boolean|undefined} explicit 调用方传进来的 `allowPublicTunnels` 选项
 * @param {NodeJS.ProcessEnv} [env]
 */
function resolveAllowPublicTunnels(explicit, env = process.env) {
  return typeof explicit === 'boolean' ? explicit : allowPublicTunnels(env);
}

module.exports = {
  ENV_KEY,
  TRUE_VALUES,
  FALSE_VALUES,
  parseFlag,
  allowPublicTunnels,
  resolveAllowPublicTunnels,
  PUBLIC_TUNNEL_DISABLED_REASON,
};
