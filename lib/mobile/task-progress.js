'use strict';

const { pendingInteractionOf } = require('./session-flags.js');
const { progressClockOf } = require('./session-cache.js');

const STALL_MS = 10 * 60_000;

// 只记最近的进展时间，不留正文。流中的增量往往早于列表 updatedAt 更新。
function noteProgress(ctx, sessionId, event) {
  if (!ctx || !sessionId || !/^(?:turn|assistant|tool|request|user)\//.test(event?.type)) return;
  const times = progressClockOf(ctx);
  const now = Date.now();
  const at = Number.isSafeInteger(event.time) && event.time > 0 ? Math.min(now, event.time) : now;
  advance(times, sessionId, at);
}

function advance(times, sessionId, at) {
  if (at <= (times.get(sessionId) || 0)) return;
  times.delete(sessionId);
  times.set(sessionId, at);
  if (times.size > 4096) times.delete(times.keys().next().value);
}

// 宿主列表时间可能落后于刚刚读到的历史。把修正同时用于本次响应和后续普通监控。
function applyHistoryProgress(ctx, item, lastAt) {
  if (!item.running || !Number.isSafeInteger(lastAt) || lastAt <= 0) return;
  const now = Date.now();
  const times = progressClockOf(ctx);
  advance(times, item.sessionId, Math.min(lastAt, now));
  const at = times.get(item.sessionId);
  if (item.stalledSince && at > item.stalledSince) {
    if (now - at < STALL_MS) delete item.stalledSince;
    else item.stalledSince = at;
  }
}

// 输入已由 withActiveParents 标出运行中的祖先。按树汇总，子任务刚结束也算进展。
function taskProgress(ctx, summaries, now = Date.now()) {
  const progress = new Map();
  if (!summaries.some(s => s?.running)) return progress;
  const times = progressClockOf(ctx);
  const byId = new Map(summaries.filter(Boolean).map(s => [s.sessionId, s]));
  const roots = new Map();
  function rootOf(row) {
    const path = new Set();
    while (row?.origin === 'subagent' && !roots.has(row.sessionId)) {
      if (path.has(row.sessionId)) return null;
      path.add(row.sessionId);
      row = byId.get(row.parentSessionId);
    }
    const id = row && (roots.get(row.sessionId) || row.sessionId);
    for (const child of path) roots.set(child, id);
    return id;
  }
  for (const row of byId.values()) {
    const root = rootOf(row);
    if (!root || !byId.get(root)?.running) continue;
    const time = Number.isSafeInteger(row.updatedAt) ? row.updatedAt : 0;
    // 结束等待后从最近一次观察到等待的时刻计时，避免刚批准就收到超时提醒。
    if (row.running && pendingInteractionOf(row.sessionId, row)) advance(times, row.sessionId, now);
    const at = Math.max(time, times.get(row.sessionId) || 0, progress.get(root) || 0);
    progress.set(root, at);
  }
  return progress;
}

module.exports = { STALL_MS, noteProgress, applyHistoryProgress, taskProgress };
