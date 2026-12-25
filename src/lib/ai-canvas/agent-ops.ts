/**
 * Agent 驱动画布 —— 结构化操作的纯逻辑层
 *
 * 职责（无 React / zustand / 网络依赖，可被 bun test 直接测）：
 * - 定义 Agent 操作协议（addNode/connect/setParam/setLabel/run/remove/move）
 * - validateOps：按顺序模拟校验（节点类型存在、端口类型匹配、引用存在、
 *   参数白名单与取值合法、连线不成环…），产出可预览清单 + 逐条拒绝原因
 * - applyOpsToGraph：把校验通过的操作应用到图快照，返回新图（整批一次
 *   commit 由调用方负责）；新节点自动布局避重叠
 * - 构建系统提示词（节点目录 + 画布摘要 + 选中/@引用详情）
 * - parseAgentResponse：从模型输出中提取 { reply, ops } JSON
 */
import {
  CATEGORY_META,
  NODE_SPECS,
  estimateSpecHeight,
  createNodeData,
  defaultNodeLabel,
  isConnectionValid,
  type CanvasNodeData,
  type ParamField,
} from './types'

/* --------------------------------- 操作协议 --------------------------------- */

export type AgentOp =
  | {
      op: 'addNode'
      /** 本批内引用名，后续操作用它（或 $ref）指代新节点 */
      ref?: string
      type: string
      label?: string
      params?: Record<string, unknown>
      position?: { x: number; y: number }
    }
  | {
      op: 'connect'
      source: string
      sourceHandle?: string
      target: string
      targetHandle?: string
    }
  | { op: 'setParam'; node: string; key: string; value: unknown }
  | { op: 'setLabel'; node: string; label: string }
  | { op: 'run'; node?: string }
  | { op: 'remove'; node: string }
  | { op: 'move'; node: string; position: { x: number; y: number } }

export const AGENT_OP_KINDS = [
  'addNode',
  'connect',
  'setParam',
  'setLabel',
  'run',
  'remove',
  'move',
] as const

/** 单批操作上限，防止模型失控刷爆画布 */
export const MAX_AGENT_OPS = 40
const MAX_TEXT_PARAM_LEN = 4000
const MAX_LABEL_LEN = 60

/* ------------------------------- 图快照结构 ------------------------------- */
/* 与 store 的 Node<CanvasNodeData>[] / Edge[] / CanvasGroup[] 结构兼容，
   但不引入 @xyflow 类型，保持纯逻辑可测。 */

export interface AgentGraphNode {
  id: string
  type?: string
  position: { x: number; y: number }
  data: CanvasNodeData
  selected?: boolean
  hidden?: boolean
  measured?: { width?: number; height?: number }
  [key: string]: unknown
}

export interface AgentGraphEdge {
  id: string
  source: string
  target: string
  sourceHandle?: string | null
  targetHandle?: string | null
  [key: string]: unknown
}

export interface AgentGraphGroup {
  id: string
  name: string
  color: string
  nodeIds: string[]
  collapsed?: boolean
}

export interface AgentGraph {
  nodes: AgentGraphNode[]
  edges: AgentGraphEdge[]
  groups?: AgentGraphGroup[]
}

/* --------------------------------- 校验结果 --------------------------------- */

export interface ValidatedOp {
  /** 在原始 ops 数组中的下标 */
  index: number
  /** 归一化后的操作（connect 已补全端口、引用保持原样待 apply 解析） */
  op: AgentOp
  /** 面向用户的预览描述 */
  description: string
}

export interface RejectedOp {
  index: number
  op: unknown
  reason: string
}

export interface ValidateResult {
  valid: ValidatedOp[]
  rejected: RejectedOp[]
}

/* ------------------------------ 模拟校验上下文 ------------------------------ */

interface SimNode {
  /** 真实 id，或新节点的 ref 占位 */
  id: string
  type: string
  label: string
  params: Record<string, unknown>
  isNew: boolean
}

interface SimContext {
  /** id/ref → 节点（已删除的不在其中） */
  nodes: Map<string, SimNode>
  /** ref → 占位 id（即 ref 本身） */
  refs: Map<string, string>
  edges: { source: string; sourceHandle: string; target: string; targetHandle: string }[]
  /** 各类型已存在数量（生成默认标签序号） */
  typeCounts: Map<string, number>
}

function nodeLabel(n: AgentGraphNode): string {
  return n.data?.label?.trim() || NODE_SPECS[n.type ?? '']?.name || n.type || n.id
}

function buildSim(graph: AgentGraph): SimContext {
  const nodes = new Map<string, SimNode>()
  const typeCounts = new Map<string, number>()
  for (const n of graph.nodes) {
    const type = n.type ?? ''
    nodes.set(n.id, {
      id: n.id,
      type,
      label: nodeLabel(n),
      params: { ...(n.data?.params ?? {}) },
      isNew: false,
    })
    typeCounts.set(type, (typeCounts.get(type) ?? 0) + 1)
  }
  return {
    nodes,
    refs: new Map(),
    edges: graph.edges.map((e) => ({
      source: e.source,
      sourceHandle: e.sourceHandle ?? '',
      target: e.target,
      targetHandle: e.targetHandle ?? '',
    })),
    typeCounts,
  }
}

