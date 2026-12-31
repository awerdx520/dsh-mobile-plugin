'use strict';

/** 按轮的模型、成功产出与净改动事实；历史和直播在 wire-cut 之前共用这一份折叠。 */
const { requestModelOf, sameModel } = require('./request-model.cjs');
const { parseArgs } = require('./step-index.js');

const CHANGE_TEXT_MAX = 200_000;
const CHANGE_TOTAL_MAX = 1_000_000;
const LINE_WORK_MAX = 2_000_000;
const FACT_TYPES = new Set(['turn/start', 'request/header', 'assistant/message', 'tool/call', 'tool/result']);

function createTurnFacts() {
  return {
    calls: new Map(), callFacts: new Map(), results: new Map(), applied: new Set(), files: new Map(),
    requests: new Map(), currentModel: null, currentStep: null, actualModel: null, modelTrail: [],
    events: new Map(), nextEvent: 0, lastSeq: -1, revision: 0,
    textSize: 0, truncated: false, complete: false, snapshot: null,
  };
}

function resultCallId(event) {
  const data = event && event.data;
  const message = data && data.message;
  const id = data && (data.toolCallId ?? (message && (message.toolCallId ?? (message.source && message.source.callId))));
  return id == null ? '' : String(id);
}

/** 结果的两种信封与独立 error 都是失败证据，只有明确收到成功结果才记写入。 */
function successfulResult(event) {
  const data = event && event.data;
  const message = data && data.message;
  if (!message || data.error != null || message.isError === true) return false;
  const exit = data.meta?.exitCode ?? data.exitCode;
  if (Number.isInteger(exit) && exit !== 0) return false;
  const parts = Array.isArray(message.content) ? message.content : [];
  const inner = parts.length === 1 && parts[0] && typeof parts[0].type !== 'string' ? parts[0] : null;
  return !inner || inner.isError !== true;
}

// apply_patch 的新增文件可能没有 diff。只认宿主汇报的已完成操作，不从请求猜测结果。
function patchPaths(data) {
  const parts = data.message?.content;
  if (typeof data.meta?.stopped !== 'boolean' || parts?.length !== 1 || parts[0]?.type !== 'text') return [];
  const text = parts[0].text;
  if (typeof text !== 'string' || text.length > CHANGE_TEXT_MAX) return [];
  const lines = text.split(/\r?\n/);
  const start = lines[0] === 'Success. Updated the following files:' ? 1 :
    /^Patch stopped after \d+ of \d+ operations\.$/.test(lines[0]) && lines[1] === 'Completed:' ? 2 : 0;
  const paths = [];
  for (let i = start; start && i < lines.length && /^[AMD] \S/.test(lines[i]); i++) paths.push(lines[i].slice(2));
  return paths;
}

/** 只保留完整文本；超限整段缺省，不能拿截断后的正文编净行数。 */
function keepText(state, value) {
  if (value === null) value = '';
  if (typeof value !== 'string') return undefined;
  if (value.length > CHANGE_TEXT_MAX || state.textSize + value.length > CHANGE_TOTAL_MAX) {
    state.truncated = true;
    return undefined;
  }
  state.textSize += value.length;
  return value;
}

function callFact(state, id, name, rawArgs) {
  if (id == null) return null;
  const callId = String(id);
  const args = parseArgs(rawArgs);
  const path = args.file_path ?? args.path;
  const previous = state.callFacts.get(callId);
  const fact = {
    id: callId, name: typeof name === 'string' ? name : '',
    path: typeof path === 'string' && path.trim() ? path : '',
    ...(name === 'write' ? { newText: previous && previous.newText !== undefined ? previous.newText : keepText(state, args.content) } : {}),
    noChange: name === 'edit' && typeof args.old_string === 'string' && args.old_string === args.new_string,
  };
  if (previous && previous.name === fact.name && previous.path === fact.path && previous.newText === fact.newText && previous.noChange === fact.noChange) return previous;
  state.callFacts.set(callId, fact);
  return fact;
}

