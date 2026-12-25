'use client'

/**
 * 浏览器端媒体合成（ffmpeg.wasm）
 *
 * avMerge / concat / trimVideo 走 ffmpeg.wasm，extractFrame 走 canvas
 * （跨域污染时回退 ffmpeg.wasm 抽帧）。云端（Cloudflare）无服务端 ffmpeg，
 * 这四类节点由 executor 在浏览器拦截执行，不再打服务端 runner。
 *
 * - 引擎：动态 import @ffmpeg/ffmpeg + @ffmpeg/util，core 从 CDN 加载
 *   （单线程版，无需 COOP/COEP 跨源隔离头；首次加载约 30MB，阶段文案明示）
 * - 进度：ffmpeg progress 事件回写节点 stage/progress
 * - 降档：首次合成失败自动降一档重试（superfast + 高 CRF + 限宽），
 *   meta.downgraded=1 明示；再失败透传 ffmpeg 日志尾部并提示开启 fastPreview
 * - 产物：blob 走现有 /api/uploads 链路落库；上传失败则以 blob URL 呈现，
 *   meta.persisted=0 + warning 明示未落库（刷新后失效），绝不假装已保存
 * - 并发：wasm 实例不可重入，全部任务串行排队
 */
import type { NodeOutput } from './types'
import { concatSegmentUrls } from './execution-guards'

/** 契约扩展字段（types.ts 由核心注册表批次落地 items；此处兼容读取） */
type ExtOutput = NodeOutput & { items?: NodeOutput[] }

export const BROWSER_MEDIA_NODE_TYPES = new Set([
  'avMerge',
  'concat',
  'trimVideo',
  'extractFrame',
])

export interface BrowserMediaResult {
  outputs: Record<string, NodeOutput>
  /** 非致命明示（如产物未落库、原声无音轨被忽略），executor 以 toast 呈现 */
  warning?: string
}

type ProgressFn = (stage: string, progress: number) => void

interface RunOpts {
  isAborted?: () => boolean
}

const CORE_BASE = 'https://unpkg.com/@ffmpeg/core@0.12.10/dist/umd'

/* --------------------------------- 参数工具 --------------------------------- */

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

function bool(params: Record<string, unknown>, key: string): boolean {
  return params[key] === true || params[key] === 'true'
}

function str(params: Record<string, unknown>, key: string): string {
  const v = params[key]
  return typeof v === 'string' ? v.trim() : ''
}

const fmtSec = (s: number) => `${Math.round(s * 10) / 10}s`

function evenize(n: number | undefined, fallback: number): number {
  const v = n && n > 0 ? Math.round(n) : fallback
  return Math.max(2, v % 2 === 0 ? v : v - 1)
}

/** 按上限宽度等比缩放（保持偶数尺寸），未超限原样返回 */
function capSize(w: number, h: number, capWidth: number): { w: number; h: number } {
  if (w <= capWidth) return { w, h }
  const scale = capWidth / w
  return { w: evenize(capWidth, capWidth), h: evenize(h * scale, 2) }
}

/* ------------------------------- 媒体探测 ---------------------------------- */

interface MediaProbe {
  duration: number
  width?: number
  height?: number
}

/** 用 <video>/<audio> 元数据探测时长与尺寸（跨域也可读元数据，不读像素） */
function probeMediaElement(url: string, kind: 'video' | 'audio'): Promise<MediaProbe> {
  return new Promise((resolve) => {
    const el = document.createElement(kind) as HTMLVideoElement
    let settled = false
    const done = (p: MediaProbe) => {
      if (settled) return
      settled = true
      el.removeAttribute('src')
      resolve(p)
    }
    const timer = setTimeout(() => done({ duration: 0 }), 12_000)
    el.preload = 'metadata'
    el.muted = true
    el.onloadedmetadata = () => {
      clearTimeout(timer)
      done({
        duration: Number.isFinite(el.duration) ? el.duration : 0,
        width: el.videoWidth || undefined,
        height: el.videoHeight || undefined,
      })
    }
    el.onerror = () => {
      clearTimeout(timer)
      done({ duration: 0 })
    }
    el.src = url
  })
}

/**
 * 探测媒体是否含音轨（H5 三态，杜绝误判静默丢声/补静音）：
 * - 'yes'：WebAudio 解码成功，确有音轨；
 * - 'unknown'：大文件跳过 / 解码失败（编码不支持、超时、无音轨都可能），
 *   不得当作无音轨——先按有音轨尝试 ffmpeg，失败再换策略（补静音/去原声）并明示。
 * decodeAudioData 对无音轨视频与不支持编码一律抛错，无法区分，故无 'no' 确证路径。
 */
export type AudioProbe = 'yes' | 'unknown'