/** 解析引用：支持真实 id、本批 ref、$ref 三种写法 */
function resolveRef(sim: SimContext, raw: unknown): SimNode | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const key = raw.trim()
  const bare = key.startsWith('$') ? key.slice(1) : key
  const refTarget = sim.refs.get(bare)
  if (refTarget) return sim.nodes.get(refTarget) ?? null
  return sim.nodes.get(key) ?? sim.nodes.get(bare) ?? null
}

function refError(raw: unknown): string {
  return `引用的节点不存在或已被删除：${String(raw)}（只能引用画布现有节点 id，或本批 addNode 声明的 ref）`
}

/* ------------------------------- 参数白名单 ------------------------------- */

function validateParamValue(field: ParamField, value: unknown): string | null {
  switch (field.type) {
    case 'textarea':
    case 'text':
      if (typeof value !== 'string') return `参数「${field.key}」应为字符串`
      if (value.length > MAX_TEXT_PARAM_LEN)
        return `参数「${field.key}」过长（上限 ${MAX_TEXT_PARAM_LEN} 字）`
      return null
    case 'select': {
      if (typeof value !== 'string') return `参数「${field.key}」应为字符串选项值`
      const allowed = (field.options ?? []).map((o) => o.value)
      if (allowed.length > 0 && !allowed.includes(value))
        return `参数「${field.key}」取值「${value}」不在可选范围：${allowed.join(' / ')}`
      return null
    }
    case 'slider': {
      if (typeof value !== 'number' || !Number.isFinite(value))
        return `参数「${field.key}」应为数字`
      if (field.min !== undefined && value < field.min)
        return `参数「${field.key}」=${value} 小于下限 ${field.min}`
      if (field.max !== undefined && value > field.max)
        return `参数「${field.key}」=${value} 大于上限 ${field.max}`
      return null
    }
    case 'switch':
      if (typeof value !== 'boolean') return `参数「${field.key}」应为布尔值`
      return null
    default:
      return `参数「${field.key}」类型不受支持`
  }
}

/** 校验一组参数是否全在白名单内且取值合法；返回首个错误或 null */
function validateParams(
  type: string,
  params: Record<string, unknown>,
): string | null {
  const spec = NODE_SPECS[type]
  if (!spec) return `未知节点类型：${type}`
  for (const [key, value] of Object.entries(params)) {
    const field = spec.params.find((p) => p.key === key)
    if (!field)
      return `节点「${spec.name}」没有参数「${key}」（可用：${spec.params.map((p) => p.key).join(' / ') || '无'}）`
    const err = validateParamValue(field, value)
    if (err) return err
  }
  return null
}

function isFinitePos(p: unknown): p is { x: number; y: number } {
  if (!p || typeof p !== 'object') return false
  const pos = p as { x?: unknown; y?: unknown }
  return (
    typeof pos.x === 'number' &&
    Number.isFinite(pos.x) &&
    typeof pos.y === 'number' &&
    Number.isFinite(pos.y)
  )
}

function fmtValue(v: unknown): string {
  if (typeof v === 'string') return v.length > 40 ? `「${v.slice(0, 40)}…」` : `「${v}」`
  return String(v)
}

/** 连线成环检测：target 能否沿现有边到达 source */
function wouldCycle(
  edges: SimContext['edges'],
  source: string,
  target: string,
): boolean {
  const adj = new Map<string, string[]>()
  for (const e of edges) {
    const arr = adj.get(e.source) ?? []
    arr.push(e.target)
    adj.set(e.source, arr)
  }
  const seen = new Set<string>([target])
  const stack = [target]
  while (stack.length) {
    const cur = stack.pop()!
    if (cur === source) return true
    for (const next of adj.get(cur) ?? []) {
      if (!seen.has(next)) {
        seen.add(next)
        stack.push(next)
      }
    }
  }
  return false
}

/* --------------------------------- 校验主入口 -------------------------------- */

