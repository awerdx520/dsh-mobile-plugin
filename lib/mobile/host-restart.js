'use strict';

const { performance } = require('node:perf_hooks');
const { sendJson } = require('../shared/http-util');
const { requestHostRestart } = require('./extension-data');

// 进程内重载插件、切换线路或重启网络服务均不会改变此值。
const startedAt = Math.floor(performance.timeOrigin);

async function handleHostRestart(ctx, req, res) {
  const fail = (status, code, message) => sendJson(res, status, { ok: false, error: { code, message } });
  if (!req.__dshE2ee) return fail(400, 'e2ee-required', '请使用加密配对');
  const checkOnly = req.method === 'GET';
  if (checkOnly) {
    // 重连轮询只读启动时间，避免反复请求 toolkit 的完整设置。
    if (new URL(req.url, 'http://localhost').searchParams.get('check') !== '1')
      return sendJson(res, 200, { ok: true, startedAt });
  } else {
    if (req.method !== 'POST') return fail(405, 'method-not-allowed', '仅支持 GET 和 POST');
    if (req.body?.confirm !== true || Object.keys(req.body).length !== 2)
      return fail(400, 'confirmation-required', '请确认重启 DSH');
    if (req.body.startedAt !== startedAt)
      return fail(409, 'host-changed', 'DSH 已重新启动，请刷新后再操作');
  }

  let response;
  try {
    response = await requestHostRestart(ctx, checkOnly);
  } catch {
    return fail(503, 'restart-unavailable', '请检查电脑端 DSH 网页服务');
  }
  if (response.status === 404)
    return fail(501, 'restart-unavailable', '请在电脑端安装并启用 dsh-toolkit 的重启功能');
  if (response.status === 401 || response.status === 403)
    return fail(503, 'restart-unavailable', '电脑端 DSH 未授权本机重启服务');
  let result;
  try { result = JSON.parse(response.body); } catch { /* 不透传宿主响应 */ }
  if (result?.ok === true && (checkOnly ? result.pending === true : response.status === 202))
    return fail(409, 'restart-pending', '电脑端已有重启或关闭操作在等待执行');
  if (checkOnly) {
    if (response.status !== 200 || result?.ok !== true || result.pid !== process.pid || result.pending !== false)
      return fail(503, 'restart-unavailable', '无法确认当前 DSH 的重启服务，请检查 dsh-toolkit');
    const settings = result.settings;
    const target = settings?.restartMode === 'command' ? settings.restartCommand : settings?.unit;
    if (typeof target !== 'string' || !target.trim())
      return fail(503, 'restart-unavailable', '请在电脑端配置 dsh-toolkit 的重启命令或服务名');
    return sendJson(res, 200, { ok: true, startedAt, ready: true });
  }
  if (response.status !== 200 || result?.ok !== true || result.note !== 'restart scheduled')
    return fail(502, 'restart-unconfirmed', '未收到电脑端的重启回执');
  return sendJson(res, 202, { ok: true, scheduled: true, startedAt });
}

module.exports = { handleHostRestart };