async function detectHasAudio(bytes: Uint8Array): Promise<AudioProbe> {
  if (bytes.byteLength > 60 * 1024 * 1024) return 'unknown'
  let ctx: AudioContext | null = null
  try {
    ctx = new AudioContext()
    const copy = bytes.slice().buffer as ArrayBuffer
    const decoded = await Promise.race([
      ctx.decodeAudioData(copy),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('probe timeout')), 8_000),
      ),
    ])
    return decoded.duration > 0 && decoded.numberOfChannels > 0 ? 'yes' : 'unknown'
  } catch {
    return 'unknown'
  } finally {
    void ctx?.close().catch(() => undefined)
  }
}

/** 读取上游媒体字节（同源路径 / blob: / data: / 远程 URL） */
async function fetchMediaBytes(url: string, label: string): Promise<Uint8Array> {
  let res: Response
  try {
    res = await fetch(url)
  } catch {
    throw new Error(`${label}读取失败：无法获取上游媒体（可能是跨域限制），请改用素材库/上传的同源文件`)
  }
  if (!res.ok) throw new Error(`${label}读取失败：HTTP ${res.status}`)
  return new Uint8Array(await res.arrayBuffer())
}

function extOf(url: string, fallback: string): string {
  const clean = url.split('?')[0].split('#')[0]
  const m = clean.match(/\.([a-z0-9]{2,5})$/i)
  return m ? m[1].toLowerCase() : fallback
}

/* ------------------------------ ffmpeg.wasm -------------------------------- */

type FFmpegInstance = InstanceType<typeof import('@ffmpeg/ffmpeg').FFmpeg>

let ffmpegInstance: FFmpegInstance | null = null
let ffmpegLoading: Promise<FFmpegInstance> | null = null
let logTail: string[] = []
let progressHandler: ((ratio: number) => void) | null = null

async function loadFFmpeg(onProgress: ProgressFn): Promise<FFmpegInstance> {
  if (ffmpegInstance) return ffmpegInstance
  if (!ffmpegLoading) {
    ffmpegLoading = (async () => {
      onProgress('正在加载浏览器合成引擎（ffmpeg.wasm，首次约 30MB，来自 CDN）…', 4)
      const [{ FFmpeg }, { toBlobURL }] = await Promise.all([
        import('@ffmpeg/ffmpeg'),
        import('@ffmpeg/util'),
      ])
      const ffmpeg = new FFmpeg()
      ffmpeg.on('log', ({ message }) => {
        logTail.push(message)
        if (logTail.length > 60) logTail = logTail.slice(-60)
      })
      ffmpeg.on('progress', ({ progress }) => {
        if (Number.isFinite(progress)) progressHandler?.(Math.min(1, Math.max(0, progress)))
      })
      await ffmpeg.load({
        coreURL: await toBlobURL(`${CORE_BASE}/ffmpeg-core.js`, 'text/javascript'),
        wasmURL: await toBlobURL(`${CORE_BASE}/ffmpeg-core.wasm`, 'application/wasm'),
      })
      ffmpegInstance = ffmpeg
      return ffmpeg
    })().catch((err) => {
      ffmpegLoading = null
      const msg = err instanceof Error ? err.message : String(err)
      throw new Error(
        `浏览器合成引擎加载失败（${msg}）：请检查网络能否访问 CDN（unpkg.com），或改用服务端环境合成`,
      )
    })
  }
  return ffmpegLoading
}

/** wasm 实例不可重入：全部浏览器合成任务串行排队 */
let queue: Promise<unknown> = Promise.resolve()
function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn)
  queue = run.catch(() => undefined)
  return run
}

interface ExecSpec {
  /** 写入 wasm 文件系统的输入文件 */
  files: { name: string; data: Uint8Array }[]
  args: string[]
  outputName: string
  stage: string
}

/** 执行一次 ffmpeg：写输入 → exec（进度/中止）→ 读产物 → 清理 */
async function execFFmpeg(
  spec: ExecSpec,
  onProgress: ProgressFn,
  opts: RunOpts,
): Promise<Uint8Array> {
  const ffmpeg = await loadFFmpeg(onProgress)
  if (opts.isAborted?.()) throw new Error('__ABORT__')
  logTail = []
  for (const f of spec.files) await ffmpeg.writeFile(f.name, f.data)
  progressHandler = (ratio) => {
    onProgress(spec.stage, Math.min(94, Math.round(12 + ratio * 80)))
  }
  // 中止看守：用户点停止时 terminate 引擎（下次运行自动重载）
  const watcher = setInterval(() => {
    if (opts.isAborted?.()) {
      try {
        ffmpeg.terminate()
      } catch {
        /* 忽略 */
      }
      if (ffmpegInstance === ffmpeg) ffmpegInstance = null
      ffmpegLoading = null
    }
  }, 500)
  try {
    const code = await ffmpeg.exec(spec.args)
    if (opts.isAborted?.()) throw new Error('__ABORT__')
    if (code !== 0) {
      const tail = logTail.filter((l) => l.trim()).slice(-3).join(' ')
      throw new Error(`ffmpeg 合成失败（code ${code}）${tail ? `：${tail}` : ''}`)
    }
    const data = await ffmpeg.readFile(spec.outputName)
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
    if (!bytes || bytes.byteLength === 0) throw new Error('合成产物为空')
    return bytes
  } finally {
    clearInterval(watcher)
    progressHandler = null
    for (const f of [...spec.files.map((x) => x.name), spec.outputName]) {
      try {
        await ffmpeg.deleteFile(f)
      } catch {
        /* 清理失败忽略（terminate 后文件系统已重置） */
      }
    }
  }
}

