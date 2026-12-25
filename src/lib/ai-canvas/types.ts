/**
 * AI 视频创作画布 —— 核心类型与节点注册表
 * 参考 RunningHub / SenseTime SEKO / ComfyUI 的节点式画布设计
 */

/* ---------------------------------- 数据类型 ---------------------------------- */

export type DataKind =
  | 'text'
  | 'image'
  | 'video'
  | 'audio'
  | 'subtitle'
  | 'mask'

export interface NodeOutput {
  kind: DataKind
  /** 生成的资源 URL（图片 / 视频 / 音频），存放在 /generated 下 */
  url?: string
  /** 文本输出（subtitle 时为 SRT 全文） */
  text?: string
  /** 额外信息（如任务耗时、模型） */
  meta?: Record<string, string | number>
  /**
   * 多参考 / 批量 / 锚点集合：首项为代表（与本输出的 url/text 同源），
   * 下游 multiple 端口汇入与批量产出都以此承载多份同 kind 结果。
   */
  items?: NodeOutput[]
}

export const DATA_KIND_META: Record<
  DataKind,
  { label: string; color: string; dot: string; ring: string }
> = {
  text: {
    label: '文本',
    color: 'text-emerald-400',
    dot: 'bg-emerald-400',
    ring: 'border-emerald-400/60',
  },
  image: {
    label: '图像',
    color: 'text-violet-400',
    dot: 'bg-violet-400',
    ring: 'border-violet-400/60',
  },
  video: {
    label: '视频',
    color: 'text-amber-400',
    dot: 'bg-amber-400',
    ring: 'border-amber-400/60',
  },
  audio: {
    label: '音频',
    color: 'text-rose-400',
    dot: 'bg-rose-400',
    ring: 'border-rose-400/60',
  },
  subtitle: {
    label: '字幕',
    color: 'text-sky-400',
    dot: 'bg-sky-400',
    ring: 'border-sky-400/60',
  },
  mask: {
    label: '蒙版',
    color: 'text-pink-400',
    dot: 'bg-pink-400',
    ring: 'border-pink-400/60',
  },
}

/* ---------------------------------- 参数系统 ---------------------------------- */

export type ParamType = 'textarea' | 'text' | 'select' | 'slider' | 'switch'

export interface ParamField {
  key: string
  label: string
  type: ParamType
  defaultValue: unknown
  placeholder?: string
  options?: { label: string; value: string }[]
  min?: number
  max?: number
  step?: number
  unit?: string
  /** 参数变化是否会使下游结果失效 */
  affectsOutput?: boolean
  hint?: string
  /** Inspector 中的子分组名（如「内容」「生成参数」「混音」）；不填归入默认组 */
  group?: string
}

/* ---------------------------------- 运行状态 ---------------------------------- */

export type RunState =
  | 'idle'
  | 'queued'
  | 'running'
  | 'success'
  | 'failed'
  | 'skipped'

export const RUN_STATE_META: Record<
  RunState,
  { label: string; color: string }
> = {
  idle: { label: '待运行', color: 'text-zinc-500' },
  queued: { label: '排队中', color: 'text-sky-300' },
  running: { label: '运行中', color: 'text-amber-300' },
  success: { label: '已完成', color: 'text-emerald-400' },
  failed: { label: '失败', color: 'text-rose-400' },
  skipped: { label: '已跳过', color: 'text-zinc-600' },
}

/* ---------------------------------- 节点数据 ---------------------------------- */

/** 候选历史版本：一次生成落定的全部输出端口快照 */
export interface OutputHistoryEntry {
  outputs: Record<string, NodeOutput>
  /** 落定时间戳（ms） */
  at: number
}

/** 候选历史上限（超出丢弃最旧版本） */
export const OUTPUT_HISTORY_LIMIT = 12

export interface CanvasNodeData {
  label?: string
  params: Record<string, unknown>
  runState: RunState
  stage?: string
  progress?: number
  error?: string
  /** 每个输出端口的最新输出（= 当前选中候选版本） */
  outputs: Record<string, NodeOutput>
  /** 已解析的上游输入（执行编排时写入，供预览节点展示） */
  inputs?: Record<string, NodeOutput>
  /** 上次运行耗时（ms） */
  durationMs?: number
  /* ---- 无限画布迭代新增（全部可选，存量工作流无此字段时回退默认） ---- */
  /** 用户缩放后的宽度（px）；缺失回退 spec.width */
  width?: number
  /** 用户缩放后的高度（px）；note/section 为精确高，普通节点为最小高 */
  height?: number
  /** 折叠：只留标题行（端口仍可连线） */
  collapsed?: boolean
  /** 绕过：执行时跳过本节点，上游输出直通下游同 kind 端口 */
  bypass?: boolean
  /** 候选历史（旧→新，上限 OUTPUT_HISTORY_LIMIT） */
  outputHistory?: OutputHistoryEntry[]
  /** 当前选中候选下标；缺失视为最新版 */
  outputHistoryIndex?: number
  /** 分镜扇出来源节点 id（重复扇出提示用） */
  fanoutSource?: string
  [key: string]: unknown
}

/* ---------------------------------- 端口定义 ---------------------------------- */

export interface PortDef {
  id: string
  label: string
  kind: DataKind
  required?: boolean
  description?: string
  /** 多线汇入：同一输入端口可接多条连线，executor 收集为 NodeOutput.items */
  multiple?: boolean
  /** 旧端口兼容：不渲染新连线入口，但存量边仍可显示 */
  hidden?: boolean
}

/* ---------------------------------- 节点规格 ---------------------------------- */

export type NodeCategory =
  | 'textMaterial'
  | 'image'
  | 'video'
  | 'audio'
  | 'compose'
  | 'organize'

export const CATEGORY_META: Record<
  NodeCategory,
  { label: string; order: number }
