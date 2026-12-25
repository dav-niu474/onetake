'use client'

/**
 * 右侧 Inspector 属性面板：选中单个节点时展示
 * 大屏参数编辑 / 端口连接状态 / 输出详情 / 运行信息 / 快捷操作
 * 桌面端 → 右侧悬浮面板；移动端（<md）→ 底部抽屉
 */
import { useMemo } from 'react'
import {
  X,
  Play,
  Copy,
  Trash2,
  Loader2,
  Check,
  AlertCircle,
  Download,
  CircleDashed,
  PlugZap,
  Info,
  RefreshCw,
  CloudDownload,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  NODE_SPECS,
  RUN_STATE_META,
  type CanvasNodeData,
  type NodeOutput,
} from '@/lib/ai-canvas/types'
import { useCanvasStore } from '@/lib/ai-canvas/store'
import { runNode, reclaimNodeTask } from '@/lib/ai-canvas/executor'
import { getAccent } from './nodes/accents'
import { ParamControl } from './nodes/param-controls'
import { ProParamsPanel } from './pro-params-panel'
import { PRO_PARAM_NODE_TYPES } from '@/lib/ai-canvas/pro-params'
import { useIsMobile } from '@/hooks/use-mobile'
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer'
import { Sparkles, FolderOpen, ListVideo, Captions, PackageOpen, Anchor as AnchorIcon } from 'lucide-react'
import {
  KIND_EXT,
  SpecBadge,
  categoryLabel,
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
} from './nodes/node-ui'

/* ---------------- 素材引用节点：类型切换时的地址后缀校验 ---------------- */

const EXT_BY_KIND: Record<string, string[]> = {
  image: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'],
  video: ['mp4', 'webm', 'mov', 'm4v'],
  audio: ['wav', 'mp3', 'm4a', 'ogg', 'aac', 'flac'],
}

function kindOfUrl(url: string): string | null {
  const m = url.split('?')[0].toLowerCase().match(/\.([a-z0-9]+)$/)
  if (!m) return null
  for (const [kind, exts] of Object.entries(EXT_BY_KIND)) {
    if (exts.includes(m[1])) return kind
  }
  return null
}

function Section({
  title,
  icon,
  children,
  defaultOpen = true,
}: {
  title: string
  icon: React.ReactNode
  children: React.ReactNode
  defaultOpen?: boolean
}) {
  return (
    <details open={defaultOpen} className="group border-b border-zinc-800/70">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3.5 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500 transition hover:text-zinc-300 [&::-webkit-details-marker]:hidden">
        {icon}
        {title}
        <svg
          viewBox="0 0 24 24"
          className="ml-auto h-3 w-3 text-zinc-600 transition-transform group-open:rotate-180"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </summary>
      <div className="space-y-3 px-3.5 pb-3.5">{children}</div>
    </details>
  )
}

