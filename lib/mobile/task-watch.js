'use strict';

const path = require('node:path');
const { taskWatchCacheOf } = require('./session-cache.js');
const { workspaceAllowed } = require('./workspace-scope.js');
const { applyHistoryProgress } = require('./task-progress.js');
const { runningFacts } = require('./task-insights.js');
const { callSessions } = require('./rpc.js');
const { unwrap } = require('./envelope.js');

const LIMIT = 16;
const MAX_ENTRIES = 128;
const TTL = 12_000;
const MAX_FILES = 12;

const RECENT = 60_000;

function applicable(cache, summary, item) {
  const entry = cache.entries.get(summary.sessionId);
  if (!entry || entry.cwd !== summary.cwd) return;
  if (entry.facts && item.lastTurn?.turn >= entry.facts.turn) return;
  return entry;
}

function recent(cache, summary, item, rotationMs = RECENT) {
  const entry = applicable(cache, summary, item);
  if (entry && entry.time + (entry.updatedAt === summary.updatedAt ? rotationMs : RECENT) > Date.now()) return entry;
}

// 按真正尝试读取的先后顺序分批。失败也轮到队尾，预算耗尽时尚未发起的任务留在前面。
// 短期内多个设备读取相同清单时共用这一批，只从本次可见的会话中取条目。
function batchOf(cache, running, retry) {
  if (running.length <= LIMIT) return running;
  const now = Date.now();
  if (cache.batch?.until > now) {
    const shared = running.filter(item => cache.batch.ids.has(item.sessionId));
    if (shared.length === LIMIT) return shared;
  }
  // 多组同路径线索按上次尝试的先后轮流复核，至少一半名额仍随普通轮换走。
  const priority = new Set();
  const rankOf = id => cache.attempts.get(id) ?? 0;
  const lastAttempt = pair => Math.max(rankOf(pair[0]), rankOf(pair[1]));
  const visible = new Set(running.map(item => item.sessionId));
  for (const [a, b] of retry.slice().sort((a, b) => lastAttempt(a) - lastAttempt(b))) {
    if (!visible.has(a) || !visible.has(b)) continue;
    if (priority.size + 2 > LIMIT / 2) break;
    priority.add(a);
    priority.add(b);
  }
  const rank = item => priority.has(item.sessionId) ? -1 : rankOf(item.sessionId);
  const batch = running.slice().sort((a, b) => rank(a) - rank(b)).slice(0, LIMIT);
  cache.batch = { until: now + TTL, ids: new Set(batch.map(item => item.sessionId)) };
  return batch;
}

// 同一宿主的所有设备共享两个读取名额。排队期间取消的请求不再发起 RPC。
async function readHistory(ctx, cache, job, id) {
  const { signal } = job.controller;
  if (cache.active >= 2) {
    const acquired = await new Promise(resolve => {
      const resume = () => {
        signal.removeEventListener('abort', cancel);
        resolve(true);
      };
      const cancel = () => {
        cache.queue.splice(cache.queue.indexOf(resume), 1);
        resolve(false);
      };
      cache.queue.push(resume);
      signal.addEventListener('abort', cancel, { once: true });
    });
    if (!acquired) return;
  } else cache.active++;
  try {
    if (signal.aborted) return;
    cache.attempts.delete(id);
    cache.attempts.set(id, ++cache.order);
    if (cache.attempts.size > 4096) cache.attempts.delete(cache.attempts.keys().next().value);
    const response = await Promise.race([
      callSessions(ctx, 'history', { sessionId: id, maxMessages: 120 }, 'mobile', signal),
      new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })),
    ]);
    if (signal.aborted) return;
    const { value, error } = unwrap(response);
    if (error || !Array.isArray(value?.events)) return;
    const facts = runningFacts(value.events, job.previous);
    if (facts === undefined) return;
    // 老版本迟到时仍可回答原调用方，但不能覆盖新版本。
    if (cache.pending.get(id) === job) {
      cache.entries.delete(id);
      cache.entries.set(id, { facts, updatedAt: job.updatedAt, cwd: job.cwd, time: Date.now() });
      if (cache.entries.size > MAX_ENTRIES) cache.entries.delete(cache.entries.keys().next().value);
    }
    return facts;
  } finally {
    const next = cache.queue.shift();
    if (next) next();
    else cache.active--;
  }
}

async function inspect(ctx, summary, item, stopped) {
  const cache = taskWatchCacheOf(ctx);
  const { sessionId: id, updatedAt, cwd } = summary;
  const prior = recent(cache, summary, item);
  if (prior && prior.time + TTL > Date.now() && prior.updatedAt === updatedAt) return prior.facts;
  let job = cache.pending.get(id);
  if (!job || job.updatedAt !== updatedAt || job.cwd !== cwd || job.controller.signal.aborted) {
    // 超过近期展示期限后，只允许在新一页证实仍是同一轮时续算。
    const saved = cache.entries.get(id);
    const previous = saved && saved.cwd === cwd ? saved.facts : undefined;
    const task = { updatedAt, cwd, previous, controller: new AbortController(), readers: 0 };
    cache.pending.set(id, task);
    task.promise = readHistory(ctx, cache, task, id).finally(() => {
      if (cache.pending.get(id) === task) cache.pending.delete(id);
    });
    job = task;
  }
  job.readers++;
  try {
    return await Promise.race([stopped, job.promise]);
  } finally {
    if (--job.readers === 0) job.controller.abort();
  }
}

function knownPair(a, b) {
  return a.matches?.some(pair => pair.sessionId === b.item.sessionId && pair.turn === b.item.watch.turn
    && pair.path === a.file && pair.otherPath === b.file && pair.cwd === b.summary.cwd);
}

