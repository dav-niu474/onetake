'use client'

/**
 * 通用画布节点：根据节点注册表渲染端口 / 参数 / 预览 / 运行状态
 */
import { memo, useCallback, useMemo, useRef, useState } from 'react'
import { Handle, Position, NodeToolbar, NodeResizer, type NodeProps } from '@xyflow/react'
import {
  Type,
  ImagePlus,
  Sparkles,
  Palette,
  Wand2,
  Clapperboard,
  Film,
  Image as ImageIcon,
  MonitorPlay,
  Play,
  Copy,
  Trash2,
  Check,
  Loader2,
  AlertCircle,
  UploadCloud,
  Download,
  HardDriveDownload,
  CircleDashed,
  RotateCcw,
  AudioLines,
  Volume2,
  Merge,
  Layers,
  PackageOpen,
  CloudDownload,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  Ban,
  StickyNote,
  SquareDashed,
  History,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  DATA_KIND_META,
  NODE_SPECS,
  type CanvasNodeData,
  type NodeOutput,
  type PortDef,
} from '@/lib/ai-canvas/types'
import { useCanvasStore } from '@/lib/ai-canvas/store'
import { runNode, reclaimNodeTask, propagateOutputs } from '@/lib/ai-canvas/executor'
import { exportUrlToDownload } from '@/lib/ai-canvas/client-export'
import { getAccent } from './accents'
import { ParamControl } from './param-controls'

const ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  Type,
  ImagePlus,
  Sparkles,
  Palette,
  Wand2,
  Clapperboard,
  Film,
  Image: ImageIcon,
  MonitorPlay,
  AudioLines,
  Volume2,
  Merge,
  Layers,
  PackageOpen,
  StickyNote,
  SquareDashed,
}

/* --------------------------------- 端口行 --------------------------------- */

function PortRow({
  port,
  kind,
  connected,
  side,
}: {
  port: PortDef
  kind: 'target' | 'source'
  connected: boolean
  side: 'left' | 'right'
}) {
  const meta = DATA_KIND_META[port.kind]
  return (
    <div className="relative flex h-6 items-center">
      <Handle
        type={kind}
        position={side === 'left' ? Position.Left : Position.Right}
        id={port.id}
        className={cn(
          '!z-10 !h-[18px] !w-[18px] !cursor-crosshair !rounded-full !border-2 !border-zinc-950 shadow-[0_0_0_2px_rgba(255,255,255,0.25)] transition-transform hover:!scale-125',
          meta.dot,
          side === 'left' ? '!-left-[21px]' : '!-right-[21px]',
          !connected && 'opacity-90',
        )}
        title={port.description ?? `${meta.label} · ${port.label}`}
      />
      <span
        className={cn(
          'pointer-events-none select-none text-[9px] leading-none',
          side === 'left' ? 'pl-0.5' : 'ml-auto pr-0.5',
          connected ? 'text-zinc-400' : 'text-zinc-600',
        )}
      >
        {port.label}
        {port.required === true && side === 'left' && <span className="ml-0.5 text-rose-400/70">*</span>}
        {port.required !== true && side === 'left' && (
          <span className="ml-0.5 text-zinc-700">·可选</span>
        )}
      </span>
    </div>
  )
}

/* ------------------------------ 输出内容预览 ------------------------------ */

function OutputImage({ url, className, downloadable }: { url?: string; className?: string; downloadable?: boolean }) {
  if (!url) return null
  return (
    <div className={cn('group/img relative', className?.includes('h-') && 'h-full w-full')}>
      <img
        src={url}
        alt="生成结果"
        className={cn('w-full rounded-lg border border-zinc-700/60 object-cover', className)}
        draggable={false}
      />
      {downloadable && (
        <div
          nodrag=""
          className="absolute right-1.5 top-1.5 hidden items-center gap-0.5 rounded-md border border-zinc-700/60 bg-black/65 p-0.5 backdrop-blur transition group-hover/img:flex"
        >
          <a
            href={url}
            download
            className="rounded p-1 text-zinc-300 transition hover:bg-black/70 hover:text-white"
            title="浏览器下载"
          >
            <Download className="h-3 w-3" />
          </a>
          <button
            onClick={() => void exportUrlToDownload(url)}
            className="rounded p-1 text-zinc-300 transition hover:bg-sky-500/25 hover:text-sky-200"
            title="导出到 download 归档目录"
          >
            <HardDriveDownload className="h-3 w-3" />
          </button>
        </div>
      )}
    </div>
  )
}