/** 只缓存重建事实所需的小记录；任意工具参数、结果正文与推理不进入这份记录。 */
function eventFact(state, event) {
  const data = event.data && typeof event.data === 'object' ? event.data : {};
  const base = { type: event.type, seq: Number.isSafeInteger(event.seq) ? event.seq : null, step: data.step };
  if (event.type === 'request/header') return { ...base, model: requestModelOf(event) };
  if (event.type === 'tool/call') return { ...base, calls: [callFact(state, data.callId, data.name, data.arguments)].filter(Boolean) };
  if (event.type === 'assistant/message') {
    const content = data.message && Array.isArray(data.message.content) ? data.message.content : [];
    return {
      ...base, hasContent: content.length > 0,
      calls: content.filter((block) => block && block.type === 'tool-call')
        .map((block) => callFact(state, block.id, block.name, block.arguments)).filter(Boolean),
    };
  }
  if (event.type === 'tool/result') {
    const success = successfulResult(event);
    const diffs = success && data.meta && Array.isArray(data.meta.diffs) ? data.meta.diffs : [];
    const path = typeof data.meta?.path === 'string' && data.meta.path.trim() ? data.meta.path : undefined;
    const fragment = !!path || typeof data.meta?.stopped === 'boolean';
    return {
      ...base, callId: resultCallId(event), success, path, patchPaths: success ? patchPaths(data) : [],
      stopped: data.meta?.stopped === true,
      updated: data.meta?.operation === 'update',
      emptyUpdate: data.meta?.operation === 'update' && !!path && Array.isArray(data.meta.diffs) && !diffs.length,
      diffs: diffs.filter((diff) => diff && typeof diff.path === 'string' && diff.path.trim()).map((diff) => ({
        path: diff.path, fragment, same: (typeof diff.oldText === 'string' || diff.oldText === null)
          && (typeof diff.newText === 'string' || diff.newText === null) && (diff.oldText ?? '') === (diff.newText ?? ''),
        oldText: keepText(state, diff.oldText), newText: keepText(state, diff.newText),
      })),
    };
  }
  return base;
}

function addChange(state, change) {
  const { path, oldText, newText } = change;
  if (!path || change.same || (oldText !== undefined && newText !== undefined && oldText === newText)) return;
  let file = state.files.get(path);
  if (change.fragment || file?.hunks) {
    // DSH 只给每块的上下文，不提供文件偏移。不能把后一个片段当作前一个的下一版本。
    const hunks = file?.hunks ?? [];
    if (file && !file.hunks && file.oldText !== undefined && file.newText !== undefined)
      hunks.push({ oldText: file.oldText, newText: file.newText });
    if (oldText !== undefined && newText !== undefined) hunks.push({ oldText, newText });
    state.files.set(path, { path, hunks });
    state.truncated = true;
    return;
  }
  if (!file) {
    file = { path, oldText, newText: undefined };
    state.files.set(path, file);
  } else if (file.newText === undefined || oldText === undefined || file.newText !== oldText) {
    // 缺失中间版本或前后对不上，不能把未证实的修改计入本轮净行数。
    file.oldText = undefined;
  }
  file.newText = newText;
}

function applyResult(state, callId) {
  if (state.applied.has(callId)) return;
  const result = state.results.get(callId);
  if (!result) return;
  const call = state.calls.get(callId);
  if (result.success && !call && result.diffs.length === 0) return;
  state.applied.add(callId);
  state.results.delete(callId);
  state.calls.delete(callId);
  if (!result.success) return;
  const paths = new Set();
  for (const diff of result.diffs) {
    paths.add(diff.path);
    // 宿主按行拼接片段，末尾换行差异会丢失。明确更新的路径仍有效，无法还原行数。
    if (diff.same && result.updated && diff.path === result.path && !call?.noChange) {
      addChange(state, { path: diff.path, fragment: true });
    } else addChange(state, diff);
  }
  if (call?.name === 'apply_patch') {
    if (result.stopped || (!paths.size && !result.patchPaths.length)) state.truncated = true;
    for (const path of result.patchPaths) if (!paths.has(path)) addChange(state, { path });
  }
  if (!call || (call.name !== 'write' && call.name !== 'edit') || paths.size || call.noChange) return;
  // write 更新旧文件时宿主明确返回空差异表示内容相同。新建文件也可能没有片段。
  if (call.name === 'write' && result.emptyUpdate) return;
  // edit 的替换片段不能冒充整份文件；write 也证明不了覆盖前的正文。
  addChange(state, { path: result.path || call.path, newText: call.newText });
}

function applyFact(state, fact) {
  if (fact.type === 'turn/start') state.complete = true;
  if (fact.type === 'request/header') {
    state.currentModel = fact.model;
    state.currentStep = typeof fact.step === 'number' ? fact.step : null;
    if (typeof fact.step === 'number') state.requests.set(fact.step, fact.model);
    if (fact.model && !sameModel(state.modelTrail[state.modelTrail.length - 1], fact.model)) state.modelTrail.push(fact.model);
  } else if (fact.type === 'assistant/message') {
    const model = typeof fact.step === 'number'
      ? (state.requests.has(fact.step) ? state.requests.get(fact.step) : (state.currentStep === null ? state.currentModel : null))
      : state.currentModel;
    if (fact.hasContent) state.actualModel = model;
  } else if (fact.type === 'tool/result' && fact.callId) {
    if (state.applied.has(fact.callId)) return;
    state.results.set(fact.callId, fact);
    applyResult(state, fact.callId);
  }
  for (const call of fact.calls || []) {
    if (state.applied.has(call.id)) continue;
    state.calls.set(call.id, call);
    applyResult(state, call.id);
  }
}