export function validateOps(rawOps: unknown, graph: AgentGraph): ValidateResult {
  const valid: ValidatedOp[] = []
  const rejected: RejectedOp[] = []
  if (!Array.isArray(rawOps)) {
    return {
      valid,
      rejected: [{ index: -1, op: rawOps, reason: '操作列表不是数组' }],
    }
  }
  const sim = buildSim(graph)

  rawOps.forEach((raw, index) => {
    const reject = (reason: string) => rejected.push({ index, op: raw, reason })
    if (index >= MAX_AGENT_OPS) {
      reject(`超出单批操作上限（${MAX_AGENT_OPS} 条），已忽略`)
      return
    }
    if (!raw || typeof raw !== 'object') {
      reject('操作不是对象')
      return
    }
    const o = raw as Record<string, unknown>
    const kind = o.op
    if (typeof kind !== 'string' || !(AGENT_OP_KINDS as readonly string[]).includes(kind)) {
      reject(`未知操作类型：${String(kind)}（可用：${AGENT_OP_KINDS.join(' / ')}）`)
      return
    }

    switch (kind as AgentOp['op']) {
      case 'addNode': {
        const type = typeof o.type === 'string' ? o.type : ''
        const spec = NODE_SPECS[type]
        if (!spec) {
          reject(
            `未知节点类型：${String(o.type)}（可用：${Object.values(NODE_SPECS)
              .filter((sp) => !sp.hidden)
              .map((sp) => sp.type)
              .join(' / ')}）`,
          )
          return
        }
        const ref = typeof o.ref === 'string' && o.ref.trim() ? o.ref.trim() : undefined
        if (ref && (sim.refs.has(ref) || sim.nodes.has(ref))) {
          reject(`ref「${ref}」与已有节点/ref 重复`)
          return
        }
        const label =
          typeof o.label === 'string' && o.label.trim()
            ? o.label.trim().slice(0, MAX_LABEL_LEN)
            : undefined
        const params =
          o.params && typeof o.params === 'object' && !Array.isArray(o.params)
            ? (o.params as Record<string, unknown>)
            : undefined
        if (o.params !== undefined && !params) {
          reject('addNode.params 应为对象')
          return
        }
        if (params) {
          const err = validateParams(type, params)
          if (err) {
            reject(err)
            return
          }
        }
        if (o.position !== undefined && !isFinitePos(o.position)) {
          reject('addNode.position 应为 {x, y} 数字坐标')
          return
        }
        const count = (sim.typeCounts.get(type) ?? 0) + 1
        sim.typeCounts.set(type, count)
        const simId = ref ?? `__new_${index}`
        const displayLabel = label ?? defaultNodeLabel(type, count)
        sim.nodes.set(simId, {
          id: simId,
          type,
          label: displayLabel,
          params: { ...createNodeData(type).params, ...(params ?? {}) },
          isNew: true,
        })
        if (ref) sim.refs.set(ref, simId)
        const op: AgentOp = {
          op: 'addNode',
          ref: ref ?? simId,
          type,
          label,
          params,
          position: isFinitePos(o.position) ? o.position : undefined,
        }
        valid.push({
          index,
          op,
          description: `新建「${spec.name}」节点「${displayLabel}」${
            params && Object.keys(params).length
              ? `（${Object.entries(params)
                  .map(([k, v]) => `${k}=${fmtValue(v)}`)
                  .join('，')}）`
              : ''
          }`,
        })
        return
      }

      case 'connect': {
        const src = resolveRef(sim, o.source)
        if (!src) {
          reject(refError(o.source))
          return
        }
        const tgt = resolveRef(sim, o.target)
        if (!tgt) {
          reject(refError(o.target))
          return
        }
        if (src.id === tgt.id) {
          reject('不能把节点连到自己')
          return
        }
        const srcSpec = NODE_SPECS[src.type]
        const tgtSpec = NODE_SPECS[tgt.type]
        if (!srcSpec || !tgtSpec) {
          reject('源/目标节点类型未知，无法连线')
          return
        }
        let sourceHandle =
          typeof o.sourceHandle === 'string' && o.sourceHandle ? o.sourceHandle : undefined
        let targetHandle =
          typeof o.targetHandle === 'string' && o.targetHandle ? o.targetHandle : undefined
        // 端口省略时按数据类型推断唯一匹配（跳过 hidden 旧端口；
        // material/asset 只从 assetKind 激活的输出连出）
        if (!sourceHandle && !targetHandle) {
          const srcDataForInfer: CanvasNodeData = {
            params: src.params,
            runState: 'idle',
            outputs: {},
          }
          const pairs = srcSpec.outputs
            .filter((out) => !out.hidden)
            .flatMap((out) =>
              tgtSpec.inputs
                .filter(
                  (inp) =>
                    !inp.hidden &&
                    inp.kind === out.kind &&
                    isConnectionValid(
                      { type: src.type, handleId: out.id },
                      { type: tgt.type, handleId: inp.id },
                      srcDataForInfer,
                    ),
                )
                .map((inp) => ({ out, inp })),
            )
          if (pairs.length === 0) {
            reject(
              `「${src.label}」的输出（${srcSpec.outputs.map((p) => `${p.id}:${p.kind}`).join(' / ') || '无'}）与「${tgt.label}」的输入（${tgtSpec.inputs.map((p) => `${p.id}:${p.kind}`).join(' / ') || '无'}）没有类型匹配的端口`,
            )
            return
          }
          sourceHandle = pairs[0].out.id
          targetHandle = pairs[0].inp.id
        } else if (!sourceHandle) {
          const inp = tgtSpec.inputs.find((i) => i.id === targetHandle)
          if (!inp) {
            reject(`「${tgt.label}」没有输入端口「${targetHandle}」`)
            return
          }
          const out = srcSpec.outputs.find((p) => !p.hidden && p.kind === inp.kind)
          if (!out) {
            reject(`「${src.label}」没有 ${inp.kind} 类型的输出端口`)
            return
          }
          sourceHandle = out.id
        } else if (!targetHandle) {
          const out = srcSpec.outputs.find((p) => p.id === sourceHandle)
          if (!out) {
            reject(`「${src.label}」没有输出端口「${sourceHandle}」`)
            return
          }
          const inp = tgtSpec.inputs.find((i) => !i.hidden && i.kind === out.kind)
          if (!inp) {
            reject(`「${tgt.label}」没有 ${out.kind} 类型的输入端口`)
            return
          }
          targetHandle = inp.id
        }
        const srcData: CanvasNodeData = {
          params: src.params,
          runState: 'idle',
          outputs: {},
        }
        if (
          !isConnectionValid(
            { type: src.type, handleId: sourceHandle! },
            { type: tgt.type, handleId: targetHandle! },
            srcData,
          )
        ) {
          const out = srcSpec.outputs.find((p) => p.id === sourceHandle)
          const inp = tgtSpec.inputs.find((i) => i.id === targetHandle)
          reject(
            !out
              ? `「${src.label}」没有输出端口「${sourceHandle}」`
              : !inp
                ? `「${tgt.label}」没有输入端口「${targetHandle}」`
                : (src.type === 'asset' || src.type === 'material') &&
                    out.kind !== String(src.params.assetKind ?? 'image')
                  ? `素材节点当前类型为 ${String(src.params.assetKind ?? 'image')}，不能从 ${out.kind} 端口连出`
                  : `端口类型不匹配：${src.label}.${sourceHandle}（${out.kind}）→ ${tgt.label}.${targetHandle}（${inp.kind}）`,
          )
          return
        }
        if (
          sim.edges.some(
            (e) =>
              e.source === src.id &&
              e.sourceHandle === sourceHandle &&
              e.target === tgt.id &&
              e.targetHandle === targetHandle,
          )
        ) {
          reject(`「${src.label}」→「${tgt.label}」的这条连线已存在`)
          return
        }
        if (wouldCycle(sim.edges, src.id, tgt.id)) {
          reject(`连线「${src.label}」→「${tgt.label}」会形成环路，工作流无法执行`)
          return
        }
        const targetPort = tgtSpec.inputs.find((i) => i.id === targetHandle)
        const replaces =
          !targetPort?.multiple &&
          sim.edges.some(
            (e) => e.target === tgt.id && e.targetHandle === targetHandle,
          )
        // 与画布 onConnect 一致：普通端口同一目标输入仅保留一条连线；
        // multiple 端口多线汇入，保留已有连线
        if (!targetPort?.multiple) {
          sim.edges = sim.edges.filter(
            (e) => !(e.target === tgt.id && e.targetHandle === targetHandle),
          )
        }
        sim.edges.push({
          source: src.id,
          sourceHandle: sourceHandle!,
          target: tgt.id,
          targetHandle: targetHandle!,
        })
        valid.push({
          index,
          op: {
            op: 'connect',
            source: src.id,
            sourceHandle,
            target: tgt.id,
            targetHandle,
          },
          description: `连线「${src.label}」.${sourceHandle} →「${tgt.label}」.${targetHandle}${replaces ? '（替换该输入端口已有连线）' : targetPort?.multiple ? '（多线汇入）' : ''}`,
        })
        return
      }

      case 'setParam': {
        const node = resolveRef(sim, o.node)
        if (!node) {
          reject(refError(o.node))
          return
        }
        const key = typeof o.key === 'string' ? o.key : ''
        const err = validateParams(node.type, { [key]: o.value })
        if (err) {
          reject(err)
          return
        }
        // 素材类型切换会改变激活的输出端口：已有连线若与新类型不合法则拒绝，
        // 不能留下一条类型对不上的连线让下游拿到错误素材
        if ((node.type === 'asset' || node.type === 'material') && key === 'assetKind') {
          const nextParams = { ...node.params, assetKind: o.value }
          const badEdges = sim.edges.filter((e) => {
            if (e.source !== node.id) return false
            const tgt = sim.nodes.get(e.target)
            if (!tgt) return false
            return !isConnectionValid(
              { type: node.type, handleId: e.sourceHandle },
              { type: tgt.type, handleId: e.targetHandle },
              { params: nextParams, runState: 'idle', outputs: {} },
            )
          })
          if (badEdges.length > 0) {
            const names = badEdges
              .map((e) => `「${node.label}」.${e.sourceHandle} →「${sim.nodes.get(e.target)?.label ?? e.target}」.${e.targetHandle}`)
              .join('、')
            reject(
              `把「${node.label}」素材类型改成 ${String(o.value)} 会使已有连线不合法（${names}），请先断开这些连线再改类型`,
            )
            return
          }
        }
        node.params[key] = o.value
        valid.push({
          index,
          op: { op: 'setParam', node: node.id, key, value: o.value },
          description: `设置「${node.label}」参数 ${key} = ${fmtValue(o.value)}`,
        })
        return
      }

      case 'setLabel': {
        const node = resolveRef(sim, o.node)
        if (!node) {
          reject(refError(o.node))
          return
        }
        const label = typeof o.label === 'string' ? o.label.trim() : ''
        if (!label) {
          reject('setLabel.label 不能为空')
          return
        }
        const old = node.label
        node.label = label.slice(0, MAX_LABEL_LEN)
        valid.push({
          index,
          op: { op: 'setLabel', node: node.id, label: node.label },
          description: `重命名「${old}」→「${node.label}」`,
        })
        return
      }

      case 'run': {
        if (o.node === undefined || o.node === null || o.node === '') {
          valid.push({ index, op: { op: 'run' }, description: '运行整个工作流' })
          return
        }
        const node = resolveRef(sim, o.node)
        if (!node) {
          reject(refError(o.node))
          return
        }
        if (!NODE_SPECS[node.type]?.executable) {
          reject(`「${node.label}」（${NODE_SPECS[node.type]?.name ?? node.type}）不可执行，不能单独运行`)
          return
        }
        valid.push({
          index,
          op: { op: 'run', node: node.id },
          description: `运行节点「${node.label}」`,
        })
        return
      }

      case 'remove': {
        const node = resolveRef(sim, o.node)
        if (!node) {
          reject(refError(o.node))
          return
        }
        sim.nodes.delete(node.id)
        sim.edges = sim.edges.filter((e) => e.source !== node.id && e.target !== node.id)
        valid.push({
          index,
          op: { op: 'remove', node: node.id },
          description: `删除节点「${node.label}」及其连线`,
        })
        return
      }

      case 'move': {
        const node = resolveRef(sim, o.node)
        if (!node) {
          reject(refError(o.node))
          return
        }
        if (!isFinitePos(o.position)) {
          reject('move.position 应为 {x, y} 数字坐标')
          return
        }
        valid.push({
          index,
          op: { op: 'move', node: node.id, position: o.position },
          description: `移动「${node.label}」到 (${Math.round(o.position.x)}, ${Math.round(o.position.y)})`,
        })
        return
      }
    }
  })

  return { valid, rejected }
}

