'use strict';

const { randomUUID } = require('node:crypto');

// 多页共享一次扫描。续页也须先经过路由鉴权及资源校验；缓存只在进程内短期保留。
const snapshots = new Map();
const ttl = 90000;
const maxBytes = 32 * 1024 * 1024;
let retained = 0;
function drop(id) {
  const entry = snapshots.get(id);
  if (!entry) return;
  clearTimeout(entry.timer);
  retained -= entry.bytes;
  snapshots.delete(id);
}
function remember(id, entry) {
  drop(id);
  while (snapshots.size >= 12 || retained + entry.bytes > maxBytes) {
    drop(snapshots.keys().next().value);
  }
  entry.timer = setTimeout(() => drop(id), ttl);
  entry.timer.unref();
  retained += entry.bytes;
  snapshots.set(id, entry);
}

function invalid() {
  return Object.assign(new Error('列表快照已过期，请刷新'), { code: 'SNAPSHOT_EXPIRED' });
}

// groups 中每个字段都是数组，按插入顺序跨组切页。无 pageSize 保持旧响应。
async function listPage(req, scope, load) {
  const params = new URL(req.url, 'http://localhost').searchParams;
  if (!params.has('pageSize') && !params.has('snapshot')) return load();
  const size = Number(params.get('pageSize'));
  const offset = Number(params.get('offset') || 0);
  if (!Number.isSafeInteger(size) || size < 1 || size > 2000 ||
      !Number.isSafeInteger(offset) || offset < 0) throw invalid();
  const owner = JSON.stringify([req.__dshRecord?.instanceId, req.__dshRecord?.deviceId, scope]);
  const id = params.get('snapshot');
  let entry;
  if (id) {
    entry = snapshots.get(id);
    if (!entry || entry.owner !== owner || offset >= entry.total) throw invalid();
  } else {
    if (offset) throw invalid();
    const data = await load();
    const total = Object.values(data.groups).reduce((n, rows) => n + rows.length, 0);
    if (total <= size) return data;
    const bytes = Buffer.byteLength(JSON.stringify(data));
    if (bytes > maxBytes) return data;
    entry = { data, owner, total, bytes };
  }
  const snapshot = id || randomUUID();
  remember(snapshot, entry);
  const end = Math.min(entry.total, offset + size);
  const groups = {};
  let start = 0;
  for (const [name, rows] of Object.entries(entry.data.groups)) {
    groups[name] = rows.slice(Math.max(0, offset - start), Math.max(0, end - start));
    start += rows.length;
  }
  return { ...entry.data, groups, page: { snapshot, offset, total: entry.total, next: end < entry.total ? end : null } };
}

module.exports = { listPage };