function OutputPreview({ output }: { output: NodeOutput }) {
  const meta = kindMeta(output.kind)
  if (output.kind === 'image' && output.url) {
    return (
      <a href={output.url} target="_blank" rel="noreferrer" className="block">
        <img
          src={output.url}
          alt="输出图像"
          className="w-full rounded-lg border border-zinc-700/60 object-cover"
        />
      </a>
    )
  }
  if (output.kind === 'video' && output.url) {
    return <video src={output.url} controls playsInline className="w-full rounded-lg border border-zinc-700/60 bg-black" />
  }
  if (output.kind === 'audio' && output.url) {
    return (
      <div className="rounded-lg border border-rose-500/25 bg-rose-500/5 p-2">
        <audio src={output.url} controls className="h-8 w-full" />
        <a
          href={output.url}
          download
          className="mt-1 flex items-center gap-1 text-[9px] text-zinc-400 transition hover:text-rose-300"
        >
          <Download className="h-2.5 w-2.5" />
          下载音频
        </a>
      </div>
    )
  }
  if (output.kind === 'subtitle' && output.text) {
    return (
      <div className="space-y-1.5">
        <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-lg border border-cyan-500/20 bg-zinc-900/70 p-2 font-mono text-[9px] leading-relaxed text-cyan-100/80 scrollbar-thin">
          {output.text}
        </pre>
        <button
          onClick={() => downloadText(output.text!, 'subtitle.srt')}
          className="flex items-center gap-1 text-[10px] font-medium text-cyan-300 transition hover:text-cyan-200"
        >
          <Download className="h-3 w-3" />
          下载 SRT
        </button>
      </div>
    )
  }
  if (output.kind === 'mask' && output.url) {
    return (
      <div className="space-y-1">
        <img src={output.url} alt="蒙版" className="w-full rounded-lg border border-pink-500/30 object-cover" />
        <p className="text-[9px] text-pink-300/80">蒙版图（白色区域为重绘范围，依供应商约定）</p>
      </div>
    )
  }
  if (output.kind === 'text' && output.text) {
    return (
      <p className="max-h-32 overflow-y-auto whitespace-pre-wrap rounded-lg border border-zinc-800 bg-zinc-900/70 p-2 text-[10px] leading-relaxed text-emerald-300/90 scrollbar-thin">
        {output.text}
      </p>
    )
  }
  const items = outputItems(output)
  if (items.length > 0) {
    return (
      <div className="space-y-1.5">
        <p className="text-[9px] text-zinc-500">{meta.label}集合 · {items.length} 项（首项为代表）</p>
        <div className="grid grid-cols-4 gap-1">
          {items.filter((i) => i.url).slice(0, 16).map((item, i) => (
            <a key={i} href={item.url} target="_blank" rel="noreferrer" className="relative block">
              {item.kind === 'video' ? (
                <video src={item.url} muted playsInline preload="metadata" className="aspect-square w-full rounded-md border border-zinc-700/60 object-cover" />
              ) : (
                <img src={item.url} alt={`参考 ${i + 1}`} className="aspect-square w-full rounded-md border border-zinc-700/60 object-cover" />
              )}
              {i === 0 && <span className="absolute left-0.5 top-0.5 rounded bg-black/70 px-1 text-[8px] text-amber-200">代表</span>}
            </a>
          ))}
        </div>
      </div>
    )
  }
  return (
    <p className="text-[10px] text-zinc-600">
      {meta.label} · 无内容
    </p>
  )
}

/* ---------------- 面板主体（桌面 / 移动端共用） ---------------- */

