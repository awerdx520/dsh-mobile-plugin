// 2026-12-02：撤掉爱发电入口（赞助窗改放微信赞赏码图），删掉不再用的链接常量。
// 2026-11-28：下载渠道按界面语言排序，海外界面把 GitHub 放前面。
/**
 * 面板里指向站外的固定链接。
 *
 * 每一条都在两处以上出现（引导页底部那一排、配对卡底部那一排），各写一份迟早会只改掉其中一处 ——
 * 「一处点了能下、另一处点了 404」正是这么来的。
 *
 * 2026-12-02：赞助窗的爱发电入口撤掉，原先那个只跳主页的链接常量一并删除。
 */

/**
 * 自建中转那套东西的仓库（中转本体 + 部署说明）。
 *
 * 引导页的「GitHub 仓库」与配对卡底部的「自建网络」指向的是同一个地方：两处都是
 * 「想自己搭一台中转？东西在这儿」。改地址只改这一行。
 */
export const RELAY_REPO_URL = 'https://github.com/awerdx520/dsh-mobile-server'

/**
 * 插件自己的仓库（面板右下角那颗「给个 Star」指向这里）。
 *
 * 与上面那条不是同一个仓库：那条是「中转本体 + 部署说明」，这条是插件与 App 的源码仓库。
 * 求 star 求的是这条 —— 仓库页一打开，右上角那颗 Star 就在原地。
 */
export const PLUGIN_REPO_URL = 'https://github.com/awerdx520/dsh-mobile-plugin'

/** 一个下载渠道：名字 + 一句话说明它是什么，`url` 是直链。 */
export type DownloadChannel = {
  /** 品牌名，原样显示（GitHub / App Store / TestFlight 这类商标不翻）。 */
  name?: string
  /** 描述性名字的字典键；`name` 有值时忽略它。 */
  nameKey?: string
  /** 只写「怎么来的、适合谁」，别写安装步骤——面板不是手册。这一格是字典键。 */
  hintKey: string
  url: string
  /** 只在这条渠道明确适合某一边时填；排序把匹配的那条提前，没填的保持原顺序。 */
  preferredRegion?: 'cn' | 'global'
}

/**
 * 平台用稳定 id，不用翻译过的字。
 *
 * 判据不能建立在文案上：`platform === '安卓'` 这种写法在界面翻成日文之后永远为假
 * （这是 `device-online.ts` 那边踩过的同一个坑，见 App 的 `directChannelKind`）。
 */
export type DownloadPlatform = 'android' | 'apple' | 'harmony'

/**
 * 「下载 APP」弹窗里的渠道，按平台分组；空组由 `downloadChannels` 过滤掉。
 *
 * 分组留着是有用的：以后要加回苹果 / 鸿蒙渠道时，直接补组、不用改渲染。
 */
export const DOWNLOAD_CHANNELS: { platform: DownloadPlatform; channels: DownloadChannel[] }[] = [
  {
    platform: 'android',
    channels: [
      {
        name: 'GitHub',
        hintKey: 'panel.links.overseasRecommended',
        // fork 自己的发布产物：打 tag 时把 ai-hub-android.apk 挂到 Releases 上即可。
        url: 'https://github.com/awerdx520/dsh-mobile-plugin/releases/latest/download/ai-hub-android.apk',
        preferredRegion: 'global',
      },
    ],
  },
]

/**
 * 按界面语言排渠道，并丢掉没有渠道的平台组。
 *
 * 2026-12-06：fork 与上游是两个发布主体 —— 上游那套分发平台 / App Store / TestFlight /
 * 鸿蒙邀请指向的都是别人家的产物，留在面板上等于替上游导流，所以只剩本仓库的安卓包。
 * 想加回官方渠道就在这里补一条，分组与排序会自动跟上；空组不会渲染成一个空标题。
 */
export function downloadChannels(language: string): typeof DOWNLOAD_CHANNELS {
  const preferred: DownloadChannel['preferredRegion'] = language === 'zh-Hans' || language === 'zh-Hant' ? 'cn' : 'global'
  return DOWNLOAD_CHANNELS
    .filter((group) => group.channels.length > 0)
    .map((group) => ({
      ...group,
      channels: [...group.channels].sort((a, b) => Number(b.preferredRegion === preferred) - Number(a.preferredRegion === preferred)),
    }))
}