/**
 * 带降档的执行：主档失败自动降一档重试并明示；
 * 已是快速预览档则直接透传并提示。返回产物与是否降档。
 */
async function execWithDowngrade(
  build: (downgraded: boolean) => ExecSpec,
  fastPreview: boolean,
  onProgress: ProgressFn,
  opts: RunOpts,
): Promise<{ bytes: Uint8Array; downgraded: boolean }> {
  try {
    return { bytes: await execFFmpeg(build(false), onProgress, opts), downgraded: false }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (msg === '__ABORT__') throw err
    if (fastPreview) {
      throw new Error(`${msg}。已是快速预览档仍失败：请缩短片段、降低源分辨率或检查源文件是否损坏`)
    }
    onProgress('合成失败，正在降档（快速预览参数）重试…', 15)
    try {
      return { bytes: await execFFmpeg(build(true), onProgress, opts), downgraded: true }
    } catch (err2) {
      const msg2 = err2 instanceof Error ? err2.message : String(err2)
      if (msg2 === '__ABORT__') throw err2
      throw new Error(
        `浏览器合成失败。主档：${msg}；降档重试：${msg2}。可开启节点「快速预览档」、缩短片段或换源文件后重试`,
      )
    }
  }
}

/* ------------------------------ 产物落库 ----------------------------------- */

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('产物读取失败'))
    reader.readAsDataURL(blob)
  })
}

/** 产物上传现有 uploads 链路；失败回退 blob URL 并明示未落库 */
async function persistBlob(
  bytes: Uint8Array,
  mime: string,
  onProgress: ProgressFn,
): Promise<{ url: string; persisted: boolean; warning?: string }> {
  onProgress('正在保存产物…', 96)
  const blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: mime })
  try {
    const dataUrl = await blobToDataUrl(blob)
    const res = await fetch('/api/uploads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataUrl }),
    })
    const j = (await res.json().catch(() => ({}))) as { url?: string; error?: string }
    if (!res.ok || !j.url) throw new Error(j.error || `HTTP ${res.status}`)
    return { url: j.url, persisted: true }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return {
      url: URL.createObjectURL(blob),
      persisted: false,
      warning: `产物未落库（上传失败：${msg}），当前为浏览器临时地址，刷新页面后失效，请及时下载`,
    }
  }
}

/* ------------------------------- 成片合成 ---------------------------------- */

