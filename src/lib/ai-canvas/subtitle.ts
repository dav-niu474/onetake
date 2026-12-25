/**
 * 字幕工具（纯逻辑，前后端共享）
 *
 * - 文案 → SRT：按标点/长度切句，按字数比例分配时间轴
 * - 手动字幕：已是 SRT 时校验并规范化；纯文本行则按 fromText 同法排轴
 * - 时长未知时按语速估算（默认约 4.5 字/秒，接近中文配音常速）
 *
 * 不做语音识别（ASR）：无识别供应商时由调用方明示报错，本模块不伪造时间轴来源。
 */

export interface SubtitleCue {
  startSec: number
  endSec: number
  text: string
}

/** 单条字幕最长字数（中文一行半左右，超长按标点再切） */
export const MAX_CUE_CHARS = 28
/** 单条字幕最短停留（秒），避免闪烁 */
export const MIN_CUE_SEC = 0.9
/** 默认估算语速（字/秒） */
export const DEFAULT_CHARS_PER_SEC = 4.5

/** 秒 → SRT 时间戳 HH:MM:SS,mmm */
export function formatSrtTime(sec: number): string {
  const s = Math.max(0, sec)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const whole = Math.floor(s % 60)
  const ms = Math.round((s - Math.floor(s)) * 1000)
  const pad = (n: number, w = 2) => String(n).padStart(w, '0')
  // ms 进位到 1000 时向秒进一，避免出现 ,1000
  if (ms === 1000) return formatSrtTime(Math.floor(s) + 1)
  return `${pad(h)}:${pad(m)}:${pad(whole)},${pad(ms, 3)}`
}

/** SRT 时间戳 → 秒（非法返回 NaN） */
export function parseSrtTime(stamp: string): number {
  const m = stamp.trim().match(/^(\d+):(\d{1,2}):(\d{1,2})[,.](\d{1,3})$/)
  if (!m) return NaN
  return (
    Number(m[1]) * 3600 +
    Number(m[2]) * 60 +
    Number(m[3]) +
    Number(m[4].padEnd(3, '0')) / 1000
  )
}

/**
 * 文案切句：先按换行分段，再按句末标点切分，过长句按逗号/顿号续切，
 * 仍过长则硬切。保留标点附着在句尾。
 */
export function splitSubtitleLines(text: string): string[] {
  const out: string[] = []
  for (const para of text.split(/\r?\n+/)) {
    const trimmed = para.trim()
    if (!trimmed) continue
    // 按句末标点切分（标点留在前句）
    const sentences = trimmed.match(/[^。！？!?…；;]+[。！？!?…；;]?/g) ?? [trimmed]
    for (const sentence of sentences) {
      let rest = sentence.trim()
      while (rest.length > MAX_CUE_CHARS) {
        // 在上限内找最后一个逗号类标点断开，找不到就硬切
        const window = rest.slice(0, MAX_CUE_CHARS)
        const cut = Math.max(
          window.lastIndexOf('，'),
          window.lastIndexOf('、'),
          window.lastIndexOf(','),
          window.lastIndexOf(' '),
        )
        const at = cut >= 8 ? cut + 1 : MAX_CUE_CHARS
        out.push(rest.slice(0, at).trim())
        rest = rest.slice(at).trim()
      }
      if (rest) out.push(rest)
    }
  }
  return out.filter(Boolean)
}

/** 按字数估算文案朗读时长（秒） */
export function estimateSpeechDurationSec(
  text: string,
  charsPerSec = DEFAULT_CHARS_PER_SEC,
): number {
  const chars = text.replace(/\s+/g, '').length
  if (chars === 0) return 0
  return Math.max(MIN_CUE_SEC, chars / Math.max(1, charsPerSec))
}

/**
 * 文案 → 字幕条目：总时长已知（配音/视频时长）时按字数比例分配，
 * 否则按语速估算总时长；每条不短于 MIN_CUE_SEC（总时长不足时等比压缩）。
 */