function OutputVideo({ url, poster }: { url?: string; poster?: string }) {
  if (!url) return null
  return (
    <div className="group/video relative">
      <video
        src={url}
        poster={poster}
        controls
        playsInline
        className="w-full rounded-lg border border-zinc-700/60 bg-black"
      />
      <div
        nodrag=""
        className="absolute right-1.5 top-1.5 hidden items-center gap-0.5 rounded-md border border-zinc-700/60 bg-black/65 p-0.5 backdrop-blur transition group-hover/video:flex"
      >
        <a
          href={url}
          download
          className="rounded p-1 text-zinc-300 transition hover:bg-black/70 hover:text-white"
          title="浏览器下载"
        >
          <Download className="h-3 w-3" />
        </a>
        <button
          onClick={() => void exportUrlToDownload(url)}
          className="rounded p-1 text-zinc-300 transition hover:bg-sky-500/25 hover:text-sky-200"
          title="导出到 download 归档目录"
        >
          <HardDriveDownload className="h-3 w-3" />
        </button>
      </div>
    </div>
  )
}

function OutputAudio({ url, compact }: { url?: string; compact?: boolean }) {
  if (!url) return null
  return (
    <div
      nodrag=""
      className={cn(
        'relative rounded-lg border border-rose-500/25 bg-gradient-to-br from-rose-500/10 to-fuchsia-500/5 p-2',
        compact && 'p-1.5',
      )}
    >
      <div className="mb-1 flex items-center gap-1.5 px-0.5">
        <Volume2 className="h-3 w-3 text-rose-300" />
        <span className="text-[9px] text-rose-200/70">配音音频 · WAV</span>
        <div className="ml-auto flex items-center gap-0.5">
          <a
            href={url}
            download
            className="rounded p-0.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-rose-300"
            title="浏览器下载"
          >
            <Download className="h-3 w-3" />
          </a>
          <button
            onClick={() => void exportUrlToDownload(url)}
            className="rounded p-0.5 text-zinc-400 transition hover:bg-sky-500/20 hover:text-sky-300"
            title="导出到 download 归档目录"
          >
            <HardDriveDownload className="h-3 w-3" />
          </button>
        </div>
      </div>
      <audio src={url} controls className="h-8 w-full" />
    </div>
  )
}

function RunningPlaceholder({ label, progress, stage }: { label: string; progress: number; stage?: string }) {
  return (
    <div className="relative overflow-hidden rounded-lg border border-amber-500/25 bg-amber-500/5 p-3">
      <div className="flex items-center gap-2">
        <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-300" />
        <span className="text-[10px] text-amber-200/90">{stage || label}</span>
        <span className="ml-auto text-[10px] font-mono text-amber-300/80">{progress}%</span>
      </div>
      <div className="mt-2 h-1 overflow-hidden rounded-full bg-zinc-800">
        <div
          className="h-full rounded-full bg-gradient-to-r from-amber-400 to-orange-400 transition-all duration-500"
          style={{ width: `${Math.min(100, Math.max(3, progress))}%` }}
        />
      </div>
    </div>
  )
}

/* --------------------------------- 上传区 --------------------------------- */