async function runAvMergeBrowser(
  inputs: Record<string, NodeOutput>,
  params: Record<string, unknown>,
  onProgress: ProgressFn,
  opts: RunOpts,
): Promise<BrowserMediaResult> {
  const videoUrl = inputs.video?.url
  if (!videoUrl) throw new Error('缺少视频输入：请连接上游视频节点')
  const voiceUrl = inputs.audio?.url
  const musicUrl = inputs.music?.url
  // H3：已连接但无数据的可选轨明示报错，不静默当未连接
  if (inputs.audio && !voiceUrl && !inputs.audio.text) {
    throw new Error('配音输入已连接但无数据：请先运行上游配音节点，或断开该连线')
  }
  if (inputs.music && !musicUrl && !inputs.music.text) {
    throw new Error('配乐输入已连接但无数据：请先运行上游配乐/素材节点，或断开该连线')
  }
  if (inputs.subtitle && !inputs.subtitle.text && !inputs.subtitle.url) {
    throw new Error('字幕输入已连接但无数据：请先运行上游字幕节点，或断开该连线')
  }
  const subtitleText =
    inputs.subtitle?.text ??
    (inputs.subtitle?.url
      ? await fetch(inputs.subtitle.url)
          .then((r) => (r.ok ? r.text() : ''))
          .catch(() => '')
      : '')
  const keepOriginal = bool(params, 'keepOriginal')
  if (!voiceUrl && !musicUrl && !keepOriginal && !subtitleText.trim()) {
    throw new Error('缺少音频输入：请连接配音 / 配乐节点，或开启「保留视频原声」')
  }
  const fastPreview = bool(params, 'fastPreview')
  const durationMode = str(params, 'durationMode') || 'video'

  onProgress('正在读取媒体…', 6)
  const videoBytes = await fetchMediaBytes(videoUrl, '视频')
  const vProbe = await probeMediaElement(videoUrl, 'video')
  const sources: { name: string; bytes: Uint8Array; volume: number; duration: number }[] = []
  const warnings: string[] = []

  // 输入序号：0=视频，其后依次配音/配乐/字幕（字幕单独记序号）
  let nextIdx = 1
  const audioInputs: { idx: number; volume: number }[] = []
  const files: { name: string; data: Uint8Array }[] = [
    { name: `video.${extOf(videoUrl, 'mp4')}`, data: videoBytes },
  ]
  let originalProbe: AudioProbe | null = null
  if (keepOriginal) {
    originalProbe = await detectHasAudio(videoBytes)
    // H5：探测确证/未知都先按有原声尝试；未知时失败换策略去原声重试并明示
    audioInputs.push({ idx: 0, volume: num(params, 'videoVolume') ?? 1 })
    if (originalProbe === 'unknown') {
      warnings.push('原声音轨探测不确定，先按有原声合成；若失败将自动改无原声重试')
    }
  }
  const addAudio = async (url: string, label: string, volume: number) => {
    const bytes = await fetchMediaBytes(url, label)
    const name = `${label === '配音' ? 'voice' : 'music'}.${extOf(url, 'wav')}`
    files.push({ name, data: bytes })
    const probe = await probeMediaElement(url, 'audio')
    sources.push({ name, bytes, volume, duration: probe.duration })
    audioInputs.push({ idx: nextIdx++, volume })
  }
  if (voiceUrl) await addAudio(voiceUrl, '配音', num(params, 'audioVolume') ?? 1)
  if (musicUrl) await addAudio(musicUrl, '配乐', num(params, 'musicVolume') ?? 0.6)

  let subtitleIdx = -1
  // burnSubtitle=true 时烧录进画面（libass），失败回退 mov_text 轨道并明示
  let burnSubtitle = bool(params, 'burnSubtitle') && !!subtitleText.trim()
  if (subtitleText.trim()) {
    files.push({ name: 'sub.srt', data: new TextEncoder().encode(subtitleText) })
    subtitleIdx = nextIdx++
  }

  const audioDur = Math.max(0, ...sources.map((s) => s.duration))
  const target =
    durationMode === 'audio'
      ? audioDur || vProbe.duration
      : vProbe.duration || audioDur
  const needPad =
    durationMode === 'audio' &&
    target > 0 &&
    vProbe.duration > 0 &&
    target > vProbe.duration + 0.05

  let dropOriginal = false
  const build = (downgraded: boolean): ExecSpec => {
    const fast = fastPreview || downgraded
    const activeAudio = dropOriginal
      ? audioInputs.filter((a) => a.idx !== 0)
      : audioInputs
    const args: string[] = []
    for (const f of files) args.push('-i', f.name)
    const filter: string[] = []
    const vChainParts: string[] = []
    if (downgraded && vProbe.width) {
      const s = capSize(evenize(vProbe.width, 1024), evenize(vProbe.height, 576), 960)
      vChainParts.push(`scale=${s.w}:${s.h}`)
    }
    if (needPad) {
      const pad = (target - vProbe.duration + 0.2).toFixed(2)
      vChainParts.push(`tpad=stop_mode=clone:stop_duration=${pad}`)
    }
    if (burnSubtitle && subtitleIdx >= 0) {
      vChainParts.push(`subtitles=sub.srt:force_style='FontSize=18,Outline=1'`)
    }
    if (vChainParts.length) filter.push(`[0:v]${vChainParts.join(',')}[vout]`)
    const padExpr = target > 0 ? `apad=whole_dur=${target.toFixed(2)}` : 'apad'
    activeAudio.forEach((a, i) => {
      filter.push(`[${a.idx}:a]volume=${a.volume},${padExpr}[a${i}]`)
    })
    if (activeAudio.length > 1) {
      filter.push(
        `${activeAudio.map((_, i) => `[a${i}]`).join('')}amix=inputs=${activeAudio.length}:duration=longest:normalize=0[aout]`,
      )
    }
    if (filter.length) args.push('-filter_complex', filter.join(';'))
    args.push('-map', filter.some((f) => f.includes('[vout]')) ? '[vout]' : '0:v')
    if (activeAudio.length > 1) args.push('-map', '[aout]')
    else if (activeAudio.length === 1) args.push('-map', '[a0]')
    if (subtitleIdx >= 0 && !burnSubtitle) args.push('-map', `${subtitleIdx}:s`)
    // 无垫帧/无烧录且非降档：视频流直拷（最快）；编码不兼容时失败走降档重编码
    if (!needPad && !burnSubtitle && !downgraded && !fastPreview) {
      args.push('-c:v', 'copy')
    } else {
      args.push(
        '-c:v', 'libx264',
        '-preset', fast ? 'superfast' : 'veryfast',
        '-crf', downgraded ? '30' : fast ? '28' : '20',
        '-pix_fmt', 'yuv420p',
      )
    }
    if (activeAudio.length > 0) args.push('-c:a', 'aac', '-b:a', fast ? '128k' : '192k')
    if (subtitleIdx >= 0 && !burnSubtitle) {
      // 字幕以 mov_text 轨道封装（非烧录）：播放器可开关，meta 明示
      args.push('-c:s', 'mov_text', '-metadata:s:s:0', 'language=zho')
    }
    args.push('-shortest', '-movflags', '+faststart', 'out.mp4')
    return { files, args, outputName: 'out.mp4', stage: '浏览器合成中（ffmpeg.wasm）…' }
  }

  let bytes: Uint8Array
  let downgraded: boolean
  const attempt = async (): Promise<{ bytes: Uint8Array; downgraded: boolean }> => {
    try {
      return await execWithDowngrade(build, fastPreview, onProgress, opts)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (!burnSubtitle || msg === '__ABORT__') throw err
      // 烧录失败（如 wasm 字体缺失）：回退字幕轨道封装并明示，不丢字幕
      burnSubtitle = false
      warnings.push(`字幕烧录失败（${msg.slice(0, 120)}），已改为字幕轨道封装`)
      onProgress('字幕烧录失败，改为字幕轨道重试…', 15)
      return execWithDowngrade(build, fastPreview, onProgress, opts)
    }
  }
  try {
    ;({ bytes, downgraded } = await attempt())
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    // H5 换策略：原声探测未知且合成失败（多为无音轨映射失败）→ 去原声重试并明示
    if (msg === '__ABORT__' || originalProbe !== 'unknown' || dropOriginal) throw err
    dropOriginal = true
    warnings.push(`保留原声合成失败（${msg.slice(0, 120)}），已改无原声重试（视频可能无音轨）`)
    onProgress('原声合成失败，改无原声重试…', 15)
    ;({ bytes, downgraded } = await attempt())
  }
  const saved = await persistBlob(bytes, 'video/mp4', onProgress)
  const meta: Record<string, string | number> = {
    engine: 'ffmpeg.wasm',
    duration: fmtSec(target || vProbe.duration),
    audioSources: dropOriginal ? audioInputs.filter((a) => a.idx !== 0).length : audioInputs.length,
    ...(dropOriginal ? { originalAudio: 'dropped-after-probe-failure' } : {}),
    subtitle: subtitleIdx < 0 ? 'none' : burnSubtitle ? 'burned' : 'track',
    persisted: saved.persisted ? 1 : 0,
    ...(downgraded ? { downgraded: 1 } : {}),
    ...(fastPreview ? { quality: 'preview' } : {}),
  }
  return {
    outputs: { video: { kind: 'video', url: saved.url, meta } },
    warning: [saved.warning, ...warnings].filter(Boolean).join('；') || undefined,
  }
}

