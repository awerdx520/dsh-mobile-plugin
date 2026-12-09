/**
 * 插件入口（**稳定外壳**）。
 *
 * 这个文件是整条换代链路的锚点，所以它必须尽量不变。真正的实现在**代**里：随包发布的
 * 那份是 `lib/impl.js`，手动装新版之后 profile 里那份是新一代（新 realpath）。
 * 外壳负责挑一代、装上去，并在装好之后换过去，见 `lib/shell/runtime.js`。
 *
 * ## 为什么入口非得是「外壳 + 代」两半
 *
 * 宿主进程启动时就把 profile 的插件树定死了（Node 按 realpath 缓存模块）。要换实现，
 * 只能换**这个文件 import 的东西** —— 换掉它自己就得重启进程，而重启桌面端 DSH 会在用户
 * 不知情的情况下掐掉他正在跑的对话，这正是要避免的事。所以这里只留不会变的装载逻辑，
 * 变动频繁的部分全部搬进代。
 *
 * 这一层同时是**故障边界**：代装载失败时外壳回滚到上一代并把错误暴露出去，而不是让整个
 * 插件从宿主里消失（那会让手机连不上，且日志里只剩一行 pending）。
 *
 * ## 更新与换代
 *
 * 2026-12-10 起插件改为**手动装包**：不再问 npm 注册表、不再自动下载安装 ——
 * `update-registry.cjs` / `update-install.cjs` / 自动更新与「先问一声」都已移除。装好新版后
 * 由 `shell/updater.js` 的 `reconcileInstalledGeneration` 就地换代（不重启 DSH）；紧急完整包
 * 仍可由 `shell/device-ota.js` 经本机控制面激活，正式版成功接管前保留 OTA 回退包。
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRuntime, SHELL_API_VERSION, SHELL_CAPABILITIES } from './shell/runtime.js'
import * as updater from './shell/updater.js'
import { installedPackageDir, installedVersion, profileNodeModules, snapshotRunningGeneration } from './shell/manager.js'
import { createDeviceOta } from './shell/device-ota.js'
import { installHostHalf } from './shell/half-route.js'
import { installTransportHosts } from './shell/transport-host.js'
import { firstInstallNeedsRestart } from './shell/first-install.js'

export const name = 'dsh-mobile-plugin'
// 外壳同样只等 `webServer`：它不读 `sessions`，多注一个只是多一种「整行 pending」的理由。
export const inject = ['webServer']

/**
 * 装载当前代，并把换代码与 OTA 回退出口暴露成服务。
 *
 * 对照 `lib/impl.js` 的 `apply`：那边注册真正的移动 API，这里注册「装载它」。两份 effect
 * 各自归属自己那层 fiber —— 外壳被卸载时，代的 fiber 作为子节点一起 dispose。
 */
