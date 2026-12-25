/**
 * 执行前守卫（纯逻辑，前后端共享，可单测）
 *
 * - H3：已连接的可选端口无数据时明示（refs/lastFrame/music/subtitle/concat 段等），
 *   不静默忽略用户显式连接的输入。
 * - H4：blob: 临时 URL 不得写入持久化（刷新即失效），序列化/载入时剥离。
 * - M1：batch 数量语义（多行提示词按行数，单条主题按 count 重复）。
 * - M8：concat segmentCount 执行端尊重（超出段数的连线忽略并明示计数）。
 */
import { NODE_SPECS, type NodeOutput } from './types'

/** 已连接但无数据时必须明示的可选端口（显式连接 = 用户期望其参与生成） */
export const CONNECTED_OPTIONAL_GUARD_PORTS = new Set([
  'refs',
  'lastFrame',
  'music',
  'subtitle',
  'audio',
])

function outputHasData(out: NodeOutput | undefined): boolean {
  if (!out) return false
  if (out.items?.length) return out.items.some((i) => i.url || i.text)
  return !!(out.url || out.text)
}

/**
 * 返回已连接但无数据的可选端口标签清单。
 * concat 段端口（v3–v8，可选段）仅在 segmentCount 范围内守卫；
 * 超出段数的连线由 M8 忽略语义处理，不在此报错。
 */
export function connectedEmptyOptionalPorts(
  nodeType: string,
  params: Record<string, unknown>,
  connectedHandles: Iterable<string>,
  inputs: Record<string, NodeOutput>,
): string[] {
  const spec = NODE_SPECS[nodeType]
  if (!spec) return []
  const connected = new Set(connectedHandles)
  const segLimit = concatSegmentLimit(params)
  const empty: string[] = []
  for (const inp of spec.inputs) {
    if (inp.required || !connected.has(inp.id)) continue
    const seg = /^v([1-8])$/.exec(inp.id)
    if (nodeType === 'concat' && seg) {
      if (segLimit !== null && Number(seg[1]) > segLimit) continue
      if (!outputHasData(inputs[inp.id])) empty.push(`段 ${seg[1]}`)
      continue
    }
    if (!CONNECTED_OPTIONAL_GUARD_PORTS.has(inp.id)) continue
    if (!outputHasData(inputs[inp.id])) empty.push(inp.label)
  }
  return empty
}

/** concat 段数上限：显式参数才尊重（2–8）；缺失返回 null（兼容直连 API 全段参与） */
export function concatSegmentLimit(params: Record<string, unknown>): number | null {
  const raw = params.segmentCount
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN
  if (!Number.isFinite(n) || n <= 0) return null
  return Math.min(8, Math.max(2, Math.round(n)))
}

/**
 * 按 segmentCount 收集 concat 段 URL（M8）。
 * 返回实际参与段与被忽略的已连接段数（超出段数或空段不计入参与）。
 */
export function concatSegmentUrls(
  inputs: Record<string, { url?: string; items?: { url?: string }[] } | undefined>,
  params: Record<string, unknown>,
): { urls: string[]; ignoredConnected: number; limit: number | null } {
  const limit = concatSegmentLimit(params)
  const urls: string[] = []
  let ignoredConnected = 0
  for (let i = 1; i <= 8; i++) {
    const out = inputs[`v${i}`]
    const segUrls = out?.items?.length
      ? out.items.map((it) => it.url).filter((u): u is string => !!u)
      : out?.url
        ? [out.url]
        : []
    if (limit !== null && i > limit) {
      if (segUrls.length) ignoredConnected += 1
      continue
    }
    urls.push(...segUrls)
  }
  return { urls, ignoredConnected, limit }
}

/* ------------------------------- H4 blob 剥离 ------------------------------- */

export function isBlobUrl(url: unknown): boolean {
  return typeof url === 'string' && url.trim().toLowerCase().startsWith('blob:')
}

/** 剥离单个输出中的 blob URL（含 items）；返回清洗后输出与剥离计数，无可用数据返回 undefined */
export function stripBlobOutput(
  out: NodeOutput,
): { output: NodeOutput | undefined; stripped: number } {
  let stripped = 0
  const cleanItems = (out.items ?? []).flatMap((item) => {
    const r = stripBlobOutput(item)
    stripped += r.stripped
    return r.output ? [r.output] : []
  })
  const urlIsBlob = isBlobUrl(out.url)
  if (urlIsBlob) stripped += 1
  const next: NodeOutput = {
    ...out,
    ...(urlIsBlob ? { url: undefined } : {}),
    ...(out.items ? { items: cleanItems } : {}),
  }
  if (!next.url && !next.text && cleanItems.length === 0) {
    return { output: undefined, stripped }
  }
  // 代表项被剥离但 items 还有可用项：以首个可用项为代表
  if (!next.url && !next.text && cleanItems.length > 0) {
    next.url = cleanItems[0].url
    next.text = cleanItems[0].text
  }
  return { output: next, stripped }
}

/** 剥离 outputs/inputs 记录中的全部 blob URL */
export function stripBlobOutputs(
  record: Record<string, NodeOutput> | undefined,
): { record: Record<string, NodeOutput>; stripped: number } {
  const next: Record<string, NodeOutput> = {}
  let stripped = 0
  for (const [key, out] of Object.entries(record ?? {})) {
    if (!out || typeof out !== 'object') continue
    const r = stripBlobOutput(out)
    stripped += r.stripped
    if (r.output) next[key] = r.output
  }
  return { record: next, stripped }
}

/* ------------------------------- M1 batch 语义 ------------------------------- */

export const BATCH_MAX = 12

export interface BatchPlan {
  /** 实际逐张生成的提示词（已截断到 BATCH_MAX） */
  prompts: string[]
  /** 用户期望总数（截断前） */
  requested: number
  /** 因上限被截断的张数 */
  truncated: number
  /** 语义模式：lines=按提示词行数；repeat=单条主题按 count 重复 */
  mode: 'lines' | 'repeat'
}

/**
 * batch 数量语义（与节点 hint 对齐）：
 * - 节点内填写多行提示词（或上游文本多行）：按行数逐条生成，count 不再放大/截断行数；
 * - 仅单条主题（上游文本一行或节点一行）：按 count 重复生成同主题变体；
 * - 上限 BATCH_MAX，超出截断并在 meta 明示。
 */
export function resolveBatchPlan(
  ownLines: string[],
  theme: string,
  countParam: number | undefined,
): BatchPlan {
  const themeLines = theme
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const hasOwn = ownLines.length > 0
  const lines = hasOwn
    ? ownLines.map((l) => (theme && !l.includes(theme) ? `${theme}，${l}` : l))
    : themeLines
  if (lines.length === 0) return { prompts: [], requested: 0, truncated: 0, mode: 'lines' }
  const count = Math.max(1, Math.round(countParam ?? lines.length))
  if (lines.length > 1) {
    const prompts = lines.slice(0, BATCH_MAX)
    return {
      prompts,
      requested: lines.length,
      truncated: lines.length - prompts.length,
      mode: 'lines',
    }
  }
  const requested = count
  const total = Math.min(BATCH_MAX, requested)
  return {
    prompts: Array.from({ length: total }, () => lines[0]),
    requested,
    truncated: requested - total,
    mode: 'repeat',
  }
}
