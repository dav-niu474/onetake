'use client'

/**
 * 节点 UI 共享层（2026-12-25 节点体系三批改造 C 路）
 *
 * 契约字段（NodeSpec.hidden/badge、PortDef.multiple/hidden、NodeOutput.items、
 * DataKind subtitle/mask）由 A 路在 types.ts 落地；本文件以防御式读取访问，
 * 集成前后均可编译：字段缺失时回退旧行为，字段就绪后自动生效。
 */
import {
  Anchor,
  AudioLines,
  AudioWaveform,
  Brush,
  Camera,
  Captions,
  CircleDashed,
  Clapperboard,
  CopyPlus,
  Crop,
  Download,
  Eraser,
  Expand,
  FastForward,
  FileDown,
  Film,
  FolderOpen,
  Frame,
  Image as ImageIcon,
  ImagePlus,
  Images,
  Layers,
  LayoutGrid,
  Link2,
  ListOrdered,
  ListVideo,
  Maximize2,
  Merge,
  MonitorPlay,
  Music,
  Music4,
  PackageOpen,
  Palette,
  Scissors,
  Slice,
  SlidersHorizontal,
  Sparkles,
  Split,
  SquareDashed,
  StickyNote,
  Type,
  UploadCloud,
  Volume2,
  Wand2,
  ZoomIn,
} from 'lucide-react'
import {
  CATEGORY_META,
  DATA_KIND_META,
  NODE_SPECS,
  createNodeData,
  type CanvasNodeData,
  type NodeOutput,
  type NodeSpec,
  type PortDef,
} from '@/lib/ai-canvas/types'
import { useCanvasStore } from '@/lib/ai-canvas/store'

/* --------------------------------- 图标映射 --------------------------------- */

export type NodeIcon = React.ComponentType<{ className?: string }>

/** spec.icon（lucide 名）→ 组件；含新节点与常见别名，未知回退 CircleDashed */
export const NODE_ICONS: Record<string, NodeIcon> = {
  Type,
  ImagePlus,
  Sparkles,
  Palette,
  Wand2,
  WandSparkles: Wand2,
  Clapperboard,
  Film,
  Image: ImageIcon,
  MonitorPlay,
  AudioLines,
  AudioWaveform,
  Volume2,
  Merge,
  Layers,
  PackageOpen,
  StickyNote,
  SquareDashed,
  /* 新节点 */
  FolderOpen,
  Images,
  Download,
  FileDown,
  ListVideo,
  ListOrdered,
  Anchor,
  Captions,
  Music,
  Music4,
  ZoomIn,
  Expand,
  Maximize2,
  Frame,
  Brush,
  Scissors,
  Slice,
  Eraser,
  CopyPlus,
  LayoutGrid,
  FastForward,
  Camera,
  Crop,
  Split,
  Link2,
  UploadCloud,
  CloudUpload: UploadCloud,
  SlidersHorizontal,
}

export function nodeIcon(spec: NodeSpec | undefined): NodeIcon {
  return NODE_ICONS[spec?.icon ?? ''] ?? CircleDashed
}

/** 按 spec.icon 渲染图标（注册表查找，组件引用稳定） */
export function SpecIcon({ spec, className }: { spec: NodeSpec | undefined; className?: string }) {
  const Icon = nodeIcon(spec)
  // eslint-disable-next-line react-hooks/static-components -- 注册表中的稳定 lucide 组件，非渲染期新建
  return <Icon className={className} />
}

/* ------------------------------ 契约防御式读取 ------------------------------ */

type SpecExt = NodeSpec & { hidden?: boolean; badge?: string }
type PortExt = PortDef & { multiple?: boolean; hidden?: boolean }
export type OutputExt = NodeOutput & { items?: NodeOutput[] }

export const isHiddenSpec = (spec: NodeSpec): boolean =>
  (spec as SpecExt).hidden === true

/** 节点徽标（如「浏览器合成」）；hidden 存量节点无 badge 时显示「存量兼容」 */
export function specBadge(spec: NodeSpec | undefined): string | undefined {
  if (!spec) return undefined
  const badge = (spec as SpecExt).badge
  if (badge) return badge
  return isHiddenSpec(spec) ? '存量兼容' : undefined
}

export const portMultiple = (port: PortDef): boolean =>
  (port as PortExt).multiple === true

export const portHidden = (port: PortDef): boolean =>
  (port as PortExt).hidden === true

export const outputItems = (output: NodeOutput | undefined): NodeOutput[] =>
  (output as OutputExt | undefined)?.items ?? []

