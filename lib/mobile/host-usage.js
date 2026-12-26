'use strict';

/**
 * 本机使用状态采样：设备级 SSE `device/usage` 帧的数据源。
 *
 * 分两台机器上报：
 * - `wsl`：当前进程所在的 Linux 侧（WSL 发行版或普通 Linux），只读 `os` 与 `fs.statfsSync`，
 *   不起外部进程。
 * - `windows`：WSL 里的 Windows 宿主机，经 interop 调一次 `powershell.exe` 采集。非 WSL
 *   环境下为 `null`（不尝试、不报错）。
 *
 * Windows 采样合并并发调用。普通订阅成功缓存 60 秒，实时订阅可缩短成功缓存；
 * 失败后所有订阅共用 60 秒冷却，避免持续启动 PowerShell。
 */

const os = require('node:os');
const fs = require('node:fs');
const { execFile: nodeExecFile } = require('node:child_process');

/** Windows 采样结果的缓存时长：一次 PowerShell 冷启动要一两秒，不能每拍都起。 */
const WINDOWS_USAGE_TTL_MS = 60 * 1000;
/** 单次 PowerShell 采集的上限（WSL interop 首次冷启动可能超过 8s，留足余量）。 */
const WINDOWS_USAGE_TIMEOUT_MS = 15 * 1000;
const WINDOWS_USAGE_MAX_BUFFER = 1024 * 1024;
/** Linux 侧统计根文件系统（WSL 发行版自己的虚拟盘）。 */
const LINUX_DISK_PATH = '/';

/**
 * Windows 那份 PowerShell：一次进程拿回 CPU%、内存与固定磁盘占用，输出 JSON。
 *
 * 要点：
 * 1. 只用 `Get-CimInstance`，不依赖本地化的性能对象名/文案；字段全 ASCII。
 * 2. 输出钉成无 BOM UTF-8（同 firewall-probe.js）：PS 5.1 在中文系统上默认按控制台代码页
 *    写 stdout，Node 按 UTF-8 解码会出乱码。
 * 3. CPU 走 `Win32_PerfFormattedData_PerfOS_Processor` 的 `_Total`（瞬时值，不用额外等一秒）；
 *    拿不到时为 `null`，不连累内存/磁盘。
 * 4. 磁盘汇总所有固定盘（DriveType=3）；一块都没有时 `disk = null`。
 * 5. 内存/系统信息读不到时整条脚本失败（`$ErrorActionPreference = "Stop"`），外层回 `null`，
 *    不把半截数据当有效状态推给手机。
 */
const WINDOWS_USAGE_SCRIPT = [
  '$ErrorActionPreference = "Stop";',
  '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false);',
  '$os = Get-CimInstance Win32_OperatingSystem;',
  '$totalMem = [double]$os.TotalVisibleMemorySize * 1024;',
  '$usedMem = $totalMem - ([double]$os.FreePhysicalMemory * 1024);',
  '$cpu = $null;',
  'try { $p = Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name=\'_Total\'"; if ($p) { $cpu = [double]$p.PercentProcessorTime } } catch {}',
  '$diskTotal = 0; $diskUsed = 0;',
  'try { Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | ForEach-Object { if ($_.Size -gt 0) { $diskTotal += [double]$_.Size; $diskUsed += ([double]$_.Size - [double]$_.FreeSpace) } } } catch {}',
  '$disk = $null;',
  'if ($diskTotal -gt 0) { $disk = @{ total = $diskTotal; used = $diskUsed } }',
  '@{ cpuPct = $cpu; mem = @{ total = $totalMem; used = $usedMem }; disk = $disk } | ConvertTo-Json -Depth 4 -Compress',
].join(' ');

/** 百分比一律保留一位小数，避免浮点尾巴让「变了才推」永远为真。 */
function round1(value) {
  return Math.round(value * 10) / 10;
}

function pctOf(used, total) {
  if (!(Number.isFinite(used) && Number.isFinite(total) && total > 0)) return null;
  return round1(Math.min(100, Math.max(0, (used / total) * 100)));
}

function memSnapshot(used, total) {
  if (!(Number.isFinite(used) && Number.isFinite(total) && total > 0)) return null;
  const clamped = Math.min(total, Math.max(0, used));
  return { used: Math.round(clamped), total: Math.round(total), pct: pctOf(clamped, total) };
}

function diskSnapshot(used, total) {
  if (!(Number.isFinite(used) && Number.isFinite(total) && total > 0)) return null;
  const clamped = Math.min(total, Math.max(0, used));
  return { used: Math.round(clamped), total: Math.round(total), pct: pctOf(clamped, total) };
}

/**
 * 判断当前进程是不是跑在 WSL 里。
 *
 * 三条线索任一成立即可：环境变量 `WSL_DISTRO_NAME`、`/proc/version` 含 "Microsoft"、
 * `/proc/sys/kernel/osrelease` 含 "WSL"（大小写不敏感）。读文件失败一律当作没有这条线索。
 *
 * @param {{fs?: object, env?: object}} [options]
 * @returns {boolean}
 */
