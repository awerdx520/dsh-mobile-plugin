// 用途：桌面端入口与诊断反馈；打开配置页失败附带稳定原因码，不外发原始错误和访问凭据。
// 2026-11-24：两种诊断页都把「完整重启 DSH」摆第一条；打开失败的那一屏补上版本/来源/激活时间/shellChanged。
// 2026-11-24：就地反馈附件补 plugin_source / activated_at / shell_changed，便于判断装完没重启。
// 2026-11-25：会话状态在 DSH 0.2.3 拆成独立服务，绿点同步改为同时兼容独立服务与普通属性两种宿主。
// 2026-11-27：保活的那扇弹窗收起时摘掉 role / aria-modal，免得官方快捷键一直以为有模态框挡着。
// 2026-12-07：网络卡的局域网端口框回填配置口（requestedPort），不再被未监听时的 0 顶掉，也不再重复提交同一个号。
/**
 * 移动端插件提供电脑插件页面目录；标准页面保留宿主上下文并支持直接导航。
 * 聊天嵌入服务合并顶部栏显示声明，随提供方与消费方生命周期释放。
 * 入口不看到达来源：本机、局域网、公网、反代后面都能直接进管理页。
 *
 * 五件事：桌面侧边栏的展开态与「读过了」报给宿主；手机端的已读回执应用回桌面绿点；
 * 设置里那一项「移动端」直接就是配置页（配对二维码、地址、网络与中转、设备、侧边栏入口）；
 * 在侧边栏最底下那一行挂一颗图标，点开只读状态页——手机（已绑定设备、连接地址）与电脑
 * （本机控制的远程电脑、被授权控制本机的电脑）的信息都在同一页；
 * 聊天嵌入页里按目标打开会话、守住它不被网页端启动时那次「恢复上次会话」顶掉，换目标则在
 * 页面里切过去、不重新加载。方向是单向的（桌面 → 宿主 → 手机），手机上的折叠只存在 App
 * 本地，不写回。
 *
 * 设置卡上另有这颗侧边栏入口的显示开关：默认显示，选择写进插件配置；同一页里图标当场
 * 收起或回来，不必等下一次状态轮询。
 *
 * 本文件不经任何构建（package.json 直接收录 lib 下的 .js），所以不能写 JSX，统一用
 * `React.createElement` 的别名 `h`；客户端插件按约定写成惰性工厂，定时器与页签在物化时才起。
 *
 * 诊断 / 状态页 / 远程电脑共用那一扇弹窗外壳：打开时复位 display（复用已收起的 keep 窗）、
 * 把焦点移入并锁背景滚动，收起时还原；compact 整页窗另在外壳层放一颗固定关闭角标。侧边栏
 * 那颗入口图标的轮询不再拿到地址就停，改为低频刷新并在页面重新可见时补一次。
 */

