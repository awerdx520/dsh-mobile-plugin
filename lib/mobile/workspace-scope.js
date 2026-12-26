'use strict';

/**
 * 按工作区授权：一台手机只能看 / 操作被允许的那几个工作区目录。
 *
 * ## 为什么范围不存在凭据记录里
 *
 * 权限位（`record.permissions`）落在设备凭据库里，那儿有现成的读写方法。工作区范围是
 * **后加的增强**，而凭据库是独立包：给它加一个字段就得让老库和新插件互相兼容，升级顺序
 * 一错就会出现「范围读不到 → 按不限处理 → 限制静默失效」。所以范围单独落一个小文件
 * （`~/.dsh/mobile-workspace-scopes.json`，0600），键是 deviceId：
 *
 *     { "scopes": { "<deviceId>": ["/home/me/work/a", "/home/me/work/b"] } }
 *
 * 语义只有三条，别再加：
 *   - 台账不存在或有效台账中没有这台设备的条目 → **不限**（老设备、从没设过的设备行为不变）；
 *   - 台账损坏、读取失败或空数组 → **什么都不许**（明确收回全部工作区，fail-closed，别退化成不限）；
 *   - 非空数组 → 只允许等于其中某个根、或位于某个根之下的路径。
 *
 * ## 判定为什么用 `path.relative` 而不是 startsWith
 *
 * `/home/me/work/ab` 以 `/home/me/work/a` 开头，但它不在那个根**之下**。前缀比较会把
 * 隔壁目录放进来，而工作区路径由用户控制，这就是一次越权。`path.relative` 回空串 = 同
 * 一路径，回 `..` 开头 = 在外层，其余 = 在里层。
 *
 * ## 边界（写清楚，别让读代码的人以为它是完整隔离）
 *
 * 这一层管的是**会话与工作区清单的可见性**，以及打开某个会话时的判定。它不逐条改写文件
 * 读写路径 —— 文件那一路已有自己的允许区（`file-ops` / `file-read` 的 roots 校验），
 * 两者是叠加的两道，不是替代关系。手机侧 UI 仍会显示全部工作区名，被拦的请求回 403。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** 范围文件可以被环境变量指走：测试要一个临时文件，别污染真实宿主状态。 */
const FILE_ENV = 'DSH_MOBILE_WORKSPACE_SCOPES_FILE';

/** 一台设备最多记多少个工作区根。够用，且挡住「把整个磁盘根目录列表塞进来」这种形状。 */
const MAX_ROOTS = 32;

/** 范围文件落点。 */
function scopesFile() {
  const override = process.env[FILE_ENV];
  if (typeof override === 'string' && override.trim()) return override.trim();
  return path.join(os.homedir(), '.dsh', 'mobile-workspace-scopes.json');
}

/**
 * 把用户/请求给的路径收成绝对路径。空值回空串（调用方据此判无效），不做 realpath ——
 * 这里判的是「会话属于哪个工作区」，由宿主 report 的 cwd 本来就已经是绝对路径。
 */
function normalizeRoot(raw) {
  if (typeof raw !== 'string') return '';
  const value = raw.trim();
  if (!value) return '';
  return path.resolve(value);
}

/**
 * 某个工作区路径是否在这台设备的允许范围里。
 *
 * @param {string[]|null|undefined} allowed `allowedOf()` 的结果
 * @param {string} workspacePath 会话 / 工作区目录的绝对路径
 * @returns {boolean}
 */
