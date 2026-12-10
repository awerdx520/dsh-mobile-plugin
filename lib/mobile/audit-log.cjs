// 操作审计日志：有界内存账本，回答「这台机器最近被谁、何时、动过什么安全边界」。
//
// 公司环境要求能追溯「哪台设备什么时候配进来的、谁吊销过什么、配对码何时被换过」，而现有
// 各处「审计」都只是注释措辞（host-guard 的账本记崩溃、extension-data 记现场、pairing 只记
// 判别位日志），没有一条真正的操作审计。这里补一条**有界**的：上限条数、满了丢最旧，是
// 「现场审计」，不是完整合规档案 —— 完整档案应接宿主的日志系统（syslog / journald）。
//
// 只记判别位，不落敏感值：token、密钥、完整 deviceId 都不进账，记前几位与计数，够事后定位
// 「哪台设备、什么时候、做了什么」，又不给读账本的人一份可重放的通行证清单。
'use strict';

const AUDIT_LIMIT = 200;

/** 把完整 deviceId 压成前 8 位 + 省略号，账本里不落完整标识。 */
function shortId(deviceId) {
  if (typeof deviceId !== 'string' || !deviceId) return null;
  return deviceId.length <= 8 ? deviceId : `${deviceId.slice(0, 8)}…`;
}

/**
 * 建立一个操作审计账本（纯内存，不碰文件系统）。
 *
 * @param {object}   [options]
 * @param {number}   [options.limit]       账本上限，缺省 200
 * @param {() => number} [options.now]     注入时钟，便于测试
 * @returns {{ record: Function, list: Function, clear: Function }}
 */
function createAuditLog(options = {}) {
  const limit = options.limit ?? AUDIT_LIMIT;
  const now = options.now ?? (() => Date.now());

  /** @type {{ at: number, action: string, deviceId?: string, permissions?: number, viaTicket?: boolean, count?: number }[]} */
  let entries = [];

  function record(action, meta = {}) {
    if (entries.length >= limit) entries.shift();
    const entry = { at: now(), action };
    const deviceId = shortId(meta.deviceId);
    if (deviceId) entry.deviceId = deviceId;
    if (Number.isInteger(meta.permissions)) entry.permissions = meta.permissions;
    if (typeof meta.viaTicket === 'boolean') entry.viaTicket = meta.viaTicket;
    if (Number.isInteger(meta.count)) entry.count = meta.count;
    entries.push(entry);
    return entry;
  }

  return {
    record,
    /** 账本快照，最新的在前（面板按时间倒序直接渲染）。 */
    list() { return entries.slice().reverse(); },
    /** 清空账本（测试用 / 运维排障后复位）。 */
    clear() { entries = []; },
  };
}

module.exports = { createAuditLog, AUDIT_LIMIT };