function detectWsl(options = {}) {
  const fsImpl = options.fs || fs;
  const env = options.env || process.env;
  try {
    if (env && typeof env.WSL_DISTRO_NAME === 'string' && env.WSL_DISTRO_NAME) return true;
  } catch { /* 读不到环境变量就走文件线索 */ }
  const read = (file) => {
    try {
      return String(fsImpl.readFileSync(file, 'utf8'));
    } catch { return ''; }
  };
  if (/microsoft/i.test(read('/proc/version'))) return true;
  if (/wsl/i.test(read('/proc/sys/kernel/osrelease'))) return true;
  return false;
}

/** 上一次 CPU 两拍的累计值；每条设备流持有独立基线，单次调用使用默认基线。 */
const defaultCpuState = {};

function cpuTimesOf(osImpl) {
  let idle = 0;
  let total = 0;
  const cpus = typeof osImpl.cpus === 'function' ? osImpl.cpus() : [];
  for (const cpu of Array.isArray(cpus) ? cpus : []) {
    const times = cpu && cpu.times;
    if (!times || typeof times !== 'object') continue;
    const user = Number(times.user) || 0;
    const nice = Number(times.nice) || 0;
    const sys = Number(times.sys) || 0;
    const idleTime = Number(times.idle) || 0;
    const irq = Number(times.irq) || 0;
    idle += idleTime;
    total += user + nice + sys + idleTime + irq;
  }
  return { idle, total };
}

function sampleCpuPct(osImpl, state = defaultCpuState) {
  let current;
  try { current = cpuTimesOf(osImpl); } catch { return null; }
  const previous = state.previous;
  state.previous = current;
  if (!previous) return null;
  const totalDelta = current.total - previous.total;
  const idleDelta = current.idle - previous.idle;
  if (!(totalDelta > 0)) return null;
  return round1(Math.min(100, Math.max(0, ((totalDelta - idleDelta) / totalDelta) * 100)));
}

/**
 * Linux 侧采样：CPU（两拍差值）、内存、负载、根盘占用。
 *
 * CPU 首次调用没有基线，`cpuPct` 为 `null`，并记下本次累计值供下一拍算差值；
 * 内存/负载读不到时为 `null`；磁盘不支持或读取失败时**省略** `disk` 字段。
 *
 * @param {{os?: object, fs?: object, diskPath?: string}} [options]
 * @returns {{cpuPct: number|null, mem: {used: number, total: number, pct: number}|null,
 *   disk?: {used: number, total: number, pct: number}, load: number[]|null}}
 */
function sampleLinuxUsage(options = {}) {
  const osImpl = options.os || os;
  const fsImpl = options.fs || fs;
  const result = { cpuPct: sampleCpuPct(osImpl, options.cpuState), mem: null, load: null };
  try {
    const total = Number(osImpl.totalmem());
    const free = Number(osImpl.freemem());
    if (Number.isFinite(total) && total > 0 && Number.isFinite(free)) {
      result.mem = memSnapshot(total - free, total);
    }
  } catch { result.mem = null; }
  try {
    const load = typeof osImpl.loadavg === 'function' ? osImpl.loadavg() : null;
    if (Array.isArray(load) && load.length >= 3 && load.slice(0, 3).every((value) => Number.isFinite(Number(value)))) {
      result.load = load.slice(0, 3).map((value) => Number(value));
    }
  } catch { result.load = null; }
  try {
    if (typeof fsImpl.statfsSync === 'function') {
      const stat = fsImpl.statfsSync(options.diskPath || LINUX_DISK_PATH);
      const bsize = Number(stat && stat.bsize) || 0;
      const blocks = Number(stat && stat.blocks) || 0;
      const bfree = Number(stat && stat.bfree) || 0;
      const total = blocks * bsize;
      if (total > 0 && bsize > 0) {
        const disk = diskSnapshot(total - bfree * bsize, total);
        if (disk) result.disk = disk;
      }
    }
  } catch { /* 不支持 statfs 或读不到：省略 disk 字段 */ }
  return result;
}

/** 默认执行器：只跑写死的可执行文件与参数，超时杀进程，输出按 UTF-8 收，永不 reject。 */
function defaultExecFile(command, args, options = {}) {
  return new Promise((resolve) => {
    nodeExecFile(command, args, {
      timeout: options.timeoutMs,
      maxBuffer: WINDOWS_USAGE_MAX_BUFFER,
      encoding: 'utf8',
      windowsHide: true,
    }, (error, stdout, stderr) => {
      const failed = Boolean(error);
      resolve({
        code: failed ? (typeof error.code === 'number' ? error.code : -1) : 0,
        stdout: typeof stdout === 'string' ? stdout : '',
        stderr: typeof stderr === 'string' ? stderr : '',
        error: failed ? (error.killed ? 'TIMEOUT' : (error.code === 'ENOENT' ? 'NO_COMMAND' : 'FAILED')) : null,
      });
    });
  });
}

