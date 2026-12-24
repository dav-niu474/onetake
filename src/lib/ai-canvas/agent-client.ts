'use client'

/**
 * Agent 驱动画布 —— 客户端调用与应用
 *
 * - sendAgentMessage：把消息 + 画布快照 + 焦点节点发给 /api/agent
 * - applyAgentOps：整批操作一次 commit()（可撤销）后落画布，
 *   run 操作随后调现有 executor 入口（runNode / runWorkflow）
 *
 * 注意：store 的 addNode/onConnect/removeNode 各自 commit，
 * 整批应用不能逐个调用它们，故走 agent-ops 纯函数算出新图后
 * 一次 setState —— 撤销栈只进一份快照。
 */
import { useCanvasStore } from './store'
import { runNode, runWorkflow } from './executor'
import {
  applyOpsToGraph,
  validateOps,
  type AgentGraph,
  type ValidatedOp,
} from './agent-ops'

export interface AgentHistoryItem {
  role: 'user' | 'assistant'
  content: string
}

export interface AgentReply {
  reply: string
  ops: unknown[]
  parseFailed: boolean
  model: string
  accountName: string | null
}

export class AgentClientError extends Error {
  code: string
  constructor(message: string, code = 'AGENT_ERROR') {
    super(message)
    this.name = 'AgentClientError'
    this.code = code
  }
}

/** 从 store 取当前画布快照（校验/请求共用同一份） */
export function currentGraph(): AgentGraph {
  const { nodes, edges, groups } = useCanvasStore.getState()
  return { nodes, edges, groups }
}

/** 当前选中节点 id（画布多选态；selectedNodeId 仅作兜底） */
export function selectedNodeIds(): string[] {
  const { nodes, selectedNodeId } = useCanvasStore.getState()
  const ids = nodes.filter((n) => n.selected).map((n) => n.id)
  if (ids.length === 0 && selectedNodeId && nodes.some((n) => n.id === selectedNodeId)) {
    return [selectedNodeId]
  }
  return ids
}

export async function sendAgentMessage(input: {
  message: string
  history: AgentHistoryItem[]
  focusIds: string[]
}): Promise<AgentReply> {
  const { nodes, edges } = currentGraph()
  let res: Response
  try {
    res = await fetch('/api/agent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: input.message,
        history: input.history,
        focusIds: input.focusIds,
        canvas: {
          nodes: nodes.map((n) => ({
            id: n.id,
            type: n.type,
            position: n.position,
            selected: !!n.selected,
            data: {
              label: n.data.label,
              params: n.data.params,
              runState: n.data.runState,
              outputs: n.data.outputs,
              error: n.data.error,
            },
          })),
          edges: edges.map((e) => ({
            id: e.id,
            source: e.source,
            target: e.target,
            sourceHandle: e.sourceHandle ?? null,
            targetHandle: e.targetHandle ?? null,
          })),
        },
      }),
    })
  } catch {
    throw new AgentClientError('无法连接 Agent 服务，请检查网络后重试', 'NETWORK')
  }
  const j = (await res.json().catch(() => null)) as
    | (Partial<AgentReply> & { error?: string; code?: string })
    | null
  if (!res.ok || !j) {
    throw new AgentClientError(
      j?.error || `Agent 服务异常（HTTP ${res.status}）`,
      j?.code || 'AGENT_ERROR',
    )
  }
  return {
    reply: typeof j.reply === 'string' ? j.reply : '',
    ops: Array.isArray(j.ops) ? j.ops : [],
    parseFailed: !!j.parseFailed,
    model: typeof j.model === 'string' ? j.model : '',
    accountName: j.accountName ?? null,
  }
}

let agentNodeCounter = 0
function makeAgentNodeId(): string {
  agentNodeCounter += 1
  return `n_${Date.now().toString(36)}_a${agentNodeCounter}`
}

export interface ApplyOutcome {
  /** 实际应用的操作数 */
  applied: number
  /** 应用时复检被剔除的操作（画布在预览期间被改动等） */
  dropped: { description: string; reason: string }[]
  createdCount: number
}

/**
 * 应用一批已校验操作：
 * 1. 以当前画布为准复检（预览期间用户可能已改画布），失效项剔除并回报；
 * 2. 有结构变更时整批一次 commit() 后 setState（一次撤销全回滚）；
 * 3. run 操作在落图后依次调 executor（runNode/runWorkflow）。
 */
export async function applyAgentOps(
  ops: ValidatedOp[],
  anchorId?: string | null,
  expectedWorkflowId?: string | null,
): Promise<ApplyOutcome> {
  const store0 = useCanvasStore.getState()
  // 运行中改图会与执行编排互相踩踏（节点增删/连线变化），明确拒绝、等跑完再应用
  if (store0.running) {
    throw new Error('工作流运行中，暂不能应用 Agent 操作，请等运行结束后再应用')
  }
  // 这批操作是针对生成时的工作流规划的，切换后应用会落到错误的画布上
  if (
    expectedWorkflowId !== undefined &&
    store0.workflow.id !== expectedWorkflowId
  ) {
    throw new Error(
      '工作流已切换，这批操作是针对之前的工作流生成的，已拒绝应用，请重新发送',
    )
  }
  const graph = currentGraph()
  // 复检：把归一化操作再过一遍校验（引用已是真实 id / ref，语义不变）
  const recheck = validateOps(
    ops.map((v) => v.op),
    graph,
  )
  const dropped = recheck.rejected.map((r) => ({
    description: ops[r.index]?.description ?? `操作 ${r.index + 1}`,
    reason: r.reason,
  }))
  const finalOps = recheck.valid
  if (finalOps.length === 0) {
    return { applied: 0, dropped, createdCount: 0 }
  }

  const result = applyOpsToGraph(graph, finalOps, {
    anchorId: anchorId ?? selectedNodeIds()[0] ?? null,
    makeId: makeAgentNodeId,
  })

  const store = useCanvasStore.getState()
  if (result.changed) {
    store.commit()
    useCanvasStore.setState({
      // 结构与 store 的 Node/Edge 一致（原节点对象透传，仅字段增删）
      nodes: result.nodes as typeof store.nodes,
      edges: result.edges as typeof store.edges,
      groups: result.groups,
      dirty: true,
      selectedNodeId: result.selectedNodeId ?? store.selectedNodeId,
    })
  }

  for (const target of result.runTargets) {
    if (target === null) await runWorkflow()
    else await runNode(target)
  }

  return {
    applied: finalOps.length,
    dropped,
    createdCount: Object.keys(result.createdIds).length,
  }
}
