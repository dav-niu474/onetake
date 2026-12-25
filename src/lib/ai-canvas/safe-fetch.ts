/**
 * 服务端媒体抓取安全层（H1 SSRF / 路径穿越防护，仅服务端引用）
 *
 * runner 抓取的 URL 来源包括用户素材 URL、供应商返回的媒体地址，
 * 均不可信：协议仅 http/https、私网/保留地址拦截（含 DNS 解析结果校验，
 * 防域名指向内网）、重定向逐跳复检、超时与体积上限。
 * 本地路径（/generated、/uploads 等）规范化后必须落在 public/ 内。
 * 注意：自定义供应商 Base URL（customFetch）不在此列——用户自配的
 * 本地供应商（如 Ollama）是合法私网目标，由用户配置本身授权。
 */
import dns from 'dns/promises'
import fs from 'fs/promises'
import net from 'net'
import path from 'path'

const PUBLIC_DIR = path.join(process.cwd(), 'public')

/** IPv4 私网/保留段判断 */
export function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    return true // 解析不了按危险处理
  }
  const [a, b] = parts
  if (a === 0 || a === 10 || a === 127) return true // 本网/私网/回环
  if (a === 169 && b === 254) return true // 链路本地（含云元数据 169.254.169.254）
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 192 && b === 0) return true // 192.0.0.0/24、192.0.2.0/24 文档段
  if (a === 198 && (b === 18 || b === 19)) return true // 基准测试段
  if (a === 198 && b === 51) return true // 文档段
  if (a === 203 && b === 0) return true // 文档段
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT
  if (a >= 224) return true // 组播/保留
  return false
}

/** IPv6 私网/保留判断（含 IPv4 映射地址） */
export function isPrivateIPv6(ip: string): boolean {
  const lower = ip.toLowerCase().replace(/^\[|\]$/g, '')
  if (lower === '::1' || lower === '::') return true
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped) return isPrivateIPv4(mapped[1])
  const mappedHex = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16)
    const lo = parseInt(mappedHex[2], 16)
    return isPrivateIPv4(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`)
  }
  if (/^fe[89ab]/.test(lower)) return true // fe80::/10 链路本地
  if (/^f[cd]/.test(lower)) return true // fc00::/7 唯一本地
  if (/^ff/.test(lower)) return true // 组播
  if (lower.startsWith('2001:db8')) return true // 文档段
  return false
}

export function isPrivateIp(ip: string): boolean {
  const kind = net.isIP(ip)
  if (kind === 4) return isPrivateIPv4(ip)
  if (kind === 6) return isPrivateIPv6(ip)
  return true
}

/**
 * 校验远程媒体 URL 可抓取：协议白名单 + 主机名/IP 私网拦截 + DNS 结果复检。
 * 抛中文明示错误。返回规范化 URL。
 */
export async function assertSafeRemoteUrl(raw: string, label = '媒体'): Promise<URL> {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`${label}地址不合法：仅支持 http(s):// 远程地址或站内路径`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${label}地址协议不允许（${url.protocol}）：仅支持 http/https，拒绝抓取`)
  }
  if (url.username || url.password) {
    throw new Error(`${label}地址不允许携带账号密码，拒绝抓取`)
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error(`${label}地址指向本机/内网主机（${host}），拒绝抓取`)
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) {
      throw new Error(`${label}地址指向私网/保留 IP（${host}），拒绝抓取`)
    }
    return url
  }
  // 域名：解析全部地址，任一落入私网即拒绝（防 DNS 指向内网）
  let records: { address: string }[]
  try {
    records = await dns.lookup(host, { all: true, verbatim: true })
  } catch {
    throw new Error(`${label}地址域名解析失败（${host}），无法抓取`)
  }
  if (records.length === 0 || records.some((r) => isPrivateIp(r.address))) {
    throw new Error(`${label}地址域名解析指向私网/保留地址（${host}），拒绝抓取`)
  }
  return url
}

export interface SafeFetchOptions {
  label?: string
  timeoutMs?: number
  maxBytes?: number
}

const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024
const MAX_REDIRECTS = 5

