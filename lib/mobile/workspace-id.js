// 任务提醒按精确证据解析会话的工作区归属：显式 workspaceId、唯一会话归属、唯一路径。
'use strict';

function normalizePath(value) {
  return typeof value === 'string' ? value.trim().replace(/[\\/]+$/, '') : '';
}

// 一次清单复用同一份索引。空字符串保留「有歧义」的证据，不能继续回退到路径。
function indexWorkspaces(rows) {
  const bySession = new Map(), byPath = new Map();
  function record(map, key, id) {
    if (key) map.set(key, map.has(key) ? '' : id);
  }
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row) continue;
    const id = typeof row.workspaceId === 'string' ? row.workspaceId.trim() : '';
    record(byPath, normalizePath(row.path || row.cwd), id);
    if (Array.isArray(row.sessionIds)) {
      for (const session of new Set(row.sessionIds)) record(bySession, session, id);
    }
  }
  return summary => {
    const explicit = typeof summary?.workspaceId === 'string' ? summary.workspaceId.trim() : '';
    if (explicit) return explicit;
    const session = typeof summary?.sessionId === 'string' ? summary.sessionId : '';
    return bySession.get(session) ?? byPath.get(normalizePath(summary?.cwd)) ?? '';
  };
}

function workspaceIdOfRows(rows, summary) {
  return indexWorkspaces(rows)(summary);
}

async function workspaceRows(ctx, signal) {
  const registry = ctx && ctx.get && ctx.get('workspaceRegistry');
  if (registry && typeof registry.list === 'function') {
    try { return registry.list().map((row) => ({ workspaceId: row.id, path: row.path, sessionIds: [...(row.sessionIds || [])] })); } catch { return []; }
  }
  try {
    const { workspaceListViaFollow } = require('./host-bridge/shims.js');
    const result = await workspaceListViaFollow(ctx, signal);
    const value = result && result.value;
    return value && Array.isArray(value.items) ? value.items : [];
  } catch { return []; }
}

async function workspaceIdOf(ctx, summary, signal) {
  if (summary && typeof summary.workspaceId === 'string' && summary.workspaceId.trim()) return summary.workspaceId.trim();
  return workspaceIdOfRows(await workspaceRows(ctx, signal), summary);
}

module.exports = { indexWorkspaces, normalizePath, workspaceIdOfRows, workspaceRows, workspaceIdOf };