/* ------------------------------- 视频拼接 ---------------------------------- */

const XFADE_TRANSITIONS = new Set(['fade', 'wipeleft', 'slideup', 'circleopen'])

async function runConcatBrowser(
  inputs: Record<string, NodeOutput>,
  params: Record<string, unknown>,
  onProgress: ProgressFn,
  opts: RunOpts,
): Promise<BrowserMediaResult> {
  // M8：执行端尊重 segmentCount，超出段数的已连接段忽略并明示
  const segInputs: Record<string, { url?: string; items?: { url?: string }[] }> = {}
  for (let i = 1; i <= 8; i++) {
    const out = inputs[`v${i}`] as ExtOutput | undefined
    if (out) segInputs[`v${i}`] = out
  }
  const { urls, ignoredConnected } = concatSegmentUrls(segInputs, params)
  if (urls.length < 2) {
    throw new Error(
      ignoredConnected > 0
        ? `拼接段数设置内不足两段视频（另有 ${ignoredConnected} 段超出 segmentCount 被忽略）：请调大拼接段数或补齐段 1/段 2`
        : '至少需要连接两段视频（段 1 与 段 2）',
    )
  }
  const transition = str(params, 'transition') || 'none'
  const useFade = XFADE_TRANSITIONS.has(transition)
  const fitMode = str(params, 'fitMode') || 'pad'
  const fastPreview = bool(params, 'fastPreview')

  onProgress('正在读取视频片段…', 5)
  const segs: {
    name: string
    bytes: Uint8Array
    duration: number
    width?: number
    height?: number
    audioProbe: AudioProbe
  }[] = []
  for (let i = 0; i < urls.length; i++) {
    const bytes = await fetchMediaBytes(urls[i], `第 ${i + 1} 段视频`)
    const probe = await probeMediaElement(urls[i], 'video')
    if (!probe.duration || probe.duration <= 0) {
      throw new Error(`第 ${i + 1} 段视频时长读取失败，无法拼接`)
    }
    segs.push({
      name: `seg${i}.${extOf(urls[i], 'mp4')}`,
      bytes,
      duration: probe.duration,
      width: probe.width,
      height: probe.height,
      audioProbe: await detectHasAudio(bytes),
    })
    onProgress(
      `正在读取视频片段… ${i + 1}/${urls.length}`,
      5 + Math.round(((i + 1) / urls.length) * 8),
    )
  }

  const baseW = evenize(segs[0].width, 1024)
  const baseH = evenize(segs[0].height, 576)
  const minDur = Math.min(...segs.map((s) => s.duration))
  const fadeDur = Math.min(
    Math.max(0.2, num(params, 'transitionDuration') ?? 0.5),
    Math.max(0.2, minDur - 0.3),
  )
  const FPS = 30

  // H5：探测未知段先按有音轨尝试；失败后 forceSilence 换策略补静音重试
  let forceSilence = false
  const build = (downgraded: boolean): ExecSpec => {
    const fast = fastPreview || downgraded
    const { w: W, h: H } = capSize(baseW, baseH, downgraded ? 854 : fastPreview ? 960 : 1920)
    const args: string[] = []
    const files: { name: string; data: Uint8Array }[] = []
    let inputIdx = 0
    const mapped = segs.map((s) => {
      const videoIdx = inputIdx++
      args.push('-i', s.name)
      files.push({ name: s.name, data: s.bytes })
      let audioIdx: number | null = null
      if (forceSilence && s.audioProbe === 'unknown') {
        args.push('-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo')
        audioIdx = inputIdx++
      }
      return { videoIdx, audioIdx, dur: s.duration }
    })
    const filter: string[] = []
    mapped.forEach((s, i) => {
      const dur = s.dur.toFixed(2)
      // setpts 必须在 fps 之前，否则帧率元数据变为 1/0，xfade 拒绝 CFR 校验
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
    let vOut = 'v0'
    let aOut = 'a0'
    if (!useFade) {
      const concatInputs = mapped.map((_, i) => `[v${i}][a${i}]`).join('')
      filter.push(`${concatInputs}concat=n=${mapped.length}:v=1:a=1[vout][aout]`)
      vOut = 'vout'
      aOut = 'aout'
    } else {
      let acc = mapped[0].dur
      for (let i = 1; i < mapped.length; i++) {
        const offset = Math.max(0, acc - fadeDur)
        filter.push(
          `[${vOut}][v${i}]xfade=transition=${transition}:duration=${fadeDur.toFixed(2)}:offset=${offset.toFixed(2)}[vx${i}]`,
        )
        filter.push(`[${aOut}][a${i}]acrossfade=d=${fadeDur.toFixed(2)}[ax${i}]`)
        vOut = `vx${i}`
        aOut = `ax${i}`
        acc = acc + mapped[i].dur - fadeDur
      }
    }
    args.push('-filter_complex', filter.join(';'))
    args.push('-map', `[${vOut}]`, '-map', `[${aOut}]`)
    args.push(
      '-c:v', 'libx264',
      '-preset', fast ? 'superfast' : 'veryfast',
      '-crf', downgraded ? '30' : fast ? '28' : '20',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', fast ? '128k' : '192k',
      '-movflags', '+faststart',
      'out.mp4',
    )
    return {
      files,
      args,
      outputName: 'out.mp4',
      stage: useFade ? '浏览器拼接中（含转场渲染）…' : '浏览器拼接中（ffmpeg.wasm）…',
    }
  }

  let bytes: Uint8Array
  let downgraded: boolean
  let silenceFallback = false
  try {
    ;({ bytes, downgraded } = await execWithDowngrade(build, fastPreview, onProgress, opts))
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const unknownSegs = segs.filter((seg) => seg.audioProbe === 'unknown').length
    if (msg === '__ABORT__' || unknownSegs === 0) throw err
    forceSilence = true
    silenceFallback = true
    onProgress(`拼接失败，${unknownSegs} 段音轨探测不确定，改补静音轨重试…`, 15)
    ;({ bytes, downgraded } = await execWithDowngrade(build, fastPreview, onProgress, opts))
  }
  const saved = await persistBlob(bytes, 'video/mp4', onProgress)
  const total =
    segs.reduce((a, s) => a + s.duration, 0) -
    (useFade ? fadeDur * (segs.length - 1) : 0)
  return {
    outputs: {
      video: {
        kind: 'video',
        url: saved.url,
        meta: {
          engine: 'ffmpeg.wasm',
          duration: fmtSec(total),
          segments: segs.length,
          ...(ignoredConnected > 0 ? { ignoredSegments: ignoredConnected } : {}),
          ...(silenceFallback ? { audioFallback: 'silence-for-unknown-probe' } : {}),
          transition: useFade ? transition : 'cut',
          persisted: saved.persisted ? 1 : 0,
          ...(downgraded ? { downgraded: 1 } : {}),
          ...(fastPreview ? { quality: 'preview' } : {}),
        },
      },
    },
    warning:
      [
        saved.warning,
        ignoredConnected > 0
          ? `有 ${ignoredConnected} 段超出拼接段数（segmentCount）未参与拼接`
          : undefined,
        silenceFallback
          ? '部分片段音轨探测不确定，拼接失败后已补静音轨重试成功（这些片段可能无原声）'
          : undefined,
      ]
        .filter(Boolean)
        .join('；') || undefined,
  }
}

/* ------------------------------- 截取片段 ---------------------------------- */

async function runTrimBrowser(
  inputs: Record<string, NodeOutput>,
  params: Record<string, unknown>,
  onProgress: ProgressFn,
  opts: RunOpts,
): Promise<BrowserMediaResult> {
  const videoUrl = inputs.video?.url
  if (!videoUrl) throw new Error('缺少视频输入：请连接上游视频节点')
  const start = Math.max(0, num(params, 'start', 'startSec', 'from') ?? 0)
  const endParam = num(params, 'end', 'endSec', 'to')
  const durParam = num(params, 'duration', 'durationSec')
  const fastPreview = bool(params, 'fastPreview')

  onProgress('正在读取视频…', 6)
  const probe = await probeMediaElement(videoUrl, 'video')
  if (probe.duration > 0 && start >= probe.duration) {
    throw new Error(
      `截取起点 ${fmtSec(start)} 超出视频时长 ${fmtSec(probe.duration)}，请调整起止时间`,
    )
  }
  let end = endParam ?? (durParam ? start + durParam : probe.duration || undefined)
  if (end !== undefined && probe.duration > 0) end = Math.min(end, probe.duration)
  if (end !== undefined && end <= start) {
    throw new Error(`截取终点（${fmtSec(end)}）必须晚于起点（${fmtSec(start)}）`)
  }
  const bytes = await fetchMediaBytes(videoUrl, '视频')
  const name = `in.${extOf(videoUrl, 'mp4')}`

  const build = (downgraded: boolean): ExecSpec => {
    const fast = fastPreview || downgraded
    const args: string[] = ['-ss', start.toFixed(3), '-i', name]
    if (end !== undefined) args.push('-t', (end - start).toFixed(3))
    args.push('-map', '0:v', '-map', '0:a?')
    if (downgraded && probe.width) {
      const s = capSize(evenize(probe.width, 1024), evenize(probe.height, 576), 854)
      args.push('-vf', `scale=${s.w}:${s.h}`)
    }
    args.push(
      '-c:v', 'libx264',
      '-preset', fast ? 'superfast' : 'veryfast',
      '-crf', downgraded ? '30' : fast ? '28' : '20',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', fast ? '128k' : '192k',
      '-movflags', '+faststart',
      'out.mp4',
    )
    return {
      files: [{ name, data: bytes }],
      args,
      outputName: 'out.mp4',
      stage: '浏览器截取中（ffmpeg.wasm）…',
    }
  }

  const { bytes: out, downgraded } = await execWithDowngrade(build, fastPreview, onProgress, opts)
  const saved = await persistBlob(out, 'video/mp4', onProgress)
  return {
    outputs: {
      video: {
        kind: 'video',
        url: saved.url,
        meta: {
          engine: 'ffmpeg.wasm',
          start: fmtSec(start),
          ...(end !== undefined ? { end: fmtSec(end), duration: fmtSec(end - start) } : {}),
          persisted: saved.persisted ? 1 : 0,
          ...(downgraded ? { downgraded: 1 } : {}),
          ...(fastPreview ? { quality: 'preview' } : {}),
        },
      },
    },
    warning: saved.warning,
  }
}

/* ------------------------------- 抽帧 -------------------------------------- */

function loadVideoForFrame(url: string, cors: boolean): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const el = document.createElement('video')
    el.muted = true
    el.playsInline = true
    el.preload = 'auto'
    if (cors) el.crossOrigin = 'anonymous'
    const timer = setTimeout(() => reject(new Error('视频加载超时')), 20_000)
    el.onloadedmetadata = () => {
      clearTimeout(timer)
      resolve(el)
    }
    el.onerror = () => {
      clearTimeout(timer)
      reject(new Error('视频加载失败'))
    }
    el.src = url
  })
}