function workspaceAllowed(allowed, workspacePath) {
  // 没设过 / 不是数组 → 不限。老设备与从没碰过这个功能的宿主走这一支，行为与本功能出现前一致。
  if (!Array.isArray(allowed)) return true;
  // 空数组 = 明确什么都不给。这里必须 false，不能图省事当「不限」。
  if (allowed.length === 0) return false;
  const target = normalizeRoot(workspacePath);
  // 有范围限制却拿不到路径：判否。未分组会话（cwd 为空）属于这一类 —— 说不出它在哪个
  // 工作区，就不能把它交给一台被限制的设备。
  if (!target) return false;
  for (const root of allowed) {
    const base = normalizeRoot(root);
    if (!base) continue;
    if (base === target) return true;
    const rel = path.relative(base, target);
    if (!rel || rel === '..') {
      if (!rel) return true;
      continue;
    }
    if (rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) continue;
    return true;
  }
  return false;
}

/**
 * 未配置时兼容老设备。台账异常时拒绝访问和覆盖，下次读取重试。
 *
 * @param {{ file?: string }} [options]
 */
function createWorkspaceScopes(options = {}) {
  const fileOf = typeof options.file === 'function' ? options.file : scopesFile;
  let cache = null;

  function load() {
    if (cache) return cache;
    const table = Object.create(null);
    try {
      const raw = JSON.parse(fs.readFileSync(fileOf(), 'utf8'));
      const scopes = raw?.scopes;
      if (!scopes || typeof scopes !== 'object' || Array.isArray(scopes)) return null;
      for (const [deviceId, roots] of Object.entries(scopes)) {
        if (!deviceId || !Array.isArray(roots)) return null;
        const normalized = [];
        for (const root of roots) {
          const value = normalizeRoot(root);
          if (value && !normalized.includes(value)) normalized.push(value);
          if (normalized.length >= MAX_ROOTS) break;
        }
        table[deviceId] = normalized;
      }
    } catch (error) {
      if (error.code !== 'ENOENT') return null;
    }
    cache = table;
    return cache;
  }

  function persist(table) {
    try {
      const file = fileOf();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify({ scopes: table }, null, 2)}\n`, { mode: 0o600 });
      fs.renameSync(tmp, file);
      cache = table;
      return true;
    } catch {
      return false;
    }
  }

  return {
    file: fileOf,
    /** 这台设备的允许范围：null = 不限，数组（可能为空）= 受限。 */
    allowedOf(deviceId, { fresh = false } = {}) {
      const key = typeof deviceId === 'string' ? deviceId : '';
      if (!key) return null;
      if (fresh) cache = null;
      const table = load();
      if (!table) return [];
      return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : null;
    },
    /** 设置范围。传 null / 非数组 = 清除限制（回到不限）。 */
    setAllowed(deviceId, roots) {
      const key = typeof deviceId === 'string' ? deviceId : '';
      if (!key) return false;
      cache = null;
      const current = load();
      if (!current) return false;
      const table = Object.assign(Object.create(null), current);
      if (!Array.isArray(roots)) {
        delete table[key];
        return persist(table);
      }
      const normalized = [];
      for (const root of roots) {
        const value = normalizeRoot(root);
        if (value && !normalized.includes(value)) normalized.push(value);
        if (normalized.length >= MAX_ROOTS) break;
      }
      table[key] = normalized;
      return persist(table);
    },
    /** 一行的判定：给 deviceId + 路径，直接回答能不能看。 */
    allows(deviceId, workspacePath) {
      return workspaceAllowed(this.allowedOf(deviceId), workspacePath);
    },
    /** 忘掉内存缓存（测试与「刚被别的进程改过」时用）。 */
    reload() {
      cache = null;
      return load();
    },
  };
}

/**
 * 进程级共享实例：装配层（手机路由的过滤）与控制面（电脑端设范围）必须用同一份缓存 ——
 * 各建一个实例的话，电脑端刚放宽，手机端拿到的还是旧的收窄结果，最长要等到宿主重启。
 */
let shared = null;
function sharedWorkspaceScopes() {
  if (!shared) shared = createWorkspaceScopes();
  return shared;
}

module.exports = {
  createWorkspaceScopes,
  sharedWorkspaceScopes,
  workspaceAllowed,
  scopesFile,
  normalizeRoot,
  MAX_ROOTS,
  FILE_ENV,
};
