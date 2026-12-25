/**
 * 节点执行引擎（服务端）
 * 负责调用 z-ai-web-dev-sdk 完成图像 / 视频 / LLM 生成，并落盘产物
 */
import fs from 'fs/promises'
import path from 'path'
import { execFile, spawn } from 'child_process'
import { promisify } from 'util'
import ZAI from 'z-ai-web-dev-sdk'
import { db } from '@/lib/db'
import { getProviderConfig, type ResolvedProvider } from '@/lib/ai-canvas/provider-config'
import { callChat } from '@/lib/ai-canvas/provider-protocol'
import { buildProPrompt, buildTTSInstructions, countProParams } from '@/lib/ai-canvas/pro-params'
import {
  buildSrtFromText,
  normalizeManualSubtitle,
} from '@/lib/ai-canvas/subtitle'
import { resolveBatchPlan, concatSegmentUrls } from '@/lib/ai-canvas/execution-guards'
import { resolvePublicPath, safeFetchBuffer } from '@/lib/ai-canvas/safe-fetch'
import {
  buildStoryboardPrompt,
  parseStoryboardResponse,
  serializeShots,
} from '@/lib/ai-canvas/storyboard'

const execFileAsync = promisify(execFile)

const GEN_DIR = path.join(process.cwd(), 'public', 'generated')
const UPLOAD_DIR = path.join(process.cwd(), 'public', 'uploads')

export async function ensureDirs() {
  await fs.mkdir(GEN_DIR, { recursive: true })
  await fs.mkdir(UPLOAD_DIR, { recursive: true })
}

async function saveBase64Image(base64: string): Promise<string> {
  await ensureDirs()
  const raw = base64.includes(',') ? base64.split(',')[1] : base64
  const file = `img_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 8)}.png`
  await fs.writeFile(path.join(GEN_DIR, file), Buffer.from(raw, 'base64'))
  return `/generated/${file}`
}

async function downloadTo(url: string, ext: string): Promise<string> {
  await ensureDirs()
  const file = `${ext}_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 8)}.${ext === 'video' ? 'mp4' : 'png'}`
  // H1：供应商返回地址同样不可信，走 SSRF 安全抓取（协议/私网/超时/体积）
  const { buf } = await safeFetchBuffer(url, {
    label: '资源',
    timeoutMs: ext === 'video' ? 180_000 : 60_000,
    maxBytes: ext === 'video' ? 512 * 1024 * 1024 : 64 * 1024 * 1024,
  })
  await fs.writeFile(path.join(GEN_DIR, file), buf)
  return `/generated/${file}`
}

/** 将输入图像（本地路径 / dataURL / 远程 URL）统一转为纯 base64 */
const MAX_IMAGE_BYTES = 32 * 1024 * 1024

async function imageToBase64(url?: string): Promise<string> {
  if (!url) throw new Error('缺少图像输入')
  if (url.startsWith('data:')) {
    const b64 = url.split(',')[1] ?? ''
    if (b64.length > MAX_IMAGE_BYTES * 1.4) throw new Error('图像体积过大（超过 32MB 上限），已拒绝')
    return b64
  }
  if (url.toLowerCase().startsWith('blob:')) {
    throw new Error('图像为浏览器临时地址（blob:，未落库），服务端无法读取：请重新运行上游节点落库后再试')
  }
  if (url.startsWith('/')) {
    const filePath = await resolvePublicPath(url, '图像')
    const buf = await fs.readFile(filePath)
    if (buf.length > MAX_IMAGE_BYTES) throw new Error('图像体积过大（超过 32MB 上限），已拒绝')
    return buf.toString('base64')
  }
  const { buf } = await safeFetchBuffer(url, {
    label: '图像',
    timeoutMs: 60_000,
    maxBytes: MAX_IMAGE_BYTES,
  })
  return buf.toString('base64')
}

/** 节点输入/输出数据（与 types.ts NodeOutput 契约一致，含多参考/批量 items） */
export interface ExecData {
  kind: string
  url?: string
  text?: string
  meta?: Record<string, string | number>
  /** 多参考/批量/锚点集合，首项为代表（与本对象 url/text 指向同一项） */
  items?: ExecData[]
}

export interface ExecIO {
  inputs: Record<string, ExecData>
  params: Record<string, unknown>
}

export type ExecOutputs = Record<string, ExecData>

/** 收集某输入端口的全部条目：items 展开优先，否则单项（无数据返回空数组） */
function inputItems(io: ExecIO, port: string): ExecData[] {
  const out = io.inputs[port]
  if (!out) return []
  if (out.items?.length) return out.items.filter((i) => i.url || i.text)
  return out.url || out.text ? [out] : []
}

/** 锚点一致性描述（anchor 节点经 refs 输入 meta 透传），下游生成时并入提示词 */
function anchorDescription(io: ExecIO): string {
  const desc = io.inputs.refs?.meta?.description
  return typeof desc === 'string' && desc.trim() ? desc.trim() : ''
}

/** 收集参考图 URL（refs 多线汇入 + 可选单图端口兜底） */
function refImageUrls(io: ExecIO, ...ports: string[]): string[] {
  const urls: string[] = []
  for (const port of ports) {
    for (const item of inputItems(io, port)) {
      if (item.url && !urls.includes(item.url)) urls.push(item.url)
    }
  }
  return urls
}

type ProgressFn = (stage: string, progress: number) => void

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * 瞬时错误（限流 / 服务端抖动）自动重试：
 * 并行执行时多个节点同时发起请求，容易触发上游 429，此处带退避地重试。
 */
async function withRetry<T>(
  fn: () => Promise<T>,
  opts: {
    retries?: number
    baseDelay?: number
    label?: string
    onRetry?: (stage: string, progress: number) => void
  } = {},
): Promise<T> {
  const retries = opts.retries ?? 2
  const baseDelay = opts.baseDelay ?? 2500
  let lastErr: unknown
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn()
    } catch (err) {
      lastErr = err
      const msg = err instanceof Error ? err.message : String(err)
      const transient =
        /429|rate.?limit|too many requests|5\d{2}|bad gateway|service unavailable/i.test(msg)
      if (!transient || attempt === retries) throw err
      const delay = baseDelay * (attempt + 1)
      opts.onRetry?.(
        `${opts.label ?? '请求'}受限，${Math.round(delay / 1000)}s 后自动重试（${attempt + 1}/${retries}）…`,
        20,
      )
      await sleep(delay)
    }
  }
  throw lastErr as Error
}

/* -------------------- 自定义模型供应商（多协议适配） -------------------- */
/* 文本：openai / anthropic / gemini 三协议（provider-protocol.ts）
 * 图像 / 语音：OpenAI 兼容协议（/images/generations、/audio/speech） */

const CUSTOM_TIMEOUT_MS = 60_000

