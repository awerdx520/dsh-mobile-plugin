// 2026-12-06：用户要求面板只保留自定义中转配置，服务商地区页 / 服务商配置页 / 命名隧道页从
// 面板撤掉；地址栏 hash 只记「语音输入」这一独立页（宿主侧线路能力保留）。
/**
 * 面板当前停在哪一页。首页与「语音输入」页靠地址栏 hash 记住，刷新、前进后退都还停在同一页
 * —— 不引路由库（面板产物是单文件，多一层依赖只为几个地址不值）。
 */
export type NetworkPage = 'home' | 'voice'

/** 页面 → 地址栏 hash 里的路径（不含 `#`，首页是空串）。 */
const PAGE_PATHS: Record<Exclude<NetworkPage, 'home'>, string> = {
  voice: 'voice',
}

const PATH_PAGES = new Map(Object.entries(PAGE_PATHS).map(([page, path]) => [path, page as NetworkPage]))

/** 地址栏 hash → 页面；认不出的 hash 一律回首页。 */
export function pageFromHash(hash: string): NetworkPage {
  const path = hash.replace(/^#/, '').replace(/\/+$/, '')
  if (!path) return 'home'
  return PATH_PAGES.get(path) ?? 'home'
}

/** 页面 → 地址栏 hash（首页是空串）。 */
export function hashOfPage(page: NetworkPage): string {
  return page === 'home' ? '' : PAGE_PATHS[page]
}
