'use client'

/**
 * 工作流持久化：保存 / 自动保存 / 打开 / 删除 / 缩略图捕获
 */
import { useCanvasStore } from './store'
import { resumeWorkflowTasks, syncOutputsAfterLoad } from './executor'
import type { CanvasNodeData } from './types'
import type { Edge, Node, Viewport } from '@xyflow/react'

/* ---------------- 视口持久化 ----------------
 * persistence 不在 React Flow 上下文内，由 editor 注册视口读写句柄；
 * 工作流 API 把 graph 整体 JSON 存取，viewport 字段随之透传。
 * 存量工作流无 viewport → 打开时回退 fitView。
 */
export interface CanvasViewportHandlers {
  get: () => Viewport
  set: (vp: Viewport) => void
  fit: () => void
}

let viewportHandlers: CanvasViewportHandlers | null = null
/** editor 尚未挂载时打开工作流：先记下待恢复视口，注册时补应用 */
let pendingViewport: Viewport | 'fit' | null = null

function isValidViewport(v: unknown): v is Viewport {
  if (!v || typeof v !== 'object') return false
  const vp = v as Record<string, unknown>
  return (
    typeof vp.x === 'number' &&
    Number.isFinite(vp.x) &&
    typeof vp.y === 'number' &&
    Number.isFinite(vp.y) &&
    typeof vp.zoom === 'number' &&
    Number.isFinite(vp.zoom) &&
    vp.zoom > 0
  )
}

function clampViewport(vp: Viewport): Viewport {
  return { x: vp.x, y: vp.y, zoom: Math.min(4, Math.max(0.05, vp.zoom)) }
}

export function registerCanvasViewport(handlers: CanvasViewportHandlers) {
  viewportHandlers = handlers
  if (pendingViewport) {
    const pending = pendingViewport
    pendingViewport = null
    requestAnimationFrame(() => {
      if (pending === 'fit') handlers.fit()
      else handlers.set(clampViewport(pending))
    })
  }
  return () => {
    if (viewportHandlers === handlers) viewportHandlers = null
  }
}

/** 打开 / 导入工作流后恢复视口：有存量 viewport 用之，否则 fitView */
function restoreViewportAfterLoad(viewport: unknown) {
  const target: Viewport | 'fit' = isValidViewport(viewport)
    ? clampViewport(viewport)
    : 'fit'
  if (!viewportHandlers) {
    pendingViewport = target
    return
  }
  const handlers = viewportHandlers
  // 等节点载入并完成首帧布局后再应用，避免被 fit/测量覆盖
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (target === 'fit') handlers.fit()
      else handlers.set(target)
    })
  })
}

/**
 * 剥离边上的瞬态展示字段 dimmed（链路高亮时 editor 注入 displayEdges）：
 * 它只是当前选中态的视觉降透明，绝不能随存档/导入落盘，否则打开后整图发暗。
 */
function stripDimmed<T extends { data?: unknown }>(edge: T): T {
  const data = edge.data as Record<string, unknown> | undefined
  if (!data || !('dimmed' in data)) return edge
  const { dimmed: _dimmed, ...rest } = data
  return { ...edge, data: Object.keys(rest).length > 0 ? rest : undefined }
}

function serializeGraph() {
  const { nodes, edges } = useCanvasStore.getState()
  const cleanNodes = nodes.map((n) => ({
    id: n.id,
    type: n.type,
    position: n.position,
    // 节点缩放尺寸（NodeResizer）随存档透传；存量无尺寸则不写、回退 spec 宽
    ...(typeof n.width === 'number' ? { width: n.width } : {}),
    ...(typeof n.height === 'number' ? { height: n.height } : {}),
    ...(n.style && Object.keys(n.style).length > 0 ? { style: n.style } : {}),
    data: {
      ...n.data,
      runState: 'idle',
      stage: undefined,
      progress: 0,
      error: undefined,
      durationMs: n.data.durationMs,
    },
  }))
  const cleanEdges = edges.map((e) => {
    const data = stripDimmed(e).data as Record<string, unknown> | undefined
    return {
      id: e.id,
      source: e.source,
      sourceHandle: e.sourceHandle,
      target: e.target,
      targetHandle: e.targetHandle,
      type: 'canvas',
      ...(data && Object.keys(data).length > 0 ? { data } : {}),
    }
  })
  const viewport = viewportHandlers?.get()
  return {
    nodes: cleanNodes,
    edges: cleanEdges,
    groups: structuredClone(useCanvasStore.getState().groups),
    ...(isValidViewport(viewport) ? { viewport: clampViewport(viewport) } : {}),
  }
}

