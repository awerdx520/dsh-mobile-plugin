'use strict'

/**
 * 面板主题必须跟着 DSH 走（用户 2026-12-06 报「主题没有跟随 DSH」）。
 *
 * 两种打开方式各有一条链，缺一条就退回系统偏好、看起来「没跟随」：
 *  - 托盘图标那扇窗：同源 iframe，面板直接读父窗口的 `data-ds-dark-theme`；
 *  - 控制台/诊断窗里「在浏览器里打开」：独立标签页读不到父窗口，必须由打开方把
 *    当时的主题写进地址（`?dsTheme=`），面板再按它算。
 *    （设置项本身已改成原生配置页，不再开新标签页，2026-12-06。）
 * 这里钉住第二条的两端：打开方写、面板读。第一条在 shell-theme.ts 里，读父窗口那段。
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const PKG_DIR = path.resolve(__dirname, '..')
const read = (file) => fs.readFileSync(path.join(PKG_DIR, file), 'utf8')

test('独立标签页：打开方把 DSH 此刻的主题写进面板地址', () => {
  const src = read('lib/client.js')
  assert.match(src, /searchParams\.set\('dsTheme', dshWindowTheme\(\)\)/, '地址里要带 dsTheme')
  assert.match(src, /document\.body\.getAttribute\('data-ds-dark-theme'\)/, '读的就是 DSH 写的那处记号')
  // 设置项已原生化（不再开外部页）；「在浏览器里打开」与桌面壳导航仍以带主题的地址为准。
  assert.match(src, /window\.open\(themedPanelUrl\(url\), '_blank', 'noreferrer'\)/, '浏览器打开那一支要带主题')
  assert.match(src, /themedPanelUrl\(url\)/, '其余导航同样走带主题的地址')
})

test('独立标签页：面板读不到父窗口时按地址里那一档算，再没有才跟系统', () => {
  const src = read('React/src/lib/shell-theme.ts')
  assert.match(src, /URL_THEME_PARAM = 'dsTheme'/, '参数名要和打开方一致')
  assert.match(src, /const hinted = fromUrl\(\)\n\s+if \(hinted\) return hinted/, '父窗口之后、系统之前')
  const resolve = src.slice(src.indexOf('export function resolveShellTheme'))
  assert.ok(
    resolve.indexOf('parentDocument()') < resolve.indexOf('fromUrl()')
      && resolve.indexOf('fromUrl()') < resolve.indexOf('fromSystem()'),
    '判据顺序：父窗口 → 地址 → 系统',
  )
})
