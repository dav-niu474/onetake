/**
 * 脚本分镜（纯逻辑，前后端共享）
 *
 * - buildStoryboardPrompt：组装要求 LLM 只输出 JSON 镜头数组的提示词
 * - parseStoryboardResponse：容错解析 LLM 返回（代码围栏 / {shots:[]} 包裹 /
 *   前后解释文字），逐镜头规范化；解析不出有效镜头时抛错明示，绝不编造镜头
 *
 * 镜头结构（输出 text 为该数组的 JSON）：
 * { index, shotType, camera, scene, action, prompt, dialogue, durationSec }
 * prompt 为可直接喂文生图/图生视频的画面提示词，扇出生成节点链时使用。
 */

export interface StoryboardShot {
  index: number
  /** 景别：远景/全景/中景/近景/特写 等 */
  shotType: string
  /** 运镜：固定/推/拉/摇/移/跟 等 */
  camera: string
  /** 场景与主体 */
  scene: string
  /** 动作与表演 */
  action: string
  /** 可直接用于文生图/图生视频的完整画面提示词 */
  prompt: string
  /** 对白/旁白（无则空串） */
  dialogue: string
  /** 建议时长（秒） */
  durationSec: number
}

export interface StoryboardOptions {
  /** 期望镜头数（0/缺失 = 由 LLM 按剧情决定，提示词给 6~12 参考） */
  shotCount?: number
  /** 画风/风格要求 */
  style?: string
  /** 单镜目标时长（秒） */
  shotDurationSec?: number
}

export const MAX_SHOTS = 40

export function buildStoryboardPrompt(script: string, opts: StoryboardOptions = {}): string {
  const count =
    opts.shotCount && opts.shotCount > 0
      ? `恰好拆成 ${Math.min(MAX_SHOTS, Math.round(opts.shotCount))} 个镜头`
      : '按剧情节奏拆成 6~12 个镜头'
  const dur = opts.shotDurationSec && opts.shotDurationSec > 0 ? opts.shotDurationSec : 5
  return [
    '你是一名专业的短剧/短视频分镜师。把下面这段剧本/创意拆解为分镜表。',
    `要求：${count}；每镜约 ${dur} 秒；镜头之间叙事连贯、景别与运镜有变化；`,
    opts.style ? `整体画风：${opts.style}，每个 prompt 都要体现该画风；` : '',
    '只输出一个 JSON 数组，不要任何解释、标题或代码围栏。数组元素字段：',
    '{"shotType":"景别","camera":"运镜","scene":"场景与主体","action":"动作与表演",',
    '"prompt":"可直接用于文生图/图生视频的完整中文画面提示词（含主体、场景、光线、构图、画风）",',
    '"dialogue":"对白或旁白，没有则空字符串","durationSec":5}',
    '',
    `剧本/创意：\n${script}`,
  ]
    .filter(Boolean)
    .join('\n')
}

function asText(v: unknown): string {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim()
}

function asDuration(v: unknown, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(asText(v).replace(/[^0-9.]/g, ''))
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.min(60, Math.max(1, Math.round(n * 10) / 10))
}

/** 从 LLM 原文里抠出 JSON 数组文本（容忍围栏与前后解释） */
function extractJsonArray(raw: string): string | null {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const body = fenced ? fenced[1] : raw
  const start = body.indexOf('[')
  const end = body.lastIndexOf(']')
  if (start >= 0 && end > start) return body.slice(start, end + 1)
  // { "shots": [...] } 包裹形式
  const objStart = body.indexOf('{')
  const objEnd = body.lastIndexOf('}')
  if (objStart >= 0 && objEnd > objStart) return body.slice(objStart, objEnd + 1)
  return null
}

/**
 * 解析 LLM 分镜返回。兼容字段别名（description/visual→prompt 等），
 * 缺 prompt 时用 scene+action 拼合（仍是模型给的内容，不编造新画面）；
 * scene/action/prompt 全空的镜头丢弃。无有效镜头抛错，附原文片段便于排查。
 */
export function parseStoryboardResponse(
  raw: string,
  opts: { shotDurationSec?: number } = {},
): StoryboardShot[] {
  const fallbackDur = opts.shotDurationSec && opts.shotDurationSec > 0 ? opts.shotDurationSec : 5
  const jsonText = extractJsonArray(raw ?? '')
  if (!jsonText) {
    throw new Error(
      `分镜解析失败：模型未返回 JSON 镜头数组（原文开头：${(raw ?? '').slice(0, 120) || '空'}）`,
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(jsonText)
  } catch {
    throw new Error(
      `分镜解析失败：模型返回的 JSON 不合法（片段：${jsonText.slice(0, 120)}），请重试或换文本模型`,
    )
  }
  const list: unknown[] = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as { shots?: unknown })?.shots)
      ? ((parsed as { shots: unknown[] }).shots)
      : []
  const shots: StoryboardShot[] = []
  for (const item of list.slice(0, MAX_SHOTS)) {
    if (!item || typeof item !== 'object') continue
    const o = item as Record<string, unknown>
    const scene = asText(o.scene ?? o.setting ?? o.location)
    const action = asText(o.action ?? o.performance ?? o.event)
    let prompt = asText(o.prompt ?? o.visual ?? o.description ?? o.imagePrompt)
    if (!prompt) prompt = [scene, action].filter(Boolean).join('，')
    if (!prompt && !scene && !action) continue
    shots.push({
      index: shots.length + 1,
      shotType: asText(o.shotType ?? o.shot ?? o.framing) || '中景',
      camera: asText(o.camera ?? o.movement ?? o.cameraMovement) || '固定',
      scene,
      action,
      prompt,
      dialogue: asText(o.dialogue ?? o.line ?? o.narration ?? o.voiceover),
      durationSec: asDuration(o.durationSec ?? o.duration, fallbackDur),
    })
  }
  if (shots.length === 0) {
    throw new Error('分镜解析失败：模型返回中没有有效镜头，请补充剧本细节后重试')
  }
  return shots
}

/** 镜头数组 → 节点输出 text（格式化 JSON，扇出与人工查看都友好） */
export function serializeShots(shots: StoryboardShot[]): string {
  return JSON.stringify(shots, null, 2)
}