/** 带超时的自定义供应商请求：AbortController 到点中止，网络类错误翻译为可读中文 */
async function customFetch(
  url: string,
  init: RequestInit,
  label: string,
  timeoutMs = CUSTOM_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`${label}请求超时（${Math.round(timeoutMs / 1000)}s），请检查服务可达性`)
    }
    const msg = err instanceof Error ? err.message : String(err)
    if (/fetch failed|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|certificate|SSL/i.test(msg)) {
      throw new Error(`${label}无法连接：请检查 Base URL 是否正确、服务是否可达`)
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/** 校验自定义供应商响应，失败时抛出带上游简短信息的中文错误（不回显密钥） */
async function assertCustomOk(res: Response, label: string): Promise<void> {
  if (res.ok) return
  let detail = ''
  try {
    const text = await res.text()
    if (text) {
      let msg = text
      try {
        const j = JSON.parse(text) as { error?: { message?: string } | string; message?: string }
        if (typeof j.error === 'string') msg = j.error
        else if (j.error?.message) msg = j.error.message
        else if (j.message) msg = j.message
      } catch {
        /* 非 JSON 响应，用原文 */
      }
      detail = msg.replace(/\s+/g, ' ').slice(0, 160)
    }
  } catch {
    /* 忽略读取失败 */
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error(`${label}鉴权失败：API Key 无效或无权限（HTTP ${res.status}）`)
  }
  throw new Error(`${label}失败：HTTP ${res.status}${detail ? `（${detail}）` : ''}`)
}

/** 音频 content-type → 文件扩展名（默认 wav） */
function audioExtFromContentType(ct: string | null): string {
  const s = (ct ?? '').toLowerCase()
  if (s.includes('mpeg') || s.includes('mp3')) return 'mp3'
  if (s.includes('ogg')) return 'ogg'
  if (s.includes('opus')) return 'opus'
  if (s.includes('aac')) return 'aac'
  if (s.includes('flac')) return 'flac'
  return 'wav'
}

/** 自定义 LLM：按账户协议分发（openai / anthropic / gemini），返回纯文本 */
async function callCustomLLM(
  cfg: ResolvedProvider,
  system: string,
  user: string,
  onProgress: ProgressFn,
): Promise<string> {
  return withRetry(
    () =>
      callChat(
        { protocol: cfg.protocol, baseUrl: cfg.baseUrl, apiKey: cfg.apiKey },
        { model: cfg.model, system, user },
      ),
    { label: '自定义模型', onRetry: onProgress },
  )
}

/**
 * 通用文本生成：自定义 LLM 供应商优先，失败回落内置 SDK（与原 enhancer 行为一致）。
 * enhancer 各模式 / storyboard 共用；回落原因经 stage 明示，不静默。
 */
async function callLLM(
  system: string,
  user: string,
  label: string,
  onProgress: ProgressFn,
): Promise<string> {
  const custom = await getProviderConfig('llm')
  if (custom) {
    try {
      onProgress(
        `使用 ${custom.accountName ?? '自定义'} · ${custom.model || '默认模型'}…`,
        25,
      )
      return await callCustomLLM(custom, system, user, onProgress)
    } catch (err) {
      // 回落内置：日志只记错误消息，绝不含 apiKey / 完整配置
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`[runner] 自定义 LLM 调用失败（${label}），回落内置模型:`, msg)
      onProgress('自定义模型调用失败，已回落内置模型…', 25)
    }
  }
  const zai = await ZAI.create()
  const res = (await withRetry(
    () =>
      zai.chat.completions.create({
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
    { label, onRetry: onProgress },
  )) as {
    choices?: { message?: { content?: string } }[]
    content?: string
  }
  const out = res?.choices?.[0]?.message?.content ?? res?.content ?? ''
  if (!String(out).trim()) throw new Error('LLM 未返回有效内容')
  return String(out)
}

/** 自定义文生图：POST {baseUrl}/images/generations，兼容 b64_json 与 url 两种响应（仅 OpenAI 兼容协议） */
async function callCustomImageGen(
  cfg: ResolvedProvider,
  prompt: string,
  size: string,
  onProgress: ProgressFn,
): Promise<string> {
  if (cfg.protocol !== 'openai') {
    throw new Error(
      `该供应商（${cfg.protocol} 协议）暂不支持图像生成，请在能力路由中改用 OpenAI 兼容供应商`,
    )
  }
  if (!cfg.model) {
    throw new Error('自定义图像供应商未配置模型名，请在「模型服务配置」中选择')
  }
  const res = await withRetry(
    () =>
      customFetch(
        `${cfg.baseUrl}/images/generations`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cfg.apiKey}`,
          },
          body: JSON.stringify({ model: cfg.model, prompt, n: 1, size }),
        },
        '自定义图像生成',
      ),
    { label: '自定义图像生成', onRetry: onProgress },
  )
  await assertCustomOk(res, '自定义图像生成')
  const j = (await res.json().catch(() => null)) as {
    data?: { b64_json?: string; url?: string }[]
  } | null
  const item = j?.data?.[0]
  if (item?.b64_json) return saveBase64Image(item.b64_json)
  if (item?.url) {
    // url 响应：下载转存本地 /public/generated
    return downloadTo(item.url, 'img')
  }
  throw new Error('自定义图像生成响应格式不兼容（缺少 data[0].b64_json / url）')
}

/* -------------------- 图像编辑能力（图生图/放大/扩图/重绘/抠图/参考图） -------------------- */

/** 解析图片尺寸（PNG/JPEG/WebP 头），失败返回 null */
function parseImageSize(buf: Buffer): { width: number; height: number } | null {
  try {
    if (buf.length > 24 && buf.toString('ascii', 1, 4) === 'PNG') {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
    }
    if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let off = 2
      while (off + 9 < buf.length) {
        if (buf[off] !== 0xff) break
        const marker = buf[off + 1]
        const len = buf.readUInt16BE(off + 2)
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { height: buf.readUInt16BE(off + 5), width: buf.readUInt16BE(off + 7) }
        }
        off += 2 + len
      }
    }
    if (buf.length > 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
      if (buf.toString('ascii', 12, 16) === 'VP8X') {
        return {
          width: 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16)),
          height: 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16)),
        }
      }
    }
  } catch {
    /* 解析失败按未知处理 */
  }
  return null
}

/** PNG 是否带透明通道（color type 4/6 或含 tRNS 块） */
function pngHasAlpha(buf: Buffer): boolean {
  if (buf.length < 26 || buf.toString('ascii', 1, 4) !== 'PNG') return false
  const colorType = buf[25]
  if (colorType === 4 || colorType === 6) return true
  return buf.includes(Buffer.from('tRNS'))
}

async function imageBytes(url: string): Promise<{ buf: Buffer; mime: string; ext: string }> {
  const b64 = await imageToBase64(url)
  const buf = Buffer.from(b64, 'base64')
  const isPng = buf.length > 4 && buf.toString('ascii', 1, 4) === 'PNG'
  const isJpeg = buf.length > 2 && buf[0] === 0xff && buf[1] === 0xd8
  const isWebp = buf.length > 12 && buf.toString('ascii', 8, 12) === 'WEBP'
  return {
    buf,
    mime: isPng ? 'image/png' : isJpeg ? 'image/jpeg' : isWebp ? 'image/webp' : 'image/png',
    ext: isPng ? 'png' : isJpeg ? 'jpg' : isWebp ? 'webp' : 'png',
  }
}

/**
 * 自定义供应商图像编辑：POST {baseUrl}/images/edits（multipart）
 * 多参考图以 image[] 传、mask 以 mask 传（OpenAI gpt-image 兼容形态）；
 * 端点不存在（404/405/501）明示该供应商不支持图像编辑，不伪造结果。
 */
async function callCustomImageEdit(
  cfg: ResolvedProvider,
  opts: {
    prompt: string
    imageUrls: string[]
    maskUrl?: string
    size?: string
    label: string
    /** 额外表单字段透传（如抠图 background=transparent），供应商不支持时由其报错透传 */
    formFields?: Record<string, string>
  },
  onProgress: ProgressFn,
): Promise<string> {
  if (cfg.protocol !== 'openai') {
    throw new Error(
      `该供应商（${cfg.protocol} 协议）暂不支持图像编辑，请在能力路由中改用 OpenAI 兼容供应商`,
    )
  }
  if (!cfg.model) {
    throw new Error('自定义图像供应商未配置模型名，请在「模型服务配置」中选择')
  }
  const form = new FormData()
  form.append('model', cfg.model)
  form.append('prompt', opts.prompt)
  form.append('n', '1')
  if (opts.size && opts.size !== 'auto') form.append('size', opts.size)
  for (const [k, v] of Object.entries(opts.formFields ?? {})) form.append(k, v)
  for (let i = 0; i < opts.imageUrls.length; i++) {
    const { buf, mime, ext } = await imageBytes(opts.imageUrls[i])
    form.append(
      opts.imageUrls.length > 1 ? 'image[]' : 'image',
      new Blob([new Uint8Array(buf)], { type: mime }),
      `image${i}.${ext}`,
    )
  }
  if (opts.maskUrl) {
    const { buf, mime, ext } = await imageBytes(opts.maskUrl)
    form.append('mask', new Blob([new Uint8Array(buf)], { type: mime }), `mask.${ext}`)
  }
  const res = await withRetry(
    () =>
      customFetch(
        `${cfg.baseUrl}/images/edits`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${cfg.apiKey}` },
          body: form,
        },
        opts.label,
        120_000,
      ),
    { label: opts.label, onRetry: onProgress },
  )
  try {
    await assertCustomOk(res, opts.label)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (/HTTP (404|405|501)/.test(msg)) {
      throw new Error(
        `当前图像供应商（${cfg.accountName ?? cfg.model}）不支持图像编辑端点（/images/edits），${opts.label}无法执行：请换支持图像编辑的模型/供应商，或改用文生图`,
      )
    }
    throw err
  }
  const j = (await res.json().catch(() => null)) as {
    data?: { b64_json?: string; url?: string }[]
  } | null
  const item = j?.data?.[0]
  if (item?.b64_json) return saveBase64Image(item.b64_json)
  if (item?.url) return downloadTo(item.url, 'img')
  throw new Error(`${opts.label}响应格式不兼容（缺少 data[0].b64_json / url）`)
}

/**
 * 图像编辑统一入口：自定义供应商走 /images/edits（多图/mask 全透传）；
 * 无自定义时回落内置编辑（单图、无 mask——带 mask 明示不支持，绝不整图重绘冒充局部重绘；
 * 多参考图仅用首图并在 meta 明示 refsUsed/refsTotal）。
 */
async function runImageEditCapability(
  opts: {
    prompt: string
    imageUrls: string[]
    maskUrl?: string
    size?: string
    label: string
    formFields?: Record<string, string>
  },
  onProgress: ProgressFn,
): Promise<{ url: string; meta: Record<string, string | number> }> {
  if (opts.imageUrls.length === 0) throw new Error('缺少图像输入：请连接上游图像')
  const custom = await getProviderConfig('image')
  if (custom) {
    onProgress(`使用 ${custom.accountName ?? '自定义'} · ${custom.model || '默认图像模型'}…`, 30)
    const url = await callCustomImageEdit(custom, opts, onProgress)
    return {
      url,
      meta: {
        model: custom.model,
        provider: 'custom',
        refsUsed: opts.imageUrls.length,
        refsTotal: opts.imageUrls.length,
        ...(opts.maskUrl ? { mask: 1 } : {}),
      },
    }
  }
  if (opts.maskUrl) {
    throw new Error(
      '内置图像模型不支持 mask 局部重绘：请在「模型服务配置」中为图像能力配置支持 /images/edits 的 OpenAI 兼容供应商后再试',
    )
  }
  onProgress('AI 图像编辑中（内置模型）…', 35)
  const base64 = await imageToBase64(opts.imageUrls[0])
  const zai = await ZAI.create()
  const res = await withRetry(
    () =>
      zai.images.generations.edit({
        prompt: opts.prompt,
        image: base64,
        ...(opts.size && opts.size !== 'auto' ? { size: opts.size as '1024x1024' } : {}),
      }),
    { label: opts.label, onRetry: onProgress },
  )
  const b64 = res?.data?.[0]?.base64
  if (!b64) throw new Error(`${opts.label}结果为空`)
  const url = await saveBase64Image(b64)
  return {
    url,
    meta: {
      model: 'image-edit',
      provider: 'builtin',
      refsUsed: 1,
      refsTotal: opts.imageUrls.length,
    },
  }
}

