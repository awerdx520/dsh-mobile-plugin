'use strict';

/**
 * 插件侧 LAN/mobile token（HMAC-SHA256 base64url）共享实现。
 *
 * token 格式：<instanceId>.<exp>.<hmac-sha256(secret, "<instanceId>.<exp>") base64url>
 * 其中 exp 为秒级过期时间戳。signLanToken 收 ttlSec/nowSec；有效期由调用方按用途传入，
 * 本函数不隐藏调用点差异。校验端已下线（fail-closed 后不再验 HMAC，只查每设备凭据库）。
 */

const crypto = require('node:crypto');

/** HMAC 迭代中安全地把 secret 规整为字符串（与各调用点历史一致，字符串 secret 等价）。 */
function hmacPayload(secret, payload) {
  return crypto.createHmac('sha256', secret).update(payload).digest('base64url');
}

/**
 * 签发 LAN/mobile token：<instanceId>.<exp>.<sig>。
 * 缺省 ttlSec=30d；调用方按用途传值（`relay/core.js` 的 signLanToken 缺省 30 天，
 * worker 签发 Bearer token 时传 365 天），本函数不隐藏调用点的默认值差异。
 * @param {string} secret      lanSecret（relay 配置里的密钥）
 * @param {string} instanceId  实例 id（relay 配置）
 * @param {number} ttlSec      有效期（秒），缺省 30*24*3600
 * @param {number} [nowSec]    秒级「当前时间」覆盖（测试/主进程签名用）；缺省 Date.now()/1000
 * @returns {string}
 */
function signLanToken(secret, instanceId, ttlSec = 30 * 24 * 3600, nowSec) {
  const sec = Number(ttlSec);
  const ttl = Number.isFinite(sec) && sec > 0 ? sec : 30 * 24 * 3600;
  const now = Number.isFinite(nowSec) && nowSec >= 0 ? nowSec : Math.floor(Date.now() / 1000);
  const exp = now + ttl;
  const payload = `${instanceId}.${exp}`;
  const sig = hmacPayload(secret, payload);
  return `${payload}.${sig}`;
}

module.exports = { signLanToken };