/* -------------------------------- 应用到图快照 ------------------------------- */

export interface ApplyResult {
  nodes: AgentGraphNode[]
  edges: AgentGraphEdge[]
  groups: AgentGraphGroup[]
  /** ref → 真实新节点 id */
  createdIds: Record<string, string>
  /** 待运行目标：null = 整个工作流，string = 节点 id（按操作顺序） */
  runTargets: (string | null)[]
  /** 是否有结构变更（无则调用方不必 commit） */
  changed: boolean
  /** 建议选中节点（最后一个新建节点） */
  selectedNodeId: string | null
}

const NODE_W = (type: string) => NODE_SPECS[type]?.width ?? 300
/** 布局高度按 spec（note 170 / section 420），普通节点无 spec 高度回退 220 */
const NODE_H = (type: string) => estimateSpecHeight(NODE_SPECS[type])
const LAYOUT_GAP_X = 140
const LAYOUT_STEP_Y = 240

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

function rectOf(n: AgentGraphNode): Rect {
  return {
    x: n.position.x,
    y: n.position.y,
    w: n.measured?.width ?? NODE_W(n.type ?? ''),
    h: n.measured?.height ?? NODE_H(n.type ?? ''),
  }
}

function overlaps(a: Rect, b: Rect): boolean {
  const pad = 24
  return (
    a.x < b.x + b.w + pad &&
    a.x + a.w + pad > b.x &&
    a.y < b.y + b.h + pad &&
    a.y + a.h + pad > b.y
  )
}

