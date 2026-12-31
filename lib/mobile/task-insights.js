'use strict';

const { createHash } = require('node:crypto');
const { parseArgs, clampSummary } = require('./step-index.js');
const { toolResultState } = require('./tool-result-state.js');
const { foldTurnFacts, turnFactsSnapshot, changedFiles, resultCallId, successfulResult } = require('./turn-facts.js');
const { settleOutcome } = require('./session-last-turn.js');
const { normalizeTodos, TODO_MAX_ITEMS, TODO_CONTENT_MAX } = require('./todo-phases.js');

function checkKind(name, args) {
  if (/^(test|lint|typecheck|build|toolkit_review_verify)$/i.test(name)) return name.toLowerCase();
  if (!/^(bash|shell|exec_command|pwsh|run_command)$/i.test(name)) return;
  const parsed = parseArgs(args);
  const command = parsed.command ?? parsed.cmd;
  // 复合命令只有整条的退出码，不能据此宣称其中某一步通过。
  if (typeof command !== 'string' || /[;&|\r\n]/.test(command.trim())) return;
  const cmd = command.trim().toLowerCase();
  const script = /^(?:npm|pnpm|yarn|bun|cargo|go|(?:\.\/)?gradlew?)\s+(?:run\s+)?(test|check|lint|typecheck|build)(?:\s|$)/.exec(cmd);
  if (script) return script[1];
  const bin = cmd.replace(/^(?:npx|pnpm exec|yarn exec|python3? -m)\s+/, '');
  if (/^(node\s+--test|pytest|vitest|jest)(?:\s|$)/.test(bin)) return 'test';
  if (/^tsc(?:\s|$)/.test(bin)) return 'typecheck';
  if (/^eslint(?:\s|$)/.test(bin)) return 'lint';
}

// 仅统计明确的执行结果。一次测试命令可能运行几百个用例，这里计一次检查。
function checkSummary(events, inside) {
  const ids = new Map();
  const results = new Map();
  function remember(id, name, args) {
    const kind = checkKind(name, args);
    if (id != null && kind) ids.set(String(id), { kind, name, background: parseArgs(args).run_in_background === true });
  }
  for (const event of events) {
    const { type, data, time } = event;
    if (!data) continue;
    if (type === 'tool/call') remember(data.callId, data.name, data.arguments);
    if (type === 'assistant/message' && Array.isArray(data.message?.content)) {
      for (const block of data.message.content) {
        if (block?.type === 'tool-call') remember(block.id, block.name, block.arguments);
      }
    }
    if (type !== 'tool/result' || !inside(time)) continue;
    const id = resultCallId(event);
    if (!ids.has(id) || results.has(id)) continue;
    const { state, exit } = resultOutcome(event, ids.get(id));
    if (state === 'error') results.set(id, 'failed');
    else if (state === 'ok' && exit === 0) results.set(id, 'passed');
  }
  const total = { passed: 0, failed: 0 };
  const groups = new Map();
  for (const [id, status] of results) {
    const { kind } = ids.get(id);
    if (!groups.has(kind)) groups.set(kind, { kind, passed: 0, failed: 0 });
    groups.get(kind)[status]++;
    total[status]++;
  }
  return { checks: total, checkGroups: [...groups.values()] };
}

function checks(events, inside) {
  return checkSummary(events, inside).checks;
}