/** 节点库/picker/菜单可见节点（hidden 下架，存量画布仍渲染） */
export const visibleSpecs = (list: NodeSpec[]): NodeSpec[] =>
  list.filter((s) => !isHiddenSpec(s))

/* ------------------------------- 数据类型元信息 ------------------------------ */

export interface KindMeta {
  label: string
  color: string
  dot: string
  ring: string
}

const KIND_FALLBACK: Record<string, KindMeta> = {
  subtitle: {
    label: '字幕',
    color: 'text-cyan-300',
    dot: 'bg-cyan-300',
    ring: 'border-cyan-300/60',
  },
  mask: {
    label: '蒙版',
    color: 'text-pink-300',
    dot: 'bg-pink-300',
    ring: 'border-pink-300/60',
  },
}

/** DATA_KIND_META 就绪后优先用注册表；新 kind 未落地前用本地回退，绝不崩 */
export function kindMeta(kind: string): KindMeta {
  const meta = (DATA_KIND_META as Record<string, KindMeta | undefined>)[kind]
  return meta ?? KIND_FALLBACK[kind] ?? {
    label: kind,
    color: 'text-zinc-400',
    dot: 'bg-zinc-400',
    ring: 'border-zinc-400/60',
  }
}

export const KIND_HEX: Record<string, string> = {
  text: '#34d399',
  image: '#a78bfa',
  video: '#fbbf24',
  audio: '#fb7185',
  subtitle: '#67e8f9',
  mask: '#f9a8d4',
}

/** 分类标签：新分类（textMaterial/image/video/audio/compose/organize）走注册表 */
export function categoryLabel(spec: NodeSpec): string {
  const meta = (CATEGORY_META as Record<string, { label: string } | undefined>)[
    spec.category as string
  ]
  return meta?.label ?? String(spec.category)
}

/* --------------------------------- 端口可见性 -------------------------------- */

/**
 * 输入端口渲染清单：
 * - hidden 旧端口：无存量边不渲染（不提供新连线入口），有存量边仍显示；
 * - concat：按 params.segmentCount（2–8）控制 v1..vN 显示，存量边超数仍显示。
 */
export function visibleInputPorts(
  type: string,
  spec: NodeSpec,
  params: Record<string, unknown>,
  connected: Set<string>,
): PortDef[] {
  let ports = spec.inputs.filter((p) => !portHidden(p) || connected.has(p.id))
  if (type === 'concat') {
    const raw = Number(params.segmentCount)
    const count = Number.isFinite(raw) && raw > 0 ? Math.min(8, Math.max(2, Math.round(raw))) : 4
    ports = ports.filter((p) => {
      const m = /^v(\d+)$/.exec(p.id)
      if (!m) return true
      return Number(m[1]) <= count || connected.has(p.id)
    })
  }
  return ports
}

/**
 * 输出端口渲染清单：
 * - hidden 旧端口同上；
 * - material/asset 仅激活与 assetKind 匹配的输出（存量边指向未激活端口时仍显示）。
 */
export function visibleOutputPorts(
  type: string,
  spec: NodeSpec,
  params: Record<string, unknown>,
  connected: Set<string>,
): PortDef[] {
  let ports = spec.outputs.filter((p) => !portHidden(p) || connected.has(p.id))
  if (type === 'material' || type === 'asset') {
    const active = String(params.assetKind ?? 'image')
    ports = ports.filter((p) => p.id === active || connected.has(p.id))
  }
  return ports
}

/* ----------------------------------- 下载 ----------------------------------- */

export function downloadUrl(url: string, filename?: string) {
  const a = document.createElement('a')
  a.href = url
  if (filename) a.download = filename
  a.rel = 'noreferrer'
  document.body.appendChild(a)
  a.click()
  a.remove()
}

export function downloadText(text: string, filename: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([text], { type: mime })
  const url = URL.createObjectURL(blob)
  downloadUrl(url, filename)
  window.setTimeout(() => URL.revokeObjectURL(url), 4000)
}