/** 授权历史与当前直播合并后，从去重的小记录重建事实，不重放原始正文。 */
function rebuildTurnFacts(state) {
  state.calls.clear(); state.results.clear(); state.applied.clear(); state.files.clear(); state.requests.clear();
  state.currentModel = null; state.currentStep = null; state.actualModel = null; state.modelTrail = []; state.complete = false;
  const ordered = [...state.events.values()].sort((a, b) => (a.seq ?? Infinity) - (b.seq ?? Infinity));
  for (const saved of ordered) applyFact(state, saved);
  state.snapshot = null;
}

/** 新帧增量折叠；重连补回更早事件时按 seq 重建，已吸过的持久事件不再吸收。 */
function absorbTurnFact(state, event) {
  if (!event || !FACT_TYPES.has(event.type)) return;
  const seq = Number.isSafeInteger(event.seq) ? event.seq : null;
  const key = seq === null ? `live:${state.nextEvent++}` : seq;
  if (state.events.has(key)) return;
  const fact = eventFact(state, event);
  state.events.set(key, fact);
  if (seq !== null && seq < state.lastSeq) {
    rebuildTurnFacts(state);
  } else applyFact(state, fact);
  if (seq !== null) state.lastSeq = Math.max(state.lastSeq, seq);
  state.revision += 1;
  state.snapshot = null;
}

/** 按行求最短增删数。去公共首尾后限制计算量，超出就只交路径。 */
function lineChanges(oldText, newText) {
  if (oldText === newText) return { added: 0, removed: 0 };
  const lines = (text) => text === '' ? [] : text.split('\n');
  const oldLines = lines(oldText);
  const newLines = lines(newText);
  if (oldText.endsWith('\n')) oldLines.pop();
  if (newText.endsWith('\n')) newLines.pop();
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) start += 1;
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) { oldEnd -= 1; newEnd -= 1; }
  const removed = oldEnd - start;
  const added = newEnd - start;
  if (removed === 0 && added === 0 && oldText.endsWith('\n') !== newText.endsWith('\n')) return { added: 1, removed: 1 };
  if (removed === 0 || added === 0) return { added, removed };
  if (removed * added > LINE_WORK_MAX) return null;
  const row = new Uint32Array(added + 1);
  for (let i = start; i < oldEnd; i += 1) {
    let diagonal = 0;
    for (let j = 1; j <= added; j += 1) {
      const previous = row[j];
      row[j] = oldLines[i] === newLines[start + j - 1] ? diagonal + 1 : Math.max(row[j], row[j - 1]);
      diagonal = previous;
    }
  }
  return { added: added - row[added], removed: removed - row[added] };
}

function changedFiles(state) {
  return [...state.files.values()].filter((file) => file.oldText === undefined || file.newText === undefined || file.oldText !== file.newText);
}

function turnFactsSnapshot(state) {
  if (state.snapshot) return state.snapshot;
  const files = changedFiles(state);
  state.snapshot = {
    ...(state.actualModel ? { actualModel: { ...state.actualModel } } : {}),
    modelTrail: state.modelTrail.map((model) => ({ ...model })),
    ...(state.truncated || !state.complete ? { changesTruncated: true } : {}),
    producedFiles: files.map((file) => file.path),
    fileChanges: files.map((file) => {
      const counts = state.complete && file.oldText !== undefined && file.newText !== undefined ? lineChanges(file.oldText, file.newText) : null;
      return { path: file.path, ...(counts && (counts.added || counts.removed) ? counts : {}) };
    }),
  };
  return state.snapshot;
}

function turnChangesSnapshot(state) {
  return {
    files: changedFiles(state).map((file) => ({
      path: file.path,
      ...(file.hunks?.length === 1 ? { ...file.hunks[0], fragment: true } :
        file.hunks?.length ? { hunks: file.hunks.map(h => ({ ...h })) } : {}),
      ...(file.oldText !== undefined ? { oldText: file.oldText } : {}),
      ...(file.newText !== undefined ? { newText: file.newText } : {}),
    })),
    ...(state.truncated || !state.complete ? { truncated: true } : {}),
  };
}

function foldTurnFacts(entries) {
  const byTurn = new Map();
  const events = (entries || []).map((entry) => entry && entry.event ? entry.event : entry)
    .filter((event) => event && typeof event === 'object')
    .sort((a, b) => (a.seq ?? Infinity) - (b.seq ?? Infinity));
  let currentTurn = null;
  for (const event of events) {
    const explicit = event.data && event.data.turn;
    if (typeof explicit === 'number') currentTurn = explicit;
    if (currentTurn === null) continue;
    let state = byTurn.get(currentTurn);
    if (!state) { state = createTurnFacts(); byTurn.set(currentTurn, state); }
    absorbTurnFact(state, event);
  }
  return byTurn;
}

module.exports = {
  createTurnFacts, absorbTurnFact, rebuildTurnFacts, foldTurnFacts, turnFactsSnapshot, turnChangesSnapshot,
  resultCallId, successfulResult, changedFiles, lineChanges, CHANGE_TEXT_MAX, CHANGE_TOTAL_MAX,
};
