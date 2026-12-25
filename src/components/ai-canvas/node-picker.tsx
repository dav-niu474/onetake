'use client'

/**
 * 落点节点选择器：双击空白 / Tab / N 添加节点，
 * 以及拖线落空（connect-on-drop）时的「下一步」菜单共用。
 * 键盘：输入过滤、↑↓ 选择、Enter 确认、Esc 关闭。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import { type DataKind, type NodeSpec } from '@/lib/ai-canvas/types'
import { getAccent } from './nodes/accents'
import { SpecBadge, SpecIcon, categoryLabel, isHiddenSpec, kindMeta, specBadge } from './nodes/node-ui'

export interface PickerItem {
  spec: NodeSpec
  /** connect-on-drop 时将自动连接的端口（展示用） */
  portLabel?: string
  portKind?: DataKind
}

export interface NodePickerProps {
  /** 屏幕坐标（fixed 定位锚点） */
  screen: { x: number; y: number }
  title: string
  items: PickerItem[]
  onPick: (item: PickerItem) => void
  onClose: () => void
}

const WIDTH = 288
const MAX_HEIGHT = 380

export function NodePicker({ screen, title, items, onPick, onClose }: NodePickerProps) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const filtered = useMemo(() => {
    const visible = items.filter(({ spec }) => !isHiddenSpec(spec))
    const q = query.trim().toLowerCase()
    if (!q) return visible
    return visible.filter(({ spec }) => {
      const hay = `${spec.name} ${spec.type} ${spec.description} ${categoryLabel(spec)} ${specBadge(spec) ?? ''}`.toLowerCase()
      return q.split(/\s+/).every((part) => hay.includes(part))
    })
  }, [items, query])

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-picker-idx="${active}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [active])

  // 避开顶栏(48)/状态栏(28)：下方放不下且上方够高时上翻，仍不够则限高滚动
  const TOP_SAFE = 56
  const BOTTOM_SAFE = 36
  const availH = window.innerHeight - TOP_SAFE - BOTTOM_SAFE
  const height = Math.min(MAX_HEIGHT, availH)
  const left = Math.max(8, Math.min(screen.x, window.innerWidth - WIDTH - 8))
  const flipUp = screen.y + height > window.innerHeight - BOTTOM_SAFE && screen.y - height >= TOP_SAFE
  const top = flipUp
    ? screen.y - height
    : Math.max(TOP_SAFE, Math.min(screen.y, window.innerHeight - BOTTOM_SAFE - height))

  return (
    <>
      {/* 点击外部关闭（不拦截画布拖拽语义：仅捕获本次点击） */}
      <div className="fixed inset-0 z-40" onMouseDown={onClose} />
      <div
        data-canvas-overlay=""
        className="fixed z-50 flex flex-col overflow-hidden rounded-xl border border-zinc-700/80 bg-zinc-900/97 shadow-2xl backdrop-blur animate-in fade-in zoom-in-95 duration-100"
        style={{ left, top, width: WIDTH, height }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <p className="border-b border-zinc-800 px-3 pb-1.5 pt-2 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
          {title}
        </p>
        <div className="relative border-b border-zinc-800">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => { setQuery(e.target.value); setActive(0) }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setActive((a) => Math.min(a + 1, Math.max(0, filtered.length - 1)))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setActive((a) => Math.max(a - 1, 0))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                const item = filtered[active]
                if (item) onPick(item)
              } else if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                onClose()
              }
            }}
            placeholder="搜索节点…"
            className="h-9 w-full bg-transparent pl-9 pr-3 text-[12px] text-zinc-100 outline-none placeholder:text-zinc-600"
          />
        </div>
        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto py-1 scrollbar-thin">
          {filtered.length === 0 && (
            <p className="px-3 py-6 text-center text-[11px] text-zinc-600">
              没有匹配的节点
            </p>
          )}
          {filtered.map((item, idx) => {
            const accent = getAccent(item.spec.accent)
            const portMeta = item.portKind ? kindMeta(item.portKind) : null
            return (
              <button
                key={`${item.spec.type}-${item.portLabel ?? ''}`}
                data-picker-idx={idx}
                onMouseEnter={() => setActive(idx)}
                onClick={() => onPick(item)}
                className={cn(
                  'flex w-full items-center gap-2.5 px-3 py-2 text-left transition',
                  idx === active ? 'bg-zinc-800' : 'hover:bg-zinc-800/60',
                )}
              >
                <span className={cn('flex h-6 w-6 shrink-0 items-center justify-center rounded-md', accent.chipBg, accent.text)}>
                  <SpecIcon spec={item.spec} className="h-3.5 w-3.5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="text-[12px] font-medium text-zinc-100">{item.spec.name}</span>
                    <span className="text-[9px] text-zinc-600">
                      {categoryLabel(item.spec)}
                    </span>
                    <SpecBadge spec={item.spec} />
                    {portMeta && (
                      <span className={cn('flex items-center gap-1 text-[9px]', portMeta.color)}>
                        <span className={cn('h-1.5 w-1.5 rounded-full', portMeta.dot)} />
                        {item.portLabel}
                      </span>
                    )}
                  </span>
                  <span className="block truncate text-[10px] text-zinc-500">
                    {item.spec.description}
                  </span>
                </span>
                {idx === active && (
                  <kbd className="shrink-0 rounded border border-zinc-700 bg-zinc-800 px-1 text-[9px] text-zinc-400">
                    ↵
                  </kbd>
                )}
              </button>
            )
          })}
        </div>
        <p className="border-t border-zinc-800 px-3 py-1.5 text-[9px] text-zinc-600">
          ↑↓ 选择 · Enter 添加 · Esc 关闭
        </p>
      </div>
    </>
  )
}