async function extractFrameCanvas(url: string, timeSec: number): Promise<Uint8Array> {
  const isRemote = /^https?:\/\//i.test(url) && !url.startsWith(window.location.origin)
  let el: HTMLVideoElement
  try {
    el = await loadVideoForFrame(url, isRemote)
  } catch {
    if (!isRemote) throw new Error('视频加载失败，无法抽帧')
    el = await loadVideoForFrame(url, false) // 无 CORS 时先加载，污染在 toBlob 时暴露
  }
  const duration = Number.isFinite(el.duration) ? el.duration : 0
  const target = duration > 0 ? Math.min(timeSec, Math.max(0, duration - 0.05)) : timeSec
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('视频定位超时')), 15_000)
    el.onseeked = () => {
      clearTimeout(timer)
      resolve()
    }
    el.currentTime = target
    if (target === 0 && el.readyState >= 2) {
      // 部分浏览器 currentTime=0 不触发 seeked
      setTimeout(() => {
        clearTimeout(timer)
        resolve()
      }, 300)
    }
  })
  if (!el.videoWidth || !el.videoHeight) throw new Error('视频尺寸读取失败，无法抽帧')
  const canvas = document.createElement('canvas')
  canvas.width = el.videoWidth
  canvas.height = el.videoHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器不支持 canvas 抽帧')
  ctx.drawImage(el, 0, 0)
  const blob = await new Promise<Blob | null>((resolve) => {
    try {
      canvas.toBlob(resolve, 'image/png')
    } catch {
      resolve(null) // 跨域污染画布时 toBlob 抛 SecurityError
    }
  })
  el.removeAttribute('src')
  if (!blob) throw new Error('跨域视频污染画布，canvas 抽帧被浏览器拒绝')
  return new Uint8Array(await blob.arrayBuffer())
}