/**
 * 解析 PowerShell 那份 JSON（脚本见 `WINDOWS_USAGE_SCRIPT`）。
 *
 * 内存 total 缺失/非正 → 整体 `null`（没有可用状态）；CPU 缺失记为 `null`；磁盘缺失省略
 * 字段。输出形状与 Linux 侧一致：`{ cpuPct, mem, disk? }`。
 *
 * @param {string} stdout
 * @returns {{cpuPct: number|null, mem: {used: number, total: number, pct: number},
 *   disk?: {used: number, total: number, pct: number}}|null}
 */
function parseWindowsUsage(stdout) {
  const text = String(stdout || '').replace(/^\uFEFF/, '').trim();
  if (!text) return null;
  let data;
  try { data = JSON.parse(text); } catch { return null; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const mem = memSnapshot(Number(data.mem && data.mem.used), Number(data.mem && data.mem.total));
  if (!mem) return null;
  const rawCpu = data.cpuPct === null || data.cpuPct === undefined ? NaN : Number(data.cpuPct);
  const cpuPct = Number.isFinite(rawCpu) ? round1(Math.min(100, Math.max(0, rawCpu))) : null;
  const result = { cpuPct, mem };
  const disk = diskSnapshot(Number(data.disk && data.disk.used), Number(data.disk && data.disk.total));
  if (disk) result.disk = disk;
  return result;
}

let windowsCache = null;
let windowsPending = null;

function normalizeClock(now) {
  if (typeof now === 'function') {
    return () => {
      try {
        const value = Number(now());
        return Number.isFinite(value) ? value : Date.now();
      } catch { return Date.now(); }
    };
  }
  if (typeof now === 'number' && Number.isFinite(now)) return () => now;
  return Date.now;
}

/**
 * Windows 宿主机采样（经 WSL interop 调 `powershell.exe`）。
 *
 * - `execFile` 可注入：与 firewall-probe 的 `exec` 同形，`(command, args, { timeoutMs }) =>
 *   Promise<{code, stdout, stderr, error}>`，失败由执行器自己标记或抛错，这里一律收成 `null`。
 * - `now` 可注入（函数或数字），便于测试推进 TTL。
 * - 失败后冷却时间独立于实时订阅的成功缓存时长。
 *
 * @param {{execFile?: Function, now?: Function|number, ttlMs?: number, timeoutMs?: number}} [options]
 * @returns {Promise<{cpuPct: number|null, mem: {used: number, total: number, pct: number},
 *   disk?: {used: number, total: number, pct: number}}|null>}
 */
async function sampleWindowsUsage(options = {}) {
  const clock = normalizeClock(options.now);
  const ttlMs = Number.isFinite(options.ttlMs) ? options.ttlMs : WINDOWS_USAGE_TTL_MS;
  if (windowsCache && clock() - windowsCache.at < (windowsCache.value ? ttlMs : WINDOWS_USAGE_TTL_MS)) return windowsCache.value;
  if (windowsPending) return windowsPending;
  const exec = typeof options.execFile === 'function' ? options.execFile : defaultExecFile;
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : WINDOWS_USAGE_TIMEOUT_MS;
  windowsPending = (async () => {
    try {
      const result = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_USAGE_SCRIPT], { timeoutMs });
      if (!result || result.error) return null;
      if (typeof result.code === 'number' && result.code !== 0) return null;
      return parseWindowsUsage(result.stdout);
    } catch { return null; }
  })().then((value) => {
    try {
      windowsCache = { at: clock(), value };
    } finally { windowsPending = null; }
    return value;
  });
  return windowsPending;
}

/** 每条流独立计算 CPU 差值，Windows 异步结果由事件流单独推送。 */
function createUsageSampler(deps = {}) {
  const cpuState = {};
  const isWsl = detectWsl(deps);
  return async (live, windowsPending = false) => {
    const windows = isWsl && !windowsPending
      ? sampleWindowsUsage(live ? { ...deps, ttlMs: 1000 } : deps)
      : null;
    // 后台任务只接收首批帧，不能等到 30 秒后的下一拍再给 CPU。
    if (!live && !cpuState.previous) {
      sampleCpuPct(deps.os || os, cpuState);
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    return { wsl: sampleLinuxUsage({ ...deps, cpuState }), windows };
  };
}

async function getUsage(deps = {}) {
  const { wsl, windows } = await createUsageSampler(deps)(false);
  return { wsl, windows: await windows };
}

/** 守卫用：清掉 Windows 缓存与在飞状态，别让上一条用例的结果漏到下一条。 */
function resetWindowsUsageCache() {
  windowsCache = null;
  windowsPending = null;
}

/** 守卫用：清掉 Linux CPU 两拍基线（下一次采样重新变回 cpuPct=null）。 */
function resetLinuxUsageBaseline() {
  defaultCpuState.previous = null;
}

/** 守卫用：清掉全部采样状态。 */
function reset() {
  resetWindowsUsageCache();
  resetLinuxUsageBaseline();
}

module.exports = {
  WINDOWS_USAGE_TTL_MS,
  WINDOWS_USAGE_TIMEOUT_MS,
  WINDOWS_USAGE_SCRIPT,
  detectWsl,
  sampleLinuxUsage,
  sampleWindowsUsage,
  parseWindowsUsage,
  createUsageSampler,
  getUsage,
  resetWindowsUsageCache,
  resetLinuxUsageBaseline,
  reset,
};