/** 由 URL/名称猜扩展名（导出下载命名用） */
export function extOf(urlOrName: string, fallback: string): string {
  const m = urlOrName.split(/[?#]/)[0].toLowerCase().match(/\.([a-z0-9]{2,5})$/)
  return m ? m[1] : fallback
}

export const KIND_EXT: Record<string, string> = {
  image: 'png',
  video: 'mp4',
  audio: 'wav',
  subtitle: 'srt',
  mask: 'png',
  text: 'txt',
}

/* ------------------------------ storyboard 扇出 ------------------------------ */

export interface StoryboardShot {
  /** 画面/生成提示词 */
  prompt: string
  /** 运动/运镜描述（图生视频用，可空） */
  motion?: string
  title?: string
  /** M4 扇出保留字段：动作/对白/时长/场景/景别不得在扇出时丢失 */
  action?: string
  dialogue?: string
  durationSec?: number
  scene?: string
  shotType?: string
  camera?: string
}

const SHOT_PROMPT_KEYS = ['prompt', 'visual', 'description', 'desc', 'text', 'content', '画面', '描述']
const SHOT_MOTION_KEYS = ['motion', 'camera', 'movement', 'action', '运镜', '动作']

function pickString(obj: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return ''
}

/** 解析 storyboard 输出：JSON 镜头数组（或 {shots:[...]}），容忍代码围栏与纯文本行 */
export function parseStoryboardShots(text: string | undefined): StoryboardShot[] {
  if (!text?.trim()) return []
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  try {
    const parsed: unknown = JSON.parse(cleaned)
    const arr = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { shots?: unknown })?.shots)
        ? ((parsed as { shots: unknown[] }).shots)
        : null
    if (arr) {
      return arr.flatMap((item): StoryboardShot[] => {
        if (typeof item === 'string') return item.trim() ? [{ prompt: item.trim() }] : []
        if (item && typeof item === 'object') {
          const obj = item as Record<string, unknown>
          const prompt = pickString(obj, SHOT_PROMPT_KEYS)
          if (!prompt) return []
          const durRaw = obj.durationSec ?? obj.duration ?? obj['时长']
          const dur = typeof durRaw === 'number' ? durRaw : Number(String(durRaw ?? '').replace(/[^0-9.]/g, ''))
          return [{
            prompt,
            motion: pickString(obj, SHOT_MOTION_KEYS) || undefined,
            title: pickString(obj, ['title', 'name', '标题']) || undefined,
            action: pickString(obj, ['action', 'performance', 'event', '动作']) || undefined,
            dialogue: pickString(obj, ['dialogue', 'line', 'narration', 'voiceover', '对白', '台词']) || undefined,
            durationSec: Number.isFinite(dur) && dur > 0 ? dur : undefined,
            scene: pickString(obj, ['scene', 'setting', 'location', '场景']) || undefined,
            shotType: pickString(obj, ['shotType', 'shot', 'framing', '景别']) || undefined,
            camera: pickString(obj, ['camera', 'movement', 'cameraMovement', '运镜']) || undefined,
          }]
        }
        return []
      })
    }
  } catch {
    /* 非 JSON：按行拆镜头（去序号前缀） */
  }
  return cleaned
    .split(/\n+/)
    .map((line) => line.replace(/^\s*(?:镜头|shot)?\s*\d+\s*[.、:：)]\s*/i, '').trim())
    .filter(Boolean)
    .map((prompt) => ({ prompt }))
}

let fanoutCounter = 0
export const FANOUT_MAX = 24
/** 重复扇出二次确认窗口：已扇出过时首次点击只提示，窗口内再点才真生成 */
const fanoutConfirmAt = new Map<string, number>()

/**
 * storyboard 扇出：每镜生成「文本(prompt) → 文生图 → 图生视频」节点链，
 * 整批一次 commit（可一次撤销）。返回生成的镜头数；0 表示无可扇出内容。
 */