export function buildCuesFromText(
  text: string,
  opts: { durationSec?: number; charsPerSec?: number } = {},
): SubtitleCue[] {
  const lines = splitSubtitleLines(text)
  if (lines.length === 0) return []
  const weights = lines.map((l) => Math.max(2, l.replace(/\s+/g, '').length))
  const totalWeight = weights.reduce((a, b) => a + b, 0)
  const total =
    opts.durationSec && opts.durationSec > 0
      ? opts.durationSec
      : estimateSpeechDurationSec(text, opts.charsPerSec)
  const cues: SubtitleCue[] = []
  let cursor = 0
  lines.forEach((line, i) => {
    const isLast = i === lines.length - 1
    const span = isLast
      ? Math.max(0.3, total - cursor)
      : Math.max(
          Math.min(MIN_CUE_SEC, total / lines.length),
          (weights[i] / totalWeight) * total,
        )
    const end = isLast ? total : Math.min(total, cursor + span)
    cues.push({ startSec: round3(cursor), endSec: round3(Math.max(end, cursor + 0.3)), text: line })
    cursor = end
  })
  return cues
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

/** 条目 → SRT 全文 */
export function cuesToSrt(cues: SubtitleCue[]): string {
  return cues
    .map(
      (c, i) =>
        `${i + 1}\n${formatSrtTime(c.startSec)} --> ${formatSrtTime(c.endSec)}\n${c.text}`,
    )
    .join('\n\n')
    .concat(cues.length ? '\n' : '')
}

/** 文案 → SRT 全文（一步到位） */
export function buildSrtFromText(
  text: string,
  opts: { durationSec?: number; charsPerSec?: number } = {},
): { srt: string; cues: SubtitleCue[]; durationSec: number } {
  const cues = buildCuesFromText(text, opts)
  return {
    srt: cuesToSrt(cues),
    cues,
    durationSec: cues.length ? cues[cues.length - 1].endSec : 0,
  }
}

/** 是否看起来已是 SRT（存在时间轴行） */
export function looksLikeSrt(text: string): boolean {
  return /\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}/.test(text)
}

/**
 * 解析已有 SRT：容忍序号缺失/多余空行/多行文本；非法时间轴行跳过并计数。
 * 返回条目按开始时间排序，结束时间不早于开始 +0.3s。
 */
export function parseSrt(text: string): { cues: SubtitleCue[]; skipped: number } {
  const cues: SubtitleCue[] = []
  let skipped = 0
  const blocks = text.replace(/\r\n/g, '\n').split(/\n{2,}/)
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean)
    if (lines.length === 0) continue
    const timeIdx = lines.findIndex((l) => l.includes('-->'))
    if (timeIdx < 0) {
      skipped++
      continue
    }
    const [a, b] = lines[timeIdx].split('-->').map((s) => s.trim())
    const start = parseSrtTime(a)
    const end = parseSrtTime(b)
    const body = lines.slice(timeIdx + 1).join('\n').trim()
    if (!Number.isFinite(start) || !Number.isFinite(end) || !body) {
      skipped++
      continue
    }
    cues.push({
      startSec: round3(start),
      endSec: round3(Math.max(end, start + 0.3)),
      text: body,
    })
  }
  cues.sort((x, y) => x.startSec - y.startSec)
  return { cues, skipped }
}

/**
 * 手动字幕规范化：已是 SRT → 解析后重新编号输出（skipped 明示给调用方）；
 * 纯文本 → 按文案排轴。
 */
export function normalizeManualSubtitle(
  text: string,
  opts: { durationSec?: number; charsPerSec?: number } = {},
): { srt: string; cues: SubtitleCue[]; skipped: number; source: 'srt' | 'text' } {
  if (looksLikeSrt(text)) {
    const { cues, skipped } = parseSrt(text)
    return { srt: cuesToSrt(cues), cues, skipped, source: 'srt' }
  }
  const built = buildSrtFromText(text, opts)
  return { ...built, skipped: 0, source: 'text' }
}