function InspectorBody({ nodeId }: { nodeId: string }) {
  const node = useCanvasStore((s) => s.nodes.find((n) => n.id === nodeId))
  const edges = useCanvasStore((s) => s.edges)
  const updateNodeData = useCanvasStore((s) => s.updateNodeData)
  const updateNodeParam = useCanvasStore((s) => s.updateNodeParam)
  const removeNode = useCanvasStore((s) => s.removeNode)
  const duplicateNode = useCanvasStore((s) => s.duplicateNode)
  const deselect = useCanvasStore((s) => s.onNodesChange)
  const showToast = useCanvasStore((s) => s.showToast)

  const inEdges = useMemo(
    () => (node ? edges.filter((e) => e.target === node.id) : []),
    [edges, node],
  )
  const outEdges = useMemo(
    () => (node ? edges.filter((e) => e.source === node.id) : []),
    [edges, node],
  )

  if (!node) return null
  const spec = NODE_SPECS[node.type ?? '']
  if (!spec) return null

  const accent = getAccent(spec.accent)
  const data = node.data as CanvasNodeData
  const params = data.params ?? {}
  const outputs = data.outputs ?? {}
  const runState = data.runState ?? 'idle'
  const runMeta = RUN_STATE_META[runState]
  const connectedInputHandles = new Set(inEdges.map((e) => e.targetHandle ?? ''))

  const close = () =>
    deselect([{ id: node.id, type: 'select', selected: false }])

  /** 参数变更：素材引用节点切换类型时校验地址后缀，不匹配则清空并提示 */
  const handleParamChange = (key: string, value: unknown) => {
    if ((node.type === 'asset' || node.type === 'material') && key === 'assetKind') {
      // M6：出边冲突时拒绝切换（store.updateNodeParam 同样守卫，此处防下方直写绕过）
      const conflict = outEdges.filter((e) => (e.sourceHandle ?? '') !== String(value))
      if (conflict.length > 0 && String(params.assetKind ?? 'image') !== String(value)) {
        showToast(
          'error',
          `素材已有 ${conflict.length} 条连线从旧类型端口连出，切换类型会使连线失效：请先断开这些连线再切换`,
        )
        return
      }
      const url = String(params.assetUrl ?? '')
      if (url) {
        const actual = kindOfUrl(url)
        if (actual && actual !== value) {
          updateNodeData(node.id, {
            params: { ...params, assetKind: value, assetUrl: '', assetName: '' },
            outputs: {},
            runState: 'idle',
            stage: undefined,
            progress: 0,
          })
          showToast(
            'error',
            `当前素材是${kindMeta(actual).label}，与新的「${kindMeta(String(value)).label}」类型不匹配，已清空地址，请重新选择素材`,
          )
          return
        }
      }
    }
    updateNodeParam(node.id, key, value)
  }

  return (
    <>
      {/* 头部 */}
      <div className={cn('flex items-center gap-2 border-b border-zinc-800 bg-gradient-to-r px-3.5 py-3', accent.gradient)}>
        <span className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-lg', accent.chipBg, accent.text)}>
          <SpecIcon spec={spec} className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <input
            value={data.label ?? spec.name}
            onChange={(e) => updateNodeData(node.id, { label: e.target.value })}
            className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-[12px] font-semibold text-zinc-100 outline-none transition hover:border-zinc-700 focus:border-zinc-600 focus:bg-zinc-900"
            spellCheck={false}
            title="点击重命名"
          />
          <p className="flex items-center gap-1.5 px-1 text-[9px] text-zinc-500">
            {spec.name} · {categoryLabel(spec)}
            <SpecBadge spec={spec} />
          </p>
        </div>
        <button
          onClick={close}
          className="rounded-md p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
          title="关闭面板 (Esc 取消选中)"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* 内容滚动区 */}
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        {/* 运行状态 */}
        <Section title="运行状态" icon={<Info className="h-3 w-3" />}>
          <div className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/60 px-2.5 py-2">
            {runState === 'running' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-300" />
            ) : runState === 'success' ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" />
            ) : runState === 'failed' ? (
              <AlertCircle className="h-3.5 w-3.5 text-rose-400" />
            ) : (
              <CircleDashed className="h-3.5 w-3.5 text-zinc-600" />
            )}
            <span className={cn('text-[11px] font-medium', runMeta.color)}>{runMeta.label}</span>
            {data.durationMs ? (
              <span className="ml-auto font-mono text-[9px] text-zinc-500">
                {(data.durationMs / 1000).toFixed(1)}s
              </span>
            ) : null}
          </div>
          {data.stage && runState !== 'failed' && (
            <p className="text-[10px] text-zinc-500">{data.stage}</p>
          )}
          {runState === 'failed' && data.error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/5 p-2 text-[10px] leading-relaxed text-rose-300">
              {data.error}
            </div>
          )}
          {/* 视频节点失败态：提供「找回云端任务」入口（超时/中断/配额场景可凭远端任务 ID 恢复成果） */}
          {runState === 'failed' &&
            (node.type === 'textToVideo' || node.type === 'imageToVideo') && (
              <button
                onClick={() => void reclaimNodeTask(node.id)}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-teal-500/40 bg-teal-500/10 py-1.5 text-[11px] font-medium text-teal-200 transition hover:bg-teal-500/20"
                title="凭远端任务 ID 查询云端状态，成功则把成片回填节点；无远端任务记录时会给出明确提示"
              >
                <CloudDownload className="h-3 w-3" />
                找回云端任务
              </button>
            )}
          {spec.executable && runState !== 'running' && (
            <button
              onClick={() => void runNode(node.id)}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 py-1.5 text-[11px] font-medium text-amber-200 transition hover:bg-amber-500/20"
            >
              <Play className="h-3 w-3" />
              {runState === 'failed' ? (
                <>
                  <RefreshCw className="h-2.5 w-2.5" />
                  重试此节点
                </>
              ) : (
                '仅运行此节点'
              )}
            </button>
          )}
        </Section>

        {/* 参数（按子分组渲染：同组参数归入一个小节，多组时显示分组小标题） */}
        {spec.params.length > 0 && (
          <Section title="参数设置" icon={<Info className="h-3 w-3" />}>
            {(() => {
              /* 保持 spec.params 声明顺序，按 group 字段聚合 */
              const groups: { name: string; fields: typeof spec.params }[] = []
              for (const f of spec.params) {
                const g = f.group ?? '参数'
                const last = groups[groups.length - 1]
                if (last && last.name === g) last.fields.push(f)
                else groups.push({ name: g, fields: [f] })
              }
              const multi = groups.length > 1
              return groups.map(({ name, fields }) => (
                <div key={name} className="space-y-3">
                  {multi && (
                    <div className="flex items-center gap-1.5 pt-0.5">
                      <span className="h-1 w-1 rounded-full bg-zinc-600" />
                      <span className="text-[9px] font-semibold uppercase tracking-wider text-zinc-500">
                        {name}
                      </span>
                      <span className="h-px flex-1 bg-zinc-800/80" />
                    </div>
                  )}
                  {fields.map((f) => (
                    <ParamControl
                      key={f.key}
                      field={f}
                      value={params[f.key]}
                      onChange={(v) => handleParamChange(f.key, v)}
                      disabled={runState === 'running'}
                    />
                  ))}
                </div>
              ))
            })()}
          </Section>
        )}

        {/* 专业参数：AI 生成节点点选注入，运行时自动追加到提示词（Sparkles 图标复用上方 ICONS 映射的 lucide 导入） */}
        {node.type && PRO_PARAM_NODE_TYPES.has(node.type) && (
          <Section title="专业参数" icon={<Sparkles className="h-3 w-3" />}>
            <ProParamsPanel
              nodeType={node.type}
              params={params}
              onChange={(pro) => updateNodeParam(node.id, 'pro', pro)}
              accent={spec.accent}
              disabled={runState === 'running'}
            />
          </Section>
        )}

        {/* 素材引用：当前素材预览 */}
        {(node.type === 'asset' || node.type === 'material') && String(params.assetUrl ?? '') && (
          <Section title="当前素材" icon={<PackageOpen className="h-3 w-3" />}>
            {(() => {
              const kind = String(params.assetKind ?? 'image')
              const url = String(params.assetUrl)
              if (kind === 'image') {
                return <img src={url} alt={String(params.assetName ?? '素材')} className="w-full rounded-lg border border-zinc-700/60 object-cover" />
              }
              if (kind === 'video') {
                return <video src={url} controls playsInline className="w-full rounded-lg border border-zinc-700/60 bg-black" />
              }
              if (kind === 'audio') {
                return <audio src={url} controls className="h-8 w-full" />
              }
              return null
            })()}
            <a
              href={String(params.assetUrl)}
              download={String(params.assetName ?? '')}
              className="flex items-center gap-1 text-[9px] text-zinc-400 transition hover:text-sky-300"
            >
              <Download className="h-2.5 w-2.5" />
              下载原文件
            </a>
          </Section>
        )}

        {/* 素材节点：来源与素材库选择 */}
        {node.type === 'material' && (
          <Section title="素材来源" icon={<FolderOpen className="h-3 w-3" />}>
            <p className="text-[10px] leading-relaxed text-zinc-500">
              当前来源：
              {String(params.source ?? 'upload') === 'library'
                ? '素材库'
                : String(params.source ?? 'upload') === 'url'
                  ? 'URL 引用'
                  : '本地上传'}
              {params.assetName ? ` · ${String(params.assetName)}` : ' · 尚未选择素材'}
            </p>
            <button
              onClick={() => {
                window.dispatchEvent(new CustomEvent('ai-canvas:pick-asset-for', { detail: node.id }))
                useCanvasStore.getState().setAssetsOpen(true)
              }}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 py-1.5 text-[11px] font-medium text-sky-200 transition hover:bg-sky-500/20"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              从素材库选择
            </button>
            <p className="text-[9px] leading-relaxed text-zinc-600">
              上传与 URL 引用在节点卡片上操作；输出端口按素材类型（图像/视频/音频）激活。
            </p>
          </Section>
        )}

        {/* 脚本分镜：镜头数 + 扇出 */}
        {node.type === 'storyboard' && (() => {
          const shots = parseStoryboardShots(outputs.text?.text)
          const count = Number(outputs.text?.meta?.shots ?? shots.length) || shots.length
          return (
            <Section title="镜头扇出" icon={<ListVideo className="h-3 w-3" />}>
              <p className="text-[10px] leading-relaxed text-zinc-500">
                {shots.length > 0
                  ? `已生成 ${count} 个镜头，扇出为每镜的文本 → 文生图 → 图生视频链（保留动作/对白/时长）。${shots.length > 24 ? `单次上限 24 镜，超出 ${shots.length - 24} 镜不会扇出。` : ''}重复扇出会先提示确认。`
                  : '运行本节点生成镜头 JSON 后，可扇出为每镜的节点链。'}
              </p>
              <button
                disabled={shots.length === 0 || runState === 'running'}
                onClick={() => fanOutStoryboard(node.id)}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 py-1.5 text-[11px] font-medium text-amber-200 transition hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ListVideo className="h-3.5 w-3.5" />
                扇出镜头链{shots.length > 0 ? `（${Math.min(shots.length, 24)}/${shots.length} 镜）` : ''}
              </button>
            </Section>
          )
        })()}

        {/* 锚点：多参考集合 */}
        {node.type === 'anchor' && (() => {
          const refs = outputItems(outputs.image).length > 0
            ? outputItems(outputs.image)
            : outputItems((data.inputs ?? {}).refs)
          return (
            <Section title="锚点参考" icon={<AnchorIcon className="h-3 w-3" />}>
              {refs.length > 0 ? (
                <OutputPreview output={{ kind: 'image', items: refs } as NodeOutput} />
              ) : (
                <p className="text-[10px] leading-relaxed text-zinc-500">
                  连接多张参考图到 refs 端口（可多线汇入）锁定角色/场景，下游引用整个集合。
                </p>
              )}
            </Section>
          )
        })()}

        {/* 导出：下载直通内容 */}
        {node.type === 'export' && (() => {
          const kinds = ['video', 'image', 'audio', 'subtitle'] as const
          const present = kinds
            .map((k) => ({ kind: k, output: outputs[k] ?? (data.inputs ?? {})[k] }))
            .filter((x) => x.output && (x.output.url || x.output.text))
          return (
            <Section title="导出下载" icon={<Download className="h-3 w-3" />}>
              {present.length === 0 ? (
                <p className="text-[10px] leading-relaxed text-zinc-500">
                  连接图像 / 视频 / 音频 / 字幕后在此下载。直通导出不转码：格式/分辨率/码率仅记录，下载为上游原文件。
                </p>
              ) : (
                present.map(({ kind, output }) => (
                  <button
                    key={kind}
                    onClick={() => {
                      if (kind === 'subtitle' && output!.text) {
                        downloadText(output!.text, `${String(data.label ?? 'subtitle')}.srt`)
                      } else if (output!.url) {
                        downloadUrl(output!.url, `${String(data.label ?? 'export')}.${extOf(output!.url, KIND_EXT[kind] ?? 'bin')}`)
                      }
                    }}
                    className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r from-amber-500 to-orange-500 py-1.5 text-[11px] font-semibold text-zinc-950 transition hover:from-amber-400 hover:to-orange-400"
                  >
                    <Download className="h-3.5 w-3.5" />
                    下载{kindMeta(kind).label}
                  </button>
                ))
              )}
              <p className="text-[9px] leading-relaxed text-amber-200/80">
                不转码提示：上方格式/分辨率/码率仅记录在结果信息中，下载文件与上游完全一致。
              </p>
            </Section>
          )
        })()}

        {/* 字幕：SRT 下载 */}
        {node.type === 'subtitle' && outputs.subtitle?.text && (
          <Section title="字幕文件" icon={<Captions className="h-3 w-3" />}>
            <OutputPreview output={outputs.subtitle} />
          </Section>
        )}

        {/* 端口与连线 */}
        <Section title="端口与连线" icon={<PlugZap className="h-3 w-3" />}>
          <div className="space-y-1.5">
            {spec.inputs.length === 0 && spec.outputs.length === 0 && (
              <p className="text-[10px] text-zinc-600">该节点无端口</p>
            )}
            {visibleInputPorts(node.type ?? '', spec, params, connectedInputHandles).map((inp) => {
              const meta = kindMeta(inp.kind)
              const connected = connectedInputHandles.has(inp.id)
              const count = inEdges.filter((e) => e.targetHandle === inp.id).length
              return (
                <div key={inp.id} className="flex items-center gap-2 rounded-lg border border-zinc-800/80 bg-zinc-900/50 px-2.5 py-1.5">
                  <span className={cn('h-1.5 w-1.5 rounded-full', meta.dot)} />
                  <span className="text-[10px] text-zinc-300">{inp.label}</span>
                  <span className="text-[8px] text-zinc-600">
                    输入 · {meta.label}
                    {portMultiple(inp) ? ' · 可多线汇入' : ''}
                    {portHidden(inp) ? ' · 旧端口' : ''}
                  </span>
                  <span
                    className={cn(
                      'ml-auto rounded px-1.5 py-0.5 text-[8px]',
                      connected
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : inp.required
                          ? 'bg-rose-500/10 text-rose-300/80'
                          : 'bg-zinc-800 text-zinc-500',
                    )}
                  >
                    {connected ? (portMultiple(inp) ? `已连 ${count} 项` : '已连接') : inp.required ? '未连接 · 必需' : '未连接'}
                  </span>
                </div>
              )
            })}
            {spec.outputs.map((out) => {
              const meta = kindMeta(out.kind)
              const connected = outEdges.some((e) => e.sourceHandle === out.id)
              /* 素材引用节点仅激活与 assetKind 匹配的输出端口 */
              const inactive =
                (node.type === 'asset' || node.type === 'material') &&
                out.kind !== String(params.assetKind ?? 'image')
              return (
                <div
                  key={out.id}
                  className={cn(
                    'flex items-center gap-2 rounded-lg border border-zinc-800/80 bg-zinc-900/50 px-2.5 py-1.5',
                    inactive && 'opacity-40',
                  )}
                >
                  <span className={cn('h-1.5 w-1.5 rounded-full', meta.dot)} />
                  <span className="text-[10px] text-zinc-300">{out.label}</span>
                  <span className="text-[8px] text-zinc-600">
                    输出 · {meta.label}
                    {portHidden(out) ? ' · 旧端口' : ''}
                  </span>
                  <span
                    className={cn(
                      'ml-auto rounded px-1.5 py-0.5 text-[8px]',
                      connected ? 'bg-emerald-500/15 text-emerald-300' : 'bg-zinc-800 text-zinc-500',
                    )}
                  >
                    {inactive ? '未激活' : connected ? `已连 ${outEdges.filter((e) => e.sourceHandle === out.id).length} 项` : '未使用'}
                  </span>
                </div>
              )
            })}
          </div>
          {node.type === 'concat' && (
            <p className="text-[9px] leading-relaxed text-zinc-600">
              段数 segmentCount（2–8）控制显示与实际参与拼接；超出段数的连线仍显示但不参与拼接，结果会明示忽略段数。
            </p>
          )}
          {node.type === 'inpaint' && (
            <p className="text-[9px] leading-relaxed text-pink-300/70">
              mask 端口连接蒙版图（白=重绘区），文本端口描述重绘内容。
            </p>
          )}
        </Section>

        {/* 输出结果 */}
        {Object.keys(outputs).length > 0 && (
          <Section title="输出结果" icon={<Check className="h-3 w-3" />}>
            {Object.entries(outputs).map(([handleId, out]) =>
              out ? (
                <div key={handleId} className="space-y-1.5">
                  <div className="flex items-center gap-1.5">
                    <span className={cn('h-1.5 w-1.5 rounded-full', kindMeta(out.kind).dot)} />
                    <span className="text-[9px] font-medium text-zinc-400">
                      {handleId} · {kindMeta(out.kind).label}{outputItems(out).length > 1 ? ` · ${outputItems(out).length} 项集合` : ''}
                    </span>
                  </div>
                  <OutputPreview output={out} />
                  {out.meta && Object.keys(out.meta).length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {Object.entries(out.meta).map(([k, v]) => (
                        <span
                          key={k}
                          className="rounded bg-zinc-800/80 px-1.5 py-0.5 font-mono text-[8px] text-zinc-400"
                        >
                          {k}: {String(v)}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ) : null,
            )}
          </Section>
        )}

        {/* 节点说明 */}
        <Section title="节点说明" icon={<Info className="h-3 w-3" />} defaultOpen={false}>
          <p className="text-[10px] leading-relaxed text-zinc-500">{spec.description}</p>
          <p className="text-[9px] leading-relaxed text-zinc-600">
            类型 <span className="font-mono text-zinc-500">{spec.type}</span> · ID{' '}
            <span className="font-mono text-zinc-500">{node.id}</span>
          </p>
        </Section>
      </div>

      {/* 底部操作 */}
      <div className="flex shrink-0 items-center gap-1.5 border-t border-zinc-800/80 bg-zinc-950/95 p-2">
        <button
          onClick={() => duplicateNode(node.id)}
          className="flex flex-1 items-center justify-center gap-1 rounded-lg border border-zinc-700/70 bg-zinc-900 py-1.5 text-[10px] text-zinc-300 transition hover:border-zinc-500 hover:bg-zinc-800"
        >
          <Copy className="h-3 w-3" />
          复制
        </button>
        <button
          onClick={() => {
            removeNode(node.id)
          }}
          className="flex flex-1 items-center justify-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 py-1.5 text-[10px] text-rose-300 transition hover:bg-rose-500/20"
        >
          <Trash2 className="h-3 w-3" />
          删除
        </button>
      </div>
    </>
  )
}

/* ---------------- 对外组件：桌面右侧面板 / 移动端底部抽屉 ---------------- */

export function Inspector() {
  const isMobile = useIsMobile()
  /* 注意：zustand 选择器必须返回稳定引用（原始值），否则会触发无限循环渲染 */
  const selectedCount = useCanvasStore((s) =>
    s.nodes.reduce((acc, n) => acc + (n.selected ? 1 : 0), 0),
  )
  const firstSelectedId = useCanvasStore(
    (s) => s.nodes.find((n) => n.selected)?.id ?? null,
  )
  const deselect = useCanvasStore((s) => s.onNodesChange)

  /* 仅在恰好选中一个节点时展示面板 */
  const nodeId = selectedCount === 1 ? firstSelectedId : null
  const node = useCanvasStore((s) => (nodeId ? s.nodes.find((n) => n.id === nodeId) : null))
  const spec = node ? NODE_SPECS[node.type ?? ''] : null
  if (node && !spec) return null

  if (isMobile) {
    return (
      <Drawer
        open={!!nodeId}
        onOpenChange={(open) => {
          if (!open && nodeId) {
            deselect([{ id: nodeId, type: 'select', selected: false }])
          }
        }}
      >
        <DrawerContent className="mx-auto max-h-[85dvh] w-full max-w-lg border-zinc-700/70 bg-zinc-950 px-0 outline-none sm:max-w-lg">
          <DrawerHeader className="sr-only">
            <DrawerTitle>节点属性</DrawerTitle>
            <DrawerDescription>编辑选中节点的参数与输出</DrawerDescription>
          </DrawerHeader>
          {nodeId && (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <InspectorBody key={nodeId} nodeId={nodeId} />
            </div>
          )}
        </DrawerContent>
      </Drawer>
    )
  }

  /* 桌面端：仅在有选中节点时渲染 aside（避免空壳边框） */
  if (!nodeId) return null

  return (
    <aside
      data-canvas-overlay=""
      className="absolute bottom-12 right-3 top-3 z-20 hidden w-[292px] flex-col overflow-hidden rounded-xl border border-zinc-700/70 bg-zinc-950/97 shadow-2xl backdrop-blur md:flex animate-in fade-in slide-in-from-right-3 duration-200"
      nodrag=""
    >
      <InspectorBody key={nodeId} nodeId={nodeId} />
    </aside>
  )
}