/**
 * 新节点自动布局：锚点（选中节点）右侧阶梯排布，逐个向下避让已有节点；
 * 无锚点时放在现有节点群右侧；空画布放原点附近。
 */
function layoutNewNodes(
  existing: AgentGraphNode[],
  news: AgentGraphNode[],
  anchorId?: string | null,
): void {
  const anchor =
    (anchorId ? existing.find((n) => n.id === anchorId) : undefined) ??
    existing.find((n) => n.selected)
  let baseX: number
  let baseY: number
  if (anchor) {
    const r = rectOf(anchor)
    baseX = r.x + r.w + LAYOUT_GAP_X
    baseY = r.y
  } else if (existing.length > 0) {
    baseX = Math.max(...existing.map((n) => rectOf(n).x + rectOf(n).w)) + LAYOUT_GAP_X
    baseY = Math.min(...existing.map((n) => n.position.y))
  } else {
    baseX = 0
    baseY = 0
  }
  const placed: Rect[] = existing.map(rectOf)
  news.forEach((n, i) => {
    if ((n as { __explicitPos?: boolean }).__explicitPos) {
      placed.push(rectOf(n))
      return
    }
    // 步距按本节点 spec 高度（section 420 不能按 240 步距排，否则与下一节点重叠）
    const stepY = Math.max(LAYOUT_STEP_Y, NODE_H(n.type ?? '') + 20)
    let x = baseX + Math.floor(i / 6) * (NODE_W(n.type ?? '') + LAYOUT_GAP_X)
    let y = baseY + (i % 6) * stepY
    // 向下阶梯避让，实在挤不下就换一列
    for (let guard = 0; guard < 60; guard++) {
      const rect: Rect = { x, y, w: NODE_W(n.type ?? ''), h: NODE_H(n.type ?? '') }
      if (!placed.some((p) => overlaps(rect, p))) break
      y += stepY
      if (y > baseY + stepY * 8) {
        x += NODE_W(n.type ?? '') + LAYOUT_GAP_X
        y = baseY
      }
    }
    n.position = { x, y }
    placed.push(rectOf(n))
  })
}