function UploadZone({ nodeId }: { nodeId: string }) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const setNodeOutput = useCanvasStore((s) => s.setNodeOutput)
  const showToast = useCanvasStore((s) => s.showToast)

  const handleFile = useCallback(
    async (file: File) => {
      if (!file.type.startsWith('image/')) {
        showToast('error', '请选择图片文件')
        return
      }
      setUploading(true)
      try {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result))
          reader.onerror = () => reject(new Error('读取失败'))
          reader.readAsDataURL(file)
        })
        const res = await fetch('/api/uploads', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dataUrl }),
        })
        const j = await res.json()
        if (!res.ok) throw new Error(j.error || '上传失败')
        setNodeOutput(nodeId, 'image', { kind: 'image', url: j.url })
        showToast('success', '图片上传成功')
      } catch (e) {
        showToast('error', e instanceof Error ? e.message : '上传失败')
      } finally {
        setUploading(false)
      }
    },
    [nodeId, setNodeOutput, showToast],
  )

  return (
    <div
      nodrag=""
      onDragOver={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      onDrop={(e) => {
        e.preventDefault()
        // 不冒泡到画布 wrapper：否则同一文件还会再建一个素材节点
        e.stopPropagation()
        const f = e.dataTransfer.files?.[0]
        if (f) void handleFile(f)
      }}
      onClick={() => inputRef.current?.click()}
      className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-zinc-700 bg-zinc-900/50 py-6 transition hover:border-violet-500/50 hover:bg-violet-500/5"
    >
      {uploading ? (
        <Loader2 className="h-4 w-4 animate-spin text-violet-300" />
      ) : (
        <UploadCloud className="h-4 w-4 text-zinc-500" />
      )}
      <span className="text-[10px] text-zinc-500">点击或拖拽图片到此处</span>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) void handleFile(f)
          e.target.value = ''
        }}
      />
    </div>
  )
}

/* --------------------------------- 节点主体 --------------------------------- */

