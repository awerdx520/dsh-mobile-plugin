'use strict';

const { callSessions } = require('./rpc.js');
const { unwrap } = require('./envelope.js');
const { listTitle } = require('./history-derive.js');
const { pendingInteractionOf } = require('./session-flags.js');
const { lastTurnOf, settleOutcome } = require('./session-last-turn.js');
const { foldTurnFacts, turnChangesSnapshot } = require('./turn-facts.js');
const { checks, usageOf } = require('./task-insights.js');
const { applyHistoryProgress } = require('./task-progress.js');

const SESSION_LIMIT = 12;
const MAX_MESSAGES = 100;
const MAX_AGE = 7 * 24 * 60 * 60_000;

// 两个边界都用相对时间。手机和主机时钟可以不同，稍后重试也能保持原窗口。
function briefWindow(params, now = Date.now()) {
  if (!params.has('briefAgeMs') && !params.has('briefEndAgeMs')) return null;
  const start = params.get('briefAgeMs');
  const end = params.get('briefEndAgeMs') ?? '0';
  if (!/^\d+$/.test(start) || !/^\d+$/.test(end)
    || Number(start) > MAX_AGE || Number(end) >= Number(start)) return false;
  return { since: now - Number(start), until: now - Number(end) };
}

function summarize(row, entries, hasMore, fact, window) {
  const inside = time => Number.isFinite(time) && time > window.since && time <= window.until;
  const events = entries.map(entry => entry?.event ?? entry).filter(Boolean)
    .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  if (hasMore && !events.some(e => e.time > 0 && e.time <= window.since)) row.partial = true;
  const turns = new Map();
  const answers = new Map();
  const seen = new Set();
  const activity = [];
  for (const event of events) {
    if (Number.isSafeInteger(event.seq)) {
      if (seen.has(event.seq)) continue;
      seen.add(event.seq);
    }
    const { type, data, time } = event;
    if (type === 'assistant/message' && data) answers.set(data.turn, event);
    if (!inside(time)) continue;
    activity.push(event);
    if (type === 'turn/end' && Number.isInteger(data?.turn)) {
      const assistant = answers.get(data.turn);
      if (!assistant && (!data.reason || data.reason.kind === 'completed')) row.partial = true;
      else turns.set(data.turn, settleOutcome({ turn: data.turn, end: event, assistant }).status);
    }
  }
  row.tokens = usageOf(activity);
  // 旧版本缺帧时可能把正常结局写成未完成。完整历史已经确认成功时保留它。
  if (inside(fact?.endedAt) && !(fact.status === 'incomplete' && turns.get(fact.turn) === 'completed'))
    turns.set(fact.turn, fact.status);
  for (const failure of fact?.failedTurns ?? []) {
    if (inside(failure.endedAt)) turns.set(failure.turn, 'failed');
  }
  for (const status of turns.values()) {
    if (status === 'completed') row.completed++;
    else if (status === 'failed') row.failed++;
    else row.incomplete++;
  }
  const paths = new Set();
  // 跨界调用保留调用信息，只把窗口内落定的结果计入改动。
  const fileEvents = events.filter(e => e.type === 'tool/result' ? inside(e.time) : e.time <= window.until);
  for (const state of foldTurnFacts(fileEvents).values()) {
    // 成功但缺少调用和文件证据的孤立结果，不能断言这段时间没有修改。
    if (state.results.size) row.partial = true;
    for (const file of turnChangesSnapshot(state).files) paths.add(file.path);
  }
  row.files = paths.size;
  row.checks = checks(events, inside);
  return activity.length > 0 || turns.size > 0;
}

async function buildBriefing(ctx, sessions, window, stalledSince, signal) {
  const rows = [];
  const work = [];
  for (const s of sessions) {
    const id = s.sessionId;
    const pending = pendingInteractionOf(id, s);
    const fact = lastTurnOf(ctx, id);
    const latest = Math.max(s.updatedAt || 0, fact?.endedAt || 0);
    if (!pending && !s.running && latest <= window.since) continue;
    const row = { sessionId: id, title: listTitle(s), pending, running: !!s.running,
      stalledSince: !pending && s.running ? stalledSince(id) : undefined, completed: 0, failed: 0, incomplete: 0 };
    if (latest > window.since || s.running) work.push({ row, latest, fact });
    else rows.push(row);
  }
  work.sort((a, b) => b.latest - a.latest);
  const deadline = AbortSignal.timeout(4000);
  const cancel = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const stopped = new Promise(resolve => cancel.addEventListener('abort', resolve, { once: true }));
  let index = 0;
  async function scan() {
    while (!cancel.aborted && index < Math.min(work.length, SESSION_LIMIT)) {
      const task = work[index++];
      const { row, fact } = task;
      let history;
      try {
        const request = callSessions(ctx, 'history', {
          sessionId: row.sessionId, maxMessages: MAX_MESSAGES,
        }, 'mobile', cancel);
        const response = await Promise.race([request, stopped]);
        if (cancel.aborted) return;
        history = unwrap(response).value;
      } catch { /* 用已知的轮次结局补齐，明确标记缺失 */ }
      if (!Array.isArray(history?.events)) row.partial = true;
      else if (row.running) {
        let lastAt = 0;
        for (const entry of history.events) {
          const event = entry?.event ?? entry;
          if (Number.isSafeInteger(event?.time)) lastAt = Math.max(lastAt, event.time);
        }
        applyHistoryProgress(ctx, row, lastAt);
      }
      task.active = summarize(row, row.partial ? [] : history.events, history?.hasMore, fact, window);
    }
  }
  await Promise.all([scan(), scan()]);
  for (const task of work) {
    const { row, fact } = task;
    if (task.active === undefined) {
      row.partial = true;
      task.active = summarize(row, [], false, fact, window);
    }
    if (task.active || row.pending || row.running || row.partial) rows.push(row);
  }
  return { ...window, partial: rows.some(r => r.partial), rows };
}

module.exports = { briefWindow, buildBriefing };
