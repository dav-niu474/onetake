'use client'

/**
 * Agent 对话面板（侧栏抽屉）
 *
 * - 选中节点自动作上下文展示；输入 @ 引用任意节点（补全列表）
 * - Agent 回复的结构化操作先经 agent-ops 校验，预览清单确认后整批
 *   应用（一次 commit 可撤销）；可勾选「直接应用」跳过预览
 * - 未配置文本模型供应商时服务端返回明确错误，面板提供「打开设置」
 *
 * 挂载方式（协调者集成）：editor 中渲染 <AgentPanel open={agentOpen}
 * onClose={...} />，顶栏按钮 / ⌘J 切换 agentOpen。面板常驻挂载、
 * 仅以 hidden 隐藏，关闭再打开保留对话。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  AtSign,
  Bot,
  Check,
  Loader2,
  Send,
  Settings,
  Trash2,
  X,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { NODE_SPECS } from '@/lib/ai-canvas/types'
import { useCanvasStore } from '@/lib/ai-canvas/store'
import {
  validateOps,
  type RejectedOp,
  type ValidatedOp,
} from '@/lib/ai-canvas/agent-ops'
import {
  AgentClientError,
  applyAgentOps,
  currentGraph,
  selectedNodeIds,
  sendAgentMessage,
  type AgentHistoryItem,
} from '@/lib/ai-canvas/agent-client'

interface OpsCard {
  valid: ValidatedOp[]
  rejected: RejectedOp[]
  checked: Record<number, boolean>
  state: 'pending' | 'applying' | 'applied' | 'dismissed'
  anchorId: string | null
  /** 生成这批操作时的工作流 id：切换工作流后应用将被拒绝 */
  workflowId: string | null
  appliedCount?: number
  dropped?: { description: string; reason: string }[]
}

interface ChatMessage {
  id: number
  role: 'user' | 'assistant' | 'error'
  text: string
  errorCode?: string
  card?: OpsCard
}

const SUGGESTIONS = [
  '帮我搭一条流水线：提示词 → 文生图 → 图生视频 → 视频预览，主题是雨夜霓虹街道的猫',
  '给当前选中的节点加一个配音和成片合成',
  '把画布上的节点按流水线顺序重新命名',
]

let msgSeq = 0
const nextMsgId = () => ++msgSeq

function nodeDisplay(n: { id: string; type?: string; data: { label?: string } }) {
  return {
    id: n.id,
    label: n.data.label?.trim() || NODE_SPECS[n.type ?? '']?.name || n.type || n.id,
    typeName: NODE_SPECS[n.type ?? '']?.name ?? n.type ?? '',
  }
}