function NodeBody({
  id,
  type,
  data,
  disabled,
}: {
  id: string
  type: string
  data: CanvasNodeData
  disabled: boolean
}) {
  const updateNodeParam = useCanvasStore((s) => s.updateNodeParam)
  const spec = NODE_SPECS[type]
  const params = data.params ?? {}
  const outputs = data.outputs ?? {}
  const resolvedInputs = data.inputs ?? {}
  const running = data.runState === 'running'

  const setParam = (key: string) => (v: unknown) => updateNodeParam(id, key, v)

  /* 便签节点：自由文本，无端口不可执行，节点内直接编辑 */
  if (type === 'note') {
    return (
      <textarea
        value={String(params.text ?? '')}
        onChange={(e) => updateNodeParam(id, 'text', e.target.value)}
        placeholder="写点想法、参数备忘、镜头说明…"
        disabled={disabled}
        className="nodrag nowheel min-h-[84px] w-full flex-1 resize-none rounded-lg border border-amber-500/20 bg-amber-500/[0.06] px-2.5 py-2 text-[11px] leading-relaxed text-amber-100/90 outline-none transition placeholder:text-amber-200/30 focus:border-amber-400/50"
      />
    )
  }

  /* 提示词节点 */
  if (type === 'prompt') {
    return (
      <div className="space-y-2">
        <ParamControl
          field={spec!.params[0]}
          value={params.text ?? ''}
          onChange={setParam('text')}
          disabled={disabled}
        />
      </div>
    )
  }

  /* 图片上传节点 */
  if (type === 'imageUpload') {
    const url = outputs.image?.url
    return (
      <div className="space-y-2">
        {url ? (
          <div className="space-y-2">
            <OutputImage url={url} className="max-h-36" downloadable />
            <UploadZone nodeId={id} />
          </div>
        ) : (
          <UploadZone nodeId={id} />
        )}
      </div>
    )
  }

  /* 素材引用节点 */
  if (type === 'asset') {
    const kind = String(params.assetKind ?? 'image')
    const url = String(params.assetUrl ?? '')
    const name = String(params.assetName ?? '')
    return (
      <div className="space-y-2">
        {url ? (
          kind === 'image' ? (
            <a href={url} target="_blank" rel="noreferrer" nodrag="">
              <OutputImage url={url} className="max-h-40" downloadable />
            </a>
          ) : kind === 'video' ? (
            <OutputVideo url={url} />
          ) : (
            <OutputAudio url={url} compact />
          )
        ) : (
          <div className="flex flex-col items-center gap-1.5 rounded-lg border border-dashed border-zinc-800 py-6">
            <PackageOpen className="h-5 w-5 text-zinc-700" />
            <span className="text-[10px] text-zinc-600">从素材库插入素材</span>
          </div>
        )}
        {name && (
          <p className="truncate text-[9px] text-zinc-500" title={name}>
            {name}
          </p>
        )}
      </div>
    )
  }

  /* 图片/视频/音频预览节点 */
  if (
    type === 'imagePreview' ||
    type === 'videoPreview' ||
    type === 'audioPreview'
  ) {
    const kind =
      type === 'imagePreview'
        ? 'image'
        : type === 'videoPreview'
          ? 'video'
          : 'audio'
    const input: NodeOutput | undefined = resolvedInputs[kind]
    return (
      <div className="space-y-2">
        {input?.url ? (
          kind === 'image' ? (
            <a href={input.url} target="_blank" rel="noreferrer" nodrag="">
              <OutputImage url={input.url} className="max-h-52" downloadable />
            </a>
          ) : kind === 'video' ? (
            <OutputVideo
              url={input.url}
              poster={input.meta?.poster ? String(input.meta.poster) : undefined}
            />
          ) : (
            <OutputAudio url={input.url} />
          )
        ) : (
          <div className="flex flex-col items-center gap-1.5 rounded-lg border border-dashed border-zinc-800 py-8">
            {kind === 'image' ? (
              <ImageIcon className="h-5 w-5 text-zinc-700" />
            ) : kind === 'video' ? (
              <MonitorPlay className="h-5 w-5 text-zinc-700" />
            ) : (
              <Volume2 className="h-5 w-5 text-zinc-700" />
            )}
            <span className="text-[10px] text-zinc-600">
              连接上游后自动展示{kind === 'image' ? '图像' : kind === 'video' ? '视频' : '音频'}
            </span>
          </div>
        )}
      </div>
    )
  }

  /* 生成类节点 */
  return (
    <div className="space-y-2">
      {/* 通用渲染所有文本类参数（prompt / fallbackText / …） */}
      {spec!.params
        .filter((p) => p.type === 'textarea' || p.type === 'text')
        .map((f) => (
          <ParamControl key={f.key} field={f} value={params[f.key]} onChange={setParam(f.key)} disabled={disabled} />
        ))}
      {spec!.params
        .filter((p) => p.type === 'select' || p.type === 'switch' || p.type === 'slider')
        .map((f) => (
          <ParamControl key={f.key} field={f} value={params[f.key]} onChange={setParam(f.key)} disabled={disabled} />
        ))}

      {type === 'enhancer' && (
        <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-2">
          {outputs.text?.text ? (
            <p className="max-h-24 overflow-y-auto text-[10px] leading-relaxed text-emerald-300/90 nowheel">
              {outputs.text.text}
            </p>
          ) : (
            <p className="text-[10px] text-zinc-600">运行后此处展示优化后的提示词</p>
          )}
        </div>
      )}

      {(type === 'imageGen' || type === 'imageEdit') && (
        <>
          {running ? (
            <RunningPlaceholder label="生成中" progress={data.progress ?? 0} stage={data.stage} />
          ) : outputs.image?.url ? (
            <OutputImage url={outputs.image.url} className="max-h-44" downloadable />
          ) : data.runState === 'failed' ? (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/5 p-2 text-[10px] text-rose-300">
              {data.error || '生成失败'}
            </div>
          ) : (
            <div className="flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-zinc-800 py-5">
              <CircleDashed className="h-4 w-4 text-zinc-700" />
              <span className="text-[10px] text-zinc-600">尚未生成</span>
            </div>
          )}
        </>
      )}

      {(type === 'textToVideo' || type === 'imageToVideo' || type === 'avMerge' || type === 'concat') && (
        <>
          {running ? (
            <RunningPlaceholder
              label={type === 'concat' ? '拼接中' : type === 'avMerge' ? '合成中' : '视频生成中'}
              progress={data.progress ?? 0}
              stage={data.stage}
            />
          ) : outputs.video?.url ? (
            <OutputVideo
              url={outputs.video.url}
              poster={outputs.video.meta?.poster ? String(outputs.video.meta.poster) : undefined}
            />
          ) : data.runState === 'failed' ? (
            <div className="space-y-1.5 rounded-lg border border-rose-500/30 bg-rose-500/5 p-2 text-[10px] text-rose-300">
              <p>{data.error || '生成失败'}</p>
              {(type === 'textToVideo' || type === 'imageToVideo') &&
                /超时|找回/.test(data.error ?? '') && (
                  <button
                    nodrag=""
                    onClick={() => void reclaimNodeTask(id)}
                    className="flex w-full items-center justify-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[10px] font-medium text-amber-300 transition hover:bg-amber-500/20"
                    title="查询云端任务状态，成功则把成片回填到本节点"
                  >
                    <CloudDownload className="h-3 w-3" />
                    找回云端任务
                  </button>
                )}
            </div>
          ) : (
            <div className="flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-zinc-800 py-5">
              <Film className="h-4 w-4 text-zinc-700" />
              <span className="text-[10px] text-zinc-600">
                {type === 'avMerge'
                  ? '尚未合成成片'
                  : type === 'concat'
                    ? '连接视频片段后拼接'
                    : '尚未生成视频'}
              </span>
            </div>
          )}
        </>
      )}

      {type === 'tts' && (
        <>
          {running ? (
            <RunningPlaceholder label="语音合成中" progress={data.progress ?? 0} stage={data.stage} />
          ) : outputs.audio?.url ? (
            <OutputAudio url={outputs.audio.url} compact />
          ) : data.runState === 'failed' ? (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/5 p-2 text-[10px] text-rose-300">
              {data.error || '合成失败'}
            </div>
          ) : (
            <div className="flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-zinc-800 py-4">
              <AudioLines className="h-4 w-4 text-zinc-700" />
              <span className="text-[10px] text-zinc-600">尚未合成配音</span>
            </div>
          )}
        </>
      )}
    </div>
  )
}