export function apply(ctx) {
  const runtime = createRuntime()
  // 传输进程（sidecar / FRP / 总控上报）由稳定外壳持有，跨代存活；细节在 shell/transport-host.js。
  installTransportHosts(ctx)
  const deviceOta = createDeviceOta({ installed: installedVersion, runtime })
  // 跑着的外壳的指纹。它必须在**启动时**算：之后盘上那份可能已经被市场换掉了。
  const runningShellHash = updater.shellFingerprint(path.dirname(path.dirname(fileURLToPath(import.meta.url))))
  const log = (level, message, ...rest) => {
    const fn = ctx.logger?.[level]
    if (typeof fn === 'function') fn.call(ctx.logger, message, ...rest)
  }
  // 换代前要知道有没有请求在飞（见 runtime.drain）。webServer 没有中间件机制，所以包一层
  // register 把每条 handler 变成「进 +1 / 出 -1」（`wrapHandler` 认不出的形状原样放行）。
  //
  // 这层包装必须**可叠加**：别人后来也包一层时闭包着我们的包装，撤销时无条件还原会把
  // 别人的那层一起摘掉。所以只在「现在挂的就是我们这层」时才还原。
  ctx.effect(() => {
    const server = ctx.webServer
    const outer = server?.register
    const outerUpgrade = server?.registerUpgrade
    if (typeof outer !== 'function') return () => {}
    // 把真实服务器交给运行时做蓝绿分发：代注册的路由登记进分发表、由稳定分派器转发，换代时
    // 原子切换、不产生路由空窗、也不会撞 duplicate route。外壳自己的路由（非装载期）直挂。
    runtime.installDispatch(server, outer, outerUpgrade)
    const wrapper = function register(route) {
      return runtime.registerRoute(route, outer, this)
    }
    server.register = wrapper
    let upgradeWrapper = null
    if (typeof outerUpgrade === 'function') {
      upgradeWrapper = function registerUpgrade(route) {
        return runtime.registerUpgradeRoute(route, outerUpgrade, this)
      }
      server.registerUpgrade = upgradeWrapper
    }
    return () => {
      if (server.register === wrapper) server.register = outer
      if (upgradeWrapper && server.registerUpgrade === upgradeWrapper) server.registerUpgrade = outerUpgrade
      return runtime.detach()
    }
  }, 'dsh-mobile-plugin: generation runtime')

  const installedShellHash = () => updater.shellFingerprint(installedPackageDir())
  // 宿主半边的自检口（`shell/half-route.js`）：实现装载失败时整张控制面路由都不在，只有
  // 外壳还活着 —— 那是「它为什么没起来」唯一说得通的落点。
  ctx.effect(() => installHostHalf(ctx, runtime, { installedVersion, installedShellHash, runningShellHash }), 'dsh-mobile-plugin: host half self check')

  ctx.reflect.provide('dshMobilePluginRuntime', {
    status: () => ({
      ...runtime.status(),
      /** 外壳能力契约：代据此判断某项功能能不能开（见 shell/runtime.js 的 SHELL_API_VERSION）。 */
      shellApiVersion: SHELL_API_VERSION,
      shellCapabilities: SHELL_CAPABILITIES,
      /** 盘上装着的版本（与运行中的版本对照就能看出「要不要换代」）。 */
      installedVersion: installedVersion(),
      runningShellHash,
      installedShellHash: installedShellHash(),
      shellChanged: (() => {
        const installed = installedShellHash()
        return installed !== null && runningShellHash !== null && installed !== runningShellHash
      })(),
      profileNodeModules: profileNodeModules(),
      /** 第一次装进一台正在跑的 DSH、还没重启过：手机端据此要求重启一次（见 shell/first-install.js）。 */
      firstInstallPendingRestart: firstInstallNeedsRestart(),
    }),
    reload: version => runtime.reload(version),
    /** 就地把盘上这一份重新装载一遍：版本身份没变也照换（开发机改完代码用，见 runtime 的 reread）。 */
    reread: () => runtime.reload(undefined, { reread: true }),
    deviceOta,
  })

  runtime
    .start(ctx, { log })
    .then(() => {
      log('info', 'dsh-mobile-plugin: 已装载 %s（来源 %s）', runtime.status().version, runtime.status().source)
      // 每 2 分钟让已落盘的正式版接管 OTA，并补上「盘上比运行中新」的那次换代（补换代不
      // 下载任何东西，只换代码）。
      const timer = setInterval(() => {
        deviceOta.reconcileOfficial()
          .then(() => updater.reconcileInstalledGeneration({ runtime, log }))
          .catch(error => log('warn', 'dsh-mobile-plugin: 换代自检失败：%s', error?.message || error))
      }, updater.AUTO_INTERVAL_MS)
      if (typeof timer.unref === 'function') timer.unref()
      ctx.effect(() => () => clearInterval(timer), 'dsh-mobile-plugin: generation sync timer')
      return undefined
    })
    .catch(error => {
      log('error', 'dsh-mobile-plugin: 装载插件实现失败：%s', error?.message || error)
    })
}