> = {
  textMaterial: { label: '文本与素材', order: 0 },
  image: { label: '图像', order: 1 },
  video: { label: '视频', order: 2 },
  audio: { label: '音频', order: 3 },
  compose: { label: '合成与导出', order: 4 },
  organize: { label: '组织标注', order: 5 },
}

export interface NodeSpec {
  type: string
  name: string
  description: string
  icon: string // lucide 图标名（在组件中映射）
  accent: string // tailwind 类前缀，如 "emerald"
  category: NodeCategory
  inputs: PortDef[]
  outputs: PortDef[]
  params: ParamField[]
  /** 该节点是否可执行（有副作用） */
  executable: boolean
  /** 默认尺寸（React Flow） */
  width?: number
  /** 默认高度（仅 note/section 等自由尺寸节点；普通节点高度随内容） */
  height?: number
  /** 节点库下架（存量工作流仍可加载/连线/运行，不报错） */
  hidden?: boolean
  /** 节点徽标（如「浏览器合成」），UI 在标题旁展示 */
  badge?: string
}

/** 按实际渲染结构估算节点高度（标题+端口+参数+预览+底栏），供落点避让/整理布局按真实高度排布；宁可略高估不可低估致重叠 */
export function estimateSpecHeight(spec?: NodeSpec): number {
  if (!spec) return 420
  if (spec.height) return spec.height
  const paramH = spec.params.reduce((sum, f) => {
    const base = f.type === 'textarea' ? 104 : f.type === 'switch' ? 36 : 58
    return sum + base + (f.hint ? 16 : 0) + 8
  }, 0)
  const portH = Math.max(spec.inputs.length, spec.outputs.length, 1) * 24 + 12
  const previewH = spec.outputs.length > 0 ? 118 : 0
  return 52 + portH + paramH + previewH + 44
}

/* ---------------------------------- 节点注册表 ---------------------------------- */

export const IMAGE_SIZES = [
  { label: '16:9 · 1024×576（视频推荐）', value: '1024x576' },
  { label: '9:16 · 576×1024（竖屏）', value: '576x1024' },
  { label: '1:1 · 1024×1024', value: '1024x1024' },
  { label: '4:3 · 1152×864', value: '1152x864' },
  { label: '3:4 · 864×1152', value: '864x1152' },
  { label: '3:2 · 1248×832', value: '1248x832' },
  { label: '2:3 · 832×1248', value: '832x1248' },
  { label: '21:9 · 1344×576（电影宽幅）', value: '1344x576' },
]

const PROMPT_STYLE_OPTIONS = [
  { label: '自动（忠实增强）', value: 'auto' },
  { label: '电影质感', value: 'cinematic' },
  { label: '写实摄影', value: 'photoreal' },
  { label: '动漫风格', value: 'anime' },
  { label: '3D 渲染', value: '3d' },
  { label: '水墨国风', value: 'ink' },
  { label: '赛博朋克', value: 'cyberpunk' },
]

