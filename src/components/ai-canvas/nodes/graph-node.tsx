'use client'

/**
 * 通用画布节点：根据节点注册表渲染端口 / 参数 / 预览 / 运行状态
 */
import { memo, useCallback, useMemo, useRef, useState } from 'react'
import { Handle, Position, NodeToolbar, NodeResizer, type NodeProps } from '@xyflow/react'
import {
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
  Volume2,
  PackageOpen,
  CloudDownload,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  Ban,
  SquareDashed,
  History,
  FolderOpen,
  Link2,
  ListVideo,
  Anchor as AnchorIcon,
  Captions,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import {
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
import {
  SpecBadge,
  downloadText,
  downloadUrl,
  extOf,
  fanOutStoryboard,
  kindMeta,
  SpecIcon,
  outputItems,
  parseStoryboardShots,
  portHidden,
  portMultiple,
  visibleInputPorts,
  visibleOutputPorts,
  KIND_EXT,
} from './node-ui'


/* --------------------------------- 端口行 --------------------------------- */

function PortRow({
  port,
  kind,
  connected,
  side,
  count = 0,
}: {
  port: PortDef
  kind: 'target' | 'source'
  connected: boolean
  side: 'left' | 'right'
  /** 该端口当前连线数（multiple 端口展示） */
  count?: number
}) {
  const meta = kindMeta(port.kind)
  const multiple = portMultiple(port)
  const legacy = portHidden(port)
  return (
    <div className="relative flex h-6 items-center">
      {/* multiple 端口：双环叠点，示意可多线汇入 */}
      {multiple && (
        <span
          aria-hidden
          className={cn(
            'pointer-events-none absolute top-1/2 z-0 h-[18px] w-[18px] -translate-y-1/2 rounded-full border-2 border-dashed opacity-70',
            meta.ring,
            side === 'left' ? '-left-[25px]' : '-right-[25px]',
          )}
        />
      )}
      <Handle
        type={kind}
        position={side === 'left' ? Position.Left : Position.Right}
        id={port.id}
        className={cn(
          '!z-10 !h-[18px] !w-[18px] !cursor-crosshair !rounded-full !border-2 !border-zinc-950 shadow-[0_0_0_2px_rgba(255,255,255,0.25)] transition-transform hover:!scale-125',
          meta.dot,
          side === 'left' ? '!-left-[21px]' : '!-right-[21px]',
          !connected && 'opacity-90',
          legacy && 'opacity-50 saturate-50',
        )}
        title={
          (port.description ?? `${meta.label} · ${port.label}`) +
          (multiple ? '（可多线汇入）' : '') +
          (legacy ? '（旧端口，仅存量连线）' : '')
        }
      />
      <span
        className={cn(
          'pointer-events-none flex select-none items-center gap-1 text-[9px] leading-none',
          side === 'left' ? 'pl-0.5' : 'ml-auto pr-0.5',
          connected ? 'text-zinc-400' : 'text-zinc-600',
          legacy && 'italic text-zinc-600',
        )}
      >
        {port.label}
        {port.required === true && side === 'left' && <span className="text-rose-400/70">*</span>}
        {port.required !== true && side === 'left' && !multiple && (
          <span className="text-zinc-700">·可选</span>
        )}
        {multiple && (
          <span
            className={cn(
              'rounded px-1 py-px text-[8px] font-medium leading-none ring-1 ring-inset',
              meta.color,
              meta.ring,
            )}
            title="多线汇入端口：可连接多个上游，执行时收集为集合"
          >
            多{count > 0 ? ` · ${count}` : ''}
          </span>
        )}
        {legacy && <span className="text-[8px] text-zinc-700">旧</span>}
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

type MediaKind = 'image' | 'video' | 'audio'

function mediaKindOfFile(file: File): MediaKind | null {
  if (file.type.startsWith('image/')) return 'image'
  if (file.type.startsWith('video/')) return 'video'
  if (file.type.startsWith('audio/')) return 'audio'
  return null
}

function UploadZone({
  nodeId,
  kinds = ['image'],
  onUploaded,
  compact,
}: {
  nodeId: string
  /** 接受的媒体类型（旧图片上传仅 image；素材节点 image/video/audio） */
  kinds?: MediaKind[]
  /** 上传成功回调（素材节点同步 params）；缺省写 image 输出（存量图片上传） */
  onUploaded?: (kind: MediaKind, url: string, name: string) => void
  compact?: boolean
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const setNodeOutput = useCanvasStore((s) => s.setNodeOutput)
  const showToast = useCanvasStore((s) => s.showToast)

  const handleFile = useCallback(
    async (file: File) => {
      const kind = mediaKindOfFile(file)
      if (!kind || !kinds.includes(kind)) {
        showToast('error', `请选择${kinds.map((k) => kindMeta(k).label).join(' / ')}文件`)
        return
      }
      if (file.size > 80 * 1024 * 1024) {
        showToast('error', '文件过大（上限 80MB）')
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
        if (onUploaded) onUploaded(kind, String(j.url), file.name)
        else setNodeOutput(nodeId, 'image', { kind: 'image', url: j.url })
        showToast('success', `${kindMeta(kind).label}上传成功`)
      } catch (e) {
        showToast('error', e instanceof Error ? e.message : '上传失败')
      } finally {
        setUploading(false)
      }
    },
    [nodeId, kinds, onUploaded, setNodeOutput, showToast],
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
      className={cn(
        'flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-zinc-700 bg-zinc-900/50 transition hover:border-violet-500/50 hover:bg-violet-500/5',
        compact ? 'py-3' : 'py-6',
      )}
    >
      {uploading ? (
        <Loader2 className="h-4 w-4 animate-spin text-violet-300" />
      ) : (
        <UploadCloud className="h-4 w-4 text-zinc-500" />
      )}
      <span className="text-[10px] text-zinc-500">
        点击或拖拽{kinds.map((k) => kindMeta(k).label).join(' / ')}到此处
      </span>
      <input
        ref={inputRef}
        type="file"
        accept={kinds.map((k) => `${k}/*`).join(',')}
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


/* --------------------------- 通用输出预览（新节点） --------------------------- */

/** 多参考/批量/锚点集合缩略图网格（items，首项为代表） */
function ItemsGrid({ items, label }: { items: NodeOutput[]; label?: string }) {
  const imgs = items.filter((i) => i.url)
  if (imgs.length === 0) return null
  return (
    <div className="space-y-1">
      {label && <p className="text-[9px] text-zinc-500">{label} · {imgs.length} 项</p>}
      <div className="grid grid-cols-4 gap-1">
        {imgs.slice(0, 12).map((item, i) => (
          <a key={i} href={item.url} target="_blank" rel="noreferrer" nodrag="" className="relative block">
            {item.kind === 'video' ? (
              <video src={item.url} muted playsInline preload="metadata" className="aspect-square w-full rounded-md border border-zinc-700/60 object-cover" />
            ) : (
              <img src={item.url} alt={`参考 ${i + 1}`} className="aspect-square w-full rounded-md border border-zinc-700/60 object-cover" draggable={false} />
            )}
            {i === 0 && (
              <span className="absolute left-0.5 top-0.5 rounded bg-black/70 px-1 text-[8px] text-amber-200">代表</span>
            )}
          </a>
        ))}
      </div>
      {imgs.length > 12 && <p className="text-[9px] text-zinc-600">另有 {imgs.length - 12} 项未展开</p>}
    </div>
  )
}

/** SRT 字幕预览 + 下载/复制 */
function SrtPreview({ text, name }: { text: string; name: string }) {
  const showToast = useCanvasStore((s) => s.showToast)
  const cues = (text.match(/-->/g) ?? []).length
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5">
        <Captions className="h-3 w-3 text-cyan-300" />
        <span className="text-[9px] text-cyan-200/80">SRT 字幕{cues > 0 ? ` · ${cues} 条` : ''}</span>
        <span className="ml-auto flex items-center gap-0.5" nodrag="">
          <button
            onClick={() => {
              void navigator.clipboard.writeText(text)
                .then(() => showToast('success', 'SRT 已复制'))
                .catch(() => showToast('error', '复制失败，请手动选择文本'))
            }}
            className="rounded p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-cyan-200"
            title="复制 SRT 全文"
          >
            <Copy className="h-3 w-3" />
          </button>
          <button
            onClick={() => downloadText(text, `${name || 'subtitle'}.srt`, 'text/plain;charset=utf-8')}
            className="flex items-center gap-1 rounded-md border border-cyan-500/40 bg-cyan-500/10 px-2 py-1 text-[10px] font-medium text-cyan-200 transition hover:bg-cyan-500/20"
            title="下载 .srt 字幕文件"
          >
            <Download className="h-3 w-3" />
            下载 SRT
          </button>
        </span>
      </div>
      <pre className="nowheel max-h-28 overflow-y-auto whitespace-pre-wrap rounded-lg border border-cyan-500/20 bg-zinc-900/70 p-2 font-mono text-[9px] leading-relaxed text-cyan-100/80">
        {text}
      </pre>
    </div>
  )
}

/** 按 kind 渲染单个输出（image/video/audio/text/subtitle/mask + items 集合） */
function GenericOutput({ output, label }: { output: NodeOutput; label: string }) {
  const items = outputItems(output)
  return (
    <div className="space-y-1.5">
      {output.kind === 'image' || output.kind === 'mask' ? (
        output.url ? (
          <div className="space-y-1">
            <OutputImage url={output.url} className="max-h-44" downloadable />
            {output.kind === 'mask' && (
              <p className="text-[9px] text-pink-300/80">蒙版图（白色区域为重绘范围，依供应商约定）</p>
            )}
          </div>
        ) : null
      ) : output.kind === 'video' ? (
        output.url ? (
          <OutputVideo url={output.url} poster={output.meta?.poster ? String(output.meta.poster) : undefined} />
        ) : null
      ) : output.kind === 'audio' ? (
        output.url ? <OutputAudio url={output.url} compact /> : null
      ) : output.kind === 'subtitle' ? (
        output.text ? <SrtPreview text={output.text} name={label} /> : null
      ) : output.text ? (
        <p className="nowheel max-h-28 overflow-y-auto whitespace-pre-wrap rounded-lg border border-zinc-800 bg-zinc-900/60 p-2 text-[10px] leading-relaxed text-emerald-300/90">
          {output.text}
        </p>
      ) : null}
      {items.length > 1 && <ItemsGrid items={items} label={`${label}集合`} />}
    </div>
  )
}

function EmptyHint({ icon, text }: { icon: React.ReactNode; text: string }) {
  return (
    <div className="flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-zinc-800 px-2 py-4 text-center">
      {icon}
      <span className="text-[10px] leading-relaxed text-zinc-600">{text}</span>
    </div>
  )
}

function FailedBox({ error, children }: { error?: string; children?: React.ReactNode }) {
  return (
    <div className="space-y-1.5 rounded-lg border border-rose-500/30 bg-rose-500/5 p-2 text-[10px] leading-relaxed text-rose-300">
      <p>{error || '生成失败'}</p>
      {children}
    </div>
  )
}

function UrlApplyRow({
  initial,
  disabled,
  onApply,
}: {
  initial: string
  disabled?: boolean
  onApply: (url: string) => void
}) {
  const [value, setValue] = useState(initial)
  return (
    <div className="flex gap-1.5">
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && value.trim()) onApply(value.trim())
        }}
        placeholder="https://…/素材地址"
        disabled={disabled}
        spellCheck={false}
        className="nodrag min-w-0 flex-1 rounded-lg border border-zinc-700/70 bg-zinc-900/80 px-2.5 py-1.5 text-[11px] text-zinc-200 placeholder:text-zinc-600 outline-none focus:ring-1 focus:ring-sky-500/60"
      />
      <button
        disabled={disabled || !value.trim()}
        onClick={() => onApply(value.trim())}
        className="shrink-0 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-[11px] font-medium text-sky-200 transition hover:bg-sky-500/20 disabled:opacity-40"
      >
        引用
      </button>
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
  const updateNodeData = useCanvasStore((s) => s.updateNodeData)
  const setNodeOutput = useCanvasStore((s) => s.setNodeOutput)
  const setAssetsOpen = useCanvasStore((s) => s.setAssetsOpen)
  const showToast = useCanvasStore((s) => s.showToast)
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

  /* 图片上传节点（存量兼容，新建请用素材节点） */
  if (type === 'imageUpload') {
    const url = outputs.image?.url
    return (
      <div className="space-y-2">
        <p className="text-[9px] text-zinc-600">旧节点 · 新建请用「素材」节点（上传/素材库/URL）</p>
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


  /* 素材节点：上传 / 素材库 / URL 三来源，输出按 assetKind 激活 */
  if (type === 'material') {
    const source = String(params.source ?? 'upload')
    const kind = (['image', 'video', 'audio'].includes(String(params.assetKind))
      ? String(params.assetKind)
      : 'image') as MediaKind
    const url = String(params.assetUrl ?? '')
    const name = String(params.assetName ?? '')
    const applyAsset = (src: string, k: MediaKind, u: string, n: string) => {
      // M6：替换为不同类型素材前校验出边，冲突时拒绝并明示
      if (k !== kind) {
        const conflict = useCanvasStore
          .getState()
          .edges.filter((e) => e.source === id && (e.sourceHandle ?? '') !== k)
        if (conflict.length > 0) {
          showToast(
            'error',
            `素材已有 ${conflict.length} 条连线从「${kindMeta(kind).label}」端口连出，换成${kindMeta(k).label}会使连线失效：请先断开这些连线`,
          )
          return
        }
      }
      updateNodeData(id, {
        params: { ...params, source: src, assetKind: k, assetUrl: u, assetName: n },
        outputs: u ? { [k]: { kind: k, url: u, meta: { source: src } } } : {},
        runState: u ? 'success' : 'idle',
        stage: u ? '素材就绪' : undefined,
        progress: u ? 100 : 0,
        error: undefined,
      })
    }
    const guessKind = (u: string): MediaKind => {
      const ext = extOf(u, '')
      if (['mp4', 'webm', 'mov', 'm4v'].includes(ext)) return 'video'
      if (['wav', 'mp3', 'm4a', 'ogg', 'aac', 'flac'].includes(ext)) return 'audio'
      return kind
    }
    return (
      <div className="space-y-2">
        <div className="flex gap-1 rounded-lg border border-zinc-800 bg-zinc-900/60 p-1" nodrag="">
          {([
            { key: 'upload', label: '上传', icon: <UploadCloud className="h-3 w-3" /> },
            { key: 'library', label: '素材库', icon: <FolderOpen className="h-3 w-3" /> },
            { key: 'url', label: 'URL', icon: <Link2 className="h-3 w-3" /> },
          ]).map((t) => (
            <button
              key={t.key}
              disabled={disabled}
              onClick={() => updateNodeParam(id, 'source', t.key)}
              className={cn(
                'flex flex-1 items-center justify-center gap-1 rounded-md px-2 py-1 text-[10px] font-medium transition',
                source === t.key
                  ? 'bg-sky-500/15 text-sky-200 ring-1 ring-inset ring-sky-400/30'
                  : 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200',
              )}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
        </div>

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
          <EmptyHint icon={<PackageOpen className="h-4 w-4 shrink-0 text-zinc-700" />} text="尚未选择素材" />
        )}
        {name && (
          <p className="truncate text-[9px] text-zinc-500" title={name}>
            {kindMeta(kind).label} · {name}
          </p>
        )}

        {source === 'upload' && (
          <UploadZone
            nodeId={id}
            kinds={['image', 'video', 'audio']}
            compact={!!url}
            onUploaded={(k, u, n) => applyAsset('upload', k, u, n)}
          />
        )}
        {source === 'library' && (
          <button
            nodrag=""
            disabled={disabled}
            onClick={() => {
              // editor 监听：下一次素材库插入填入本节点而非新建
              window.dispatchEvent(new CustomEvent('ai-canvas:pick-asset-for', { detail: id }))
              setAssetsOpen(true)
            }}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 py-1.5 text-[11px] font-medium text-sky-200 transition hover:bg-sky-500/20"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            从素材库选择{url ? '（替换当前）' : ''}
          </button>
        )}
        {source === 'url' && (
          <div className="space-y-1.5" nodrag="">
            <div className="flex gap-1">
              {(['image', 'video', 'audio'] as MediaKind[]).map((k) => (
                <button
                  key={k}
                  disabled={disabled}
                  onClick={() => updateNodeParam(id, 'assetKind', k)}
                  className={cn(
                    'flex-1 rounded-md border px-2 py-1 text-[10px] transition',
                    kind === k
                      ? 'border-sky-500/50 bg-sky-500/15 text-sky-200'
                      : 'border-zinc-800 text-zinc-500 hover:text-zinc-300',
                  )}
                >
                  {kindMeta(k).label}
                </button>
              ))}
            </div>
            <UrlApplyRow
              initial={url}
              disabled={disabled}
              onApply={(u) => {
                if (/^blob:/i.test(u)) {
                  showToast('error', 'blob: 为浏览器临时地址，保存后失效且服务端无法读取：请用上传或 http(s) 地址')
                  return
                }
                if (!/^(https?:\/\/|data:)/i.test(u)) {
                  showToast('error', '请输入 http(s):// 开头的素材地址')
                  return
                }
                const k = guessKind(u)
                applyAsset('url', k, u, u.split('/').pop()?.split(/[?#]/)[0] || 'URL 素材')
                showToast('success', `已引用 URL ${kindMeta(k).label}素材`)
              }}
            />
            <p className="text-[9px] leading-relaxed text-zinc-600">
              类型按扩展名自动识别，可上方手动修正；跨域地址能否生成取决于供应商拉取能力。
            </p>
          </div>
        )}
      </div>
    )
  }

  /* 导出节点：直通预览 + 下载（参数 format/resolution/bitrate 由 spec 声明） */
  if (type === 'export') {
    const kinds = ['video', 'image', 'audio', 'subtitle'] as const
    const present = kinds
      .map((k) => ({ kind: k, output: outputs[k] ?? resolvedInputs[k] }))
      .filter((x) => x.output && (x.output.url || x.output.text))
    return (
      <div className="space-y-2">
        {spec!.params.map((f) => (
          <ParamControl key={f.key} field={f} value={params[f.key]} onChange={setParam(f.key)} disabled={disabled} />
        ))}
        {running ? (
          <RunningPlaceholder label="导出处理中" progress={data.progress ?? 0} stage={data.stage} />
        ) : present.length > 0 ? (
          present.map(({ kind, output }) => (
            <div key={kind} className="space-y-1.5">
              <GenericOutput output={output!} label={kindMeta(kind).label} />
              {output!.url && (
                <div className="flex gap-1.5" nodrag="">
                  <button
                    onClick={() =>
                      downloadUrl(
                        output!.url!,
                        `${String(data.label ?? 'export')}.${extOf(output!.url!, KIND_EXT[kind] ?? 'bin')}`,
                      )
                    }
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r from-amber-500 to-orange-500 py-1.5 text-[11px] font-semibold text-zinc-950 transition hover:from-amber-400 hover:to-orange-400"
                  >
                    <Download className="h-3.5 w-3.5" />
                    下载{kindMeta(kind).label}
                  </button>
                  <button
                    onClick={() => void exportUrlToDownload(output!.url!)}
                    className="flex items-center justify-center gap-1 rounded-lg border border-zinc-700 px-2.5 py-1.5 text-[10px] text-zinc-300 transition hover:border-sky-500/50 hover:text-sky-200"
                    title="导出到 download 归档目录"
                  >
                    <HardDriveDownload className="h-3.5 w-3.5" />
                    归档
                  </button>
                </div>
              )}
            </div>
          ))
        ) : data.runState === 'failed' ? (
          <FailedBox error={data.error} />
        ) : (
          <EmptyHint
            icon={<Download className="h-4 w-4 shrink-0 text-zinc-700" />}
            text="连接图像 / 视频 / 音频 / 字幕后在此预览并下载"
          />
        )}
        <p className="rounded-lg border border-amber-500/25 bg-amber-500/5 p-2 text-[9px] leading-relaxed text-amber-200/90">
          直通导出 · 不转码：格式/分辨率/码率仅记录在结果信息中，不改变文件；下载始终为上游原文件。需要改格式/分辨率请先用合成等节点处理。
        </p>
      </div>
    )
  }

  /* 图片/视频/音频预览节点（存量兼容） */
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
    const input: NodeOutput | undefined = resolvedInputs[kind] ?? outputs[kind]
    return (
      <div className="space-y-2">
        <p className="text-[9px] text-zinc-600">旧预览节点 · 新建请用「导出」节点预览与下载</p>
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

  /* 生成/处理类节点（通用：参数 + 类型专属提示 + 按输出端口预览） */
  const outPorts = spec!.outputs
  const hasAnyOutput = outPorts.some((o) => {
    const out = outputs[o.id]
    return out && (out.url || out.text || outputItems(out).length > 0)
  })
  const shots = type === 'storyboard' ? parseStoryboardShots(outputs.text?.text) : []
  const shotCount = Number(outputs.text?.meta?.shots ?? shots.length) || shots.length
  const anchorRefs =
    outputItems(outputs.image).length > 0
      ? outputItems(outputs.image)
      : outputItems(resolvedInputs.refs)
  const maskInput = resolvedInputs.mask

  return (
    <div className="space-y-2">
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

      {/* 类型专属说明（无供应商能力明示，不伪造） */}
      {type === 'subtitle' && String(params.mode ?? '') === 'asr' && (
        <p className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-2 text-[10px] leading-relaxed text-amber-200/90">
          ASR 识别需已配置支持语音识别的供应商；未配置时运行将明确报错，不会生成占位字幕。
        </p>
      )}
      {type === 'music' && (
        <p className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-2 text-[10px] leading-relaxed text-zinc-500">
          {String(params.mode ?? 'music') === 'sfx' ? '音效' : '配乐'}生成需已配置音乐供应商；未配置时运行将明确报错，不会生成占位音频。
        </p>
      )}
      {type === 'inpaint' && (
        <div className="space-y-1.5">
          {maskInput?.url ? (
            <div className="flex items-center gap-2 rounded-lg border border-pink-500/25 bg-pink-500/5 p-1.5">
              <img src={maskInput.url} alt="蒙版" className="h-10 w-14 rounded-md border border-zinc-700/60 object-cover" draggable={false} />
              <p className="text-[9px] leading-relaxed text-pink-200/80">
                已连接蒙版（mask）：白色区域为重绘范围（依供应商约定），提示词描述重绘内容。
              </p>
            </div>
          ) : (
            <p className="rounded-lg border border-pink-500/25 bg-pink-500/5 p-2 text-[10px] leading-relaxed text-pink-200/80">
              局部重绘需连接「蒙版（mask）」端口：把蒙版图（白=重绘区）连到 mask 输入，并用文本描述重绘内容。
            </p>
          )}
        </div>
      )}
      {type === 'anchor' && (
        <div className="space-y-1.5">
          {(!!params.anchorName || !!params.description) && (
            <p className="text-[10px] leading-relaxed text-zinc-400">
              {params.anchorName ? <span className="font-medium text-zinc-200">{String(params.anchorName)}</span> : null}
              {params.description ? <span className="text-zinc-500"> · {String(params.description)}</span> : null}
            </p>
          )}
          {anchorRefs.length > 0 ? (
            <ItemsGrid items={anchorRefs} label="锚点参考图（多参考，下游引用集合）" />
          ) : (
            <EmptyHint
              icon={<AnchorIcon className="h-4 w-4 shrink-0 text-zinc-700" />}
              text="连接多张参考图到 refs 端口锁定角色/场景锚点"
            />
          )}
        </div>
      )}
      {type === 'storyboard' && (
        <div className="space-y-1.5">
          {shots.length > 0 ? (
            <>
              <p className="flex items-center gap-1.5 text-[10px] text-zinc-400">
                <ListVideo className="h-3.5 w-3.5 text-amber-300" />
                已生成 {shotCount} 个镜头
              </p>
              <ol className="nowheel max-h-28 space-y-1 overflow-y-auto">
                {shots.slice(0, 8).map((shot, i) => (
                  <li key={i} className="rounded-md border border-zinc-800 bg-zinc-900/60 px-2 py-1 text-[9px] leading-relaxed text-zinc-400">
                    <span className="mr-1 font-medium text-amber-300/90">镜头{i + 1}</span>
                    {shot.title ? `${shot.title} · ` : ''}
                    {shot.prompt.length > 72 ? `${shot.prompt.slice(0, 72)}…` : shot.prompt}
                  </li>
                ))}
              </ol>
              {shots.length > 8 && (
                <p className="text-[9px] text-zinc-600">
                  另有 {shots.length - 8} 个镜头
                  {shots.length > 24
                    ? `；单次扇出上限 24 镜，超出 ${shots.length - 24} 镜不会扇出`
                    : '，扇出时一并生成'}
                </p>
              )}
            </>
          ) : (
            <p className="text-[10px] leading-relaxed text-zinc-600">
              运行后生成镜头 JSON，再扇出为每镜的文本 → 文生图 → 图生视频链。
            </p>
          )}
          <button
            nodrag=""
            disabled={disabled || shots.length === 0}
            onClick={() => fanOutStoryboard(id)}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 py-1.5 text-[11px] font-medium text-amber-200 transition hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-40"
            title={shots.length === 0 ? '先运行本节点生成镜头' : '每镜生成 文本 → 文生图 → 图生视频 节点链（可一次撤销）'}
          >
            <ListVideo className="h-3.5 w-3.5" />
            扇出镜头链{shots.length > 0 ? `（${Math.min(shots.length, 24)}/${shots.length} 镜）` : ''}
          </button>
        </div>
      )}

      {/* 输出预览：运行中 / 失败 / 已生成 / 未生成 */}
      {running ? (
        <RunningPlaceholder
          label={
            type === 'concat' ? '拼接中'
            : type === 'avMerge' ? '合成中'
            : type === 'tts' || type === 'music' ? '音频生成中'
            : type === 'subtitle' ? '字幕生成中'
            : '生成中'
          }
          progress={data.progress ?? 0}
          stage={data.stage}
        />
      ) : hasAnyOutput ? (
        outPorts.map((o) => {
          const out = outputs[o.id]
          if (!out || (!out.url && !out.text && outputItems(out).length === 0)) return null
          /* storyboard 文本已在上方镜头列表展示，避免 JSON 原文重复占位 */
          if (type === 'storyboard' && o.id === 'text') return null
          /* anchor 参考集合已在上方展示 */
          if (type === 'anchor' && o.id === 'image' && anchorRefs.length > 0 && !out.url) return null
          return <GenericOutput key={o.id} output={out} label={o.label} />
        })
      ) : data.runState === 'failed' ? (
        <FailedBox error={data.error}>
          {(type === 'textToVideo' || type === 'imageToVideo' || type === 'videoExtend') &&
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
        </FailedBox>
      ) : spec!.executable ? (
        <EmptyHint
          icon={<CircleDashed className="h-4 w-4 shrink-0 text-zinc-700" />}
          text={
            type === 'avMerge' ? '连接视频与配音后合成成片（浏览器合成）'
            : type === 'concat' ? '连接视频片段后拼接（浏览器合成，段数在参数中调整）'
            : type === 'batch' ? '填写每行一条提示词，批量扇出生成图片集合'
            : '尚未生成'
          }
        />
      ) : null}
    </div>
  )
}

/* ================================== 节点 ================================== */

export const GraphNode = memo(function GraphNode({ id, type, data, selected }: NodeProps) {
  const spec = NODE_SPECS[type ?? '']
  const accent = getAccent(spec?.accent)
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
  const inputCounts = useMemo(() => {
    const m = new Map<string, number>()
    edges.filter((e) => e.target === id).forEach((e) => {
      const h = e.targetHandle ?? ''
      m.set(h, (m.get(h) ?? 0) + 1)
    })
    return m
  }, [edges, id])
  const outputCounts = useMemo(() => {
    const m = new Map<string, number>()
    edges.filter((e) => e.source === id).forEach((e) => {
      const h = e.sourceHandle ?? ''
      m.set(h, (m.get(h) ?? 0) + 1)
    })
    return m
  }, [edges, id])

  const [editing, setEditing] = useState(false)
  const label = (data.label as string | undefined) ?? spec?.name ?? type ?? ''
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
  /* 端口可见性：hidden 旧端口无存量边不渲染；concat 按 segmentCount；
     material/asset 仅激活 assetKind 匹配输出（折叠/展开一致） */
  const visibleInputs = visibleInputPorts(type ?? '', spec, (data.params ?? {}) as Record<string, unknown>, connectedInputs)
  const visibleOutputs = visibleOutputPorts(type ?? '', spec, (data.params ?? {}) as Record<string, unknown>, connectedOutputs)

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
        visibleInputs.map((inp, i) => (
          <Handle
            key={inp.id}
            type="target"
            position={Position.Left}
            id={inp.id}
            className={cn(
              '!z-10 !h-[18px] !w-[18px] !cursor-crosshair !rounded-full !border-2 !border-zinc-950 shadow-[0_0_0_2px_rgba(255,255,255,0.25)] transition-transform hover:!scale-125',
              kindMeta(inp.kind).dot,
              !connectedInputs.has(inp.id) && 'opacity-90',
            )}
            style={{ top: `${((i + 1) / (visibleInputs.length + 1)) * 100}%` }}
            title={`${kindMeta(inp.kind).label} · ${inp.label}${portMultiple(inp) ? '（可多线汇入）' : ''}`}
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
              kindMeta(out.kind).dot,
              !connectedOutputs.has(out.id) && 'opacity-90',
            )}
            style={{ top: `${((i + 1) / (visibleOutputs.length + 1)) * 100}%` }}
            title={`${kindMeta(out.kind).label} · ${out.label}`}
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
          {runState === 'running' && !bypass ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <SpecIcon spec={spec} className="h-3.5 w-3.5" />}
        </span>
        {labelEditor}
        <SpecBadge spec={spec} />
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
          {visibleInputs.map((inp) => (
            <PortRow
              key={inp.id}
              port={inp}
              kind="target"
              connected={connectedInputs.has(inp.id)}
              side="left"
              count={inputCounts.get(inp.id) ?? 0}
            />
          ))}
          <NodeBody id={id} type={type ?? ''} data={data as unknown as CanvasNodeData} disabled={runState === 'running'} />
          {visibleOutputs.map((out) => (
            <PortRow
              key={out.id}
              port={out}
              kind="source"
              connected={connectedOutputs.has(out.id)}
              side="right"
              count={outputCounts.get(out.id) ?? 0}
            />
          ))}
        </div>
      )}

      {/* 底部状态栏 + 候选历史翻页选优（便签无状态栏；折叠时隐藏） */}
      {!collapsed && !isNote && (
        <div className="mt-auto flex items-center gap-1.5 border-t border-zinc-800/70 px-3 py-1.5">
          <span className={cn('min-w-0 truncate text-[9px]', runState === 'failed' ? 'text-rose-400' : 'text-zinc-600')}>
            {runState === 'failed'
              ? (data.error as string | undefined) || '执行失败'
              : bypass
                ? '已绕过 · 上游输出直通下游'
                : data.durationMs
                  ? `${(Number(data.durationMs) / 1000).toFixed(1)}s · ${spec.name}`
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