/** 自定义 TTS：POST {baseUrl}/audio/speech，响应为二进制音频，按 content-type 判断扩展名落盘（仅 OpenAI 兼容协议） */
async function callCustomTTS(
  cfg: ResolvedProvider,
  text: string,
  voiceParam?: string,
  speed?: number,
  instructions?: string, // TTS 语气指令（OpenAI /audio/speech 的 instructions 字段）
  onProgress?: ProgressFn,
): Promise<{ url: string; voice: string; ext: string }> {
  if (cfg.protocol !== 'openai') {
    throw new Error(
      `该供应商（${cfg.protocol} 协议）暂不支持语音合成，请在能力路由中改用 OpenAI 兼容供应商`,
    )
  }
  if (!cfg.model) {
    throw new Error('自定义语音供应商未配置模型名，请在「模型服务配置」中选择')
  }
  // 音色优先级：模型服务配置的 voice > 节点参数 voice > 供应商默认 alloy
  const voice = cfg.voice || voiceParam || 'alloy'
  const res = await withRetry(
    () =>
      customFetch(
        `${cfg.baseUrl}/audio/speech`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cfg.apiKey}`,
          },
          body: JSON.stringify({
            model: cfg.model,
            voice,
            input: text,
            ...(speed ? { speed } : {}),
            ...(instructions ? { instructions } : {}),
            response_format: 'wav',
          }),
        },
        '自定义语音合成',
      ),
    { label: '自定义语音合成', onRetry: onProgress },
  )
  await assertCustomOk(res, '自定义语音合成')
  const raw = Buffer.from(await res.arrayBuffer())
  if (raw.length === 0) throw new Error('自定义语音合成结果为空')
  let ext = audioExtFromContentType(res.headers.get('content-type'))
  let buf: Buffer = raw
  // PCM 裸流（audio/pcm 或未声明类型且非 RIFF 头）：包装为可播放的 WAV
  const isWav = raw.length > 44 && raw.slice(0, 4).toString() === 'RIFF'
  if (!isWav && (ext === 'wav' || ext === 'pcm')) {
    buf = pcmToWav(raw)
    ext = 'wav'
  }
  const url = await saveBuffer(buf, ext)
  return { url, voice, ext }
}

/** 将 16bit PCM 裸流包装为可播放的 WAV 文件 */
function pcmToWav(
  pcm: Buffer,
  sampleRate = 24000,
  channels = 1,
  bitsPerSample = 16,
): Buffer {
  const header = Buffer.alloc(44)
  const byteRate = (sampleRate * channels * bitsPerSample) / 8
  const blockAlign = (channels * bitsPerSample) / 8
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(byteRate, 28)
  header.writeUInt16LE(blockAlign, 32)
  header.writeUInt16LE(bitsPerSample, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

function num(params: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const v = params[key]
    if (typeof v === 'number' && Number.isFinite(v)) return v
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) {
      return Number(v)
    }
  }
  return undefined
}

async function saveBuffer(buf: Buffer, ext: string): Promise<string> {
  await ensureDirs()
  const file = `aud_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 8)}.${ext}`
  await fs.writeFile(path.join(GEN_DIR, file), buf)
  return `/generated/${file}`
}

function str(params: Record<string, unknown>, key: string): string {
  const v = params[key]
  return typeof v === 'string' ? v.trim() : ''
}

function bool(params: Record<string, unknown>, key: string): boolean {
  return params[key] === true || params[key] === 'true'
}

/** 基础提示词 + 专业参数注入片段；pro 为空时原样返回 */
function composeProPrompt(
  basePrompt: string,
  nodeType: string,
  params: Record<string, unknown>,
): string {
  const pro = buildProPrompt(nodeType, params)
  if (!pro) return basePrompt
  const base = basePrompt.replace(/[。\s]+$/, '')
  return base ? `${base}。\n${pro}` : pro
}

/* ------------------------------ 媒体工具（ffmpeg） ------------------------------ */

/** 将媒体 URL（本地路径 / 远程地址）解析为服务端本地文件路径 */
async function resolveMediaPath(
  url: string,
  kind: 'video' | 'audio',
): Promise<string> {
  if (url.toLowerCase().startsWith('blob:')) {
    throw new Error('媒体为浏览器临时地址（blob:，未落库），服务端无法读取：请重新运行上游节点落库后再试')
  }
  if (url.startsWith('/')) {
    return resolvePublicPath(url, kind === 'video' ? '视频' : '音频')
  }
  await ensureDirs()
  const file = `dl_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 8)}.${kind === 'video' ? 'mp4' : 'wav'}`
  const { buf } = await safeFetchBuffer(url, {
    label: '媒体',
    timeoutMs: 180_000,
    maxBytes: kind === 'video' ? 512 * 1024 * 1024 : 128 * 1024 * 1024,
  })
  await fs.writeFile(path.join(GEN_DIR, file), buf)
  return path.join(GEN_DIR, file)
}

interface MediaInfo {
  hasAudio: boolean
  duration: number
  width?: number
  height?: number
  /** ffprobe 探测失败（音轨/时长未知），调用方不得把 hasAudio 当确证 */
  probeFailed?: boolean
}

/** 使用 ffprobe 读取媒体信息（失败时给出宽松默认值） */
async function probeMedia(file: string): Promise<MediaInfo> {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      file,
    ])
    const j = JSON.parse(stdout) as {
      streams?: { codec_type?: string; width?: number; height?: number }[]
      format?: { duration?: string }
    }
    const videoStream = j.streams?.find((s) => s.codec_type === 'video')
    return {
      hasAudio: (j.streams ?? []).some((s) => s.codec_type === 'audio'),
      duration: Number(j.format?.duration ?? 0) || 0,
      width: videoStream?.width,
      height: videoStream?.height,
    }
  } catch {
    // H5：探测失败不假装有音轨；hasAudio=false + probeFailed 明示未知，
    // 依赖音轨的路径（保留原声）据此明示报错而非映射不存在的流
    return { hasAudio: false, duration: 0, probeFailed: true }
  }
}

const fmtSec = (s: number) => `${Math.round(s * 10) / 10}s`

/** 运行 ffmpeg，解析 stderr time= 汇报进度 */
function runFfmpeg(
  args: string[],
  total: number,
  onProgress: ProgressFn,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-y', ...args])
    let lastEmit = 0
    let errTail = ''
    p.stderr.on('data', (d) => {
      const s = String(d)
      errTail = (errTail + s).slice(-4000)
      const m = s.match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/)
      if (m && total > 0) {
        const sec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
        const now = Date.now()
        if (now - lastEmit > 800) {
          lastEmit = now
          onProgress(
            `正在合成… ${fmtSec(sec)} / ${fmtSec(total)}`,
            Math.min(96, Math.round(10 + (sec / total) * 85)),
          )
        }
      }
    })
    p.on('error', reject)
    p.on('close', (code) => {
      if (code === 0) return resolve()
      const tail = errTail
        .split('\n')
        .filter((l) => l.trim())
        .slice(-2)
        .join(' ')
      reject(new Error(`ffmpeg 合成失败（code ${code}）：${tail}`))
    })
  })
}

/* ------------------------------ 成片合成（音视频混流） ------------------------------ */

async function runAvMerge(
  io: ExecIO,
  onProgress: ProgressFn,
): Promise<ExecOutputs> {
  // 注：画布执行时 executor 拦截走浏览器 ffmpeg.wasm；此处为直连 API 的服务端兜底，
  // 输入契约一致：video + audio（配音）+ music（配乐）+ subtitle（字幕轨封装）
  const videoUrl = io.inputs.video?.url
  const audioUrl = io.inputs.audio?.url
  const musicUrl = io.inputs.music?.url
  const subtitleText = io.inputs.subtitle?.text ?? ''
  if (!videoUrl) throw new Error('缺少视频输入：请连接上游视频节点')
  const keepOriginal = bool(io.params, 'keepOriginal')
  if (!audioUrl && !musicUrl && !keepOriginal && !subtitleText.trim()) {
    throw new Error('缺少音频输入：请连接配音 / 配乐节点，或开启「保留视频原声」')
  }
  const vVol = num(io.params, 'videoVolume') ?? 1
  const aVol = num(io.params, 'audioVolume') ?? 1
  const mVol = num(io.params, 'musicVolume') ?? 0.6
  const durationMode = str(io.params, 'durationMode') || 'video'

  onProgress('正在读取媒体…', 6)
  const videoPath = await resolveMediaPath(videoUrl, 'video')
  const vInfo = await probeMedia(videoPath)

  // 音频源清单（输入序号 0=视频，其后依次配音/配乐/字幕）
  const args: string[] = ['-i', videoPath]
  const audioInputs: { idx: number; volume: number; duration: number }[] = []
  if (keepOriginal && vInfo.probeFailed) {
    throw new Error('无法探测视频音轨（ffprobe 失败），「保留视频原声」无法确认：请关闭保留原声，或检查视频文件是否损坏')
  }
  if (keepOriginal && vInfo.hasAudio) {
    audioInputs.push({ idx: 0, volume: vVol, duration: vInfo.duration })
  }
  let nextIdx = 1
  for (const [url, volume] of [
    [audioUrl, aVol],
    [musicUrl, mVol],
  ] as const) {
    if (!url) continue
    const p = await resolveMediaPath(url, 'audio')
    const info = await probeMedia(p)
    args.push('-i', p)
    audioInputs.push({ idx: nextIdx++, volume, duration: info.duration })
  }
  let subtitleIdx = -1
  let subtitlePath = ''
  const burnSubtitle = bool(io.params, 'burnSubtitle') && !!subtitleText.trim()
  if (subtitleText.trim()) {
    await ensureDirs()
    const subPath = path.join(
      GEN_DIR,
      `sub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}.srt`,
    )
    await fs.writeFile(subPath, subtitleText, 'utf8')
    subtitlePath = subPath
    args.push('-i', subPath)
    subtitleIdx = nextIdx++
  }

  onProgress('正在分析音视频…', 14)
  const audioDur = Math.max(0, ...audioInputs.map((a) => a.duration))
  const target =
    durationMode === 'audio' ? audioDur || vInfo.duration : vInfo.duration || audioDur
  const needVideoPad =
    durationMode === 'audio' &&
    target > 0 &&
    vInfo.duration > 0 &&
    target > vInfo.duration + 0.05

  const filterParts: string[] = []
  const vChain: string[] = []
  if (needVideoPad) {
    const pad = (target - vInfo.duration + 0.2).toFixed(2)
    vChain.push(`tpad=stop_mode=clone:stop_duration=${pad}`)
  }
  if (burnSubtitle && subtitlePath) {
    vChain.push(`subtitles='${subtitlePath.replace(/'/g, "'\\''")}'`)
  }
  if (vChain.length) filterParts.push(`[0:v]${vChain.join(',')}[vout]`)
  const padExpr = target > 0 ? `apad=whole_dur=${target.toFixed(2)}` : 'apad'
  audioInputs.forEach((a, i) => {
    filterParts.push(`[${a.idx}:a]volume=${a.volume},${padExpr}[a${i}]`)
  })
  if (audioInputs.length > 1) {
    filterParts.push(
      `${audioInputs.map((_, i) => `[a${i}]`).join('')}amix=inputs=${audioInputs.length}:duration=longest:normalize=0[aout]`,
    )
  }
  if (filterParts.length > 0) args.push('-filter_complex', filterParts.join(';'))
  args.push('-map', vChain.length ? '[vout]' : '0:v')
  if (audioInputs.length > 1) args.push('-map', '[aout]')
  else if (audioInputs.length === 1) args.push('-map', '[a0]')
  if (subtitleIdx >= 0 && !burnSubtitle) args.push('-map', `${subtitleIdx}:s`)
  if (needVideoPad || burnSubtitle) {
    args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p')
  } else {
    args.push('-c:v', 'copy')
  }
  if (audioInputs.length > 0) args.push('-c:a', 'aac', '-b:a', '192k')
  if (subtitleIdx >= 0 && !burnSubtitle) {
    args.push('-c:s', 'mov_text', '-metadata:s:s:0', 'language=zho')
  }
  args.push('-shortest', '-movflags', '+faststart')

  const outName = `merge_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 8)}.mp4`
  const outPath = path.join(GEN_DIR, outName)
  args.push(outPath)

  onProgress('开始合成…', 10)
  await runFfmpeg(args, target, onProgress)

  onProgress('正在保存成片…', 96)
  const url = `/generated/${outName}`
  const poster = await makePoster(url)
  const outInfo = await probeMedia(outPath)
  const meta: Record<string, string | number> = {
    duration: fmtSec(outInfo.duration || target),
    audioSources: audioInputs.length,
    subtitle: subtitleIdx < 0 ? 'none' : burnSubtitle ? 'burned' : 'track',
  }
  if (outInfo.width && outInfo.height) {
    meta.resolution = `${outInfo.width}x${outInfo.height}`
  }
  if (poster) meta.poster = poster
  return {
    video: { kind: 'video', url, meta },
  }
}

/* ------------------------------ LLM 提示词优化 ------------------------------ */

const STYLE_HINT: Record<string, string> = {
  auto: '忠实扩写用户的想法，适度补充视觉细节',
  cinematic: '电影质感：运镜、光线、景深、胶片色调',
  photoreal: '写实摄影：真实光影、镜头参数、自然细节',
  anime: '日式动漫：鲜明的赛璐璐质感与色彩',
  '3d': '3D 渲染：CGI 质感、物理光照、材质细节',
  ink: '水墨国风：留白意境、水墨晕染、东方美学',
  cyberpunk: '赛博朋克：霓虹光效、未来都市、高对比',
}

function buildEnhancePrompt(text: string, style: string, target: string) {
  const styleHint = STYLE_HINT[style] ?? STYLE_HINT.auto
  const targetHint =
    target === 'image'
      ? '静态图像生成模型'
      : '视频生成模型（请描述主体、动作、运镜与氛围）'
  return [
    `你是一名顶级的 AI 视频/图像提示词工程师。`,
    `请将下面这段简短创意扩写为一段适合${targetHint}的高质量中文提示词。`,
    `风格要求：${styleHint}。`,
    `要求：1) 保留用户原意 2) 补充主体细节、场景、光线、构图、风格关键词 3) 输出 60~150 字的纯提示词文本，不要任何解释、引号或前缀。`,
    ``,
    `用户创意：${text}`,
  ].join('\n')
}