/**
 * 安全抓取远程媒体为 Buffer：逐跳校验重定向目标、超时中止、流式体积上限。
 * 注：校验与连接之间仍存在 DNS rebinding 的 TOCTOU 窗口（fetch 自行再解析），
 * 本层拦截字面私网与解析指向私网的域名，已覆盖绝大多数 SSRF 入口。
 */
export async function safeFetchBuffer(
  rawUrl: string,
  opts: SafeFetchOptions = {},
): Promise<{ buf: Buffer; contentType: string; finalUrl: string }> {
  const label = opts.label ?? '媒体'
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES
  let current = rawUrl
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const url = await assertSafeRemoteUrl(current, label)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    let res: Response
    try {
      res = await fetch(url, { redirect: 'manual', signal: controller.signal })
    } catch (err) {
      clearTimeout(timer)
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error(`${label}下载超时（${Math.round(timeoutMs / 1000)}s），已中止`)
      }
      throw new Error(`${label}下载失败：无法连接远程地址`)
    }
    if (res.status >= 300 && res.status < 400) {
      clearTimeout(timer)
      const location = res.headers.get('location')
      if (!location) throw new Error(`${label}下载失败：HTTP ${res.status} 无跳转地址`)
      if (hop === MAX_REDIRECTS) throw new Error(`${label}下载失败：重定向次数过多`)
      current = new URL(location, url).toString()
      continue
    }
    try {
      if (!res.ok) throw new Error(`${label}下载失败: HTTP ${res.status}`)
      const declared = Number(res.headers.get('content-length') ?? 0)
      if (declared > maxBytes) {
        throw new Error(
          `${label}体积过大（${Math.round(declared / 1024 / 1024)}MB，超过上限 ${Math.round(maxBytes / 1024 / 1024)}MB），已拒绝下载`,
        )
      }
      const chunks: Buffer[] = []
      let total = 0
      const reader = res.body?.getReader()
      if (!reader) {
        const buf = Buffer.from(await res.arrayBuffer())
        if (buf.length > maxBytes) {
          throw new Error(`${label}体积超过上限 ${Math.round(maxBytes / 1024 / 1024)}MB，已拒绝`)
        }
        return { buf, contentType: res.headers.get('content-type') ?? '', finalUrl: url.toString() }
      }
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined)
          throw new Error(
            `${label}体积超过上限 ${Math.round(maxBytes / 1024 / 1024)}MB，已中止下载`,
          )
        }
        chunks.push(Buffer.from(value))
      }
      return {
        buf: Buffer.concat(chunks),
        contentType: res.headers.get('content-type') ?? '',
        finalUrl: url.toString(),
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error(`${label}下载超时（${Math.round(timeoutMs / 1000)}s），已中止`)
      }
      throw err
    } finally {
      clearTimeout(timer)
    }
  }
  throw new Error(`${label}下载失败：重定向次数过多`)
}

/**
 * 站内路径规范化：必须以 / 开头、解码后不含穿越段，
 * 解析结果必须位于 public/ 内；文件存在时再校验 realpath 防符号链接逃逸。
 */
export async function resolvePublicPath(rawUrl: string, label = '媒体'): Promise<string> {
  const clean = rawUrl.split(/[?#]/)[0]
  let decoded: string
  try {
    decoded = decodeURIComponent(clean)
  } catch {
    throw new Error(`${label}站内路径不合法（编码错误），拒绝读取`)
  }
  if (!decoded.startsWith('/') || decoded.includes('\0') || decoded.includes('\\')) {
    throw new Error(`${label}站内路径不合法，拒绝读取`)
  }
  const resolved = path.resolve(PUBLIC_DIR, `.${decoded}`)
  if (resolved !== PUBLIC_DIR && !resolved.startsWith(PUBLIC_DIR + path.sep)) {
    throw new Error(`${label}路径超出站内目录，拒绝读取（路径穿越拦截）`)
  }
  try {
    const real = await fs.realpath(resolved)
    const realPublic = await fs.realpath(PUBLIC_DIR).catch(() => PUBLIC_DIR)
    if (real !== realPublic && !real.startsWith(realPublic + path.sep)) {
      throw new Error(`${label}路径经符号链接指向站外，拒绝读取`)
    }
    return real
  } catch (err) {
    if (err instanceof Error && /拒绝读取/.test(err.message)) throw err
    return resolved // 文件不存在：交由后续读取报 ENOENT 明示
  }
}