/**
 * 把校验通过的操作应用到图快照（纯函数，不改入参）。
 * ops 必须是 validateOps 的输出（引用已归一化为真实 id 或 addNode ref）。
 */
/**
 * 素材引用节点由 params 派生 outputs：带 assetUrl 即视为素材就绪
 * （与 editor 拖入素材/素材库插入一致），下游与节点预览立即可用。
 */
function deriveAssetOutputs(data: CanvasNodeData): void {
  const kind = String(data.params?.assetKind ?? 'image')
  const url = data.params?.assetUrl
  if (
    (kind === 'image' || kind === 'video' || kind === 'audio') &&
    typeof url === 'string' &&
    url.trim()
  ) {
    data.outputs = { [kind]: { kind, url, meta: { source: 'agent' } } }
    data.runState = 'success'
    data.stage = '素材就绪'
    data.progress = 100
    data.error = undefined
  }
}

export function applyOpsToGraph(
  graph: AgentGraph,
  ops: ValidatedOp[],
  opts: { anchorId?: string | null; makeId: () => string },
): ApplyResult {
  let nodes: AgentGraphNode[] = structuredClone(graph.nodes)
  let edges: AgentGraphEdge[] = structuredClone(graph.edges)
  let groups: AgentGraphGroup[] = structuredClone(graph.groups ?? [])
  const createdIds: Record<string, string> = {}
  const runTargets: (string | null)[] = []
  const newNodes: AgentGraphNode[] = []
  let changed = false

  const resolve = (id: string) => createdIds[id] ?? id
  const typeCounts = new Map<string, number>()
  for (const n of nodes) typeCounts.set(n.type ?? '', (typeCounts.get(n.type ?? '') ?? 0) + 1)

  for (const { op } of ops) {
    switch (op.op) {
      case 'addNode': {
        const id = opts.makeId()
        if (op.ref) createdIds[op.ref] = id
        const count = (typeCounts.get(op.type) ?? 0) + 1
        typeCounts.set(op.type, count)
        const data = createNodeData(op.type)
        data.label = op.label ?? defaultNodeLabel(op.type, count)
        if (op.params) data.params = { ...data.params, ...op.params }
        if (op.type === 'asset' || op.type === 'material') deriveAssetOutputs(data)
        const node: AgentGraphNode = {
          id,
          type: op.type,
          position: op.position ?? { x: 0, y: 0 },
          data,
          selected: true,
          // 画框置底（与 store.addNode 一致）：框住的节点与连线始终在其上方
          ...(op.type === 'section' ? { zIndex: -1 } : {}),
        }
        if (op.position) (node as { __explicitPos?: boolean }).__explicitPos = true
        nodes.push(node)
        newNodes.push(node)
        changed = true
        break
      }
      case 'connect': {
        const source = resolve(op.source)
        const target = resolve(op.target)
        // 与画布 onConnect 一致：普通端口同一目标输入仅保留一条连线；
        // multiple 端口多线汇入，保留已有连线（仅去重完全相同的一条）
        const targetNode = nodes.find((n) => n.id === target)
        const targetPort = NODE_SPECS[targetNode?.type ?? '']?.inputs.find(
          (i) => i.id === op.targetHandle,
        )
        edges = targetPort?.multiple
          ? edges.filter(
              (e) =>
                !(
                  e.source === source &&
                  e.sourceHandle === op.sourceHandle &&
                  e.target === target &&
                  e.targetHandle === op.targetHandle
                ),
            )
          : edges.filter(
              (e) => !(e.target === target && e.targetHandle === op.targetHandle),
            )
        edges.push({
          id: `e_${source}_${op.sourceHandle}_${target}_${op.targetHandle}`,
          source,
          sourceHandle: op.sourceHandle,
          target,
          targetHandle: op.targetHandle,
          type: 'canvas',
        })
        changed = true
        break
      }
      case 'setParam': {
        const id = resolve(op.node)
        nodes = nodes.map((n) => {
          if (n.id !== id) return n
          const params = { ...n.data.params, [op.key]: op.value }
          const data = { ...n.data, params }
          if ((n.type === 'asset' || n.type === 'material') && op.key === 'assetKind') {
            // 与 store.updateNodeParam 一致：素材类型切换清空旧输出与候选历史
            data.outputs = {}
            data.outputHistory = undefined
            data.outputHistoryIndex = undefined
            data.runState = 'idle'
            data.stage = undefined
            data.progress = 0
          }
          // 改素材地址/类型后按新 params 重新派生 outputs（有 url 即就绪）
          if (
            (n.type === 'asset' || n.type === 'material') &&
            (op.key === 'assetUrl' || op.key === 'assetKind')
          ) {
            deriveAssetOutputs(data)
          }
          return { ...n, data }
        })
        changed = true
        break
      }
      case 'setLabel': {
        const id = resolve(op.node)
        nodes = nodes.map((n) =>
          n.id === id ? { ...n, data: { ...n.data, label: op.label } } : n,
        )
        changed = true
        break
      }
      case 'remove': {
        const id = resolve(op.node)
        nodes = nodes.filter((n) => n.id !== id)
        edges = edges.filter((e) => e.source !== id && e.target !== id)
        groups = groups
          .map((g) => ({ ...g, nodeIds: g.nodeIds.filter((x) => x !== id) }))
          .filter((g) => g.nodeIds.length > 0)
        const ni = newNodes.findIndex((n) => n.id === id)
        if (ni >= 0) newNodes.splice(ni, 1)
        changed = true
        break
      }
      case 'move': {
        const id = resolve(op.node)
        nodes = nodes.map((n) =>
          n.id === id ? { ...n, position: { ...op.position } } : n,
        )
        changed = true
        break
      }
      case 'run': {
        runTargets.push(op.node ? resolve(op.node) : null)
        break
      }
    }
  }

  if (newNodes.length > 0) {
    const existing = nodes.filter((n) => !newNodes.includes(n))
    layoutNewNodes(existing, newNodes, opts.anchorId)
    // 新建节点成为选中集，其余取消选中（便于用户一眼看到落点）
    const newIds = new Set(newNodes.map((n) => n.id))
    nodes = nodes.map((n) => ({ ...n, selected: newIds.has(n.id) }))
    for (const n of nodes) delete (n as { __explicitPos?: boolean }).__explicitPos
  }

  return {
    nodes,
    edges,
    groups,
    createdIds,
    runTargets,
    changed,
    selectedNodeId: newNodes.length ? newNodes[newNodes.length - 1].id : null,
  }
}

