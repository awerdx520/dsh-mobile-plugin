/**
 * 桌面完整包 OTA 的签名校验。
 *
 * 现状（被审阅点名的那个洞）：中转下发的 sha256 与包内清单都来自**同一台发布服务器**，
 * 攻击者拿住那台机器就能把包和「用来证明包没被改」的哈希一起换掉——等于没有校验。这里
 * 用 Ed25519 离线签名补上「来源真实」那一半：发布方在**离线**环境用私钥对「版本 / 平台 /
 * 通道 / sha256 / 下载地址」这组字段签名，客户端内置**公钥**验签。中转只能转发，没有私钥
 * 就伪造不出签名，也就推不了带毒的包。
 *
 * 边界：签名只证明「这组字段由私钥持有者发布」，不加密内容；内容完整性仍由 sha256 钉住。
 * 两者一道：先验签（字段真实）→ 再按 sha256 校验下载内容（内容未改）。
 *
 * 私钥绝不进仓库、绝不与发布服务器同机（否则服务器被黑连签名一起伪造）。
 */

import crypto from 'node:crypto'
import { OTA_PUBLIC_KEY_PEM } from './ota-public-key.js'

/** 签名字段集合的版本前缀，改字段就改它，免得新旧签法互相误认。 */
const SIGNING_DOMAIN = 'dsh-ota-v1'

/**
 * 把要签的字段规范成一个稳定字符串。发布脚本与客户端**必须**用同一份，签出来才对得上。
 *
 * @param {{version:string, platform:string, channel:string, sha256:string, packageUrl:string}} release
 * @returns {string}
 */
export function otaSignaturePayload(release) {
  return [
    SIGNING_DOMAIN,
    String(release.version ?? ''),
    String(release.platform ?? ''),
    String(release.channel ?? ''),
    String(release.sha256 ?? ''),
    String(release.packageUrl ?? ''),
  ].join('\n')
}

/**
 * 内置的 OTA 签名公钥。**不接受环境变量覆盖**：签名的意义是「来源真实、发布方离线私钥背书」，
 * 一旦允许 `DSH_OTA_PUBLIC_KEY_PEM` 之类覆盖，任何能设环境变量的本地进程都能换上自己的公钥、
 * 伪造 OTA 包并绕过整条验签链——等于把「离线签名」退化成「谁都能签」。换发布方就改
 * `ota-public-key.js` 里那一份内置公钥，随包重新发布。
 *
 * @returns {string}
 */
export function otaPublicKeyPem() {
  return OTA_PUBLIC_KEY_PEM
}

/**
 * 校验一条 OTA 发布记录的签名。任何一项不满足都抛错——绝不「没签名就当不校验」。
 *
 * @param {object} release 含 version / platform / channel / sha256 / packageUrl / signature
 * @param {string} [publicKeyPem] 公钥 PEM；缺省用内置 / 环境变量
 * @returns {true}
 */
export function verifyOtaSignature(release, publicKeyPem = otaPublicKeyPem()) {
  const signature = release && typeof release.signature === 'string' ? release.signature.trim() : ''
  if (!signature) throw new Error('OTA 包缺少签名，拒绝安装')
  if (!publicKeyPem) throw new Error('未配置 OTA 签名公钥，拒绝安装')
  let key
  try {
    key = crypto.createPublicKey(publicKeyPem)
  } catch {
    throw new Error('OTA 签名公钥无法解析，拒绝安装')
  }
  let ok = false
  try {
    ok = crypto.verify(null, Buffer.from(otaSignaturePayload(release), 'utf8'), key, Buffer.from(signature, 'base64'))
  } catch {
    ok = false
  }
  if (!ok) throw new Error('OTA 包签名校验失败，拒绝安装')
  return true
}