export function AgentPanel({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [directApply, setDirectApply] = useState(false)
  const [mention, setMention] = useState<{
    query: string
    start: number
    highlight: number
  } | null>(null)

  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const setSettingsOpen = useCanvasStore((s) => s.setSettingsOpen)
  const showToast = useCanvasStore((s) => s.showToast)

  // 选中节点签名（字符串 selector，避免拖拽时高频重渲染整个面板）
  const selectedSig = useCanvasStore((s) =>
    JSON.stringify(
      s.nodes.filter((n) => n.selected).map((n) => nodeDisplay(n)),
    ),
  )
  const selected = useMemo(
    () => JSON.parse(selectedSig) as ReturnType<typeof nodeDisplay>[],
    [selectedSig],
  )

  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages, sending, open])

  useEffect(() => {
    if (open) inputRef.current?.focus()
  }, [open])

  /* ------------------------------ @ 引用补全 ------------------------------ */

  const mentionCandidates = useMemo(() => {
    if (!mention) return []
    const q = mention.query.trim().toLowerCase()
    return useCanvasStore
      .getState()
      .nodes.map(nodeDisplay)
      .filter(
        (n) =>
          !q ||
          n.label.toLowerCase().includes(q) ||
          n.typeName.toLowerCase().includes(q) ||
          n.id.toLowerCase().includes(q),
      )
      .slice(0, 8)
  }, [mention?.query, mention?.start])

  function handleInputChange(value: string, caret: number) {
    setInput(value)
    const before = value.slice(0, caret)
    const at = before.lastIndexOf('@')
    if (at >= 0) {
      const query = before.slice(at + 1)
      // @ 后出现空格/括号说明已不是正在输入的引用
      if (!/[\s[\]()（）]/.test(query)) {
        setMention({ query, start: at, highlight: 0 })
        return
      }
    }
    setMention(null)
  }

  function pickMention(candidate: ReturnType<typeof nodeDisplay>) {
    if (!mention) return
    const el = inputRef.current
    const caret = el?.selectionStart ?? input.length
    const token = `@[${candidate.label}](${candidate.id}) `
    const next = input.slice(0, mention.start) + token + input.slice(caret)
    setInput(next)
    setMention(null)
    requestAnimationFrame(() => {
      const pos = mention.start + token.length
      el?.focus()
      el?.setSelectionRange(pos, pos)
    })
  }

  /* ------------------------------- 发送与应用 ------------------------------- */

  async function applyCard(msgId: number, card: OpsCard) {
    const chosen = card.valid.filter((v) => card.checked[v.index])
    if (chosen.length === 0) return
    // 应用前复查：运行中不改图；工作流已切换则这批操作不再适用（卡片保留待切回/忽略）
    const st = useCanvasStore.getState()
    if (st.running) {
      showToast('error', '工作流运行中，暂不能应用 Agent 操作，请等运行结束后再应用')
      return
    }
    if (st.workflow.id !== card.workflowId) {
      showToast(
        'error',
        '工作流已切换，这批操作是针对之前的工作流生成的，已拒绝应用，请重新发送',
      )
      return
    }
    setMessages((ms) =>
      ms.map((m) =>
        m.id === msgId && m.card
          ? { ...m, card: { ...m.card, state: 'applying' as const } }
          : m,
      ),
    )
    try {
      const outcome = await applyAgentOps(chosen, card.anchorId, card.workflowId)
      setMessages((ms) =>
        ms.map((m) =>
          m.id === msgId && m.card
            ? {
                ...m,
                card: {
                  ...m.card,
                  state: 'applied' as const,
                  appliedCount: outcome.applied,
                  dropped: outcome.dropped,
                },
              }
            : m,
        ),
      )
      if (outcome.applied > 0) {
        showToast('success', `Agent 已应用 ${outcome.applied} 项操作（Ctrl+Z 可撤销）`)
      }
      if (outcome.dropped.length > 0) {
        showToast('error', `${outcome.dropped.length} 项操作因画布已变化被跳过`)
      }
    } catch (err) {
      setMessages((ms) =>
        ms.map((m) =>
          m.id === msgId && m.card
            ? { ...m, card: { ...m.card, state: 'pending' as const } }
            : m,
        ),
      )
      showToast('error', err instanceof Error ? err.message : '应用失败')
    }
  }

  async function send(textRaw?: string) {
    const text = (textRaw ?? input).trim()
    if (!text || sending) return
    setInput('')
    setMention(null)
    setSending(true)

    const mentionIds = Array.from(text.matchAll(/@\[[^\]]*\]\(([^)]+)\)/g)).map(
      (m) => m[1],
    )
    const existing = new Set(useCanvasStore.getState().nodes.map((n) => n.id))
    const focusIds = Array.from(
      new Set([...selectedNodeIds(), ...mentionIds]),
    ).filter((id) => existing.has(id))
    const anchorId = focusIds[0] ?? null
    // 发送时捕获工作流 id：回复期间切换工作流，这批操作也不能落到新画布
    const workflowId = useCanvasStore.getState().workflow.id

    const history: AgentHistoryItem[] = messages
      .filter((m) => m.role !== 'error')
      .slice(-10)
      .map((m) => ({
        role: m.role === 'user' ? ('user' as const) : ('assistant' as const),
        content: m.text,
      }))

    setMessages((ms) => [...ms, { id: nextMsgId(), role: 'user', text }])
    try {
      const res = await sendAgentMessage({ message: text, history, focusIds })
      const { valid, rejected } = validateOps(res.ops, currentGraph())
      const msgId = nextMsgId()
      const card: OpsCard | undefined =
        valid.length > 0 || rejected.length > 0
          ? {
              valid,
              rejected,
              checked: Object.fromEntries(valid.map((v) => [v.index, true])),
              state: 'pending',
              anchorId,
              workflowId,
            }
          : undefined
      const replyText =
        res.reply ||
        (card ? '已生成操作计划，请确认：' : '（模型未返回说明）')
      setMessages((ms) => [
        ...ms,
        {
          id: msgId,
          role: 'assistant',
          text: res.parseFailed
            ? `${replyText}\n\n⚠ 模型未按结构化格式输出，本次没有可应用的操作。`
            : replyText,
          card,
        },
      ])
      if (card && directApply && valid.length > 0) {
        await applyCard(msgId, card)
      }
    } catch (err) {
      const code = err instanceof AgentClientError ? err.code : undefined
      setMessages((ms) => [
        ...ms,
        {
          id: nextMsgId(),
          role: 'error',
          text: err instanceof Error ? err.message : 'Agent 调用失败',
          errorCode: code,
        },
      ])
    } finally {
      setSending(false)
      inputRef.current?.focus()
    }
  }

  function onInputKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (mention && mentionCandidates.length > 0) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const delta = e.key === 'ArrowDown' ? 1 : -1
        setMention((m) =>
          m
            ? {
                ...m,
                highlight:
                  (m.highlight + delta + mentionCandidates.length) %
                  mentionCandidates.length,
              }
            : m,
        )
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        pickMention(mentionCandidates[mention.highlight])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setMention(null)
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void send()
    }
  }

  /* --------------------------------- 渲染 --------------------------------- */

  return (
    <aside
      data-canvas-overlay=""
      className={cn(
        'fixed bottom-7 right-0 top-12 z-40 flex w-[380px] max-w-[94vw] flex-col border-l border-zinc-800 bg-zinc-950/95 shadow-2xl backdrop-blur',
        !open && 'hidden',
      )}
      aria-label="Agent 对话面板"
    >
      {/* 头部 */}
      <div className="flex items-center gap-2 border-b border-zinc-800/80 px-4 py-3">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-amber-500/25 to-fuchsia-500/25">
          <Bot className="h-4.5 w-4.5 text-amber-300" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold text-zinc-100">画布 Agent</div>
          <div className="truncate text-[11px] text-zinc-500">
            对话建节点、连线、改参、运行 · ⌘J 开关
          </div>
        </div>
        {messages.length > 0 && (
          <button
            onClick={() => setMessages([])}
            className="rounded-md p-1.5 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
            title="清空对话"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        )}
        <button
          onClick={onClose}
          className="rounded-md p-1.5 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
          title="关闭（⌘J）"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* 上下文：选中节点 */}
      <div className="border-b border-zinc-800/60 px-4 py-2">
        {selected.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-zinc-500">上下文（已选中）：</span>
            {selected.map((n) => (
              <span
                key={n.id}
                className="rounded-full border border-amber-400/40 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-200"
              >
                {n.label}
                {n.typeName && n.typeName !== n.label && (
                  <span className="ml-1 text-amber-200/50">{n.typeName}</span>
                )}
              </span>
            ))}
          </div>
        ) : (
          <div className="text-[11px] text-zinc-600">
            未选中节点；选中节点或在输入框 @ 引用，Agent 会围绕它操作
          </div>
        )}
      </div>

      {/* 消息列表 */}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {messages.length === 0 && (
          <div className="flex flex-col gap-2 pt-2">
            <p className="text-[12px] leading-relaxed text-zinc-500">
              告诉 Agent 你想搭什么，它会生成操作计划，你确认后才落到画布（整批可撤销）。
            </p>
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                onClick={() => void send(s)}
                className="rounded-xl border border-zinc-800 bg-zinc-900/60 px-3 py-2 text-left text-[12px] leading-relaxed text-zinc-300 transition hover:border-amber-400/40 hover:text-zinc-100"
              >
                {s}
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-col gap-3">
          {messages.map((m) => (
            <div
              key={m.id}
              className={cn('flex', m.role === 'user' ? 'justify-end' : 'justify-start')}
            >
              <div
                className={cn(
                  'max-w-[92%] whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-[13px] leading-relaxed',
                  m.role === 'user' &&
                    'bg-amber-500/15 text-amber-50 ring-1 ring-amber-400/30',
                  m.role === 'assistant' && 'bg-zinc-900 text-zinc-200 ring-1 ring-zinc-800',
                  m.role === 'error' && 'bg-rose-500/10 text-rose-200 ring-1 ring-rose-400/30',
                )}
              >
                {m.text}
                {(m.errorCode === 'NO_LLM_PROVIDER' ||
                  m.errorCode === 'NO_LLM_MODEL') && (
                  <button
                    onClick={() => setSettingsOpen(true)}
                    className="mt-2 flex items-center gap-1.5 rounded-lg bg-rose-400/15 px-2.5 py-1.5 text-[12px] font-medium text-rose-100 transition hover:bg-rose-400/25"
                  >
                    <Settings className="h-3.5 w-3.5" />
                    打开设置配置文本模型
                  </button>
                )}
                {m.card && (
                  <OpsCardView
                    card={m.card}
                    onToggle={(index) =>
                      setMessages((ms) =>
                        ms.map((x) =>
                          x.id === m.id && x.card
                            ? {
                                ...x,
                                card: {
                                  ...x.card,
                                  checked: {
                                    ...x.card.checked,
                                    [index]: !x.card.checked[index],
                                  },
                                },
                              }
                            : x,
                        ),
                      )
                    }
                    onApply={() => void applyCard(m.id, m.card!)}
                    onDismiss={() =>
                      setMessages((ms) =>
                        ms.map((x) =>
                          x.id === m.id && x.card
                            ? { ...x, card: { ...x.card, state: 'dismissed' as const } }
                            : x,
                        ),
                      )
                    }
                  />
                )}
              </div>
            </div>
          ))}
          {sending && (
            <div className="flex items-center gap-2 text-[12px] text-zinc-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Agent 思考中…
            </div>
          )}
        </div>
      </div>

      {/* 输入区 */}
      <div className="border-t border-zinc-800/80 px-4 py-3">
        <div className="relative">
          {mention && mentionCandidates.length > 0 && (
            <div className="absolute bottom-full left-0 z-10 mb-2 w-72 overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl">
              <div className="border-b border-zinc-800 px-3 py-1.5 text-[11px] text-zinc-500">
                引用节点（↑↓ 选择，Enter 确认）
              </div>
              {mentionCandidates.map((n, i) => (
                <button
                  key={n.id}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    pickMention(n)
                  }}
                  className={cn(
                    'flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] transition',
                    i === mention.highlight
                      ? 'bg-amber-500/15 text-amber-100'
                      : 'text-zinc-300 hover:bg-zinc-800',
                  )}
                >
                  <AtSign className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                  <span className="min-w-0 flex-1 truncate">{n.label}</span>
                  {n.typeName && n.typeName !== n.label && (
                    <span className="shrink-0 text-[11px] text-zinc-500">{n.typeName}</span>
                  )}
                </button>
              ))}
            </div>
          )}
          <textarea
            ref={inputRef}
            value={input}
            rows={3}
            maxLength={4000}
            placeholder="描述你想搭的工作流…（@ 引用节点，Enter 发送，Shift+Enter 换行）"
            onChange={(e) => handleInputChange(e.target.value, e.target.selectionStart ?? 0)}
            onKeyDown={onInputKeyDown}
            className="w-full resize-none rounded-xl border border-zinc-800 bg-zinc-900/80 px-3 py-2.5 pr-11 text-[13px] leading-relaxed text-zinc-100 outline-none transition placeholder:text-zinc-600 focus:border-amber-400/50"
          />
          <button
            onClick={() => void send()}
            disabled={sending || !input.trim()}
            className="absolute bottom-2.5 right-2.5 flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-r from-amber-500 to-orange-500 text-zinc-950 transition hover:from-amber-400 hover:to-orange-400 disabled:cursor-not-allowed disabled:opacity-40"
            title="发送（Enter）"
          >
            {sending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
          </button>
        </div>
        <label className="mt-2 flex cursor-pointer items-center gap-2 text-[11px] text-zinc-500">
          <input
            type="checkbox"
            checked={directApply}
            onChange={(e) => setDirectApply(e.target.checked)}
            className="h-3.5 w-3.5 accent-amber-500"
          />
          直接应用（跳过预览确认；删除/运行操作也会立即执行）
        </label>
      </div>
    </aside>
  )
}