async function runExtractFrameBrowser(
  inputs: Record<string, NodeOutput>,
  params: Record<string, unknown>,
  onProgress: ProgressFn,
  opts: RunOpts,
): Promise<BrowserMediaResult> {
  const videoUrl = inputs.video?.url
  if (!videoUrl) throw new Error('缺少视频输入：请连接上游视频节点')
  let timeSec = Math.max(0, num(params, 'timeSec', 'time', 'atSec', 'second', 'timestamp') ?? 0)
  const percent = num(params, 'percent')
  if (percent !== undefined) {
    const probe = await probeMediaElement(videoUrl, 'video')
    if (probe.duration > 0) timeSec = (Math.min(100, Math.max(0, percent)) / 100) * probe.duration
  }

  onProgress('正在抽取画面（浏览器 canvas）…', 20)
  let bytes: Uint8Array
  let method = 'canvas'
  try {
    bytes = await extractFrameCanvas(videoUrl, timeSec)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (opts.isAborted?.()) throw new Error('__ABORT__')
    onProgress(`canvas 抽帧失败（${msg}），改用 ffmpeg.wasm…`, 30)
    const videoBytes = await fetchMediaBytes(videoUrl, '视频')
    const name = `in.${extOf(videoUrl, 'mp4')}`
    bytes = await execFFmpeg(
      {
        files: [{ name, data: videoBytes }],
        args: ['-ss', timeSec.toFixed(3), '-i', name, '-frames:v', '1', 'frame.png'],
        outputName: 'frame.png',
        stage: 'ffmpeg.wasm 抽帧中…',
      },
      onProgress,
      opts,
    )
    method = 'ffmpeg.wasm'
  }
  const saved = await persistBlob(bytes, 'image/png', onProgress)
  return {
    outputs: {
      image: {
        kind: 'image',
        url: saved.url,
        meta: {
          method,
          time: fmtSec(timeSec),
          persisted: saved.persisted ? 1 : 0,
        },
      },
    },
    warning: saved.warning,
  }
}

/* ------------------------------- 统一入口 ---------------------------------- */

export async function runBrowserMediaNode(
  nodeType: string,
  inputs: Record<string, NodeOutput>,
  params: Record<string, unknown>,
  onProgress: ProgressFn,
  opts: RunOpts = {},
): Promise<BrowserMediaResult> {
  return enqueue(async () => {
    if (opts.isAborted?.()) throw new Error('__ABORT__')
    switch (nodeType) {
      case 'avMerge':
        return runAvMergeBrowser(inputs, params, onProgress, opts)
      case 'concat':
        return runConcatBrowser(inputs, params, onProgress, opts)
      case 'trimVideo':
        return runTrimBrowser(inputs, params, onProgress, opts)
      case 'extractFrame':
        return runExtractFrameBrowser(inputs, params, onProgress, opts)
      default:
        throw new Error(`节点类型 ${nodeType} 不走浏览器合成`)
    }
  })
}
