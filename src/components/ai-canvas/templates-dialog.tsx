'use client'

/**
 * 模板库对话框：一键载入预置工作流（分类筛选 + 迷你工作流封面）
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { LayoutTemplate, ArrowRight, Workflow, ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useCanvasStore } from '@/lib/ai-canvas/store'
import { TEMPLATES } from '@/lib/ai-canvas/templates'
import { NODE_SPECS } from '@/lib/ai-canvas/types'
import { specBadge } from './nodes/node-ui'

/** 节点 accent → 封面配色（与画布节点色系一致） */
const ACCENT_HEX: Record<string, string> = {
  emerald: '#34d399', violet: '#a78bfa', teal: '#2dd4bf', fuchsia: '#e879f9',
  amber: '#fbbf24', orange: '#fb923c', rose: '#fb7185', cyan: '#22d3ee',
  lime: '#a3e635', sky: '#38bdf8', zinc: '#a1a1aa',
}

interface PreviewNode { id: string; x: number; y: number; color: string; label: string }
interface PreviewEdge { x1: number; y1: number; x2: number; y2: number }
interface TemplatePreview {
  total: number
  labels: string[]
  nodes: PreviewNode[]
  edges: PreviewEdge[]
  /** 模板内节点徽标（如含 avMerge/concat 的「浏览器合成」） */
  badges: string[]
}

/** 把模板真实节点位置/连线归一化到 320×120 封面坐标 */
function buildPreview(tpl: (typeof TEMPLATES)[number]): TemplatePreview {
  const { nodes, edges } = tpl.build()
  const W = 320, H = 120, PAD = 26, NW = 52, NH = 20
  const xs = nodes.map((n) => n.position.x)
  const ys = nodes.map((n) => n.position.y)
  const minX = Math.min(...xs), maxX = Math.max(...xs)
  const minY = Math.min(...ys), maxY = Math.max(...ys)
  const sx = maxX > minX ? (W - PAD * 2 - NW) / (maxX - minX) : 0
  const sy = maxY > minY ? (H - PAD * 2 - NH) / (maxY - minY) : 0
  const placed = new Map<string, PreviewNode>()
  nodes.forEach((n) => {
    placed.set(n.id, {
      id: n.id,
      x: PAD + (n.position.x - minX) * sx,
      y: maxY > minY ? PAD + (n.position.y - minY) * sy : H / 2 - NH / 2,
      color: ACCENT_HEX[NODE_SPECS[n.type ?? '']?.accent ?? 'zinc'] ?? '#a1a1aa',
      label: String(n.data.label ?? ''),
    })
  })
  const badges = Array.from(
    new Set(
      nodes.flatMap((n) => {
        const spec = NODE_SPECS[n.type ?? '']
        const badge = spec ? specBadge(spec) : undefined
        return badge && badge !== '存量兼容' ? [badge] : []
      }),
    ),
  )
  return {
    badges,
    total: nodes.length,
    labels: nodes.slice(0, 5).map((n) => String(n.data.label ?? '')),
    nodes: [...placed.values()],
    edges: edges.flatMap((e) => {
      const a = placed.get(e.source), b = placed.get(e.target)
      return a && b ? [{ x1: a.x + NW, y1: a.y + NH / 2, x2: b.x, y2: b.y + NH / 2 }] : []
    }),
  }
}