export const NODE_SPECS: Record<string, NodeSpec> = {
  prompt: {
    type: 'prompt',
    name: '文本',
    description: '输入创意描述 / 文案，作为生成节点的文本输入',
    icon: 'Type',
    accent: 'emerald',
    category: 'textMaterial',
    inputs: [],
    outputs: [{ id: 'text', label: '文本', kind: 'text' }],
    params: [
      {
        key: 'text',
        label: '提示词内容',
        type: 'textarea',
        defaultValue: '',
        placeholder: '例：一只橘猫在洒满阳光的窗台上伸懒腰，胶片质感…',
        hint: '描述越具体，生成效果越好',
        group: '内容',
      },
    ],
    executable: false,
    width: 300,
  },
  imageUpload: {
    type: 'imageUpload',
    name: '图片上传',
    description: '上传本地图片，作为图生视频 / 图生图节点的输入',
    icon: 'ImagePlus',
    accent: 'violet',
    category: 'textMaterial',
    hidden: true,
    inputs: [],
    outputs: [{ id: 'image', label: '图像', kind: 'image' }],
    params: [],
    executable: false,
    width: 260,
  },
  enhancer: {
    type: 'enhancer',
    name: '文本生成',
    description: '使用 LLM 扩写提示词 / 写剧本 / 拆分镜 / 翻译 / 生成对白',
    icon: 'Sparkles',
    accent: 'teal',
    category: 'textMaterial',
    inputs: [{ id: 'text', label: '文本', kind: 'text' }],
    outputs: [{ id: 'text', label: '文本', kind: 'text' }],
    params: [
      {
        key: 'mode',
        label: '生成模式',
        type: 'select',
        defaultValue: 'expand',
        options: [
          { label: '扩写提示词', value: 'expand' },
          { label: '写剧本', value: 'script' },
          { label: '拆分镜', value: 'storyboard' },
          { label: '翻译', value: 'translate' },
          { label: '生成对白', value: 'dialogue' },
        ],
        group: '生成设置',
      },
      {
        key: 'fallbackText',
        label: '本节点提示词（无上游时生效）',
        type: 'textarea',
        defaultValue: '',
        placeholder: '留空则使用上游提示词输入',
        hint: '已连接上游提示词时将忽略本项；断开上游可作为独立扩写文案',
        group: '内容',
      },
      {
        key: 'style',
        label: '目标风格',
        type: 'select',
        defaultValue: 'auto',
        options: PROMPT_STYLE_OPTIONS,
        group: '优化设置',
      },
      {
        key: 'target',
        label: '优化目标',
        type: 'select',
        defaultValue: 'video',
        options: [
          { label: '视频生成', value: 'video' },
          { label: '图像生成', value: 'image' },
        ],
        group: '优化设置',
      },
    ],
    executable: true,
    width: 280,
  },
  imageGen: {
    type: 'imageGen',
    name: '文生图',
    description: '根据提示词生成图像（可接上游提示词与多张参考图）',
    icon: 'Palette',
    accent: 'violet',
    category: 'image',
    inputs: [
      { id: 'text', label: '文本', kind: 'text', description: '可选' },
      {
        id: 'refs',
        label: '参考图',
        kind: 'image',
        multiple: true,
        description: '可多线汇入多张参考图（风格 / 角色 / 场景锚点）',
      },
    ],
    outputs: [{ id: 'image', label: '图像', kind: 'image' }],
    params: [
      {
        key: 'prompt',
        label: '本节点提示词（覆盖上游）',
        type: 'textarea',
        defaultValue: '',
        placeholder: '留空则使用上游提示词输入',
        group: '内容',
      },
      {
        key: 'size',
        label: '画面比例',
        type: 'select',
        defaultValue: '1024x576',
        options: IMAGE_SIZES,
        group: '生成参数',
      },
    ],
    executable: true,
    width: 300,
  },
  imageEdit: {
    type: 'imageEdit',
    name: '图生图',
    description: '以上游图像为底，按提示词进行风格化重绘',
    icon: 'Wand2',
    accent: 'fuchsia',
    category: 'image',
    inputs: [
      { id: 'image', label: '图像', kind: 'image', required: true },
      {
        id: 'refs',
        label: '参考图',
        kind: 'image',
        multiple: true,
        description: '可多线汇入多张参考图（风格 / 角色 / 场景锚点）',
      },
      { id: 'text', label: '文本', kind: 'text', description: '可选' },
    ],
    outputs: [{ id: 'image', label: '图像', kind: 'image' }],
    params: [
      {
        key: 'prompt',
        label: '本节点提示词（覆盖上游）',
        type: 'textarea',
        defaultValue: '',
        placeholder: '例：把背景改成黄昏的赛博都市',
        group: '内容',
      },
      {
        key: 'size',
        label: '输出尺寸',
        type: 'select',
        defaultValue: 'auto',
        options: [{ label: '跟随原图', value: 'auto' }, ...IMAGE_SIZES],
        group: '生成参数',
      },
    ],
    executable: true,
    width: 300,
  },
  textToVideo: {
    type: 'textToVideo',
    name: '文生视频',
    description: '根据提示词直接生成 AI 视频（支持音轨）',
    icon: 'Clapperboard',
    accent: 'amber',
    category: 'video',
    inputs: [{ id: 'text', label: '文本', kind: 'text', required: true }],
    outputs: [{ id: 'video', label: '视频', kind: 'video' }],
    params: [
      {
        key: 'prompt',
        label: '本节点提示词（覆盖上游）',
        type: 'textarea',
        defaultValue: '',
        placeholder: '留空则使用上游提示词输入',
        group: '内容',
      },
      {
        key: 'quality',
        label: '生成质量',
        type: 'select',
        defaultValue: 'quality',
        options: [
          { label: '极速', value: 'speed' },
          { label: '高清', value: 'quality' },
        ],
        group: '生成参数',
      },
      {
        key: 'withAudio',
        label: '生成音轨',
        type: 'switch',
        defaultValue: false,
        group: '生成参数',
      },
    ],
    executable: true,
    width: 320,
  },
  imageToVideo: {
    type: 'imageToVideo',
    name: '图生视频',
    description: '让静态图片动起来，生成动态视频（首帧 / 尾帧 / 参考图）',
    icon: 'Film',
    accent: 'orange',
    category: 'video',
    inputs: [
      { id: 'image', label: '首帧', kind: 'image', required: true },
      { id: 'lastFrame', label: '尾帧', kind: 'image', description: '可选，锁定结尾画面' },
      {
        id: 'refs',
        label: '参考图',
        kind: 'image',
        multiple: true,
        description: '可多线汇入多张参考图（角色 / 场景锚点）',
      },
      { id: 'text', label: '文本', kind: 'text', description: '运动描述，可选' },
    ],
    outputs: [{ id: 'video', label: '视频', kind: 'video' }],
    params: [
      {
        key: 'prompt',
        label: '运动提示词（覆盖上游）',
        type: 'textarea',
        defaultValue: '',
        placeholder: '例：镜头缓缓推进，人物微笑并挥手，发丝随风飘动',
        group: '内容',
      },
      {
        key: 'quality',
        label: '生成质量',
        type: 'select',
        defaultValue: 'quality',
        options: [
          { label: '极速', value: 'speed' },
          { label: '高清', value: 'quality' },
        ],
        group: '生成参数',
      },
      {
        key: 'withAudio',
        label: '生成音轨',
        type: 'switch',
        defaultValue: false,
        group: '生成参数',
      },
    ],
    executable: true,
    width: 320,
  },
  imagePreview: {
    type: 'imagePreview',
    name: '图片预览',
    description: '大尺寸预览上游生成的图像',
    icon: 'Image',
    accent: 'zinc',
    category: 'image',
    hidden: true,
    inputs: [{ id: 'image', label: '图像', kind: 'image', required: true }],
    outputs: [],
    params: [],
    executable: false,
    width: 300,
  },
  videoPreview: {
    type: 'videoPreview',
    name: '视频预览',
    description: '播放上游生成的视频，支持全屏与下载',
    icon: 'MonitorPlay',
    accent: 'zinc',
    category: 'video',
    hidden: true,
    inputs: [{ id: 'video', label: '视频', kind: 'video', required: true }],
    outputs: [],
    params: [],
    executable: false,
    width: 340,
  },
  tts: {
    type: 'tts',
    name: 'AI 配音',
    description: '将文案合成为真人质感语音（TTS）',
    icon: 'AudioLines',
    accent: 'rose',
    category: 'audio',
    inputs: [{ id: 'text', label: '文本', kind: 'text', description: '可本节点填写' }],
    outputs: [{ id: 'audio', label: '音频', kind: 'audio' }],
    params: [
      {
        key: 'fallbackText',
        label: '本节点文案（覆盖上游）',
        type: 'textarea',
        defaultValue: '',
        placeholder: '留空则使用上游提示词输入',
        group: '内容',
      },
      {
        key: 'voice',
        label: '音色',
        type: 'select',
        defaultValue: 'tongtong',
        options: [
          { label: '童童（自然女声）', value: 'tongtong' },
          { label: '默认音色', value: 'default-voice' },
          { label: '女声', value: 'female' },
          { label: '男声', value: 'male' },
        ],
        group: '语音设置',
      },
      {
        key: 'speed',
        label: '语速',
        type: 'slider',
        defaultValue: 1,
        min: 0.6,
        max: 1.5,
        step: 0.05,
        unit: 'x',
        group: '语音设置',
      },
    ],
    executable: true,
    width: 300,
  },
  avMerge: {
    type: 'avMerge',
    name: '成片合成',
    description: '将视频与配音 / 配乐 / 字幕合成为最终成片（浏览器合成）',
    icon: 'Merge',
    accent: 'cyan',
    category: 'compose',
    badge: '浏览器合成',
    inputs: [
      { id: 'video', label: '视频', kind: 'video', required: true },
      { id: 'audio', label: '配音', kind: 'audio', description: '可选' },
      { id: 'music', label: '配乐', kind: 'audio', description: '可选，背景音乐 / 音效' },
      { id: 'subtitle', label: '字幕', kind: 'subtitle', description: '可选，默认封装为可开关轨道（烧录需开启下方开关）' },
    ],
    outputs: [{ id: 'video', label: '视频', kind: 'video' }],
    params: [
      {
        key: 'keepOriginal',
        label: '保留视频原声（与配音混音）',
        type: 'switch',
        defaultValue: false,
        group: '混音',
      },
      {
        key: 'videoVolume',
        label: '原声音量',
        type: 'slider',
        defaultValue: 1,
        min: 0,
        max: 2,
        step: 0.1,
        unit: 'x',
        group: '混音',
      },
      {
        key: 'audioVolume',
        label: '配音音量',
        type: 'slider',
        defaultValue: 1,
        min: 0,
        max: 2,
        step: 0.1,
        unit: 'x',
        group: '混音',
      },
      {
        key: 'musicVolume',
        label: '配乐音量',
        type: 'slider',
        defaultValue: 0.4,
        min: 0,
        max: 2,
        step: 0.05,
        unit: 'x',
        hint: '仅连接配乐输入时生效',
        group: '混音',
      },
      {
        key: 'burnSubtitle',
        label: '烧录字幕进画面',
        type: 'switch',
        defaultValue: false,
        hint: '默认关：关闭时字幕以可开关轨道封装。开启烧录依赖字体，浏览器合成可能缺中文字体（方框/失败后自动回退轨道并明示）',
        group: '字幕',
      },
      {
        key: 'durationMode',
        label: '时长对齐',
        type: 'select',
        defaultValue: 'video',
        options: [
          { label: '以视频为准（截去多余配音）', value: 'video' },
          { label: '以音频为准（延长画面）', value: 'audio' },
        ],
        group: '时长',
      },
    ],
    executable: true,
    width: 300,
  },
  audioPreview: {
    type: 'audioPreview',
    name: '音频预览',
    description: '播放上游合成的配音，支持下载',
    icon: 'Volume2',
    accent: 'zinc',
    category: 'audio',
    hidden: true,
    inputs: [{ id: 'audio', label: '音频', kind: 'audio', required: true }],
    outputs: [],
    params: [],
    executable: false,
    width: 300,
  },
  concat: {
    type: 'concat',
    name: '视频拼接',
    description: '将多段视频按顺序拼接成片（支持转场，浏览器合成）',
    icon: 'Layers',
    accent: 'lime',
    category: 'compose',
    badge: '浏览器合成',
    inputs: [
      { id: 'v1', label: '段 1', kind: 'video', required: true },
      { id: 'v2', label: '段 2', kind: 'video', required: true },
      { id: 'v3', label: '段 3', kind: 'video' },
      { id: 'v4', label: '段 4', kind: 'video' },
      { id: 'v5', label: '段 5', kind: 'video' },
      { id: 'v6', label: '段 6', kind: 'video' },
      { id: 'v7', label: '段 7', kind: 'video' },
      { id: 'v8', label: '段 8', kind: 'video' },
    ],
    outputs: [{ id: 'video', label: '视频', kind: 'video' }],
    params: [
      {
        key: 'segmentCount',
        label: '拼接段数',
        type: 'slider',
        defaultValue: 4,
        min: 2,
        max: 8,
        step: 1,
        unit: '段',
        hint: '控制显示与实际参与拼接的段数（v1–v8）；超出段数的连线仍显示但不参与拼接，运行结果会明示忽略段数',
        group: '拼接',
      },
      {
        key: 'transition',
        label: '转场效果',
        type: 'select',
        defaultValue: 'none',
        options: [
          { label: '硬切（无转场）', value: 'none' },
          { label: '叠化', value: 'fade' },
          { label: '擦除', value: 'wipeleft' },
          { label: '上滑', value: 'slideup' },
          { label: '圆形展开', value: 'circleopen' },
        ],
        group: '转场',
      },
      {
        key: 'transitionDuration',
        label: '转场时长',
        type: 'slider',
        defaultValue: 0.5,
        min: 0.2,
        max: 2,
        step: 0.1,
        unit: 's',
        hint: '仅转场效果非「硬切」时生效',
        group: '转场',
      },
      {
        key: 'fitMode',
        label: '画幅统一',
        type: 'select',
        defaultValue: 'pad',
        options: [
          { label: '以首段为准 · 留黑边', value: 'pad' },
          { label: '以首段为准 · 裁剪填满', value: 'crop' },
        ],
        group: '画幅',
      },
      {
        key: 'fastPreview',
        label: '快速预览档',
        type: 'switch',
        defaultValue: false,
        hint: '低码率快速合成（约快 2 倍），适合反复调试；导出成片前请关闭',
        group: '性能',
      },
    ],
    executable: true,
    width: 300,
  },
  asset: {
    type: 'asset',
    name: '素材引用',
    description: '引用素材库中的图片 / 视频 / 音频，避免重复生成',
    icon: 'PackageOpen',
    accent: 'sky',
    category: 'textMaterial',
    hidden: true,
    inputs: [],
    outputs: [
      { id: 'image', label: '图像', kind: 'image' },
      { id: 'video', label: '视频', kind: 'video' },
      { id: 'audio', label: '音频', kind: 'audio' },
    ],
    params: [
      {
        key: 'assetKind',
        label: '素材类型',
        type: 'select',
        defaultValue: 'image',
        options: [
          { label: '图像', value: 'image' },
          { label: '视频', value: 'video' },
          { label: '音频', value: 'audio' },
        ],
        group: '素材',
      },
      {
        key: 'assetUrl',
        label: '素材地址',
        type: 'text',
        defaultValue: '',
        group: '素材',
      },
      {
        key: 'assetName',
        label: '素材名称',
        type: 'text',
        defaultValue: '',
        group: '素材',
      },
    ],
    executable: false,
    width: 280,
  },
  note: {
    type: 'note',
    name: '便签',
    description: '自由文本标注，不参与执行与连线',
    icon: 'StickyNote',
    accent: 'amber',
    category: 'organize',
    inputs: [],
    outputs: [],
    params: [
      {
        key: 'text',
        label: '便签内容',
        type: 'textarea',
        defaultValue: '',
        placeholder: '写点想法、参数备忘、镜头说明…',
        group: '内容',
      },
    ],
    executable: false,
    width: 240,
    height: 170,
  },
  section: {
    type: 'section',
    name: '画框',
    description: '大框标题区，框住一组节点做区域标注（置底，不拦截选区）',
    icon: 'SquareDashed',
    accent: 'zinc',
    category: 'organize',
    inputs: [],
    outputs: [],
    params: [],
    executable: false,
    width: 480,
    height: 320,
  },
  material: {
    type: 'material',
    name: '素材',
    description: '上传 / 素材库 / URL 引入图片、视频或音频（合并旧图片上传与素材引用）',
    icon: 'FolderOpen',
    accent: 'sky',
    category: 'textMaterial',
    inputs: [],
    outputs: [
      { id: 'image', label: '图像', kind: 'image' },
      { id: 'video', label: '视频', kind: 'video' },
      { id: 'audio', label: '音频', kind: 'audio' },
    ],
    params: [
      {
        key: 'source',
        label: '素材来源',
        type: 'select',
        defaultValue: 'upload',
        options: [
          { label: '本地上传', value: 'upload' },
          { label: '素材库', value: 'library' },
          { label: 'URL 链接', value: 'url' },
        ],
        group: '素材',
      },
      {
        key: 'assetKind',
        label: '素材类型',
        type: 'select',
        defaultValue: 'image',
        options: [
          { label: '图像', value: 'image' },
          { label: '视频', value: 'video' },
          { label: '音频', value: 'audio' },
        ],
        hint: '仅激活与素材类型匹配的输出端口',
        group: '素材',
      },
      {
        key: 'assetUrl',
        label: '素材地址',
        type: 'text',
        defaultValue: '',
        placeholder: '上传后自动填入，或粘贴素材 URL',
        group: '素材',
      },
      {
        key: 'assetName',
        label: '素材名称',
        type: 'text',
        defaultValue: '',
        group: '素材',
      },
    ],
    executable: false,
    width: 280,
  },
  storyboard: {
    type: 'storyboard',
    name: '脚本分镜',
    description: '把剧本 / 故事拆成结构化镜头数组（JSON），可扇出为生成节点链',
    icon: 'ListVideo',
    accent: 'teal',
    category: 'textMaterial',
    inputs: [{ id: 'text', label: '文本', kind: 'text', description: '剧本 / 故事，可本节点填写' }],
    outputs: [{ id: 'text', label: '分镜 JSON', kind: 'text' }],
    params: [
      {
        key: 'fallbackText',
        label: '本节点剧本（无上游时生效）',
        type: 'textarea',
        defaultValue: '',
        placeholder: '留空则使用上游文本输入',
        group: '内容',
      },
      {
        key: 'shotCount',
        label: '镜头数量',
        type: 'slider',
        defaultValue: 6,
        min: 2,
        max: 24,
        step: 1,
        unit: '镜',
        group: '分镜设置',
      },
    ],
    executable: true,
    width: 300,
  },
  anchor: {
    type: 'anchor',
    name: '角色/场景锚点',
    description: '汇集多张参考图锁定角色 / 场景形象，下游多参考端口只引用锚点',
    icon: 'Anchor',
    accent: 'violet',
    category: 'organize',
    inputs: [
      {
        id: 'refs',
        label: '参考图',
        kind: 'image',
        multiple: true,
        required: true,
        description: '多线汇入设定图 / 参考图，首张为代表图',
      },
    ],
    outputs: [{ id: 'image', label: '锚点图', kind: 'image' }],
    params: [
      {
        key: 'anchorName',
        label: '锚点名称',
        type: 'text',
        defaultValue: '',
        placeholder: '例：女主 · 林晚 / 场景 · 旧书店',
        group: '锚点',
      },
      {
        key: 'description',
        label: '一致性描述',
        type: 'textarea',
        defaultValue: '',
        placeholder: '例：黑色长发、米色风衣、左眉小痣；下游生成时随锚点一并引用',
        group: '锚点',
      },
    ],
    executable: true,
    width: 300,
  },
  upscale: {
    type: 'upscale',
    name: '放大',
    description: '将图像高清放大（超分辨率）',
    icon: 'ZoomIn',
    accent: 'violet',
    category: 'image',
    inputs: [{ id: 'image', label: '图像', kind: 'image', required: true }],
    outputs: [{ id: 'image', label: '图像', kind: 'image' }],
    params: [
      {
        key: 'scale',
        label: '放大倍数',
        type: 'select',
        defaultValue: '2',
        options: [
          { label: '2×', value: '2' },
          { label: '4×', value: '4' },
        ],
        group: '生成参数',
      },
    ],
    executable: true,
    width: 260,
  },
  outpaint: {
    type: 'outpaint',
    name: '扩图',
    description: '向外扩展画面边界，补全画幅外内容',
    icon: 'Expand',
    accent: 'fuchsia',
    category: 'image',
    inputs: [
      { id: 'image', label: '图像', kind: 'image', required: true },
      { id: 'text', label: '文本', kind: 'text', description: '扩展内容描述，可选' },
    ],
    outputs: [{ id: 'image', label: '图像', kind: 'image' }],
    params: [
      {
        key: 'prompt',
        label: '扩展描述（覆盖上游）',
        type: 'textarea',
        defaultValue: '',
        placeholder: '例：向两侧延展出完整的街道与天空',
        group: '内容',
      },
      {
        key: 'direction',
        label: '扩展方向',
        type: 'select',
        defaultValue: 'all',
        options: [
          { label: '四周', value: 'all' },
          { label: '左右', value: 'horizontal' },
          { label: '上下', value: 'vertical' },
          { label: '向左', value: 'left' },
          { label: '向右', value: 'right' },
          { label: '向上', value: 'top' },
          { label: '向下', value: 'bottom' },
        ],
        group: '生成参数',
      },
      {
        key: 'ratio',
        label: '扩展比例',
        type: 'slider',
        defaultValue: 0.5,
        min: 0.1,
        max: 1,
        step: 0.1,
        hint: '按方向在原图尺寸基础上扩展的比例（目标尺寸为自动时生效）',
        group: '生成参数',
      },
      {
        key: 'size',
        label: '目标尺寸',
        type: 'select',
        defaultValue: 'auto',
        options: [
          { label: '自动（按扩展方向推算）', value: 'auto' },
          ...IMAGE_SIZES,
        ],
        hint: '自动时按方向+比例推算，不覆盖方向；显式选择尺寸则以所选为准',
        group: '生成参数',
      },
    ],
    executable: true,
    width: 300,
  },
  inpaint: {
    type: 'inpaint',
    name: '局部重绘',
    description: '按蒙版区域重绘图像局部（蒙版可来自抠图节点）',
    icon: 'Brush',
    accent: 'fuchsia',
    category: 'image',
    inputs: [
      { id: 'image', label: '图像', kind: 'image', required: true },
      { id: 'mask', label: '蒙版', kind: 'mask', required: true },
      { id: 'text', label: '文本', kind: 'text', description: '重绘内容描述，可选' },
    ],
    outputs: [{ id: 'image', label: '图像', kind: 'image' }],
    params: [
      {
        key: 'prompt',
        label: '重绘描述（覆盖上游）',
        type: 'textarea',
        defaultValue: '',
        placeholder: '例：把蒙版区域换成一扇落地窗，窗外是海景',
        group: '内容',
      },
    ],
    executable: true,
    width: 300,
  },
  cutout: {
    type: 'cutout',
    name: '抠图',
    description: '提取主体，输出透明底图与主体蒙版',
    icon: 'Scissors',
    accent: 'violet',
    category: 'image',
    inputs: [{ id: 'image', label: '图像', kind: 'image', required: true }],
    outputs: [
      { id: 'image', label: '抠图', kind: 'image' },
      { id: 'mask', label: '蒙版', kind: 'mask' },
    ],
    params: [
      {
        key: 'background',
        label: '背景',
        type: 'select',
        defaultValue: 'transparent',
        options: [
          { label: '透明', value: 'transparent' },
          { label: '纯白', value: 'white' },
          { label: '纯黑', value: 'black' },
        ],
        group: '生成参数',
      },
    ],
    executable: true,
    width: 260,
  },
  batch: {
    type: 'batch',
    name: '批量扇出',
    description: '多条提示词并行生成一组图像（items 集合，首张为代表）',
    icon: 'LayoutGrid',
    accent: 'violet',
    category: 'image',
    inputs: [
      { id: 'text', label: '文本', kind: 'text', description: '可选，作共同主题' },
      { id: 'image', label: '参考图', kind: 'image', description: '可选，作共同参考' },
    ],
    outputs: [{ id: 'image', label: '图像组', kind: 'image' }],
    params: [
      {
        key: 'prompts',
        label: '提示词（每行一条）',
        type: 'textarea',
        defaultValue: '',
        placeholder: '每行一条提示词，按行数逐条生成（上限 12 行）；留空则用上游文本',
        hint: '填写多行时按行数生成（上限 12，超出截断并明示）；仅单条主题时按「生成数量」重复',
        group: '内容',
      },
      {
        key: 'count',
        label: '生成数量（单条主题时）',
        type: 'slider',
        defaultValue: 4,
        min: 1,
        max: 12,
        step: 1,
        unit: '张',
        hint: '仅单条提示词/上游主题时按此数量重复生成；多行提示词按行数生成，此项不放大也不截断行数',
        group: '生成参数',
      },
      {
        key: 'size',
        label: '画面比例',
        type: 'select',
        defaultValue: '1024x576',
        options: IMAGE_SIZES,
        group: '生成参数',
      },
    ],
    executable: true,
    width: 300,
  },
  videoExtend: {
    type: 'videoExtend',
    name: '视频延长',
    description: '顺着原视频尾帧继续生成并拼接（实际延长时长由模型决定）',
    badge: '时长由模型决定',
    icon: 'FastForward',
    accent: 'orange',
    category: 'video',
    inputs: [
      { id: 'video', label: '视频', kind: 'video', required: true },
      { id: 'text', label: '文本', kind: 'text', description: '续写内容描述，可选' },
    ],
    outputs: [{ id: 'video', label: '视频', kind: 'video' }],
    params: [
      {
        key: 'prompt',
        label: '续写描述（覆盖上游）',
        type: 'textarea',
        defaultValue: '',
        placeholder: '例：人物转身走入人群，镜头跟随推进',
        group: '内容',
      },
      {
        key: 'duration',
        label: '目标延长时长',
        type: 'slider',
        defaultValue: 5,
        min: 2,
        max: 30,
        step: 1,
        unit: 's',
        hint: '当前供应商不支持精确时长：此值仅作目标记录，实际延长以模型生成续段为准（结果 meta 明示）',
        group: '生成参数',
      },
    ],
    executable: true,
    width: 300,
  },
  extractFrame: {
    type: 'extractFrame',
    name: '抽帧',
    description: '从视频指定时刻抽取一帧为图像（浏览器处理）',
    icon: 'Camera',
    accent: 'amber',
    category: 'video',
    badge: '浏览器处理',
    inputs: [{ id: 'video', label: '视频', kind: 'video', required: true }],
    outputs: [{ id: 'image', label: '帧图', kind: 'image' }],
    params: [
      {
        key: 'timeSec',
        label: '抽帧时刻',
        type: 'slider',
        defaultValue: 0,
        min: 0,
        max: 600,
        step: 0.1,
        unit: 's',
        hint: '0 = 首帧；超出视频时长时取末帧',
        group: '抽帧设置',
      },
    ],
    executable: true,
    width: 280,
  },
  trimVideo: {
    type: 'trimVideo',
    name: '截取片段',
    description: '按起止秒数截取视频片段（浏览器合成）',
    icon: 'Slice',
    accent: 'amber',
    category: 'video',
    badge: '浏览器合成',
    inputs: [{ id: 'video', label: '视频', kind: 'video', required: true }],
    outputs: [{ id: 'video', label: '视频', kind: 'video' }],
    params: [
      {
        key: 'start',
        label: '起始时刻',
        type: 'slider',
        defaultValue: 0,
        min: 0,
        max: 3600,
        step: 0.1,
        unit: 's',
        group: '截取设置',
      },
      {
        key: 'end',
        label: '结束时刻',
        type: 'slider',
        defaultValue: 10,
        min: 0,
        max: 3600,
        step: 0.1,
        unit: 's',
        hint: '须大于起始时刻；超出视频时长时截到结尾',
        group: '截取设置',
      },
    ],
    executable: true,
    width: 280,
  },
  subtitle: {
    type: 'subtitle',
    name: '字幕',
    description: '由文案 / 手工 SRT / 语音识别生成字幕（SRT），可烧录进成片',
    icon: 'Captions',
    accent: 'sky',
    category: 'audio',
    inputs: [
      { id: 'video', label: '视频', kind: 'video', description: '可选，ASR / 对齐时长' },
      { id: 'audio', label: '音频', kind: 'audio', description: '可选，ASR 识别' },
      { id: 'text', label: '文本', kind: 'text', description: '可选，文案生成字幕' },
    ],
    outputs: [{ id: 'subtitle', label: '字幕', kind: 'subtitle' }],
    params: [
      {
        key: 'mode',
        label: '生成方式',
        type: 'select',
        defaultValue: 'fromText',
        options: [
          { label: '由文案生成', value: 'fromText' },
          { label: '手工 SRT', value: 'manual' },
          { label: '语音识别（ASR）', value: 'asr' },
        ],
        hint: 'ASR 需供应商支持语音识别，无供应商时运行会明示报错',
        group: '字幕设置',
      },
      {
        key: 'manualText',
        label: '手工字幕（SRT 全文 / 每行一句）',
        type: 'textarea',
        defaultValue: '',
        placeholder: '手工模式生效：粘贴 SRT 全文，或每行一句自动排轴',
        group: '内容',
      },
      {
        key: 'language',
        label: '语言',
        type: 'select',
        defaultValue: 'zh',
        options: [
          { label: '中文', value: 'zh' },
          { label: '英文', value: 'en' },
          { label: '自动识别', value: 'auto' },
        ],
        group: '字幕设置',
      },
    ],
    executable: true,
    width: 300,
  },
  music: {
    type: 'music',
    name: '配乐/音效',
    description: '按描述生成背景音乐或音效（无音乐供应商时明示报错，不伪造）',
    icon: 'Music',
    accent: 'rose',
    category: 'audio',
    inputs: [{ id: 'text', label: '文本', kind: 'text', description: '音乐 / 音效描述，可本节点填写' }],
    outputs: [{ id: 'audio', label: '音频', kind: 'audio' }],
    params: [
      {
        key: 'mode',
        label: '类型',
        type: 'select',
        defaultValue: 'music',
        options: [
          { label: '背景音乐', value: 'music' },
          { label: '音效', value: 'sfx' },
        ],
        group: '生成设置',
      },
      {
        key: 'prompt',
        label: '本节点描述（覆盖上游）',
        type: 'textarea',
        defaultValue: '',
        placeholder: '例：舒缓的钢琴与弦乐，雨夜氛围，渐强收尾',
        group: '内容',
      },
      {
        key: 'duration',
        label: '时长',
        type: 'slider',
        defaultValue: 30,
        min: 5,
        max: 180,
        step: 5,
        unit: 's',
        group: '生成设置',
      },
    ],
    executable: true,
    width: 300,
  },
  export: {
    type: 'export',
    name: '导出',
    description: '成片 / 图像 / 音频 / 字幕的下载终点（直通原文件，不转码）',
    badge: '直通 · 不转码',
    icon: 'Download',
    accent: 'cyan',
    category: 'compose',
    inputs: [
      { id: 'image', label: '图像', kind: 'image', description: '可选' },
      { id: 'video', label: '视频', kind: 'video', description: '可选' },
      { id: 'audio', label: '音频', kind: 'audio', description: '可选' },
      { id: 'subtitle', label: '字幕', kind: 'subtitle', description: '可选' },
    ],
    outputs: [
      { id: 'image', label: '图像', kind: 'image' },
      { id: 'video', label: '视频', kind: 'video' },
      { id: 'audio', label: '音频', kind: 'audio' },
      { id: 'subtitle', label: '字幕', kind: 'subtitle' },
    ],
    params: [
      {
        key: 'format',
        label: '导出格式（仅记录）',
        hint: '不转码：格式/分辨率/码率仅记录在结果 meta 中，下载始终为上游原文件',
        type: 'select',
        defaultValue: 'auto',
        options: [
          { label: '自动（跟随源文件）', value: 'auto' },
          { label: 'MP4 视频', value: 'mp4' },
          { label: 'WebM 视频', value: 'webm' },
          { label: 'MOV 视频', value: 'mov' },
          { label: 'PNG 图像', value: 'png' },
          { label: 'JPG 图像', value: 'jpg' },
          { label: 'MP3 音频', value: 'mp3' },
          { label: 'WAV 音频', value: 'wav' },
          { label: 'SRT 字幕', value: 'srt' },
        ],
        group: '导出设置',
      },
      {
        key: 'resolution',
        label: '分辨率（仅记录）',
        hint: '不缩放、不转码，仅记录；需要改分辨率请用合成/放大节点处理后再导出',
        type: 'select',
        defaultValue: 'auto',
        options: [
          { label: '自动（跟随源文件）', value: 'auto' },
          { label: '4K · 3840×2160', value: '3840x2160' },
          { label: '1080p · 1920×1080', value: '1920x1080' },
          { label: '720p · 1280×720', value: '1280x720' },
          { label: '480p · 854×480', value: '854x480' },
        ],
        group: '导出设置',
      },
      {
        key: 'bitrate',
        label: '码率（仅记录）',
        type: 'slider',
        defaultValue: 8,
        min: 1,
        max: 50,
        step: 1,
        unit: 'Mbps',
        hint: '仅记录，不转码：无论选何种格式/码率，下载的都是上游原文件',
        group: '导出设置',
      },
    ],
    executable: true,
    width: 300,
  },
}