/* ------------------------------ 模型输出解析 ------------------------------ */

export interface ParsedAgentResponse {
  reply: string
  ops: unknown[]
  /** true = 未能解析出结构化 JSON，reply 为模型原文，ops 为空 */
  parseFailed: boolean
}

export function parseAgentResponse(text: string): ParsedAgentResponse {
  const raw = (text ?? '').trim()
  const candidates: string[] = []
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fenced) candidates.push(fenced[1].trim())
  candidates.push(raw)
  const first = raw.indexOf('{')
  const last = raw.lastIndexOf('}')
  if (first >= 0 && last > first) candidates.push(raw.slice(first, last + 1))

  for (const c of candidates) {
    try {
      const j = JSON.parse(c) as { reply?: unknown; ops?: unknown }
      if (j && typeof j === 'object' && ('reply' in j || 'ops' in j)) {
        return {
          reply: typeof j.reply === 'string' ? j.reply : '',
          ops: Array.isArray(j.ops) ? j.ops : [],
          parseFailed: false,
        }
      }
    } catch {
      /* 继续尝试下一个候选 */
    }
  }
  return { reply: raw, ops: [], parseFailed: true }
}

/* ------------------------------- 系统提示词 ------------------------------- */

function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…` : s
}

/** 节点目录摘要：类型/端口/参数白名单，供模型选型与填参 */
export function buildNodeCatalog(): string {
  return Object.values(NODE_SPECS)
    .filter((spec) => !spec.hidden)
    .map((spec) => {
      const ins = spec.inputs
        .filter((p) => !p.hidden)
        .map(
          (p) =>
            `${p.id}:${p.kind}${p.required ? '(必需)' : ''}${p.multiple ? '(多线汇入)' : ''}`,
        )
        .join(', ')
      const outs = spec.outputs
        .filter((p) => !p.hidden)
        .map((p) => `${p.id}:${p.kind}`)
        .join(', ')
      const params = spec.params
        .map((p) => {
          if (p.type === 'select')
            return `${p.key}(select: ${(p.options ?? []).map((o) => o.value).join('|')})`
          if (p.type === 'slider') return `${p.key}(number ${p.min ?? ''}~${p.max ?? ''})`
          if (p.type === 'switch') return `${p.key}(boolean)`
          return `${p.key}(string)`
        })
        .join(', ')
      return `- ${spec.type}「${spec.name}」[${CATEGORY_META[spec.category].label}]${spec.badge ? `（${spec.badge}）` : ''}${spec.executable ? '' : '（不可执行）'}：${spec.description}；输入[${ins || '无'}] 输出[${outs || '无'}] 参数[${params || '无'}]`
    })
    .join('\n')
}

/** 画布摘要 + 焦点（选中/@引用）节点详情 */
export function buildCanvasSummary(graph: AgentGraph, focusIds: string[] = []): string {
  const lines: string[] = []
  if (graph.nodes.length === 0) {
    lines.push('当前画布为空。')
  } else {
    lines.push(`当前画布共 ${graph.nodes.length} 个节点、${graph.edges.length} 条连线：`)
    for (const n of graph.nodes.slice(0, 80)) {
      lines.push(
        `- id=${n.id} type=${n.type ?? '?'} label=「${nodeLabel(n)}」pos=(${Math.round(n.position.x)},${Math.round(n.position.y)}) state=${n.data?.runState ?? 'idle'}${n.selected ? ' [已选中]' : ''}`,
      )
    }
    if (graph.nodes.length > 80) lines.push(`…其余 ${graph.nodes.length - 80} 个节点省略`)
    if (graph.edges.length > 0) {
      lines.push('连线：')
      for (const e of graph.edges.slice(0, 120)) {
        lines.push(`- ${e.source}.${e.sourceHandle ?? ''} -> ${e.target}.${e.targetHandle ?? ''}`)
      }
    }
  }
  const focus = graph.nodes.filter((n) => focusIds.includes(n.id))
  if (focus.length > 0) {
    lines.push('', '用户当前选中/引用的节点详情（优先围绕它们操作）：')
    for (const n of focus) {
      const params = Object.entries(n.data?.params ?? {})
        .map(([k, v]) => `${k}=${truncate(typeof v === 'string' ? v : JSON.stringify(v) ?? '', 300)}`)
        .join('；')
      const outputs = Object.entries(n.data?.outputs ?? {})
        .map(([k, o]) => `${k}:${o.kind}${o.text ? `「${truncate(o.text, 120)}」` : o.url ? '(已有资源)' : ''}`)
        .join('；')
      lines.push(
        `- id=${n.id} type=${n.type ?? '?'} label=「${nodeLabel(n)}」参数[${params || '无'}] 输出[${outputs || '无'}]${n.data?.error ? ` 错误：${truncate(n.data.error, 160)}` : ''}`,
      )
    }
  }
  return lines.join('\n')
}

export function buildAgentSystemPrompt(graph: AgentGraph, focusIds: string[] = []): string {
  return [
    '你是 OneTake AI 视频创作画布的 Agent 助手。用户用自然语言描述需求，你通过结构化操作直接搭建/修改画布上的节点工作流。',
    '',
    '## 可用节点目录',
    buildNodeCatalog(),
    '',
    '## 当前画布',
    buildCanvasSummary(graph, focusIds),
    '',
    '## 输出格式（严格遵守）',
    '只输出一个 JSON 对象，不要 Markdown 代码围栏，不要任何 JSON 之外的文字：',
    '{"reply":"给用户看的中文说明（简短，说明你做了什么/为什么）","ops":[操作,...]}',
    '',
    '## 操作协议',
    '- {"op":"addNode","ref":"n1","type":"imageGen","label":"主视觉","params":{"prompt":"..."}} 新建节点；ref 是本批内引用名，后续操作用 ref 指代它。params 只能用目录中该节点的参数键。',
    '- {"op":"connect","source":"n1或现有节点id","sourceHandle":"image","target":"n2","targetHandle":"image"} 连线；端口可省略（系统按数据类型推断），但多端口节点（如 concat 的 v1~v8、avMerge 的 video/audio/music/subtitle、imageToVideo 的 image 首帧/lastFrame 尾帧/refs 参考图、export 的 image/video/audio/subtitle）必须写明 targetHandle。源输出与目标输入的数据类型必须一致（text/image/video/audio/subtitle/mask）。',
    '- {"op":"setParam","node":"id或ref","key":"prompt","value":"..."} 修改参数（key 必须在该节点参数白名单内，select 只能取目录列出的值，slider 数字不超范围）。',
    '- {"op":"setLabel","node":"id或ref","label":"新名称"} 重命名。',
    '- {"op":"move","node":"id或ref","position":{"x":0,"y":0}} 移动节点。新建节点不要给 position，系统自动布局。',
    '- {"op":"remove","node":"id或ref"} 删除节点及其连线。仅在用户明确要求删除时使用。',
    '- {"op":"run","node":"id或ref"} 运行单个可执行节点；{"op":"run"} 运行整个工作流。仅在用户明确要求运行/生成时才加 run，不要默认运行。',
    '',
    '## 规则',
    '- 只能引用上面画布摘要中真实存在的节点 id，或本批 addNode 声明的 ref；绝不编造 id。',
    '- 操作按顺序执行：先 addNode 再 connect/setParam。普通输入端口只保留一条连线、新连线会替换旧的；标了「多线汇入」的端口（如 refs 参考图）可接多条连线，不要为汇入多张参考图而重复建节点。',
    '- 搭流水线时把提示词写进 prompt（文本）节点的 text 参数或生成节点的 prompt 参数，内容具体、有画面感。素材用 material 节点（source=upload/library/url，assetKind 决定激活的输出端口），成片终点用 export 节点，不要用已下架的 imageUpload/asset/imagePreview/videoPreview/audioPreview。',
    '- 用户只是提问/闲聊、不需要改画布时，ops 给空数组，reply 正常回答。',
    `- 单批操作不超过 ${MAX_AGENT_OPS} 条。reply 用中文，简洁，不要复述 JSON。`,
  ].join('\n')
}