function MiniCover({ preview, gradient }: { preview: TemplatePreview; gradient: string }) {
  return (
    <div className={cn('relative h-[120px] shrink-0 overflow-hidden bg-gradient-to-br', gradient)}>
      <div
        className="absolute inset-0 opacity-60"
        style={{ backgroundImage: 'radial-gradient(circle, rgba(255,255,255,0.14) 1px, transparent 1px)', backgroundSize: '14px 14px' }}
      />
      <svg viewBox="0 0 320 120" className="absolute inset-0 h-full w-full" preserveAspectRatio="xMidYMid meet">
        {preview.edges.map((e, i) => {
          const dx = Math.max(24, Math.abs(e.x2 - e.x1) / 2)
          return (
            <path key={i} d={`M ${e.x1} ${e.y1} C ${e.x1 + dx} ${e.y1}, ${e.x2 - dx} ${e.y2}, ${e.x2} ${e.y2}`}
              fill="none" stroke="rgba(251,191,36,0.45)" strokeWidth="1.4" />
          )
        })}
        {preview.nodes.map((n) => (
          <g key={n.id}>
            <rect x={n.x} y={n.y} width="52" height="20" rx="6" fill="rgba(9,9,11,0.82)" stroke={n.color} strokeOpacity="0.65" />
            <circle cx={n.x + 9} cy={n.y + 10} r="3" fill={n.color} />
            <rect x={n.x + 16} y={n.y + 7.5} width="28" height="5" rx="2.5" fill="rgba(228,228,231,0.35)" />
          </g>
        ))}
      </svg>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-zinc-950/70 to-transparent" />
    </div>
  )
}