function addOverlap(a, b) {
  // 不确定对端是否已换轮时，只能延续双方此前确认过的同一对路径。
  if ((a.stale && !knownPair(a, b)) || (b.stale && !knownPair(b, a))) return;
  if (a.stale || b.stale) a.item.watch.partial = true;
  const list = a.item.watch.overlaps ??= [];
  list.push({ path: a.file, otherPath: b.file, sessionId: b.item.sessionId, title: b.item.title, turn: b.item.watch.turn });
}

function compare(active, allowed, view, overCapacity) {
  const files = new Map();
  const visible = new Map(active.map(row => [row.item.sessionId, row.summary.cwd]));
  const retry = new Map();
  for (const { item, paths, summary, stale } of active) {
    if (!summary.cwd || !path.isAbsolute(summary.cwd)) continue;
    const prior = view.pairs.get(item.sessionId);
    const matches = prior && prior.turn === item.watch?.turn && prior.cwd === summary.cwd ? prior.matches : undefined;
    for (const file of paths) {
      if (!file || file.includes('\0') || file.length > 4096) continue;
      const absolute = path.resolve(summary.cwd, file);
      if (!workspaceAllowed(allowed, absolute)) continue;
      const key = process.platform === 'win32' ? absolute.toLowerCase() : absolute;
      if (!files.has(key)) files.set(key, new Map());
      files.get(key).set(item.sessionId, { item, file, summary, matches, stale });
    }
  }
  for (const group of files.values()) {
    if (group.size < 2) continue;
    const current = [...group.values()].filter(row => row.item.watch);
    // 过期摘要只作下一批选取会话的线索，绝不参与本次关联或下发。
    const first = current.find(row => !row.stale) ?? current[0];
    const peer = first && [...group.values()].find(row => row !== first &&
      (row.stale || (overCapacity && row.item.watchIncomplete)));
    if (peer) retry.set(first.item.sessionId, peer.item.sessionId);
    for (const a of current) for (const b of current) {
      if (a === b) continue;
      if (a.item.watch.overlaps?.length >= MAX_FILES) {
        a.item.watch.partial = true;
        break;
      }
      addOverlap(a, b);
    }
  }
  // 双方交替缺页时仍记得已经确认的关系。每次替换，撤销的关系不能靠另一端旧记录复活。
  view.retry = [...retry];
  view.pairs = new Map();
  for (const { item, summary } of active) {
    if (!item.watch?.overlaps?.length) continue;
    const matches = item.watch.overlaps.map(({ path, otherPath, sessionId, turn }) =>
      ({ path, otherPath, sessionId, turn, cwd: visible.get(sessionId) }));
    view.pairs.set(item.sessionId, { cwd: summary.cwd, turn: item.watch.turn, matches });
  }
}

// 0.2.x 设备级 mux 可能仅有投影，不能靠手机恰好打开了某条正文流才能发现风险。
async function watchTasks(ctx, items, summaries, allowed, signal, deviceStates = ctx) {
  const cache = taskWatchCacheOf(ctx);
  // 历史和并发名额按主机共享。已确认的关联只属于看到双方的那台设备。
  // 在新对象上计算，较早发出的请求即使迟到也不能覆盖当前设备的新关联。
  const view = { pairs: new Map(), retry: [], ...cache.views.get(deviceStates) };
  cache.views.set(deviceStates, view);
  for (const item of items) {
    if (!item.running) cache.entries.delete(item.sessionId);
  }
  const running = items.filter(i => i.running);
  if (!running.length) {
    cache.views.delete(deviceStates);
    return;
  }
  const deadline = AbortSignal.timeout(3000);
  const cancel = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const stopped = new Promise(resolve => cancel.addEventListener('abort', () => resolve(), { once: true }));
  const results = new Map();
  const batch = batchOf(cache, running, view.retry);
  // 只有版本未变且未轮到的会话可以跨整个扫描周期复用，最长覆盖缓存中的八批。
  const rotationMs = Math.max(RECENT, Math.ceil(Math.min(running.length, MAX_ENTRIES) / LIMIT) * 30_000);
  let cursor = 0;
  async function scan() {
    while (!cancel.aborted && cursor < batch.length) {
      const item = batch[cursor++];
      const summary = summaries.get(item.sessionId);
      try {
        const facts = await inspect(ctx, summary, item, stopped);
        results.set(item, facts);
      } catch { results.set(item, undefined); }
    }
  }
  await Promise.all([scan(), scan()]);
  const active = [];
  for (const item of running) {
    const summary = summaries.get(item.sessionId);
    const entry = recent(cache, summary, item, results.has(item) ? RECENT : rotationMs);
    let facts = results.get(item);
    if (facts === undefined) {
      // 轮转未覆盖或暂时读不到时，仅复用当前可见、尚未结束的近期摘要。
      item.watchIncomplete = true;
      facts = entry?.facts;
    }
    if (!facts) {
      const hint = item.watchIncomplete && applicable(cache, summary, item);
      if (hint?.facts?.paths.length && hint.time + rotationMs > Date.now()) {
        active.push({ item, paths: hint.facts.paths, summary, stale: true });
      }
      continue;
    }
    const { paths, lastAt, through, lastKey, ...watch } = facts;
    const stale = item.watchIncomplete && (results.has(item) || entry?.updatedAt !== summary.updatedAt);
    if (item.watchIncomplete) watch.partial = true;
    const asOf = stale ? entry.time : Date.now();
    if (watch.startedAt > 0) watch.minutes = Math.max(0, Math.floor((asOf - watch.startedAt) / 60000));
    item.watch = watch;
    if (entry?.facts === facts) applyHistoryProgress(ctx, item, lastAt);
    active.push({ item, paths, summary, stale });
  }
  compare(active, allowed, view, running.length > MAX_ENTRIES);
}

module.exports = { watchTasks };
