'use client'

/**
 * ⌘F 节点搜索：按名称 / 类型 / 提示词内容搜索，回车定位并选中
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import { NODE_SPECS } from '@/lib/ai-canvas/types'
import { useCanvasStore } from '@/lib/ai-canvas/store'
import { getAccent } from './nodes/accents'

export function CanvasSearch({
  onClose,
  onLocate,
}: {
  onClose: () => void
  onLocate: (nodeId: string) => void
}) {
  const nodes = useCanvasStore((s) => s.nodes)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const results = useMemo(() => {
    const q = query.trim().toLowerCase()
    const scored = nodes.map((n) => {
      const spec = NODE_SPECS[n.type ?? '']
      const label = String(n.data.label ?? spec?.name ?? n.type ?? '')
      /* 内部字段中文映射：枚举值显示选项中文名，内部键（地址/来源等）不进摘要 */
      const INTERNAL_KEYS = new Set(['assetUrl', 'source', 'pro', 'assetName'])
      const paramParts = (spec?.params ?? []).flatMap((f) => {
        if (INTERNAL_KEYS.has(f.key)) return []
        const v = (n.data.params ?? {})[f.key]
        if (typeof v !== 'string' || !v.trim()) return []
        const opt = f.options?.find((o) => o.value === v)
        const display = opt ? opt.label : v
        // 纯英文枚举无中文映射时不展示，避免 fromText/manual 之类内部值露脸
        if (!opt && /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(v) && f.type === 'select') return []
        return [`${f.label}：${display}`]
      })
      const paramText = paramParts.join(' · ')
      const outputText = Object.values(n.data.outputs ?? {})
        .map((o) => o.text ?? '')
        .join(' ')
      const hay = `${label} ${spec?.name ?? ''} ${n.type ?? ''} ${paramText} ${outputText}`.toLowerCase()
      const snippetSource = paramText.trim() || outputText.trim()
      return { node: n, spec, label, hay, snippet: snippetSource.slice(0, 80) }
    })
    if (!q) return scored.slice(0, 30)
    return scored
      .filter((r) => q.split(/\s+/).every((part) => r.hay.includes(part)))
      .slice(0, 30)
  }, [nodes, query])

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-search-idx="${active}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [active])

  return (
    <>
      <div className="fixed inset-0 z-40" onMouseDown={onClose} />
      <div data-canvas-overlay="" className="fixed left-1/2 top-[12vh] z-50 w-[min(480px,92vw)] -translate-x-1/2 overflow-hidden rounded-2xl border border-zinc-700/80 bg-zinc-900/97 shadow-2xl backdrop-blur animate-in fade-in slide-in-from-top-2 duration-150">
        <div className="relative border-b border-zinc-800">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => { setQuery(e.target.value); setActive(0) }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setActive((a) => Math.min(a + 1, Math.max(0, results.length - 1)))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setActive((a) => Math.max(a - 1, 0))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                const r = results[active]
                if (r) onLocate(r.node.id)
              } else if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                onClose()
              }
            }}
            placeholder="搜索节点（名称 / 提示词内容）…"
            className="h-11 w-full bg-transparent pl-10 pr-4 text-[13px] text-zinc-100 outline-none placeholder:text-zinc-600"
          />
        </div>
        <div ref={listRef} className="max-h-[320px] overflow-y-auto py-1 scrollbar-thin">
          {results.length === 0 && (
            <p className="px-4 py-8 text-center text-[11px] text-zinc-600">
              {nodes.length === 0 ? '画布上还没有节点' : '没有匹配的节点'}
            </p>
          )}
          {results.map((r, idx) => {
            const accent = getAccent(r.spec?.accent)
            return (
              <button
                key={r.node.id}
                data-search-idx={idx}
                onMouseEnter={() => setActive(idx)}
                onClick={() => onLocate(r.node.id)}
                className={cn(
                  'flex w-full items-center gap-2.5 px-3.5 py-2 text-left transition',
                  idx === active ? 'bg-zinc-800' : 'hover:bg-zinc-800/60',
                )}
              >
                <span className={cn('h-2 w-2 shrink-0 rounded-full', accent.solid)} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-[12px] font-medium text-zinc-100">{r.label}</span>
                    <span className="shrink-0 text-[9px] text-zinc-600">{r.spec?.name}</span>
                    {r.node.hidden && (
                      <span className="shrink-0 rounded bg-zinc-800 px-1 text-[9px] text-zinc-500">
                        折叠分组内
                      </span>
                    )}
                  </span>
                  {r.snippet && (
                    <span className="block truncate text-[10px] text-zinc-500">{r.snippet}</span>
                  )}
                </span>
                {idx === active && (
                  <kbd className="shrink-0 rounded border border-zinc-700 bg-zinc-800 px-1 text-[9px] text-zinc-400">
                    ↵ 定位
                  </kbd>
                )}
              </button>
            )
          })}
        </div>
        <p className="border-t border-zinc-800 px-3.5 py-1.5 text-[9px] text-zinc-600">
          ↑↓ 选择 · Enter 定位并选中 · Esc 关闭
        </p>
      </div>
    </>
  )
}