export function TemplatesDialog() {
  const open = useCanvasStore((s) => s.templatesOpen)
  const setOpen = useCanvasStore((s) => s.setTemplatesOpen)
  const loadGraph = useCanvasStore((s) => s.loadGraph)
  const showToast = useCanvasStore((s) => s.showToast)
  const [cat, setCat] = useState('全部')
  const scrollRef = useRef<HTMLDivElement>(null)
  const [canScrollDown, setCanScrollDown] = useState(false)
  const updateScrollHint = () => {
    const el = scrollRef.current
    if (!el) return
    setCanScrollDown(el.scrollHeight - el.scrollTop - el.clientHeight > 24)
  }
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 })
    requestAnimationFrame(updateScrollHint)
  }, [cat, open])

  const previews = useMemo(() => {
    const map = new Map<string, TemplatePreview>()
    TEMPLATES.forEach((t) => map.set(t.id, buildPreview(t)))
    return map
  }, [])

  const categories = useMemo(() => {
    const counts = new Map<string, number>()
    TEMPLATES.forEach((t) => counts.set(t.category, (counts.get(t.category) ?? 0) + 1))
    return [
      { key: '全部', count: TEMPLATES.length },
      ...Array.from(counts.entries()).map(([key, count]) => ({ key, count })),
    ]
  }, [])

  const visible = useMemo(
    () => (cat === '全部' ? TEMPLATES : TEMPLATES.filter((t) => t.category === cat)),
    [cat],
  )

  const apply = (id: string) => {
    const tpl = TEMPLATES.find((t) => t.id === id)
    if (!tpl) return
    loadGraph(tpl.build(), { id: null, name: tpl.name })
    setOpen(false)
    showToast('success', `已载入模板「${tpl.name}」`)
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="flex max-h-[92vh] flex-col gap-4 border-zinc-800 bg-zinc-950 p-0 sm:max-w-4xl">
        <DialogHeader className="shrink-0 px-6 pt-5">
          <DialogTitle className="flex items-center gap-2 text-zinc-100">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-500/15">
              <LayoutTemplate className="h-4 w-4 text-amber-400" />
            </span>
            工作流模板
          </DialogTitle>
          <DialogDescription className="text-zinc-500">
            从模板快速开始，载入后可自由修改节点与连线
          </DialogDescription>
        </DialogHeader>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-6">
          {categories.map((c) => {
            const active = cat === c.key
            return (
              <button
                key={c.key}
                onClick={() => setCat(c.key)}
                className={cn(
                  'flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] transition',
                  active
                    ? 'border-amber-400/60 bg-amber-500/15 font-medium text-amber-200'
                    : 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:border-zinc-600 hover:text-zinc-200',
                )}
              >
                {c.key}
                <span className={cn('font-mono text-[9px]', active ? 'text-amber-300/80' : 'text-zinc-600')}>
                  {c.count}
                </span>
              </button>
            )
          })}
        </div>

        <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          onScroll={updateScrollHint}
          className="min-h-0 flex-1 overflow-y-auto px-6 pb-6 pt-1 scrollbar-thin"
        >
        <div className="grid grid-cols-1 content-start gap-3.5 [grid-auto-rows:max-content] sm:grid-cols-2 lg:grid-cols-3">
          {visible.map((tpl) => {
            const preview = previews.get(tpl.id)
            if (!preview) return null
            return (
              <button
                key={tpl.id}
                onClick={() => apply(tpl.id)}
                className="group relative flex h-[248px] shrink-0 flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/50 text-left transition duration-200 hover:-translate-y-0.5 hover:border-amber-500/50 hover:shadow-[0_16px_40px_-16px_rgba(245,158,11,0.35)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60"
              >
                <MiniCover preview={preview} gradient={tpl.gradient} />
                <span className="absolute left-3 top-3 rounded-full border border-white/10 bg-zinc-950/70 px-2 py-0.5 text-[9px] font-medium text-amber-200 backdrop-blur">
                  {tpl.tag}
                </span>
                <span className="absolute right-3 top-3 flex items-center gap-1 rounded-full border border-white/10 bg-zinc-950/70 px-2 py-0.5 font-mono text-[9px] text-zinc-300 backdrop-blur">
                  <Workflow className="h-3 w-3 text-zinc-500" />
                  {preview.total} 节点
                </span>
                {preview.badges.map((badge) => (
                  <span
                    key={badge}
                    className="absolute left-3 top-10 rounded-full border border-sky-400/30 bg-sky-500/15 px-2 py-0.5 text-[9px] font-medium text-sky-200 backdrop-blur"
                    title={badge === '浏览器合成' ? '含成片合成/视频拼接，运行时在浏览器内合成' : badge}
                  >
                    {badge}
                  </span>
                ))}

                <div className="min-h-0 flex-1 p-4">
                  <div className="flex items-center gap-2">
                    <h3 className="truncate text-[13px] font-semibold text-zinc-100">{tpl.name}</h3>
                    <span className="shrink-0 rounded border border-zinc-800 bg-zinc-900 px-1.5 py-px text-[9px] text-zinc-500">
                      {tpl.category}
                    </span>
                  </div>
                  <p className="mt-1.5 line-clamp-2 min-h-8 text-[11px] leading-relaxed text-zinc-400">
                    {tpl.description}
                  </p>
                  <div className="mt-3 flex items-center gap-1 overflow-hidden">
                    {preview.labels.map((label, i) => (
                      <span key={i} className="flex shrink-0 items-center gap-1">
                        {i > 0 && <ArrowRight className="h-2.5 w-2.5 text-zinc-700" />}
                        <span className="rounded-md border border-zinc-800 bg-zinc-950/70 px-1.5 py-0.5 text-[9px] text-zinc-400">
                          {label}
                        </span>
                      </span>
                    ))}
                    {preview.total > preview.labels.length && (
                      <span className="shrink-0 text-[9px] text-zinc-600">+{preview.total - preview.labels.length}</span>
                    )}
                  </div>
                </div>

                <span className="pointer-events-none absolute right-3 top-[86px] flex translate-y-1 items-center gap-1 rounded-lg bg-gradient-to-r from-amber-500 to-orange-500 px-2.5 py-1 text-[10px] font-semibold text-zinc-950 opacity-0 shadow-lg transition duration-200 group-hover:translate-y-0 group-hover:opacity-100">
                  使用模板
                  <ArrowRight className="h-3 w-3" />
                </span>
              </button>
            )
          })}
        </div>
        </div>
        {canScrollDown && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center bg-gradient-to-t from-zinc-950 via-zinc-950/80 to-transparent pb-2 pt-8">
            <span className="flex items-center gap-1 rounded-full border border-zinc-700/70 bg-zinc-900/90 px-2.5 py-1 text-[10px] text-zinc-300 shadow-lg">
              <ChevronDown className="h-3 w-3 animate-bounce" />
              向下滚动查看更多模板（共 {visible.length} 个）
            </span>
          </div>
        )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