// 参数只在单次折叠中用于比较。排序对象的键，保留数组顺序，不把命令、参数和摘要带到设备。
function callKey(name, args) {
  const text = JSON.stringify(args, (_, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
  return createHash('sha256').update(name).update('\0').update(text ?? '').digest('hex');
}

function ordered(entries) {
  const seen = new Set();
  return entries.map(entry => entry?.event ?? entry).filter(event => {
    if (!event?.data) return false;
    if (!Number.isSafeInteger(event.seq)) return true;
    if (seen.has(event.seq)) return false;
    seen.add(event.seq);
    return true;
  }).sort((a, b) => (a.seq ?? Infinity) - (b.seq ?? Infinity));
}

// 同一调用常在 tool/call 和 assistant/message 中各出现一次。按独立的结果计数。
function analyzeTools(events, prior) {
  const calls = new Map();
  const finished = new Set();
  const failures = new Map();
  const failed = new Set();
  let { failureCount = 0, repeatCount = 0, tool, lastKey } = prior ?? {};
  let remaining, todosPartial = false;
  function remember(id, name, raw) {
    if (id == null || typeof name !== 'string' || !name || calls.has(String(id))) return;
    const args = parseArgs(raw);
    // 无法解析的参数保留原串用于比较，避免把不同操作都算成空对象。
    const key = callKey(name, typeof raw === 'string' && !Object.keys(args).length ? raw.trim() : args);
    const todos = name === 'todo_write' ? normalizeTodos(raw) : undefined;
    // 重试必须在失败之后发起。同批并行调用的返回顺序不代表重试。
    if (failed.delete(key)) failures.get(name).retries++;
    calls.set(String(id), { name, key, todos, background: args.run_in_background === true });
  }
  for (const event of events) {
    const { type, data } = event;
    if (type === 'tool/call') remember(data.callId, data.name, data.arguments);
    if (type === 'assistant/message' && Array.isArray(data.message?.content)) {
      for (const b of data.message.content) if (b?.type === 'tool-call') remember(b.id, b.name, b.arguments);
    }
    if (type !== 'tool/result') continue;
    const id = resultCallId(event);
    if (!id || finished.has(id)) continue;
    finished.add(id);
    // 保留重叠区的调用，以便给本页新到的结果配对，但不重复计算已折过的结果。
    if (prior && event.seq <= prior.through) continue;
    const call = calls.get(id);
    const { state: outcome } = resultOutcome(event, call);
    if (!call || outcome === 'stopped' || outcome === 'unknown') {
      failureCount = repeatCount = 0;
      lastKey = tool = undefined;
      continue;
    }
    const { name, key, todos } = call;
    repeatCount = lastKey === key ? repeatCount + 1 : 1;
    failureCount = outcome === 'error' ? (tool === name ? failureCount : 0) + 1 : 0;
    tool = name;
    lastKey = key;
    if (outcome === 'error') {
      if (!failures.has(name)) failures.set(name, { tool: name, count: 0, retries: 0 });
      failures.get(name).count++;
      failed.add(key);
    } else if (todos) {
      const open = todos.filter(t => ['pending', 'in_progress'].includes(t.status));
      todosPartial = open.length > TODO_MAX_ITEMS;
      remaining = open.slice(0, TODO_MAX_ITEMS).map(t => clampSummary(t.content, TODO_CONTENT_MAX));
    }
  }
  return { failureCount, repeatCount, tool, lastKey, failures: [...failures.values()], remaining, todosPartial };
}

function resultOutcome(event, call) {
  const { data } = event;
  const { message, meta } = data;
  const exit = meta?.exitCode ?? data.exitCode;
  const state = toolResultState({
    isError: Boolean(data.error) || (!!message && !successfulResult(event)) || (Number.isInteger(exit) && exit !== 0),
    code: data.error?.code,
  });
  if (state !== 'ok') return { state, exit };
  if (call?.name === 'apply_patch' && meta?.stopped === true) {
    // 宿主正常返回已完成的操作，只有明确的失败段才算失败。纯取消、结果未知均中断计数。
    const block = message?.content?.length === 1 && message.content[0];
    const failed = block?.type === 'text' && /^Patch stopped after \d+ of \d+ operations\.\r?\n/.test(block.text)
      && /\nFailed:\r?\n- operation \d+ \(/.test(block.text);
    return { state: failed ? 'error' : 'stopped' };
  }
  if (Number.isInteger(exit)) return { state, exit };
  if (!message || call?.background) return { state: 'unknown' };
  // DSH 前台终端只保留 cwd 和末尾的状态行。普通工具正文不能作为退出码。
  if (!/^(bash|pwsh)$/.test(call?.name) || typeof meta?.cwd !== 'string' ||
      message.role !== 'tool' || message.source?.kind !== 'tool') return { state };
  const block = message.content?.length === 1 && message.content[0];
  const text = block?.type === 'text' && block.text;
  if (typeof text !== 'string' || !text.trim()) return { state: 'unknown' };
  const tail = text.trimEnd();
  // 后台启动是独立结果，转后台标记在最后一行。正文中的同名文字不改变前台退出状态。
  if (/^started background job [^\n]+$/i.test(tail) ||
    /(?:^|\n)\[still running after [^\n]+\]$/i.test(tail)) return { state: 'unknown' };
  if (/\n\[stopped: [^\n]+\](?:\n\[(?:killed by signal|exit code): [^\n]+\])?$/.test(tail)) return { state: 'stopped' };
  if (/\n\[killed by signal: [^\n]+\]$/.test(tail)
    || /\n\[timed out after \d+ms\](?:\r?\n\[exit code: [^\n]+\])?$/.test(tail)) return { state: 'error' };
  const marker = /\n\[exit code: ([^\n]*)\]$/.exec(tail);
  if (marker && !/^-?\d+$/.test(marker[1])) return { state: 'unknown' };
  const code = marker ? Number(marker[1]) : 0;
  return { state: code === 0 ? 'ok' : 'error', exit: code };
}

function selectTurn(events, turn) {
  let current;
  return events.filter(event => {
    if (Number.isInteger(event.data.turn)) current = event.data.turn;
    return current === turn;
  });
}

function usageOf(events) {
  let tokens;
  for (const event of events) {
    if (event.type !== 'assistant/message' || !event.data?.usage) continue;
    for (const field of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']) {
      const value = event.data.usage[field];
      if (Number.isSafeInteger(value) && value >= 0) tokens = (tokens ?? 0) + value;
    }
  }
  return tokens;
}

// 仅在用户读取报告时计算行数；守护快照不生成 diff 和模型清单。
function executionReport(entries, turn, facts, truncated) {
  const events = selectTurn(ordered(entries), turn);
  if (!events.length && !facts?.liveAhead) return null;
  const start = events.find(e => e.type === 'turn/start');
  const end = events.findLast(e => e.type === 'turn/end');
  const assistant = events.findLast(e => e.type === 'assistant/message' && (!end || e.seq <= end.seq));
  const info = facts && turnFactsSnapshot(facts);
  const { failures, remaining, todosPartial } = analyzeTools(events);
  const status = !events.length ? 'unknown' : !end ? 'open' : !assistant && (!end.data.reason || end.data.reason.kind === 'completed')
    ? 'unknown' : settleOutcome({ turn, end, assistant }).status;
  return {
    turn, status, startedAt: start?.time, endedAt: end?.time,
    durationMs: Number.isFinite(start?.time) && end?.time >= start.time ? end.time - start.time : undefined,
    models: info?.modelTrail ?? [], tokens: usageOf(events),
    files: info?.fileChanges ?? [], ...checkSummary(events, () => true),
    failures, remaining,
    partial: Boolean(truncated || todosPartial || !start || info?.changesTruncated || status === 'unknown'),
  };
}

function runningFacts(entries, previous) {
  const orderedEvents = ordered(entries);
  const turn = orderedEvents.findLast(e => Number.isSafeInteger(e.data.turn))?.data.turn;
  if (turn == null) return undefined; // 空窗口不能证明上一轮已结束
  const events = selectTurn(orderedEvents, turn);
  let through = events.findLast(e => Number.isSafeInteger(e.seq))?.seq;
  // 列表版本前进不保证读到的历史也前进。旧轮的结束帧和回退页均不能撤销新摘要。
  if (turn < previous?.turn || (turn === previous?.turn && through < previous.through)) return undefined;
  if (events.some(e => e.type === 'turn/end')) return null;
  const start = events.find(e => e.type === 'turn/start');
  const prior = !start && previous?.turn === turn ? previous : null;
  // 只有连续的同轮窗口才能接续计数。丢了中间一段时，可能已有命令成功或参数改变。
  const continuous = Number.isSafeInteger(prior?.through) && events[0].seq <= prior.through + 1
    && events.every((e, i) => Number.isSafeInteger(e.seq) && (!i || e.seq === events[i - 1].seq + 1));
  const { tool, failureCount, repeatCount, lastKey } = analyzeTools(events, continuous ? prior : null);
  const facts = foldTurnFacts(events).get(turn);
  let paths = facts ? changedFiles(facts).map(f => f.path) : [];
  let tokens = usageOf(events);
  if (prior) {
    // 只累计水位之后的用量。没有可比较的序号时保留两个已知下界中较大的一个。
    if (prior.tokens != null) {
      const fresh = usageOf(events.filter(e => Number.isSafeInteger(e.seq) && e.seq > prior.through));
      tokens = Math.max(tokens ?? 0, prior.tokens + (fresh ?? 0));
    }
    if (prior.through != null) through = Math.max(prior.through, through ?? 0);
    paths = [...new Set([...paths, ...prior.paths])];
  }
  return {
    turn, tool, failureCount, repeatCount, lastKey, tokens, through,
    startedAt: start?.time ?? prior?.startedAt, partial: !start || !!facts?.truncated || paths.length > 256,
    paths: paths.slice(0, 256),
    lastAt: events.reduce((last, e) => Number.isSafeInteger(e.time) ? Math.max(last, e.time) : last, prior?.lastAt ?? 0),
  };
}

module.exports = { checks, executionReport, runningFacts, usageOf };