/**
 * 捕获画布缩略图（React Flow viewport → PNG → 降采样 JPEG dataURL）
 * 失败时返回 null，不阻塞保存流程
 */
async function captureThumbnail(): Promise<string | null> {
  try {
    const viewport = document.querySelector('.react-flow__viewport') as HTMLElement | null
    if (!viewport) return null
    const { toPng } = await import('html-to-image')
    const raw = await toPng(viewport, {
      backgroundColor: '#09090b',
      pixelRatio: 1,
      filter: (domNode) => {
        const el = domNode as HTMLElement
        if (el.classList?.contains('react-flow__node-toolbar')) return false
        if (el.tagName === 'VIDEO' || el.tagName === 'AUDIO') return false
        return true
      },
    })
    // 降采样到最大宽度 640，控制存储体积
    const img = new Image()
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('缩略图解码失败'))
      img.src = raw
    })
    const scale = Math.min(1, 640 / Math.max(1, img.width))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(img.width * scale))
    canvas.height = Math.max(1, Math.round(img.height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.72)
  } catch {
    return null
  }
}

/** 保存工作流（新建或更新）；skipThumbnail 用于仅视口变化的轻量保存 */
export async function saveWorkflow(
  options?: { skipThumbnail?: boolean },
): Promise<string | null> {
  const store = useCanvasStore.getState()
  const { workflow } = store
  // 捕获保存开始时的工作流 id 与脏版本：保存是异步的（缩略图 + 请求），
  // 期间用户可能切换工作流或继续编辑，markSaved 凭此校验、避免误清新编辑的 dirty
  const expected = { workflowId: workflow.id, dirtyVersion: store.dirtyVersion }
  store.setSaving(true)
  try {
    const graph = serializeGraph()
    // 有节点时捕获画布缩略图（运行中跳过，避免卡顿）
    const thumbnail =
      graph.nodes.length > 0 && !store.running && !options?.skipThumbnail
        ? await captureThumbnail()
        : null
    let id = workflow.id
    if (id) {
      const res = await fetch(`/api/workflows/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: workflow.name, graph, ...(thumbnail ? { thumbnail } : {}) }),
      })
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || '保存失败')
    } else {
      const res = await fetch('/api/workflows', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: workflow.name, graph, ...(thumbnail ? { thumbnail } : {}) }),
      })
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || '保存失败')
      const wf = await res.json()
      id = wf.id
    }
    if (id) useCanvasStore.getState().markSaved(id, undefined, expected)
    // 将近期游离的执行记录挂靠到本工作流，便于刷新后恢复任务
    // （带 nodeId + nodeType 双重匹配，避免与其他工作流的同名节点误挂靠）
    try {
      await fetch('/api/executions/attach', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workflowId: id,
          nodes: graph.nodes.map((n) => ({ id: n.id, type: n.type })),
        }),
      })
    } catch {
      /* 挂靠失败不影响保存 */
    }
    return id
  } catch (e) {
    useCanvasStore.getState().showToast(
      'error',
      e instanceof Error ? e.message : '保存失败',
    )
    return null
  } finally {
    useCanvasStore.getState().setSaving(false)
  }
}

/** 打开工作流 */
export async function openWorkflow(id: string) {
  const store = useCanvasStore.getState()
  try {
    const res = await fetch(`/api/workflows/${id}`, { cache: 'no-store' })
    if (!res.ok) throw new Error('工作流读取失败')
    const wf = await res.json()
    let graph: {
      nodes?: Node<CanvasNodeData>[]
      edges?: Edge[]
      groups?: unknown
      viewport?: unknown
    } = { nodes: [], edges: [] }
    try {
      graph = typeof wf.graph === 'string' ? JSON.parse(wf.graph) : wf.graph
    } catch {
      /* 保留空图 */
    }
    const nodes = (graph.nodes ?? []).map((n) => ({
      ...n,
      selected: false,
      data: { ...n.data, runState: 'idle' as const, progress: 0 },
    }))
    // 存量存档可能混入 dimmed（旧版泄漏），载入时剥离
    const edges = (graph.edges ?? []).map((e) => stripDimmed({ ...e, selected: false }))
    store.loadGraph(
      {
        nodes,
        edges,
        groups: Array.isArray(graph.groups)
          ? (graph.groups as typeof store.groups)
          : [],
      },
      { id: wf.id, name: wf.name, updatedAt: wf.updatedAt },
    )
    restoreViewportAfterLoad(graph.viewport)
    store.setLibraryOpen(false)
    store.showToast('success', `已打开「${wf.name}」`)
    // 同步节点就绪状态（有历史输出的节点直接显示完成态）
    syncOutputsAfterLoad()
    // 恢复该工作流仍在运行/已完成的后台任务
    void resumeWorkflowTasks()
  } catch (e) {
    store.showToast('error', e instanceof Error ? e.message : '打开失败')
  }
}

/** 删除工作流 */
export async function deleteWorkflow(id: string) {
  const store = useCanvasStore.getState()
  try {
    const res = await fetch(`/api/workflows/${id}`, { method: 'DELETE' })
    if (!res.ok) throw new Error('删除失败')
    if (store.workflow.id === id) {
      store.setWorkflow({ id: null })
      store.setDirty(true)
    }
    store.showToast('success', '已删除')
  } catch (e) {
    store.showToast('error', e instanceof Error ? e.message : '删除失败')
  }
}

/** 导出当前工作流为 JSON 文件 */
export function exportWorkflowJson() {
  const { workflow, showToast } = useCanvasStore.getState()
  const graph = serializeGraph()
  const payload = {
    format: 'ai-canvas-workflow',
    version: 1,
    name: workflow.name,
    exportedAt: new Date().toISOString(),
    graph,
  }
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json',
  })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${workflow.name || '工作流'}.json`.replace(/\s+/g, '_')
  a.click()
  URL.revokeObjectURL(url)
  showToast('success', '已导出工作流 JSON')
}

/** 从 JSON 文件导入工作流（作为新工作流载入画布） */
export function importWorkflowJson(file: File) {
  const store = useCanvasStore.getState()
  const reader = new FileReader()
  reader.onload = () => {
    try {
      const data = JSON.parse(String(reader.result))
      const graph = data.graph ?? data
      if (!Array.isArray(graph?.nodes) || !Array.isArray(graph?.edges)) {
        throw new Error('文件格式不正确：缺少 nodes/edges')
      }
      const name = typeof data.name === 'string' ? `${data.name} (导入)` : '导入的工作流'
      const nodes = graph.nodes.map((n: Node<CanvasNodeData>) => ({
        ...n,
        selected: false,
        data: { ...n.data, runState: 'idle' as const, progress: 0 },
      }))
      const edges = graph.edges.map((e: Edge) => stripDimmed({ ...e, selected: false }))
      store.loadGraph(
        {
          nodes,
          edges,
          groups: Array.isArray(graph.groups)
            ? (graph.groups as typeof store.groups)
            : [],
        },
        { id: null, name },
      )
      restoreViewportAfterLoad(graph.viewport)
      syncOutputsAfterLoad()
      store.showToast('success', `已导入「${name}」`)
    } catch (e) {
      store.showToast('error', e instanceof Error ? e.message : '导入失败')
    }
  }
  reader.readAsText(file)
}