/* ================================== 节点 ================================== */

export const GraphNode = memo(function GraphNode({ id, type, data, selected }: NodeProps) {
  const spec = NODE_SPECS[type ?? '']
  const accent = getAccent(spec?.accent)
  const Icon = ICONS[spec?.icon ?? ''] ?? CircleDashed
  const updateNodeData = useCanvasStore((s) => s.updateNodeData)
  const removeNode = useCanvasStore((s) => s.removeNode)
  const duplicateNode = useCanvasStore((s) => s.duplicateNode)
  const commit = useCanvasStore((s) => s.commit)
  const selectOutputVersion = useCanvasStore((s) => s.selectOutputVersion)
  const edges = useCanvasStore((s) => s.edges)
  /* 缩放拖拽中的瞬态尺寸（落定后写入 data.width/height 持久化） */
  const [resizeSize, setResizeSize] = useState<{ w: number; h: number } | null>(null)

  /* 基于连线实时计算端口连接状态（连线后立即点亮） */
  const connectedInputs = useMemo(
    () => new Set(edges.filter((e) => e.target === id).map((e) => e.targetHandle ?? '')),
    [edges, id],
  )
  const connectedOutputs = useMemo(
    () => new Set(edges.filter((e) => e.source === id).map((e) => e.sourceHandle ?? '')),
    [edges, id],
  )

  const [editing, setEditing] = useState(false)
  const label = data.label ?? spec?.name ?? type
  const runState = data.runState ?? 'idle'

  if (!spec) {
    return (
      <div className="rounded-xl border border-rose-500/40 bg-zinc-900 px-4 py-3 text-xs text-rose-300">
        未知节点类型：{type}
      </div>
    )
  }

  const statusDot =
    runState === 'running'
      ? 'bg-amber-400 animate-pulse'
      : runState === 'success'
        ? 'bg-emerald-400'
        : runState === 'failed'
          ? 'bg-rose-400'
          : runState === 'queued'
            ? 'bg-sky-300 animate-pulse'
            : runState === 'skipped'
              ? 'bg-zinc-600'
              : 'bg-zinc-600/50'

  const borderTone =
    runState === 'running'
      ? 'border-amber-500/50 shadow-[0_0_36px_-10px_rgba(245,158,11,0.45)]'
      : runState === 'failed'
        ? 'border-rose-500/50'
        : selected
          ? 'border-zinc-400/40 shadow-[0_0_36px_-12px_rgba(255,255,255,0.25)]'
          : 'border-zinc-700/80 hover:border-zinc-600'

  /* ---- 无限画布：尺寸 / 折叠 / bypass / 候选历史（存量无字段回退默认） ---- */
  const d = data as unknown as CanvasNodeData
  const isNote = type === 'note'
  const isSection = type === 'section'
  const collapsed = !!d.collapsed && !isSection
  const bypass = !!d.bypass
  // bypass 仅对「同 kind 直通」节点有意义（enhancer/imageEdit/avMerge/concat：
  // 存在与输出同 kind 的输入可直通）；文生图/TTS 等无同 kind 输入，绕过只会断流，
  // 不开放按钮。存量已误开 bypass 的节点仍显示按钮以便取消。
  const canBypass =
    spec.executable &&
    spec.outputs.some((o) => spec.inputs.some((i) => i.kind === o.kind))
  const effWidth = resizeSize?.w ?? d.width ?? spec.width ?? 300
  const effHeight = resizeSize?.h ?? d.height ?? spec.height
  const history = d.outputHistory ?? []
  const historyIndex =
    history.length > 0
      ? Math.min(Math.max(0, d.outputHistoryIndex ?? history.length - 1), history.length - 1)
      : 0

  const toggleCollapsed = () => {
    commit()
    updateNodeData(id, { collapsed: !collapsed })
  }
  const toggleBypass = () => {
    commit()
    updateNodeData(id, { bypass: !bypass })
    // 切换后立即按新语义传播（直通上游 / 恢复本节点输出）给下游预览
    propagateOutputs(id)
  }
  const stepHistory = (delta: number) => {
    selectOutputVersion(id, historyIndex + delta)
    propagateOutputs(id)
  }
  /* 素材引用仅激活与 assetKind 匹配的输出端口（折叠/展开一致） */
  const visibleOutputs =
    type === 'asset'
      ? spec.outputs.filter((o) => o.id === String(data.params?.assetKind ?? 'image'))
      : spec.outputs

  const resizer = (
    <NodeResizer
      isVisible={!!selected && !collapsed}
      minWidth={isSection ? 320 : 200}
      minHeight={isSection ? 220 : isNote ? 110 : 90}
      lineClassName="!border-sky-400/50 pointer-events-auto"
      handleClassName="!h-2.5 !w-2.5 !rounded-[3px] !border-sky-300 !bg-zinc-900 pointer-events-auto"
      onResizeStart={() => commit()}
      onResize={(_, p) => setResizeSize({ w: p.width, h: p.height })}
      onResizeEnd={(_, p) => {
        updateNodeData(id, { width: Math.round(p.width), height: Math.round(p.height) })
        setResizeSize(null)
      }}
    />
  )

  const toolbar = (
    <NodeToolbar isVisible={selected} position={Position.Top} offset={8}>
      <div className="flex items-center gap-0.5 rounded-lg border border-zinc-700 bg-zinc-900/95 p-0.5 shadow-xl">
        {spec.executable && !bypass && (
          <button
            className="nodrag rounded-md p-1.5 text-amber-300 transition hover:bg-amber-500/15"
            title="仅运行此节点"
            onClick={() => void runNode(id)}
          >
            <Play className="h-3.5 w-3.5" />
          </button>
        )}
        {(canBypass || bypass) && (
          <button
            className={cn(
              'nodrag rounded-md p-1.5 transition',
              bypass
                ? 'bg-amber-500/25 text-amber-200'
                : 'text-zinc-300 hover:bg-amber-500/15 hover:text-amber-200',
            )}
            title={bypass ? '取消绕过（恢复本节点生成）' : '绕过此节点（上游输出直通下游）'}
            onClick={toggleBypass}
          >
            <Ban className="h-3.5 w-3.5" />
          </button>
        )}
        <button
          className="nodrag rounded-md p-1.5 text-zinc-300 transition hover:bg-zinc-700/60"
          title="复制节点"
          onClick={() => duplicateNode(id)}
        >
          <Copy className="h-3.5 w-3.5" />
        </button>
        <button
          className="nodrag rounded-md p-1.5 text-rose-300 transition hover:bg-rose-500/15"
          title="删除节点"
          onClick={() => removeNode(id)}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </NodeToolbar>
  )

  const labelEditor = editing ? (
    <input
      autoFocus
      defaultValue={label}
      onBlur={(e) => {
        updateNodeData(id, { label: e.target.value.trim() || spec.name })
        setEditing(false)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        if (e.key === 'Escape') setEditing(false)
      }}
      className="nodrag w-full rounded border border-zinc-600 bg-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-100 outline-none"
    />
  ) : (
    <button
      onDoubleClick={() => setEditing(true)}
      className="nodrag truncate text-left text-[11px] font-semibold text-zinc-100"
      title="双击重命名"
    >
      {label}
    </button>
  )

  /* 画框 Section：置底大框，框体不拦截选区/平移，仅标题条可拖拽选中 */
  if (isSection) {
    return (
      <div
        className={cn(
          'pointer-events-none relative rounded-2xl border-2 border-dashed transition-colors',
          selected ? 'border-sky-400/70 bg-sky-500/[0.04]' : 'border-zinc-600/60 bg-zinc-500/[0.03]',
        )}
        style={{ width: effWidth, height: effHeight ?? 320 }}
      >
        {resizer}
        {toolbar}
        <div className="pointer-events-auto absolute left-0 top-0 flex min-w-[160px] max-w-full cursor-grab items-center gap-2 rounded-br-xl rounded-tl-2xl border-b border-r border-zinc-700/70 bg-zinc-900 px-3.5 py-2 shadow-lg active:cursor-grabbing [&_button]:!text-[13px] [&_input]:!text-[13px]">
          <SquareDashed className="h-4 w-4 shrink-0 text-sky-300" />
          {labelEditor}
        </div>
      </div>
    )
  }

  return (
    <div
      className={cn(
        'relative flex flex-col rounded-xl border backdrop-blur transition-all duration-200',
        'shadow-[0_8px_32px_-12px_rgba(0,0,0,0.8)]',
        isNote ? 'border-amber-500/40 bg-[#241b0c]/95' : 'bg-zinc-900/95',
        borderTone,
        bypass && 'border-dashed !border-amber-400/60',
      )}
      style={{
        width: effWidth,
        // note 精确高；普通节点缩放高作为最小高（内容更高时自然撑开，不裁切）
        ...(collapsed
          ? {}
          : isNote
            ? { height: effHeight ?? 170 }
            : effHeight
              ? { minHeight: effHeight }
              : {}),
      }}
    >
      {resizer}
      {toolbar}
      {/* 折叠时端口收至标题行两侧，仍可连线/保持已有连线锚点 */}
      {collapsed &&
        spec.inputs.map((inp, i) => (
          <Handle
            key={inp.id}
            type="target"
            position={Position.Left}
            id={inp.id}
            className={cn(
              '!z-10 !h-[18px] !w-[18px] !cursor-crosshair !rounded-full !border-2 !border-zinc-950 shadow-[0_0_0_2px_rgba(255,255,255,0.25)] transition-transform hover:!scale-125',
              DATA_KIND_META[inp.kind].dot,
              !connectedInputs.has(inp.id) && 'opacity-90',
            )}
            style={{ top: `${((i + 1) / (spec.inputs.length + 1)) * 100}%` }}
            title={`${DATA_KIND_META[inp.kind].label} · ${inp.label}`}
          />
        ))}
      {collapsed &&
        visibleOutputs.map((out, i) => (
          <Handle
            key={out.id}
            type="source"
            position={Position.Right}
            id={out.id}
            className={cn(
              '!z-10 !h-[18px] !w-[18px] !cursor-crosshair !rounded-full !border-2 !border-zinc-950 shadow-[0_0_0_2px_rgba(255,255,255,0.25)] transition-transform hover:!scale-125',
              DATA_KIND_META[out.kind].dot,
              !connectedOutputs.has(out.id) && 'opacity-90',
            )}
            style={{ top: `${((i + 1) / (visibleOutputs.length + 1)) * 100}%` }}
            title={`${DATA_KIND_META[out.kind].label} · ${out.label}`}
          />
        ))}

      {/* 头部（折叠时即整节点） */}
      <div
        className={cn(
          'flex items-center gap-2 bg-gradient-to-r px-3 py-2',
          collapsed ? 'rounded-xl' : 'rounded-t-xl border-b border-zinc-800',
          accent.gradient,
        )}
      >
        <button
          className="nodrag -ml-1 rounded p-0.5 text-zinc-500 transition hover:bg-zinc-700/50 hover:text-zinc-200"
          title={collapsed ? '展开节点' : '折叠节点（只留标题行）'}
          onClick={toggleCollapsed}
        >
          {collapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
        <span className={cn('flex h-6 w-6 shrink-0 items-center justify-center rounded-md', accent.chipBg, accent.text)}>
          {runState === 'running' && !bypass ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Icon className="h-3.5 w-3.5" />}
        </span>
        {labelEditor}
        {bypass && (
          <span
            className="flex shrink-0 items-center gap-0.5 rounded bg-amber-500/20 px-1.5 py-0.5 text-[9px] font-semibold text-amber-200"
            title="已绕过：执行时跳过本节点，上游输出直通下游"
          >
            <Ban className="h-2.5 w-2.5" />
            绕过
          </span>
        )}
        {history.length > 1 && (
          <span
            className="flex shrink-0 items-center gap-0.5 rounded bg-zinc-700/60 px-1.5 py-0.5 text-[9px] font-medium text-zinc-300"
            title={`共 ${history.length} 个候选版本，当前第 ${historyIndex + 1} 个（底部翻页选优）`}
          >
            <History className="h-2.5 w-2.5" />
            {history.length}
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {spec.executable && !bypass && runState !== 'running' && (
            <button
              nodrag=""
              className="rounded-md p-1 text-zinc-500 transition hover:bg-zinc-700/50 hover:text-amber-300"
              title={runState === 'failed' ? '重试此节点' : '仅运行此节点'}
              onClick={() => void runNode(id)}
            >
              {runState === 'failed' ? <RotateCcw className="h-3 w-3" /> : <Play className="h-3 w-3" />}
            </button>
          )}
          {runState === 'success' && <Check className="h-3.5 w-3.5 text-emerald-400" />}
          {runState === 'failed' && <AlertCircle className="h-3.5 w-3.5 text-rose-400" />}
          <span className={cn('h-1.5 w-1.5 rounded-full', statusDot)} />
        </div>
      </div>

      {/* 内容（折叠时不渲染，端口已收至标题行两侧） */}
      {!collapsed && (
        <div
          className={cn(
            'space-y-1.5 px-3 py-2.5',
            isNote && 'flex min-h-0 flex-1 flex-col',
            bypass && 'opacity-50 saturate-50',
          )}
        >
          {spec.inputs.map((inp) => (
            <PortRow key={inp.id} port={inp} kind="target" connected={connectedInputs.has(inp.id)} side="left" />
          ))}
          <NodeBody id={id} type={type ?? ''} data={data} disabled={runState === 'running'} />
          {visibleOutputs.map((out) => (
            <PortRow key={out.id} port={out} kind="source" connected={connectedOutputs.has(out.id)} side="right" />
          ))}
        </div>
      )}

      {/* 底部状态栏 + 候选历史翻页选优（便签无状态栏；折叠时隐藏） */}
      {!collapsed && !isNote && (
        <div className="mt-auto flex items-center gap-1.5 border-t border-zinc-800/70 px-3 py-1.5">
          <span className={cn('min-w-0 truncate text-[9px]', runState === 'failed' ? 'text-rose-400' : 'text-zinc-600')}>
            {runState === 'failed'
              ? data.error || '执行失败'
              : bypass
                ? '已绕过 · 上游输出直通下游'
                : data.durationMs
                  ? `${(data.durationMs / 1000).toFixed(1)}s · ${spec.name}`
                  : spec.description.length > 22
                    ? spec.description.slice(0, 22) + '…'
                    : spec.description}
          </span>
          {history.length > 1 && (
            <div className="nodrag ml-auto flex shrink-0 items-center gap-0.5" title="候选版本选优：下游引用当前选中版">
              <button
                className="rounded p-0.5 text-zinc-400 transition hover:bg-zinc-700/60 hover:text-zinc-100 disabled:opacity-30"
                disabled={historyIndex <= 0}
                onClick={() => stepHistory(-1)}
                title="上一个候选"
              >
                <ChevronLeft className="h-3 w-3" />
              </button>
              <span className="text-[9px] tabular-nums text-zinc-400">
                候选 {historyIndex + 1}/{history.length}
              </span>
              <button
                className="rounded p-0.5 text-zinc-400 transition hover:bg-zinc-700/60 hover:text-zinc-100 disabled:opacity-30"
                disabled={historyIndex >= history.length - 1}
                onClick={() => stepHistory(1)}
                title="下一个候选"
              >
                <ChevronRight className="h-3 w-3" />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
})