/** enhancer 各模式的系统/用户提示词（mode=expand|script|storyboard|translate|dialogue） */
function buildEnhancerMessages(
  mode: string,
  text: string,
  params: Record<string, unknown>,
): { system: string; user: string; label: string } {
  switch (mode) {
    case 'script':
      return {
        system: '你是专业的短剧编剧，只输出剧本正文，不要任何解释或前言。',
        user: [
          '把下面的创意扩写为一集可拍摄的短剧剧本：',
          '结构：场景标题（内/外·地点·时间）→ 动作描写 → 对白（角色名：台词）；',
          '节奏紧凑、冲突明确、结尾留钩子；篇幅约 600~1000 字；只输出剧本本身。',
          str(params, 'style') && str(params, 'style') !== 'auto'
            ? `风格要求：${STYLE_HINT[str(params, 'style')] ?? str(params, 'style')}。`
            : '',
          '',
          `创意：${text}`,
        ]
          .filter(Boolean)
          .join('\n'),
        label: '剧本生成',
      }
    case 'translate': {
      const lang =
        str(params, 'targetLang') || str(params, 'language') || str(params, 'lang') || '英文'
      return {
        system: '你是专业译者，只输出译文，不要任何解释、引号或对照原文。',
        user: `把下面文本翻译为${lang}，保留语气与格式（换行/分段不变）：\n\n${text}`,
        label: '文本翻译',
      }
    }
    case 'dialogue':
      return {
        system: '你是专业的短剧对白编剧，只输出对白正文，不要任何解释。',
        user: [
          '根据下面的剧情/场景，写一段自然有张力的角色对白：',
          '格式为「角色名：台词」，必要时用括号标注简短动作；台词口语化、每句不超过 30 字；',
          '总计 8~16 句，结尾留悬念；只输出对白本身。',
          '',
          `剧情/场景：${text}`,
        ].join('\n'),
        label: '对白生成',
      }
    case 'storyboard':
      // 与 storyboard 节点同源：结构化 JSON 镜头数组（解析在 runStoryboardText）
      return {
        system: '你是专业的短剧/短视频分镜师，只输出 JSON 数组，不要任何解释。',
        user: buildStoryboardPrompt(text, {
          shotCount: num(params, 'shotCount', 'count'),
          style: str(params, 'style') !== 'auto' ? str(params, 'style') : undefined,
          shotDurationSec: num(params, 'shotDurationSec', 'durationSec'),
        }),
        label: '分镜生成',
      }
    case 'expand':
    default:
      return {
        system:
          '你是专业的 AI 视频提示词工程师，只输出扩写后的提示词本身，不要任何多余内容。',
        user: buildEnhancePrompt(
          text,
          str(params, 'style') || 'auto',
          str(params, 'target') || 'video',
        ),
        label: '提示词优化',
      }
  }
}

/** 分镜文本生成 + 结构化解析（storyboard 节点与 enhancer storyboard 模式共用） */
async function runStoryboardText(
  text: string,
  params: Record<string, unknown>,
  onProgress: ProgressFn,
): Promise<{ text: string; shots: number }> {
  const { system, user, label } = buildEnhancerMessages('storyboard', text, params)
  onProgress('正在拆解分镜…', 20)
  const raw = await callLLM(system, user, label, onProgress)
  onProgress('正在校验镜头结构…', 80)
  try {
    const shots = parseStoryboardResponse(raw, {
      shotDurationSec: num(params, 'shotDurationSec', 'durationSec'),
    })
    return { text: serializeShots(shots), shots: shots.length }
  } catch (firstErr) {
    // 模型偶发输出非 JSON：带原文请其只做格式修复再试一次，仍失败透传首因
    onProgress('镜头结构不合法，正在请模型修复格式…', 85)
    const repaired = await callLLM(
      '你只做 JSON 格式修复：把给定内容转换为合法 JSON 数组，只输出数组本身。',
      `把下面内容修复为合法 JSON 数组（元素字段 shotType/camera/scene/action/prompt/dialogue/durationSec，内容不得增删编造）：\n\n${raw.slice(0, 6000)}`,
      '分镜格式修复',
      onProgress,
    ).catch(() => '')
    if (repaired) {
      const shots = parseStoryboardResponse(repaired, {
        shotDurationSec: num(params, 'shotDurationSec', 'durationSec'),
      })
      return { text: serializeShots(shots), shots: shots.length }
    }
    throw firstErr
  }
}

