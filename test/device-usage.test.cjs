// 设备级 SSE 的 device/usage 帧：仅变化才推、连上补发、wsl/windows 分别成帧、windows=null 跳过、收尾清理。
'use strict';

const { EventEmitter } = require('node:events');
const test = require('node:test');
const assert = require('node:assert/strict');

const { handleDeviceStream, USAGE_POLL_MS } = require('../lib/mobile/events.js');

const GiB = 1024 ** 3;
const flush = async (turns = 12) => {
  for (let i = 0; i < turns; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

function response() {
  const chunks = [];
  const listeners = {};
  return {
    chunks,
    ended: false,
    writeHead() {},
    write(chunk) { chunks.push(String(chunk)); return true; },
    end() { this.ended = true; },
    on(event, fn) { (listeners[event] ||= []).push(fn); },
    emit(event, ...args) { for (const fn of [...(listeners[event] || [])]) fn(...args); },
  };
}

function request() {
  const req = new EventEmitter();
  req.url = '/api/mobile/v1/events/stream';
  req.headers = {};
  return req;
}

function framesFrom(res) {
  const frames = [];
  for (const chunk of res.chunks) {
    for (const line of String(chunk).split('\n')) {
      if (line.startsWith('data: ')) frames.push(JSON.parse(line.slice(6).trim()));
    }
  }
  return frames;
}

function usageFrames(res) {
  return framesFrom(res)
    .map((frame) => frame && frame.payload)
    .filter((payload) => payload && payload.type === 'device/usage');
}

/** 一直挂住的 mux：流每帧都靠自产定时器，测试关闭时用 close 触发 abort 收尾。 */
function hangingMux() {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  return {
    mux: async function* (_payload, signal) {
      if (signal) signal.addEventListener('abort', () => release(), { once: true });
      await gate;
    },
    release() { release(); },
  };
}

function makeCtx(mux) {
  return { apiProxy: { events: { mux } } };
}

/** 假 setInterval/clearInterval：可手动 tick，并能观察 unref 与 clearInterval 是否发生。 */
function harness() {
  const intervals = [];
  const realSetInterval = global.setInterval;
  const realClearInterval = global.clearInterval;
  global.setInterval = (fn, ms) => {
    const handle = {
      fn,
      ms,
      cleared: false,
      unreferenced: false,
      unref() { this.unreferenced = true; },
    };
    intervals.push(handle);
    return handle;
  };
  global.clearInterval = (handle) => { if (handle) handle.cleared = true; };
  return {
    intervals,
    tick(ms) {
      const handle = intervals.find((entry) => entry.ms === ms && !entry.cleared);
      assert.ok(handle, `没有找到 ${ms}ms 的定时器`);
      handle.fn();
      return handle;
    },
    restore() {
      global.setInterval = realSetInterval;
      global.clearInterval = realClearInterval;
    },
  };
}

function linuxState(overrides = {}) {
  return {
    cpuPct: 20,
    mem: { used: 8 * GiB, total: 16 * GiB, pct: 50 },
    disk: { used: 300, total: 1000, pct: 30 },
    load: [0.4, 0.3, 0.2],
    ...overrides,
  };
}

function windowsState(overrides = {}) {
  return {
    cpuPct: 30,
    mem: { used: 4 * GiB, total: 16 * GiB, pct: 25 },
    disk: { used: 900, total: 1000, pct: 90 },
    ...overrides,
  };
}

test('连上补发：wsl/windows 各自成帧，帧信封只有 type/version/payload，at 不混进 state', async () => {
  const h = harness();
  const ctl = hangingMux();
  let current = {
    wsl: linuxState(),
    windows: windowsState({ at: 999_999 }),
  };
  const res = response();
  const req = request();
  const pending = handleDeviceStream(makeCtx(ctl.mux), req, res, { getUsage: async () => current });
  try {
    await flush();

    const frames = usageFrames(res);
    assert.equal(frames.length, 2, '连上必须对两台机器各补一帧');
    assert.deepEqual(frames.map((payload) => payload.host).sort(), ['windows', 'wsl']);

    // 帧信封契约：顶层只有 type/version/payload。
    const envelopes = framesFrom(res).filter((frame) => frame.payload && frame.payload.type === 'device/usage');
    for (const envelope of envelopes) {
      assert.deepEqual(Object.keys(envelope).sort(), ['payload', 'type', 'version']);
      assert.equal(envelope.type, 'device/event');
      assert.equal(envelope.version, 1);
      assert.equal(typeof envelope.payload.at, 'number');
      assert.ok(envelope.payload.at > 0);
    }

    const wsl = frames.find((payload) => payload.host === 'wsl');
    assert.equal(wsl.state.cpuPct, 20);
    assert.equal(wsl.state.mem.pct, 50);
    assert.equal(wsl.state.disk.pct, 30);
    assert.deepEqual(wsl.state.load, [0.4, 0.3, 0.2]);
    assert.equal(wsl.state.idle, false, 'cpuPct 20 >= 10 不算空闲');

    const windows = frames.find((payload) => payload.host === 'windows');
    assert.equal(windows.state.cpuPct, 30);
    assert.equal(windows.state.mem.pct, 25);
    assert.equal(windows.state.disk.pct, 90);
    assert.equal(windows.state.idle, false);
    assert.equal('at' in windows.state, false, 'state 里不能带 at');

    const timer = h.intervals.find((entry) => entry.ms === USAGE_POLL_MS);
    assert.ok(timer, '必须注册使用状态定时器');
    assert.equal(timer.unreferenced, true, '定时器必须 unref');
  } finally {
    res.emit('close');
    await flush();
    await pending.catch(() => {});
    ctl.release();
    h.restore();
  }
});

test('仅变化才推：阈值内（含 load 变化）不推，CPU/内存/磁盘越阈值与 idle 翻转各自才推', async () => {
  const h = harness();
  const ctl = hangingMux();
  let current = { wsl: linuxState(), windows: windowsState() };
  const res = response();
  const req = request();
  const pending = handleDeviceStream(makeCtx(ctl.mux), req, res, { getUsage: async () => current });
  try {
    await flush();
    assert.equal(usageFrames(res).length, 2);
    const count = () => usageFrames(res).length;

    // 阈值内抖动 + load 变化 + at 变化：都不该推。
    current = {
      wsl: linuxState({
        at: Date.now(),
        cpuPct: 24.9,
        mem: { used: 8790, total: 16 * GiB, pct: 54.9 },
        disk: { used: 309, total: 1000, pct: 30.9 },
        load: [9, 9, 9],
      }),
      windows: windowsState({ at: Date.now() + 1 }),
    };
    h.tick(USAGE_POLL_MS);
    await flush();
    assert.equal(count(), 2, '全部变化都在阈值内时不许推');

    // 只动 wsl 的 CPU：从上一份已推状态（20）到 25，正好 +5pp → 只推 wsl。
    current = { wsl: linuxState({ cpuPct: 25 }), windows: windowsState() };
    h.tick(USAGE_POLL_MS);
    await flush();
    assert.equal(count(), 3);
    assert.equal(usageFrames(res).at(-1).host, 'wsl');
    assert.equal(usageFrames(res).at(-1).state.cpuPct, 25);

    // 只动 windows 的内存：25% → 30.1%，+5.1pp → 只推 windows。
    current = {
      wsl: linuxState({ cpuPct: 25 }),
      windows: windowsState({ mem: { used: 10, total: 16 * GiB, pct: 30.1 } }),
    };
    h.tick(USAGE_POLL_MS);
    await flush();
    assert.equal(count(), 4);
    assert.equal(usageFrames(res).at(-1).host, 'windows');
    assert.equal(usageFrames(res).at(-1).state.mem.pct, 30.1);

    // 只动 wsl 的磁盘：30% → 31%，正好 +1pp → 推 wsl。
    current = {
      wsl: linuxState({ cpuPct: 25, disk: { used: 310, total: 1000, pct: 31 } }),
      windows: windowsState({ mem: { used: 10, total: 16 * GiB, pct: 30.1 } }),
    };
    h.tick(USAGE_POLL_MS);
    await flush();
    assert.equal(count(), 5);
    assert.equal(usageFrames(res).at(-1).host, 'wsl');
    assert.equal(usageFrames(res).at(-1).state.disk.pct, 31);

    // 先把 wsl CPU 推到 12（越过 ±5pp，推一帧，idle 仍为 false）。
    current = {
      wsl: linuxState({ cpuPct: 12, disk: { used: 310, total: 1000, pct: 31 } }),
      windows: windowsState({ mem: { used: 10, total: 16 * GiB, pct: 30.1 } }),
    };
    h.tick(USAGE_POLL_MS);
    await flush();
    assert.equal(count(), 6);
    assert.equal(usageFrames(res).at(-1).state.idle, false);

    // CPU 12 → 8：只差 4pp（不足阈值），但 idle 从 false 翻到 true → 必须推。
    current = {
      wsl: linuxState({ cpuPct: 8, disk: { used: 310, total: 1000, pct: 31 } }),
      windows: windowsState({ mem: { used: 10, total: 16 * GiB, pct: 30.1 } }),
    };
    h.tick(USAGE_POLL_MS);
    await flush();
    assert.equal(count(), 7);
    assert.equal(usageFrames(res).at(-1).host, 'wsl');
    assert.equal(usageFrames(res).at(-1).state.idle, true);
  } finally {
    res.emit('close');
    await flush();
    await pending.catch(() => {});
    ctl.release();
    h.restore();
  }
});

test('windows 为 null 时跳过，不占 host 状态；之后出现再补一帧', async () => {
  const h = harness();
  const ctl = hangingMux();
  let current = { wsl: linuxState(), windows: null };
  const res = response();
  const req = request();
  const pending = handleDeviceStream(makeCtx(ctl.mux), req, res, { getUsage: async () => current });
  try {
    await flush();
    assert.deepEqual(usageFrames(res).map((payload) => payload.host), ['wsl']);

    h.tick(USAGE_POLL_MS);
    await flush();
    assert.equal(usageFrames(res).length, 1, 'windows 为 null 的周期不许成帧');

    current = { wsl: linuxState(), windows: windowsState() };
    h.tick(USAGE_POLL_MS);
    await flush();
    const frames = usageFrames(res);
    assert.equal(frames.length, 2);
    assert.equal(frames[1].host, 'windows');
  } finally {
    res.emit('close');
    await flush();
    await pending.catch(() => {});
    ctl.release();
    h.restore();
  }
});

test('采样失败不掐流，下一拍恢复后照常推送', async () => {
  const h = harness();
  const ctl = hangingMux();
  let calls = 0;
  const getUsage = async () => {
    calls += 1;
    if (calls === 1) throw new Error('sampler died');
    return { wsl: linuxState(), windows: null };
  };
  const res = response();
  const req = request();
  const pending = handleDeviceStream(makeCtx(ctl.mux), req, res, { getUsage });
  try {
    await flush();
    assert.equal(usageFrames(res).length, 0, '采样抛错不应产生帧');
    assert.equal(res.ended, false, '采样抛错不该掐断设备流');

    h.tick(USAGE_POLL_MS);
    await flush();
    assert.equal(usageFrames(res).length, 1, '恢复采样后必须补上当前状态');
    assert.equal(usageFrames(res)[0].host, 'wsl');
  } finally {
    res.emit('close');
    await flush();
    await pending.catch(() => {});
    ctl.release();
    h.restore();
  }
});

test('收尾：clearInterval、aborted 守卫让已关流的定时器不再采样', async () => {
  const h = harness();
  const ctl = hangingMux();
  let calls = 0;
  const getUsage = async () => {
    calls += 1;
    return { wsl: linuxState(), windows: null };
  };
  const res = response();
  const req = request();
  const pending = handleDeviceStream(makeCtx(ctl.mux), req, res, { getUsage });
  try {
    await flush();
    assert.equal(calls, 1, '连上先采一次');

    const timer = h.intervals.find((entry) => entry.ms === USAGE_POLL_MS);
    assert.ok(timer, '必须注册使用状态定时器');
    assert.equal(timer.unreferenced, true, '定时器必须 unref，不能拖住进程退出');

    h.tick(USAGE_POLL_MS);
    await flush();
    assert.equal(calls, 2, '每拍应触发一次 getUsage');

    res.emit('close');
    await flush();
    await pending;
    assert.equal(timer.cleared, true, '收尾必须 clearInterval');

    const before = calls;
    timer.fn();
    await flush();
    assert.equal(calls, before, 'aborted 后定时器回调必须早退，不能再采样');
  } finally {
    ctl.release();
    h.restore();
  }
});

test('机器页每三秒推送稳定读数，离开时清除定时器', async () => {
  const h = harness();
  const ctl = hangingMux();
  const res = response();
  const req = request();
  req.url = '/api/mobile/v1/events/stream?usage=live';
  const pending = handleDeviceStream(makeCtx(ctl.mux), req, res, {
    getUsage: async live => live ? { wsl: linuxState(), windows: windowsState() } : {},
  });
  try {
    await flush();
    h.tick(3000);
    await flush();
    assert.deepEqual(usageFrames(res).map(f => f.live), [true, true, true, true]);
  } finally {
    res.emit('close');
    await flush();
    await pending.catch(() => {});
    ctl.release();
    h.restore();
  }
  assert.ok(h.intervals.find(i => i.ms === 3000).cleared);
});

test('告警订阅保持低频，未越过变化阈值也能收到 90% 的读数', async () => {
  const h = harness();
  const ctl = hangingMux();
  const res = response();
  const req = request();
  req.url = '/api/mobile/v1/events/stream?usage=monitor';
  let cpuPct = 89;
  const pending = handleDeviceStream(makeCtx(ctl.mux), req, res, {
    getUsage: async live => live ? {} : { wsl: linuxState({ cpuPct }) },
  });
  try {
    await flush();
    cpuPct = 90;
    h.tick(USAGE_POLL_MS);
    await flush();
    assert.deepEqual(usageFrames(res).map(f => f.state.cpuPct), [89, 90]);
  } finally {
    res.emit('close');
    await flush();
    await pending.catch(() => {});
    ctl.release();
    h.restore();
  }
});

test('实时订阅的 Windows 采样挂起期间持续推送 Linux，同一 Windows 样本只发一次', async () => {
  const h = harness();
  const ctl = hangingMux();
  const res = response();
  const req = request();
  req.url += '?usage=live';
  let release;
  const windows = new Promise(resolve => { release = resolve; });
  const pending = handleDeviceStream(makeCtx(ctl.mux), req, res, {
    getUsage: () => ({ wsl: linuxState(), windows }),
  });
  try {
    await flush();
    h.tick(3000);
    await flush();
    assert.deepEqual(usageFrames(res).map(f => f.host), ['wsl', 'wsl']);
    release(windowsState());
    await flush();
    assert.deepEqual(usageFrames(res).map(f => f.host), ['wsl', 'wsl', 'windows']);
  } finally {
    res.emit('close');
    ctl.release();
    h.restore();
    await pending;
  }
});

test('普通订阅最多等 Windows 十秒，超时先发 Linux，迟到的 Windows 只补一次', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ctl = hangingMux();
  const res = response();
  let release;
  const windows = new Promise(resolve => { release = resolve; });
  const pending = handleDeviceStream(makeCtx(ctl.mux), request(), res, {
    getUsage: () => ({ wsl: linuxState(), windows }),
  });
  try {
    await flush();
    t.mock.timers.tick(9999);
    assert.equal(usageFrames(res).length, 0);
    t.mock.timers.tick(1);
    assert.deepEqual(usageFrames(res).map(f => f.host), ['wsl']);
    release(windowsState());
    await flush();
    assert.deepEqual(usageFrames(res).map(f => f.host), ['wsl', 'windows']);
  } finally {
    res.emit('close');
    ctl.release();
    await pending;
  }
});