export function fanOutStoryboard(nodeId: string): number {
  const store = useCanvasStore.getState()
  const node = store.nodes.find((n) => n.id === nodeId)
  if (!node) return 0
  const output = (node.data as CanvasNodeData).outputs?.text
  const allShots = parseStoryboardShots(output?.text)
  const shots = allShots.slice(0, FANOUT_MAX)
  const truncated = allShots.length - shots.length
  if (shots.length === 0) {
    store.showToast('error', '暂无可扇出的镜头：请先运行脚本分镜节点生成镜头 JSON')
    return 0
  }
  if (!NODE_SPECS.prompt || !NODE_SPECS.imageGen || !NODE_SPECS.imageToVideo) {
    store.showToast('error', '扇出所需的文本/文生图/图生视频节点未注册')
    return 0
  }
  // M4 重复点击提示：画布上已有本节点扇出的镜头链时，先提示不重复生成，
  // 10 秒内再次点击才确认再扇出一套
  const existing = store.nodes.filter(
    (n) => (n.data as CanvasNodeData).fanoutSource === nodeId,
  ).length
  if (existing > 0) {
    const last = fanoutConfirmAt.get(nodeId) ?? 0
    if (Date.now() - last > 10_000) {
      fanoutConfirmAt.set(nodeId, Date.now())
      store.showToast(
        'info',
        `本分镜已扇出过（画布上有 ${existing} 个镜头链节点），未重复生成；如需再扇出一套，10 秒内再次点击`,
      )
      return 0
    }
    fanoutConfirmAt.delete(nodeId)
  }
  store.commit()
  const baseX = node.position.x + (NODE_SPECS.storyboard?.width ?? 320) + 120
  const baseY = node.position.y
  const newNodes: typeof store.nodes = []
  const newEdges: typeof store.edges = []
  const mkId = () => `n_${Date.now().toString(36)}_${(fanoutCounter += 1)}_sb`
  const mkNode = (
    type: string,
    x: number,
    y: number,
    label: string,
    params: Record<string, unknown>,
  ) => {
    const data = createNodeData(type)
    Object.assign(data.params, params)
    data.label = label
    data.fanoutSource = nodeId
    const id = mkId()
    newNodes.push({ id, type, position: { x, y }, data, selected: false })
    return id
  }
  const link = (source: string, sourceHandle: string, target: string, targetHandle: string) => {
    newEdges.push({
      id: `e_${source}_${sourceHandle}_${target}_${targetHandle}`,
      source,
      sourceHandle,
      target,
      targetHandle,
      type: 'canvas',
    })
  }
  shots.forEach((shot, i) => {
    const y = baseY + i * 340
    const title = shot.title ? `镜头${i + 1} ${shot.title}` : `镜头${i + 1}`
    // M4：文本节点保留完整镜头信息（场景/景别/动作/对白/时长），
    // 文生图用纯画面 prompt，图生视频用运镜+动作+对白+时长
    const fullText = [
      shot.prompt,
      shot.scene ? `场景：${shot.scene}` : '',
      shot.shotType ? `景别：${shot.shotType}` : '',
      shot.action ? `动作：${shot.action}` : '',
      shot.dialogue ? `对白：${shot.dialogue}` : '',
      shot.durationSec ? `建议时长：${shot.durationSec}s` : '',
    ].filter(Boolean).join('\n')
    const motionText = [
      shot.camera ?? shot.motion ?? '',
      shot.action ? `动作：${shot.action}` : '',
      shot.dialogue ? `对白：${shot.dialogue}` : '',
      shot.durationSec ? `建议时长约 ${shot.durationSec} 秒` : '',
    ].filter(Boolean).join('；')
    const textId = mkNode('prompt', baseX, y, `${title} · 文本`, { text: fullText })
    const imageId = mkNode('imageGen', baseX + 380, y, `${title} · 文生图`, { prompt: shot.prompt })
    const videoId = mkNode('imageToVideo', baseX + 760, y, `${title} · 图生视频`, {
      prompt: motionText,
    })
    link(textId, 'text', imageId, 'text')
    link(imageId, 'image', videoId, 'image')
  })
  useCanvasStore.setState((s) => ({
    nodes: [...s.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)), ...newNodes],
    edges: [...s.edges, ...newEdges],
    dirty: true,
  }))
  store.syncGroupMemberships(newNodes.map((n) => n.id))
  store.showToast(
    'success',
    truncated > 0
      ? `已扇出前 ${shots.length} 个镜头链，另有 ${truncated} 镜超出单次上限 ${FANOUT_MAX} 未扇出（可一次撤销）`
      : `已扇出 ${shots.length} 个镜头链（文本 → 文生图 → 图生视频），可一次撤销`,
  )
  return shots.length
}

/* --------------------------------- 徽标组件 --------------------------------- */

export function SpecBadge({ spec, className }: { spec: NodeSpec | undefined; className?: string }) {
  const badge = specBadge(spec)
  if (!badge) return null
  const legacy = badge === '存量兼容'
  return (
    <span
      className={
        'shrink-0 rounded px-1.5 py-0.5 text-[9px] font-medium leading-none ' +
        (legacy
          ? 'bg-zinc-700/60 text-zinc-400'
          : 'bg-sky-500/15 text-sky-300 ring-1 ring-inset ring-sky-400/30') +
        (className ? ` ${className}` : '')
      }
      title={legacy ? '旧节点已下架，存量工作流兼容渲染；新建请用替代节点' : badge}
    >
      {badge}
    </span>
  )
}

export { NODE_SPECS }
