/**
 * 换代自检：盘上比运行中新时，把已装好的那一代换上来（不重启 DSH）。
 *
 * 2026-12-10：插件改为手动装包 —— 查新版、装新版、自动更新与「先问一声」都不在这里了
 * （`update-registry.cjs` / `update-install.cjs` / `shell/auto-updater.js` /
 * `shell/update-consent.js` 已删除）。这里只剩两件事：
 *
 *  - `shellFingerprint`：算「盘上的外壳」与「跑着的外壳」是否一致，面板据此提示重载；
 *  - `reconcileInstalledGeneration`：用户手动装好新版（或上次换代失败、盘上已是新版）后，
 *    盘上那一代不会自己生效，外壳补一次换代。
 *
 * 外壳指纹盖住入口以及它静态引用到的全部模块（含常驻线路模块），清单顺着引用算出来、由
 * 换代守卫逐文件钉住；常驻模块必须同步进来，否则换代沿用旧代码时面板收不到重启提示。
 */

import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { installedPackageDir, installedVersion, compareVersion } from './manager.js'
import { shellFiles } from './loaded-files.js'

/**
 * 外壳（及其启动时加载的常驻模块）的内容指纹；传输门面跨代存活，依赖也要重载才会更换。
 *
 * **外壳换不掉**：它在进程启动时被 Node 缓存，改它必须重启 DSH —— 而重启是被明令禁止的。
 * 所以「新版本连外壳一起改了」这件事**不会**在这次更新里生效：实现换成新的了，装载它的
 * 那层还是旧的。这本身通常无害（外壳的接口是加法式的），但用户有权知道，所以这里算一个
 * 指纹，把「盘上的外壳和跑着的外壳不一样」如实报给面板。
 *
 * 清单不手写：外壳加载了哪些文件由 `loaded-files.js` 顺着入口的引用算，见那边的说明。
 * 算不出（入口不在）时报 `null`，调用方据此说「算不出」，免得每次开面板都喊一句要重启。
 */
export function shellFingerprint(pkgDir) {
  if (!pkgDir) return null
  const files = shellFiles(pkgDir)
  if (!files.length) return null
  const hash = createHash('sha256')
  for (const rel of files) {
    try {
      hash.update(rel).update(fs.readFileSync(path.join(pkgDir, rel)))
    } catch {
      // 缺一个文件就少算一个：宁愿指纹弱一点，也不要在这里抛。
    }
  }
  return hash.digest('hex').slice(0, 16)
}

/** 外壳实际加载的文件清单（面板与开发脚本共用这一份，别在别处再抄一套）。 */
export { shellFiles }

/** 换代自检的间隔（宿主每拍顺带让 OTA 正式包接管、并补一次换代）。 */
export const AUTO_INTERVAL_MS = 2 * 60 * 1000

/** 同一版本自动换代只试一次，避免卡住的机器每拍重试。 */
const swapAttempts = new Map()

/**
 * 换到盘上那一代。
 *
 * 失败只回错误、不抛：调用方要先决定要不要记。`auto` 为真时同一版本只试一次
 * （见 `swapAttempts`）。
 */
async function swapTo(runtime, target, { auto = false, log = () => {}, shellChanged = false } = {}) {
  const key = String(target ?? '')
  const tried = swapAttempts.get(key) ?? 0
  if (auto && tried >= 1) {
    return {
      swapped: false,
      deferred: true,
      failure: {
        code: 'swap_deferred',
        message: `盘上的 ${key} 已经自动试过一次换代、没成：重启一次 DSH 才会用它，或者重新装一次包再试。`,
      },
    }
  }
  swapAttempts.set(key, Math.max(tried, 1))
  let rollback = null
  try {
    const status = await runtime.reload()
    swapAttempts.delete(key)
    // 外壳把「装起来了但自检没过、于是自己退回去」记在 `lastRollback` 上，而不是抛错
    // （它退成功了，进程还活着）。这里把它捞出来，交给调用方如实上报。
    rollback = status?.lastRollback ?? null
    if (rollback && rollback.ok) {
      log('warn', 'dsh-mobile-plugin: 新版自检没过，已退回 %s：%s', rollback.toVersion, rollback.reason)
      return {
        swapped: false,
        rollback,
        failure: { code: 'self_check_failed', message: rollback.reason },
      }
    }
    if (shellChanged) {
      log('info', 'dsh-mobile-plugin: 已就地换到 %s；这次更新也改了外壳，实现已生效，外壳那部分要重启一次 DSH 才生效', status?.version ?? key)
    } else {
      log('info', 'dsh-mobile-plugin: 已就地换到 %s（无需重启 DSH）', status?.version ?? key)
    }
    return { swapped: true, status }
  } catch (error) {
    // 新版装载直接抛错：runtime 已经按老规矩回滚过一代了，那条回滚也记在 `lastRollback`。
    try { rollback = runtime.status()?.lastRollback ?? null } catch { rollback = null }
    return {
      swapped: false,
      rollback,
      failure: { code: 'swap_failed', message: `新版已经装到盘上（${key}），但换代码没成：${String(error?.message || error)}` },
    }
  }
}

/**
 * 盘上比运行中新：补一次换代。
 *
 * 什么时候会走到这里：用户手动装好新版、上一次换代失败了（回滚到旧代继续跑，盘上已是新版），
 * 或者新版是别的途径装进来的（市场界面、手工装）。这些情况下盘上的代码不会自己生效 ——
 * 而这个插件存在的理由就是「不用重启 DSH」，所以它得自己补上这一步。
 */
export async function reconcileInstalledGeneration({ runtime, log = () => {} } = {}) {
  let running = null
  try { running = runtime.status()?.version ?? null } catch { return null }
  const disk = installedVersion()
  if (!disk || !running || compareVersion(disk, running) <= 0) return null
  // 不在这里喊话：真去换时 `swapTo` 会记成功、失败那条下面自己记。卡住的机器每 10 分钟
  // 一行「补一次换代」纯属噪声，而真相在 `lastApply`（面板「运行中 / 盘上」两列也在报）。
  const attempt = await swapTo(runtime, disk, { auto: true, log })
  if (attempt.failure && !attempt.deferred) log('warn', 'dsh-mobile-plugin: %s', attempt.failure.message)
  return attempt.status ?? null
}

