import { NextRequest, NextResponse } from 'next/server'
import { getProviderConfig } from '@/lib/ai-canvas/provider-config'
import { callChat } from '@/lib/ai-canvas/provider-protocol'
import {
  buildAgentSystemPrompt,
  parseAgentResponse,
  type AgentGraph,
} from '@/lib/ai-canvas/agent-ops'

/**
 * Agent 对话驱动画布 API
 *
 * POST { message, history?, canvas?, focusIds? }
 *   → { reply, ops, parseFailed, model }
 *
 * 复用供应商配置的 llm 能力路由（getProviderConfig('llm')）调模型
 * （OpenAI 兼容 / Anthropic / Gemini 三协议由 callChat 统一适配）。
 * 未配置供应商/Key/模型时返回明确错误引导去设置，绝不伪造回复、
 * 不回落内置模型冒充 Agent。
 */

const MAX_MESSAGE_LEN = 4000
const MAX_HISTORY = 10
const MAX_CANVAS_NODES = 200
const MAX_CANVAS_EDGES = 400

interface HistoryItem {
  role: 'user' | 'assistant'
  content: string
}

function sanitizeHistory(raw: unknown): HistoryItem[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter(
      (h): h is HistoryItem =>
        !!h &&
        typeof h === 'object' &&
        ((h as HistoryItem).role === 'user' || (h as HistoryItem).role === 'assistant') &&
        typeof (h as HistoryItem).content === 'string',
    )
    .slice(-MAX_HISTORY)
    .map((h) => ({ role: h.role, content: h.content.slice(0, MAX_MESSAGE_LEN) }))
}

function sanitizeCanvas(raw: unknown): AgentGraph {
  if (!raw || typeof raw !== 'object') return { nodes: [], edges: [] }
  const c = raw as { nodes?: unknown; edges?: unknown }
  const nodes = Array.isArray(c.nodes) ? c.nodes.slice(0, MAX_CANVAS_NODES) : []
  const edges = Array.isArray(c.edges) ? c.edges.slice(0, MAX_CANVAS_EDGES) : []
  // 仅保留构建提示词所需字段，丢弃客户端塞入的其它内容
  return {
    nodes: nodes
      .filter((n) => !!n && typeof n === 'object' && typeof (n as { id?: unknown }).id === 'string')
      .map((n) => {
        const node = n as AgentGraph['nodes'][number]
        return {
          id: node.id,
          type: typeof node.type === 'string' ? node.type : '',
          position: {
            x: Number(node.position?.x) || 0,
            y: Number(node.position?.y) || 0,
          },
          selected: !!node.selected,
          data: {
            label: typeof node.data?.label === 'string' ? node.data.label : undefined,
            params:
              node.data?.params && typeof node.data.params === 'object'
                ? node.data.params
                : {},
            runState: node.data?.runState ?? 'idle',
            outputs:
              node.data?.outputs && typeof node.data.outputs === 'object'
                ? node.data.outputs
                : {},
            error: typeof node.data?.error === 'string' ? node.data.error : undefined,
          },
        }
      }),
    edges: edges
      .filter(
        (e) =>
          !!e &&
          typeof e === 'object' &&
          typeof (e as { source?: unknown }).source === 'string' &&
          typeof (e as { target?: unknown }).target === 'string',
      )
      .map((e) => {
        const edge = e as AgentGraph['edges'][number]
        return {
          id: typeof edge.id === 'string' ? edge.id : '',
          source: edge.source,
          target: edge.target,
          sourceHandle: typeof edge.sourceHandle === 'string' ? edge.sourceHandle : null,
          targetHandle: typeof edge.targetHandle === 'string' ? edge.targetHandle : null,
        }
      }),
  }
}

export async function POST(req: NextRequest) {
  let body: {
    message?: unknown
    history?: unknown
    canvas?: unknown
    focusIds?: unknown
  }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: '请求体不是合法 JSON' }, { status: 400 })
  }

  const message = typeof body.message === 'string' ? body.message.trim() : ''
  if (!message) {
    return NextResponse.json({ error: '消息不能为空' }, { status: 400 })
  }
  if (message.length > MAX_MESSAGE_LEN) {
    return NextResponse.json(
      { error: `消息过长（上限 ${MAX_MESSAGE_LEN} 字）` },
      { status: 400 },
    )
  }

  const cfg = await getProviderConfig('llm')
  if (!cfg) {
    return NextResponse.json(
      {
        error:
          '尚未配置文本模型供应商：请打开「设置 → 模型供应商」，添加供应商并填写 API Key，再为「文本」能力选择模型后重试。',
        code: 'NO_LLM_PROVIDER',
      },
      { status: 400 },
    )
  }
  if (!cfg.model.trim()) {
    return NextResponse.json(
      {
        error:
          '文本能力尚未选择模型：请打开「设置 → 模型供应商」，为「文本」能力拉取并选择一个模型后重试。',
        code: 'NO_LLM_MODEL',
      },
      { status: 400 },
    )
  }

  const canvas = sanitizeCanvas(body.canvas)
  const focusIds = Array.isArray(body.focusIds)
    ? body.focusIds.filter((x): x is string => typeof x === 'string').slice(0, 20)
    : []
  const history = sanitizeHistory(body.history)

  const system = buildAgentSystemPrompt(canvas, focusIds)
  const user = [
    ...history.map((h) => `${h.role === 'user' ? '用户' : '助手'}：${h.content}`),
    `用户：${message}`,
  ].join('\n')

  try {
    const text = await callChat(cfg, {
      model: cfg.model,
      system,
      user,
      temperature: 0.3,
      maxTokens: 4096,
    })
    const parsed = parseAgentResponse(text)
    return NextResponse.json({
      reply: parsed.reply,
      ops: parsed.ops,
      parseFailed: parsed.parseFailed,
      model: cfg.model,
      accountName: cfg.accountName ?? null,
    })
  } catch (err) {
    // callChat/protocolError 已把上游错误翻译为中文且不回显密钥
    const msg = err instanceof Error ? err.message : String(err)
    console.error('[agent] LLM 调用失败:', msg)
    return NextResponse.json(
      { error: `Agent 模型调用失败：${msg}`, code: 'LLM_CALL_FAILED' },
      { status: 502 },
    )
  }
}
