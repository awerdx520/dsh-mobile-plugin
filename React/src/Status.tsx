/**
 * 状态页（`/api/relay/panel/status`）：DSH 侧边栏那颗手机图标点开的那一窗。
 *
 * **只读。** 连接状态、已绑定设备、连接地址三块事实，一个能改配置的控件都不画：远程控制
 * 开关、配对二维码、网络与中转、设备解绑统统在 DSH 的「设置 → 移动端」那一页
 * （`lib/client.js` 的 `MobileSettingsSection`）。侧边栏图标从此只是「看一眼现在怎么样」。
 *
 * 轮询口径与控制台一致：整页用 `pageVisible()` 判「现在该不该跑」（父窗口收起时通知，
 * 见 `lib/embed-visibility.ts`），设备卡自己那条 3 秒轮询由它自己带；这里晚 1.5 秒起跑，
 * 两条错开相位，不跟设备卡同拍。
 */
import { Alert, AlertDescription, AlertIcon, AlertTitle } from '@appica/ui-react/alert'
import { Badge } from '@appica/ui-react/badge'
import { Card, CardHeader, CardTitle } from '@appica/ui-react/card'
import { Spinner } from '@appica/ui-react/spinner'
import { useCallback, useEffect, useState } from 'react'

import { AiDiagnosisButton } from './components/AiDiagnosisButton.tsx'
import { ConnectionCard } from './components/ConnectionCard.tsx'
import { DevicesCard, relativeText } from './components/DevicesCard.tsx'
import { Dot, InfoList, InfoRow } from './components/InfoRow.tsx'
import { NetworkPanel } from './components/NetworkPanel.tsx'
import { PanelWindowActions } from './components/PanelWindowActions.tsx'
import { ConsoleThemeToggle } from './components/ThemeToggle.tsx'
import { apiGet, errorText, type AddressBook, type StatusView } from './lib/api.ts'
import type { AuthorizedComputer, RemoteComputer, RemoteComputerList } from './lib/remote-computers.ts'
import { pageVisible } from './lib/embed-visibility.ts'
import type { Tone } from './lib/format.ts'
import { t } from './lib/i18n/index.ts'

/** 状态轮询间隔：与控制台同一条 3 秒。 */
const STATUS_POLL_MS = 3000

/** 远程电脑清单的轮询间隔：比状态慢一拍，打开/续期之后几秒内也能看到。 */
const REMOTE_POLL_MS = 5000

/** 起跑偏移：设备卡从挂载那一刻起算，这里晚 1.5 秒，两条轮询落在彼此的间隙里。 */
const STATUS_PHASE_OFFSET_MS = 1500

/** 顶栏那枚点：中转通了或局域网在听 = 正常；开着但都没通 = 琥珀；远程没开 = 灰。 */
function toneOf(status: StatusView): Tone {
  if (status.tunnel.state === 'connected' || status.lan.state === 'listening') return 'ok'
  return status.enabled ? 'warn' : 'off'
}

/** 只读回调：卡片上的动作按钮被 `readOnly` 藏掉了，这里只是把 props 补齐。 */
function noop() {
  /* 状态页没有写操作。 */
}

/** 设备此刻的对外状态：服务端到期的与本地看时钟过期的都算到期，撤销优先。 */
function remoteStateOf(device: RemoteComputer, now: number): RemoteComputer['state'] {
  if (device.state === 'revoked') return 'revoked'
  if (device.state === 'expired') return 'expired'
  if (typeof device.expiresAt === 'number' && device.expiresAt > 0 && device.expiresAt <= now) return 'expired'
  return device.state
}

/** 线路通道的显示名；不认识的通道原样露出，不吞掉信息。 */
function channelText(channel: string | null): string {
  const keys: Record<string, string> = {
    auto: 'auto', lan: 'lan', direct: 'direct', ipv6: 'ipv6', relay: 'relay', tunnel: 'tailcat', tailcat: 'tailcat', p2p: 'p2p', tcp: 'tcp', cloudflare: 'cloudflare',
  }
  if (!channel) return ''
  return keys[channel] ? t(`panel.remote.channel.${keys[channel]}`) : channel
}

