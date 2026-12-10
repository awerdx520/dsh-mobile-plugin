'use strict';

/**
 * 手机自助收窄工作区范围：`POST /api/mobile/v1/device-credential/workspaces`。
 *
 * body 两种形状：
 *   - `{ workspaces: ["/abs/a", "/abs/b"] }` —— 只允许这几个工作区（逐项必须是**当前允许
 *     范围内**的目录，见下方「只许收窄」）；
 *   - `{ workspaces: null }` —— 清除限制、回到不限。这**只**在当前本来就是不限时接受
 *     （幂等），否则就是放宽，一律 400 拒绝。
 *
 * ## 为什么只许收窄
 *
 * 与 `device-permissions.js` 同一条原则：手机只能收回自己的访问面，提权/放宽必须在电脑端
 * 操作。界面被绕过、请求被伪造时，宿主这一层仍然只接受「更小或相等」的范围 —— 请求里任何
 * 一个工作区不在当前允许集合里，当场 400，绝不放行。真正的放宽入口留在电脑控制面。
 *
 * ## 为什么清除限制也算「放宽」
 *
 * 「不限」是最大的范围。当前受限的设备调 `workspaces: null` 等于把限制整个抹掉，所以它与
 * 提权同类。当前已经不限时再传 null 什么都不变，允许调用（幂等调用不该报错）。
 */

const path = require('node:path');

const { sendJson, readJsonBody } = require('../shared/http-util.js');
const { presentedCredential } = require('./device-permissions.js');
const { workspaceAllowed, normalizeRoot } = require('./workspace-scope.js');

/**
 * @param {object} req
 * @param {object} res
 * @param {{ instanceId: string, store: object, scopes: object }} deps
 */
function handleDeviceWorkspaces(req, res, deps) {
  return handleAsync(req, res, deps).catch((error) => {
    sendJson(res, 500, { ok: false, error: { code: 'internal', message: String(error && error.message ? error.message : error) } });
  });
}

async function handleAsync(req, res, deps) {
  const store = deps && deps.store;
  const scopes = deps && deps.scopes;
  if (!store || !scopes) {
    return sendJson(res, 503, { ok: false, error: { code: 'unavailable', message: '凭据库或范围台账不可用' } });
  }
  const instanceId = String((deps && deps.instanceId) || '');
  const presented = presentedCredential(req);
  const record = presented ? store.lookup(presented, instanceId) : null;
  // 升级前的无状态通行证在库里没有记录、也就没有 deviceId —— 范围是按设备记的，改不了。
  if (!record || typeof record.deviceId !== 'string' || !record.deviceId) {
    return sendJson(res, 400, {
      ok: false,
      error: { code: 'no-device-record', message: '这台设备还没有可管理的凭据记录，请更新 App 后重新扫码' },
    });
  }
  const deviceId = record.deviceId;

  const body = req.body && typeof req.body === 'object' ? req.body : ((await readJsonBody(req, 64 * 1024)) || {});
  if (!Object.prototype.hasOwnProperty.call(body, 'workspaces')) {
    return sendJson(res, 400, { ok: false, error: { code: 'bad-request', message: '缺少 workspaces 字段' } });
  }
  const requested = body.workspaces;
  if (requested !== null && !Array.isArray(requested)) {
    return sendJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'workspaces 只能是绝对路径数组或 null' } });
  }

  const current = scopes.allowedOf(deviceId);

  if (requested === null) {
    // 已经不限：幂等成功。
    if (!Array.isArray(current)) {
      return sendJson(res, 200, { ok: true, workspaces: null, unrestricted: true });
    }
    return sendJson(res, 400, {
      ok: false,
      error: { code: 'workspace-escalation-denied', message: '手机只能收窄工作区范围，放宽请在那台电脑上操作', current },
    });
  }

  // 规范化 + 去重；空数组是合法输入（= 收回全部工作区）。
  // 只收绝对路径：相对路径会在**宿主进程的 cwd** 下 resolve，用户以为的 `/work/a` 会变成
  // 别处，收窄后的范围与界面显示对不上；这种语义含糊的输入直接拒掉，别替它猜。
  const normalized = [];
  for (const raw of requested) {
    const rawPath = typeof raw === 'string' ? raw.trim() : '';
    if (!rawPath || !path.isAbsolute(rawPath)) {
      return sendJson(res, 400, {
        ok: false,
        error: { code: 'bad-request', message: 'workspaces 里每一项都必须是绝对路径' },
      });
    }
    const value = normalizeRoot(rawPath);
    if (!normalized.includes(value)) normalized.push(value);
  }

  // 只许收窄：请求里每一项都必须落在当前允许范围内。
  if (Array.isArray(current)) {
    const outside = normalized.filter((root) => !workspaceAllowed(current, root));
    if (outside.length > 0) {
      return sendJson(res, 400, {
        ok: false,
        error: {
          code: 'workspace-escalation-denied',
          message: '手机只能收窄工作区范围，放宽请在那台电脑上操作',
          outside,
          current,
        },
      });
    }
  }

  const saved = scopes.setAllowed(deviceId, normalized);
  if (!saved) {
    return sendJson(res, 500, { ok: false, error: { code: 'persist-failed', message: '范围没能写入磁盘，这次收窄没有生效' } });
  }
  return sendJson(res, 200, { ok: true, workspaces: normalized, unrestricted: false });
}

module.exports = { handleDeviceWorkspaces };