/* ------------------------------ 操作预览卡片 ------------------------------ */

function OpsCardView({
  card,
  onToggle,
  onApply,
  onDismiss,
}: {
  card: OpsCard
  onToggle: (index: number) => void
  onApply: () => void
  onDismiss: () => void
}) {
  const chosenCount = card.valid.filter((v) => card.checked[v.index]).length
  const hasRun = card.valid.some((v) => v.op.op === 'run' && card.checked[v.index])
  const interactive = card.state === 'pending'

  return (
    <div className="mt-2.5 rounded-xl border border-zinc-700/80 bg-zinc-950/70 p-2.5">
      <div className="mb-1.5 text-[11px] font-medium text-zinc-400">
        操作计划（{card.valid.length} 项可应用
        {card.rejected.length > 0 ? `，${card.rejected.length} 项被校验拒绝` : ''}）
      </div>
      <div className="flex flex-col gap-1">
        {card.valid.map((v) => (
          <label
            key={v.index}
            className={cn(
              'flex items-start gap-2 rounded-lg px-2 py-1.5 text-[12px] leading-relaxed',
              interactive ? 'cursor-pointer hover:bg-zinc-900' : 'opacity-80',
              v.op.op === 'remove' ? 'text-rose-300' : 'text-zinc-200',
            )}
          >
            <input
              type="checkbox"
              disabled={!interactive}
              checked={!!card.checked[v.index]}
              onChange={() => onToggle(v.index)}
              className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-amber-500"
            />
            <span className="min-w-0 break-words">{v.description}</span>
          </label>
        ))}
        {card.rejected.map((r) => (
          <div
            key={r.index}
            className="flex items-start gap-2 rounded-lg px-2 py-1.5 text-[12px] leading-relaxed text-zinc-500"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
            <span className="min-w-0 break-words">已拒绝：{r.reason}</span>
          </div>
        ))}
      </div>

      {card.state === 'pending' && (
        <>
          {hasRun && (
            <div className="mt-1.5 px-2 text-[11px] text-amber-300/90">
              含运行操作：应用后将立即调用生成服务，可能产生供应商费用。
            </div>
          )}
          <div className="mt-2 flex items-center gap-2">
            <button
              onClick={onApply}
              disabled={chosenCount === 0}
              className="rounded-lg bg-gradient-to-r from-amber-500 to-orange-500 px-3 py-1.5 text-[12px] font-semibold text-zinc-950 transition hover:from-amber-400 hover:to-orange-400 disabled:cursor-not-allowed disabled:opacity-40"
            >
              应用所选（{chosenCount}）
            </button>
            <button
              onClick={onDismiss}
              className="rounded-lg px-3 py-1.5 text-[12px] text-zinc-400 transition hover:bg-zinc-900 hover:text-zinc-200"
            >
              忽略
            </button>
          </div>
        </>
      )}
      {card.state === 'applying' && (
        <div className="mt-2 flex items-center gap-2 px-2 text-[12px] text-zinc-400">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          应用中…
        </div>
      )}
      {card.state === 'applied' && (
        <div className="mt-2 px-2 text-[12px] text-emerald-300">
          <span className="flex items-center gap-1.5">
            <Check className="h-3.5 w-3.5" />
            已应用 {card.appliedCount ?? 0} 项（Ctrl+Z 可整批撤销）
          </span>
          {card.dropped && card.dropped.length > 0 && (
            <span className="mt-1 block text-rose-300">
              跳过 {card.dropped.length} 项：
              {card.dropped.map((d) => `${d.description}（${d.reason}）`).join('；')}
            </span>
          )}
        </div>
      )}
      {card.state === 'dismissed' && (
        <div className="mt-2 px-2 text-[12px] text-zinc-500">已忽略，未改动画布</div>
      )}
    </div>
  )
}
