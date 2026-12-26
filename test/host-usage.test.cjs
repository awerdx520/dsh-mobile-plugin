// 本机使用状态采样：WSL 检测、Linux 两拍 CPU、Windows PowerShell 解析、失败降级、TTL 缓存与 in-flight 去重。
'use strict';

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const usage = require('../lib/mobile/host-usage.js');

beforeEach(() => { usage.reset(); });

const GiB = 1024 ** 3;

function throwingFs() {
  return { readFileSync() { throw new Error('ENOENT'); } };
}

function fakeFs(files) {
  return {
    readFileSync(file) {
      if (Object.prototype.hasOwnProperty.call(files, file)) return files[file];
      throw new Error('ENOENT');
    },
  };
}

function fakeOs({ cpus, total = 16 * GiB, free = 4 * GiB, load = [0.5, 0.25, 0.1] } = {}) {
  return {
    cpus: cpus || (() => [{ times: { user: 100, nice: 0, sys: 50, idle: 850, irq: 0 } }]),
    totalmem: () => total,
    freemem: () => free,
    loadavg: () => load,
  };
}

const WIN_OK = JSON.stringify({
  cpuPct: 12.5,
  mem: { total: 16 * GiB, used: 8 * GiB },
  disk: { total: 1000, used: 250 },
});

function fakeExec(result, calls = []) {
  return async (command, args, options) => {
    calls.push({ command, args, options });
    return result;
  };
}

// —— detectWsl ——

test('detectWsl：环境变量 WSL_DISTRO_NAME 命中', () => {
  assert.equal(usage.detectWsl({ fs: throwingFs(), env: { WSL_DISTRO_NAME: 'Ubuntu' } }), true);
});

test('detectWsl：/proc/version 含 Microsoft 命中', () => {
  const fs = fakeFs({ '/proc/version': 'Linux version 5.15.90.1-microsoft-standard-WSL2 (gcc ...)' });
  assert.equal(usage.detectWsl({ fs, env: {} }), true);
});

test('detectWsl：/proc/sys/kernel/osrelease 含 WSL（大小写不敏感）命中', () => {
  const fs = fakeFs({ '/proc/sys/kernel/osrelease': '5.15.90.1-WSL2' });
  assert.equal(usage.detectWsl({ fs, env: {} }), true);
});

test('detectWsl：无线索或读文件/读环境失败都返回 false', () => {
  assert.equal(usage.detectWsl({ fs: fakeFs({}), env: {} }), false);
  assert.equal(usage.detectWsl({ fs: throwingFs(), env: {} }), false);
  const brokenEnv = { get WSL_DISTRO_NAME() { throw new Error('denied'); } };
  assert.equal(usage.detectWsl({ fs: fakeFs({}), env: brokenEnv }), false);
});

// —— sampleLinuxUsage ——

test('sampleLinuxUsage：CPU 两拍差值、内存、负载与根盘占用', () => {
  let tick = 0;
  const os = fakeOs({
    cpus: () => {
      // 第一拍：累计 user=100 sys=50 idle=850（总 1000）
      // 第二拍：user +50、idle +50（总增量 100，空闲增量 50 → 忙 50%）
      const user = tick === 0 ? 100 : 150;
      const idle = tick === 0 ? 850 : 900;
      return [{ times: { user, nice: 0, sys: 50, idle, irq: 0 } }];
    },
  });
  const fs = { statfsSync: () => ({ bsize: 4096, blocks: 1000, bfree: 250, bavail: 250 }) };

  const first = usage.sampleLinuxUsage({ os, fs });
  assert.equal(first.cpuPct, null, '首次没有 CPU 基线，cpuPct 应为 null');
  assert.deepEqual(first.mem, { used: 12 * GiB, total: 16 * GiB, pct: 75 });
  assert.deepEqual(first.load, [0.5, 0.25, 0.1]);
  assert.deepEqual(first.disk, { used: 3072000, total: 4096000, pct: 75 });

  tick = 1;
  const second = usage.sampleLinuxUsage({ os, fs });
  assert.equal(second.cpuPct, 50, '两拍之间 50% 的 CPU 时间不是空闲，应报 50%');
  assert.equal(second.mem.pct, 75);
});

test('sampleLinuxUsage：statfs 失败或不支持时省略 disk 字段', () => {
  const os = fakeOs();
  const broken = { statfsSync: () => { throw new Error('ENOSYS'); } };
  assert.equal('disk' in usage.sampleLinuxUsage({ os, fs: broken }), false);
  assert.equal('disk' in usage.sampleLinuxUsage({ os, fs: {} }), false);
});