window.__ModuleLoader__.load({
  // 必须与 package.json 的 name 一致：宿主按模块名校验注册 id，改名时两处一起改。
  id: 'dsh-mobile-plugin-thomas',
  factory(require) {
    const {
      createElement: h,
      Fragment,
      useCallback,
      useEffect,
      useRef,
      useState,
    } = require('react');

    /* ── 样式 ──────────────────────────────────────────────────────────────
     * 用 DSH 的设计 token，跟随明暗主题；前缀 `dshm_` 避免与别的插件撞名。
     * 照抄 @deepseek-ai/dsh-client-ui-settings-plugins 的注入方式：同一
     * data-plugin-css 只注入一次，bundle 被重复物化也不会堆出第二份 <style>。
     *
     * 这一半有三样东西：设置里那一张薄卡、侧边栏那一颗图标（点它等于点那张卡上的按钮），
     * 以及打不开时那张诊断弹窗。界面本体在网页版里，那边自带一套样式。
     */
    const STYLE_ID = 'dsh-mobile-plugin/footer-icon.css';
    const CSS = `
.dshm_footAction{flex:none;width:28px;height:28px;margin:0 2px;padding:0;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;text-decoration:none}
.dshm_footAction:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dshm_footAction:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
.dshm_footAction[aria-disabled="true"]{opacity:.45;cursor:default}
.dshm_footAction[aria-disabled="true"]:hover{background:transparent;color:var(--dsw-alias-label-secondary)}
.dshm_footActionRail{width:36px;height:36px;margin:2px 0;border-radius:var(--dsw-radius-md)}
/* 侧边栏入口图标单独圈在一个细边框方框里，与设置那一行其余按钮隔开。
   进组后撤掉单颗自己的外边距，否则间距会翻倍、还会把边框撑松。 */
.dshm_footerGroup{flex:none;display:inline-flex;align-items:center;gap:2px;padding:1px 2px;border:1px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-md)}
.dshm_footerGroup .dshm_footAction{margin:0}
/* 宿主那一半没装载时：整颗转红，右上角那颗红点显出来（data-dshm-alert 是它的记号）。
   悬停不换回普通颜色——告警态跟着鼠标变浅等于这一颗在说谎。 */
.dshm_footAction[data-dshm-alert],.dshm_footAction[data-dshm-alert]:hover{color:var(--dsw-alias-state-error-primary)}
/* 中间那一档：确实有问题、但还没到「插件坏了」的程度（中转断着、旁挂进程没在跑、
   配了手机却一直没连上）。琥珀色 + 同一颗点，图形与尺寸一样不动。 */
.dshm_footAction[data-dshm-warn],.dshm_footAction[data-dshm-warn]:hover{color:var(--dsw-alias-state-warn-primary)}
/* 需要重启 DSH 才能把这次更新的外壳部分用上：那颗入口临时变成「提醒」按钮，
   方框里只剩这颗，点它弹一扇说明窗。重启后自动变回来。 */
.dshm_footerGroup[data-dshm-restart] .dshm_footAction:not([data-dshm-restart-icon]){display:none}
.dshm_alertDot{display:none}
.dshm_footAction[data-dshm-alert] .dshm_alertDot,.dshm_footAction[data-dshm-warn] .dshm_alertDot{display:inline}
.dshm_overlay{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:clamp(8px,3vh,20px);background:rgba(0,0,0,.42)}
.dshm_dialog{box-sizing:border-box;width:100%;max-width:min(560px,100%);max-height:min(82vh,calc(100vh - 16px));overflow:auto;display:flex;flex-direction:column;gap:10px;padding:18px 20px;border-radius:var(--dsw-radius-xl);border:.5px solid var(--dsw-alias-settings-card-stroke);background:var(--dsw-alias-settings-card-fill);color:var(--dsw-alias-label-primary);box-shadow:0 12px 40px rgba(0,0,0,.28)}
/* 内容窗（嵌一整页）：宽高都自适应——最宽 1040、再宽跟着视口收；高取视口的 88%，
   矮屏上让出遮罩留白。旧版写死 82vh + 1040px，小窗口和大屏都不合适。
   顶部留白收到 6px：窗口按钮已经搬进页面顶栏，外壳这层只留一圈薄边。 */
.dshm_dialogWide{max-width:min(1040px,100%);height:min(88vh,900px);max-height:calc(100vh - 16px);overflow:hidden;padding:6px;gap:0}
/* 空的说明行不占位：只有在浏览器被拦这类真要说话时才撑开一行。 */
.dshm_dialogNote:empty{display:none}
.dshm_dialogWide .dshm_frameWrap{flex:1;min-height:0;display:flex;position:relative}
.dshm_frame{flex:1;min-height:0;width:100%;border:0;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1)}
/* 加载提示由内嵌页就绪回执撤掉，不能只凭 iframe load。 */
.dshm_frameTip{position:absolute;inset:auto 0 0;margin:0;padding:8px 10px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
/* 版面竖向排列的那一列（外壳里没法内嵌时用它摆读数）。 */
.dshm_dialogColumn{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:10px}
.dshm_dialogTitle{margin:0;font-size:16px;font-weight:600;line-height:24px}
.dshm_dialogHeading{margin:2px 0 0;font-size:12px;font-weight:600;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dshm_dialogLead{margin:0;font-size:13px;line-height:20px}
.dshm_dialogNote{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dshm_facts{margin:0;display:flex;flex-direction:column;gap:6px}
.dshm_fact{display:flex;gap:10px;align-items:baseline;font-size:12px;line-height:18px}
.dshm_factKey{flex:none;min-width:84px;color:var(--dsw-alias-label-tertiary)}
.dshm_factValue{margin:0;min-width:0;word-break:break-all}
.dshm_factMono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px}
.dshm_steps{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:4px;font-size:12px;line-height:18px}
.dshm_dialogActions{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;margin-top:2px}
/* 整页嵌入窗的外壳关闭角标：页面顶栏出不来（加载失败）时也能收起这一窗。 */
.dshm_shellClose{position:absolute;top:10px;right:10px;z-index:1;width:32px;height:32px;padding:0;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-settings-card-fill);color:var(--dsw-alias-label-primary);font-size:18px;line-height:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer}
.dshm_shellClose:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dshm_shellClose:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
.dshm_root{display:flex;flex-direction:column;gap:14px;width:100%;max-width:760px;color:var(--dsw-alias-label-primary)}
.dshm_card{border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill);display:flex;flex-direction:column;gap:10px;padding:14px 16px}
.dshm_heading{font-size:18px;font-weight:600;margin:0}
.dshm_headingRow{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.dshm_tip{position:relative;display:inline-flex}
.dshm_tipBubble{display:none;position:absolute;top:calc(100% + 8px);right:0;width:280px;padding:10px 12px;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-settings-card-fill);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;box-shadow:0 6px 20px rgba(0,0,0,.12);z-index:20}
.dshm_tip:hover .dshm_tipBubble{display:block}
.dshm_subTitle{margin:6px 0 0;font-size:12px;font-weight:600;opacity:.62;letter-spacing:.02em}
.dshm_cardTitle{font-size:14px;font-weight:600;line-height:20px;margin:0}
.dshm_actions{display:flex;flex-wrap:wrap;gap:8px}
.dshm_note{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dshm_hint{margin:0;padding-left:10px;border-left:2px solid var(--dsw-alias-border-l2);font-size:12px;line-height:19px;color:var(--dsw-alias-label-tertiary)}
.dshm_error{margin:0;border-radius:var(--dsw-radius-md);background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;padding:8px 10px}
.dshm_btn{border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer;font:inherit;font-size:13px;line-height:18px;padding:5px 12px;display:inline-flex;align-items:center;gap:6px;text-decoration:none}
.dshm_btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14));color:var(--dsw-alias-label-primary)}
.dshm_btn:disabled{cursor:default;opacity:.45}
.dshm_btnPrimary{background:var(--dsw-alias-state-business-primary);border-color:transparent;color:var(--dsw-alias-bg-layer-1)}
.dshm_btnPrimary:hover:not(:disabled){background:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-bg-layer-1);filter:brightness(1.08)}
.dshm_actionsGap{margin-top:12px}
/* 侧边栏图标开关：沿用卡片里的字号与描边，不开第二种控件语言。 */
.dshm_iconRow{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:13px;line-height:20px}
.dshm_iconSwitch{border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font:inherit;font-size:12px;line-height:18px;min-width:48px;padding:3px 10px}
.dshm_iconSwitch[aria-checked="true"]{background:var(--dsw-alias-state-business-primary);border-color:transparent;color:var(--dsw-alias-bg-layer-1)}
.dshm_iconSwitch:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14))}
.dshm_cardHead .dshm_btn{flex:none}
.dshm_pair{display:flex;flex-wrap:wrap;gap:16px;align-items:center}
.dshm_qrBox{width:220px;height:220px;display:flex;align-items:center;justify-content:center;border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1);padding:8px;box-sizing:border-box}
.dshm_qrSvg{width:100%;height:100%}
.dshm_qrSvg svg{width:100%;height:100%}
.dshm_pairSide{display:flex;flex-direction:column;gap:8px;min-width:220px;flex:1}
.dshm_chkRow{display:flex;flex-wrap:wrap;gap:10px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dshm_chkRow label{display:inline-flex;align-items:center;gap:4px}
.dshm_field{display:flex;flex-direction:column;gap:4px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dshm_fieldWide{flex:1 1 100%;min-width:280px}
.dshm_fieldLabel{display:flex;align-items:center;gap:6px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dshm_input{border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:18px;padding:5px 8px}
.dshm_grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px}
.dshm_mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;min-height:110px;resize:vertical}
.dshm_key{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);word-break:break-all;flex:1;min-width:0}
.dshm_group{display:flex;flex-direction:column;gap:10px;padding-top:12px;margin-top:12px;border-top:1px solid var(--dsw-alias-settings-card-stroke)}
.dshm_group > .dshm_subTitle{margin:0}
.dshm_group:first-of-type{padding-top:0;margin-top:0;border-top:0}
.dshm_switchRow{display:flex;flex-wrap:wrap;align-items:center;gap:6px 20px}
.dshm_cardHead{display:flex;align-items:center;justify-content:space-between;gap:12px}
.dshm_subHead{display:flex;align-items:center;justify-content:space-between;gap:10px}
.dshm_switchBlock{display:flex;flex-direction:column;gap:4px}
.dshm_headField{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary);flex:none}
.dshm_headSelect{width:auto;min-width:110px;padding:3px 6px;border:1px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:12px;cursor:pointer}
.dshm_nameRow{display:flex;align-items:flex-end;gap:8px;margin:6px 0 10px}
.dshm_nameRow .dshm_field{flex:1;margin:0}
.dshm_addrRow{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:12px;line-height:18px}
.dshm_addrRow code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;word-break:break-all;color:var(--dsw-alias-label-secondary)}
.dshm_addrRow code.dshm_copy{cursor:pointer;border-radius:var(--dsw-radius-sm);padding:1px 4px;margin:-1px -4px;transition:background .12s ease,color .12s ease}
.dshm_addrRow code.dshm_copy:hover{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}
.dshm_addrRow code.dshm_copy:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.dshm_copied{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.dshm_addrRow.dshm_addrCopy{display:grid;grid-template-columns:140px minmax(0,1fr) 56px;gap:16px;padding-right:8px}
.dshm_addrRow.dshm_addrCopy code{padding-right:8px}
.dshm_addrRow.dshm_addrCopy code{text-align:left;justify-self:start;min-width:0}
.dshm_devRow{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:13px;line-height:20px}
.dshm_devMain{min-width:0;flex:1 1 auto}
.dshm_actions .dshm_headSelect{flex:none}
.dshm_devMeta{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
`;
    if (typeof document !== 'undefined' && document.querySelector(`style[data-plugin-css="${STYLE_ID}"]`) === null) {
      const tag = document.createElement('style');
      tag.dataset.pluginCss = STYLE_ID;
      tag.textContent = CSS;
      document.head.appendChild(tag);
    }

    /* ── 一：控制面调用 ─────────────────────────────────────────────────────
     * 全部走同源 fetch，天然满足宿主的 `localOnly` 守卫（拒绝 cross-site、要求
     * Origin 与 Host 同源）——设置页与宿主同源，正是它被设计成的样子。
     *
     * 地址一律是**文档相对**的：宿主给 index 注入了 `<base href="./">`，把它挂在
     * 子路径下（反向代理 `/dsh/` 之类）时请求才会跟着前缀走。DSH 自己的客户端也是
     * 这么写的（`PATH.slice(1)`）。站点根绝对地址在那种部署下会打到根路径并 404。
     */
    const RELAY = 'api/relay';

    /** 错误正文有三种形状：字符串、{code,message}、{ok:false,error}。这里拍平成一句话。 */
    function errorText(body, status) {
      const raw = body && typeof body === 'object' ? body.error : body;
      if (typeof raw === 'string' && raw) return raw;
      if (raw && typeof raw === 'object') {
        const message = typeof raw.message === 'string' ? raw.message : '';
        const code = typeof raw.code === 'string' ? raw.code : '';
        if (message && code) return `${code}: ${message}`;
        if (message) return message;
        if (code) return code;
      }
      return `HTTP ${status}`;
    }

    /**
     * 控制面调用。`path` 既接受 `/xxx` 这样的短路径，也接受已经带 `/api/relay` 的全路径，
     * 几种都折成文档相对地址。
     *
     * 必须两种都认：绿点那两条同步传进来的本来就是全路径，无条件拼前缀会发到
     * `/api/relay/api/relay/...` 这个不存在的地址，而调用方的 catch 会把它静静吞掉。
     */
    function controlUrl(path) {
      const raw = String(path);
      if (raw.startsWith('/api/') || raw.startsWith('api/')) return raw.replace(/^\//, '');
      return `${RELAY}${raw.startsWith('/') ? raw : `/${raw}`}`;
    }

    async function call(path, init) {
      const url = controlUrl(path);
      let response;
      try {
        response = await fetch(url, {
          credentials: 'same-origin',
          ...(init || {}),
        });
      } catch (error) {
        const failed = new Error(String((error && error.message) || error));
        failed.code = 'network-request-failed';
        throw failed;
      }
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        const error = new Error(errorText(body, response.status));
        error.status = response.status;
        const code = body && body.error && typeof body.error === 'object' ? body.error.code : '';
        error.code = typeof code === 'string' && /^[A-Za-z][A-Za-z0-9._-]{0,79}$/.test(code) ? code : `http-${response.status}`;
        throw error;
      }
      return body;
    }

    const postJson = (path, payload) => call(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload || {}),
    });

    /* ── 就地反馈：不经过 AI 工具，直接 POST 公开接口 ──────────────────────────
     * 诊断窗里点一颗按钮就能交。只带插件自己拿得到的诊断文本；不读任意本地文件、
     * 不读密钥、不读会话内容。没配对手机也能交：device_id 用本机持久随机 id，
     * 受影响手机的字段留空，source 固定 plugin，绝不伪造安卓 / iOS / extension。
     */
    const FEEDBACK_URL = 'https://app.wnluo.com/api/sdk/feedback';
    const FEEDBACK_DEVICE_ID_KEY = 'dsh-mobile-plugin.feedback.deviceId';
    const FEEDBACK_TIMEOUT_MS = 30000;
    const feedbackSubmissionIds = new Map();

    function feedbackRandomId() {
      const webCrypto = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
      if (webCrypto && typeof webCrypto.randomUUID === 'function') return webCrypto.randomUUID();
      return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
    }

    function feedbackDeviceId() {
      try {
        const saved = localStorage.getItem(FEEDBACK_DEVICE_ID_KEY);
        if (saved) return saved;
        const id = feedbackRandomId();
        localStorage.setItem(FEEDBACK_DEVICE_ID_KEY, id);
        return id;
      } catch {
        return feedbackRandomId();
      }
    }

    /** 同一条反馈重试复用同一个 submission_id。 */
    function feedbackSubmissionIdOf(text) {
      if (!feedbackSubmissionIds.has(text)) feedbackSubmissionIds.set(text, feedbackRandomId());
      return feedbackSubmissionIds.get(text);
    }

    /**
     * 就地反馈附件的诊断文本：只放插件自己认得的固定字段。原始错误串、面板地址与 UA
     * 只留在「复制诊断信息」那份给人看的全文里，不随附件出门。
     */
    function feedbackDiagnosisText({ version, stage, code, scope, error_code, source, activatedAt, shellChanged }) {
      return [
        'dsh-mobile-plugin feedback',
        `source=plugin`,
        `component_id=dsh-mobile-plugin`,
        `component_version=${version || ''}`,
        `stage=${stage || ''}`,
        `code=${code === undefined || code === null ? '' : String(code)}`,
        `scope=${scope || ''}`,
        ...(error_code ? [`error_code=${error_code}`] : []),
        ...(source ? [`plugin_source=${source}`] : []),
        ...(activatedAt ? [`activated_at=${activatedAt}`] : []),
        ...(shellChanged ? [`shell_changed=${shellChanged}`] : []),
      ].join('\n');
    }

    async function submitIssueFeedback({ summary, diagnosis, version, context }) {
      const submissionId = feedbackSubmissionIdOf(summary);
      const form = new FormData();
      for (const key of ['package_id', 'platform', 'version_name', 'build_number', 'model', 'system_version', 'channel']) {
        form.append(key, '');
      }
      form.append('device_id', feedbackDeviceId());
      form.append('content', summary);
      form.append('product_slug', 'dsh-mobile');
      form.append('source', 'plugin');
      form.append('component_id', 'dsh-mobile-plugin');
      form.append('component_version', version || '');
      form.append('submission_id', submissionId);
      form.append('context', JSON.stringify({
        source: 'plugin',
        product_slug: 'dsh-mobile',
        component_id: 'dsh-mobile-plugin',
        component_version: version || '',
        device_source: 'install',
        submit_kind: 'diagnosis',
        files: { name: 'diagnosis.txt', type: 'text/plain' },
        ...(context || {}),
      }));
      form.append('files', new Blob([diagnosis || ''], { type: 'text/plain' }), 'diagnosis.txt');

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FEEDBACK_TIMEOUT_MS);
      try {
        const response = await fetch(FEEDBACK_URL, { method: 'POST', body: form, signal: controller.signal });
        let body = null;
        try { body = await response.json(); } catch { body = null; }
        if (!response.ok) throw new Error((body && body.error) || `HTTP ${response.status}`);
        const threadKey = body && body.data && body.data.thread_key;
        if (!threadKey) throw new Error('反馈接口没有返回线程编号');
        // 成功后清掉这条的 id：下一次同文案提交是新反馈，不能被服务端当成重试返回旧回执。
        // 失败时保留，重试仍沿用同一个 id；在途的重复点击此前已取到同一个号，不受影响。
        feedbackSubmissionIds.delete(summary);
        return { threadKey, submissionId };
      } catch (error) {
        if (error && error.name === 'AbortError') throw new Error('反馈提交超时，网络可能不通');
        throw error;
      } finally {
        clearTimeout(timer);
      }
    }

    /* ── 三：侧边栏未读绿点的双向同步 ───────────────────────────────────────
     * 两端的绿点是两份互不相干的状态：
     *   - 手机端 = 宿主按设备维度维护的完成提醒（lib/mobile/completion.js），
     *     由 `POST /api/mobile/v1/session/read` 清掉；
     *   - 桌面端 = 渲染进程内存里的 `UiSession.completionUnread`，既不落盘也不过服务端。
     * 两边各缺一块，所以两个方向都要这一半补。
     *
     * 两条同步都依赖桌面端的服务（uiSession / sessions），拿不到就整条不启动：注册了
     * 也只是空转的定时器。服务可能比我们晚就位，所以每个 tick 现取一次。
     */
    /** 轮询间隔：与展开态同步同频。绿点晚 2s 灭掉无感，但没必要更勤。 */
    const READ_SYNC_INTERVAL_MS = 2000;
    /** 一次上报最多带多少条，与宿主 lib/routes/control-plane.js 的上限一致。 */
    const MAX_READ_IDS = 200;
    const READ_RECEIPT_ENDPOINT = '/api/relay/read-receipt';
    const DESKTOP_READ_ENDPOINT = '/api/relay/desktop-read';
    /** 自检上报的出口与间隔：只为可观测性存在，不做任何状态变更。 */
    const CLIENT_HALF_ENDPOINT = '/api/relay/client-half';
    const CLIENT_HALF_REPORT_MS = 10000;
    /**
     * 宿主半边的自检口（由**外壳**注册，实现挂了它也还在）。
     *
     * 实现装载失败时整张 `/api/relay/*` 都 404，而「它为什么没起来」只有外壳答得出来
     * （它自己活得好好的是刻意的故障边界）。诊断弹窗靠这两条把原因、版本、后台重试
     * 如实摆出来，并提供「重新装载」——那是唯一不必重启整个 DSH 的出路。
     */
    const HOST_HALF_ENDPOINT = '/api/relay/host-half';
    const HOST_HALF_RELOAD_ENDPOINT = '/api/relay/host-half/reload';

    /**
     * 把 sessionStatus 的快照摊成 [id, status] 列表。
     *
     * 快照是 Map，但这里不用 `instanceof Map` / 迭代协议：插件客户端半边在测试里会被
     * 塞进一个跨 realm 的假快照，`instanceof` 会跨 realm 判假。`forEach` 是鸭子类型，
     * 两种 realm 都认。
     */
    function statusEntries(snapshot) {
      const out = [];
      if (!snapshot) return out;
      if (typeof snapshot.forEach === 'function') {
        snapshot.forEach((value, key) => {
          out.push([key, value]);
        });
        return out;
      }
      if (typeof snapshot === 'object') {
        for (const key of Object.keys(snapshot)) out.push([key, snapshot[key]]);
      }
      return out;
    }

    /**
     * 取桌面端的会话状态表，兼容 DSH 0.2.2 / 0.2.3 两种形状。
     *
     * 0.2.3 把 `sessionStatus` 从 `uiSession` 的普通属性拆成独立服务
     * `uiSession.sessionStatus`，并用 Cordis 的 traceable 代理把属性读取改道到该服务；
     * 官方要求消费方在 inject 里声明这个子服务名，否则属性读取被门禁拒绝。但本包还要
     * 支持 0.2.2 —— 那一代没有这个独立服务，把它写进 inject 会让整条 effect 因依赖
     * 永不满足而不再启动（绿点同步彻底失效）。
     *
     * 所以用 `reflect.get(name, false)` 直取服务：它是 Cordis 自带的「按服务名读取、
     * 不受 inject 门禁约束」入口，两代都在。有独立服务时拿到它；0.2.2 没有该服务、
     * 返回 undefined，再退回普通属性读取。每次 scan 都现取，服务晚到也能自愈。
     * 只用于读快照，不注册、不持有，因此不绕开任何生命周期——注入的仍是 uiSession 本身。
     */
    function readSessionStatusStore(scope, uiSession) {
      if (scope && typeof scope.reflect?.get === 'function') {
        try {
          const service = scope.reflect.get('uiSession.sessionStatus', false);
          if (service && typeof service.getSnapshot === 'function') return service;
        } catch {
          // 老宿主没有这个服务名：落到下面的普通属性。
        }
      }
      return uiSession && uiSession.sessionStatus;
    }

    /**
     * 方向一：桌面端读过了 → 告诉宿主，手机端侧栏灭灯。
     *
     * 三种情形算「桌面读过了」，每种只报一次：看见它从未读里掉出去、此刻正开在主视图里
     * （`retainedBy.mainView > 0`）、或本次页面里它变过且现在不是未读。
     *
     * 首帧一条都不报：页面刚加载时 `sessionStatus` 里全是 `completionUnread: false`，
     * 照单全收会把手机上真未读的全灭掉。所以要求 `updatedAt > 页面打开时刻`。
     */
    function startDesktopReadSync(ctx) {
      withClientServices(ctx, ['uiSession'], 'uiSession', 'mobile-plugin: 桌面端已读上报', (scope, isDisposed) => {
        /** 页面打开的时刻：只有这之后动过的会话才敢当成「看见过」。 */
        const openedAt = Date.now();
        let sending = false;
        /** 已经替它报过「读过」的会话；变回未读 / 运行中就摘掉。 */
        const reported = new Set();
        /** 本次页面里见过它处于未读的（普通的「点开」边沿就靠这个）。 */
        const everUnread = new Set();
        /** 待上报的会话 id；POST 失败就留着下一轮再发。 */
        const pending = new Set();

        /** 会话清单里每行的 `updatedAt` / `retainedBy`（拿不到就是空表，方向一退化成边沿判定）。 */
        const retainedRows = () => {
          try {
            const list = currentSessions && currentSessions.list;
            const snapshot = list && typeof list.getSnapshot === 'function' ? list.getSnapshot() : null;
            return (snapshot && snapshot.byId) || {};
          } catch {
            return {};
          }
        };

        const flush = async () => {
          if (sending || !pending.size) return;
          const ids = [];
          for (const id of pending) {
            ids.push(id);
            if (ids.length >= MAX_READ_IDS) break;
          }
          sending = true;
          try {
            await postJson(DESKTOP_READ_ENDPOINT, { sessionIds: ids });
            for (const id of ids) pending.delete(id);
          } catch {
            // 宿主没起来 / 页面正在重载：下一轮再试。
          } finally {
            sending = false;
          }
        };

        const scan = () => {
          if (isDisposed()) return;
          const uiSession = scope.uiSession;
          const store = readSessionStatusStore(scope, uiSession);
          if (!store || typeof store.getSnapshot !== 'function') return;
          let snapshot = null;
          try {
            snapshot = store.getSnapshot();
          } catch {
            return;
          }
          const rows = retainedRows();
          for (const [id, status] of statusEntries(snapshot)) {
            const unread = !!(status && status.completionUnread === true);
            const running = !!(status && status.running === true);
            // 未读 = 还没读；运行中 = 这一轮的结局还没出来。两者都不是「读过了」。
            if (unread || running) {
              if (unread) everUnread.add(id);
              reported.delete(id);
              continue;
            }
            if (reported.has(id)) continue;
            const row = rows[id];
            const open = !!(row && Number(row.retainedBy && row.retainedBy.mainView) > 0);
            const changedWhileOpen = !!(row && typeof row.updatedAt === 'number' && row.updatedAt > openedAt);
            // 既没看见它掉出未读、也没见它这次变过、更没开着：多半只是页面刚加载，
            // 全是不带未读标记的空快照。一个都不许报。
            if (!everUnread.has(id) && !open && !changedWhileOpen) continue;
            reported.add(id);
            pending.add(id);
          }
          if (pending.size) void flush();
        };

        scan();
        const timer = setInterval(scan, READ_SYNC_INTERVAL_MS);
        return () => clearInterval(timer);
      });
    }

    /**
     * 拿到桌面客户端的两个服务：`uiSession`（未读绿点的真源 + 每会话运行态）与
     * `sessions`（会话清单 + `retain`）。
     *
     * 必须用 `ctx.inject([...], child => …)`，不能用 `ctx.get(name)`：`ctx.get` 是绕过注入
     * 直接取，在客户端运行时里取不到这两个服务，两条绿点同步会一条都不跑。拿不到就一个
     * 定时器都不起，由自检上报把「到底看见了什么」说给宿主听。
     */
    /**
     * 客户端半边的自检状态：只给自检上报用（谁注入了、谁没注入）。
     * 放在这一层的原地变量：两条同步各占一格，拿不到服务时宿主能一眼看出来是**哪一条**
     * 没起来，而不是只看到「两边都没动静」。
     */
    const halfState = { uiSession: false, sessions: false, lastError: '' };

    function withClientServices(ctx, names, flagKey, label, run) {
      if (!ctx || typeof ctx.inject !== 'function') {
        halfState.lastError = 'ctx.inject 不可用';
        return;
      }
      try {
        ctx.inject(names, (scope) => {
          halfState[flagKey] = true;
          scope.effect(() => {
            let disposed = false;
            const stop = run(scope, () => disposed);
            return () => {
              disposed = true;
              if (typeof stop === 'function') stop();
            };
          }, label);
        });
      } catch (error) {
        halfState.lastError = `注入 ${names.join('+')} 失败：${String((error && error.message) || error).slice(0, 100)}`;
      }
    }

    /**
     * 把 sessions 服务抓进一个可变引用，供方向一判断「正开着」与「这次变过」。
     * 它缺席时少这一路增强（方向一仍有边沿与主视图两条判据），宿主侧自检里
     * `sessions` 那一格正是 false，排查时能一眼看出是服务没拿到。
     */
    let currentSessions = null;
    function captureSessions(ctx) {
      withClientServices(ctx, ['sessions'], 'sessions', 'mobile-plugin: 会话清单服务', (scope) => {
        currentSessions = scope.sessions;
        return () => { currentSessions = null; };
      });
    }

    /**
     * 方向二：手机上读过了 → 在桌面页面里就地清掉绿点。
     *
     * 拉宿主那份 `sessionId → readAt` 台账，对水位前进过的会话做一次瞬时
     * `sessions.retain(id, { source: 'mainView' })` + 同 tick `release()`：`retain` 会同步
     * 抬 `retainedBy.mainView`，桌面自己的 `reconcileStatus()` 因此摘掉绿点，而 release
     * 把引用数降回 0 也不会把它加回来。同一个 tick 内完成，React 还没重渲染，看不到抖动。
     *
     * 还要跟 `updatedAt` 比一次：台账不记「读完之后又跑完了一轮」，重新打开页面时会把
     * 旧回执重新应用，灭掉本该亮的绿点。最后活动时间晚于已读水位就跳过。
     */
    function startReadReceiptSync(ctx) {
      withClientServices(ctx, ['sessions'], 'sessions', 'mobile-plugin: 已读回执应用', (scope, isDisposed) => {
        /** sessionId → 已经应用过的最大 readAt（只在本页存活期间有效）。 */
        const applied = new Map();

        const tick = async () => {
          if (isDisposed()) return;
          const sessions = scope.sessions;
          if (!sessions || typeof sessions.retain !== 'function') return;
          let payload = null;
          try {
            payload = await call(READ_RECEIPT_ENDPOINT);
          } catch {
            return;
          }
          if (isDisposed()) return;
          const receipt = payload && payload.receipt;
          const readAt = receipt && receipt.readAt;
          if (!readAt || typeof readAt !== 'object') return;
          let rows = {};
          try {
            const list = sessions.list;
            const snapshot = list && typeof list.getSnapshot === 'function' ? list.getSnapshot() : null;
            rows = (snapshot && snapshot.byId) || {};
          } catch {
            rows = {};
          }
          for (const id of Object.keys(readAt)) {
            const at = readAt[id];
            if (typeof at !== 'number' || !Number.isFinite(at)) continue;
            if (at <= (applied.get(id) || 0)) continue;
            const row = rows[id];
            const updatedAt = row && typeof row.updatedAt === 'number' ? row.updatedAt : 0;
            // 读完之后这一轮才跑完：回执已经过期，绿点该亮着。
            if (updatedAt > at) {
              applied.set(id, at);
              continue;
            }
            // 先把游标推进再动作：retain 对未知会话会抛错（会话可能已被删除），
            // 那是一次性失败，重试没有意义，不该让整份台账卡在它身上。
            applied.set(id, at);
            try {
              const reference = sessions.retain(id, { source: 'mainView' });
              if (reference && typeof reference.release === 'function') reference.release();
            } catch {
              // 未知/已删除的会话：跳过。
            }
          }
        };

        void tick();
        const timer = setInterval(() => {
          void tick();
        }, READ_SYNC_INTERVAL_MS);
        return () => clearInterval(timer);
      });
    }

    /* ── 文案 ──────────────────────────────────────────────────────────── */
    const NS = 'settings.mobileRelay';
    const DICT = {
      zh: {
        pluginPages: '电脑插件',
        pluginPagesEmpty: '这台电脑暂时没有可打开的插件页面。',
        pluginPagesHint: '这里打开电脑上的插件界面，不要求插件专门适配 App。',
        pluginPageMissing: '这个页面已经不可用，请返回列表重试。',
        nav: '远程控制',
        heading: '远程控制',
        pairTitle: '配对手机',
        pairHint: '用手机扫这枚二维码完成配对；下面的勾选决定码里带哪些地址。',
        pairWaiting: '等待手机扫码',
        pairPaired: '已配对',
        pairRefresh: '刷新二维码',
        pairFailed: '二维码加载失败',
        includeRelay: '中转',
        includeLan: '局域网',
        includeDirect: '直连',
        includeIpv6: 'IPv6',
        includeTcp: 'TCP',
        includeNone: '至少勾选一项地址',
        addrTitle: '连接地址',
        addrRelay: '中转地址',
        addrPanel: '面板地址',
        addrReport: '控制面上报地址',
        controlUrlLabel: '总控地址',
        controlUrlPlaceholder: 'https://地址目录.example.com',
        controlUrlHint: '留空则使用环境变量 DSH_CONTROL_URL；填了即按这个地址上报。',
        copy: '复制',
        copied: '已复制',
        copyFailed: '复制失败',
        netTitle: '网络',
        netGroupLan: '局域网直连',
        netGroupDirect: '直连地址',
        netGroupRelay: '中转',
        netRelayLabel: '中转地址',
        netPortLabel: '局域网监听端口',
        netSave: '保存',
        netSaved: '已保存',
        netSaveFailed: '保存失败',
        netRunning: '运行中',
        netStopped: '未运行',
        netLanEnabled: '开启局域网直连',
        netLanPortFixed: '固定局域网端口',
        netIngress: '备用回环端口',
        netIngressAuto: '自动（留空即可）',
        directHint: '手机绕过中转、直接连这台电脑时用的地址；留空表示不启用。',
        directIpv4: '公网 IPv4 地址',
        directIpv6: '公网 IPv6 地址',
        directTcp: 'TCP 转发地址',
        directFrpc: 'frpc 路径',
        directCloudflared: 'cloudflared 路径',
        directAuto: '留空自动探测',
        directPreferred: '首选局域网地址',
        advName: '设备名称',
        advPairing: '允许配对',
        advIpFamily: '出站协议族',
        advIpAuto: '自动',
        advIpv4First: '优先 IPv4',
        advIpv4Only: '仅 IPv4',
        advReport: '向总控上报状态',
        remoteControl: '远程控制',
        remoteOn: '开启',
        remoteOff: '关闭',
        pairAllowHint: '开启后手机才能扫码配对；关闭后不再接受新设备。',
        remoteHint: '关闭后手机和别的电脑都不能控制本机，配对信息保留；手机用上面的配对码连接，电脑用下面的绑定信息。',
        advReportHint: '插件启动时、每 30 秒检测到地址变化时、保存配置后会向总控上报一次加密信封；地址没变不重复发。',
        advSecret: '注册密钥',
        advSecretHint: '留空表示不修改',
        advSave: '保存',
        advSaved: '已保存',
        advSaveFailed: '保存失败',
        frpTitle: 'FRP 穿透',
        frpLoad: '载入当前配置',
        frpStop: '停止',
        frpPlaceholder: '粘贴服务商提供的 frpc 配置（TOML 或 JSON）',
        frpHint: '配置只在本机落盘，不经过总控。',
        frpLoaded: '已载入当前配置',
        frpSaved: '已启动',
        frpFailed: 'FRP 操作失败',
        frpUnavailable: '这台宿主没有接入 frpc',
        frpStart: '启动',
        frpDisable: '停用',
        cfTitle: 'Cloudflare 隧道',
        cfQuick: '快速隧道',
        cfStateLabel: '状态',
        cfQuickHint: '不用账号，生成 trycloudflare.com 临时地址。它和下面的命名隧道可以同时运行；上报时优先用命名隧道的固定域名。',
        cfQuickStart: '启用',
        cfQuickStop: '停用',
        cfQuickFailed: '快速隧道操作失败',
        cfNamed: '命名隧道（自己的域名）',
        cfNamedHint: '令牌只落本机 0600 文件，不进状态、日志与二维码。',
        cfMode: '接入方式',
        cfModeToken: '已有隧道令牌',
        cfModeApi: '用 API Token 代建',
        cfToken: '隧道令牌',
        cfApiToken: 'API Token',
        cfHostname: '访问域名',
        cfAccount: 'Account ID',
        cfZone: 'Zone ID',
        cfLocalPort: '本地端口（0=默认）',
        cfConnect: '连接',
        cfDisconnect: '断开',
        cfRemove: '删除隧道',
        cfRemoveConfirm: '再点一次确认删除（不可恢复）',
        cfConfigured: '已配置',
        cfFailed: 'Cloudflare 操作失败',
        cfUnavailable: '这台宿主没有接入 Cloudflare',
        cfStarting: '正在启动',
        cfRetrying: '正在重试',
        cfWaitingPort: '等待端口就绪',
        p2pTitle: '点对点直连',
        p2pHint: '电脑与手机之间直接打通，不走中转；打不通时会退回直连或中转。',
        p2pStateLabel: '状态',
        p2pEnable: '启用',
        p2pDisable: '停用',
        p2pPublicKey: '电脑公钥',
        p2pCandidates: '打洞候选',
        p2pNoCandidates: '暂无候选地址',
        p2pDetail: '详情',
        p2pPath: '路径',
        p2pPathDirect: '直连',
        p2pPathFailed: '未打通',
        p2pPathPunching: '打洞中',
        p2pPathWaiting: '等手机',
        p2pPathUnknown: '未知',
        p2pUnavailable: '这台宿主没有接入点对点能力',
        p2pDisabled: '已关闭',
        p2pReady: '已打通',
        p2pPunching: '打洞中',
        p2pWaiting: '等待手机',
        p2pFailed: '未打通',
        tailcatTitle: '手机直连隧道',
        tailcatHint: '手机与电脑组成一条直连隧道（WireGuard）；关掉就是停掉整条通道，其他线路不受影响。',
        tailcatStateLabel: '状态',
        tailcatEnable: '启用',
        tailcatDisable: '停用',
        tailcatUnavailable: '这台宿主没有接入直连隧道',
        tailcatReady: '已就绪',
        tailcatStarting: '启动中',
        tailcatDisabled: '已关闭',
        tailcatError: '出错',
        tailcatAddress: '隧道地址',
        tailcatNoAddress: '暂无地址',
        tailcatPaired: '已配对',
        tailcatNoClients: '还没有手机加入',
        tailcatRevoke: '移出',
        devTitle: '已配对设备',
        devEmpty: '还没有配对过手机',
        devRevoke: '解绑',
        devRevoking: '正在解绑…',
        devRevokeFailed: '解绑失败',
        iconsTitle: '侧边栏图标',
        iconsHint: '在桌面侧边栏底部显示状态入口；手机和电脑的信息都在同一个页面里。',
        iconPhone: '状态图标',
        iconShown: '显示',
        iconHidden: '隐藏',
        iconSaveFailed: '保存图标设置失败',
        restartNoticeButton: '有新版本，需要重启 DSH 生效',
        restartNoticeTitle: '更新已就绪，需要重启一次 DSH',
        restartNoticeBody: '这次更新的实现部分已经生效；其中外壳那部分要重启一次 DSH 才能用上。你正在进行的对话不会因此丢失，可以挑方便的时候再重启。',
        restartNoticeHint: '重启方式：把 DSH 完整退出（不是只关窗口）再打开一次。',
        restartNoticeClose: '知道了',
        panelMissing: '宿主还没给出页面地址，稍后再打开这一页试试。',
        loadFailed: '读取宿主状态失败',
        footerOpen: '查看远程控制状态',
        footerPending: '网页地址还没就绪',
        footerNoDevice: '还没配对过手机',
        footerDeviceCount: '{count} 台设备',
        footerDeviceSeen: '{count} 台设备 · {ago}连过',
        footerTunnelBad: '中转没有连上',
        footerSidecarBad: '旁挂进程报错',
        footerAgoNow: '刚刚',
        footerAgoMinutes: '{count} 分钟前',
        footerAgoHours: '{count} 小时前',
        footerAgoDays: '{count} 天前',
        footerLoadMissing: '插件宿主侧没有加载：把 DSH 完整退出再打开一次；还不行就在插件市场重装一遍插件。',
        consoleTitle: '移动端插件控制台',
        statusTitle: '远程控制状态',
        rcAdd: '添加电脑',
        rcAdding: '正在添加…',
        rcAddOk: '已添加，可以在下面打开。',
        rcOutbound: '控制别人',
        rcOutboundHint: '粘贴另一台电脑生成的绑定信息，添加后可在下面打开它的桌面。',
        rcInbound: '被别的设备控制',
        rcMinted: '本机绑定信息',
        rcAuthorized: '可控制本机的电脑',
        rcAuthorizedEmpty: '还没有别的电脑被授权控制本机。',
        rcBadUrl: '宿主返回的地址不可信，已取消打开。',
        rcDevices: '已绑定的电脑',
        rcDone: '已更新。',
        rcEmpty: '还没有绑定其他电脑。把另一台电脑生成的绑定信息粘贴到上面即可。',
        rcAttached: '窗口已打开',
        rcRemaining: '剩 {minutes} 分钟',
        rcExpiringSoon: '还剩 {minutes} 分钟，点「续期」延长。',
        rcExpiredHint: '已到期，重新打开即可。',
        rcSameNameHint: '同名是不同设备的授权，撤销正在用的那条会断开连接。',
        rcChannelAuto: '自动选路',
        rcChannelLan: '局域网',
        rcChannelDirect: '直连',
        rcChannelIpv6: 'IPv6',
        rcChannelRelay: '自建中转',
        rcChannelTcp: 'TCP 直连',
        rcChannelTailcat: 'Tailcat',
        rcChannelP2p: 'P2P',
        rcChannelCloudflare: 'Cloudflare',
        rcFailed: '远程电脑操作失败',
        remoteModeTitle: '这台电脑正在被远程控制',
        remoteModeSummary: '当前页面是通过远程控制打开的。配对、网络、隧道、设备这些配置只允许在被控端本机修改，所以这里不显示配置项。',
        remoteModeWhy: '不是加载失败：控制面按设计拒绝经隧道转发的请求（local_only），防止控制端从远处改掉被控端的安全设置。',
        remoteInfoTitle: '远程控制信息',
        remoteInfoSummary: '这一页经远程控制打开，控制面只允许被控端本机访问，所以这里不提供配置。',
        remoteInfoFacts: '当前远程控制',
        remoteInfoSteps: '接下来可以',
        remoteInfoComputer: '远程电脑',
        remoteInfoMode: '页面来源',
        remoteInfoModeValue: '远程控制窗口（经隧道转发）',
        remoteInfoPlatform: '控制端平台',
        remoteInfoUnknown: '未命名',
        remoteInfoStepConfig: '要改配对、网络或隧道配置：在被控端那台电脑上打开 DSH 设置，本页不做配置。',
        remoteInfoStepIme: '输入法不跟焦点（WSLg / Wayland 常见）：点「在独立窗口打开」，独立窗口里输入法、粘贴与快捷键都正常。',
        remoteInfoStepLinux: '独立窗口仍打不出中文：在启动浏览器的环境里设置 GTK_IM_MODULE=fcitx、QT_IM_MODULE=fcitx、XMODIFIERS=@im=fcitx，然后重启浏览器。',
        remoteInfoNote: '远程窗口用完可以直接关掉，被控端不受影响。',
        remoteInfoOpenWindow: '在独立窗口打开',
        remoteInfoReload: '重新加载',
        remoteInfoClose: '关闭',
        remoteInfoPopupBlocked: '浏览器拦住了新窗口。允许本站弹窗后再点一次。',
        rcInvite: '绑定信息',
        rcInvitePlaceholder: '粘贴绑定信息（dshcomputer://…）',
        rcMint: '生成绑定信息',
        rcMintFailed: '宿主没有返回绑定信息。',
        rcMintHint: '口令一次性有效，发给另一台电脑即可让它控制本机。',
        rcMinting: '正在生成…',
        rcOpen: '打开',
        rcOpening: '正在打开…',
        rcRemove: '删除',
        rcRemoveConfirm: '确认删除',
        rcRenew: '续期',
        rcRevoke: '撤销',
        rcRevokeConfirm: '确认撤销',
        rcStateConnected: '已连接',
        rcStateConnecting: '连接中',
        rcStateExpired: '已过期',
        rcStateIdle: '未连接',
        rcStateOffline: '离线',
        rcStateRevoked: '已撤销',
        rcStop: '停止',
        rcTitle: '远程控制',
        consolePopupBlocked: '浏览器拦掉了新窗口，允许本站弹出窗口后再点一次。',
        consoleLoading: '正在载入控制台…',
        consoleFrameless: '控制台未能完成加载，请关闭后重新点图标，也可以在浏览器里打开。',
        statusLoading: '正在载入状态…',
        statusFrameless: '状态页未能完成加载，请关闭后重新点图标，也可以在浏览器里打开。',
        diagTitleLoad: '打不开移动端配置页',
        diagTitleOpen: '打开配置页面失败',
        diagChecking: '正在读取宿主状态…',
        diagBusy: '正在重读状态…',
        diagHeadingFacts: '诊断读数（可直接复制发给维护者）',
        diagHeadingSteps: '你可以自己先试这几步',
        diagClose: '关闭',
        diagRetry: '重新读取状态',
        diagReload: '重新装载插件',
        diagReloadBusy: '正在让宿主重新装载…',
        diagReloadOk: '重新装载成功，控制面已经回来了。',
        diagReloadFailed: '重新装载没成：',
        diagCopy: '复制诊断信息',
        diagCopied: '诊断信息已复制，可以直接发给维护者。',
        diagCopyFailed: '复制失败：请手动选中上面的读数再复制。',
        diagOpenPanel: '打开配置页面',
        diagSummaryLoadMissing: '插件宿主侧没有加载：DSH 外壳在跑，插件本体没装起来（最常见的原因是装完没重启）。',
        diagSummaryUnreachable: '宿主没有回应状态查询，这一版插件可能还没带自检口。',
        diagSummaryNoError: '宿主自检说没报错，控制面路由却不在：多半是同一份 DSH 里跑着两份插件。',
        diagSummaryLoadFailed: '读取宿主状态失败。',
        diagSummaryOpenFailed: '打开配置页面失败，所以没有跳转。',
        diagPopupBlocked: '浏览器拦掉了这个新窗口。允许本站打开弹窗后再点一次图标。',
        diagSummaryRestored: '状态已经读到了，可以再点一次图标。',
        diagStepRestart: '把 DSH 完整退出（不是只关窗口）再打开一次——装完插件没重启是最常见的原因。',
        diagStepReinstall: '还不行就在插件市场把这个插件重装一遍，装完再完整重启一次 DSH。',
        diagStepRetrying: '宿主还在后台自己重试，等几分钟再点一次图标，不必重装。',
        diagStepDuplicate: '确认没装两份（市场一份、本地目录一份）：页面会连到装不上的那一份。',
        diagStepProxy: '如果 DSH 挂在反向代理的子路径下（如 /dsh/），确认代理保留了 Host、Origin 与 X-Forwarded-Proto。',
        diagStepRetryOpen: '先点「重新读取状态」再试一次；刚重启过的 DSH 头几秒常常还没就绪。',
        diagFactReturned: '宿主返回',
        diagFactStatus: 'HTTP 状态',
        diagFactSelfcheck: '宿主自检',
        diagFactUnavailable: '没有回应（这一版可能还没带它）',
        diagFactPlugin: '插件版本',
        diagFactSource: '来源',
        diagFactActivated: '装载时刻',
        diagFactRetry: '后台重试',
        diagFactOnDisk: '盘上版本',
        diagFactShell: '外壳已改',
        diagFactReason: '宿主侧原因',
        diagFactPanelUrl: '面板地址',
        diagFactScope: '地址类别',
      },
      en: {
        pluginPages: 'Computer plugins',
        pluginPagesEmpty: 'This computer has no plugin pages available to open.',
        pluginPagesHint: 'Open computer plugin interfaces here, including plugins without App adaptation.',
        pluginPageMissing: 'This page is no longer available. Return to the list and try again.',
        nav: 'Remote control',
        heading: 'Remote control',
        pairTitle: 'Pair your phone',
        pairHint: 'Scan this code to pair; the checkboxes decide which addresses the code carries.',
        pairWaiting: 'Waiting for the phone to scan',
        pairPaired: 'Paired',
        pairRefresh: 'Refresh the code',
        pairFailed: 'Could not load the QR code',
        includeRelay: 'Relay',
        includeLan: 'LAN',
        includeDirect: 'Direct',
        includeIpv6: 'IPv6',
        includeTcp: 'TCP',
        includeNone: 'Pick at least one address',
        addrTitle: 'Addresses',
        addrRelay: 'Relay',
        addrPanel: 'Panel',
        addrReport: 'Control report',
        controlUrlLabel: 'Control server',
        controlUrlPlaceholder: 'https://your-directory.example.com',
        controlUrlHint: 'Empty = use the DSH_CONTROL_URL env var; when set, this address is used.',
        copy: 'Copy',
        copied: 'Copied',
        copyFailed: 'Copy failed',
        netTitle: 'Network',
        netGroupLan: 'LAN direct',
        netGroupDirect: 'Direct addresses',
        netGroupRelay: 'Relay',
        netRelayLabel: 'Relay URL',
        netPortLabel: 'LAN listen port',
        netSave: 'Save',
        netSaved: 'Saved',
        netSaveFailed: 'Could not save',
        netRunning: 'running',
        netStopped: 'not running',
        netLanEnabled: 'Enable LAN direct',
        netLanPortFixed: 'Fix LAN port',
        netIngress: 'Fallback loopback port',
        netIngressAuto: 'Auto (leave empty)',
        directHint: 'Addresses phones can use without the relay; leave blank to disable.',
        directIpv4: 'Public IPv4',
        directIpv6: 'Public IPv6',
        directTcp: 'TCP forwarding address',
        directFrpc: 'frpc path',
        directCloudflared: 'cloudflared path',
        directAuto: 'Leave empty to auto-detect',
        directPreferred: 'Preferred LAN address',
        advName: 'Device name',
        advPairing: 'Allow pairing',
        advIpFamily: 'Outbound family',
        advIpAuto: 'Auto',
        advIpv4First: 'Prefer IPv4',
        advIpv4Only: 'IPv4 only',
        advReport: 'Report status to control',
        remoteControl: 'Remote control',
        remoteOn: 'On',
        remoteOff: 'Off',
        pairAllowHint: 'Phones can pair only while this is on; turning it off stops new devices.',
        remoteHint: 'Turning this off stops phones and other computers from controlling this machine; phones use the pairing code above, computers use the pairing info below. Pairings are kept.',
        advReportHint: 'An encrypted envelope is reported on startup, when an address change is detected every 30 s, and right after saving config; unchanged addresses are not re-sent.',
        advSecret: 'Register secret',
        advSecretHint: 'Leave empty to keep unchanged',
        advSave: 'Save',
        advSaved: 'Saved',
        advSaveFailed: 'Save failed',
        frpTitle: 'FRP tunnel',
        frpLoad: 'Load current config',
        frpStop: 'Stop',
        frpPlaceholder: 'Paste the frpc config from your provider (TOML or JSON)',
        frpHint: 'The config stays on this machine; it never goes through the control server.',
        frpLoaded: 'Loaded current config',
        frpSaved: 'Started',
        frpFailed: 'FRP action failed',
        frpUnavailable: 'This host has no frpc support',
        frpStart: 'Start',
        frpDisable: 'Stop',
        cfTitle: 'Cloudflare tunnels',
        cfQuick: 'Quick tunnel',
        cfStateLabel: 'Status',
        cfQuickHint: 'No account needed; gives a temporary trycloudflare.com address. It can run alongside the named tunnel below; reports prefer the named hostname.',
        cfQuickStart: 'Start quick tunnel',
        cfQuickStop: 'Stop quick tunnel',
        cfQuickFailed: 'Quick tunnel action failed',
        cfNamed: 'Named tunnel (your domain)',
        cfNamedHint: 'Tokens are stored only in a 0600 file on this machine — never in status, logs, or the QR code.',
        cfMode: 'Mode',
        cfModeToken: 'Use a tunnel token',
        cfModeApi: 'Create via API token',
        cfToken: 'Tunnel token',
        cfApiToken: 'API token',
        cfHostname: 'Hostname',
        cfAccount: 'Account ID',
        cfZone: 'Zone ID',
        cfLocalPort: 'Local port (0 = default)',
        cfConnect: 'Connect',
        cfDisconnect: 'Disconnect',
        cfRemove: 'Delete tunnel',
        cfRemoveConfirm: 'Click again to confirm delete (irreversible)',
        cfConfigured: 'Configured',
        cfFailed: 'Cloudflare action failed',
        cfUnavailable: 'This host has no Cloudflare support',
        cfStarting: 'Starting',
        cfRetrying: 'Retrying',
        cfWaitingPort: 'Waiting for the port',
        p2pTitle: 'Peer-to-peer direct',
        p2pHint: 'Computer and phone punch through directly instead of using the relay; if it fails, the relay or direct line is used.',
        p2pStateLabel: 'State',
        p2pEnable: 'Enable',
        p2pDisable: 'Disable',
        p2pPublicKey: 'Computer public key',
        p2pCandidates: 'Hole punching candidates',
        p2pNoCandidates: 'No candidates yet',
        p2pDetail: 'Detail',
        p2pPath: 'Path',
        p2pPathDirect: 'Direct',
        p2pPathFailed: 'Not connected',
        p2pPathPunching: 'Hole punching',
        p2pPathWaiting: 'Waiting for phone',
        p2pPathUnknown: 'Unknown',
        p2pUnavailable: 'This host has no peer-to-peer capability',
        p2pDisabled: 'Disabled',
        p2pReady: 'Connected',
        p2pPunching: 'Punching through',
        p2pWaiting: 'Waiting for phone',
        p2pFailed: 'Not connected',
        tailcatTitle: 'Phone direct tunnel',
        tailcatHint: 'A direct WireGuard tunnel between phone and computer; turning it off stops the whole channel, other lines are unaffected.',
        tailcatStateLabel: 'State',
        tailcatEnable: 'Enable',
        tailcatDisable: 'Disable',
        tailcatUnavailable: 'This host has no direct tunnel',
        tailcatReady: 'Ready',
        tailcatStarting: 'Starting',
        tailcatDisabled: 'Disabled',
        tailcatError: 'Error',
        tailcatAddress: 'Tunnel address',
        tailcatNoAddress: 'No address yet',
        tailcatPaired: 'Paired',
        tailcatNoClients: 'No phones joined yet',
        tailcatRevoke: 'Remove',
        devTitle: 'Paired devices',
        devEmpty: 'No phone paired yet',
        devRevoke: 'Revoke',
        devRevoking: 'Revoking…',
        devRevokeFailed: 'Could not revoke',
        iconsTitle: 'Sidebar icon',
        iconsHint: 'Show the status entry at the bottom of the desktop sidebar; phone and computer details share one page.',
        iconPhone: 'Status icon',
        iconShown: 'Shown',
        iconHidden: 'Hidden',
        iconSaveFailed: 'Could not save icon settings',
        restartNoticeButton: 'Update installed — restart DSH to finish',
        restartNoticeTitle: 'Update ready — restart DSH once',
        restartNoticeBody: 'The implementation part of this update is already live; the shell part needs one DSH restart to take effect. Your running conversations are safe — restart whenever it suits you.',
        restartNoticeHint: 'To restart: quit DSH completely (not just the window) and open it again.',
        restartNoticeClose: 'Got it',
        panelMissing: 'The host has not reported a page address yet — reopen this item in a moment.',
        loadFailed: 'Failed to read host status',
        footerOpen: 'View remote control status',
        footerPending: 'The page address is not ready yet',
        footerNoDevice: 'No phone paired yet',
        footerDeviceCount: '{count} devices',
        footerDeviceSeen: '{count} devices · last seen {ago}',
        footerTunnelBad: 'Relay is not connected',
        footerSidecarBad: 'The sidecar reports an error',
        footerAgoNow: 'just now',
        footerAgoMinutes: '{count} min ago',
        footerAgoHours: '{count} h ago',
        footerAgoDays: '{count} d ago',
        footerLoadMissing: 'The plugin host half is not loaded: quit and reopen DSH; if that does not help, reinstall the plugin from the market.',
        consoleTitle: 'Mobile plugin console',
        statusTitle: 'Remote control status',
        rcAdd: 'Add computer',
        rcAdding: 'Adding…',
        rcAddOk: 'Added. You can open it below.',
        rcAuthorized: 'Computers allowed to control this one',
        rcAuthorizedEmpty: 'No other computer is authorized to control this one yet.',
        rcBadUrl: 'The host returned an untrusted address; open cancelled.',
        rcOutbound: 'Control other computers',
        rcOutboundHint: 'Paste pairing info from another computer, then open its desktop below.',
        rcInbound: 'Controlled by other devices',
        rcMinted: 'Pairing info for this computer',
        rcDevices: 'Bound computers',
        rcDone: 'Updated.',
        rcEmpty: 'No other computer bound yet. Paste the pairing info from that computer above.',
        rcAttached: 'Window open',
        rcRemaining: '{minutes} min left',
        rcExpiringSoon: '{minutes} min left — renew to extend.',
        rcExpiredHint: 'Expired — open it again.',
        rcSameNameHint: 'Duplicate names are separate devices; revoking the one in use disconnects it.',
        rcChannelAuto: 'Auto',
        rcChannelLan: 'LAN',
        rcChannelDirect: 'Direct',
        rcChannelIpv6: 'IPv6',
        rcChannelRelay: 'Self-hosted relay',
        rcChannelTcp: 'TCP direct',
        rcChannelTailcat: 'Tailcat',
        rcChannelP2p: 'P2P',
        rcChannelCloudflare: 'Cloudflare',
        rcFailed: 'Remote computer action failed',
        remoteModeTitle: 'This computer is being controlled remotely',
        remoteModeSummary: 'This page was opened through remote control. Pairing, network, tunnel and device settings can only be changed on the controlled computer itself, so no settings are shown here.',
        remoteModeWhy: 'This is not a load failure: by design the control plane refuses requests forwarded through the tunnel (local_only) so a controller cannot change the controlled computer’s security settings from afar.',
        remoteInfoTitle: 'Remote control information',
        remoteInfoSummary: 'This page was opened through remote control. The control plane only allows local access, so configuration is not available here.',
        remoteInfoFacts: 'Current remote control',
        remoteInfoSteps: 'What you can do',
        remoteInfoComputer: 'Remote computer',
        remoteInfoMode: 'Page origin',
        remoteInfoModeValue: 'Remote control window (forwarded through the tunnel)',
        remoteInfoPlatform: 'Controller platform',
        remoteInfoUnknown: 'Unnamed',
        remoteInfoStepConfig: 'To change pairing, network or tunnel settings, open DSH settings on the controlled computer; this page does not configure them.',
        remoteInfoStepIme: 'Input methods may not follow focus (common under WSLg / Wayland): choose “Open in a window” — typing, paste and shortcuts work in a standalone window.',
        remoteInfoStepLinux: 'If a standalone window still cannot type Chinese: set GTK_IM_MODULE=fcitx, QT_IM_MODULE=fcitx and XMODIFIERS=@im=fcitx in the environment that launches the browser, then restart it.',
        remoteInfoNote: 'Closing the remote window is safe; the controlled computer keeps running.',
        remoteInfoOpenWindow: 'Open in a window',
        remoteInfoReload: 'Reload',
        remoteInfoClose: 'Close',
        remoteInfoPopupBlocked: 'The browser blocked the new window. Allow pop-ups for this site and try again.',
        rcInvite: 'Pairing info',
        rcInvitePlaceholder: 'Paste pairing info (dshcomputer://…)',
        rcMint: 'Generate pairing info',
        rcMintFailed: 'The host did not return pairing info.',
        rcMintHint: 'One-time string — paste it on another computer to let it control this one.',
        rcMinting: 'Generating…',
        rcOpen: 'Open',
        rcOpening: 'Opening…',
        rcRemove: 'Remove',
        rcRemoveConfirm: 'Confirm removal',
        rcRenew: 'Renew',
        rcRevoke: 'Revoke',
        rcRevokeConfirm: 'Confirm revoke',
        rcStateConnected: 'Connected',
        rcStateConnecting: 'Connecting',
        rcStateExpired: 'Expired',
        rcStateIdle: 'Not connected',
        rcStateOffline: 'Offline',
        rcStateRevoked: 'Revoked',
        rcStop: 'Stop',
        rcTitle: 'Remote control',

        consolePopupBlocked: 'The browser blocked the new window — allow pop-ups for this site and press again.',
        consoleLoading: 'Loading the console…',
        consoleFrameless: 'The console could not finish loading. Close this pane and press the icon again, or open it in a browser.',
        statusLoading: 'Loading status…',
        statusFrameless: 'The status page could not finish loading. Close this pane and press the icon again, or open it in a browser.',
        diagTitleLoad: 'Cannot open the mobile configuration page',
        diagTitleOpen: 'Could not open the configuration page',
        diagChecking: 'Reading host status…',
        diagBusy: 'Reading host status again…',
        diagHeadingFacts: 'Diagnostics (copy and send these to the maintainer)',
        diagHeadingSteps: 'Things you can check yourself',
        diagClose: 'Close',
        diagRetry: 'Read status again',
        diagReload: 'Reload the plugin',
        diagReloadBusy: 'Asking the host to reload…',
        diagReloadOk: 'Reloaded — the control plane is back.',
        diagReloadFailed: 'Reload failed: ',
        diagCopy: 'Copy diagnostics',
        diagCopied: 'Diagnostics copied — you can send them to the maintainer.',
        diagCopyFailed: 'Copy failed: select the readings above and copy them manually.',
        diagOpenPanel: 'Open the configuration page',
        diagSummaryLoadMissing: 'The plugin host half is not loaded: the DSH shell runs, the plugin itself does not (usually because DSH was not restarted after installing).',
        diagSummaryUnreachable: 'The host did not answer the status query; this plugin build may not ship the self-check route yet.',
        diagSummaryNoError: 'The host self-check reports no error, yet the control-plane routes are missing: most likely two copies of the plugin in one DSH.',
        diagSummaryLoadFailed: 'Reading the host status failed.',
        diagSummaryOpenFailed: 'Could not open the configuration page, so nothing was opened.',
        diagPopupBlocked: 'The browser blocked the new window. Allow pop-ups for this site, then press the icon again.',
        diagSummaryRestored: 'Status is readable again — try the icon once more.',
        diagStepRestart: 'Quit DSH completely (not just the window) and open it again — not restarting after installing is the most common cause.',
        diagStepReinstall: 'If that does not help, reinstall the plugin from the market, then restart DSH completely.',
        diagStepRetrying: 'The host is still retrying on its own; wait a few minutes and press the icon again — no need to reinstall.',
        diagStepDuplicate: 'Make sure only one copy is installed (market copy plus a local directory copy): the page connects to the one that failed to load.',
        diagStepProxy: 'If DSH sits under a reverse-proxy subpath (e.g. /dsh/), make sure the proxy keeps Host, Origin and X-Forwarded-Proto.',
        diagStepRetryOpen: 'Press "Read status again" and retry; a DSH that just restarted often needs a few seconds.',
        diagFactReturned: 'Host returned',
        diagFactStatus: 'HTTP status',
        diagFactSelfcheck: 'Host self-check',
        diagFactUnavailable: 'no answer (this build may not ship it)',
        diagFactPlugin: 'Plugin version',
        diagFactSource: 'Source',
        diagFactActivated: 'Activated at',
        diagFactRetry: 'Background retries',
        diagFactOnDisk: 'On disk',
        diagFactShell: 'Shell changed',
        diagFactReason: 'Host-side reason',
        diagFactPanelUrl: 'Panel URL',
        diagFactScope: 'Address class',
      },
    };

    /**
     * 就地反馈另挂一份小字典：原 `DICT` 的键集被守卫逐条钉死，新增动作不再往里挤。
     * 中英各一份，与原字典同口径（locale 服务按命名空间注册 / 取词）。
     */
    const FEEDBACK_NS = 'settings.mobileRelay.feedback';
    const FEEDBACK_DICT = {
      zh: {
        send: '发送此问题',
        sending: '正在提交…',
        receipt: '已提交，反馈编号 {key}。请复制编号留档；这条先留在本机，不会写进 App 的反馈列表。',
        failed: '发送失败：{error}',
        copyKey: '复制编号',
        copied: '编号已复制。',
        copyFailed: '复制失败，请手动选中编号复制。',
      },
      en: {
        send: 'Send this issue',
        sending: 'Submitting…',
        receipt: 'Submitted. Feedback key {key}. Copy it for your records; this stays local first and is not written into the in-app feedback list.',
        failed: 'Could not send: {error}',
        copyKey: 'Copy key',
        copied: 'Key copied.',
        copyFailed: 'Copy failed; select the key and copy it manually.',
      },
    };

    /* ── 侧边栏图标选择（同一页共享） ────────────────────────────────────────
     * 设置卡和那颗图标各自物化，谁先谁后不定；选择放在这一份闭包里，开关一拨当场生效，
     * 不必等下一轮 20 秒的 /status。状态先到者写入；用户拨过之后，在途的旧状态不再覆盖
     * 他的选择（否则图标会先消失、再自己回来）。写盘失败时回滚并通知同一页的订阅者。
     */
    let footerIcons = { phone: true };
    let footerIconsTouched = false;
    const footerIconWatchers = new Set();
    function setFooterIcons(next) {
      footerIcons = next;
      for (const watch of footerIconWatchers) watch(next);
    }
    function adoptFooterIcons(view) {
      if (footerIconsTouched || !view) return;
      const next = { phone: view.desktopPhoneIcon !== false };
      if (footerIcons.phone === next.phone) return;
      setFooterIcons(next);
    }
    function watchFooterIcons(watch) {
      watch(footerIcons);
      footerIconWatchers.add(watch);
      return () => { footerIconWatchers.delete(watch); };
    }

    /* ── 诊断弹窗 ──────────────────────────────────────────────────────────
     * 点这颗图标打不开配置页、或者开窗口失败时，不能只让用户「点了没反应」。
     *
     * 这一屏刻意做成**能自己动手的自查**，而不是一句报错：
     *   - 先把「谁说了什么」摆出来（宿主返回的原文 + 外壳自检那份快照）；
     *   - 再给一串用户自己就能做的检查与修复（重启、重装、确认没装两份、反代前缀）；
     *   - 能一键解决的直接给按钮（重新装载实现、重读状态、地址就绪时打开面板）；
     *   - 最后给「复制诊断信息」：一段 ASCII 记号，贴给维护者就能对着日志查，
     *     不必让人先截图、再问、再等回复。
     *
     * 纯 DOM：客户端半边不经构建，用不了 react 的 portal。所有文字一律走 `textContent`
     * —— 宿主原话里可能有尖括号，拼 HTML 就是把别人的报错当代码执行。
     */

    /** 诊断弹窗的记号：同一页面只留一份。 */
    const DIAG_MARK = 'data-dshm-mobile-diag';

    /**
     * 造一个可以反复更新的诊断弹窗（`open(model)` 打开或就地重画，`hide()` 收起）。
     *
     * 内容由调用方按这一轮的现场拼好交进来；这里只管画与收，不做任何请求。
     */
    /**
     * 嵌在窗里的那一页对父窗口说的两句话：我还能不能继续轮询。
     *
     * **关窗必须让它真的停下来**：这一窗改成「收起不销毁」之后（见 `createDiagnosisDialog`
     * 的 `keep`），那一页仍然挂在 DOM 上，页内那几个 3 秒轮询不会自己停 —— 用户说的
     * 「关掉窗口就恢复正常」正是靠这一条维持的。iframe 跨源还好、跨源也被挡，所以这里按
     * 同源 `postMessage` 通知，页面那边听不到就照常按 `document.hidden` 判。
     */
    const PANEL_VISIBILITY = 'dsh-mobile-plugin:panel-visibility';
    const PANEL_STATE = 'dsh-mobile-plugin:panel-state';
    /** 内嵌页请外面那层窗做事：在浏览器里打开 / 关闭。按钮画在页面里，动作落在这里。 */
    const PANEL_ACTION = 'dsh-mobile-plugin:panel-action';
    const PANEL_LOAD_TIMEOUT_MS = 20000;

    /** 通知嵌着的那一页：现在看得见 / 看不见。拿不到窗口就静默跳过。 */
    function tellFrame(overlay, visible) {
      try {
        const frame = overlay && typeof overlay.querySelector === 'function'
          ? overlay.querySelector('iframe')
          : null;
        const win = frame && frame.contentWindow;
        if (!win || typeof win.postMessage !== 'function') return;
        win.postMessage({ type: PANEL_VISIBILITY, visible: Boolean(visible) }, '*');
      } catch {
        // 跨源（理论上不该发生：这一窗嵌的就是同源面板页）—— 页面自己按 document.hidden 判。
      }
    }

    function createDiagnosisDialog(doc) {
      let overlay = null;
      /** 底下那一句说明（复制结果就地改它，不重画整窗）。 */
      let noteEl = null;
      let escapeListener = null;
      let stopFrame = () => {};
      /**
       * 打开时把焦点移进这一窗、锁住背景滚动（并让背景 inert）；收起时原样还原。
       * 弹窗是 modal：不锁的话滚轮会把背后页面带着滚，Tab 也会跑到背景里。
       */
      let chromePrev = null;
      const focusablesOf = (root) => {
        if (!root || typeof root.querySelectorAll !== 'function') return [];
        try {
          return Array.from(root.querySelectorAll(
            'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),iframe,[tabindex]:not([tabindex="-1"])',
          ));
        } catch {
          return [];
        }
      };
      const trapTab = (event) => {
        if (!event || event.key !== 'Tab') return;
        const list = focusablesOf(overlay);
        if (list.length === 0) { if (typeof event.preventDefault === 'function') event.preventDefault(); return; }
        const active = doc.activeElement;
        const inside = overlay && typeof overlay.contains === 'function' ? overlay.contains(active) : false;
        if (event.shiftKey && (active === list[0] || !inside)) {
          if (typeof event.preventDefault === 'function') event.preventDefault();
          try { list[list.length - 1].focus(); } catch { /* ignore */ }
        } else if (!event.shiftKey && (active === list[list.length - 1] || !inside)) {
          if (typeof event.preventDefault === 'function') event.preventDefault();
          try { list[0].focus(); } catch { /* ignore */ }
        }
      };
      const applyChrome = () => {
        const body = doc.body;
        const first = !chromePrev;
        if (first) {
          chromePrev = {
            focus: doc.activeElement || null,
            overflow: body && body.style ? body.style.overflow : '',
            inert: [],
          };
          // 背景 inert：挡掉 Tab / 指针落到遮罩后的页面上。不支持 inert 的老环境就只靠焦点陷阱。
          if (body) {
            for (const child of Array.from(body.children || [])) {
              // 不要 inert 另一扇已打开的弹窗（它自己有壳），只 inert 背景页面。
              if (child === overlay || ('getAttribute' in child && child.getAttribute(DIAG_MARK) !== null)) continue;
              if (!('inert' in child)) continue;
              try { child.inert = true; chromePrev.inert.push(child); } catch { /* ignore */ }
            }
          }
        }
        if (body && body.style) body.style.overflow = 'hidden';
        if (overlay && typeof overlay.addEventListener === 'function' && !overlay.__dshmTrap) {
          overlay.addEventListener('keydown', trapTab);
          overlay.__dshmTrap = true;
        }
        // 只在第一次打开时移入焦点：之后的重画（render 就地更新）不许把用户手上的焦点抢回来。
        if (!first) return;
        const list = focusablesOf(overlay);
        const target = list[0] || overlay;
        if (target === overlay && typeof overlay.setAttribute === 'function') overlay.setAttribute('tabindex', '-1');
        try { if (typeof target.focus === 'function') target.focus(); } catch { /* 无焦点环境 */ }
      };
      const releaseChrome = () => {
        if (!chromePrev) return;
        const prev = chromePrev;
        chromePrev = null;
        const body = doc.body;
        if (body && body.style) body.style.overflow = prev.overflow;
        for (const child of prev.inert || []) {
          try { child.inert = false; } catch { /* ignore */ }
        }
        try { if (prev.focus && typeof prev.focus.focus === 'function') prev.focus.focus(); } catch { /* ignore */ }
      };
      /**
       * 挂上/摘掉「这是一扇模态框」的两样身份。官方快捷键系统只按这两个属性找弹窗
       * （**不看它可不可见**），藏起来的那一窗要是留着它们，就会被当成一直挡在前面。
       */
      const markModal = (on) => {
        if (!overlay) return;
        if (on) {
          overlay.setAttribute('role', 'dialog');
          overlay.setAttribute('aria-modal', 'true');
        } else if (typeof overlay.removeAttribute === 'function') {
          overlay.removeAttribute('role');
          overlay.removeAttribute('aria-modal');
        }
      };
      const hide = () => {
        releaseChrome();
        // 只有已确认就绪的页面保活；加载中或失败的页面，下次打开必须重新请求。
        if (overlay && overlay.__dshmFrameState !== 'ready') overlay.__dshmKeep = false;
        // **`keep` 的窗只收起、不销毁**：那一页是一份 1.4MB 的单文件产物，销毁掉下次
        // 打开就得整份重新下载 + 重新挂载，实测每次多花七百来毫秒 —— 而用户点一下手机图标
        // 只是想看一眼。留着它、隐藏起来，再打开是热的（实测 866ms → 123ms）。
        // 代价是那一页还占着内存、页内轮询也还在跑，所以下面必须通知它「看不见了」，
        // 让它自己把轮询停掉 —— 否则「关掉窗口就恢复正常」这条就不成立了。
        if (overlay && overlay.__dshmKeep) {
          if (typeof overlay.style === 'object') overlay.style.display = 'none';
          // 收起来的窗要摘掉身份：它不是「在场的模态框」，只是留在 DOM 里等下次复用。
          markModal(false);
          tellFrame(overlay, false);
          // 说明那一行**不清**：下次复用这一窗时还要往上写一句「已复制」之类。
        } else if (overlay) {
          stopFrame();
          if (typeof overlay.remove === 'function' && overlay.parentElement) overlay.remove();
          // 不保留的那种收起就是彻底不留：引用一并清掉，下次是全新一窗（Esc / 遮罩也重新挂）。
          overlay = null;
        }
        if (!(overlay && overlay.__dshmKeep)) noteEl = null;
        if (escapeListener && typeof doc.removeEventListener === 'function') {
          doc.removeEventListener('keydown', escapeListener);
        }
        escapeListener = null;
      };
      const make = (tag, className, text) => {
        const element = doc.createElement(tag);
        if (className) element.className = className;
        if (text !== undefined) element.textContent = String(text);
        return element;
      };
      const open = (model) => {
        if (!doc || typeof doc.createElement !== 'function' || !doc.body) return null;
        const spec = model && typeof model === 'object' ? model : {};
        const frameSrc = spec.frame && spec.frame.src ? String(spec.frame.src) : '';
        // **同一页再开一次，直接把上一次那一窗亮出来**（见 `hide` 里的说明）：那一页还活着，
        // 重建等于把整份产物重新解析、React 重新挂载一遍。地址变了（换了页）才重建。
        if (overlay && overlay.__dshmKeep && overlay.__dshmSrc === frameSrc
          && overlay.__dshmFrameState === 'ready') {
          if (typeof overlay.style === 'object') overlay.style.display = '';
          markModal(true);
          if (spec.title) overlay.setAttribute('aria-label', spec.title);
          tellFrame(overlay, true);
          // 底下那句说明仍然按这一轮重置（`noteEl` 是上一轮那个节点，还挂着）。
          if (noteEl) noteEl.textContent = spec.note || '';
          if (typeof doc.addEventListener === 'function' && !escapeListener) {
            escapeListener = (event) => {
              if (event && (event.key === 'Escape' || event.key === 'Esc')) hide();
            };
            doc.addEventListener('keydown', escapeListener);
          }
          applyChrome();
          return overlay;
        }
        if (!overlay) {
          overlay = make('div', 'dshm_overlay');
          overlay.setAttribute(DIAG_MARK, '');
          markModal(true);
          // 点遮罩收起；卡片内部的点击不冒到遮罩上（免得点按钮被当成「点外面」）。
          overlay.addEventListener('click', (event) => {
            if (event && event.target === overlay) hide();
          });
          doc.body.appendChild(overlay);
          if (typeof doc.addEventListener === 'function') {
            escapeListener = (event) => {
              if (event && (event.key === 'Escape' || event.key === 'Esc')) hide();
            };
            doc.addEventListener('keydown', escapeListener);
          }
        }
        // 复用一个**已收起**（keep 且被 `hide` 设成 display:none）的窗时，必须显式把 display 复位。
        // 否则从控制台窗切到诊断窗会落进同一个 overlay、整窗仍是隐藏的 —— 点了没反应。
        if (typeof overlay.style === 'object') overlay.style.display = '';
        // 身份在收起时摘掉了（见 `hide`），亮出来之前挂回去。
        markModal(true);
        if (spec.title) overlay.setAttribute('aria-label', spec.title);
        // 「这一窗收起时不销毁」的记号（见 `hide`）。只有带整页 iframe 的那一窗需要它：
        // 那一页重建一次要重新解析一整份产物，而诊断窗那几行读数是现拼的，重建几乎不要钱。
        stopFrame();
        overlay.__dshmKeep = Boolean(spec.keep);
        overlay.__dshmSrc = frameSrc;
        overlay.__dshmFrameState = frameSrc ? 'loading' : '';
        // 每次重画：读数与按钮都是这一轮的现场，别留上一轮的字。
        // **`children` 是 HTMLCollection，没有 `slice()`**（假元素是数组，测试覆盖不到）；
        // 先摊成数组再边删边走。
        for (const child of Array.from(overlay.children || [])) child.remove();
        const card = spec.wide
          ? make('div', 'dshm_dialog dshm_dialogWide')
          : make('div', 'dshm_dialog');
        card.addEventListener('click', (event) => {
          if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
        });
        overlay.appendChild(card);
        // 内容窗（嵌一整页）：连标题也不画，留白收到最紧；窗口操作那两颗按钮在页面顶栏里，
        // 通过 PANEL_ACTION 消息交回外壳执行。诊断窗保持原样。
        const compact = Boolean(spec.compact && spec.frame && spec.frame.src);
        if (!compact && spec.title) card.appendChild(make('h3', 'dshm_dialogTitle', spec.title));
        if (spec.summary) card.appendChild(make('p', 'dshm_dialogLead', spec.summary));
        // 自定义内容区（入口那两块就挂在这儿）：节点由调用方造，这里只负责挂上。
        if (spec.body) card.appendChild(spec.body);
        // 内嵌一整页（控制台 / 远程电脑那一窗）：外壳里 `window.open` 不可靠，所以把页面嵌进来。
        // `src` 已经由调用方按同源地址算好（壳里是 `dsh-app://app/api/relay/panel/status`，
        // 网页里是同源 http）。
        //
        // load 只说明文档结束导航；空页、错误响应、脚本启动失败都不能算控制台就绪。
        if (spec.frame && spec.frame.src) {
          const wrap = make('div', 'dshm_frameWrap');
          const frame = doc.createElement('iframe');
          frame.className = 'dshm_frame';
          frame.setAttribute('title', spec.frame.title || spec.title || '');
          frame.setAttribute('loading', 'eager');
          const tip = make('p', 'dshm_frameTip', spec.frame.loading || '');
          const owner = overlay;
          const host = doc.defaultView || window;
          let timer = null;
          const clearTimer = () => {
            if (timer !== null) host.clearTimeout(timer);
            timer = null;
          };
          const update = (state, message) => {
            if (overlay !== owner) return;
            owner.__dshmFrameState = state;
            clearTimer();
            if (state === 'ready') {
              if (tip.parentElement) tip.remove();
              tellFrame(owner, !(owner.style && owner.style.display === 'none'));
            } else {
              tip.textContent = message || spec.frame.hint || '';
              if (!tip.parentElement) wrap.appendChild(tip);
            }
          };
          const onMessage = (event) => {
            if (!frame.contentWindow || event.source !== frame.contentWindow) return;
            const data = event.data;
            if (!data) return;
            if (data.type === PANEL_STATE) {
              if (data.state === 'ready' || data.state === 'error') update(data.state, data.message);
              return;
            }
            // 页面顶栏那两颗按钮只发动作、不碰窗本身；这里按同源 iframe 的来源校验后执行。
            if (data.type === PANEL_ACTION && typeof spec.onAction === 'function'
              && (data.action === 'open-browser' || data.action === 'close')) {
              spec.onAction(data.action);
            }
          };
          host.addEventListener('message', onMessage);
          frame.onload = () => {
            try {
              const root = frame.contentDocument && frame.contentDocument.documentElement;
              const state = root && root.getAttribute('data-dshm-panel-state');
              if (state === 'ready' || state === 'error') {
                update(state, root.getAttribute('data-dshm-panel-error'));
              }
            } catch { /* 被协议或浏览器阻断时，由超时提示与重试入口接管。 */ }
          };
          frame.onerror = () => update('error');
          timer = host.setTimeout(() => update('error'), PANEL_LOAD_TIMEOUT_MS);
          stopFrame = () => {
            clearTimer();
            host.removeEventListener('message', onMessage);
            frame.onload = null;
            frame.onerror = null;
            stopFrame = () => {};
          };
          frame.setAttribute('src', spec.frame.src);
          wrap.appendChild(frame);
          wrap.appendChild(tip);
          card.appendChild(wrap);
        }
        if (spec.facts && spec.facts.length) {
          if (spec.factsHeading) card.appendChild(make('h4', 'dshm_dialogHeading', spec.factsHeading));
          const list = make('dl', 'dshm_facts');
          for (const fact of spec.facts) {
            const row = make('div', 'dshm_fact');
            row.appendChild(make('dt', 'dshm_factKey', fact.label));
            row.appendChild(make('dd', fact.mono === false ? 'dshm_factValue' : 'dshm_factValue dshm_factMono', fact.value));
            list.appendChild(row);
          }
          card.appendChild(list);
        }
        if (spec.steps && spec.steps.length) {
          if (spec.stepsHeading) card.appendChild(make('h4', 'dshm_dialogHeading', spec.stepsHeading));
          const steps = make('ol', 'dshm_steps');
          for (const step of spec.steps) steps.appendChild(make('li', null, step));
          card.appendChild(steps);
        }
        // 说明行总挂上（`:empty` 时 CSS 不让它占位）：弹窗被拦那句就地写进来，不重画整窗。
        const note = make('p', 'dshm_dialogNote', spec.note || '');
        card.appendChild(note);
        noteEl = note;
        if (!compact) {
          const actions = make('div', 'dshm_dialogActions');
          for (const action of spec.actions || []) {
            const button = make('button', action.primary ? 'dshm_btn dshm_btnPrimary' : 'dshm_btn', action.label);
            button.setAttribute('type', 'button');
            if (action.disabled) button.disabled = true;
            button.onclick = () => { void action.onClick(); };
            actions.appendChild(button);
          }
          card.appendChild(actions);
        }
        // compact（整页嵌入）没有外壳标题栏，平时靠页面顶栏那两颗按钮收起；可一旦嵌页加载失败，
        // 页面按钮出不来，就只剩 Esc 与点边缘。这里在外壳层固定放一颗关闭角标，任何时候都能收起。
        if (compact) {
          const close = make('button', 'dshm_shellClose', '×');
          close.setAttribute('type', 'button');
          close.setAttribute('aria-label', spec.title || spec.frame.title || '关闭');
          close.onclick = () => hide();
          overlay.appendChild(close);
        }
        applyChrome();
        return overlay;
      };
      /**
       * 彻底销毁这一窗（连同嵌着的那一页）。
       *
       * `hide` 对带整页的窗是「收起、留着复用」，但**离开这一窗去浏览器**那一支不该留：
       * 用户已经不在这里看了，把那一页和一整份产物继续占着内存没有道理。
       */
      const dispose = () => {
        releaseChrome();
        stopFrame();
        if (overlay && typeof overlay.remove === 'function' && overlay.parentElement) overlay.remove();
        overlay = null;
        noteEl = null;
        if (escapeListener && typeof doc.removeEventListener === 'function') {
          doc.removeEventListener('keydown', escapeListener);
        }
        escapeListener = null;
      };
      /** 就地更新底下那一句说明（不重画整窗）。 */
      const note = (text) => {
        if (noteEl) noteEl.textContent = text === undefined ? '' : String(text);
      };
      return { open, hide, note, dispose };
    }

    /** 复制一段文字：先走剪贴板 API，不行退回 textarea + execCommand。 */
    async function copyDiagnosisText(doc, text) {
      try {
        if (typeof navigator !== 'undefined'
          && navigator.clipboard
          && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text);
          return true;
        }
      } catch {
        // 落到下面那一条：有的环境里剪贴板权限被拒。
      }
      try {
        const area = doc.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        doc.body.appendChild(area);
        if (typeof area.select === 'function') area.select();
        const done = typeof doc.execCommand === 'function' ? doc.execCommand('copy') : false;
        if (typeof area.remove === 'function') area.remove();
        return done === true;
      } catch {
        return false;
      }
    }

    /**
     * 当前页面是不是一张**普通网页**（`http(s)`）。
     *
     * 桌面壳把前端挂在 `dsh-app://app/` 下，那一层里 `window.open` 一律被拒 —— 壳只把
     * `http(s)` 地址交给系统浏览器，别的一概静默丢掉。所以「先开一个空窗口、等地址确认
     * 再导航过去」那套在壳里既开不出窗口、还会把整个页面盖成一块黑：那颗图标点下去按
     * 网络类别分流时，得先分清自己在哪种页面里。
     *
     * 不在网页里（自定义协议）就走**导航**：壳的 `will-navigate` 会把外部 http(s) 地址
     * 转给系统浏览器，与点一颗普通链接的结果一样，只是不必先开一个空窗口。
     */
    function isWebPage(win) {
      const protocol = String((win && win.location && win.location.protocol) || '');
      return protocol === 'http:' || protocol === 'https:';
    }

    /**
     * 当前页面是不是**经远程控制打开**的那一份。
     *
     * 远程网关（`lib/remote/local.cjs`）把页面转到控制端时，会给主文档注入一段脚本，在
     * 根元素上打 `data-dsh-remote="1"`。这个记号不经过控制面：`/api/relay/*` 在远程页面上
     * 一律被 `localOnly` 挡成 403（`local_only`），所以「是不是远程」只能从页面自己身上读。
     */
    function isRemoteControlPage() {
      try {
        const root = typeof document !== 'undefined' ? document.documentElement : null;
        return Boolean(root && root.dataset && root.dataset.dshRemote === '1');
      } catch {
        return false;
      }
    }

    /** 远程页面的那点元信息（远程电脑名、控制端的平台）；读不到就给空。 */
    function remoteControlMeta() {
      try {
        const dataset = (typeof document !== 'undefined' && document.documentElement
          ? document.documentElement.dataset
          : null) || {};
        return {
          computer: String(dataset.dshRemoteName || ''),
          platform: String(dataset.dshRemotePlatform || ''),
        };
      } catch {
        return { computer: '', platform: '' };
      }
    }

    /**
     * 这个失败是不是远程转发被控制面拒了（`local_only`）。
     *
     * `call()` 已经把宿主的 `{code,message}` 拆成错误对象上的 `code`/`message`，但有些
     * 路径只把原文拼进 message，所以两处都认。判它是为了让界面**不把它当故障**：远程页
     * 面本来就拿不到控制面，重试、重载、重装都救不了。
     */
    function isLocalOnlyRefusal(failure) {
      if (!failure) return false;
      const code = String(failure.code || '');
      const message = String(failure.message || failure || '');
      return code === 'local_only' || message.includes('local_only') || message.includes('仅允许本机访问');
    }

    /**
     * 在独立窗口里打开远程面板：跨源 iframe 里的输入法（WSLg / Wayland 尤其明显）不跟随
     * 焦点，独立窗口是顶层文档，输入法、粘贴与快捷键都恢复正常。
     *
     * 入口票据是一次性的，已经被嵌着的这一份用掉，所以这里用网关种下的会话 cookie 进根
     * 路径：同一来源、同站顶层导航会带上它。开不出来就退回到说明，不假装成功。
     */
    function openRemoteStandalone(dialog, t) {
      try {
        const opened = typeof window !== 'undefined' && typeof window.open === 'function'
          ? window.open('/', '_blank', 'noreferrer')
          : null;
        if (opened) {
          if (dialog && typeof dialog.hide === 'function') dialog.hide();
          return;
        }
      } catch { /* 弹窗拦截、壳里禁用 window.open：都按开不出来处理 */ }
      if (dialog && typeof dialog.note === 'function') dialog.note(t('remoteInfoPopupBlocked'));
    }

    /** DSH 窗口此刻是深色还是浅色：与 React 面板读的是同一处记号（见 `React/src/lib/shell-theme.ts`）。 */
    function dshWindowTheme() {
      try {
        if (typeof document !== 'undefined' && document.body && document.body.getAttribute('data-ds-dark-theme') !== null) return 'dark';
        if (typeof document !== 'undefined' && document.documentElement) {
          const source = document.documentElement.getAttribute('data-ds-theme-source');
          if (source === 'dark' || source === 'light') return source;
        }
        return 'light';
      } catch (error) {
        return 'light';
      }
    }

    /**
     * 给面板地址带上 DSH 此刻的主题。
     *
     * 被嵌在同源 iframe 里时面板自己读父窗口；但设置页那颗「打开配置页面」与「在浏览器里
     * 打开」开的是**独立标签页**，那里读不到父窗口，只能退到系统偏好。2026-12-06 用户报
     * 「主题没有跟随 DSH」就是这一条：打开方把当时的一档写进地址，面板按它算。
     */
    function themedPanelUrl(url) {
      if (!url) return url;
      try {
        const next = new URL(url, (typeof location !== 'undefined' && location.href) || undefined);
        next.searchParams.set('dsTheme', dshWindowTheme());
        return next.toString();
      } catch (error) {
        return url;
      }
    }

    /**
     * 局域网端口框该填哪个号：填**配置端口**，不是此刻绑住的端口。
     *
     * `/api/relay/status` 的 `lan.port` 是实际在听的那个口，没监听时（总开关关着、隧道没起来、
     * 刚换过号还没重绑）恒为 0；`lan.requestedPort` 才是用户存下来的号。原先拿 `lan.port`
     * 回填，保存成功后输入框立刻被 0 覆盖，看着像「保存没生效」，而且下一轮保存又会因为
     * 比较基准是 0 把同一个号重复提交一次（2026-12-07 报的就是这条）。
     * 实绑口与配置口不一致的账由 `lan.adjusted` / 端口设置弹窗单独说，不在这里混。
     */
    function lanPortForField(view) {
      const lan = view && view.lan && typeof view.lan === 'object' ? view.lan : {};
      const usable = (value) => Number.isInteger(value) && value >= 1024 && value <= 65535;
      if (usable(lan.requestedPort)) return lan.requestedPort;
      return usable(lan.port) ? lan.port : 0;
    }

    /** 把一份 `/status` 返回收成拨号要用的几样；缺的当没有。 */
    function readStatusView(view) {
      const value = view && typeof view === 'object' ? view : {};
      return {
        panelUrl: typeof value.panelUrl === 'string' ? value.panelUrl : '',
        panelScope: typeof value.panelScope === 'string' ? value.panelScope : '',
        // 图标与入口那一句要用的现场：配了几台手机、链路有没有断。与上面三样同一条 `/status`，
        // 不多打一次接口 —— 那份读数本来就是「此刻这台宿主怎么样」。
        devices: value.devices && typeof value.devices === 'object' ? value.devices : null,
        fault: faultKeyOf(value),
        // 盘上的外壳跟跑着的不一样：这次更新动了外壳，要重启一次 DSH 才生效（见 `/api/relay/status`）。
        // 侧栏那颗入口据此临时换成「需要重启」的提醒。
        shellChanged: value.shellChanged === true,
        // 第一次装进正在跑的 DSH、还没完整重启过：跟「外壳变了」一样要重启一次，
        // 入口也换成「需要重启」的提醒，别让用户点进还没就位的半成品面板。
        firstInstallPendingRestart: value.firstInstallPendingRestart === true,
      };
    }

    /**
     * 「链路有没有毛病」：只有明确报错的才算，拿不准的一律当正常。
     *
     * 只认两条实打实的失败：隧道 `state === 'error'`（中转连不上 / 被准入拒了）与旁挂进程
     * 报错（`error: …`）。`starting` / `off` / 没开中转 都是正常态 —— 把「还没起来」也报成
     * 黄点，等于每次启动都先闪一下假警。判据比调试页那套窄：那一页是给人排查用的，宁可多说；
     * 这一颗常驻在侧边栏，只该在「现在确实坏了」的时候变脸。
     */
    function faultKeyOf(view) {
      const value = view && typeof view === 'object' ? view : {};
      const tunnel = value.tunnel && typeof value.tunnel === 'object' ? value.tunnel : {};
      if (value.enabled && tunnel.state === 'error') return 'footerTunnelBad';
      const sidecar = value.sidecar && typeof value.sidecar === 'object' ? value.sidecar : {};
      if (typeof sidecar.state === 'string' && sidecar.state.startsWith('error')) return 'footerSidecarBad';
      return '';
    }

    /**
     * 配置页在**这个页面自己**的同源地址上。
     *
     * 宿主的 `panelUrl` 是按请求的 Host 头拼的，反代把 DSH 挂在子路径（`/dsh/`）下时那条会
     * 丢掉前缀、Host 被改写时还会指到内网去；而页面自己的 `<base href="./">` 一定是带前缀、
     * 也一定是用户浏览器真能到的那一层。所以拿不到宿主地址时按这个推，推不出来就算了。
     */
    function sameOriginPanelUrl() {
      try {
        const base = typeof document !== 'undefined' && document.baseURI
          ? document.baseURI
          : (typeof location !== 'undefined' ? location.href : '');
        if (!base) return '';
        return new URL('api/relay/panel', base).href;
      } catch {
        return '';
      }
    }

    /**
     * 面板里的某一页在**这个页面自己**的同源地址上（不是宿主报的那个绝对地址）。
     *
     * 这里必须按 `document.baseURI` 推，**不能用面板那个绝对 http(s) 地址**：桌面版前端挂在
     * `dsh-app://app/` 下（Electron 把 `dsh-app` 当安全协议），往里面塞一条 http 的 iframe
     * 会被当成混合内容挡掉 —— 现场就是 `isWebPage()` 为假、退回「交给系统浏览器」，点了照旧跳走。
     * 用相对地址推出来的是 `dsh-app://app/api/relay/panel/status`：与页面同源，壳的协议处理器
     * 会把 `/api/*` 转给本机宿主（客户端半边那些 `api/relay/status` 请求一直就是这么走的）。
     * 反代挂子路径时 `baseURI` 自带前缀，这一条也顺带管住了。
     *
     * **2026-11-13 起地址只认这一条**：云服务器上用户是用公网 IP / 域名打开 DSH 的，而宿主
     * 按 Host 头拼出来的 `panelUrl` 常常是 `127.0.0.1:<端口>` —— 拿它去开窗，浏览器就跑到
     * 用户自己那台电脑上找服务，必然打不开。`baseURI` 是**用户此刻正在用的地址**，公网打开
     * 就是公网、反代子路径自带前缀，这才是对的。
     */
    function panelPageUrlOf(page) {
      try {
        const base = typeof document !== 'undefined' && document.baseURI
          ? document.baseURI
          : (typeof location !== 'undefined' ? location.href : '');
        if (!base) return '';
        return new URL(`api/relay/panel${page ? `/${page}` : ''}`, base).href;
      } catch {
        return '';
      }
    }

    /**
     * 一次「打开配置页面」的完整拨号：取地址、把地址交出去。
     *
     * 地址优先用宿主给的 `panelUrl`，拿不到再用页面自己的同源地址（见 `sameOriginPanelUrl`）。
     * 读不到地址时补读一次：可能只是页面上那次读取还没回来，或者刚才网络抖了一下。
     *
     * 新窗口必须由调用方在**点击那一帧**开出来（`window.open('')`），这里只负责导航它；
     * 等接口回来再开会被弹窗拦截器吃掉。
     *
     * @returns {Promise<{ok: true, cancelled?: boolean, url: string}
     *   | {ok: false, missing: boolean, status: number, message: string}>}
     */
    async function openConfigurationPage({ view, loadStatus = 0, t, target = null, navigate = true }) {
      let state = readStatusView(view);
      const failed = (error) => ({
        ok: false,
        missing: false,
        status: Number(error && error.status) || 0,
        code: error && typeof error.code === 'string' ? error.code : '',
        message: String((error && error.message) || error),
      });

      if (!state.panelUrl) {
        // 404 = 宿主那一半没装载，开窗也救不了：交给调用方按「装完没重启」报。
        if (loadStatus === 404) return { ok: false, missing: true, status: 404, message: '' };
        // 先补读一次：可能只是页面上那一次读取还没回来，或者刚才网络抖了一下。
        try {
          state = readStatusView(await call('/status'));
        } catch (error) {
          if ((Number(error && error.status) || 0) === 404) {
            return { ok: false, missing: true, status: 404, message: '' };
          }
          return failed(error);
        }
        if (!state.panelUrl) {
          return { ok: false, missing: false, status: 0, code: 'panel-url-missing', message: t('panelMissing') };
        }
      }

      const url = state.panelUrl || sameOriginPanelUrl();
      if (!url) return { ok: false, missing: false, status: 0, code: 'panel-url-missing', message: t('panelMissing') };

      if (target) {
        target.location.href = themedPanelUrl(url);
        return { ok: true, url };
      }
      // `navigate: false` = 只要地址，别开任何窗口：
      // 控制台那一窗是把这一页**嵌进来**，多开一个浏览器窗口等于点了就跳走。
      if (navigate === false) return { ok: true, url };
      if (!isWebPage(window)) {
        // 交回给页面导航：壳会把外部 http(s) 地址转给系统浏览器。
        window.location.href = themedPanelUrl(url);
        return { ok: true, url };
      }
      const opened = typeof window.open === 'function' ? window.open(themedPanelUrl(url), '_blank', 'noreferrer') : null;
      if (!opened) return { ok: false, missing: false, status: 0, code: 'popup-blocked', message: t('diagPopupBlocked') };
      return { ok: true, url };
    }

    /* ── 侧边栏底部那颗手机图标 ────────────────────────────────────────────
     * 用户要的是「点一下等于设置页那颗『打开配置页面』」，并且就在侧边栏最底下、头像
     * 那一行里。外壳那一行没有给插件留座位：那一行里从左到右是设置项自己渲染的一整颗
     * 按钮（弹性铺满）、连接状态提示、桌面更新提示。所以这里是往那一行里插一颗自己的
     * 按钮，而不是换成外壳的某一个座位：
     *
     *   - 认位置靠插槽出口的 `data-slot` 标记（外壳给每个出口都留了这个标记，它比哈希
     *     类名稳，也不依赖行里有什么），拿到它的父节点就是整行；
     *   - 那一行的按钮是 `flex:1`，插进去之后它自己让出宽度，谁都不会被盖住；
     *   - 认不出来（外壳换了版式、设置项还没挂上）就退回 `sidebar.footer.action` 给插件
     *     留的那一行，入口不会消失；
     *   - 外壳把这一行整棵重建时（宽窄切换、账户菜单重挂、提示挂上摘下）元素会掉线，
     *     所以挂上之后盯一次 DOM 变更，掉线就补回去。
     *
     * 这一颗是纯 DOM：客户端半边不经构建，用不了 `react-dom` 的 portal。地址、文案、
     * 可用状态都由 effect 直接同步到元素属性上，组件重渲染不会把它丢掉。
     */
    /** 外壳在设置那一行上方留的动作位；没有别的插件占用时是空的。 */
    const FOOTER_SLOT = 'sidebar.footer.action';
    /** 设置那一行里「头像那块」的出口标记。 */
    const FOOTER_ANCHOR = '[data-slot="settings.launcher"]';
    /** 侧栏底部那个座位（头像那一行在它里面）。插之前先确认出口真的在这个座位里。 */
    const FOOTER_SEAT = '[data-slot="sidebar.settings"]';
    /** 自己那颗按钮的记号：同一页面里出现第二份实现时，靠它摘掉上一颗。 */
    const FOOTER_MARK = 'data-dshm-mobile-web';
    /** 告警态的记号：宿主那一半没装载（`/status` 404）时，整颗转红并显出右上角那颗红点。 */
    const FOOTER_ALERT = 'data-dshm-alert';
    /** 中间那一档：确实有问题但还没到「插件坏了」。同一颗点，颜色换琥珀。 */
    const FOOTER_WARN = 'data-dshm-warn';
    /** 还没问到网页地址时的重试间隔。取到就停，不再问。 */
    const FOOTER_URL_RETRY_MS = 20000;
    /**
     * 手机图标（「刘海 + 底条」那一款）：24 画布描边，
     * 机身 6.2→17.8、圆角 2.8，顶上一条刘海、底下一条家条。比早先那版机身更满一点，
     * 因为窄高的形状按名义尺寸画出来会比旁边的方形图标显小。
     */
    const PHONE_PATHS = [
      'M9 2.6h6A2.8 2.8 0 0 1 17.8 5.4v13.2a2.8 2.8 0 0 1-2.8 2.8H9a2.8 2.8 0 0 1-2.8-2.8V5.4A2.8 2.8 0 0 1 9 2.6Z',
      'M10.4 4.4h3.2',
      'M11 19.4h2',
    ];
    /**
     * 告警态那颗红点（「整颗转红 + 右上角一颗点」那一款）。
     *
     * 圆心在机身右上角外侧：左缘压住右上那圈圆角（机身右边到 17.8），两块同色连成一整块，
     * 所以不用再抠一圈背景色的缝隙。24 画布内放得下——最右到 22，不越界。
     * 它常驻在 SVG 里，显示与否交给 CSS 的 `data-dshm-alert`：这一颗会被外壳整棵重建，
     * 换来换去不如让它挂着。
     */
    const PHONE_ALERT_DOT = { cx: 18.9, cy: 5, r: 3.1 };
    /**
     * 图标边长：展开那一行 20，窄条里的圆钮 22。
     *
     * 那一行的账号按钮高 44、里面真正画出来的只有 24 的头像，同行其它图标是 16。20 是
     * 28 的按钮里还能四边各留 4 像素的上限；窄条那颗放进 36 的圆钮里，用 22。
     * 别再往回调 16 / 18：手机图形窄，按名义尺寸画出来比同行的方形图标显小。
     * 真要再大，得连按钮一起撑到 30 以上——那一行其它按钮都是 28，会开始抢。
     */
    const PHONE_GLYPH_WIDE = 20;
    const PHONE_GLYPH_RAIL = 22;

    /** 图标那只方框的记号与类名：手机图标挂在里面，与设置那一行的其余按钮隔开。 */
    const GROUP_MARK = 'data-dshm-footer-group';
    const GROUP_CLASS = 'dshm_footerGroup';
    /** 需要重启时挂在方框上的记号（CSS 据此藏起正常入口）与那颗「提醒」按钮自己的记号。 */
    const RESTART_GROUP_ATTR = 'data-dshm-restart';
    const RESTART_ICON_ATTR = 'data-dshm-restart-icon';
    /**
     * 「需要重启」那颗图标（循环箭头那一款）：与手机/电脑同一套 24 画布描边。
     * 它不是入口，是一声提醒——点开弹一扇说明窗，告诉用户装好了但要重启一次 DSH。
     */
    const RESTART_PATHS = [
      'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8',
      'M21 3v5h-5',
      'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16',
      'M8 16H3v5',
    ];

    /** 造一颗手机图标（含那颗常驻的告警红点，显不显示看 `data-dshm-alert`）。文档没有 SVG 能力时返回 null，按钮照样成立（只剩无障碍名字）。 */
    function phoneIcon(doc, size) {
      if (!doc || typeof doc.createElementNS !== 'function') return null;
      const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('width', String(size));
      svg.setAttribute('height', String(size));
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '1.7');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('aria-hidden', 'true');
      svg.setAttribute('focusable', 'false');
      for (const d of PHONE_PATHS) {
        const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', d);
        svg.appendChild(path);
      }
      const dot = doc.createElementNS('http://www.w3.org/2000/svg', 'circle');
      dot.setAttribute('class', 'dshm_alertDot');
      dot.setAttribute('cx', String(PHONE_ALERT_DOT.cx));
      dot.setAttribute('cy', String(PHONE_ALERT_DOT.cy));
      dot.setAttribute('r', String(PHONE_ALERT_DOT.r));
      dot.setAttribute('fill', 'currentColor');
      svg.appendChild(dot);
      return svg;
    }

    /** 造「需要重启」那颗图标：循环箭头 + 右上角那颗告警红点（琥珀色由 `data-dshm-warn` 给）。 */
    function restartIcon(doc, size) {
      if (!doc || typeof doc.createElementNS !== 'function') return null;
      const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('width', String(size));
      svg.setAttribute('height', String(size));
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '1.7');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      svg.setAttribute('aria-hidden', 'true');
      svg.setAttribute('focusable', 'false');
      for (const d of RESTART_PATHS) {
        const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', d);
        svg.appendChild(path);
      }
      const dot = doc.createElementNS('http://www.w3.org/2000/svg', 'circle');
      dot.setAttribute('class', 'dshm_alertDot');
      dot.setAttribute('cx', String(PHONE_ALERT_DOT.cx));
      dot.setAttribute('cy', String(PHONE_ALERT_DOT.cy));
      dot.setAttribute('r', String(PHONE_ALERT_DOT.r));
      dot.setAttribute('fill', 'currentColor');
      svg.appendChild(dot);
      return svg;
    }

    /** 造那一颗手机按钮：28 点，与同一行里那几颗图标按钮同尺寸。 */
    function createFooterIcon(doc) {
      const anchor = doc.createElement('a');
      anchor.className = 'dshm_footAction';
      anchor.setAttribute(FOOTER_MARK, '');
      anchor.setAttribute('target', '_blank');
      anchor.setAttribute('rel', 'noreferrer');
      const icon = phoneIcon(doc, PHONE_GLYPH_WIDE);
      if (icon) anchor.appendChild(icon);
      return anchor;
    }

    /**
     * 把「打开哪一页 / 现在是什么状态」同步到元素上。
     *
     * 没有地址时**不写 href**（没有地址可写，别挂死链），但**点击处理照样挂上**：那颗图标的
     * 点击会自己补读一次地址（见 `openConfigurationPage`）。别把 `onclick` 一起摘掉 ——
     * 摘了就是「点了完全没反应」。
     *
     * `tone` 三档：`''` 正常、`'warn'` 有问题但插件没坏（琥珀）、`'error'` 真故障（红）。
     * 换的只是记号与颜色，图形和尺寸一个像素都不动 —— 那一行是外壳的，动尺寸就会挤到别人。
     *
     * 地址与网络类别都由 effect 往上同步，组件重渲染不会把它丢掉。
     */
    function syncFooterIcon(node, { href, label, onClick, tone }) {
      node.setAttribute('aria-label', label);
      node.setAttribute('title', label);
      node.setAttribute('aria-disabled', 'false');
      if (tone === 'error') node.setAttribute(FOOTER_ALERT, '');
      else node.removeAttribute(FOOTER_ALERT);
      if (tone === 'warn') node.setAttribute(FOOTER_WARN, '');
      else node.removeAttribute(FOOTER_WARN);
      // 有地址时仍然写 `href`：普通链接照旧能中键 / 新标签打开。地址还没读到时才拦下来
      // 补读一次，见 `openPanel`。
      if (href) node.setAttribute('href', href);
      else node.removeAttribute('href');
      node.onclick = onClick;
    }

    /**
     * 按「要不要重启」把方框里那颗按钮的图形换掉：正常是手机图标，需要重启时换成循环箭头。
     * 只在状态真的变了时才重画图形（每次同步都重建会闪）。
     */
    function applyFootGlyph(doc, node, pending) {
      if (!node || node.__dshmPending === pending) return;
      node.__dshmPending = pending;
      for (const child of Array.from(node.children || [])) {
        if (child && typeof child.remove === 'function') child.remove();
      }
      if (pending) {
        node.setAttribute(RESTART_ICON_ATTR, '');
        const icon = restartIcon(doc, PHONE_GLYPH_WIDE);
        if (icon) node.appendChild(icon);
      } else {
        node.removeAttribute(RESTART_ICON_ATTR);
        const icon = phoneIcon(doc, PHONE_GLYPH_WIDE);
        if (icon) node.appendChild(icon);
      }
    }

    /**
     * 在设置那一行找（或造）那只包住入口图标的方框，紧跟头像出口。
     *
     * 方框由图标组件物化时就地找或造；认不出那一行（座位不在）就返回 null，图标退回自己一行。
     */
    function ensureFooterGroup(doc) {
      const outlet = typeof doc.querySelector === 'function' ? doc.querySelector(FOOTER_ANCHOR) : null;
      const row = outlet && outlet.parentElement;
      if (!row || typeof row.insertBefore !== 'function') return null;
      // 只认「侧栏底部那个座位里的 launcher」：头像那块万一被外壳渲染到别处（设置面板里、
      // 以后的新位置），按出口插进去就插错地方了。
      if (typeof outlet.closest === 'function' && outlet.closest(FOOTER_SEAT) === null) return null;
      let group = typeof doc.querySelector === 'function' ? doc.querySelector(`[${GROUP_MARK}]`) : null;
      // 认出的盒子得真在这一行里：别处遗留的同名盒子（认错座位）不能拿来用。
      if (group && group.parentElement !== row) group = null;
      if (!group) {
        group = doc.createElement('span');
        group.className = GROUP_CLASS;
        group.setAttribute(GROUP_MARK, '');
        row.insertBefore(group, outlet.nextSibling);
      }
      return group;
    }

    /** 把手机图标放回方框里的第一位。返回是否真在设置那一行里。 */
    function ensureFooterIcon(doc, node) {
      const group = ensureFooterGroup(doc);
      if (!group) return false;
      const first = group.children.length ? group.children[0] : null;
      // 盒子里只放这一颗，但位置固定在最前：方框里若还留着上一版物化的节点，也先让开。
      if (node.parentElement === group && first === node) return true;
      group.insertBefore(node, first);
      return true;
    }

    /** 摘掉上一次物化留下的那一颗（插件重装、同一页面里出现第二份实现）。 */
    function dropStaleFooterIcons(doc) {
      if (!doc || typeof doc.querySelectorAll !== 'function') return;
      let stale = null;
      try {
        stale = doc.querySelectorAll(`[${FOOTER_MARK}]`);
      } catch {
        return;
      }
      for (const node of stale || []) {
        if (node && typeof node.remove === 'function') node.remove();
      }
    }

    /**
     * 侧边栏底部的那颗手机图标（进网页的唯一入口）。
     *
     * 展开态：插进设置那一行（那一行里插得进、也不遮东西），自己不出现在
     * `sidebar.footer.action` 那一行里。
     * 收窄成 56 点的窄条时：那一行只有 36 点、已经被设置那颗占满，插不进第二颗，于是
     * 就画在 `sidebar.footer.action` 自己那一行（居中摞在设置上方）——这一条是物理限制，
     * 不是退路。认不出那一行的时候也走这条路，入口不会消失。
     *
     * 点下去做什么：宿主在 `/status` 上按请求 Host 报一个
     * `panelScope`，图标据此分流：
     *   - `loopback` / `private` / `public`：都直接进入控制台，不再按来源分流。
     *
     * **打不开的时候不许「点了没反应」**：一律弹诊断窗——宿主与外壳各说了什么、用户自己
     * 能做的几步检查、能一键试的修复（重新装载 / 重读状态），以及一段可复制的读数。
     */
    /**
     * 「需要重启」的说明窗：一个常规应用内弹窗（复用与控制台同一套 `dshm_overlay`/`dshm_dialog`
     * 样式，不是另开网页），说清这次更新装好了、外壳那部分要重启一次 DSH 才生效、正在进行的
     * 对话不会丢，只放一颗「知道了」。**不做任何重启动作**——只是提醒，什么时候重启由用户定。
     */
    function openRestartNotice(t) {
      if (typeof document === 'undefined' || !document.body) return;
      const doc = document;
      // 同一页面只留一份：反复点不叠窗。
      let existing = null;
      try {
        existing = typeof doc.querySelector === 'function' ? doc.querySelector('[data-dshm-restart-notice]') : null;
      } catch {
        existing = null;
      }
      if (existing) return;
      const overlay = doc.createElement('div');
      overlay.className = 'dshm_overlay';
      overlay.setAttribute('data-dshm-restart-notice', '');
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      const card = doc.createElement('div');
      card.className = 'dshm_dialog';
      const title = doc.createElement('h3');
      title.className = 'dshm_dialogTitle';
      title.textContent = t('restartNoticeTitle');
      const lead = doc.createElement('p');
      lead.className = 'dshm_dialogLead';
      lead.textContent = t('restartNoticeBody');
      const hint = doc.createElement('p');
      hint.className = 'dshm_dialogNote';
      hint.textContent = t('restartNoticeHint');
      const actions = doc.createElement('div');
      actions.className = 'dshm_dialogActions';
      const ok = doc.createElement('button');
      ok.className = 'dshm_btn dshm_btnPrimary';
      ok.setAttribute('type', 'button');
      ok.textContent = t('restartNoticeClose');
      let escape = null;
      const close = () => {
        try { if (overlay.parentElement) overlay.remove(); } catch { /* ignore */ }
        if (escape && typeof doc.removeEventListener === 'function') doc.removeEventListener('keydown', escape);
      };
      ok.onclick = close;
      overlay.addEventListener('click', (event) => {
        if (event && event.target === overlay) close();
      });
      card.addEventListener('click', (event) => {
        if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
      });
      if (typeof doc.addEventListener === 'function') {
        escape = (event) => {
          if (event && (event.key === 'Escape' || event.key === 'Esc')) close();
        };
        doc.addEventListener('keydown', escape);
      }
      actions.appendChild(ok);
      card.appendChild(title);
      card.appendChild(lead);
      card.appendChild(hint);
      card.appendChild(actions);
      overlay.appendChild(card);
      doc.body.appendChild(overlay);
    }

    function MobileWebEntry({ wide, t, tf }) {
      /** null = 还没问到；'' = 问到了但宿主没给地址（老版本或还没起来）。 */
      const [url, setUrl] = useState(null);
      /** 面板地址落在哪类网络上：`loopback` / `private` / `public`（宿主算好给的）。 */
      const [panelScope, setPanelScope] = useState('');
      /** 最近一次读状态失败的原因（`null` = 没失败过）；`status: 404` = 实现那一半没装载。 */
      const [problem, setProblem] = useState(null);
      /** 链路报错的键（`footerTunnelBad` / `footerSidecarBad`）；`''` = 没报错。 */
      const [fault, setFault] = useState('');
      /** 标题上那句「现在什么情况」（几台设备、多久没连过）；读不到现场时是空串。 */
      const [hint, setHint] = useState('');
      /** 盘上外壳改过、要重启一次 DSH 才生效：这时这颗入口临时变成「需要重启」的提醒。 */
      const [restartPending, setRestartPending] = useState(false);
      /** 展开态是否已经插进设置那一行。插不上就自己占一行。 */
      const [anchored, setAnchored] = useState(true);
      /** 用户在设置卡上有没有把这颗收起来；收起来时连插入的 DOM 一起撤掉。 */
      const [visible, setVisible] = useState(footerIcons.phone);
      useEffect(() => watchFooterIcons((next) => setVisible(next.phone)), []);
      const nodeRef = useRef(null);
      const dialogRef = useRef(null);
      useEffect(() => () => {
        if (dialogRef.current) dialogRef.current.dispose();
        dialogRef.current = null;
      }, []);
      /**
       * 文案在这里取、并把结果塞进下面那些 effect 的依赖里。
       *
       * 不能只依赖 `t` 本身：它是 `ctx.locale.bind(NS)` 绑出来的一个稳定函数，切语言时
       * 引用不变，effect 就不会重跑，插进那一行的那颗按钮会一直挂着旧的标题。
       */
      const openLabel = t('footerOpen');
      const pendingLabel = t('footerPending');
      const loadMissingLabel = t('footerLoadMissing');
      /** 「需要重启」那颗按钮的无障碍名字／悬停提示。 */
      const restartLabel = t('restartNoticeButton');
      /**
       * 宿主那一半没装载（`/status` 404）：点了也打不开、重装前谁也修不好，所以这一种是
       * **真故障**，那颗图标转红告警；标题也换成更具体的那一句。地址只是还没读到（后台
       * 重试中），都不是插件坏了，不红。
       */
      const hostMissing = Boolean(problem && problem.status === 404);

      /** 诊断窗单例：同一页面只留一个，反复打开就地重画。 */
      function diagnosisDialog() {
        if (!dialogRef.current) {
          dialogRef.current = createDiagnosisDialog(typeof document !== 'undefined' ? document : null);
        }
        return dialogRef.current;
      }

      /**
       * 拉一次宿主状态，把地址 / 分类 / 失败原因同步进 state。
       *
       * 返回值给调用方用（诊断窗要拿最新那一份读数，不能读组件里那份可能还没更新的状态）：
       * `{ ok: true, status }` 或 `{ ok: false, problem }`。
       */
      async function refreshStatus() {
        try {
          const next = await call('/status');
          const view = next && typeof next === 'object' ? next : {};
          adoptFooterIcons(view);
          const summary = readStatusView(view);
          setUrl(summary.panelUrl);
          setPanelScope(summary.panelScope);
          setFault(summary.fault);
          setHint(hintOf(summary));
          setProblem(null);
          setRestartPending(summary.shellChanged === true || summary.firstInstallPendingRestart === true);
          return { ok: true, status: view };
        } catch (error) {
          const failed = {
            status: Number(error && error.status) || 0,
            message: String((error && error.message) || error),
          };
          setProblem(failed);
          // 读不到现场就把那句话撤掉：留着上一轮那句「2 台设备 · 3 分钟前」会让人以为
          // 现场还是那样，而其实这一刻我们什么都不知道。
          setHint('');
          setRestartPending(false);
          return { ok: false, problem: failed };
        }
      }

      /**
       * 标题那一句「现在是什么情况」。
       *
       * 只有读到链路现场时才说得出口；地址还没有、或者读失败时这一句是空的，标题退回
       * 「还没就绪」/「宿主没装载」那两句固定的。设备台数为 0 时说「还没配对过」——
       * 那是「去配一台」的提示，不是故障。
       */
      function hintOf(summary) {
        if (!summary || !summary.panelUrl) return '';
        if (summary.fault) return t(summary.fault);
        const devices = summary.devices;
        if (devices) {
          const count = Number(devices.count) || 0;
          if (count === 0) return t('footerNoDevice');
          const ago = relativeAgo(devices.lastSeenAt);
          return ago ? t('footerDeviceSeen', { count, ago }) : t('footerDeviceCount', { count });
        }
        return '';
      }

      /**
       * 三档状态：正常 / 有问题（琥珀）/ 真故障（红）。
       *
       * 红只留给「点了也没用」的那一种（宿主那一半没装载）；链路报错是琥珀——面板还能开，
       * 只是现在连不通。地址还没读到（后台重试中）也算正常态：
       * 那种情况每开一次页面都会出现，一有它就变脸等于天天报假警。
       */
      function footerState() {
        if (restartPending) return { tone: 'warn', label: restartLabel };
        if (hostMissing) return { tone: 'error', label: loadMissingLabel };
        if (fault) return { tone: 'warn', label: hint ? `${t(fault)} · ${openLabel}` : openLabel };
        if (!url) return { tone: '', label: pendingLabel };
        return { tone: '', label: hint ? `${hint} · ${openLabel}` : openLabel };
      }

      /**
       * 「多久以前」：只给三个够用的颗粒度。
       *
       * 侧边栏那一句靠人一眼扫过去，精确到秒没有意义；而「3 分钟前 / 2 小时前 / 昨天」正好
       * 对应「刚在用 / 今天用过 / 隔了点时间」。没有时间戳（`0`）返回空串，调用方退回只说台数。
       */
      function relativeAgo(at) {
        const stamp = Number(at) || 0;
        if (!stamp) return '';
        const minutes = Math.floor((Date.now() - stamp) / 60000);
        if (minutes < 1) return t('footerAgoNow');
        if (minutes < 60) return t('footerAgoMinutes', { count: minutes });
        const hours = Math.floor(minutes / 60);
        if (hours < 24) return t('footerAgoHours', { count: hours });
        return t('footerAgoDays', { count: Math.floor(hours / 24) });
      }

      /**
       * 点下去做什么。
       *
       * **点了先在这一页弹一屏**（不是直接跳浏览器）：用户遇到问题时最缺的不是
       * 跳过去，而是「它现在到底哪一环断了」——启动、装载、隧道、旁挂进程、自检全都在那一屏
       * 里，比一个打不开的页面有用。跳转本身没取消，挪进了那一屏里的一颗按钮。
       *
       * 那一屏的内容是网页版的 `/api/relay/panel/status`（React 写的，改完刷新就见效），
       * 这里只把同源地址算出来嵌进去。控制面现在不按来源拦，嵌进来的就是面板本身。
       *
       * 三种走不通的情况一律回到诊断窗（外壳里 `window.open` 不可靠、宿主那一半没装载、
       * 窗口开不出来）—— 不许「点了没反应」。
       */
      function openPanel(event) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        // 桌面壳（`dsh-app://app`）里不嵌：往自定义协议页里塞一条 http(s) iframe，多半被
        // 当成混合内容挡掉，用户看到的是一窗空白。那种环境仍走「交给系统浏览器」那条老路
        //（`navigate` 默认 true，壳的 `will-navigate` 会把它转给系统浏览器）。
        void (async () => {
          const outcome = await openConsole({
            view: { panelUrl: url || '', panelScope },
            loadStatus: problem ? problem.status : 0,
            t,
          });
          if (outcome.ok) return;
          // 宿主那一半压根没装载：那是一屏「装完没重启」，不是这一屏能修的。
          if (outcome.missing) {
            void openDiagnosis('load', { status: outcome.status || 404, message: (problem && problem.message) || '' });
            return;
          }
          void openDiagnosis('open', { status: outcome.status || 0, code: outcome.code || '', message: outcome.message });
        })();
      }

      /**
       * 远程控制页专用的那一屏：「这是哪台电脑、为什么这里不能配、输入法怎么恢复」。
       *
       * 远程页面里 `/api/relay/*` 全被控制面挡成 `local_only`，那不是故障，重试也修不好。
       * 所以点侧边栏、点设置都换成这一屏：信息全部来自页面自己的记号（`data-dsh-remote*`），
       * 一次控制面请求都不发，独立窗口打开走的是网关种下的会话 cookie。
       */
      function openRemoteInfoDialog(t) {
        if (typeof document === 'undefined') return;
        const dialog = diagnosisDialog();
        const meta = remoteControlMeta();
        const facts = [
          { label: t('remoteInfoComputer'), value: meta.computer || t('remoteInfoUnknown') },
          { label: t('remoteInfoMode'), value: t('remoteInfoModeValue') },
        ];
        if (meta.platform) facts.push({ label: t('remoteInfoPlatform'), value: meta.platform });
        const steps = [t('remoteInfoStepConfig'), t('remoteInfoStepIme')];
        if (meta.platform === 'linux') steps.push(t('remoteInfoStepLinux'));
        dialog.open({
          title: t('remoteInfoTitle'),
          summary: t('remoteInfoSummary'),
          factsHeading: t('remoteInfoFacts'),
          facts,
          stepsHeading: t('remoteInfoSteps'),
          steps,
          note: t('remoteInfoNote'),
          actions: [
            { label: t('remoteInfoOpenWindow'), primary: true, onClick: () => openRemoteStandalone(dialog, t) },
            { label: t('remoteInfoReload'), onClick: () => { try { window.location.reload(); } catch { /* 忽略 */ } } },
            { label: t('remoteInfoClose'), onClick: () => dialog.hide() },
          ],
        });
      }

      /**
       * 把「状态」那一屏画出来：标题 + 一颗「在浏览器里打开」+ 内嵌的只读状态页。
       *
       * 嵌的是同一台宿主吐的页面（同源），所以它读 `/api/relay/*` 和面板页一模一样，
       * 不需要 token、也不新增接口。`openConfigurationPage` 只确认地址可用（`target` 传 null，
       * 不导航任何地方），页面本身由下面这扇窗嵌进来。配置全在 DSH 设置页，这一屏只读。
       */
      async function openConsole({ view, loadStatus, t }) {
        if (typeof document === 'undefined') return { ok: false, missing: false, status: 0, code: 'panel-url-missing', message: t('panelMissing') };
        // 远程控制页：控制面把经隧道转发的请求一律挡成 403 `local_only`（设计如此）。这里
        // 不去嵌一页错误、也不进「装完没重启」那套自查，直接换一屏「这是哪台电脑」。
        if (isRemoteControlPage()) {
          openRemoteInfoDialog(t);
          return { ok: true, remote: true };
        }
        const outcome = await openConfigurationPage({ view, loadStatus, t, target: null, navigate: false });
        if (!outcome.ok && outcome.code === 'local_only') {
          openRemoteInfoDialog(t);
          return { ok: true, remote: true };
        }
        if (!outcome.ok) return outcome;
        const statusPage = panelPageUrlOf('status');
        if (!statusPage) return { ok: false, missing: false, status: 0, code: 'panel-url-missing', message: t('panelMissing') };
        const dialog = diagnosisDialog();

        /**
         * 那一页交给系统浏览器时打开的地址。
         *
         * 网页（`http(s)`）里用**同源推算**的地址（`panelPageUrlOf`）：公网 / 域名 / 反代
         * 子路径都能对上，宿主报的 `panelUrl` 反而常是 `127.0.0.1`，从公网打开的人点过去
         * 必然打不开。桌面壳里那条同源地址是 `dsh-app://`，系统浏览器不认，只能换用宿主
         * 报的绝对 http(s) 地址（`outcome.url`）。
         */
        const browserPageUrl = () => {
          // 系统浏览器里是独立页，读不到 DSH 窗口 —— 打开前把主题随地址带上。
          if (isWebPage(window)) return themedPanelUrl(statusPage);
          const root = String(outcome.url || '').replace(/\/status\/?$/, '').replace(/\/+$/, '');
          if (!/^https?:\/\//i.test(root)) return '';
          return root;
        };
        const openBrowser = () => {
          const url = browserPageUrl();
          if (!url) {
            dialog.note(t('consolePopupBlocked'));
            return;
          }
          // 桌面壳里 `window.open` 一律被拒：交给页面导航，由壳的 `will-navigate`
          // 把外部 http(s) 地址转给系统浏览器（与 `openConfigurationPage` 同一条路）。
          if (!isWebPage(window)) {
            window.location.href = themedPanelUrl(url);
            dialog.dispose();
            return;
          }
          if (typeof window === 'undefined' || typeof window.open !== 'function') return;
          const opened = window.open(themedPanelUrl(url), '_blank', 'noreferrer');
          // 开出去了就彻底销毁：用户已经不在这一窗里看了，没必要继续留着一整页。
          if (opened) dialog.dispose();
          else dialog.note(t('consolePopupBlocked'));
        };

        /**
         * 点一下手机图标，**直接就是这一屏状态页**：没有中间入口。调试页 2026-11-17 删了，
         * 窗口操作那两颗按钮也搬进了页面顶栏；这一窗的外壳只剩一圈薄边，不占嵌页的地方。
         * 这一屏只读（连接状态 + 已绑定设备 + 连接地址），配置全在 DSH 设置页。
         */
        dialog.open({
          title: t('statusTitle'),
          wide: true,
          compact: true,
          // 收起时不销毁（见 `hide`）：再点一次图标就是热的，省掉一次整页重载。
          keep: true,
          frame: {
            src: statusPage,
            title: t('statusTitle'),
            loading: t('statusLoading'),
            hint: t('statusFrameless'),
          },
          // 窗口操作由页面顶栏那两颗按钮发消息过来；外壳这边只认消息、执行，不画按钮。
          onAction: (action) => {
            if (action === 'open-browser') openBrowser();
            else if (action === 'close') dialog.hide();
          },
        });
        return { ok: true };
      }

      /**
       * 把这一轮的现场摆成一屏**能自己动手**的自查。
       *
       * `kind` 两种：`'load'`（连状态都读不到，所以没有地址可去）、`'open'`（地址读到了但
       * 页面没开成）。两者都把「装完没重启」摆第一条——市场装完没重启时实现换了、外壳还是
       * 旧的，两种失败都撞得上；open 再补一条重试。
       *
       * 这一屏的三个层次，顺序就是用户该想的顺序：
       *   1. 谁说了什么（宿主返回的原文 + 外壳自检那份快照，含版本/来源/后台重试/要不要重启）；
       *   2. 用户自己就能做的检查与修复（重启、重装、确认没装两份、反代前缀）；
       *   3. 能一键试的（重新装载实现、重读状态、地址就绪时直接打开面板）与「复制诊断信息」。
       */
      async function openDiagnosis(kind, failure) {
        if (typeof document === 'undefined') return;
        // 远程控制页：这不是本机的故障（控制面只允许本机访问），自查清单与重装建议都不适用。
        if (isRemoteControlPage()) {
          openRemoteInfoDialog(t);
          return;
        }
        const view = diagnosisDialog();
        /** 这一屏用的现场：重读之后就地更新（组件状态要等下一次渲染，这里不能等它）。 */
        const snapshot = {
          url: typeof url === 'string' ? url : '',
          scope: panelScope || 'unknown',
        };
        let current = failure || problem || null;
        let half = null;
        let submittedKey = '';
        let sendingFeedback = false;

        const title = kind === 'open' ? t('diagTitleOpen') : t('diagTitleLoad');
        const closeAction = { label: t('diagClose'), onClick: () => view.hide() };
        const adopt = (status) => {
          const next = status && typeof status === 'object' ? status : {};
          snapshot.url = typeof next.panelUrl === 'string' ? next.panelUrl : '';
          snapshot.scope = typeof next.panelScope === 'string' ? next.panelScope : 'unknown';
        };

        /** 问外壳那份自检（实现挂了它还在）：原因、版本、后台重试都在这儿。 */
        const readHalf = async () => {
          try {
            const picture = await call(HOST_HALF_ENDPOINT);
            half = picture && typeof picture.half === 'object' ? picture.half : { unavailable: true };
          } catch {
            half = { unavailable: true };
          }
          return half;
        };

        const facts = () => {
          const rows = [];
          if (current) {
            rows.push({ key: 'host_returned', label: t('diagFactReturned'), value: current.message });
            rows.push({ key: 'http_status', label: t('diagFactStatus'), value: current.status ? String(current.status) : '—' });
          }
          if (half && half.unavailable === true) {
            rows.push({ key: 'self_check', label: t('diagFactSelfcheck'), value: t('diagFactUnavailable') });
          } else if (half) {
            rows.push({ key: 'plugin_version', label: t('diagFactPlugin'), value: half.version ? String(half.version) : '—' });
            if (half.source) rows.push({ key: 'plugin_source', label: t('diagFactSource'), value: half.source });
            if (half.activatedAt) rows.push({ key: 'activated_at', label: t('diagFactActivated'), value: half.activatedAt });
            if (half.retrying) {
              const attempts = Number.isFinite(half.retryAttempts) ? half.retryAttempts : 0;
              rows.push({
                key: 'retrying',
                label: t('diagFactRetry'),
                value: `${attempts}${half.nextRetryAt ? ` → ${half.nextRetryAt}` : ''}`,
              });
            }
            if (half.installedVersion && half.installedVersion !== half.version) {
              rows.push({ key: 'on_disk', label: t('diagFactOnDisk'), value: half.installedVersion });
            }
            if (half.shellChanged) rows.push({ key: 'shell_changed', label: t('diagFactShell'), value: 'true' });
            if (half.lastError) rows.push({ key: 'host_last_error', label: t('diagFactReason'), value: half.lastError });
          }
          rows.push({ key: 'panel_url', label: t('diagFactPanelUrl'), value: snapshot.url || '—' });
          rows.push({ key: 'panel_scope', label: t('diagFactScope'), value: snapshot.scope });
          return rows;
        };

        const summaryOf = () => {
          if (!current) return t('diagSummaryRestored');
          if (kind === 'open') return t('diagSummaryOpenFailed');
          if (current.status === 404) {
            if (half && half.unavailable === true) return t('diagSummaryUnreachable');
            if (half && !half.lastError) return t('diagSummaryNoError');
            return t('diagSummaryLoadMissing');
          }
          return t('diagSummaryLoadFailed');
        };

        const stepsOf = () => {
          // 2026-11-24：「打开失败」也把重启放第一位——插件市场装完没重启时，实现换了、
          // 外壳还是旧的，表现就是状态读得到但面板打不开（HTTP 400）。原来这一档只让重试 /
          // 查反代，把最常见的「装完没重启」漏掉了。
          const steps = [t('diagStepRestart')];
          if (kind === 'open') steps.push(t('diagStepRetryOpen'));
          else steps.push(t('diagStepReinstall'));
          if (half && half.retrying) steps.push(t('diagStepRetrying'));
          steps.push(t('diagStepDuplicate'), t('diagStepProxy'));
          return steps;
        };

        const copyTextOf = () => {
          const lines = ['dsh-mobile-plugin diagnosis'];
          for (const row of facts()) lines.push(`${row.key}=${row.value}`);
          if (typeof navigator !== 'undefined' && navigator.userAgent) lines.push(`user_agent=${navigator.userAgent}`);
          return lines.join('\n');
        };

        const render = (note) => {
          const actions = [];
          if (snapshot.url) {
            actions.push({
              label: t('diagOpenPanel'),
              primary: true,
              onClick: () => {
                if (typeof window !== 'undefined' && typeof window.open === 'function') {
                  window.open(snapshot.url, '_blank', 'noreferrer');
                }
                view.hide();
              },
            });
          }
          if (kind === 'load' && (!current || current.status === 404)) {
            actions.push({ label: t('diagReload'), onClick: () => void reload() });
          }
          actions.push({ label: t('diagRetry'), onClick: () => void retry() });
          actions.push({ label: t('diagCopy'), onClick: () => void copy() });
          actions.push({
            label: submittedKey ? tf('copyKey') : (sendingFeedback ? tf('sending') : tf('send')),
            onClick: () => {
              if (submittedKey) {
                void copyDiagnosisText(document, submittedKey).then((ok) => render(ok
                  ? `${tf('receipt', { key: submittedKey })} ${tf('copied')}`
                  : tf('copyFailed')));
              } else {
                void sendFeedback();
              }
            },
          });
          actions.push(closeAction);
          view.open({
            title,
            summary: summaryOf(),
            factsHeading: t('diagHeadingFacts'),
            facts: facts(),
            stepsHeading: t('diagHeadingSteps'),
            steps: stepsOf(),
            note,
            actions,
          });
        };

        async function copy() {
          const ok = await copyDiagnosisText(document, copyTextOf());
          render(ok ? t('diagCopied') : t('diagCopyFailed'));
        }

        /** 把诊断读数作 text/plain 附件直接提交，回来就地给出线程 key。 */
        async function sendFeedback() {
          if (sendingFeedback) return;
          sendingFeedback = true;
          let note = tf('sending');
          try {
            const safeFacts = {
              version: half && half.version ? String(half.version) : '',
              stage: kind,
              code: current && Number.isFinite(current.status) ? String(current.status) : '',
              scope: snapshot.scope,
              error_code: current && typeof current.code === 'string' && /^[A-Za-z][A-Za-z0-9._-]{0,79}$/.test(current.code) ? current.code : '',
              source: half && half.source ? String(half.source) : '',
              activatedAt: half && half.activatedAt ? String(half.activatedAt) : '',
              shellChanged: half && half.shellChanged ? 'true' : '',
            };
            const result = await submitIssueFeedback({
              summary: `${title}\n${summaryOf()}`,
              diagnosis: feedbackDiagnosisText(safeFacts),
              version: safeFacts.version,
              context: { title, ...safeFacts },
            });
            submittedKey = result.threadKey;
            note = tf('receipt', { key: submittedKey });
          } catch (error) {
            note = tf('failed', { error: String((error && error.message) || error) });
          } finally {
            sendingFeedback = false;
          }
          render(note);
        }

        /** 重读一遍状态；读到就把这一屏的现场换成新的（心跳式的即时自愈）。 */
        async function retry() {
          render(t('diagBusy'));
          const outcome = await refreshStatus();
          if (outcome.ok) {
            current = null;
            adopt(outcome.status);
          } else {
            current = outcome.problem;
          }
          await readHalf();
          render(null);
        }

        /** 让外壳当场把实现再装一次：装载失败时唯一不必重启整个 DSH 的出路。 */
        async function reload() {
          render(t('diagReloadBusy'));
          let note = null;
          try {
            const answer = await postJson(HOST_HALF_RELOAD_ENDPOINT, {});
            if (answer && answer.ok === false) note = `${t('diagReloadFailed')}${errorText(answer, 200)}`;
          } catch (error) {
            note = `${t('diagReloadFailed')}${String((error && error.message) || error)}`;
          }
          await readHalf();
          // 成没成以重读状态为准：外壳回了一声 ok 不等于控制面路由这就回来了。
          const outcome = await refreshStatus();
          if (outcome.ok) {
            current = null;
            adopt(outcome.status);
            if (note === null) note = t('diagReloadOk');
          } else {
            current = outcome.problem;
            if (note === null) note = `${t('diagReloadFailed')}${current.message}`;
          }
          render(note);
        }

        view.open({ title, summary: t('diagChecking'), actions: [closeAction] });
        await readHalf();
        render(null);
      }

      // 页面一打开就问一次地址：点下去要么是一次同步的链接跳转、要么先把窗口开好，
      // 地址与分类都得提前在手上。宿主还没起来时留一个定时器，取到地址就自己收掉。
      useEffect(() => {
        let alive = true;
        const load = async () => {
          if (!alive) return;
          // 拿到地址后**不停止**刷新：设备台数、告警、需要重启这些都要跟着变。低频轮询就够，
          // 页面不可见时跳过；重新可见时立刻补一次，别等下一拍。
          await refreshStatus();
        };
        void load();
        const timer = setInterval(() => {
          if (typeof document !== 'undefined' && document.hidden) return;
          void load();
        }, FOOTER_URL_RETRY_MS);
        const onVisible = () => {
          if (typeof document !== 'undefined' && document.hidden) return;
          void load();
        };
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('visibilitychange', onVisible);
        }
        return () => {
          alive = false;
          clearInterval(timer);
          if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
            document.removeEventListener('visibilitychange', onVisible);
          }
        };
      }, []);

      useEffect(() => {
        if (typeof document === 'undefined') return undefined;
        const doc = document;
        // 窄条那一行塞不下第二颗：不插，自己占一行。用户在设置卡上收起来时同样不插，
        // 走下面的清理把已插的那颗摘掉；观察器也不能再把它捡回来。
        if (!wide || !visible) {
          setAnchored(false);
          return undefined;
        }
        let node = nodeRef.current;
        if (!node) {
          try {
            dropStaleFooterIcons(doc);
            node = createFooterIcon(doc);
          } catch {
            node = null;
          }
          nodeRef.current = node;
        }
        if (!node) {
          setAnchored(false);
          return undefined;
        }
        // 标题与颜色都由这一份状态得出：没地址时说「为什么没有」（404 = 宿主没装载，
        // 其余 = 还没就绪），有地址时说现场（几台设备、多久没连过、链路有没有报错）。
        const sync = () => {
          const state = footerState();
          // 需要重启时这颗不做入口，改成「提醒」：点开弹说明窗，别让人以为还能当链接点走。
          const onClick = restartPending ? () => openRestartNotice(t) : openPanel;
          syncFooterIcon(node, { href: restartPending ? '' : url, label: state.label, onClick, tone: state.tone });
          applyFootGlyph(doc, node, restartPending);
          // 方框上的记号改由这颗同步：置上它，正常入口由 CSS 暂时藏起，方框里只剩提醒。
          const group = node.parentElement;
          try {
            if (group && typeof group.getAttribute === 'function' && group.getAttribute(GROUP_MARK) !== null) {
              if (restartPending) group.setAttribute(RESTART_GROUP_ATTR, '');
              else group.removeAttribute(RESTART_GROUP_ATTR);
            }
          } catch {
            // 认不出方框就还原成自己占一行，不因为这一条把图标弄丢。
          }
        };
        let attached = false;
        try {
          attached = ensureFooterIcon(doc, node);
          sync();
        } catch {
          attached = false;
        }
        setAnchored(attached);
        // 那一行会被外壳整棵重建（宽窄切换、账户菜单换人、提示挂上/摘下），元素掉线就
        // 补回去；第一次没找到（设置项比我们晚挂上）也靠它捡回来。变动只排一次检查：
        // 流式输出时每帧最多一次查询，且不写 DOM 就不触发重排。
        const Observer = typeof window !== 'undefined' ? window.MutationObserver : undefined;
        let observer = null;
        let frame = 0;
        if (typeof Observer === 'function' && doc.body) {
          observer = new Observer(() => {
            if (frame !== 0) return;
            const raf = typeof requestAnimationFrame === 'function'
              ? requestAnimationFrame
              : (fn) => setTimeout(fn, 16);
            frame = raf(() => {
              frame = 0;
              try {
                sync();
                setAnchored(visible ? ensureFooterIcon(doc, node) : false);
              } catch {
                setAnchored(false);
              }
            });
          });
          observer.observe(doc.body, { childList: true, subtree: true });
        }
        return () => {
          if (observer !== null) observer.disconnect();
          if (frame !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
          if (typeof node.remove === 'function' && node.parentElement) node.remove();
        };
      }, [wide, visible, url, openLabel, loadMissingLabel, pendingLabel, problem, panelScope, hint, fault, restartPending, restartLabel]);

      // 窄条，或者这一版外壳里认不出那一行：自己占一行，入口不能因为认不出位置就消失。
      // 收起来的那一颗例外：它这一页里根本不该再有入口。
      if (!visible) return null;
      if (!wide || !anchored) {
        const state = footerState();
        const glyphPaths = restartPending ? RESTART_PATHS : PHONE_PATHS;
        return h('a', {
          className: 'dshm_footAction dshm_footActionRail',
          href: restartPending ? undefined : (url || undefined),
          target: '_blank',
          rel: 'noreferrer',
          'aria-label': state.label,
          title: state.label,
          'aria-disabled': 'false',
          [FOOTER_ALERT]: state.tone === 'error' ? '' : undefined,
          [FOOTER_WARN]: state.tone === 'warn' ? '' : undefined,
          [RESTART_ICON_ATTR]: restartPending ? '' : undefined,
          onClick: restartPending ? () => openRestartNotice(t) : openPanel,
        }, h('svg', {
          viewBox: '0 0 24 24',
          width: PHONE_GLYPH_RAIL,
          height: PHONE_GLYPH_RAIL,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        }, [
          ...glyphPaths.map((d) => h('path', { key: d, d })),
          h('circle', {
            key: 'alert',
            className: 'dshm_alertDot',
            cx: PHONE_ALERT_DOT.cx,
            cy: PHONE_ALERT_DOT.cy,
            r: PHONE_ALERT_DOT.r,
            fill: 'currentColor',
          }),
        ]));
      }
      return null;
    }

    /**
     * 客户端半边的自检上报：每 10s 把「这一半到底看见了什么」报给宿主。
     *
     * 宿主能数出「那半边没来敲门」，数不出「为什么没来」。这条通路直接摆出：两条同步各自的
     * `ctx.inject` 有没有回调、`ctx.get` 能不能看见那两个服务、最后一次错在哪。
     *
     * 刻意不依赖任何客户端服务：探测全包在 try/catch 里，它自己挂在服务上就永远报不出
     * 「服务拿不到」这件事。
     */
    function startClientHalfReport(ctx) {
      const probe = (name) => {
        if (typeof ctx.get !== 'function') return 'no-ctx.get';
        try {
          const value = ctx.get(name);
          if (!value) return String(value);
          if (name === 'sessions') return typeof value.retain === 'function' ? 'object:retain' : 'object:no-retain';
          return typeof value;
        } catch (error) {
          return `throw:${String((error && error.message) || error).slice(0, 80)}`;
        }
      };
      ctx.effect(() => {
        let disposed = false;
        const report = async () => {
          if (disposed) return;
          try {
            await postJson(CLIENT_HALF_ENDPOINT, {
              loaded: true,
              effectUiSession: halfState.uiSession,
              effectSessions: halfState.sessions,
              getUiSession: probe('uiSession'),
              getSessions: probe('sessions'),
              lastError: halfState.lastError,
            });
          } catch {
            // 宿主没起来：下一条再试。
          }
        };
        // 刻意不在挂载那一刻就报：它是周期自检，第一个采样点等一个间隔，
        // 免得给「页面刚打开时一个请求都不该发」这条既有契约添噪声。
        const timer = setInterval(() => {
          void report();
        }, CLIENT_HALF_REPORT_MS);
        return () => {
          disposed = true;
          clearInterval(timer);
        };
      }, 'mobile-plugin: 客户端半边自检上报');
    }

    /** 列实际页面注册，不把工具、装饰槽或后台插件当作可打开的页面。 */
    function pluginPageRows(ctx) {
      const slots = ctx.slots;
      if (typeof slots.entries !== 'function') return [];
      const rows = [];
      const add = (kind, id, label) => {
        if (!id || id === 'mobile' || id === 'dsh-mobile-plugins' || id === 'conversation') return;
        if (kind === 'settings' && ['general', 'account', 'models', 'agent-presets', 'archived-sessions', 'plugins'].includes(id)) return;
        const value = typeof label === 'function' ? label() : label;
        rows.push({ key: `${kind}:${id}`, kind, id, label: value || id });
      };
      for (const entry of slots.entries('settings.section')) add('settings', entry.options.id, entry.options.label);
      const nav = slots.entries('sidebar.panellist');
      for (const entry of slots.entries('main')) {
        const id = entry.options.key;
        const label = nav.find((row) => row.options.id === id)?.options.label;
        if (id !== 'plugins') add('panel', id, label);
      }
      for (const entry of slots.entries('plugins.bundle.config')) add('bundle', entry.options.key, entry.options.label);
      for (const entry of slots.entries('plugins.row.config')) add('row', entry.options.key, entry.options.label);
      return rows.sort((a, b) => a.label.localeCompare(b.label));
    }

    /** 导航既有页面，复用其共享 store，保留页面自己的注入、权限与生命周期。 */
    function openPluginPage(ctx, row) {
      if (!pluginPageRows(ctx).some((entry) => entry.key === row.key)) return false;
      const layout = ctx.get('layout');
      if (!layout) return false;
      if (row.kind === 'panel') {
        layout.selectPanel(row.id);
        return true;
      }
      if (row.kind === 'settings') {
        const entry = ctx.slots.entries('sidebar.settings')[0];
        const actions = entry?.store?.create().actions;
        if (typeof actions?.openSection !== 'function') return false;
        actions.openSection(row.id);
        return true;
      }
      const navigation = ctx.get('pluginNavigation');
      if (typeof navigation?.openBundle !== 'function') return false;
      const [name, rowId] = row.id.split('#');
      navigation.openBundle(name);
      if (row.kind === 'row') {
        const entry = ctx.slots.entries('main').find((item) => item.options.key === 'plugins');
        const actions = entry?.store?.create().actions;
        if (typeof actions?.setView !== 'function') return false;
        actions.setView({ kind: 'row', name, rowId });
      }
      return true;
    }

    let pluginPageProblem = false;
    function PluginPages({ ctx, t }) {
      const [rows, setRows] = useState(() => pluginPageRows(ctx));
      const [problem, setProblem] = useState(() => pluginPageProblem);
      useEffect(() => {
        const failed = () => setProblem(true);
        window.addEventListener('dsh-mobile-plugin-missing', failed);
        return () => window.removeEventListener('dsh-mobile-plugin-missing', failed);
      }, []);
      useEffect(() => {
        const update = () => setRows(pluginPageRows(ctx));
        const offs = ['settings.section', 'main', 'sidebar.panellist', 'plugins.bundle.config', 'plugins.row.config']
          .map((name) => ctx.slots.subscribe(name, update));
        offs.push(ctx.locale.subscribe(update));
        update();
        return () => offs.forEach((off) => off());
      }, [ctx]);
      return h('section', { className: 'dshm_root', style: { padding: '16px', boxSizing: 'border-box', overflow: 'auto', height: '100%' } },
        h('h2', { className: 'dshm_heading' }, t('pluginPages')),
        h('p', { className: 'dshm_hint' }, t('pluginPagesHint')),
        problem ? h('p', { className: 'dshm_error' }, t('pluginPageMissing')) : null,
        rows.length === 0 ? h('p', { className: 'dshm_note' }, t('pluginPagesEmpty')) : null,
        rows.map((row) => h('button', {
          key: row.key, type: 'button', className: 'dshm_btn',
          onClick: () => {
            pluginPageProblem = false;
            setProblem(false);
            window.location.hash = `#dsh-mobile-plugin=${encodeURIComponent(row.key)}`;
          },
        }, row.label)));
    }

    function installPluginPages(ctx, t) {
      if (typeof window === 'undefined' || typeof ctx.slots.entries !== 'function') return;
      ctx.effect(() => {
        let release = null;
        const route = () => {
          const hash = window.location.hash;
          const layout = ctx.get('layout');
          if (!layout) return;
          if (hash === '#dsh-mobile-plugins') {
            const shell = ctx.slots.entries('sidebar.settings')[0];
            shell?.store?.create().actions.close();
            layout.selectPanel('dsh-mobile-plugins');
          } else if (hash.startsWith('#dsh-mobile-plugin=')) {
            let key;
            try { key = decodeURIComponent(hash.slice('#dsh-mobile-plugin='.length)); } catch { return; }
            const row = pluginPageRows(ctx).find((item) => item.key === key);
            let opened = false;
            try { opened = Boolean(row && openPluginPage(ctx, row)); } catch { opened = false; }
            pluginPageProblem = !opened;
            if (!opened) {
              layout.selectPanel('dsh-mobile-plugins');
              window.dispatchEvent(new Event('dsh-mobile-plugin-missing'));
            }
          }
        };
        const activate = () => {
          if (window.location.hash !== '#dsh-mobile-plugins' && !window.location.hash.startsWith('#dsh-mobile-plugin=')) return;
          if (release) { route(); return; }
          release = ctx.inject(['layout'], (scope) => scope.slots.inject('main', () => {
            const off = scope.slots.register({ name: 'main', key: 'dsh-mobile-plugins', locale: NS, inject: () => ({ ctx, t }) }, PluginPages);
            route();
            return off;
          }));
        };
        activate();
        window.addEventListener('hashchange', activate);
        return () => { window.removeEventListener('hashchange', activate); if (typeof release === 'function') release(); };
      }, 'mobile-plugin: computer plugin pages');
    }

    /* ── 设置导航里「移动端」那一项的图标 ────────────────────────────────
     * 外壳给没有注册图标的设置项一律复用设置齿轮（navIcon 的兜底），所以「移动端」
     * 在导航里跟「设置」自己长得一模一样。这里补一颗手机轮廓：16 的 viewBox、1.3px
     * 描边，跟 DSH 图标集 Medium 权重的规格一致；尺寸由外壳传进来的 size 决定。
     * 注册 id 必须等于 settings.section 的 id（'mobile'）——外壳按 `only` 过滤，
     * 对不上就静默退回齿轮。
     */
    function MobileSectionIcon({ size }) {
      return h('svg', {
        xmlns: 'http://www.w3.org/2000/svg',
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.3,
        'aria-hidden': 'true',
      },
      h('rect', { x: 4.25, y: 1.75, width: 7.5, height: 12.5, rx: 1.9 }),
      h('path', { d: 'M6.9 12.9h2.2' }));
    }

    /* ── 设置里的那一项「移动端」───────────────────────────────────────────
     * 设置里的「移动端」与侧边栏那颗图标进的是同一个页面、走同一条拨号链路（图标是快捷方式，
     * 这一张是设置里的正规入口）：介绍产品时说的入口就是「设置 → 移动端」，只留图标会让从
     * 网页版进来的人不知道配置在哪。
     *
     * 刻意只放轻量的设置：界面本体全在网页版里（A3-37），在这里再画一套等于长期维护第二套 UI，
     * 而两套迟早会打架。配置页卡只做两件事——说清配置在哪、把那一页开出来；开不出来就在卡上写
     * 原因。2026-11-17 用户要在这一页选侧边栏那两颗图标，才添了第二张小卡。
     */
    function MobileSettingsSection({ t }) {
      /** 五类地址勾选：与网页版 PAIRING_QR_KEYS 同一套键；与宿主缺省集合相同的组合不带 include 参数。 */
      const PAIRING_KEYS = ['relay', 'lan', 'direct', 'ipv6', 'tcp'];
      /**
       * 缺省勾选：自建中转 + 局域网自动发现。与宿主 `pairingPayload.DEFAULT_INCLUDE_KEYS`
       * 同一组 —— 这里是界面上「一进来就勾着」的那两项，改一处必须改另一处，否则页面显示
       * 的勾选与码里实际带的地址会对不上。
       */
      const PAIRING_DEFAULT_KEYS = ['relay', 'lan'];
      /** null = 还在问宿主；对象 = /status 的读数。 */
      const [status, setStatus] = useState(null);
      const [failure, setFailure] = useState('');
      /** 经远程控制打开时控制面一律 `local_only`：整页换成远程信息，一条配置都不渲染。 */
      const [remoteMode, setRemoteMode] = useState(isRemoteControlPage());
      const [remoteOpenNote, setRemoteOpenNote] = useState('');
      /** 侧边栏两颗图标的选择，与那两颗图标共享同一份状态。 */
      const [icons, setIcons] = useState(footerIcons);
      const [iconError, setIconError] = useState('');
      useEffect(() => watchFooterIcons(setIcons), []);

      const [svg, setSvg] = useState('');
      const [qrBusy, setQrBusy] = useState(false);
      const [qrFailed, setQrFailed] = useState(false);
      const [includes, setIncludes] = useState([...PAIRING_DEFAULT_KEYS]);
      const [devices, setDevices] = useState(null);
      const [deviceError, setDeviceError] = useState('');
      const [revoking, setRevoking] = useState('');
      /** 远程控制其他电脑：绑定清单（别的电脑）与授权清单（谁能控制本机），见 lib/remote/routes.cjs。 */
      const [remote, setRemote] = useState({ devices: [], authorizedComputers: [], serverNow: 0 });
      const [remoteInvite, setRemoteInvite] = useState('');
      /** 「生成绑定信息」的产出；只读展示，和上面粘贴别人的绑定信息分开，避免混淆。 */
      const [remoteMinted, setRemoteMinted] = useState('');
      const [remoteBusy, setRemoteBusy] = useState('');
      const [remoteNote, setRemoteNote] = useState('');
      /** 删除/撤销要按第二下：先记下要确认的那一行。 */
      const [remoteArmed, setRemoteArmed] = useState('');
      const REMOTE_STATE_KEYS = {
        idle: 'rcStateIdle',
        connecting: 'rcStateConnecting',
        connected: 'rcStateConnected',
        offline: 'rcStateOffline',
        expired: 'rcStateExpired',
        revoked: 'rcStateRevoked',
      };
      /** 线路通道的展示名：宿主返回 relay/lan/tailcat…，界面按这份表翻。 */
      const REMOTE_CHANNEL_KEYS = {
        auto: 'rcChannelAuto',
        lan: 'rcChannelLan',
        direct: 'rcChannelDirect',
        ipv6: 'rcChannelIpv6',
        relay: 'rcChannelRelay',
        tcp: 'rcChannelTcp',
        tailcat: 'rcChannelTailcat',
        p2p: 'rcChannelP2p',
        cloudflare: 'rcChannelCloudflare',
      };
      const [relayDraft, setRelayDraft] = useState('');
      const [portDraft, setPortDraft] = useState('');
      const [saving, setSaving] = useState(false);
      const [saveNote, setSaveNote] = useState('');
      const [copied, setCopied] = useState('');
      /** /addresses 的读数；null = 还没读到（直连卡先不铺）。 */
      const [addressBook, setAddressBook] = useState(null);
      const [directDraft, setDirectDraft] = useState({ manual: '', ipv4: '', ipv6: '', tcp: '', frpc: '', cloudflared: '', preferred: '' });
      const [directNote, setDirectNote] = useState('');
      const [directSaving, setDirectSaving] = useState(false);
      const [advancedDraft, setAdvancedDraft] = useState({ name: '', pairing: 'code', ip: 'auto', report: false, secret: '', controlUrl: '' });
      const [reportNote, setReportNote] = useState('');
      const [nameNote, setNameNote] = useState('');
      const [ipNote, setIpNote] = useState('');
      const [nameSaving, setNameSaving] = useState(false);
      const [frpText, setFrpText] = useState('');
      const [frpNote, setFrpNote] = useState('');
      const [frpBusy, setFrpBusy] = useState(false);
      const [cfForm, setCfForm] = useState({ mode: 'token', token: '', hostname: '', accountId: '', zoneId: '', localPort: '' });
      const [cfNote, setCfNote] = useState('');
      const [cfBusy, setCfBusy] = useState(false);
      const [cfRemoveArmed, setCfRemoveArmed] = useState(false);
      const [p2pState, setP2pState] = useState(null);
      const [p2pBusy, setP2pBusy] = useState(false);
      const [p2pNote, setP2pNote] = useState('');
      const [tailcatView, setTailcatView] = useState(null);
      const [tailcatBusy, setTailcatBusy] = useState(false);
      const [tailcatNote, setTailcatNote] = useState('');
      const [lanEnabledDraft, setLanEnabledDraft] = useState(true);
      const [lanPortFixedDraft, setLanPortFixedDraft] = useState(false);
      const [ingressDraft, setIngressDraft] = useState('');

      const loadRemote = useCallback(async () => {
        try {
          const view = await call('/remote-computers');
          if (!view || typeof view !== 'object') return;
          setRemote({
            devices: Array.isArray(view.devices) ? view.devices : [],
            authorizedComputers: Array.isArray(view.authorizedComputers) ? view.authorizedComputers : [],
            serverNow: typeof view.serverNow === 'number' ? view.serverNow : 0,
            fetchedAt: Date.now(),
          });
        } catch (error) {
          setRemoteNote(`${t('rcFailed')}：${String((error && error.message) || error)}`);
        }
      }, [t]);

      useEffect(() => {
        void loadRemote();
        // 另一台电脑可能随时被打开/续期/删掉；这里跟着刷新，免得列表一直停在旧状态。
        const timer = setInterval(() => {
          if (document.hidden) return;
          void loadRemote();
        }, 5000);
        return () => clearInterval(timer);
      }, [loadRemote]);

      useEffect(() => {
        let alive = true;
        void (async () => {
          try {
            const view = await call('/status');
            if (!alive) return;
            const next = view && typeof view === 'object' ? view : {};
            adoptFooterIcons(next);
            setStatus(next);
            setRelayDraft(typeof next.relayUrl === 'string' ? next.relayUrl : '');
            const initialPort = lanPortForField(next);
            setPortDraft(initialPort ? String(initialPort) : '');
            setAdvancedDraft({
              name: typeof next.name === 'string' ? next.name : '',
              pairing: next.pairingPolicy === 'deny' ? 'deny' : 'code',
              ip: ['auto', 'ipv4-first', 'ipv4-only'].includes(next.ipVersionPolicy) ? next.ipVersionPolicy : 'auto',
              report: next.controlReportEnabled === true,
              secret: '',
              controlUrl: typeof next.controlUrl === 'string' ? next.controlUrl : '',
            });
            setLanEnabledDraft(next.lanEnabled !== false);
            setLanPortFixedDraft(next.lanPortFixed === true);
            setIngressDraft(typeof next.tunnelIngressPort === 'number' && next.tunnelIngressPort > 0 ? String(next.tunnelIngressPort) : '');
            setFailure('');
          } catch (error) {
            if (!alive) return;
            setStatus(null);
            // `local_only` 不是失败：远程页面本来就拿不到控制面。换成远程信息，别再显示
            // 「读取宿主状态失败」——那句话会把设计说成故障。
            if (isLocalOnlyRefusal(error)) {
              setRemoteMode(true);
              setFailure('');
              return;
            }
            setFailure(String((error && error.message) || error));
          }
        })();
        return () => { alive = false; };
      }, []);

      /** 状态轮询：Cloudflare / FRP / 直连隧道这些由后台进程异步推进，靠一次刷新看不到变化。 */
      useEffect(() => {
        if (typeof setInterval !== 'function') return undefined;
        let alive = true;
        const tick = () => {
          if (typeof document !== 'undefined' && (document.hidden === true || document.visibilityState === 'hidden')) return;
          void (async () => {
            try {
              const view = await call('/status');
              if (alive && view && typeof view === 'object') setStatus(view);
            } catch {
              // 轮询失败不覆盖现有状态；下一轮再说。
            }
            try {
              const reply = await call('/p2p');
              if (alive && reply && reply.status) setP2pState(reply.status);
            } catch {
              // 老宿主没有 /p2p，忽略。
            }
            try {
              const reply = await call('/tailcat');
              if (alive && reply && typeof reply === 'object') setTailcatView(reply);
            } catch {
              // 老宿主没有 /tailcat，忽略。
            }
          })();
        };
        const timer = setInterval(tick, 2500);
        return () => {
          alive = false;
          clearInterval(timer);
        };
      }, []);

      useEffect(() => {
        let alive = true;
        void (async () => {
          try {
            const reply = await call('/p2p');
            if (alive) setP2pState(reply && reply.status ? reply.status : null);
          } catch {
            if (alive) setP2pState({ available: false, enabled: false, ready: false, started: false, path: 'unknown', error: '' });
          }
          try {
            const reply = await call('/tailcat');
            if (alive) setTailcatView(reply && typeof reply === 'object' ? reply : null);
          } catch {
            if (alive) setTailcatView({ status: { available: false, enabled: false, ready: false, address: '', paired: 0, error: '' }, allowedClients: [] });
          }
        })();
        return () => { alive = false; };
      }, []);

      useEffect(() => {
        let alive = true;
        void (async () => {
          try {
            const list = await call('/devices');
            if (!alive) return;
            setDevices(Array.isArray(list && list.devices) ? list.devices : []);
            setDeviceError('');
          } catch (error) {
            if (!alive) return;
            setDevices([]);
            setDeviceError(String((error && error.message) || error));
          }
        })();
        return () => { alive = false; };
      }, []);

      async function loadAddressBook() {
        try {
          const book = await call('/addresses');
          const next = book && typeof book === 'object' ? book : {};
          setAddressBook(next);
          const pick = (value) => (typeof value === 'string' ? value : '');
          setDirectDraft({
            manual: pick(next.manual),
            ipv4: pick(next.manualIpv4),
            ipv6: pick(next.manualIpv6),
            tcp: pick(next.manualTcp),
            frpc: pick(next.localFrpcPath),
            cloudflared: pick(next.localCloudflaredPath),
            preferred: pick(next.preferred),
          });
        } catch {
          setAddressBook(null);
        }
      }

      useEffect(() => {
        let alive = true;
        void (async () => {
          try {
            const book = await call('/addresses');
            if (!alive) return;
            const next = book && typeof book === 'object' ? book : {};
            setAddressBook(next);
            const pick = (value) => (typeof value === 'string' ? value : '');
            setDirectDraft({
              manual: pick(next.manual),
              ipv4: pick(next.manualIpv4),
              ipv6: pick(next.manualIpv6),
              tcp: pick(next.manualTcp),
              frpc: pick(next.localFrpcPath),
              cloudflared: pick(next.localCloudflaredPath),
              preferred: pick(next.preferred),
            });
          } catch {
            if (alive) setAddressBook(null);
          }
        })();
        return () => { alive = false; };
      }, []);

      const pairingCode = status && typeof status.pairingCode === 'string' ? status.pairingCode : '';
      const includeKey = includes.join(',');
      useEffect(() => {
        if (!pairingCode) { setSvg(''); return; }
        if (includes.length === 0) { setSvg(''); setQrFailed(false); return; }
        let alive = true;
        setQrBusy(true);
        void (async () => {
          try {
            // 与缺省集合相同（顺序无关）就不带参数：宿主按同一组缺省出码，码与页面勾选一致。
            const sameAsDefault = includes.length === PAIRING_DEFAULT_KEYS.length
              && PAIRING_DEFAULT_KEYS.every((key) => includes.includes(key));
            const query = sameAsDefault ? '' : `?include=${includes.join(',')}`;
            const payload = await call(`/pairing${query}`);
            if (!alive) return;
            if (!payload || payload.ok !== true || typeof payload.svg !== 'string' || !payload.svg.includes('<svg')) {
              setSvg('');
              setQrFailed(true);
            } else {
              setSvg(payload.svg);
              setQrFailed(false);
            }
          } catch {
            if (!alive) return;
            setSvg('');
            setQrFailed(true);
          } finally {
            if (alive) setQrBusy(false);
          }
        })();
        return () => { alive = false; };
      }, [pairingCode, includeKey]);

      /** 「刷新二维码」要能看出变化：换一次配对码，旧截图立刻作废，再把新码取回来。 */
      async function refreshPairing() {
        setQrBusy(true);
        setQrFailed(false);
        try {
          const next = await postJson('/regenerate', {});
          if (next && typeof next === 'object') setStatus(next);
        } catch {
          setQrFailed(true);
        } finally {
          setQrBusy(false);
        }
      }

      function toggleInclude(key) {
        setIncludes((current) => (current.includes(key) ? current.filter((k) => k !== key) : [...current, key]));
      }

      async function copy(text) {
        try {
          await navigator.clipboard.writeText(String(text || ''));
          setCopied(String(text || ''));
          setTimeout(() => setCopied(''), 1500);
        } catch {
          setCopied('__fail');
        }
      }

      async function revoke(deviceId) {
        setRevoking(deviceId);
        setDeviceError('');
        try {
          await postJson('/devices/revoke', { deviceId });
          const list = await call('/devices');
          setDevices(Array.isArray(list && list.devices) ? list.devices : []);
        } catch (error) {
          setDeviceError(`${t('devRevokeFailed')}：${String((error && error.message) || error)}`);
        } finally {
          setRevoking('');
        }
      }

      /** 远程电脑的失败提示：宿主回的 message 已经是给用户看的中文。 */
      function remoteFailure(error) {
        return `${t('rcFailed')}：${String((error && error.message) || error)}`;
      }

      /** 粘贴别的电脑生成的绑定信息，加进这台电脑的远程电脑清单。 */
      async function addRemote() {
        const invite = remoteInvite.trim();
        if (!invite || remoteBusy) return;
        setRemoteBusy('add');
        setRemoteNote('');
        try {
          await postJson('/remote-computers/add', { invite });
          setRemoteInvite('');
          setRemoteNote(t('rcAddOk'));
          await loadRemote();
        } catch (error) {
          setRemoteNote(remoteFailure(error));
        } finally {
          setRemoteBusy('');
        }
      }

      /** 反向：生成一串绑定信息，让另一台电脑能控制本机。 */
      async function mintRemote() {
        if (remoteBusy) return;
        setRemoteBusy('mint');
        setRemoteNote('');
        try {
          const view = await postJson('/remote-computers/invite', {});
          if (view && typeof view.invite === 'string' && view.invite) {
            setRemoteMinted(view.invite);
          } else {
            setRemoteNote(t('rcMintFailed'));
          }
        } catch (error) {
          setRemoteNote(remoteFailure(error));
        } finally {
          setRemoteBusy('');
        }
      }

      /** 续期 / 停止 / 删除 / 撤销：同一套「改完重读清单」。 */
      async function remoteCommand(action, payload, id) {
        if (remoteBusy) return;
        setRemoteBusy(`${action}:${id}`);
        setRemoteNote('');
        try {
          await postJson(`/remote-computers/${action}`, payload);
          setRemoteArmed('');
          setRemoteNote(t('rcDone'));
          await loadRemote();
        } catch (error) {
          setRemoteNote(remoteFailure(error));
        } finally {
          setRemoteBusy('');
        }
      }

      /** 打开远程电脑：优先拉起桌面端窗口；没装桌面端就退回浏览器打开一次性入口。 */
      async function openRemote(id) {
        if (remoteBusy) return;
        // 先同步开一个空窗口：后面有 await，拖到那之后再 window.open 会被浏览器当弹窗拦掉。
        let target = null;
        try {
          target = window.open('about:blank', '_blank');
          if (target) target.opener = null;
        } catch {
          target = null;
        }
        setRemoteBusy(`open:${id}`);
        setRemoteNote('');
        try {
          let view = null;
          try {
            view = await postJson('/remote-computers/open-shell', { id });
          } catch (error) {
            const missing = error && (error.code === 'SHELL_UNAVAILABLE' || error.status === 404 || error.status === 405);
            if (!missing) throw error;
          }
          if (!view || view.shellOpened === false) {
            view = await postJson('/remote-computers/open', { id });
          }
          const url = view && typeof view.url === 'string' ? view.url : '';
          if (!/^https?:\/\/127\.0\.0\.1:\d+\//.test(url)) throw new Error(t('rcBadUrl'));
          if (view && view.shellOpened !== false && view.shellOpened !== undefined) {
            // 桌面端窗口已经起来了，空标签页用不上。
            try { if (target) target.close(); } catch { /* 关不掉也不影响 */ }
          } else if (target) {
            target.location.replace(url);
          } else {
            setRemoteNote(t('consolePopupBlocked'));
          }
          await loadRemote();
        } catch (error) {
          try { if (target) target.close(); } catch { /* 忽略 */ }
          setRemoteNote(remoteFailure(error));
        } finally {
          setRemoteBusy('');
        }
      }

      /** 网络是一张卡：局域网、直连地址、中转都在这里，一次保存只发改动过的字段。 */
      async function saveNetwork() {
        if (!status) return;
        const book = addressBook || {};
        const pick = (value) => (typeof value === 'string' ? value : '');
        const trimUrl = (value) => pick(value).trim().replace(/\/+$/, '');
        const patch = {};
        const relay = relayDraft.trim();
        if (relay !== (typeof status.relayUrl === 'string' ? status.relayUrl : '')) patch.relayUrl = relay;
        const port = Number(portDraft);
        const currentPort = lanPortForField(status);
        if (Number.isInteger(port) && port >= 1024 && port <= 65535 && port !== currentPort) patch.lanPort = port;
        if (lanEnabledDraft !== (status.lanEnabled !== false)) patch.lanEnabled = lanEnabledDraft;
        if (lanPortFixedDraft !== (status.lanPortFixed === true)) patch.lanPortFixed = lanPortFixedDraft;
        const ingress = Number(ingressDraft);
        const currentIngress = Number(typeof status.tunnelIngressPort === 'number' ? status.tunnelIngressPort : 0);
        if (Number.isInteger(ingress) && ingress >= 0 && ingress <= 65535 && (ingress === 0 || ingress >= 1024) && ingress !== currentIngress) patch.tunnelIngressPort = ingress;
        if (trimUrl(directDraft.ipv4) !== pick(book.manualIpv4).replace(/\/+$/, '')) patch.manualIpv4Url = trimUrl(directDraft.ipv4);
        if (trimUrl(directDraft.ipv6) !== pick(book.manualIpv6).replace(/\/+$/, '')) patch.manualIpv6Url = trimUrl(directDraft.ipv6);
        if (trimUrl(directDraft.tcp) !== pick(book.manualTcp).replace(/\/+$/, '')) patch.manualTcpUrl = trimUrl(directDraft.tcp);
        if (directDraft.preferred.trim() !== pick(book.preferred)) patch.preferredLanAddress = directDraft.preferred.trim();
        if (advancedDraft.secret.trim() !== '') patch.registerSecret = advancedDraft.secret.trim();
        setSaveNote('');
        if (Object.keys(patch).length === 0) {
          setSaveNote(t('netSaved'));
          return;
        }
        setSaving(true);
        try {
          const next = await postJson('/config', patch);
          if (next && typeof next === 'object') {
            setStatus(next);
            const savedPort = lanPortForField(next);
            setPortDraft(savedPort ? String(savedPort) : portDraft);
            setIngressDraft(typeof next.tunnelIngressPort === 'number' && next.tunnelIngressPort > 0 ? String(next.tunnelIngressPort) : '');
          }
          setSaveNote(t('netSaved'));
        } catch (error) {
          setSaveNote(`${t('netSaveFailed')}：${String((error && error.message) || error)}`);
        } finally {
          setSaving(false);
        }
      }

      function setDirectField(field, event) {
        const value = event && event.target ? event.target.value : '';
        setDirectDraft((current) => ({ ...current, [field]: String(value) }));
      }

      function setAdvancedField(field, event) {
        const target = event && event.target ? event.target : {};
        const value = target.type === 'checkbox' ? !!target.checked : target.value;
        setAdvancedDraft((current) => ({ ...current, [field]: value }));
      }

      /** 二进制路径被拖到 FRP / Cloudflare 卡之后，由对应卡在动作前顺手保存。 */
      async function savePathIfChanged(field, key) {
        const book = addressBook || {};
        const current = typeof book[key] === 'string' ? book[key] : '';
        const wanted = (field || '').trim();
        if (wanted === current) return;
        await postJson('/config', { [key]: wanted });
        setAddressBook((prev) => ({ ...(prev || {}), [key]: wanted }));
      }

      /** 设备名称写进 /config（显示在配对手机那张卡上）。 */
      async function saveName() {
        if (!status) return;
        const name = advancedDraft.name.trim();
        if (!name || name === (typeof status.name === 'string' ? status.name : '')) {
          setNameNote(t('advSaved'));
          return;
        }
        setNameNote('');
        setNameSaving(true);
        try {
          const next = await postJson('/config', { name });
          if (next && typeof next === 'object') setStatus(next);
          setNameNote(t('advSaved'));
        } catch (error) {
          setNameNote(`${t('advSaveFailed')}：${String((error && error.message) || error)}`);
        } finally {
          setNameSaving(false);
        }
      }

      /** 出站协议族放在网络卡右上角，选完即时保存。 */
      async function saveIpVersion(event) {
        const value = event && event.target ? event.target.value : 'auto';
        setAdvancedField('ip', { target: { value } });
        setIpNote('');
        try {
          const next = await postJson('/config', { ipVersionPolicy: value });
          if (next && typeof next === 'object') setStatus(next);
        } catch (error) {
          setIpNote(`${t('advSaveFailed')}：${String((error && error.message) || error)}`);
        }
      }

      /** 总控上报开关贴在配对码下面：勾上/取消即时保存，失败回滚勾选并说明原因。 */
      /** 允许配对 / 远程控制两颗开关与二维码放一起，改动即时生效。 */
      async function savePairingPolicy(event) {
        const allowed = !!(event && event.target && event.target.checked);
        try {
          const next = await postJson('/config', { pairingPolicy: allowed ? 'code' : 'deny' });
          if (next && typeof next === 'object') setStatus(next);
        } catch (error) {
          setReportNote(`${t('advSaveFailed')}：${String((error && error.message) || error)}`);
        }
      }

      async function toggleRemote(event) {
        const enabled = !!(event && event.target && event.target.checked);
        try {
          const next = await postJson('/toggle', { enabled });
          if (next && typeof next === 'object') {
            setStatus(next);
            // 宿主已落盘、但下发给 sidecar 那一步失败时会带 applyError：这时候说「已开启」
            // 就是骗人，如实报失败并把原因带上（2026-12-07 随总开关搬进设置页一起守）。
            const applyError = typeof next.applyError === 'string' ? next.applyError : '';
            setReportNote(applyError ? `${t('advSaveFailed')}：${applyError}` : '');
          }
        } catch (error) {
          setReportNote(`${t('advSaveFailed')}：${String((error && error.message) || error)}`);
        }
      }

      async function saveReport(event) {
        const enabled = !!(event && event.target && event.target.checked);
        const previous = advancedDraft.report;
        setAdvancedField('report', event);
        setReportNote('');
        try {
          const next = await postJson('/config', { controlReportEnabled: enabled });
          if (next && typeof next === 'object') setStatus(next);
        } catch (error) {
          setAdvancedField('report', { target: { type: 'checkbox', checked: previous } });
          setReportNote(`${t('advSaveFailed')}：${String((error && error.message) || error)}`);
        }
      }

      /**
       * 设置页改「总控地址」：空串 = 清掉回落到环境变量 DSH_CONTROL_URL。
       * 宿主落盘后经 applyServices → control.sync() 立即按新地址重拨，不需要重启。
       */
      async function saveControlUrl() {
        const next = String(advancedDraft.controlUrl || '').trim();
        setReportNote('');
        try {
          const view = await postJson('/config', { controlUrl: next });
          if (view && typeof view === 'object') {
            setStatus(view);
            if (typeof view.controlUrl === 'string') {
              setAdvancedDraft((current) => ({ ...current, controlUrl: view.controlUrl }));
            }
          }
        } catch (error) {
          setReportNote(`${t('advSaveFailed')}：${String((error && error.message) || error)}`);
        }
      }

      async function afterAction() {
        try {
          const next = await call('/status');
          if (next && typeof next === 'object') setStatus(next);
        } catch { /* 动作已完成，状态刷新失败不改变结果 */ }
      }

      function cfField(key, event) {
        const value = event && event.target ? event.target.value : '';
        setCfForm((current) => ({ ...current, [key]: value }));
      }

      async function loadFrp() {
        setFrpBusy(true);
        setFrpNote('');
        try {
          const body = await call('/frp/config');
          setFrpText(typeof body.config === 'string' ? body.config : '');
          setFrpNote(t('frpLoaded'));
        } catch (error) {
          setFrpNote(`${t('frpFailed')}：${String((error && error.message) || error)}`);
        } finally {
          setFrpBusy(false);
        }
      }

      async function startFrp() {
        setFrpBusy(true);
        setFrpNote('');
        try {
          let config = frpText.trim();
          if (!config) {
            const body = await call('/frp/config');
            config = typeof body.config === 'string' ? body.config.trim() : '';
            if (config) setFrpText(config);
          }
          if (!config) {
            setFrpNote(t('frpUnavailable'));
            return;
          }
          await savePathIfChanged(directDraft.frpc, 'localFrpcPath');
          const body = await postJson('/frp/import', { config });
          setFrpNote(body && body.ok ? t('frpSaved') : t('frpFailed'));
          await afterAction();
        } catch (error) {
          setFrpNote(`${t('frpFailed')}：${String((error && error.message) || error)}`);
        } finally {
          setFrpBusy(false);
        }
      }

      async function stopFrp() {
        setFrpBusy(true);
        setFrpNote('');
        try {
          await postJson('/frp/stop', {});
          setFrpNote(t('frpStop'));
          await afterAction();
        } catch (error) {
          setFrpNote(`${t('frpFailed')}：${String((error && error.message) || error)}`);
        } finally {
          setFrpBusy(false);
        }
      }

      async function toggleP2P(enabled) {
        setP2pBusy(true);
        setP2pNote('');
        try {
          const reply = await postJson('/p2p/enabled', { enabled });
          setP2pState(reply && reply.status ? reply.status : null);
        } catch (error) {
          setP2pNote(`${t('advSaveFailed')}：${String((error && error.message) || error)}`);
        } finally {
          setP2pBusy(false);
        }
      }

      async function toggleTailcat(enabled) {
        setTailcatBusy(true);
        setTailcatNote('');
        try {
          const reply = await postJson('/tailcat/enabled', { enabled });
          setTailcatView(reply && typeof reply === 'object' ? reply : null);
        } catch (error) {
          setTailcatNote(`${t('advSaveFailed')}：${String((error && error.message) || error)}`);
        } finally {
          setTailcatBusy(false);
        }
      }

      async function revokeTailcat(client) {
        if (!client) return;
        setTailcatBusy(true);
        setTailcatNote('');
        try {
          const reply = await postJson('/tailcat/revoke', { client });
          setTailcatView(reply && typeof reply === 'object' ? reply : null);
        } catch (error) {
          setTailcatNote(`${t('advSaveFailed')}：${String((error && error.message) || error)}`);
        } finally {
          setTailcatBusy(false);
        }
      }

      async function quickTunnel(action) {
        setCfBusy(true);
        setCfNote('');
        try {
          await postJson(`/api/cloudflare/${action}`, {});
          await afterAction();
        } catch (error) {
          setCfNote(`${t('cfQuickFailed')}：${String((error && error.message) || error)}`);
        } finally {
          setCfBusy(false);
        }
      }

      async function connectNamed() {
        const hostname = cfForm.hostname.trim();
        const body = { mode: cfForm.mode === 'api' ? 'api' : 'token', hostname, localPort: Number(cfForm.localPort) || 0 };
        const token = cfForm.token.trim();
        if (!hostname || !token) {
          setCfNote(t('cfFailed'));
          return;
        }
        if (body.mode === 'token') body.tunnelToken = token;
        else {
          body.apiToken = token;
          body.accountId = cfForm.accountId.trim();
          body.zoneId = cfForm.zoneId.trim();
          if (!body.accountId || !body.zoneId) {
            setCfNote(t('cfFailed'));
            return;
          }
        }
        setCfBusy(true);
        setCfNote('');
        try {
          await savePathIfChanged(directDraft.cloudflared, 'localCloudflaredPath');
          await postJson('/api/cloudflare/named/configure', body);
          await postJson('/api/cloudflare/named/start', {});
          setCfRemoveArmed(false);
          setCfNote(t('cfConnect'));
          await afterAction();
        } catch (error) {
          setCfNote(`${t('cfFailed')}：${String((error && error.message) || error)}`);
        } finally {
          setCfBusy(false);
        }
      }

      async function disconnectNamed() {
        setCfBusy(true);
        setCfNote('');
        try {
          await postJson('/api/cloudflare/named/disconnect', {});
          await afterAction();
        } catch (error) {
          setCfNote(`${t('cfFailed')}：${String((error && error.message) || error)}`);
        } finally {
          setCfBusy(false);
        }
      }

      async function removeNamed() {
        if (!cfRemoveArmed) {
          setCfRemoveArmed(true);
          setCfNote(t('cfRemoveConfirm'));
          return;
        }
        setCfBusy(true);
        setCfNote('');
        try {
          await postJson('/api/cloudflare/named/remove', { confirm: true });
          setCfRemoveArmed(false);
          await afterAction();
        } catch (error) {
          setCfNote(`${t('cfFailed')}：${String((error && error.message) || error)}`);
          setCfRemoveArmed(false);
        } finally {
          setCfBusy(false);
        }
      }

      /**
       * 拨侧边栏入口的开关。先改共享状态让图标当场跟着变，再落盘；写失败就还原并说清原因。
       */
      async function toggleIcon() {
        const before = { ...icons };
        const next = { ...before, phone: !before.phone };
        footerIconsTouched = true;
        setFooterIcons(next);
        setIconError('');
        try {
          await postJson('/config', { desktopPhoneIcon: next.phone });
        } catch (error) {
          setFooterIcons(before);
          setIconError(`${t('iconSaveFailed')}：${String((error && error.message) || error)}`);
        }
      }

      const paired = !!(status && typeof status.lastPairingAt === 'number' && status.lastPairingAt > 0);
      const lanPort = status && status.lan && typeof status.lan.port === 'number' ? status.lan.port : '';
      const addressRows = status
        ? [
          [t('addrRelay'), typeof status.relayUrl === 'string' ? status.relayUrl : ''],
          [t('addrPanel'), typeof status.panelUrl === 'string' ? status.panelUrl : ''],
          [t('addrReport'), typeof status.controlReportTargetUrl === 'string' ? status.controlReportTargetUrl : ''],
        ].filter(([, value]) => value !== '')
        : [];
      const frpState = status && status.frp ? (status.frp.running ? t('netRunning') : t('netStopped')) : '';
      const cfState = status && status.cloudflare ? (status.cloudflare.running ? t('netRunning') : t('netStopped')) : '';
      const frp = status && status.frp && typeof status.frp === 'object' ? status.frp : null;
      const frpLine = !frp ? t('frpUnavailable')
        : frp.running ? `${t('netRunning')}${frp.remoteAddress ? ` · ${frp.remoteAddress}` : ''}`
        : frp.error ? `${t('netStopped')} · ${frp.error}`
        : t('netStopped');
      const cf = status && status.cloudflare && typeof status.cloudflare === 'object' ? status.cloudflare : null;
      const cfLine = !cf ? t('cfUnavailable')
        : cf.available === false ? t('cfUnavailable')
        : cf.error ? `${t('netStopped')} · ${cf.error}`
        : cf.running ? `${t('netRunning')}${cf.url ? ` · ${cf.url}` : ''}`
        : cf.starting ? t('cfStarting')
        : cf.retrying ? t('cfRetrying')
        : cf.waitingForPort ? t('cfWaitingPort')
        : t('netStopped');
      const named = status && status.cloudflareNamed && typeof status.cloudflareNamed === 'object' ? status.cloudflareNamed : null;
      const namedLine = named && named.configured
        ? `${t('cfConfigured')} · ${named.hostname || ''}${named.state ? ` · ${named.state}` : ''}${named.url ? ` · ${named.url}` : ''}`
        : '';

      const p2p = p2pState;
      const p2pLine = !p2p
        ? '—'
        : p2p.available === false
          ? t('p2pUnavailable')
          : p2p.enabled !== true
            ? t('p2pDisabled')
            : p2p.path === 'direct'
              ? t('p2pReady')
              : p2p.path === 'failed'
                ? t('p2pFailed')
                : p2p.started === true
                  ? t('p2pPunching')
                  : t('p2pWaiting');
      const p2pPathText = !p2p || !p2p.path ? ''
        : p2p.path === 'direct' ? t('p2pPathDirect')
        : p2p.path === 'failed' ? t('p2pPathFailed')
        : p2p.path === 'punching' ? t('p2pPathPunching')
        : p2p.path === 'waiting' ? t('p2pPathWaiting')
        : t('p2pPathUnknown');
      const p2pCandidates = p2p && Array.isArray(p2p.candidates) ? p2p.candidates.filter(Boolean) : [];
      const tailcat = tailcatView && tailcatView.status ? tailcatView.status : null;
      const tailcatClients = tailcatView && Array.isArray(tailcatView.allowedClients) ? tailcatView.allowedClients : [];
      const tailcatLine = !tailcat
        ? '—'
        : tailcat.available === false
          ? t('tailcatUnavailable')
          : tailcat.enabled !== true
            ? t('tailcatDisabled')
            : tailcat.error
              ? t('tailcatError')
              : tailcat.ready === true
                ? t('tailcatReady')
                : t('tailcatStarting');

      /* ── 远程电脑列表的展示口径 ────────────────────────────────────────────
       * 与 React 面板的 RemoteComputersCard 保持一致：状态按「授权撤销 > 到期 > 宿主状态」
       * 覆盖，只有 attached（桌面窗口正连着）才算「窗口已打开」；线路档位 auto 走自动选路，
       * 其余档位只能用宿主给出的 routes 里出现过的通道。
       */
      const remoteStamp = remote.fetchedAt || Date.now();
      const remoteNow = remote.serverNow ? remote.serverNow + Math.max(0, Date.now() - remoteStamp) : Date.now();
      const remoteChannelText = (channel) => {
        if (!channel) return '';
        const key = REMOTE_CHANNEL_KEYS[channel];
        return key ? t(key) : String(channel);
      };
      const remoteStateOf = (device) => {
        if (!device) return 'idle';
        if (device.state === 'revoked') return 'revoked';
        const expiresAt = Number(device.expiresAt) || 0;
        if (device.state === 'expired' || (expiresAt > 0 && expiresAt <= remoteNow)) return 'expired';
        return REMOTE_STATE_KEYS[device.state] ? device.state : 'idle';
      };
      const remoteMinutesLeft = (device) => Math.max(0, Math.ceil(((Number(device && device.expiresAt) || 0) - remoteNow) / 60000));
      const remoteLeaseWarning = (device) => {
        const left = (Number(device && device.expiresAt) || 0) - remoteNow;
        return left > 0 && left <= 30 * 60 * 1000;
      };
      const remoteAuthorizedNames = new Map();
      for (const row of remote.authorizedComputers) {
        const name = String((row && row.name) || '').trim();
        if (!name) continue;
        remoteAuthorizedNames.set(name, (remoteAuthorizedNames.get(name) || 0) + 1);
      }
      const remoteHasDuplicateNames = Array.from(remoteAuthorizedNames.values()).some((count) => count > 1);
      const remoteModesOf = (device) => {
        const modes = ['auto'];
        const routes = device && Array.isArray(device.routes) ? device.routes : [];
        for (const route of routes) {
          const channel = route && typeof route.channel === 'string' ? route.channel : '';
          if (!channel || channel === 'auto' || channel === 'direct' || modes.includes(channel)) continue;
          modes.push(channel);
        }
        return modes;
      };

      /**
       * 远程控制中：这一页不配置任何东西。
       *
       * 远程网关把页面转到控制端时，控制面的写接口与状态接口一律被 `localOnly` 挡掉
       *（`local_only`）。与其摆一排读不到、按不动的配置项，不如只显示「这是哪台电脑、
       * 为什么这里不能配、输入法怎么恢复」，并给出独立窗口那条路。
       */
      if (remoteMode) {
        const meta = remoteControlMeta();
        const openWindow = () => {
          try {
            const opened = typeof window.open === 'function' ? window.open('/', '_blank', 'noreferrer') : null;
            setRemoteOpenNote(opened ? '' : t('remoteInfoPopupBlocked'));
          } catch {
            setRemoteOpenNote(t('remoteInfoPopupBlocked'));
          }
        };
        return h('div', { className: 'dshm_root' },
          h('h2', { className: 'dshm_heading' }, t('heading')),
          h('div', { className: 'dshm_card' },
            h('h3', { className: 'dshm_cardTitle' }, t('remoteModeTitle')),
            h('p', { className: 'dshm_hint' }, t('remoteModeSummary')),
            h('p', { className: 'dshm_hint' }, t('remoteModeWhy')),
            meta.computer || meta.platform
              ? h('dl', { className: 'dshm_facts' },
                meta.computer
                  ? h('div', { className: 'dshm_fact' },
                    h('dt', { className: 'dshm_factKey' }, t('remoteInfoComputer')),
                    h('dd', { className: 'dshm_factValue' }, meta.computer))
                  : null,
                meta.platform
                  ? h('div', { className: 'dshm_fact' },
                    h('dt', { className: 'dshm_factKey' }, t('remoteInfoPlatform')),
                    h('dd', { className: 'dshm_factValue dshm_factMono' }, meta.platform))
                  : null)
              : null,
            h('p', { className: 'dshm_hint' }, t('remoteInfoStepIme')),
            meta.platform === 'linux'
              ? h('p', { className: 'dshm_hint' }, t('remoteInfoStepLinux'))
              : null,
            h('div', { className: 'dshm_actions' },
              h('button', { type: 'button', className: 'dshm_btn dshm_btnPrimary', onClick: openWindow }, t('remoteInfoOpenWindow')),
              h('button', {
                type: 'button',
                className: 'dshm_btn',
                onClick: () => { try { window.location.reload(); } catch { /* 忽略 */ } },
              }, t('remoteInfoReload'))),
            remoteOpenNote ? h('p', { className: 'dshm_note' }, remoteOpenNote) : null));
      }

      return h('div', { className: 'dshm_root' },
        h('div', { className: 'dshm_headingRow' },
          h('h2', { className: 'dshm_heading' }, t('heading')),
          h('div', { className: 'dshm_tip' },
            h('button', {
              type: 'button',
              className: `dshm_btn${status && status.enabled === true ? ' dshm_btnPrimary' : ''}`,
              'aria-pressed': status && status.enabled === true ? 'true' : 'false',
              onClick: () => void toggleRemote({ target: { checked: !(status && status.enabled === true) } }),
            }, status && status.enabled === true ? t('remoteOn') : t('remoteOff')),
            h('span', { className: 'dshm_tipBubble', role: 'tooltip' }, t('remoteHint')))),
        failure
          ? h('div', { className: 'dshm_card' },
            h('p', { className: 'dshm_error' }, `${t('loadFailed')}：${failure}`))
          : null,
        // 配对：二维码由宿主生成（QRCode.toString），这里只负责摆放与勾选。
        h('div', { className: 'dshm_card' },
          h('h3', { className: 'dshm_cardTitle' }, t('pairTitle')),
          h('div', { className: 'dshm_nameRow' },
            h('label', { className: 'dshm_field' }, t('advName'),
              h('input', {
                type: 'text',
                className: 'dshm_input',
                value: advancedDraft.name,
                onChange: (event) => setAdvancedField('name', event),
              })),
            h('button', { type: 'button', className: 'dshm_btn dshm_btnPrimary', disabled: nameSaving, onClick: () => void saveName() }, t('advSave'))),
          nameNote ? h('p', { className: 'dshm_note' }, nameNote) : null,
          h('p', { className: 'dshm_hint' }, t('pairHint')),
          h('div', { className: 'dshm_pair' },
            h('div', { className: 'dshm_qrBox' },
              svg
                ? h('div', { className: 'dshm_qrSvg', dangerouslySetInnerHTML: { __html: svg } })
                : h('span', { className: 'dshm_note' }, qrBusy ? t('pairHint') : t('pairFailed'))),
            h('div', { className: 'dshm_pairSide' },
              h('p', { className: 'dshm_note' }, paired ? t('pairPaired') : t('pairWaiting')),
              h('div', { className: 'dshm_chkRow' },
                PAIRING_KEYS.map((key) => h('label', { key },
                  h('input', {
                    type: 'checkbox',
                    checked: includes.includes(key),
                    onChange: () => toggleInclude(key),
                  }),
                  t(key === 'relay' ? 'includeRelay'
                    : key === 'lan' ? 'includeLan'
                      : key === 'direct' ? 'includeDirect'
                        : key === 'ipv6' ? 'includeIpv6' : 'includeTcp')))),
              includes.length === 0 ? h('p', { className: 'dshm_note' }, t('includeNone')) : null,
              h('div', { className: 'dshm_actions' },
                h('button', {
                  type: 'button',
                  className: 'dshm_btn',
                  disabled: qrBusy || includes.length === 0,
                  onClick: () => void refreshPairing(),
                }, t('pairRefresh')))),
              h('div', { className: 'dshm_switchBlock' },
                h('label', { className: 'dshm_chkRow' },
                  h('input', {
                    type: 'checkbox',
                    checked: status ? status.pairingPolicy === 'code' : true,
                    onChange: (event) => void savePairingPolicy(event),
                  }),
                  t('advPairing')),
                h('p', { className: 'dshm_hint' }, t('pairAllowHint'))),
              h('div', { className: 'dshm_switchBlock' },
                h('label', { className: 'dshm_chkRow' },
                  h('input', {
                    type: 'checkbox',
                    checked: advancedDraft.report,
                    onChange: (event) => void saveReport(event),
                  }),
                  t('advReport')),
                h('p', { className: 'dshm_hint' }, t('advReportHint'))),
              h('label', { className: 'dshm_field dshm_fieldWide' }, t('controlUrlLabel'),
                h('input', {
                  type: 'text',
                  className: 'dshm_input',
                  value: advancedDraft.controlUrl,
                  placeholder: t('controlUrlPlaceholder'),
                  onChange: (event) => setAdvancedField('controlUrl', event),
                  onBlur: () => void saveControlUrl(),
                  onKeyDown: (event) => { if (event && event.key === 'Enter') { event.preventDefault(); void saveControlUrl(); } },
                })),
              h('p', { className: 'dshm_hint' }, t('controlUrlHint')),
              reportNote ? h('p', { className: 'dshm_note' }, reportNote) : null)),
        addressRows.length > 0
          ? h('div', { className: 'dshm_card' },
            h('h3', { className: 'dshm_cardTitle' }, t('addrTitle')),
            h('div', { className: 'dshm_addrRow dshm_addrCopy', },
              h('span', {}, t('netPortLabel')),
              lanPort === ''
                ? h('code', {}, '—')
                : h('code', {
                  className: 'dshm_copy',
                  title: t('copy'),
                  role: 'button',
                  tabIndex: 0,
                  onClick: () => void copy(String(lanPort)),
                  onKeyDown: (event) => { if (event && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); void copy(String(lanPort)); } },
                }, String(lanPort)),
              h('span', { className: 'dshm_copied' }, copied === String(lanPort) ? t('copied') : copied === '__fail' ? t('copyFailed') : '')),
            addressRows.map(([label, value]) => h('div', { key: label, className: 'dshm_addrRow dshm_addrCopy' },
              h('span', {}, label),
              h('code', {
                className: 'dshm_copy',
                title: t('copy'),
                role: 'button',
                tabIndex: 0,
                onClick: () => void copy(value),
                onKeyDown: (event) => { if (event && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); void copy(value); } },
              }, value),
              h('span', { className: 'dshm_copied' }, copied === value ? t('copied') : copied === '__fail' ? t('copyFailed') : ''))))
          : null,
        // 远程控制：一张卡里分两个方向——「控制别人」用对方给的绑定信息添加电脑；
        // 「被别人控制」是总开关 + 生成绑定信息 + 撤销授权。接口在 lib/remote/routes.cjs；
        // 远程桌面窗口不在这张卡里铺开，点「打开」交给桌面端或浏览器。
        h('div', { className: 'dshm_card' },
          h('h3', { className: 'dshm_cardTitle' }, t('rcTitle')),
          remoteNote ? h('p', { className: 'dshm_note' }, remoteNote) : null,
          h('h4', { className: 'dshm_subTitle' }, t('rcOutbound')),
          h('p', { className: 'dshm_hint' }, t('rcOutboundHint')),
          h('label', { className: 'dshm_field' }, t('rcInvite'),
            h('textarea', {
              className: 'dshm_input',
              rows: 3,
              value: remoteInvite,
              placeholder: t('rcInvitePlaceholder'),
              onChange: (event) => setRemoteInvite(event && event.target ? event.target.value : ''),
            })),
          h('div', { className: 'dshm_actions' },
            h('button', { type: 'button', className: 'dshm_btn dshm_btnPrimary', disabled: remoteBusy !== '' || remoteInvite.trim() === '', onClick: () => void addRemote() }, remoteBusy === 'add' ? t('rcAdding') : t('rcAdd'))),
          h('h4', { className: 'dshm_subTitle' }, t('rcDevices')),
          remote.devices.length === 0
            ? h('p', { className: 'dshm_note' }, t('rcEmpty'))
            : remote.devices.map((device) => {
              const state = remoteStateOf(device);
              const opened = device.attached === true && state !== 'revoked';
              const active = state !== 'revoked' && state !== 'expired';
              const minutes = remoteMinutesLeft(device);
              const modes = remoteModesOf(device);
              return h('div', { key: device.id, className: 'dshm_devRow' },
                h('div', { className: 'dshm_devMain' },
                  h('div', {}, device.name || device.instanceId || device.id),
                  h('div', { className: 'dshm_devMeta' },
                    [
                      t(REMOTE_STATE_KEYS[state] || 'rcStateIdle'),
                      opened ? t('rcAttached') : '',
                      device.channel ? remoteChannelText(device.channel) : device.mode && device.mode !== 'auto' ? remoteChannelText(device.mode) : '',
                      typeof device.latencyMs === 'number' && device.latencyMs >= 0 ? `${Math.round(device.latencyMs)}ms` : '',
                      active && device.expiresAt ? t('rcRemaining', { minutes }) : '',
                    ].filter(Boolean).join(' · ')),
                  active && remoteLeaseWarning(device) ? h('p', { className: 'dshm_note' }, t('rcExpiringSoon', { minutes })) : null,
                  state === 'expired' ? h('p', { className: 'dshm_note' }, t('rcExpiredHint')) : null,
                  device.lastError || device.lastErrorCode ? h('p', { className: 'dshm_error' }, device.lastError || t('rcFailed')) : null),
                h('div', { className: 'dshm_actions' },
                  active && modes.length > 1
                    ? h('select', {
                      className: 'dshm_headSelect',
                      value: modes.includes(device.mode) ? device.mode : 'auto',
                      disabled: remoteBusy !== '',
                      onChange: (event) => { const mode = event && event.target ? event.target.value : ''; if (mode) void remoteCommand('mode', { id: device.id, mode }, device.id); },
                    }, modes.map((mode) => h('option', { key: mode, value: mode }, remoteChannelText(mode))))
                    : null,
                  opened
                    ? null
                    : h('button', { type: 'button', className: 'dshm_btn', disabled: remoteBusy !== '' || state === 'revoked' || state === 'connecting', onClick: () => void openRemote(device.id) }, remoteBusy === `open:${device.id}` ? t('rcOpening') : t('rcOpen')),
                  opened && remoteLeaseWarning(device)
                    ? h('button', { type: 'button', className: 'dshm_btn', disabled: remoteBusy !== '', onClick: () => void remoteCommand('renew', { id: device.id }, device.id) }, t('rcRenew'))
                    : null,
                  opened
                    ? h('button', { type: 'button', className: 'dshm_btn', disabled: remoteBusy !== '', onClick: () => void remoteCommand('stop', { id: device.id }, device.id) }, t('rcStop'))
                    : null,
                  h('button', {
                    type: 'button',
                    className: 'dshm_btn',
                    disabled: remoteBusy !== '',
                    onClick: () => {
                      if (remoteArmed !== `remove:${device.id}`) { setRemoteArmed(`remove:${device.id}`); return; }
                      void remoteCommand('remove', { id: device.id }, device.id);
                    },
                  }, remoteArmed === `remove:${device.id}` ? t('rcRemoveConfirm') : t('rcRemove'))));
            }),
          h('h4', { className: 'dshm_subTitle' }, t('rcInbound')),
          h('div', { className: 'dshm_actions' },
            h('button', { type: 'button', className: 'dshm_btn dshm_btnPrimary', disabled: remoteBusy !== '', onClick: () => void mintRemote() }, remoteBusy === 'mint' ? t('rcMinting') : t('rcMint'))),
          remoteMinted
            ? h('div', { className: 'dshm_field' },
              h('div', { className: 'dshm_fieldLabel' }, t('rcMinted')),
              h('textarea', {
                className: 'dshm_input',
                rows: 3,
                readOnly: true,
                value: remoteMinted,
                onFocus: (event) => { if (event && event.target && event.target.select) event.target.select(); },
              }),
              h('div', { className: 'dshm_actions' },
                h('button', { type: 'button', className: 'dshm_btn', onClick: () => void copy(remoteMinted) }, copied === remoteMinted ? t('copied') : t('copy'))))
            : null,
          h('p', { className: 'dshm_hint' }, t('rcMintHint')),
          h('h4', { className: 'dshm_subTitle' }, t('rcAuthorized')),
          remoteHasDuplicateNames ? h('p', { className: 'dshm_note' }, t('rcSameNameHint')) : null,
          remote.authorizedComputers.length === 0
            ? h('p', { className: 'dshm_note' }, t('rcAuthorizedEmpty'))
            : remote.authorizedComputers.map((row) => h('div', { key: row.deviceId, className: 'dshm_devRow' },
              h('div', {},
                h('div', {}, row.name || row.deviceId),
                h('div', { className: 'dshm_devMeta' },
                  [row.platform || '', row.lastSeenAt ? new Date(row.lastSeenAt).toLocaleString() : ''].filter(Boolean).join(' · '))),
              h('button', {
                type: 'button',
                className: 'dshm_btn',
                disabled: remoteBusy !== '',
                onClick: () => {
                  if (remoteArmed !== `revoke:${row.deviceId}`) { setRemoteArmed(`revoke:${row.deviceId}`); return; }
                  void remoteCommand('revoke', { deviceId: row.deviceId }, row.deviceId);
                },
              }, remoteArmed === `revoke:${row.deviceId}` ? t('rcRevokeConfirm') : t('rcRevoke'))))),
        h('div', { className: 'dshm_card' },
          h('div', { className: 'dshm_cardHead' },
            h('h3', { className: 'dshm_cardTitle' }, t('netTitle')),
            h('label', { className: 'dshm_headField' }, t('advIpFamily'),
              h('select', {
                className: 'dshm_headSelect',
                value: advancedDraft.ip,
                onChange: (event) => void saveIpVersion(event),
              },
              h('option', { value: 'auto' }, t('advIpAuto')),
              h('option', { value: 'ipv4-first' }, t('advIpv4First')),
              h('option', { value: 'ipv4-only' }, t('advIpv4Only'))))),
          ipNote ? h('p', { className: 'dshm_note' }, ipNote) : null,
          h('div', { className: 'dshm_group' },
            h('h4', { className: 'dshm_subTitle' }, t('netGroupLan')),
            h('div', { className: 'dshm_switchRow' },
              h('label', { className: 'dshm_chkRow' },
                h('input', {
                  type: 'checkbox',
                  checked: lanEnabledDraft,
                  onChange: (event) => setLanEnabledDraft(!!(event && event.target && event.target.checked)),
                }),
                t('netLanEnabled')),
              h('label', { className: 'dshm_chkRow' },
                h('input', {
                  type: 'checkbox',
                  checked: lanPortFixedDraft,
                  onChange: (event) => setLanPortFixedDraft(!!(event && event.target && event.target.checked)),
                }),
                t('netLanPortFixed'))),
            h('div', { className: 'dshm_grid2' },
              h('label', { className: 'dshm_field' }, t('netPortLabel'),
                h('input', {
                  type: 'number',
                  min: 1024,
                  max: 65535,
                  className: 'dshm_input',
                  value: portDraft,
                  onChange: (event) => setPortDraft(event && event.target ? event.target.value : ''),
                })),
              h('label', { className: 'dshm_field' }, t('netIngress'),
                h('input', {
                  type: 'number',
                  min: 0,
                  max: 65535,
                  className: 'dshm_input',
                  value: ingressDraft,
                  placeholder: t('netIngressAuto'),
                  onChange: (event) => setIngressDraft(event && event.target ? event.target.value : ''),
                })),
              h('label', { className: 'dshm_field' }, t('directPreferred'),
                h('select', {
                  className: 'dshm_input',
                  value: directDraft.preferred,
                  onChange: (event) => setDirectField('preferred', event),
                },
                h('option', { value: '' }, t('directAuto')),
                (Array.isArray((addressBook || {}).lan) ? addressBook.lan : []).map((entry) => {
                  const value = entry && typeof entry === 'object' ? (entry.address || entry.host || '') : String(entry || '');
                  return value ? h('option', { key: value, value }, value) : null;
                }))))),
          h('div', { className: 'dshm_group' },
            h('h4', { className: 'dshm_subTitle' }, t('netGroupDirect')),
            h('p', { className: 'dshm_hint' }, t('directHint')),
            h('div', { className: 'dshm_grid2' },
              h('label', { className: 'dshm_field' }, t('directIpv4'),
                h('input', {
                  type: 'text',
                  className: 'dshm_input',
                  value: directDraft.ipv4,
                  placeholder: 'http://1.2.3.4:3080',
                  onChange: (event) => setDirectField('ipv4', event),
                })),
              h('label', { className: 'dshm_field' }, t('directIpv6'),
                h('input', {
                  type: 'text',
                  className: 'dshm_input',
                  value: directDraft.ipv6,
                  placeholder: 'http://[2001:db8::1]:3080',
                  onChange: (event) => setDirectField('ipv6', event),
                })),
              h('label', { className: 'dshm_field' }, t('directTcp'),
                h('input', {
                  type: 'text',
                  className: 'dshm_input',
                  value: directDraft.tcp,
                  placeholder: 'tcp://1.2.3.4:9000',
                  onChange: (event) => setDirectField('tcp', event),
                })))),
          h('div', { className: 'dshm_group' },
            h('h4', { className: 'dshm_subTitle' }, t('netGroupRelay')),
            h('div', { className: 'dshm_grid2' },
              h('label', { className: 'dshm_field' }, t('netRelayLabel'),
                h('input', {
                  type: 'text',
                  className: 'dshm_input',
                  value: relayDraft,
                  placeholder: 'https://relay.example.com',
                  onChange: (event) => setRelayDraft(event && event.target ? event.target.value : ''),
                })),
              h('label', { className: 'dshm_field' }, t('advSecret'),
                h('input', {
                  type: 'password',
                  className: 'dshm_input',
                  value: advancedDraft.secret,
                  placeholder: t('advSecretHint'),
                  onChange: (event) => setAdvancedField('secret', event),
                })))),
          h('div', { className: 'dshm_actions' },
            h('button', {
              type: 'button',
              className: 'dshm_btn dshm_btnPrimary',
              disabled: saving,
              onClick: () => void saveNetwork(),
            }, t('netSave'))),
          saveNote ? h('p', { className: 'dshm_note' }, saveNote) : null),
        status
          ? h('div', { className: 'dshm_card' },
            h('div', { className: 'dshm_cardHead' },
              h('h3', { className: 'dshm_cardTitle' }, t('frpTitle')),
              h('button', {
                type: 'button',
                className: 'dshm_btn dshm_btnPrimary',
                disabled: frpBusy || !frp || frp.available === false,
                onClick: () => void (frp && frp.running === true ? stopFrp() : startFrp()),
              }, !frp || frp.available === false
                ? t('frpUnavailable')
                : frp.running === true
                  ? t('frpDisable')
                  : t('frpStart'))),
            h('p', { className: 'dshm_note' }, frpLine),
            h('p', { className: 'dshm_hint' }, t('frpHint')),
            h('textarea', {
              className: 'dshm_input dshm_mono',
              rows: 6,
              value: frpText,
              placeholder: t('frpPlaceholder'),
              onChange: (event) => setFrpText(event.target.value),
            }),
            h('label', { className: 'dshm_field' }, t('directFrpc'),
              h('input', {
                type: 'text',
                className: 'dshm_input',
                value: directDraft.frpc,
                placeholder: t('directAuto'),
                onChange: (event) => setDirectField('frpc', event),
              })),
            h('div', { className: 'dshm_actions dshm_actionsGap' },
              h('button', { type: 'button', className: 'dshm_btn', disabled: frpBusy, onClick: () => void loadFrp() }, t('frpLoad'))),
            frpNote ? h('p', { className: 'dshm_note' }, frpNote) : null)
          : null,
        status
          ? h('div', { className: 'dshm_card' },
            h('div', { className: 'dshm_cardHead' },
              h('h3', { className: 'dshm_cardTitle' }, t('cfTitle'))),
            h('div', { className: 'dshm_subHead' },
              h('h4', { className: 'dshm_subTitle' }, t('cfQuick')),
              h('button', {
                type: 'button',
                className: 'dshm_btn dshm_btnPrimary',
                disabled: cfBusy || !cf || cf.available === false || cf.starting === true || cf.retrying === true || cf.waitingForPort === true,
                onClick: () => void quickTunnel(cf.running ? 'stop' : 'start'),
              }, !cf || cf.available === false
                ? t('cfUnavailable')
                : cf.running
                  ? t('cfQuickStop')
                  : (cf.starting === true || cf.retrying === true || cf.waitingForPort === true)
                    ? t('cfStarting')
                    : t('cfQuickStart'))),
            h('div', { className: 'dshm_addrRow' },
              h('span', {}, t('cfStateLabel')),
              h('span', {}, cfLine)),
            h('p', { className: 'dshm_hint' }, t('cfQuickHint')),
            h('div', { className: 'dshm_group' },
              h('div', { className: 'dshm_subHead' },
                h('h4', { className: 'dshm_subTitle', title: t('cfNamedHint') }, t('cfNamed')),
                h('button', {
                  type: 'button',
                  className: 'dshm_btn dshm_btnPrimary',
                  disabled: cfBusy,
                  onClick: () => void (named && named.running === true ? disconnectNamed() : connectNamed()),
                }, named && named.running === true ? t('cfDisconnect') : t('cfConnect'))),
              namedLine
                ? h('div', { className: 'dshm_addrRow' }, h('span', {}, t('cfStateLabel')), h('span', {}, namedLine))
                : null,
            h('div', { className: 'dshm_grid2' },
              h('label', { className: 'dshm_field' },
                h('span', null, t('cfMode')),
                h('select', {
                  className: 'dshm_input',
                  value: cfForm.mode,
                  onChange: (event) => cfField('mode', event),
                },
                h('option', { value: 'token' }, t('cfModeToken')),
                h('option', { value: 'api' }, t('cfModeApi')))),
              h('label', { className: 'dshm_field' },
                h('span', null, cfForm.mode === 'api' ? t('cfApiToken') : t('cfToken')),
                h('input', {
                  className: 'dshm_input',
                  type: 'password',
                  title: t('cfNamedHint'),
                  value: cfForm.token,
                  onChange: (event) => cfField('token', event),
                })),
              h('label', { className: 'dshm_field' },
                h('span', null, t('cfHostname')),
                h('input', {
                  className: 'dshm_input',
                  value: cfForm.hostname,
                  placeholder: 'mobile.example.com',
                  onChange: (event) => cfField('hostname', event),
                })),
              h('label', { className: 'dshm_field' },
                h('span', null, t('cfLocalPort')),
                h('input', {
                  className: 'dshm_input',
                  type: 'number',
                  min: 0,
                  max: 65535,
                  value: cfForm.localPort,
                  onChange: (event) => cfField('localPort', event),
                })),
              cfForm.mode === 'api'
                ? h('label', { className: 'dshm_field' },
                  h('span', null, t('cfAccount')),
                  h('input', { className: 'dshm_input', value: cfForm.accountId, onChange: (event) => cfField('accountId', event) }))
                : null,
              cfForm.mode === 'api'
                ? h('label', { className: 'dshm_field' },
                  h('span', null, t('cfZone')),
                  h('input', { className: 'dshm_input', value: cfForm.zoneId, onChange: (event) => cfField('zoneId', event) }))
                : null),
            h('label', { className: 'dshm_field' }, t('directCloudflared'),
              h('input', {
                type: 'text',
                className: 'dshm_input',
                value: directDraft.cloudflared,
                placeholder: t('directAuto'),
                onChange: (event) => setDirectField('cloudflared', event),
              })),
            h('div', { className: 'dshm_actions' },
              named && named.configured
                ? h('button', { type: 'button', className: 'dshm_btn', disabled: cfBusy, title: t('cfNamedHint'), onClick: () => void removeNamed() }, cfRemoveArmed ? t('cfRemoveConfirm') : t('cfRemove'))
                : null)),
            cfNote ? h('p', { className: 'dshm_note' }, cfNote) : null)
          : null,
        h('div', { className: 'dshm_card' },
          h('div', { className: 'dshm_cardHead' },
            h('h3', { className: 'dshm_cardTitle' }, t('p2pTitle')),
            h('button', {
              type: 'button',
              className: 'dshm_btn dshm_btnPrimary',
              disabled: p2pBusy || !p2p || p2p.available === false,
              onClick: () => void toggleP2P(!(p2p && p2p.enabled === true)),
            }, !p2p || p2p.available === false
              ? t('p2pUnavailable')
              : p2p.enabled === true
                ? t('p2pDisable')
                : t('p2pEnable'))),
          h('p', { className: 'dshm_hint' }, t('p2pHint')),
          h('div', { className: 'dshm_addrRow' },
            h('span', {}, t('p2pStateLabel')),
            h('span', {}, p2pLine)),
          p2pPathText
            ? h('div', { className: 'dshm_addrRow' }, h('span', {}, t('p2pPath')), h('span', {}, p2pPathText))
            : null,
          p2p && p2p.publicKey
            ? h('div', { className: 'dshm_addrRow' },
              h('span', {}, t('p2pPublicKey')),
              h('code', { className: 'dshm_key', title: p2p.publicKey }, String(p2p.publicKey).slice(0, 12) + '…' + String(p2p.publicKey).slice(-4)))
            : null,
          h('div', { className: 'dshm_addrRow' },
            h('span', {}, t('p2pCandidates')),
            h('span', {}, String(p2pCandidates.length))),
          p2pCandidates.length === 0
            ? h('p', { className: 'dshm_note' }, t('p2pNoCandidates'))
            : p2pCandidates.map((candidate) => h('div', { key: candidate, className: 'dshm_devRow' },
              h('code', { className: 'dshm_key', title: candidate }, candidate))),
          p2p && p2p.detail
            ? h('div', { className: 'dshm_addrRow' }, h('span', {}, t('p2pDetail')), h('span', {}, p2p.detail))
            : null,
          p2p && p2p.error ? h('p', { className: 'dshm_note' }, `${t('p2pFailed')}：${p2p.error}`) : null,
          p2pNote ? h('p', { className: 'dshm_note' }, p2pNote) : null),
        h('div', { className: 'dshm_card' },
          h('div', { className: 'dshm_cardHead' },
            h('h3', { className: 'dshm_cardTitle' }, t('tailcatTitle')),
            h('button', {
              type: 'button',
              className: 'dshm_btn dshm_btnPrimary',
              disabled: tailcatBusy || !tailcat || tailcat.available === false,
              onClick: () => void toggleTailcat(!(tailcat && tailcat.enabled === true)),
            }, !tailcat || tailcat.available === false
              ? t('tailcatUnavailable')
              : tailcat.enabled === true
                ? t('tailcatDisable')
                : t('tailcatEnable'))),
          h('p', { className: 'dshm_hint' }, t('tailcatHint')),
          h('div', { className: 'dshm_addrRow' },
            h('span', {}, t('tailcatStateLabel')),
            h('span', {}, tailcatLine)),
          h('div', { className: 'dshm_addrRow' },
            h('span', {}, t('tailcatAddress')),
            h('code', { className: 'dshm_key' }, tailcat && tailcat.address ? tailcat.address : t('tailcatNoAddress'))),
          h('div', { className: 'dshm_addrRow' },
            h('span', {}, t('tailcatPaired')),
            h('span', {}, String(tailcat && Number(tailcat.paired) || 0))),
          tailcatClients.length === 0
            ? h('p', { className: 'dshm_note' }, t('tailcatNoClients'))
            : tailcatClients.map((client) => h('div', { key: client, className: 'dshm_devRow' },
              h('code', { className: 'dshm_key', title: client }, client.length > 16 ? `${client.slice(0, 12)}…${client.slice(-4)}` : client),
              h('button', { type: 'button', className: 'dshm_btn', disabled: tailcatBusy, onClick: () => void revokeTailcat(client) }, t('tailcatRevoke')))),
          tailcatNote ? h('p', { className: 'dshm_note' }, tailcatNote) : null),
        h('div', { className: 'dshm_card' },
          h('h3', { className: 'dshm_cardTitle' }, t('devTitle')),
          deviceError ? h('p', { className: 'dshm_note' }, deviceError) : null,
          !devices || devices.length === 0
            ? h('p', { className: 'dshm_note' }, t('devEmpty'))
            : devices.map((device) => h('div', { key: device.deviceId, className: 'dshm_devRow' },
              h('div', {},
                h('div', {}, device.model || device.name || device.deviceId),
                h('div', { className: 'dshm_devMeta' },
                  [device.platform, device.osVersion, device.appVersion].filter(Boolean).join(' · '))),
              h('button', {
                type: 'button',
                className: 'dshm_btn',
                disabled: revoking === device.deviceId,
                onClick: () => void revoke(device.deviceId),
              }, revoking === device.deviceId ? t('devRevoking') : t('devRevoke'))))),
        // 侧边栏入口开关：手机与电脑的信息都在同一张状态页里，只留一颗图标。
        h('div', { className: 'dshm_card' },
          h('h3', { className: 'dshm_cardTitle' }, t('iconsTitle')),
          h('p', { className: 'dshm_hint' }, t('iconsHint')),
          h('div', { className: 'dshm_iconRow' },
            h('span', {}, t('iconPhone')),
            h('button', {
              type: 'button',
              className: 'dshm_iconSwitch',
              role: 'switch',
              'aria-checked': icons.phone ? 'true' : 'false',
              'aria-label': t('iconPhone'),
              onClick: () => void toggleIcon(),
            }, t(icons.phone ? 'iconShown' : 'iconHidden'))),
          iconError ? h('p', { className: 'dshm_error' }, iconError) : null));
    }

    /* ── 聊天嵌入页：把网页定位到顶栏那条会话 ───────────────────────────────
     * 官方整页没选工作区时停在欢迎页。App 在页面启动前写下目标会话号，
     * 这里照 liveshare 的 viewer-session 做：等会话清单出现它，再用 uiWorkspace 打开。
     * 打开会让清单再通知一次，所以订阅回调里必须先退订再打开，且只开一次。
     * 回报仍走 App 认的那一个 kind；没有目标、或服务没就位都不回报，免得被当成失败盖住整页。
     */
    const CHAT_EMBED_KIND = 'dsh-chat-embed';
    /** 等清单出现目标的最长时间：九秒够页面把工作区与会话清单拉起来。 */
    const CHAT_EMBED_WAIT_MS = 9000;
    /**
     * 打开之后再盯住主视图的时长与节拍。
     *
     * 网页端启动时会把「上次那条会话」摆回主视图（选择记在本地，页面每加载一次就恢复一次），
     * 页面装载的那几趟（第一次打开、换电脑、点重试）都会跑到它。打开只是把主视图指过去，
     * 不等于停在那儿：窗口内每一拍复核一次，被抢回去就再指一次。窗口走完停在哪就是哪，按
     * 那一刻回报。
     */
    const CHAT_EMBED_HOLD_TICKS = 10;
    const CHAT_EMBED_HOLD_STEP_MS = 150;
    function openEmbeddedSession(ctx) {
      const target = globalThis.__DSH_CHAT_EMBED_TARGET__;
      if (!ctx || typeof ctx.inject !== 'function') return;
      const sessionId = target && typeof target.sessionId === 'string' ? target.sessionId : '';
      // 本插件是 immediately 那一档，apply 时 ctx.get 还看不见宿主稍后才提供的 sessions
      // （绿点两条同步当初就是被这点坑过，才统一改走 ctx.inject）。liveshare 的 viewer
      // 插件同样把 sessions 与 uiWorkspace 列进 inject 才读清单、打开会话。这里等两者
      // 就位，拿到的是带服务的子 ctx；没就位就一直不回调，安静降级，不回报也不抛。
      ctx.inject(['sessions', 'uiWorkspace'], (scope) => {
        scope.effect(() => {
          // 入口一直挂着，装载时目标为空也照挂：App 切会话走这个入口进来，会话还没建出来的
          // 新会话页切到网页模式时，也靠它稍后补一个目标。
          installEmbedOpener(scope);
          if (sessionId) openEmbeddedTarget(scope, sessionId);
          return () => {
            disposeEmbedTask();
            const win = typeof window !== 'undefined' ? window : null;
            if (win) {
              try { delete win.__DSH_CHAT_EMBED_OPEN__; } catch { /* 删不掉不影响会话本身 */ }
            }
          };
        }, 'mobile-plugin: 打开聊天嵌入页目标会话');
      });
    }

    /** 正在跑的那一次定位。换目标时把上一次的等待与盯住收掉，免得两趟抢同一条会话。 */
    let embedTask = null;

    function disposeEmbedTask() {
      const task = embedTask;
      embedTask = null;
      if (task) task.dispose();
    }

    /**
     * 页面里那个「换到这条会话」的入口。
     *
     * App 切会话不再重建 WebView（页面因此不重新加载，也就不会触发网页端启动时那次会话恢复），
     * 改由它在页面里调这个入口把新目标送进来。同名入口只留最新一个。
     */
    function installEmbedOpener(scope) {
      const win = typeof window !== 'undefined' ? window : null;
      if (!win) return;
      try {
        win.__DSH_CHAT_EMBED_OPEN__ = (next) => {
          if (typeof next !== 'string' || next === '') return;
          openEmbeddedTarget(scope, next);
        };
      } catch { /* 挂不上入口：这一趟就只剩装载时那一次定位 */ }
    }

    /** 清单与导航就位后：等目标出现，退订再打开一次，盯住它，并按原 kind 回报 App。 */
    function openEmbeddedTarget(scope, sessionId) {
      const sessions = scope.sessions;
      const uiWorkspace = scope.uiWorkspace;
      if (!sessions || !sessions.list || typeof sessions.list.subscribe !== 'function'
        || typeof sessions.list.getSnapshot !== 'function'
        || !uiWorkspace || typeof uiWorkspace.openSession !== 'function') return;
      disposeEmbedTask();
      embedTask = armEmbeddedTarget(sessions, uiWorkspace, sessionId);
    }

    /** 一次定位：返回一个随时能收掉的任务（换目标、页面卸载都走它）。 */
    function armEmbeddedTarget(sessions, uiWorkspace, sessionId) {
      const win = typeof window !== 'undefined' ? window : null;

      const post = (located) => {
        try {
          const bridge = win && win.ReactNativeWebView;
          if (bridge && typeof bridge.postMessage === 'function') {
            bridge.postMessage(JSON.stringify({ kind: CHAT_EMBED_KIND, sessionId, located: Boolean(located) }));
          }
        } catch { /* 桌面网页里没有 WebView 桥：回报不到也不影响会话本身 */ }
      };
      const listed = () => {
        try {
          const snapshot = sessions.list.getSnapshot();
          return !!(snapshot && snapshot.byId && snapshot.byId[sessionId]);
        } catch {
          return false;
        }
      };

      /** 目标此刻是不是网页的主视图。网页端把「当前会话」记在清单条目的 `retainedBy.mainView` 上。 */
      const isMain = () => {
        try {
          const entry = sessions.list.getSnapshot().byId[sessionId];
          return !!entry && !!(entry.retainedBy && entry.retainedBy.mainView > 0);
        } catch {
          return false;
        }
      };

      let done = false;
      let opened = false;
      let unsubscribe = null;
      let timer = null;
      let holdTimer = null;
      let ticks = 0;
      const clearTimers = () => {
        if (timer !== null && win && typeof win.clearTimeout === 'function') win.clearTimeout(timer);
        if (holdTimer !== null && win && typeof win.clearTimeout === 'function') win.clearTimeout(holdTimer);
        timer = null;
        holdTimer = null;
      };
      const settle = (located) => {
        if (done) return;
        done = true;
        clearTimers();
        if (typeof unsubscribe === 'function') unsubscribe();
        post(located);
      };
      /** 把主视图指到目标；宿主没给这个方法就由调用方收成一次「没定位到」。 */
      const point = () => {
        try {
          uiWorkspace.openSession(sessionId);
          return true;
        } catch {
          return false;
        }
      };
      /**
       * 盯住主视图直到窗口走完。
       *
       * 每一拍先看目标还在不在主视图上，网页端那次恢复把它顶掉时就再指一次。读不到那一格
       * （宿主没这个字段）同样按「不在」处理，于是每拍补指一次 —— 那不过是一次重复打开，
       * 同一条会话重复打开是幂等的。
       */
      const hold = () => {
        if (!isMain() && !point()) {
          settle(false);
          return;
        }
        if (ticks <= 0) {
          settle(true);
          return;
        }
        ticks -= 1;
        if (win && typeof win.setTimeout === 'function') {
          holdTimer = win.setTimeout(hold, CHAT_EMBED_HOLD_STEP_MS);
        } else {
          settle(true);
        }
      };
      const finish = (located) => {
        if (done || opened) return;
        opened = true;
        // 退订要赶在打开之前：打开会再次通知清单，留着监听器会重进自己直到栈溢出。
        if (typeof unsubscribe === 'function') unsubscribe();
        if (!located || !point()) {
          settle(false);
          return;
        }
        ticks = CHAT_EMBED_HOLD_TICKS;
        hold();
      };
      const onListed = () => {
        if (done || opened || !listed()) return;
        finish(true);
      };
      if (listed()) {
        finish(true);
      } else {
        unsubscribe = sessions.list.subscribe(onListed);
        if (win && typeof win.setTimeout === 'function') {
          timer = win.setTimeout(() => finish(false), CHAT_EMBED_WAIT_MS);
        }
      }
      return {
        dispose() {
          done = true;
          clearTimers();
          if (typeof unsubscribe === 'function') unsubscribe();
        },
      };
    }

    /** 每个提供方独立持有声明；旧撤销函数不能碰到重载后的新声明。 */
    function provideMobileChatEmbed(ctx) {
      const candidate = globalThis.__DSH_MOBILE_CHAT_EMBED__;
      const bridge = candidate && candidate.version === 1 && candidate.surface === 'chat'
        && typeof candidate.setTopBarVisible === 'function' ? candidate : null;
      const claims = new Set();
      let disposed = false;
      const service = {
        isEmbedded: () => Boolean(bridge && !disposed),
        keepTopBar() {
          if (!bridge || disposed) return () => {};
          const claim = {};
          claims.add(claim);
          if (claims.size === 1) bridge.setTopBarVisible(true);
          return () => {
            if (disposed || !claims.delete(claim)) return;
            if (claims.size === 0) bridge.setTopBarVisible(false);
          };
        },
      };
      ctx.effect(() => () => {
        disposed = true;
        const hadClaims = claims.size > 0;
        claims.clear();
        if (bridge && hadClaims) bridge.setTopBarVisible(false);
      }, 'mobile-plugin: chat embed top bar');
      ctx.provide('mobileChatEmbed', service);
    }

    return {
      // slots：注册设置项与侧边栏那颗图标，由 @deepseek-ai/dsh-client-ui-renderer 提供（它的
      // SlotRegistry 继承 dsh-client-ui-slots 的 SlotCore，再以 `super(ctx, "slots")` 暴露服务）。
      // locale：字典，由 @deepseek-ai/dsh-client-locale 提供。
      // 这两个服务名对应 package.json 里 dsh.client.inject 注入的两个包。
      inject: ['slots', 'locale'],
      apply(ctx) {
        provideMobileChatEmbed(ctx);
        ctx.effect(() => {
          const offDictionary = ctx.locale.register(NS, DICT);
          const offFeedbackDictionary = ctx.locale.register(FEEDBACK_NS, FEEDBACK_DICT);
          return () => {
            if (typeof offDictionary === 'function') offDictionary();
            if (typeof offFeedbackDictionary === 'function') offFeedbackDictionary();
          };
        }, 'mobile-plugin: settings dictionaries');
        const t = ctx.locale.bind(NS);
        const tf = ctx.locale.bind(FEEDBACK_NS);
        installPluginPages(ctx, t);
        captureSessions(ctx);
        openEmbeddedSession(ctx);
        startDesktopReadSync(ctx);
        startReadReceiptSync(ctx);
        startClientHalfReport(ctx);
        // 设置里那一项：外壳声明 `settings.section`（设置菜单里的顶层一项），先声明后注册 ——
        // 外壳可能比我们晚一步声明它。跟内置插件页的页签是两回事：这一项是自己的设置页。
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'mobile',
          order: 20,
          label: () => t('nav'),
          locale: NS,
          inject: () => ({ t }),
        }, MobileSettingsSection));
        // 那一项的导航图标：不注册的话外壳会把它画成设置齿轮（见 MobileSectionIcon 注释）。
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'mobile',
          locale: NS,
        }, MobileSectionIcon));
        // 侧边栏底部那颗手机图标：它是设置那一项的快捷方式，进的是同一个页面。走外壳给插件
        // 留的动作位注册（`name` 与 `inject()` 的路径必须是同一个槽名，改一处不报错、只是
        // 静默挂不上）；展开态再自己插进设置那一行，细节见 `MobileWebEntry` 上面那段注释。
        ctx.slots.inject(FOOTER_SLOT, () => ctx.slots.register({
          name: FOOTER_SLOT,
          id: 'mobile-web',
          order: 10,
          label: () => t('footerOpen'),
          locale: NS,
          inject: () => ({ t, tf }),
        }, MobileWebEntry));
      },
    };
  },
});