/** 一条远程电脑的只读摘要：状态 · 线路 · 延迟 · 剩余时间。 */
function remoteSummary(device: RemoteComputer, now: number): string {
  const state = remoteStateOf(device, now)
  const parts: string[] = [t(`panel.remote.state.${state}`)]
  const channel = channelText(device.channel)
  if (channel) parts.push(channel)
  if (typeof device.latencyMs === 'number' && Number.isFinite(device.latencyMs)) {
    parts.push(`${t('panel.remote.labelLatency')} ${Math.round(device.latencyMs)} ms`)
  }
  if (state !== 'expired' && state !== 'revoked' && typeof device.expiresAt === 'number' && device.expiresAt > 0) {
    const minutesLeft = Math.max(0, Math.ceil((device.expiresAt - now) / 60000))
    if (minutesLeft > 0) parts.push(t('panel.remote.timeLeft', { minutes: minutesLeft }))
  }
  return parts.join(' · ')
}

/** 一台被授权访问本机的电脑：平台 · 最近出现。 */
function authorizedSummary(computer: AuthorizedComputer, now: number): string {
  const seen = relativeText(computer.lastSeenAt, now)
  return [
    computer.platform,
    seen ? t('panel.remote.authorizedSeen', { time: seen }) : '',
  ].filter(Boolean).join(' · ')
}