test('sampleLinuxUsage：os 读取异常不抛错，失败项降级为 null', () => {
  const brokenOs = {
    cpus() { throw new Error('no cpus'); },
    totalmem() { throw new Error('no total'); },
    freemem() { throw new Error('no free'); },
    loadavg() { throw new Error('no load'); },
  };
  const result = usage.sampleLinuxUsage({ os: brokenOs, fs: {} });
  assert.equal(result.cpuPct, null);
  assert.equal(result.mem, null);
  assert.equal(result.load, null);
  assert.equal('disk' in result, false);
});

// —— sampleWindowsUsage ——

test('sampleWindowsUsage：调一次 powershell.exe 并解析 JSON（含 BOM）', async () => {
  const calls = [];
  const result = await usage.sampleWindowsUsage({
    execFile: fakeExec({ code: 0, stdout: `\uFEFF${WIN_OK}`, stderr: '', error: null }, calls),
    now: () => 1_000_000,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'powershell.exe');
  assert.deepEqual(calls[0].args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']);
  assert.match(calls[0].args[3], /Win32_OperatingSystem/);
  assert.equal(calls[0].options.timeoutMs, 15_000, '未传 timeoutMs 时应使用 15000ms 默认值');
  assert.deepEqual(result, {
    cpuPct: 12.5,
    mem: { used: 8 * GiB, total: 16 * GiB, pct: 50 },
    disk: { used: 250, total: 1000, pct: 25 },
  });
});

test('WINDOWS_USAGE_TIMEOUT_MS 默认值为 15000，逐次调用可覆盖 timeoutMs', async () => {
  assert.equal(usage.WINDOWS_USAGE_TIMEOUT_MS, 15_000);

  const calls = [];
  const execFile = fakeExec({ code: 0, stdout: WIN_OK, stderr: '', error: null }, calls);
  await usage.sampleWindowsUsage({ execFile, now: () => 1000, timeoutMs: 321 });
  assert.equal(calls[0].options.timeoutMs, 321);
});

test('parseWindowsUsage：CPU 缺失为 null、磁盘缺失省略字段、坏数据返回 null', () => {
  const noCpu = usage.parseWindowsUsage(JSON.stringify({
    cpuPct: null,
    mem: { total: 1000, used: 250 },
    disk: null,
  }));
  assert.equal(noCpu.cpuPct, null);
  assert.deepEqual(noCpu.mem, { used: 250, total: 1000, pct: 25 });
  assert.equal('disk' in noCpu, false);

  assert.equal(usage.parseWindowsUsage('not json'), null);
  assert.equal(usage.parseWindowsUsage(''), null);
  assert.equal(usage.parseWindowsUsage(JSON.stringify({ mem: { total: 0, used: 0 } })), null);
  assert.equal(usage.parseWindowsUsage(JSON.stringify({ mem: { total: 100, used: 10 }, disk: { total: 0, used: 0 } })).disk, undefined);
});

test('sampleWindowsUsage：执行失败/超时/非零退出/抛错一律返回 null', async () => {
  const failureCases = [
    async () => ({ code: -1, stdout: '', stderr: '', error: 'TIMEOUT' }),
    async () => ({ code: 1, stdout: '', stderr: 'boom', error: null }),
    async () => ({ code: 0, stdout: 'garbage', stderr: '', error: null }),
    async () => { throw new Error('spawn failed'); },
  ];
  for (const execFile of failureCases) {
    usage.resetWindowsUsageCache();
    assert.equal(await usage.sampleWindowsUsage({ execFile, now: () => 5000 }), null);
  }
});

test('sampleWindowsUsage：60s TTL 缓存内不重复 spawn，过期后重采', async () => {
  let now = 1_000_000;
  let calls = 0;
  const execFile = async () => {
    calls += 1;
    return { code: 0, stdout: WIN_OK, stderr: '', error: null };
  };

  const first = await usage.sampleWindowsUsage({ execFile, now: () => now });
  assert.ok(first);
  assert.equal(calls, 1);

  const second = await usage.sampleWindowsUsage({ execFile, now: () => now });
  assert.deepEqual(second, first);
  assert.equal(calls, 1, 'TTL 内必须复用缓存');

  now += 59_999;
  await usage.sampleWindowsUsage({ execFile, now: () => now });
  assert.equal(calls, 1, 'TTL 还差 1ms 时也不能重采');

  now += 2;
  await usage.sampleWindowsUsage({ execFile, now: () => now });
  assert.equal(calls, 2, '超过 TTL 后必须重新采样');
});

test('sampleWindowsUsage：失败冷却后重新尝试并成功', async () => {
  let now = 1000;
  let calls = 0;
  const execFile = async () => {
    calls += 1;
    if (calls === 1) return { code: -1, stdout: '', stderr: '', error: 'FAILED' };
    return { code: 0, stdout: WIN_OK, stderr: '', error: null };
  };

  assert.equal(await usage.sampleWindowsUsage({ execFile, now: () => now }), null);
  assert.equal(calls, 1);

  now += 60_000;
  const second = await usage.sampleWindowsUsage({ execFile, now: () => now });
  assert.equal(calls, 2);
  assert.deepEqual(second, {
    cpuPct: 12.5,
    mem: { used: 8 * GiB, total: 16 * GiB, pct: 50 },
    disk: { used: 250, total: 1000, pct: 25 },
  });

  // 成功之后才进入 TTL 缓存：同一时刻再调不重采。
  const third = await usage.sampleWindowsUsage({ execFile, now: () => now });
  assert.equal(calls, 2, '成功结果应进入 TTL 缓存');
  assert.deepEqual(third, second);
});

test('sampleWindowsUsage：连续失败时实时订阅也要等待 60 秒', async () => {
  let calls = 0;
  const execFile = async () => {
    calls += 1;
    return { code: -1, stdout: '', stderr: '', error: 'TIMEOUT' };
  };

  assert.equal(await usage.sampleWindowsUsage({ execFile, now: () => 1000 }), null);
  assert.equal(await usage.sampleWindowsUsage({ execFile, now: () => 1000 }), null);
  await usage.sampleWindowsUsage({ execFile, now: 60999, ttlMs: 1000 });
  assert.equal(calls, 1);
  await usage.sampleWindowsUsage({ execFile, now: 61000, ttlMs: 1000 });
  assert.equal(calls, 2);
});

test('sampleWindowsUsage：并发调用共用同一个在飞 Promise（in-flight 去重）', async () => {
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const execFile = async () => {
    calls += 1;
    await gate;
    return { code: 0, stdout: WIN_OK, stderr: '', error: null };
  };

  const p1 = usage.sampleWindowsUsage({ execFile, now: () => 1000 });
  const p2 = usage.sampleWindowsUsage({ execFile, now: () => 1000 });
  const p3 = usage.sampleWindowsUsage({ execFile, now: () => 1000 });
  release();
  const results = await Promise.all([p1, p2, p3]);
  assert.equal(calls, 1, '同一周期内的并发调用只能 spawn 一次');
  assert.deepEqual(results[1], results[0]);
  assert.deepEqual(results[2], results[0]);

  await usage.sampleWindowsUsage({ execFile, now: () => 1000 });
  assert.equal(calls, 1, '在飞结果落缓存后仍按 TTL 复用');
});

// —— getUsage ——

test('getUsage：非 WSL 时 windows 为 null 且不起外部进程', async () => {
  let spawned = 0;
  const deps = {
    os: fakeOs(),
    fs: { statfsSync: () => ({ bsize: 4096, blocks: 100, bfree: 50, bavail: 50 }) },
    env: {},
    execFile: async () => { spawned += 1; return { code: 0, stdout: WIN_OK, error: null }; },
  };
  const result = await usage.getUsage(deps);
  assert.ok(result.wsl);
  assert.equal(result.wsl.mem.pct, 75);
  assert.equal(result.windows, null);
  assert.equal(spawned, 0);
});

test('getUsage：WSL 环境下分别返回 wsl 与 windows 两份状态', async () => {
  const result = await usage.getUsage({
    os: fakeOs(),
    fs: { statfsSync: () => ({ bsize: 4096, blocks: 100, bfree: 50, bavail: 50 }) },
    env: { WSL_DISTRO_NAME: 'Ubuntu' },
    execFile: async () => ({ code: 0, stdout: WIN_OK, stderr: '', error: null }),
    now: () => 1000,
  });
  assert.ok(result.wsl);
  assert.ok(result.windows);
  assert.equal(result.windows.mem.pct, 50);
  assert.equal(result.windows.disk.pct, 25);
});

test('交错订阅独立计算 CPU，两条流在同一时刻读取不丢数据', () => {
  let times = { user: 0, idle: 0 };
  const os = fakeOs({ cpus: () => [{ times }] });
  const a = {}, b = {};
  const read = cpuState => usage.sampleLinuxUsage({ os, cpuState }).cpuPct;
  assert.equal(read(a), null);
  times = { user: 29000, idle: 0 };
  read(b);
  times = { user: 29000, idle: 1000 };
  assert.equal(read(a), 96.7);
  assert.equal(read(b), 0);
});

test('普通短连接首帧在自己的采样窗口内计算 CPU', async () => {
  let tick = 0;
  const os = fakeOs({ cpus: () => [{ times: { user: 3 * ++tick, idle: tick } }] });
  const sample = usage.createUsageSampler({ os, env: {}, fs: fakeFs({}) });
  assert.equal((await sample(false)).wsl.cpuPct, 75);
});
