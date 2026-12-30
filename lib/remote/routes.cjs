'use strict';
// 2026-11-21：远程电脑管理不按来源拦截，与面板其它路由同一口径 —— 谁打开这台机器的面板都能用，
// 只拒绝经中转 / 局域网代理转发来的请求（那条链路是手机的能力面，见 `remoteRelayRequest`）。
// 容器 / 无头部署里没有「本机浏览器」，按回环或局域网判定都会让该页在那类部署下打不开。
// 电脑配对和加密升级由各自协议独立认证。
// 桌面壳入口带专属标记，本机代理据此只给壳会话启用桌面端排版。
// 2026-11-19：spawn 的异步失败（没有 pid 或收到 error）和 900ms 内闪退同等处理，回 shellOpened:false；
// 错误文案改读 controller 里那一份唯一定义，并给 bad-invite / bad-id / bad-mode 带上错误码。
// 2026-11-19：/mode 删掉静态档位白名单，存在性只由 controller.setMode → router.setMode 校验
// （静态那份冗余且先过期，会把新通道挡在门外）。
const { randomUUID } = require('node:crypto');
const { sendJson, readJsonBody } = require('../shared/http-util.js');
const { remoteRelayRequest } = require('../http/routing.js');
const { launchShell, spawnFailed } = require('./shell.cjs');
const { REMOTE_ERROR_TEXT, REMOTE_ERROR_FALLBACK } = require('./controller.cjs');
const PREFIX = '/api/relay/remote-computers';
// 图形服务卡住时进程仍然存活。等壳访问本机入口并熬过闪退宽限期，不等远端网络。
const SHELL_GRACE_MS = 900;
const SHELL_START_MS = 3000;
function waitForShell(child, onOpen) {
  if (spawnFailed(child) || child.exitCode != null || child.signalCode) return Promise.resolve(false);
  return new Promise((resolve) => {
    let opened = false;
    let survived = false;
    function finish(ready) {
      clearTimeout(grace);
      clearTimeout(deadline);
      unsubscribe?.();
      child.removeListener('exit', onExit);
      child.removeListener('error', onExit);
      resolve(ready);
    }
    const onExit = () => finish(false);
    const grace = setTimeout(() => {
      survived = true;
      if (opened) finish(true);
    }, SHELL_GRACE_MS);
    const deadline = setTimeout(() => {
      finish(false);
      // 只结束这次启动的壳，避免它之后又来消费浏览器回退要用的入口票。
      try { child.kill(); } catch { /* 进程可能已退出 */ }
    }, SHELL_START_MS);
    const unsubscribe = onOpen(() => {
      opened = true;
      if (survived) finish(true);
    });
    child.once('exit', onExit);
    child.once('error', onExit);
  });
}
const METHODS = { '': 'GET', '/invite': 'POST', '/add': 'POST', '/open': 'POST', '/open-shell': 'POST',
  '/renew': 'POST', '/stop': 'POST', '/remove': 'POST', '/mode': 'POST', '/probe': 'POST', '/diagnose': 'POST', '/revoke': 'POST' };
function createRemoteRoutes({ controller, host, credentials, instanceId, now = Date.now, launch = launchShell }) {
  function authorizedComputers() {
    return credentials.listRemoteComputers(instanceId);
  }
  function handler(suffix) {
    return async (req, res) => {
      res.setHeader('cache-control', 'no-store');
      if (remoteRelayRequest(req)) return sendJson(res, 403, {
        ok: false, error: { code: 'local_only', message: '不接受经中转或局域网代理转发的请求' },
      });
      if (req.method !== METHODS[suffix]) return sendJson(res, 405, {
        ok: false, error: { code: 'method-not-allowed', message: '请求方法不支持' },
      });
      try {
        if (!suffix) return sendJson(res, 200, { ok: true, devices: await controller.list(),
          authorizedComputers: authorizedComputers(), serverNow: now() });
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
          return sendJson(res, 415, { ok: false, error: { code: 'json-required', message: '请使用 JSON 请求' } });
        }
        const body = await readJsonBody(req, 32 * 1024);
        if (!body || typeof body !== 'object' || Array.isArray(body)) return sendJson(res, 400, {
          ok: false, error: { code: 'bad-request', message: '请求内容不合法' },
        });
        if (suffix === '/invite') return sendJson(res, 200, { ok: true, ...await host.mintInvite() });
        if (suffix === '/add') {
          if (typeof body.invite !== 'string' || body.invite.length > 24 * 1024) throw Object.assign(new Error('bad-invite'), { code: 'bad-invite' });
          return sendJson(res, 200, { ok: true, device: await controller.add(body.invite) });
        }
        if (suffix === '/revoke') {
          if (typeof body.deviceId !== 'string' || !authorizedComputers().some(row => row.deviceId === body.deviceId)) {
            return sendJson(res, 404, { ok: false, error: { code: 'not-found', message: '电脑授权不存在' } });
          }
          const revoked = credentials.revokeDevice(instanceId, body.deviceId);
          host.revoke(body.deviceId);
          return sendJson(res, 200, { ok: true, revoked });
        }
        if (typeof body.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(body.id)) throw Object.assign(new Error('bad-id'), { code: 'bad-id' });
        if (suffix === '/open') return sendJson(res, 200, { ok: true, ...await controller.open(body.id) });
        if (suffix === '/open-shell') {
          const result = await controller.open(body.id);
          const devices = await controller.list();
          const deviceName = devices.find(row => row.id === body.id)?.name || '';
          // 壳入口带专属标记，本机代理据此只给壳会话启用桌面端排版。
          const shellUrl = new URL(result.url);
          shellUrl.searchParams.set('shell', '1');
          const launchId = randomUUID();
          shellUrl.searchParams.set('launchId', launchId);
          const child = launch({ url: shellUrl.href, deviceName });
          if (!await waitForShell(child, notify => controller.onShellOpen(body.id, launchId, notify))) {
            return sendJson(res, 200, { ok: true, ...result, shellOpened: false });
          }
          controller.watchWindow(body.id, child);
          return sendJson(res, 200, { ok: true, ...result, shellOpened: true });
        }
        if (suffix === '/renew') return sendJson(res, 200, { ok: true, ...await controller.renew(body.id) });
        if (suffix === '/stop') await controller.stop(body.id);
        if (suffix === '/remove') await controller.remove(body.id);
        if (suffix === '/mode') {
          if (typeof body.mode !== 'string') throw Object.assign(new Error('bad-mode'), { code: 'bad-mode' });
          await controller.setMode(body.id, body.mode);
        }
        if (suffix === '/probe') await controller.probe(body.id);
        if (suffix === '/diagnose') return sendJson(res, 200, { ok: true, routes: await controller.diagnose(body.id) });
        return sendJson(res, 200, { ok: true });
      } catch (error) {
        const code = typeof error?.code === 'string' ? error.code : 'remote-operation-failed';
        const status = /REVOKED|AUTH/.test(code) ? 401 : /EXPIRED|expired/i.test(code) ? 410 : 400;
        return sendJson(res, status, { ok: false, error: { code,
          message: REMOTE_ERROR_TEXT[code] || REMOTE_ERROR_FALLBACK } });
      }
    };
  }
  return { register(registerRoute) {
    for (const suffix of Object.keys(METHODS)) registerRoute({ kind: 'exact', path: PREFIX + suffix, handler: handler(suffix) });
  }, handler, authorizedComputers };
}
module.exports = { createRemoteRoutes, PREFIX, METHODS };