export const NODE_TYPE_LIST = Object.values(NODE_SPECS)

/** 节点库可见列表（hidden 的旧节点下架，存量工作流仍兼容） */
export const VISIBLE_NODE_TYPE_LIST = NODE_TYPE_LIST.filter((s) => !s.hidden)

/**
 * 判断连接是否合法（类型匹配）
 * @param sourceNodeData 素材（material）/ 旧素材引用（asset）节点仅激活与 assetKind 匹配的输出端口
 */
export function isConnectionValid(
  source: { type: string; handleId: string | null },
  target: { type: string; handleId: string | null },
  sourceNodeData?: CanvasNodeData,
): boolean {
  const srcSpec = NODE_SPECS[source.type]
  const tgtSpec = NODE_SPECS[target.type]
  if (!srcSpec || !tgtSpec) return false
  const out = srcSpec.outputs.find((o) => o.id === source.handleId)
  const inp = tgtSpec.inputs.find((i) => i.id === target.handleId)
  if (!out || !inp) return false
  if ((source.type === 'asset' || source.type === 'material') && sourceNodeData) {
    const activeKind = String(sourceNodeData.params?.assetKind ?? 'image')
    if (out.kind !== activeKind) return false
  }
  return out.kind === inp.kind
}

export function getSpec(type: string): NodeSpec | undefined {
  return NODE_SPECS[type]
}