async function runEnhancer(
  io: ExecIO,
  onProgress: ProgressFn,
): Promise<ExecOutputs> {
  const text =
    io.inputs.text?.text ??
    (typeof io.params.fallbackText === 'string'
      ? io.params.fallbackText
      : typeof io.params.text === 'string'
        ? io.params.text
        : '')
  if (!text?.trim()) throw new Error('请先在左侧连接一个文本节点或在本节点输入文本')
  const mode = str(io.params, 'mode') || 'expand'
  onProgress('正在分析文本…', 20)

  if (mode === 'storyboard') {
    const r = await runStoryboardText(text, io.params, onProgress)
    return { text: { kind: 'text', text: r.text, meta: { mode, shots: r.shots } } }
  }
  const { system, user, label } = buildEnhancerMessages(mode, text, io.params)
  const out = await callLLM(system, user, label, onProgress)
  onProgress('正在整理结果…', 85)
  const cleaned =
    mode === 'expand'
      ? String(out).replace(/^["'「『]|["'」』]$/g, '').trim()
      : String(out).trim()
  if (!cleaned) throw new Error('LLM 未返回有效内容')
  return { text: { kind: 'text', text: cleaned, meta: { mode } } }
}

/** 脚本分镜节点：text → text（JSON 镜头数组，meta.shots 为镜头数） */
async function runStoryboard(
  io: ExecIO,
  onProgress: ProgressFn,
): Promise<ExecOutputs> {
  const text =
    io.inputs.text?.text ||
    str(io.params, 'script') ||
    str(io.params, 'text') ||
    str(io.params, 'fallbackText')
  if (!text.trim()) throw new Error('缺少剧本/创意文本：请连接上游文本节点或在本节点填写')
  const r = await runStoryboardText(text, io.params, onProgress)
  return {
    text: { kind: 'text', text: r.text, meta: { shots: r.shots, format: 'storyboard-json' } },
  }
}

/* --------------------------------- 图像生成 --------------------------------- */

async function runImageGen(
  io: ExecIO,
  onProgress: ProgressFn,
): Promise<ExecOutputs> {
  const basePrompt = str(io.params, 'prompt') || io.inputs.text?.text || ''
  if (!basePrompt) throw new Error('缺少提示词：请连接提示词节点或在节点内填写')
  const anchorDesc = anchorDescription(io)
  const prompt = composeProPrompt(
    anchorDesc ? `${basePrompt}。角色/场景锚点一致性：${anchorDesc}` : basePrompt,
    'imageGen',
    io.params,
  )
  const proCount = countProParams('imageGen', io.params)
  const size = str(io.params, 'size') || '1024x576'
  const refs = refImageUrls(io, 'refs')
  onProgress('正在构思画面…', 15)

  // 带参考图：走图像编辑能力（自定义多图透传 / 内置首图，meta 明示用量）
  if (refs.length > 0) {
    const r = await runImageEditCapability(
      { prompt, imageUrls: refs, size, label: '参考图生图' },
      onProgress,
    )
    onProgress('正在保存图像…', 85)
    return {
      image: {
        kind: 'image',
        url: r.url,
        meta: { ...r.meta, size, ...(proCount > 0 ? { proParams: proCount } : {}) },
      },
    }
  }

  // 自定义图像供应商（OpenAI 兼容 /images/generations）：配置且启用时使用，错误直接抛给节点显示
  const custom = await getProviderConfig('image')
  if (custom) {
    onProgress(`使用 ${custom.accountName ?? '自定义'} · ${custom.model || '默认图像模型'}…`, 25)
    const url = await callCustomImageGen(custom, prompt, size, onProgress)
    onProgress('正在保存图像…', 85)
    return {
      image: {
        kind: 'image',
        url,
        meta: { model: custom.model, size, provider: 'custom', ...(proCount > 0 ? { proParams: proCount } : {}) },
      },
    }
  }

  const zai = await ZAI.create()
  const res = await withRetry(
    () => zai.images.generations.create({ prompt, size: size as '1024x1024' }),
    { label: '图像生成', onRetry: onProgress },
  )
  const b64 = res?.data?.[0]?.base64
  if (!b64) throw new Error('图像生成结果为空')
  onProgress('正在保存图像…', 85)
  const url = await saveBase64Image(b64)
  return {
    image: { kind: 'image', url, meta: { model: 'cogview', size, ...(proCount > 0 ? { proParams: proCount } : {}) } },
  }
}

async function runImageEdit(
  io: ExecIO,
  onProgress: ProgressFn,
): Promise<ExecOutputs> {
  const basePrompt = str(io.params, 'prompt') || io.inputs.text?.text || ''
  if (!basePrompt) throw new Error('缺少提示词：请描述想要的改动')
  if (!io.inputs.image?.url) throw new Error('缺少图像输入：请连接上游图像')
  const anchorDesc = anchorDescription(io)
  const prompt = composeProPrompt(
    anchorDesc ? `${basePrompt}。角色/场景锚点一致性：${anchorDesc}` : basePrompt,
    'imageEdit',
    io.params,
  )
  const proCount = countProParams('imageEdit', io.params)
  const size = str(io.params, 'size')
  // 主图 + 参考图（refs 多线）一并透传图像编辑能力
  const imageUrls = [io.inputs.image.url, ...refImageUrls(io, 'refs').filter((u) => u !== io.inputs.image?.url)]
  onProgress('正在读取原图…', 15)
  const r = await runImageEditCapability(
    { prompt, imageUrls, size: size || undefined, label: '图像重绘' },
    onProgress,
  )
  onProgress('正在保存图像…', 85)
  return {
    image: {
      kind: 'image',
      url: r.url,
      meta: { ...r.meta, ...(proCount > 0 ? { proParams: proCount } : {}) },
    },
  }
}

/* --------------------------------- 视频生成 --------------------------------- */

async function pollVideoTask(
  zai: Awaited<ReturnType<typeof ZAI.create>>,
  taskId: string,
  onProgress: ProgressFn,
  timeoutMs = 10 * 60 * 1000,
): Promise<string> {
  const start = Date.now()
  let lastStage = ''
  while (Date.now() - start < timeoutMs) {
    await sleep(4000)
    const elapsed = (Date.now() - start) / 1000
    // 进度按时间估算：约 3 分钟到 90%
    const est = Math.min(92, Math.round(8 + (elapsed / 180) * 84))
    const stage = `AI 视频生成中… 已等待 ${Math.round(elapsed)}s`
    if (stage !== lastStage) {
      lastStage = stage
      onProgress(stage, est)
    }
    let r
    try {
      r = await zai.async.result.query(taskId)
    } catch {
      continue // 网络抖动重试
    }
    if (r?.task_status === 'SUCCESS') {
      const url =
        r.video_result?.[0]?.url || r.video_url || r.url || r.video || ''
      if (!url) throw new Error('视频任务成功但未返回地址')
      return url
    }
    if (r?.task_status === 'FAIL') {
      throw new Error('视频生成失败，请调整提示词后重试')
    }
  }
  throw new Error(
    '视频生成超时（10 分钟）：云端任务可能仍在进行，可通过「找回任务」恢复成果',
  )
}

async function runTextToVideo(
  io: ExecIO,
  onProgress: ProgressFn,
  onRemoteTask?: (taskId: string) => void,
): Promise<ExecOutputs> {
  // 供应商扩展点：视频能力暂未开放自定义供应商接入（各平台异步任务协议差异大，
  // 无通用标准），当前固定使用内置智谱视频生成；后续可在 getProviderConfig('video')
  // 基础上扩展自定义 baseUrl / model 路由
  const basePrompt = str(io.params, 'prompt') || io.inputs.text?.text || ''
  if (!basePrompt) throw new Error('缺少提示词：请连接提示词节点或在节点内填写')
  const prompt = composeProPrompt(basePrompt, 'textToVideo', io.params)
  const proCount = countProParams('textToVideo', io.params)
  const quality = str(io.params, 'quality') || 'quality'
  const withAudio = bool(io.params, 'withAudio')
  onProgress('正在提交视频任务…', 8)
  const zai = await ZAI.create()
  let task
  try {
    task = await withRetry(
      () =>
        zai.video.generations.create({
          prompt,
          quality: quality as 'speed' | 'quality',
          with_audio: withAudio,
        }),
      // 视频提交限流严格：同账号同时仅 1 个活跃任务 + 分钟级时间窗配额。
      // 快速失败策略：3 次 / 8s 线性退避（总窗口 ≈ 24s），避免整图运行被长退避阻塞
      { retries: 3, baseDelay: 8000, label: '视频任务提交', onRetry: onProgress },
    )
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (/429|too many/i.test(msg)) {
      throw new Error(
        '视频生成配额受限（同账号同时仅 1 个活跃任务 + 分钟级提交配额）。请稍候 1-2 分钟后重试；若此前有任务曾显示「生成中」，可点「找回任务」恢复其成果',
      )
    }
    throw err
  }
  onRemoteTask?.(task.id)
  const remoteUrl = await pollVideoTask(zai, task.id, onProgress)
  onProgress('正在下载视频…', 93)
  const url = await downloadTo(remoteUrl, 'video')
  const poster = await makePoster(url)
  const meta: Record<string, string | number> = {
    quality,
    withAudio: withAudio ? 1 : 0,
    ...(proCount > 0 ? { proParams: proCount } : {}),
  }
  if (poster) meta.poster = poster
  return {
    video: { kind: 'video', url, meta },
  }
}

async function runImageToVideo(
  io: ExecIO,
  onProgress: ProgressFn,
  onRemoteTask?: (taskId: string) => void,
): Promise<ExecOutputs> {
  // 供应商扩展点：同 runTextToVideo，图生视频暂固定使用内置智谱能力
  if (!io.inputs.image?.url) throw new Error('缺少图像输入：请连接上游图像')
  const basePrompt = str(io.params, 'prompt') || io.inputs.text?.text || ''
  // basePrompt 允许为空：仅设专业参数（如只选运镜）时，注入片段本身即为运动描述
  const anchorDesc = anchorDescription(io)
  const prompt = composeProPrompt(
    anchorDesc
      ? `${basePrompt}${basePrompt ? '。' : ''}角色/场景锚点一致性：${anchorDesc}`
      : basePrompt,
    'imageToVideo',
    io.params,
  )
  const proCount = countProParams('imageToVideo', io.params)
  const quality = str(io.params, 'quality') || 'quality'
  const withAudio = bool(io.params, 'withAudio')
  onProgress('正在读取图像…', 6)
  const b64 = await imageToBase64(io.inputs.image.url)
  const firstFrame = `data:image/png;base64,${b64}`
  // 首尾帧：image_url 传 [首帧, 尾帧] 数组（CogVideoX 首尾帧形态）；
  // 参考图：reference_image_urls 透传供应商，不支持的模型会报错透传而非静默丢弃
  const lastFrameUrl = io.inputs.lastFrame?.url
  const lastFrame = lastFrameUrl
    ? `data:image/png;base64,${await imageToBase64(lastFrameUrl)}`
    : undefined
  const refs = refImageUrls(io, 'refs')
  const refDataUrls: string[] = []
  for (const ref of refs.slice(0, 4)) {
    refDataUrls.push(`data:image/png;base64,${await imageToBase64(ref)}`)
  }
  onProgress(
    lastFrame
      ? '正在提交视频任务（首尾帧）…'
      : refDataUrls.length
        ? `正在提交视频任务（${refDataUrls.length} 张参考图）…`
        : '正在提交视频任务…',
    10,
  )
  const zai = await ZAI.create()
  let task
  try {
    task = await withRetry(
      () =>
        zai.video.generations.create({
          prompt: prompt || undefined,
          image_url: lastFrame ? [firstFrame, lastFrame] : firstFrame,
          ...(refDataUrls.length
            ? { reference_image_urls: refDataUrls }
            : {}),
          quality: quality as 'speed' | 'quality',
          with_audio: withAudio,
        } as Parameters<typeof zai.video.generations.create>[0]),
      // 同 runTextToVideo：快速失败（3 次 / 8s 线性退避 ≈ 24s 窗口），避免阻塞整图运行
      { retries: 3, baseDelay: 8000, label: '视频任务提交', onRetry: onProgress },
    )
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (/429|too many/i.test(msg)) {
      throw new Error(
        '视频生成配额受限（同账号同时仅 1 个活跃任务 + 分钟级提交配额）。请稍候 1-2 分钟后重试；若此前有任务曾显示「生成中」，可点「找回任务」恢复其成果',
      )
    }
    throw err
  }
  onRemoteTask?.(task.id)
  const remoteUrl = await pollVideoTask(zai, task.id, onProgress)
  onProgress('正在下载视频…', 93)
  const url = await downloadTo(remoteUrl, 'video')
  const poster = await makePoster(url)
  const meta: Record<string, string | number> = {
    quality,
    withAudio: withAudio ? 1 : 0,
    firstFrame: 1,
    ...(lastFrame ? { lastFrame: 1 } : {}),
    ...(refDataUrls.length ? { refs: refDataUrls.length } : {}),
    ...(proCount > 0 ? { proParams: proCount } : {}),
  }
  if (poster) meta.poster = poster
  return {
    video: { kind: 'video', url, meta },
  }
}

/* ------------------------------ 视频拼接（多段顺序拼接 + 转场） ------------------------------ */

const XFADE_TRANSITIONS = new Set(['fade', 'wipeleft', 'slideup', 'circleopen'])

async function runConcat(
  io: ExecIO,
  onProgress: ProgressFn,
): Promise<ExecOutputs> {
  // M8：执行端尊重 segmentCount，超出段数的已连接段忽略并在 meta 明示
  const segInputs: Record<string, { url?: string; items?: { url?: string }[] }> = {}
  for (let i = 1; i <= 8; i++) {
    const items = inputItems(io, `v${i}`).filter((it) => it.url)
    if (items.length) segInputs[`v${i}`] = { url: items[0].url, items }
  }
  const { urls, ignoredConnected } = concatSegmentUrls(segInputs, io.params)
  if (urls.length < 2) {
    throw new Error(
      ignoredConnected > 0
        ? `拼接段数设置内不足两段视频（另有 ${ignoredConnected} 段超出 segmentCount 被忽略）：请调大拼接段数或补齐段 1/段 2`
        : '至少需要连接两段视频（段 1 与 段 2）',
    )
  }
  const transition = str(io.params, 'transition') || 'none'
  const useFade = XFADE_TRANSITIONS.has(transition)
  const fitMode = str(io.params, 'fitMode') || 'pad'

  onProgress('正在读取视频片段…', 5)
  const paths: string[] = []
  const infos: MediaInfo[] = []
  for (let i = 0; i < urls.length; i++) {
    const p = await resolveMediaPath(urls[i], 'video')
    const info = await probeMedia(p)
    if (!info.duration || info.duration <= 0) {
      throw new Error(`第 ${i + 1} 段视频时长读取失败，无法拼接`)
    }
    paths.push(p)
    infos.push(info)
    onProgress(
      `正在读取视频片段… ${i + 1}/${urls.length}`,
      5 + Math.round(((i + 1) / urls.length) * 12),
    )
  }

  // 目标画幅：以首段为准（宽高取偶）
  const evenize = (n: number | undefined, fb: number) => {
    const v = n && n > 0 ? Math.round(n) : fb
    return v % 2 === 0 ? v : v - 1
  }
  const W = evenize(infos[0].width, 1024)
  const H = evenize(infos[0].height, 576)
  const FPS = 30

  // 转场时长不能超过最短片段
  const minDur = Math.min(...infos.map((i) => i.duration))
  const fadeDur = Math.min(
    Math.max(0.2, num(io.params, 'transitionDuration') ?? 0.5),
    Math.max(0.2, minDur - 0.3),
  )

  // 输入注册（无音轨的片段补静音轨）
  const args: string[] = []
  let inputIdx = 0
  const segs = paths.map((p, i) => {
    const videoIdx = inputIdx++
    args.push('-i', p)
    let audioIdx: number | null = null
    if (!infos[i].hasAudio) {
      args.push('-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo')
      audioIdx = inputIdx++
    }
    return { videoIdx, audioIdx, dur: infos[i].duration }
  })

  // 逐段归一化（同分辨率 / 帧率 / 像素格式，音轨重采样并裁齐片段时长）
  const filter: string[] = []
  segs.forEach((s, i) => {
    const dur = s.dur.toFixed(2)
    // 注意：setpts 必须在 fps 之前，否则帧率元数据变为 1/0，xfade 会拒绝 CFR 校验
    const vChain =
      fitMode === 'crop'
        ? `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,setpts=PTS-STARTPTS,fps=${FPS},format=yuv420p`
        : `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,setpts=PTS-STARTPTS,fps=${FPS},format=yuv420p`
    filter.push(`[${s.videoIdx}:v]${vChain}[v${i}]`)
    if (s.audioIdx !== null) {
      filter.push(`[${s.audioIdx}:a]atrim=0:${dur},asetpts=PTS-STARTPTS[a${i}]`)
    } else {
      filter.push(
        `[${s.videoIdx}:a]aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo,atrim=0:${dur},asetpts=PTS-STARTPTS[a${i}]`,
      )
    }
  })

  const total: number =
    useFade
      ? segs.reduce((a, s) => a + s.dur, 0) - fadeDur * (segs.length - 1)
      : segs.reduce((a, s) => a + s.dur, 0)

  let vOut = 'v0'
  let aOut = 'a0'
  if (!useFade) {
    const concatInputs = segs.map((_, i) => `[v${i}][a${i}]`).join('')
    filter.push(`${concatInputs}concat=n=${segs.length}:v=1:a=1[vout][aout]`)
    vOut = 'vout'
    aOut = 'aout'
  } else {
    // xfade / acrossfade 转场链
    let acc = segs[0].dur
    for (let i = 1; i < segs.length; i++) {
      const offset = Math.max(0, acc - fadeDur)
      filter.push(
        `[${vOut}][v${i}]xfade=transition=${transition}:duration=${fadeDur.toFixed(2)}:offset=${offset.toFixed(2)}[vx${i}]`,
      )
      filter.push(`[${aOut}][a${i}]acrossfade=d=${fadeDur.toFixed(2)}[ax${i}]`)
      vOut = `vx${i}`
      aOut = `ax${i}`
      acc = acc + segs[i].dur - fadeDur
    }
  }

  args.push('-filter_complex', filter.join(';'))
  args.push('-map', `[${vOut}]`, '-map', `[${aOut}]`)
  // 快速预览档：superfast + 高 CRF，速度优先（约 2 倍速）；正式出片用 veryfast + crf20
  const fast = bool(io.params, 'fastPreview')
  args.push(
    '-c:v', 'libx264',
    '-preset', fast ? 'superfast' : 'veryfast',
    '-crf', fast ? '28' : '20',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k',
    '-movflags', '+faststart',
  )

  const outName = `concat_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 8)}.mp4`
  const outPath = path.join(GEN_DIR, outName)
  args.push(outPath)

  onProgress(useFade ? '正在拼接（含转场渲染）…' : '正在拼接片段…', 18)
  await runFfmpeg(args, total, onProgress)

  onProgress('正在保存成片…', 96)
  const url = `/generated/${outName}`
  const poster = await makePoster(url)
  const outInfo = await probeMedia(outPath)
  const meta: Record<string, string | number> = {
    duration: fmtSec(outInfo.duration || total),
    segments: segs.length,
    ...(ignoredConnected > 0 ? { ignoredSegments: ignoredConnected } : {}),
    transition: useFade ? transition : 'cut',
    quality: fast ? 'preview' : 'final',
  }
  if (outInfo.width && outInfo.height) {
    meta.resolution = `${outInfo.width}x${outInfo.height}`
  }
  if (poster) meta.poster = poster
  return { video: { kind: 'video', url, meta } }
}

/** 为视频生成首帧海报（poster），失败时静默返回 undefined */
async function makePoster(videoUrl: string): Promise<string | undefined> {
  try {
    await ensureDirs()
    // H1：海报源只接受站内路径，远程地址不交给 ffmpeg 直抓（SSRF）
    if (!videoUrl.startsWith('/')) return undefined
    const src = await resolvePublicPath(videoUrl, '视频')
    const name = `poster_${Date.now().toString(36)}_${Math.random()
      .toString(36)
      .slice(2, 8)}.jpg`
    const out = path.join(GEN_DIR, name)
    const tryRun = (seek: string[]) =>
      new Promise<void>((resolve, reject) => {
        spawn(
          'ffmpeg',
          ['-hide_banner', '-y', ...seek, '-i', src, '-frames:v', '1', '-q:v', '4', out],
        )
          .on('error', reject)
          .on('close', (c) => (c === 0 ? resolve() : reject(new Error('poster failed'))))
      })
    try {
      await tryRun(['-ss', '0.1'])
    } catch {
      await tryRun([])
    }
    const st = await fs.stat(out).catch(() => null)
    if (!st || st.size === 0) return undefined
    return `/generated/${name}`
  } catch {
    return undefined
  }
}

/* --------------------------------- 语音合成 --------------------------------- */

async function runTTS(
  io: ExecIO,
  onProgress: ProgressFn,
): Promise<ExecOutputs> {
  const text =
    str(io.params, 'fallbackText') || io.inputs.text?.text || ''
  if (!text) throw new Error('缺少文案：请连接提示词节点或在节点内填写')
  const voiceRaw = str(io.params, 'voice')
  const voice = voiceRaw && voiceRaw !== 'default-voice' ? voiceRaw : undefined
  const speed = num(io.params, 'speed')
  // 专业参数：序列化为 TTS 语气指令（仅自定义 OpenAI 兼容供应商时真正生效）
  const instructions = buildTTSInstructions(io.params)
  const proCount = countProParams('tts', io.params)
  onProgress('正在合成语音…', 30)

  // 自定义语音供应商（OpenAI 兼容 /audio/speech）：配置且启用时使用，错误直接抛给节点显示
  const custom = await getProviderConfig('tts')
  if (custom) {
    onProgress(`使用 ${custom.accountName ?? '自定义'} · ${custom.model || '默认语音模型'}…`, 40)
    const r = await callCustomTTS(custom, text, voice, speed, instructions, onProgress)
    onProgress('正在封装音频…', 80)
    return {
      audio: {
        kind: 'audio',
        url: r.url,
        meta: {
          voice: r.voice,
          speed: speed ?? 1,
          format: r.ext,
          provider: 'custom',
          ...(proCount > 0 ? { proParams: proCount } : {}),
        },
      },
    }
  }

  // 内置智谱 TTS 不支持语气指令，已设置的专业参数在此静默忽略
  const zai = await ZAI.create()
  const res = await withRetry(
    () =>
      zai.audio.tts.create({
        input: text,
        ...(voice ? { voice } : {}),
        ...(speed ? { speed } : {}),
      }),
    { label: '语音合成', onRetry: onProgress },
  )
  onProgress('正在封装音频…', 80)
  const arrayBuffer = await res.arrayBuffer()
  const raw = Buffer.from(arrayBuffer)
  if (raw.length === 0) throw new Error('语音合成结果为空')
  // API 返回 PCM 裸流（24kHz 16bit mono），包装为 WAV
  const isWav = raw.length > 44 && raw.slice(0, 4).toString() === 'RIFF'
  const url = await saveBuffer(
    isWav ? raw : pcmToWav(raw),
    'wav',
  )
  return {
    audio: {
      kind: 'audio',
      url,
      meta: { voice: voice ?? 'default', speed: speed ?? 1, ...(proCount > 0 ? { proParams: proCount } : {}) },
    },
  }
}

/* ------------------------------ 字幕 ------------------------------ */

/** 从输入 meta 解析时长（"12.3s" 或数字） */
function metaDurationSec(data?: ExecData): number | undefined {
  const v = data?.meta?.duration
  if (typeof v === 'number' && v > 0) return v
  if (typeof v === 'string') {
    const n = Number(v.replace(/[^0-9.]/g, ''))
    if (n > 0) return n
  }
  return undefined
}

async function runSubtitle(
  io: ExecIO,
  onProgress: ProgressFn,
): Promise<ExecOutputs> {
  const mode = str(io.params, 'mode') || 'fromText'
  if (mode === 'asr') {
    // 无语音识别能力路由：明示不伪造（不用文案估算冒充识别结果）
    throw new Error(
      '暂无语音识别（ASR）供应商：字幕节点 asr 模式无法执行。请改用「文案排轴」（fromText，连接配音文案）或「手动字幕」（manual），或先用素材节点导入已有字幕文件内容',
    )
  }
  const durationSec =
    num(io.params, 'durationSec', 'duration') ??
    metaDurationSec(io.inputs.audio) ??
    metaDurationSec(io.inputs.video)
  onProgress('正在生成字幕时间轴…', 40)
  if (mode === 'manual') {
    const manual =
      str(io.params, 'manualText') ||
      str(io.params, 'text') ||
      io.inputs.text?.text ||
      ''
    if (!manual.trim()) {
      throw new Error('缺少手动字幕内容：请填写 SRT 全文或逐行文案')
    }
    const r = normalizeManualSubtitle(manual, { durationSec })
    if (r.cues.length === 0) {
      throw new Error('手动字幕解析不出有效条目：请检查 SRT 时间轴格式（HH:MM:SS,mmm --> HH:MM:SS,mmm）')
    }
    return {
      subtitle: {
        kind: 'subtitle',
        text: r.srt,
        meta: {
          mode,
          cues: r.cues.length,
          source: r.source,
          ...(r.skipped ? { skippedBlocks: r.skipped } : {}),
          duration: fmtSec(r.cues[r.cues.length - 1].endSec),
        },
      },
    }
  }
  // fromText：文案按字数比例排轴；总时长优先取配音/视频时长，否则按语速估算并在 meta 明示
  const text =
    io.inputs.text?.text ||
    str(io.params, 'text') ||
    str(io.params, 'fallbackText')
  if (!text.trim()) {
    throw new Error('缺少字幕文案：请连接配音文案/文本节点，或在本节点填写')
  }
  const r = buildSrtFromText(text, { durationSec })
  if (r.cues.length === 0) throw new Error('字幕文案为空，无法生成时间轴')
  return {
    subtitle: {
      kind: 'subtitle',
      text: r.srt,
      meta: {
        mode: 'fromText',
        cues: r.cues.length,
        duration: fmtSec(r.durationSec),
        timing: durationSec ? 'aligned' : 'estimated',
        ...(str(io.params, 'language') ? { language: str(io.params, 'language') } : {}),
      },
    },
  }
}

/* ------------------------------ 配乐 / 音效 ------------------------------ */

const MUSIC_MODEL_RE = /suno|udio|music|stable-audio|ace-step|riffusion|lyria|mureka/i

async function runMusic(
  io: ExecIO,
  onProgress: ProgressFn,
): Promise<ExecOutputs> {
  const mode = str(io.params, 'mode') || 'music'
  const prompt =
    str(io.params, 'prompt') || io.inputs.text?.text || str(io.params, 'text')
  if (!prompt.trim()) {
    throw new Error(
      mode === 'sfx' ? '缺少音效描述：请连接文本节点或在本节点填写' : '缺少配乐描述：请连接文本节点或在本节点填写',
    )
  }
  // 仅当语音能力路由指向明确的音乐模型时才尝试其生成端点；
  // 普通 TTS 模型合成朗读冒充配乐属于伪造，绝不这样做。
  const custom = await getProviderConfig('tts')
  if (!custom || !MUSIC_MODEL_RE.test(custom.model || '')) {
    throw new Error(
      `暂无${mode === 'sfx' ? '音效' : '音乐'}生成供应商：当前能力路由未配置音乐模型，无法生成${mode === 'sfx' ? '音效' : '配乐'}（不会用配音朗读冒充）。请用素材节点导入现成${mode === 'sfx' ? '音效' : '配乐'}文件，连接到成片合成的「配乐」输入`,
    )
  }
  if (custom.protocol !== 'openai') {
    throw new Error(
      `该供应商（${custom.protocol} 协议）暂不支持音乐生成，请改用 OpenAI 兼容供应商`,
    )
  }
  onProgress(`使用 ${custom.accountName ?? '自定义'} · ${custom.model} 生成${mode === 'sfx' ? '音效' : '配乐'}…`, 30)
  const durationSec = num(io.params, 'durationSec', 'duration')
  const res = await withRetry(
    () =>
      customFetch(
        `${custom.baseUrl}/audio/generations`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${custom.apiKey}`,
          },
          body: JSON.stringify({
            model: custom.model,
            prompt,
            ...(durationSec ? { duration: durationSec } : {}),
          }),
        },
        mode === 'sfx' ? '音效生成' : '配乐生成',
        180_000,
      ),
    { label: '音乐生成', onRetry: onProgress },
  )
  try {
    await assertCustomOk(res, mode === 'sfx' ? '音效生成' : '配乐生成')
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (/HTTP (404|405|501)/.test(msg)) {
      throw new Error(
        `当前供应商（${custom.accountName ?? custom.model}）不支持音乐生成端点（/audio/generations）：请换音乐模型供应商，或用素材节点导入现成音频`,
      )
    }
    throw err
  }
  const ct = res.headers.get('content-type') ?? ''
  let url: string
  if (ct.includes('audio/')) {
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length === 0) throw new Error('音乐生成结果为空')
    url = await saveBuffer(buf, audioExtFromContentType(ct))
  } else {
    const j = (await res.json().catch(() => null)) as {
      data?: { b64_json?: string; url?: string }[]
      url?: string
    } | null
    const item = j?.data?.[0]
    if (item?.b64_json) {
      url = await saveBuffer(Buffer.from(item.b64_json, 'base64'), 'mp3')
    } else if (item?.url || j?.url) {
      const remote = (item?.url || j?.url) as string
      const dl = await safeFetchBuffer(remote, {
        label: '音乐文件',
        timeoutMs: 120_000,
        maxBytes: 128 * 1024 * 1024,
      })
      url = await saveBuffer(dl.buf, audioExtFromContentType(dl.contentType))
    } else {
      throw new Error('音乐生成响应格式不兼容（缺少音频数据 / data[0].url）')
    }
  }
  return {
    audio: {
      kind: 'audio',
      url,
      meta: { mode, model: custom.model, provider: 'custom' },
    },
  }
}

/* -------------------- 图像处理节点（放大/扩图/重绘/抠图） -------------------- */

async function outputImageMeta(
  url: string,
): Promise<{ size?: { width: number; height: number }; alpha?: boolean }> {
  try {
    const { buf } = await imageBytes(url)
    return { size: parseImageSize(buf) ?? undefined, alpha: pngHasAlpha(buf) }
  } catch {
    return {}
  }
}

async function runUpscale(
  io: ExecIO,
  onProgress: ProgressFn,
): Promise<ExecOutputs> {
  const imageUrl = io.inputs.image?.url
  if (!imageUrl) throw new Error('缺少图像输入：请连接上游图像')
  const scale = Math.min(4, Math.max(1.5, num(io.params, 'scale', 'factor') ?? 2))
  onProgress('正在读取原图…', 15)
  const src = await outputImageMeta(imageUrl)
  const targetSize = src.size
    ? `${Math.min(4096, Math.round(src.size.width * scale))}x${Math.min(4096, Math.round(src.size.height * scale))}`
    : undefined
  const prompt =
    str(io.params, 'prompt') ||
    io.inputs.text?.text ||
    '高清放大这张图片：保持构图、主体与色彩完全不变，显著提升清晰度与细节质感，去除噪点与压缩痕迹'
  const r = await runImageEditCapability(
    { prompt, imageUrls: [imageUrl], size: targetSize, label: '图像放大' },
    onProgress,
  )
  const out = await outputImageMeta(r.url)
  return {
    image: {
      kind: 'image',
      url: r.url,
      meta: {
        ...r.meta,
        // 诚实标注：经图像编辑模型重绘放大，非像素级超分
        method: 'ai-edit-upscale',
        scale,
        ...(src.size ? { fromSize: `${src.size.width}x${src.size.height}` } : {}),
        ...(out.size ? { size: `${out.size.width}x${out.size.height}` } : {}),
      },
    },
  }
}

async function runOutpaint(
  io: ExecIO,
  onProgress: ProgressFn,
): Promise<ExecOutputs> {
  const imageUrl = io.inputs.image?.url
  if (!imageUrl) throw new Error('缺少图像输入：请连接上游图像')
  const direction = str(io.params, 'direction') || 'all'
  const ratio = Math.min(1, Math.max(0.1, num(io.params, 'ratio', 'expand', 'expandRatio') ?? 0.5))
  // M3：方向枚举与注册表对齐（horizontal/vertical），wide/tall 为旧别名兼容
  const dirHint: Record<string, string> = {
    all: '向四周均匀扩展画布',
    left: '向左扩展画布',
    right: '向右扩展画布',
    top: '向上扩展画布',
    bottom: '向下扩展画布',
    horizontal: '向左右两侧扩展画布（变宽幅）',
    vertical: '向上下两侧扩展画布（变竖幅）',
    wide: '向左右两侧扩展画布（变宽幅）',
    tall: '向上下两侧扩展画布（变竖幅）',
  }
  onProgress('正在读取原图…', 15)
  const src = await outputImageMeta(imageUrl)
  let targetSize: string | undefined
  if (src.size) {
    let { width: w, height: h } = src.size
    if (direction === 'left' || direction === 'right' || direction === 'horizontal' || direction === 'wide') w = Math.round(w * (1 + ratio))
    else if (direction === 'top' || direction === 'bottom' || direction === 'vertical' || direction === 'tall') h = Math.round(h * (1 + ratio))
    else {
      w = Math.round(w * (1 + ratio))
      h = Math.round(h * (1 + ratio))
    }
    targetSize = `${Math.min(4096, w)}x${Math.min(4096, h)}`
  }
  const extra = str(io.params, 'prompt') || io.inputs.text?.text || ''
  const prompt = [
    `${dirHint[direction] ?? dirHint.all}，在原图边缘之外自然延展场景（outpainting）：`,
    '原图主体与内容保持不变、位置不偏移，延展部分与原图光线、透视、风格无缝衔接。',
    extra,
  ]
    .filter(Boolean)
    .join('')
  // M3：size=auto（新默认）或存量默认值 1024x576 且选了具体方向时，
  // 按方向推算尺寸，不让默认 size 覆盖方向；用户显式选其他尺寸才尊重
  const sizeParam = str(io.params, 'size')
  const explicitSize =
    sizeParam && sizeParam !== 'auto' && !(direction !== 'all' && sizeParam === '1024x576' && targetSize)
      ? sizeParam
      : undefined
  const r = await runImageEditCapability(
    {
      prompt,
      imageUrls: [imageUrl],
      size: explicitSize || targetSize,
      label: '扩图',
    },
    onProgress,
  )
  const out = await outputImageMeta(r.url)
  return {
    image: {
      kind: 'image',
      url: r.url,
      meta: {
        ...r.meta,
        method: 'ai-edit-outpaint',
        direction,
        ratio,
        sizeSource: explicitSize ? 'param' : 'direction',
        ...(src.size ? { fromSize: `${src.size.width}x${src.size.height}` } : {}),
        ...(out.size ? { size: `${out.size.width}x${out.size.height}` } : {}),
      },
    },
  }
}

async function runInpaint(
  io: ExecIO,
  onProgress: ProgressFn,
): Promise<ExecOutputs> {
  const imageUrl = io.inputs.image?.url
  if (!imageUrl) throw new Error('缺少图像输入：请连接上游图像')
  const maskUrl = io.inputs.mask?.url
  if (!maskUrl) {
    throw new Error('缺少 mask 输入：请连接蒙版图像（白色区域为重绘范围），无蒙版时请改用图生图节点')
  }
  const prompt = str(io.params, 'prompt') || io.inputs.text?.text || ''
  if (!prompt.trim()) throw new Error('缺少提示词：请描述蒙版区域要重绘成什么')
  const size = str(io.params, 'size') || undefined
  const r = await runImageEditCapability(
    { prompt, imageUrls: [imageUrl], maskUrl, size, label: '局部重绘' },
    onProgress,
  )
  return { image: { kind: 'image', url: r.url, meta: { ...r.meta, method: 'inpaint' } } }
}

async function runCutout(
  io: ExecIO,
  onProgress: ProgressFn,
): Promise<ExecOutputs> {
  const imageUrl = io.inputs.image?.url
  if (!imageUrl) throw new Error('缺少图像输入：请连接上游图像')
  const background = str(io.params, 'background') || 'transparent'
  const custom = await getProviderConfig('image')
  if (!custom && background === 'transparent') {
    // 内置编辑无透明通道能力：提前明示，不浪费一次生成再产出无 alpha 的假抠图
    throw new Error(
      '内置图像模型不支持透明背景抠图：请在「模型服务配置」中为图像能力配置支持透明背景的 OpenAI 兼容供应商（如 gpt-image），或把背景改为纯白/纯黑',
    )
  }
  const subject = str(io.params, 'prompt') || io.inputs.text?.text || ''
  const bgHint =
    background === 'white'
      ? '去除原背景，主体置于纯白背景上'
      : background === 'black'
        ? '去除原背景，主体置于纯黑背景上'
        : '去除背景，输出透明背景 PNG'
  const prompt = subject
    ? `抠出主体「${subject}」，${bgHint}，主体边缘干净完整`
    : `抠出画面主体，${bgHint}，主体边缘干净完整`
  const r = await runImageEditCapability(
    {
      prompt,
      imageUrls: [imageUrl],
      label: '抠图',
      ...(background === 'transparent'
        ? { formFields: { background: 'transparent', output_format: 'png' } }
        : {}),
    },
    onProgress,
  )
  const out = await outputImageMeta(r.url)
  if (background === 'transparent' && !out.alpha) {
    throw new Error(
      '抠图未生效：供应商返回的图片不带透明通道（可能该模型不支持透明背景）。请换支持透明背景的图像模型，或把背景改为纯白/纯黑',
    )
  }
  const outs: ExecOutputs = {
    image: {
      kind: 'image',
      url: r.url,
      meta: { ...r.meta, method: 'cutout', background, ...(out.alpha ? { alpha: 1 } : {}) },
    },
  }
  // 蒙版输出：从透明通道提取（sharp）；无 alpha 或提取失败则不产出 mask 并在 meta 明示
  if (out.alpha) {
    try {
      const sharp = (await import('sharp')).default
      const { buf } = await imageBytes(r.url)
      const maskBuf = await sharp(buf).extractChannel('alpha').png().toBuffer()
      await ensureDirs()
      const maskName = `mask_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}.png`
      await fs.writeFile(path.join(GEN_DIR, maskName), maskBuf)
      outs.mask = { kind: 'mask', url: `/generated/${maskName}`, meta: { source: 'cutout-alpha' } }
    } catch {
      outs.image.meta = { ...outs.image.meta, mask: 'unavailable' }
    }
  }
  return outs
}

/* ------------------------------ 批量扇出 ------------------------------ */

async function runBatch(
  io: ExecIO,
  onProgress: ProgressFn,
): Promise<ExecOutputs> {
  const rawPrompts = io.params.prompts
  const hasOwnPrompts =
    (Array.isArray(rawPrompts) && rawPrompts.length > 0) ||
    (typeof rawPrompts === 'string' && rawPrompts.trim().length > 0)
  const ownLines = (
    Array.isArray(rawPrompts)
      ? rawPrompts.map((x) => String(x))
      : typeof rawPrompts === 'string'
        ? rawPrompts.split(/\r?\n/)
        : []
  )
    .map((l) => l.trim())
    .filter(Boolean)
  // M1 数量语义（与 hint 对齐）：多行提示词按行数逐条；单条主题按 count 重复
  const theme = (io.inputs.text?.text ?? '').trim()
  const plan = resolveBatchPlan(hasOwnPrompts ? ownLines : [], theme, num(io.params, 'count'))
  const lines = plan.prompts
  if (lines.length === 0) {
    throw new Error('缺少批量提示词：请在节点内每行填写一条，或连接上游文本（每行一条）')
  }
  const requested = plan.requested
  const total = lines.length
  const refUrl = io.inputs.image?.url
  const size = str(io.params, 'size') || undefined
  const items: ExecData[] = []
  const failures: string[] = []
  for (let i = 0; i < total; i++) {
    const prompt = lines[i]
    onProgress(
      `批量生成中 ${i + 1}/${total}：${prompt.slice(0, 24)}…`,
      Math.round(5 + (i / total) * 90),
    )
    try {
      const sub: ExecIO = {
        inputs: refUrl
          ? { image: { kind: 'image', url: refUrl }, text: { kind: 'text', text: prompt } }
          : { text: { kind: 'text', text: prompt } },
        params: { prompt, ...(size ? { size } : {}) },
      }
      const out = refUrl
        ? await runImageEdit(sub, (stage, p) =>
            onProgress(`第 ${i + 1}/${total} 张：${stage}`, Math.round(5 + ((i + p / 100) / total) * 90)),
          )
        : await runImageGen(sub, (stage, p) =>
            onProgress(`第 ${i + 1}/${total} 张：${stage}`, Math.round(5 + ((i + p / 100) / total) * 90)),
          )
      const img = out.image
      if (img?.url) {
        items.push({ ...img, meta: { ...(img.meta ?? {}), prompt: prompt.slice(0, 80), index: i + 1 } })
      } else {
        failures.push(`第 ${i + 1} 张无结果`)
      }
    } catch (err) {
      failures.push(`第 ${i + 1} 张：${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (items.length === 0) {
    throw new Error(`批量生成全部失败：${failures[0] ?? '未知原因'}`)
  }
  onProgress(
    failures.length
      ? `批量完成 ${items.length}/${total} 张，${failures.length} 张失败`
      : `批量完成 ${items.length} 张`,
    96,
  )
  return {
    image: {
      kind: 'image',
      url: items[0].url,
      items,
      meta: {
        count: items.length,
        requested,
        mode: plan.mode,
        ...(plan.truncated > 0 ? { truncated: plan.truncated } : {}),
        ...(failures.length
          ? { failed: failures.length, firstError: failures[0].slice(0, 160) }
          : {}),
      },
    },
  }
}

/* ------------------------------ 视频延长 ------------------------------ */

async function runVideoExtend(
  io: ExecIO,
  onProgress: ProgressFn,
  onRemoteTask?: (taskId: string) => void,
): Promise<ExecOutputs> {
  const videoUrl = io.inputs.video?.url
  if (!videoUrl) throw new Error('缺少视频输入：请连接上游视频节点')
  const prompt = str(io.params, 'prompt') || io.inputs.text?.text || ''
  const requestedDuration = num(io.params, 'duration', 'durationSec')
  // 实现路径（真实能力组合，非伪造）：抽原片尾帧 → 图生视频续生成 → 与原片拼接。
  // M2：当前供应商不支持精确延长时长，duration 仅作目标记录，实际以续段为准并明示
  onProgress(
    requestedDuration
      ? `正在抽取原片尾帧…（目标延长 ${requestedDuration}s，实际时长由模型决定）`
      : '正在抽取原片尾帧…',
    5,
  )
  let frameUrl: string
  try {
    const videoPath = await resolveMediaPath(videoUrl, 'video')
    const info = await probeMedia(videoPath)
    await ensureDirs()
    const frameName = `tail_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}.jpg`
    const framePath = path.join(GEN_DIR, frameName)
    const seek = info.duration > 0.4 ? (info.duration - 0.3).toFixed(2) : '0'
    await runFfmpeg(
      ['-ss', seek, '-i', videoPath, '-frames:v', '1', '-q:v', '3', framePath],
      0,
      () => undefined,
    )
    frameUrl = `/generated/${frameName}`
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (/ENOENT|spawn ffmpeg/i.test(msg)) {
      throw new Error(
        '视频延长需要服务端 ffmpeg 抽取尾帧，当前部署环境无 ffmpeg：请在本地/服务端环境运行，或手动抽帧后用图生视频续接再拼接',
      )
    }
    throw new Error(`原片尾帧抽取失败：${msg}`)
  }
  onProgress('正在以尾帧续生成视频…', 12)
  const ext = await runImageToVideo(
    {
      inputs: {
        image: { kind: 'image', url: frameUrl },
        ...(prompt ? { text: { kind: 'text', text: prompt } } : {}),
      },
      params: io.params,
    },
    (stage, p) => onProgress(stage, Math.round(12 + p * 0.68)),
    onRemoteTask,
  )
  const extUrl = ext.video?.url
  if (!extUrl) throw new Error('续生成未返回视频')
  onProgress('正在拼接原片与续段…', 85)
  const merged = await runConcat(
    {
      inputs: {
        v1: { kind: 'video', url: videoUrl },
        v2: { kind: 'video', url: extUrl },
      },
      params: { transition: 'none', fitMode: 'pad' },
    },
    (stage, p) => onProgress(stage, Math.round(85 + p * 0.14)),
  )
  const out = merged.video
  return {
    video: {
      kind: 'video',
      url: out?.url,
      meta: {
        ...(out?.meta ?? {}),
        extended: 1,
        method: 'tail-frame-continue',
        ...(requestedDuration
          ? { requestedDuration, durationNote: '目标时长仅记录，实际延长由模型决定' }
          : {}),
      },
    },
  }
}

/* -------------------- 直通类节点（锚点 / 导出 / 素材） -------------------- */

async function runAnchor(io: ExecIO): Promise<ExecOutputs> {
  const items = inputItems(io, 'refs').filter((i) => i.url)
  const single = io.inputs.image?.url
    ? [{ kind: 'image', url: io.inputs.image.url }]
    : []
  const all = items.length ? items : single
  if (all.length === 0) {
    throw new Error('缺少参考图：请把角色/场景参考图连接到锚点节点的 refs 输入')
  }
  const normalized = all.map((i) => ({ kind: 'image', url: i.url, meta: i.meta }))
  return {
    image: {
      kind: 'image',
      url: normalized[0].url,
      items: normalized,
      meta: {
        anchorName: str(io.params, 'anchorName') || str(io.params, 'name') || '锚点',
        ...(str(io.params, 'description')
          ? { description: str(io.params, 'description').slice(0, 200) }
          : {}),
        count: normalized.length,
      },
    },
  }
}

async function runExport(io: ExecIO): Promise<ExecOutputs> {
  // 直通导出：同名端口原样输出，不转码；format/resolution/bitrate 记入 meta 供下载侧使用，
  // meta.transcoded=0 明示未做格式转换（避免把直通冒充已按参数导出）
  const outs: ExecOutputs = {}
  for (const port of ['image', 'video', 'audio', 'subtitle'] as const) {
    const input = io.inputs[port]
    if (input && (input.url || input.text)) {
      outs[port] = {
        ...input,
        kind: port,
        meta: {
          ...(input.meta ?? {}),
          transcoded: 0,
          ...(str(io.params, 'format') ? { exportFormat: str(io.params, 'format') } : {}),
          ...(str(io.params, 'resolution')
            ? { exportResolution: str(io.params, 'resolution') }
            : {}),
          ...(num(io.params, 'bitrate') ? { exportBitrate: num(io.params, 'bitrate') as number } : {}),
        },
      }
    }
  }
  if (Object.keys(outs).length === 0) {
    throw new Error('缺少导出输入：请连接图像 / 视频 / 音频 / 字幕任一上游')
  }
  return outs
}

async function runMaterial(io: ExecIO): Promise<ExecOutputs> {
  const kind = str(io.params, 'assetKind') || 'image'
  const url = str(io.params, 'assetUrl')
  if (!url) throw new Error('素材地址为空：请上传素材或从素材库选择')
  if (!['image', 'video', 'audio'].includes(kind)) {
    throw new Error(`不支持的素材类型：${kind}`)
  }
  return {
    [kind]: {
      kind,
      url,
      meta: {
        source: str(io.params, 'source') || 'library',
        ...(str(io.params, 'assetName') ? { name: str(io.params, 'assetName') } : {}),
      },
    },
  }
}

/* ------------- 截取/抽帧服务端兜底（画布执行走浏览器，见 browser-media） ------------- */

async function runTrimVideoServer(
  io: ExecIO,
  onProgress: ProgressFn,
): Promise<ExecOutputs> {
  const videoUrl = io.inputs.video?.url
  if (!videoUrl) throw new Error('缺少视频输入：请连接上游视频节点')
  const start = Math.max(0, num(io.params, 'start', 'startSec', 'from') ?? 0)
  const end = num(io.params, 'end', 'endSec', 'to')
  if (end !== undefined && end <= start) {
    throw new Error(`截取终点（${fmtSec(end)}）必须晚于起点（${fmtSec(start)}）`)
  }
  onProgress('正在截取片段…', 20)
  const videoPath = await resolveMediaPath(videoUrl, 'video')
  await ensureDirs()
  const outName = `trim_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}.mp4`
  const args = ['-ss', start.toFixed(3), '-i', videoPath]
  if (end !== undefined) args.push('-t', (end - start).toFixed(3))
  args.push(
    '-map', '0:v', '-map', '0:a?',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart',
    path.join(GEN_DIR, outName),
  )
  try {
    await runFfmpeg(args, end ? end - start : 0, onProgress)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (/ENOENT|spawn ffmpeg/i.test(msg)) {
      throw new Error('当前部署环境无服务端 ffmpeg：截取片段请在画布中运行（浏览器合成）')
    }
    throw err
  }
  return {
    video: {
      kind: 'video',
      url: `/generated/${outName}`,
      meta: { start: fmtSec(start), ...(end ? { end: fmtSec(end) } : {}) },
    },
  }
}

async function runExtractFrameServer(
  io: ExecIO,
  onProgress: ProgressFn,
): Promise<ExecOutputs> {
  const videoUrl = io.inputs.video?.url
  if (!videoUrl) throw new Error('缺少视频输入：请连接上游视频节点')
  const timeSec = Math.max(0, num(io.params, 'timeSec', 'time', 'atSec', 'second', 'timestamp') ?? 0)
  onProgress('正在抽取画面…', 30)
  const videoPath = await resolveMediaPath(videoUrl, 'video')
  await ensureDirs()
  const outName = `frame_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}.png`
  try {
    await runFfmpeg(
      ['-ss', timeSec.toFixed(3), '-i', videoPath, '-frames:v', '1', path.join(GEN_DIR, outName)],
      0,
      () => undefined,
    )
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (/ENOENT|spawn ffmpeg/i.test(msg)) {
      throw new Error('当前部署环境无服务端 ffmpeg：抽帧请在画布中运行（浏览器 canvas）')
    }
    throw err
  }
  return {
    image: {
      kind: 'image',
      url: `/generated/${outName}`,
      meta: { method: 'ffmpeg', time: fmtSec(timeSec) },
    },
  }
}

/* --------------------------------- 统一入口 --------------------------------- */

export async function executeNode(
  nodeType: string,
  io: ExecIO,
  onProgress: ProgressFn,
  onRemoteTask?: (taskId: string) => void,
): Promise<ExecOutputs> {
  switch (nodeType) {
    case 'enhancer':
      return runEnhancer(io, onProgress)
    case 'storyboard':
      return runStoryboard(io, onProgress)
    case 'subtitle':
      return runSubtitle(io, onProgress)
    case 'music':
      return runMusic(io, onProgress)
    case 'imageGen':
      return runImageGen(io, onProgress)
    case 'imageEdit':
      return runImageEdit(io, onProgress)
    case 'upscale':
      return runUpscale(io, onProgress)
    case 'outpaint':
      return runOutpaint(io, onProgress)
    case 'inpaint':
      return runInpaint(io, onProgress)
    case 'cutout':
      return runCutout(io, onProgress)
    case 'batch':
      return runBatch(io, onProgress)
    case 'textToVideo':
      return runTextToVideo(io, onProgress, onRemoteTask)
    case 'imageToVideo':
      return runImageToVideo(io, onProgress, onRemoteTask)
    case 'videoExtend':
      return runVideoExtend(io, onProgress, onRemoteTask)
    case 'tts':
      return runTTS(io, onProgress)
    case 'anchor':
      return runAnchor(io)
    case 'export':
      return runExport(io)
    case 'material':
      return runMaterial(io)
    // 以下四类画布执行时由 executor 拦截走浏览器（ffmpeg.wasm/canvas），
    // 服务端保留同契约兜底（直连 API / 本地环境）
    case 'avMerge':
      return runAvMerge(io, onProgress)
    case 'concat':
      return runConcat(io, onProgress)
    case 'trimVideo':
      return runTrimVideoServer(io, onProgress)
    case 'extractFrame':
      return runExtractFrameServer(io, onProgress)
    default:
      throw new Error(`节点类型 ${nodeType} 不可执行`)
  }
}

/* ------------------------------ 远程任务找回 ------------------------------ */

export interface ReclaimResult {
  status: 'success' | 'failed' | 'running'
  output?: ExecOutputs
  error?: string
  /** 远端任务仍在进行时返回已等待秒数 */
  elapsed?: number
}

/**
 * 查询远端视频任务状态；可选等待其完成（等待模式下每 5s 轮询一次）。
 * - success：下载成片 + 首帧海报，返回可直接回填节点的 outputs
 * - failed：返回远端失败信息
 * - running：返回已等待时间（仅在非等待模式 / 等待超时后）
 */
export async function reclaimRemoteVideoTask(
  taskId: string,
  opts: { waitMs?: number; onProgress?: ProgressFn } = {},
): Promise<ReclaimResult> {
  const zai = await ZAI.create()
  const start = Date.now()
  const waitMs = opts.waitMs ?? 0
  for (;;) {
    let r
    try {
      r = await zai.async.result.query(taskId)
    } catch {
      if (Date.now() - start > Math.max(waitMs, 15000)) {
        return { status: 'running', elapsed: Math.round((Date.now() - start) / 1000) }
      }
      await sleep(4000)
      continue
    }
    if (r?.task_status === 'SUCCESS') {
      const url = r.video_result?.[0]?.url || r.video_url || r.url || r.video || ''
      if (!url) return { status: 'failed', error: '云端任务成功但未返回视频地址' }
      opts.onProgress?.('正在下载找回的视频…', 80)
      const localUrl = await downloadTo(url, 'video')
      const poster = await makePoster(localUrl)
      const meta: Record<string, string | number> = { reclaimed: 1 }
      if (poster) meta.poster = poster
      return {
        status: 'success',
        output: { video: { kind: 'video', url: localUrl, meta } },
      }
    }
    if (r?.task_status === 'FAIL') {
      return { status: 'failed', error: '云端任务生成失败，请调整提示词后重试' }
    }
    if (Date.now() - start >= waitMs) {
      return { status: 'running', elapsed: Math.round((Date.now() - start) / 1000) }
    }
    opts.onProgress?.(
      `正在找回云端任务… 已查询 ${Math.round((Date.now() - start) / 1000)}s`,
      30,
    )
    await sleep(5000)
  }
}