export function Status() {
  const [status, setStatus] = useState<StatusView | null>(null)
  const [fatal, setFatal] = useState('')
  const [addresses, setAddresses] = useState<AddressBook | null>(null)
  const [addressError, setAddressError] = useState('')
  const [remote, setRemote] = useState<RemoteComputerList | null>(null)

  const loadStatus = useCallback(async () => {
    try {
      setStatus(await apiGet<StatusView>('/api/relay/status'))
      setFatal('')
    } catch (err) {
      setFatal(errorText(err))
    }
  }, [])

  const loadAddresses = useCallback(async () => {
    try {
      setAddresses(await apiGet<AddressBook>('/api/relay/addresses'))
      setAddressError('')
    } catch (err) {
      setAddresses(null)
      setAddressError(errorText(err))
    }
  }, [])

  // 首拍当场发；此后 3 秒一轮，页面在后台（或被父窗收起）就跳过这一拍。
  useEffect(() => {
    const tick = () => {
      if (!pageVisible()) return
      void loadStatus()
    }
    tick()
    let timer = 0
    const offset = window.setTimeout(() => {
      timer = window.setInterval(tick, STATUS_POLL_MS)
    }, STATUS_PHASE_OFFSET_MS)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearTimeout(offset)
      if (timer) window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [loadStatus])

  // 地址只取一次首屏：它是网络状态，配置改完由设置页那边重开这一窗时自然读到新的。
  useEffect(() => {
    void loadAddresses()
  }, [loadAddresses])

  // 状态页信息不多，一屏就该放下：把内嵌窗自己的滚动条藏掉（真放不下时滚动照旧可用）。
  useEffect(() => {
    const root = document.documentElement
    root.classList.add('dshm-quiet-scroll')
    return () => root.classList.remove('dshm-quiet-scroll')
  }, [])

  // 远程电脑清单：读不到就不铺这一段，状态页主信息不受牵连。
  useEffect(() => {
    const tick = () => {
      if (!pageVisible()) return
      void apiGet<RemoteComputerList>('/api/relay/remote-computers')
        .then((view) => setRemote(view))
        .catch(() => setRemote(null))
    }
    tick()
    const timer = window.setInterval(tick, REMOTE_POLL_MS)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])

  if (!status) {
    return (
      <main className="mx-auto flex w-full max-w-5xl flex-col gap-3 p-5">
        {fatal ? (
          <p className="text-sm text-error" role="alert">{fatal}</p>
        ) : (
          <p className="flex items-center gap-2 text-sm text-foreground-muted">
            <Spinner />
            {t('panel.shell.readingStatus')}
          </p>
        )}
      </main>
    )
  }

  const tone = toneOf(status)
  const lanUrls = addresses?.lan.map((entry) => entry.url).filter(Boolean) ?? []
  const ipv6Urls = addresses?.ipv6?.map((entry) => entry.url).filter(Boolean) ?? []
  const directUrl = (addresses?.manual ?? '').trim()

  return (
    <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-3 p-4 sm:p-5">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Dot tone={tone} />
          <span className="truncate text-sm font-medium text-foreground-strong">{t('panel.shell.title')}</span>
          <Badge variant="soft" size="sm">
            {status.appVersion || t('panel.shell.unknownVersion')}
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <AiDiagnosisButton />
          <ConsoleThemeToggle />
          <PanelWindowActions />
        </div>
      </header>

      {fatal ? (
        <Alert variant="error">
          <AlertIcon />
          <AlertTitle>{t('panel.shell.statusFailed')}</AlertTitle>
          <AlertDescription>{fatal}</AlertDescription>
        </Alert>
      ) : null}

      {/* 左列：连接事实与实时流量；右列：设备与地址。两列各自堆叠，窄屏时收成一列。 */}
      <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-3">
          <ConnectionCard
            status={status}
            addressBook={addresses}
            busy=""
            port={status.lan.port}
            portAdjusted={status.lan.adjusted}
            onOpenPortSettings={noop}
            version={status.appVersion || ''}
            onStopFrp={noop}
            onManageTailcat={noop}
            onManageP2P={noop}
            onManageCloudflare={noop}
            restartError={status.sidecar.restartError}
            readOnly
          />

          {/* 连接流量：手机↔本机的实时上下行。组件自己每秒拉 /api/relay/traffic 并就地重绘。 */}
          <Card frame="solid">
            <CardHeader>
              <CardTitle className="text-base">{t('panel.status.trafficTitle')}</CardTitle>
            </CardHeader>
            <div className="h-[248px]">
              <NetworkPanel status={status} />
            </div>
          </Card>
        </div>

        <div className="flex min-w-0 flex-col gap-3">
          <DevicesCard busy="" title={t('panel.devices.boundTitle')} readOnly />

          {/* 远程电脑：本机控制的电脑与被授权访问本机的电脑，两端都只读。 */}
          <Card frame="solid">
            <CardHeader>
              <CardTitle className="text-base">{t('panel.remote.devicesTitle')}</CardTitle>
            </CardHeader>
            <InfoList>
              {remote && remote.devices.length > 0 ? (
                remote.devices.map((device) => {
                  const now = remote.serverNow || Date.now()
                  return (
                    <InfoRow key={device.id} label={device.name || t('panel.remote.unknownComputer')}>
                      <span className="min-w-0 break-all text-right">{remoteSummary(device, now)}</span>
                    </InfoRow>
                  )
                })
              ) : (
                <p className="border-b border-border-muted py-2 text-sm text-foreground-muted last:border-b-0">
                  {t('panel.status.remoteEmpty')}
                </p>
              )}
            </InfoList>
          </Card>

          <Card frame="solid">
            <CardHeader>
              <CardTitle className="text-base">{t('panel.remote.authorizedTitle')}</CardTitle>
            </CardHeader>
            <InfoList>
              {remote && remote.authorizedComputers.length > 0 ? (
                remote.authorizedComputers.map((computer) => (
                  <InfoRow key={computer.deviceId} label={computer.name || t('panel.remote.unknownComputer')}>
                    <span className="min-w-0 break-all text-right">
                      {authorizedSummary(computer, remote.serverNow || Date.now())}
                    </span>
                  </InfoRow>
                ))
              ) : (
                <p className="border-b border-border-muted py-2 text-sm text-foreground-muted last:border-b-0">
                  {t('panel.status.authorizedEmpty')}
                </p>
              )}
            </InfoList>
          </Card>

          {/* 连接地址：手机可以拨到的几条。配置（选用哪条、手填地址）全在设置页。 */}
          <Card frame="solid">
            <CardHeader>
              <CardTitle className="text-base">{t('panel.address.title')}</CardTitle>
            </CardHeader>
            <InfoList>
              <InfoRow label={t('panel.network.secRelay')} mono nowrap>
                <span className="min-w-0 break-all text-right">{status.relayUrl || t('panel.address.empty')}</span>
              </InfoRow>
              <InfoRow label={t('panel.address.lan')} mono nowrap>
                <span className="min-w-0 break-all text-right">
                  {lanUrls.length > 0 ? lanUrls.join('  ') : t('panel.address.empty')}
                </span>
              </InfoRow>
              {ipv6Urls.length > 0 ? (
                <InfoRow label={t('panel.address.ipv6')} mono nowrap>
                  <span className="min-w-0 break-all text-right">{ipv6Urls.join('  ')}</span>
                </InfoRow>
              ) : null}
              {directUrl ? (
                <InfoRow label={t('panel.address.direct')} mono nowrap>
                  <span className="min-w-0 break-all text-right">{directUrl}</span>
                </InfoRow>
              ) : null}
              {addressError ? (
                <InfoRow label={t('panel.address.loadFailed')} tone="warn">
                  <span className="min-w-0 break-all text-right">{addressError}</span>
                </InfoRow>
              ) : null}
            </InfoList>
          </Card>
        </div>
      </div>
    </main>
  )
}