/* ---------------------------------- 节点分组 ---------------------------------- */

/** 分组框色板（border/bg/dot 组合的 tailwind 类） */
export const GROUP_COLORS = [
  { key: 'amber',   label: '琥珀', border: 'border-amber-400/50',   bg: 'bg-amber-500/[0.05]',   dot: 'bg-amber-400',   chip: 'bg-amber-500/15 text-amber-200' },
  { key: 'emerald', label: '翠绿', border: 'border-emerald-400/50', bg: 'bg-emerald-500/[0.05]', dot: 'bg-emerald-400', chip: 'bg-emerald-500/15 text-emerald-200' },
  { key: 'rose',    label: '玫红', border: 'border-rose-400/50',    bg: 'bg-rose-500/[0.05]',    dot: 'bg-rose-400',    chip: 'bg-rose-500/15 text-rose-200' },
  { key: 'violet',  label: '紫罗', border: 'border-violet-400/50',  bg: 'bg-violet-500/[0.05]',  dot: 'bg-violet-400',  chip: 'bg-violet-500/15 text-violet-200' },
  { key: 'cyan',    label: '青蓝', border: 'border-cyan-400/50',    bg: 'bg-cyan-500/[0.05]',    dot: 'bg-cyan-400',    chip: 'bg-cyan-500/15 text-cyan-200' },
  { key: 'lime',    label: '青柠', border: 'border-lime-400/50',    bg: 'bg-lime-500/[0.05]',    dot: 'bg-lime-400',    chip: 'bg-lime-500/15 text-lime-200' },
  { key: 'orange',  label: '橙橘', border: 'border-orange-400/50',  bg: 'bg-orange-500/[0.05]',  dot: 'bg-orange-400',  chip: 'bg-orange-500/15 text-orange-200' },
  { key: 'sky',     label: '天蓝', border: 'border-sky-400/50',     bg: 'bg-sky-500/[0.05]',     dot: 'bg-sky-400',     chip: 'bg-sky-500/15 text-sky-200' },
] as const

export type GroupColorKey = (typeof GROUP_COLORS)[number]['key']

export function getGroupColor(key: string) {
  return GROUP_COLORS.find((c) => c.key === key) ?? GROUP_COLORS[0]
}

/** 创建节点默认数据 */
export function createNodeData(type: string): CanvasNodeData {
  const spec = NODE_SPECS[type]
  const params: Record<string, unknown> = {}
  spec?.params.forEach((p) => {
    params[p.key] = p.defaultValue
  })
  return {
    params,
    runState: 'idle',
    outputs: {},
    progress: 0,
  }
}

/** 生成节点实例标题（带序号） */
export function defaultNodeLabel(type: string, index: number): string {
  return `${NODE_SPECS[type]?.name ?? type} ${index}`
}
