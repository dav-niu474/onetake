'use client'

/**
 * AI 视频创作画布 —— 主编辑器
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useStore,
  type Connection,
  type Edge,
  type NodeTypes,
  type EdgeTypes,
  type Viewport,
} from '@xyflow/react'
import { useShallow } from 'zustand/react/shallow'
import '@xyflow/react/dist/style.css'
import {
  Sparkles,
  MousePointer2,
  Play,
  Copy,
  Trash2,
  Wand2,
  Maximize,
  Layers,
  Grid3x3,
  Boxes,
  Pencil,
  Ungroup as UngroupIcon,
  ChevronsLeft,
  ChevronsRight,
  FoldVertical,
  PanelRight,
  FolderInput,
  FolderMinus,
  AlignStartVertical,
  AlignStartHorizontal,
  AlignHorizontalDistributeCenter,
  AlignVerticalDistributeCenter,
  AlignHorizontalJustifyCenter,
  Keyboard,
  Map as MapIcon,
  Search,
  UploadCloud,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import type { Node } from '@xyflow/react'
import {
  createNodeData,
  isConnectionValid,
  NODE_SPECS,
  estimateSpecHeight,
  NODE_TYPE_LIST,
  GROUP_COLORS,
  getGroupColor,
  type CanvasNodeData,
  type DataKind,
} from '@/lib/ai-canvas/types'
import { useCanvasStore } from '@/lib/ai-canvas/store'
import { findFreePosition, layoutPositions, type Rect } from '@/lib/ai-canvas/placement'
import { runNode, runWorkflow, runGroup, runSelected } from '@/lib/ai-canvas/executor'
import {
  saveWorkflow,
  openWorkflow,
  registerCanvasViewport,
} from '@/lib/ai-canvas/persistence'
import { NodePicker, type PickerItem } from './node-picker'
import { ShortcutsHelp } from './shortcuts-help'
import { CanvasSearch } from './canvas-search'
import { AgentPanel } from './agent-panel'
import { getAccent } from './nodes/accents'
import { GraphNode } from './nodes/graph-node'
import { SpecBadge, kindMeta, portHidden, portMultiple, visibleSpecs } from './nodes/node-ui'
import { CanvasEdge } from './canvas-edge'
import { TopBar } from './topbar'
import { Palette } from './palette'
import { Inspector } from './inspector'
import { LibraryDialog } from './library-dialog'
import { TemplatesDialog } from './templates-dialog'
import { AssetsDialog } from './assets-dialog'
import { HistoryDialog } from './history-dialog'
import { SettingsDialog } from './settings-dialog'
import { GroupLayer } from './group-layer'
import { AlignmentGuides } from './alignment-guides'

const nodeTypes: NodeTypes = Object.fromEntries(
  NODE_TYPE_LIST.map((s) => [s.type, GraphNode]),
)
const edgeTypes: EdgeTypes = { canvas: CanvasEdge }

interface MenuState {
  screen: { x: number; y: number }
  flow: { x: number; y: number }
  nodeId?: string
  groupId?: string
}

function StatusBar({
  miniMapVisible,
  onToggleMiniMap,
  onOpenHelp,
  onOpenSearch,
}: {
  miniMapVisible: boolean
  onToggleMiniMap: () => void
  onOpenHelp: () => void
  onOpenSearch: () => void
}) {
  /* 订阅收窄：只订阅计数原始值，节点拖动/参数变化不重渲染状态栏 */
  const nodeCount = useCanvasStore((s) => s.nodes.length)
  const edgeCount = useCanvasStore((s) => s.edges.length)
  const groupCount = useCanvasStore((s) => s.groups.length)
  const successCount = useCanvasStore(
    (s) => s.nodes.reduce((a, n) => a + (n.data.runState === 'success' ? 1 : 0), 0),
  )
  const runningCount = useCanvasStore(
    (s) => s.nodes.reduce((a, n) => a + (n.data.runState === 'running' ? 1 : 0), 0),
  )
  const selectedCount = useCanvasStore(
    (s) => s.nodes.reduce((a, n) => a + (n.selected ? 1 : 0), 0),
  )
  const running = useCanvasStore((s) => s.running)
  const snapToGrid = useCanvasStore((s) => s.snapToGrid)
  const setSnapToGrid = useCanvasStore((s) => s.setSnapToGrid)
  const zoom = useStore((s) => s.transform[2])
  const { fitView } = useReactFlow()

  return (
    <footer className="mt-auto flex h-7 shrink-0 items-center gap-4 border-t border-zinc-800/80 bg-zinc-950/95 px-4 text-[10px] text-zinc-500 backdrop-blur">
      <span className="flex items-center gap-1.5">
        <Layers className="h-3 w-3" />
        {nodeCount} 节点 · {edgeCount} 连线
        {groupCount > 0 && <span className="text-zinc-400"> · {groupCount} 分组</span>}
      </span>
      {selectedCount > 0 && (
        <span className="hidden text-zinc-400 sm:inline">已选 {selectedCount} 项</span>
      )}
      {running && (
        <span className="flex items-center gap-1.5 text-amber-300">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
          <span className="hidden sm:inline">
            工作流运行中…{runningCount > 0 ? `（${runningCount} 个节点）` : ''}
          </span>
        </span>
      )}
      {!running && successCount > 0 && (
        <span className="hidden text-emerald-400/80 sm:inline">✓ {successCount} 个节点已就绪</span>
      )}
      <span className="ml-auto hidden xl:inline">
        双击空白 / Tab 添加节点 · 拖线到空白建下一步 · ? 查看快捷键
      </span>
      <button
        onClick={onOpenSearch}
        className="flex items-center gap-1 rounded px-1.5 py-0.5 transition hover:bg-zinc-800 hover:text-zinc-300"
        title="搜索节点（⌘F）"
      >
        <Search className="h-3 w-3" />
        <span className="hidden lg:inline">搜节点</span>
      </button>
      <button
        onClick={onToggleMiniMap}
        className={cn(
          'flex items-center gap-1 rounded px-1.5 py-0.5 transition hover:bg-zinc-800',
          miniMapVisible ? 'text-amber-300' : 'text-zinc-500 hover:text-zinc-300',
        )}
        title="小地图开关（M）"
      >
        <MapIcon className="h-3 w-3" />
        <span className="hidden lg:inline">小地图</span>
      </button>
      <button
        onClick={onOpenHelp}
        className="flex items-center gap-1 rounded px-1.5 py-0.5 transition hover:bg-zinc-800 hover:text-zinc-300"
        title="快捷键面板（?）"
      >
        <Keyboard className="h-3 w-3" />
        <span className="hidden lg:inline">快捷键</span>
      </button>
      <button
        onClick={() => setSnapToGrid(!snapToGrid)}
        className={cn(
          'flex items-center gap-1 rounded px-1.5 py-0.5 transition hover:bg-zinc-800',
          snapToGrid ? 'text-amber-300' : 'text-zinc-500 hover:text-zinc-300',
        )}
        title="网格吸附（拖动节点时对齐 16px 网格）"
      >
        <Grid3x3 className="h-3 w-3" />
        <span className="hidden lg:inline">网格吸附</span>
      </button>
      <button
        onClick={() => void fitView({ duration: 400, padding: 0.15 })}
        className="flex items-center gap-1 rounded px-1.5 py-0.5 transition hover:bg-zinc-800 hover:text-zinc-300"
        title="适应视图（F）"
      >
        <Maximize className="h-3 w-3" />
        <span className="hidden sm:inline">适应视图</span>
      </button>
      <button
        onClick={() => autoLayout(fitView)}
        className="flex items-center gap-1 rounded px-1.5 py-0.5 transition hover:bg-zinc-800 hover:text-zinc-300"
        title="自动整理布局"
      >
        <Wand2 className="h-3 w-3" />
        <span className="hidden sm:inline">整理布局</span>
      </button>
      <span className="tabular-nums">{Math.round(zoom * 100)}%</span>
    </footer>
  )
}

/** 节点估算尺寸：实测优先，其次用户缩放/ spec，高节点按 380 预留避免底部截断 */
function estimateNodeSize(n: { type?: string; measured?: { width?: number; height?: number }; data: CanvasNodeData }) {
  const spec = NODE_SPECS[n.type ?? '']
  return {
    width: n.measured?.width ?? n.data.width ?? spec?.width ?? 300,
    // 实测与结构估算取大：新节点未测/参数区展开时低估高度正是异类节点重叠根源；折叠态只留标题行
    height: n.data.collapsed ? 52 : Math.max(n.measured?.height ?? 0, n.data.height ?? 0, estimateSpecHeight(spec)),
  }
}

/** 自动分层布局：横向分层按实际宽高排布，完成后自动适应视图（不再落到视口外不可见） */
function autoLayout(fitView?: (opts?: object) => Promise<boolean>) {
  const { nodes, edges } = useCanvasStore.getState()
  if (nodes.length === 0) return
  useCanvasStore.getState().commit()
  const pos = layoutPositions(
    nodes.map((n) => ({ id: n.id, ...estimateNodeSize(n) })),
    edges,
  )
  useCanvasStore.setState({
    nodes: nodes.map((n) => ({ ...n, position: pos[n.id] ?? n.position })),
    dirty: true,
  })
  if (fitView) {
    requestAnimationFrame(() => void fitView({ duration: 400, padding: 0.08, maxZoom: 1 }))
  }
}

/* ---------------- 无限画布手势层（A）辅助 ---------------- */

interface PickerState {
  screen: { x: number; y: number }
  flow: { x: number; y: number }
  title: string
  items: PickerItem[]
  /** connect-on-drop 上下文；普通添加为空 */
  connect?: {
    fromNodeId: string
    fromHandleId: string
    /** source=从输出口拖出建下游；target=从输入口拖出建上游 */
    handleType: 'source' | 'target'
    kind: DataKind
  }
}

/** 内部复制标记：写入系统剪贴板，粘贴时区分「粘贴节点」与「粘贴文本」 */
const NODE_CLIPBOARD_MARKER = '__onetake_canvas_nodes__'

let localNodeCounter = 0
function makeLocalNodeId() {
  localNodeCounter += 1
  return `n_${Date.now().toString(36)}_${localNodeCounter}_g`
}

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  return (
    !!el &&
    (el.tagName === 'INPUT' ||
      el.tagName === 'TEXTAREA' ||
      el.tagName === 'SELECT' ||
      el.isContentEditable)
  )
}

function anyDialogOpen(): boolean {
  const s = useCanvasStore.getState()
  return s.libraryOpen || s.templatesOpen || s.assetsOpen || s.historyOpen || s.settingsOpen
}

/** 选中节点的上下游链路（双向 BFS）；无选中返回 null */
function computeChain(
  nodes: Node<CanvasNodeData>[],
  edges: Edge[],
): { nodeIds: Set<string>; edgeIds: Set<string> } | null {
  const selected = nodes.filter((n) => n.selected).map((n) => n.id)
  if (selected.length === 0) return null
  const downstream = new Map<string, string[]>()
  const upstream = new Map<string, string[]>()
  edges.forEach((e) => {
    downstream.set(e.source, [...(downstream.get(e.source) ?? []), e.target])
    upstream.set(e.target, [...(upstream.get(e.target) ?? []), e.source])
  })
  const nodeIds = new Set<string>(selected)
  const walk = (adj: Map<string, string[]>) => {
    const queue = [...selected]
    while (queue.length > 0) {
      const cur = queue.shift()!
      for (const next of adj.get(cur) ?? []) {
        if (!nodeIds.has(next)) {
          nodeIds.add(next)
          queue.push(next)
        }
      }
    }
  }
  walk(downstream)
  walk(upstream)
  const edgeIds = new Set(
    edges
      .filter((e) => nodeIds.has(e.source) && nodeIds.has(e.target))
      .map((e) => e.id),
  )
  // 只有孤立选中节点（无任何连线）时不高亮降透明，避免单选就全画布变暗
  if (edgeIds.size === 0) return null
  return { nodeIds, edgeIds }
}

type MediaKind = 'image' | 'video' | 'audio'

function mediaKindOf(file: File): MediaKind | 'text' | null {
  if (file.type.startsWith('image/')) return 'image'
  if (file.type.startsWith('video/')) return 'video'
  if (file.type.startsWith('audio/')) return 'audio'
  if (
    file.type.startsWith('text/') ||
    /\.(txt|md|markdown)$/i.test(file.name)
  ) {
    return 'text'
  }
  return null
}

/** 走现有 /api/uploads 契约（JSON { dataUrl } → { url }，与素材库一致） */
async function uploadFileToCanvas(file: File): Promise<string> {
  if (file.size > 80 * 1024 * 1024) throw new Error('文件过大（上限 80MB）')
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
  const j = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(j.error || '上传失败')
  return String(j.url)
}

function CanvasInner() {
  const wrapper = useRef<HTMLDivElement>(null)
  const {
    screenToFlowPosition,
    getZoom,
    fitView,
    getViewport,
    setViewport,
    setCenter,
  } = useReactFlow()
  const nodes = useCanvasStore((s) => s.nodes)
  const edges = useCanvasStore((s) => s.edges)
  const snapToGrid = useCanvasStore((s) => s.snapToGrid)
  const onNodesChange = useCanvasStore((s) => s.onNodesChange)
  const onEdgesChange = useCanvasStore((s) => s.onEdgesChange)
  const onConnect = useCanvasStore((s) => s.onConnect)
  const addNode = useCanvasStore((s) => s.addNode)
  const removeNode = useCanvasStore((s) => s.removeNode)
  const duplicateNode = useCanvasStore((s) => s.duplicateNode)
  const setTemplatesOpen = useCanvasStore((s) => s.setTemplatesOpen)
  const showToast = useCanvasStore((s) => s.showToast)
  const toast = useCanvasStore((s) => s.toast)
  const clearToast = useCanvasStore((s) => s.clearToast)

  const [menu, setMenu] = useState<MenuState | null>(null)
  const [nodeDragging, setNodeDragging] = useState(false)
  const [picker, setPicker] = useState<PickerState | null>(null)
  const [helpOpen, setHelpOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [miniMapVisible, setMiniMapVisible] = useState(true)
  const [agentOpen, setAgentOpen] = useState(false)
  const [fileDragOver, setFileDragOver] = useState(false)
  const selectedNodeCount = useCanvasStore(
    (s) => s.nodes.reduce((acc, n) => acc + (n.selected ? 1 : 0), 0),
  )
  /** 最近鼠标位置（屏幕坐标）：Tab/N/单键在光标处建节点 */
  const mouseRef = useRef<{ x: number; y: number } | null>(null)
  /** 视口恢复/程序化移动期间抑制「视口变化自动保存」 */
  const suppressViewportSaveUntil = useRef(0)
  const lastViewportRef = useRef<Viewport | null>(null)
  const viewportSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 粘贴兜底：Ctrl+V 后 paste 事件未触发时粘贴内部节点 */
  const pasteFallbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  /* ---------- 选中链路高亮：链外节点/边降透明（仅展示态，不写 store） ---------- */
  const { displayNodes, displayEdges } = useMemo(() => {
    const chain = computeChain(nodes, edges)
    if (!chain) return { displayNodes: nodes, displayEdges: edges }
    return {
      displayNodes: nodes.map((n) =>
        chain.nodeIds.has(n.id)
          ? n
          : { ...n, style: { ...n.style, opacity: 0.22 } },
      ),
      displayEdges: edges.map((e) =>
        chain.edgeIds.has(e.id)
          ? e
          : { ...e, data: { ...(e.data as object | undefined), dimmed: true } },
      ),
    }
  }, [nodes, edges])

  /* ---------- 视口持久化句柄注册（必须在首次自动载入之前） ---------- */
  useEffect(() => {
    return registerCanvasViewport({
      get: () => getViewport(),
      set: (vp) => {
        suppressViewportSaveUntil.current = Date.now() + 800
        lastViewportRef.current = vp
        void setViewport(vp, { duration: 0 })
      },
      fit: () => {
        suppressViewportSaveUntil.current = Date.now() + 800
        void fitView({ padding: 0.15, duration: 300 })
      },
    })
  }, [getViewport, setViewport, fitView])

  const onMoveEnd = useCallback(
    (_e: unknown, viewport: Viewport) => {
      const last = lastViewportRef.current
      lastViewportRef.current = viewport
      if (Date.now() < suppressViewportSaveUntil.current) return
      if (
        last &&
        Math.abs(last.x - viewport.x) < 0.5 &&
        Math.abs(last.y - viewport.y) < 0.5 &&
        Math.abs(last.zoom - viewport.zoom) < 0.001
      ) {
        return
      }
      // 仅视口变化也落盘（轻量保存不截缩略图）；有未保存编辑时自动保存会带上视口。
      // 捕获此刻的工作流 id：2s 内若已切换工作流，绝不能拿旧视口去存新画布
      const capturedId = useCanvasStore.getState().workflow.id
      if (!capturedId) return
      if (viewportSaveTimer.current) clearTimeout(viewportSaveTimer.current)
      viewportSaveTimer.current = setTimeout(() => {
        const st = useCanvasStore.getState()
        if (
          st.workflow.id === capturedId &&
          !st.dirty &&
          !st.running &&
          !st.saving
        ) {
          void saveWorkflow({ skipThumbnail: true })
        }
      }, 2000)
    },
    [],
  )

  /* ---------- 落点工具 ---------- */
  const centerScreen = useCallback(() => {
    const rect = wrapper.current?.getBoundingClientRect()
    return rect
      ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      : { x: window.innerWidth / 2, y: window.innerHeight / 2 }
  }, [])

  const cursorScreen = useCallback(() => mouseRef.current ?? centerScreen(), [centerScreen])

  const addNodeAt = useCallback(
    (type: string, flow: { x: number; y: number }) => {
      /* 落点治理：钳制进当前视口（高节点底部不截断）+ 与已有节点错位避让（连续同点添加不重叠） */
      const spec = NODE_SPECS[type]
      const size = {
        width: spec?.width ?? 300,
        height: estimateSpecHeight(spec),
      }
      const rect = wrapper.current?.getBoundingClientRect()
      const vp = getViewport()
      const bounds: Rect | undefined = rect
        ? {
            x: -vp.x / vp.zoom,
            y: -vp.y / vp.zoom,
            width: rect.width / vp.zoom,
            height: rect.height / vp.zoom,
          }
        : undefined
      const blockers: Rect[] = useCanvasStore
        .getState()
        .nodes.filter((n) => n.type !== 'section' && !n.hidden)
        .map((n) => ({ ...n.position, ...estimateNodeSize(n) }))
      const placed = findFreePosition(flow, size, blockers, bounds)
      const id = addNode(type, placed)
      if (id) {
        useCanvasStore.getState().onNodesChange(
          useCanvasStore
            .getState()
            .nodes.map((n) => ({
              id: n.id,
              type: 'select' as const,
              selected: n.id === id,
            })),
        )
        // 落点在分组框内则自动加入该分组
        useCanvasStore.getState().syncGroupMemberships([id])
        // 避让后仍在视口外时平移跟随，确保新节点可见
        if (
          bounds &&
          (placed.x < bounds.x ||
            placed.y < bounds.y ||
            placed.x + size.width > bounds.x + bounds.width ||
            placed.y + size.height > bounds.y + bounds.height)
        ) {
          void setCenter(placed.x + size.width / 2, placed.y + size.height / 2, {
            zoom: getZoom(),
            duration: 300,
          })
        }
      }
      return id
    },
    [addNode, getViewport, getZoom, setCenter],
  )

  const openAddPicker = useCallback(
    (screen: { x: number; y: number }) => {
      setMenu(null)
      setPicker({
        screen,
        flow: screenToFlowPosition(screen),
        title: '添加节点',
        items: visibleSpecs(NODE_TYPE_LIST).map((spec) => ({ spec })),
      })
    },
    [screenToFlowPosition],
  )

  /* ---------- 文件拖入 / 粘贴成节点 ---------- */
  const createMediaNode = useCallback(
    (kind: MediaKind, url: string, name: string, flow: { x: number; y: number }) => {
      const store = useCanvasStore.getState()
      /* 新体系：拖入/粘贴统一建素材节点（source=upload）；注册表未就绪时回退旧节点 */
      if (NODE_SPECS.material) {
        const id = addNodeAt('material', flow)
        if (!id) return
        store.updateNodeData(id, {
          label: name || '素材',
          params: { source: 'upload', assetKind: kind, assetUrl: url, assetName: name },
        })
        store.setNodeOutput(id, kind, { kind, url, meta: { source: 'upload' } })
        store.setNodeRunState(id, 'success', { stage: '素材就绪', progress: 100 })
        store.syncGroupMemberships([id])
        return
      }
      if (kind === 'image') {
        const id = addNodeAt('imageUpload', flow)
        if (!id) return
        store.updateNodeData(id, { label: name || '图片上传' })
        store.setNodeOutput(id, 'image', { kind: 'image', url, meta: { source: 'upload' } })
        store.setNodeRunState(id, 'success', { stage: '上传就绪', progress: 100 })
        store.syncGroupMemberships([id])
        return
      }
      const id = addNodeAt('asset', flow)
      if (!id) return
      store.updateNodeParam(id, 'assetKind', kind)
      store.updateNodeParam(id, 'assetUrl', url)
      store.updateNodeParam(id, 'assetName', name)
      store.updateNodeData(id, { label: name || '素材引用' })
      store.setNodeOutput(id, kind, { kind, url, meta: { source: 'upload' } })
      store.setNodeRunState(id, 'success', { stage: '素材就绪', progress: 100 })
      store.syncGroupMemberships([id])
    },
    [],
  )

  const createPromptNode = useCallback(
    (text: string, flow: { x: number; y: number }) => {
      const store = useCanvasStore.getState()
      const id = addNodeAt('prompt', flow)
      if (!id) return
      store.updateNodeParam(id, 'text', text)
      store.syncGroupMemberships([id])
    },
    [addNodeAt],
  )

  const handleFiles = useCallback(
    async (files: File[], baseFlow: { x: number; y: number }) => {
      const store = useCanvasStore.getState()
      const supported = files.filter((f) => mediaKindOf(f) !== null)
      const unsupported = files.length - supported.length
      if (unsupported > 0) {
        store.showToast(
          'error',
          `${unsupported} 个文件不支持（仅图片 / 视频 / 音频 / 文本）`,
        )
      }
      if (supported.length === 0) return
      const media = supported.filter((f) => mediaKindOf(f) !== 'text')
      if (media.length > 0) {
        store.showToast('info', `正在上传 ${media.length} 个文件…`)
      }
      let ok = 0
      // 串行上传：落点级联排布、失败逐个透传，不互相阻塞成败统计
      for (let i = 0; i < supported.length; i++) {
        const file = supported[i]
        const kind = mediaKindOf(file)!
        const flow = { x: baseFlow.x + i * 40, y: baseFlow.y + i * 40 }
        try {
          if (kind === 'text') {
            if (file.size > 200 * 1024) throw new Error('文本文件过大（上限 200KB）')
            createPromptNode(await file.text(), flow)
          } else {
            const url = await uploadFileToCanvas(file)
            createMediaNode(kind, url, file.name, flow)
          }
          ok += 1
        } catch (err) {
          store.showToast(
            'error',
            `「${file.name}」${err instanceof Error ? err.message : '上传失败'}`,
          )
        }
      }
      if (ok > 0) store.showToast('success', `已添加 ${ok} 个素材节点`)
    },
    [createMediaNode, createPromptNode],
  )

  /* ---------- 拖拽添加（节点库 + 系统文件） ---------- */
  const onDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    // 拖到浮层面板（Agent/Inspector/picker 等）上不算拖入画布：不亮高亮、落点无效
    if ((e.target as HTMLElement).closest('[data-canvas-overlay]')) {
      e.dataTransfer.dropEffect = 'none'
      setFileDragOver(false)
      return
    }
    const isFile = Array.from(e.dataTransfer.types).includes('Files')
    e.dataTransfer.dropEffect = isFile ? 'copy' : 'move'
    if (isFile) setFileDragOver(true)
  }, [])

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      setFileDragOver(false)
      // 落在浮层面板内（Agent/Inspector/picker 等）不建节点，避免文件/节点误落画布
      if ((e.target as HTMLElement).closest('[data-canvas-overlay]')) return
      const position = screenToFlowPosition({ x: e.clientX, y: e.clientY })
      const files = Array.from(e.dataTransfer.files ?? [])
      if (files.length > 0) {
        void handleFiles(files, position)
        return
      }
      const type = e.dataTransfer.getData('application/ai-node')
      if (!type || !NODE_SPECS[type]) return
      addNodeAt(type, position)
    },
    [screenToFlowPosition, addNodeAt, handleFiles],
  )

  /* ---------- 面板点击添加（画布中央） ---------- */
  useEffect(() => {
    const handler = (e: Event) => {
      const type = (e as CustomEvent<string>).detail
      if (!NODE_SPECS[type]) return
      const rect = wrapper.current?.getBoundingClientRect()
      const cx = rect ? rect.left + rect.width / 2 : window.innerWidth / 2
      const cy = rect ? rect.top + rect.height / 2 : window.innerHeight / 2
      const position = screenToFlowPosition({ x: cx, y: cy })
      addNodeAt(type, position)
    }
    window.addEventListener('ai-canvas:add-node', handler)
    return () => window.removeEventListener('ai-canvas:add-node', handler)
  }, [screenToFlowPosition, addNodeAt])

  /* ---------- 素材库：插入素材节点 / 填入指定素材节点 ---------- */
  const pendingAssetTarget = useRef<string | null>(null)
  useEffect(() => {
    const onPickFor = (e: Event) => {
      pendingAssetTarget.current = (e as CustomEvent<string>).detail || null
    }
    window.addEventListener('ai-canvas:pick-asset-for', onPickFor)
    /* 素材库关闭且未插入时清掉待填目标，避免之后误填 */
    const unsub = useCanvasStore.subscribe((st, prev) => {
      if (prev?.assetsOpen && !st.assetsOpen) {
        window.setTimeout(() => { pendingAssetTarget.current = null }, 300)
      }
    })
    return () => {
      window.removeEventListener('ai-canvas:pick-asset-for', onPickFor)
      unsub()
    }
  }, [])

  useEffect(() => {
    const handler = (e: Event) => {
      const d = (e as CustomEvent<{ kind: string; url: string; name: string }>).detail
      if (!d?.url || (!NODE_SPECS.material && !NODE_SPECS.asset)) return
      const store0 = useCanvasStore.getState()
      const targetId = pendingAssetTarget.current
      pendingAssetTarget.current = null
      const target = targetId ? store0.nodes.find((n) => n.id === targetId) : undefined
      if (target && target.type === 'material') {
        // M6：填入不同类型素材前校验出边
        const conflict = store0.edges.filter(
          (e) => e.source === target.id && (e.sourceHandle ?? '') !== d.kind,
        )
        if (conflict.length > 0 && String(target.data.params?.assetKind ?? 'image') !== d.kind) {
          store0.showToast(
            'error',
            `该素材节点已有 ${conflict.length} 条连线从旧类型端口连出，换成新类型会使连线失效：请先断开这些连线`,
          )
          return
        }
        store0.updateNodeData(target.id, {
          label: d.name || target.data.label,
          params: {
            ...target.data.params,
            source: 'library',
            assetKind: d.kind,
            assetUrl: d.url,
            assetName: d.name,
          },
          outputs: { [d.kind]: { kind: d.kind as MediaKind, url: d.url, meta: { source: 'asset-library' } } },
          runState: 'success',
          stage: '素材就绪',
          progress: 100,
          error: undefined,
        })
        store0.showToast('success', `已填入素材「${d.name}」`)
        return
      }
      const rect = wrapper.current?.getBoundingClientRect()
      const cx = rect ? rect.left + rect.width / 2 : window.innerWidth / 2
      const cy = rect ? rect.top + rect.height / 2 : window.innerHeight / 2
      const position = screenToFlowPosition({ x: cx, y: cy })
      const store = useCanvasStore.getState()
      const useMaterial = !!NODE_SPECS.material
      const id = addNodeAt(useMaterial ? 'material' : 'asset', position)
      if (!id) return
      if (useMaterial) store.updateNodeParam(id, 'source', 'library')
      store.updateNodeParam(id, 'assetKind', d.kind)
      store.updateNodeParam(id, 'assetUrl', d.url)
      store.updateNodeParam(id, 'assetName', d.name)
      store.updateNodeData(id, { label: d.name || (useMaterial ? '素材' : '素材引用') })
      store.setNodeOutput(id, d.kind, {
        kind: d.kind as 'image' | 'video' | 'audio',
        url: d.url,
        meta: { source: 'asset-library' },
      })
      store.setNodeRunState(id, 'success', { stage: '素材就绪', progress: 100 })
      store.showToast('success', `已插入素材「${d.name}」`)
    }
    window.addEventListener('ai-canvas:insert-asset', handler)
    return () => window.removeEventListener('ai-canvas:insert-asset', handler)
  }, [screenToFlowPosition, addNodeAt])

  /* ---------- 首次进入：自动载入最近作品 ---------- */
  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch('/api/workflows', { cache: 'no-store' })
        const j = await res.json()
        if (j.items?.length > 0) {
          await openWorkflow(j.items[0].id)
        }
      } catch {
        /* 忽略 */
      }
    })()
     
  }, [])

  /* ---------- 自动保存 ---------- */
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const unsub = useCanvasStore.subscribe((s, prev) => {
      // 变脏、或已脏状态下又有新编辑（dirtyVersion 变化，含保存期间的编辑）都排程：
      // 否则保存期间的编辑因 dirty 无 false→true 跳变而永远等不到下一次自动保存
      if (
        s.dirty &&
        s.workflow.id &&
        (!prev?.dirty || s.dirtyVersion !== prev.dirtyVersion)
      ) {
        // 捕获发起时刻的工作流 id：若到点时画布已切换为其他工作流，
        // 绝不能用旧 id 保存新内容（会造成数据覆盖），直接放弃本次自动保存
        const capturedId = s.workflow.id
        clearTimeout(timer)
        timer = setTimeout(() => {
          const st = useCanvasStore.getState()
          if (
            st.dirty &&
            !st.running &&
            st.workflow.id &&
            st.workflow.id === capturedId
          ) {
            void saveWorkflow()
          }
        }, 1800)
      }
    })
    return () => {
      clearTimeout(timer)
      unsub()
    }
  }, [])

  /* ---------- 快捷键 ---------- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const meta = e.ctrlKey || e.metaKey
      const typing = isTypingTarget(e.target)
      const key = e.key.toLowerCase()
      if (meta && key === 'j') {
        e.preventDefault()
        setAgentOpen((v) => !v)
        return
      }
      if (meta && key === 's') {
        e.preventDefault()
        void saveWorkflow()
        return
      }
      if (meta && e.key === 'Enter') {
        e.preventDefault()
        void runWorkflow()
        return
      }
      if (meta && key === 'f' && !typing) {
        e.preventDefault()
        setPicker(null)
        setMenu(null)
        setSearchOpen(true)
        return
      }
      if (typing) return
      const store = useCanvasStore.getState()
      if (meta && !e.shiftKey && key === 'z') {
        e.preventDefault()
        store.undo()
        return
      }
      if ((meta && e.shiftKey && key === 'z') || (meta && key === 'y')) {
        e.preventDefault()
        store.redo()
        return
      }
      if (meta && key === 'c') {
        if (store.copySelection()) {
          // 写入标记，粘贴时与系统剪贴板文本区分（失败则 paste 事件回退内部剪贴板）
          void navigator.clipboard
            ?.writeText(NODE_CLIPBOARD_MARKER)
            .catch(() => undefined)
        }
        return
      }
      if (meta && key === 'v') {
        // 不 preventDefault：paste 事件负责分流（文件/文本/节点）；
        // 若 paste 事件未触发（系统剪贴板为空等），兜底粘贴内部节点
        if (pasteFallbackTimer.current) clearTimeout(pasteFallbackTimer.current)
        pasteFallbackTimer.current = setTimeout(() => {
          useCanvasStore.getState().pasteClipboard()
        }, 150)
        return
      }
      if (meta && key === 'a') {
        e.preventDefault()
        store.onNodesChange(
          store.nodes.map((n) => ({
            id: n.id,
            type: 'select' as const,
            selected: !n.hidden,
          })),
        )
        return
      }
      if (meta && key === 'd') {
        e.preventDefault()
        // 原地复制：内部剪贴板复制+粘贴（偏移 56px、保留内部连线、一次撤销）
        if (store.copySelection()) {
          void navigator.clipboard
            ?.writeText(NODE_CLIPBOARD_MARKER)
            .catch(() => undefined)
          store.pasteClipboard()
        }
        return
      }
      if (meta && key === 'g') {
        e.preventDefault()
        if (e.shiftKey) {
          // Ctrl+Shift+G：解组当前选中分组（或包含所选节点的分组）
          const st = useCanvasStore.getState()
          let gid = st.selectedGroupId
          if (!gid) {
            const selectedIds = new Set(st.nodes.filter((n) => n.selected).map((n) => n.id))
            const hit = st.groups.find((g) => g.nodeIds.some((id) => selectedIds.has(id)))
            gid = hit?.id ?? null
          }
          if (gid) {
            st.ungroup(gid)
          } else {
            st.showToast('info', '请先选中一个分组再解组')
          }
        } else {
          store.createGroupFromSelection()
        }
        return
      }
      if (meta || e.altKey) return
      if (e.key === 'Delete' || e.key === 'Backspace') {
        // 分组框选中时 Delete = 解组（保留节点）；节点选中时交由 React Flow 删除
        const st = useCanvasStore.getState()
        if (st.selectedGroupId) {
          e.preventDefault()
          st.ungroup(st.selectedGroupId)
          return
        }
      }
      if (e.key === 'Escape') {
        setMenu(null)
        setPicker(null)
        setSearchOpen(false)
        setHelpOpen(false)
        useCanvasStore.getState().setSelectedGroupId(null)
        return
      }
      /* 以下单键：对话框/浮层打开时不触发（避免与弹窗内操作冲突） */
      if (anyDialogOpen() || picker || searchOpen) return
      if (helpOpen && e.key !== '?') return
      if (e.key === 'Tab') {
        e.preventDefault()
        openAddPicker(cursorScreen())
        return
      }
      if (e.key === '?') {
        e.preventDefault()
        setHelpOpen((v) => !v)
        return
      }
      if (e.shiftKey) return
      const flowAtCursor = () => screenToFlowPosition(cursorScreen())
      switch (key) {
        case 'n':
          openAddPicker(cursorScreen())
          break
        case 't':
          addNodeAt('prompt', flowAtCursor())
          break
        case 'i':
          addNodeAt('imageGen', flowAtCursor())
          break
        case 'v':
          addNodeAt('textToVideo', flowAtCursor())
          break
        case 'u':
          addNodeAt(NODE_SPECS.material ? 'material' : 'imageUpload', flowAtCursor())
          break
        case 'f':
          void fitView({ duration: 400, padding: 0.15 })
          break
        case 'm':
          setMiniMapVisible((v) => !v)
          break
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openAddPicker, cursorScreen, screenToFlowPosition, addNodeAt, fitView, picker, searchOpen, helpOpen])

  /* ---------- 方向键微移（capture 抢占 React Flow 选区矩形的内置移动，统一 1px/10px） ---------- */
  useEffect(() => {
    const diffs: Record<string, { x: number; y: number }> = {
      ArrowUp: { x: 0, y: -1 },
      ArrowDown: { x: 0, y: 1 },
      ArrowLeft: { x: -1, y: 0 },
      ArrowRight: { x: 1, y: 0 },
    }
    const onKey = (e: KeyboardEvent) => {
      const diff = diffs[e.key]
      if (!diff || e.ctrlKey || e.metaKey || e.altKey) return
      if (isTypingTarget(e.target) || anyDialogOpen()) return
      const store = useCanvasStore.getState()
      const selected = store.nodes.filter((n) => n.selected && !n.hidden)
      if (selected.length === 0) return
      e.preventDefault()
      e.stopPropagation()
      // 一次按键序列（长按 repeat）只入一次撤销栈
      if (!e.repeat) store.commit()
      const step = e.shiftKey ? 10 : 1
      store.onNodesChange(
        selected.map((n) => ({
          id: n.id,
          type: 'position' as const,
          position: {
            x: n.position.x + diff.x * step,
            y: n.position.y + diff.y * step,
          },
        })),
      )
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  /* ---------- 粘贴分流：文件/图片 → 素材节点；文本 → 提示词节点；节点标记 → 内部粘贴 ---------- */
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (pasteFallbackTimer.current) {
        clearTimeout(pasteFallbackTimer.current)
        pasteFallbackTimer.current = null
      }
      if (isTypingTarget(e.target) || anyDialogOpen()) return
      const data = e.clipboardData
      if (!data) return
      const files = Array.from(data.files ?? [])
      const flow = screenToFlowPosition(cursorScreen())
      if (files.length > 0) {
        e.preventDefault()
        void handleFiles(files, flow)
        return
      }
      const text = data.getData('text/plain')
      if (text === NODE_CLIPBOARD_MARKER) {
        e.preventDefault()
        useCanvasStore.getState().pasteClipboard()
        return
      }
      if (text.trim()) {
        e.preventDefault()
        createPromptNode(text, flow)
        useCanvasStore.getState().showToast('success', '已粘贴为提示词节点')
        return
      }
      // 系统剪贴板为空：回退内部节点粘贴
      useCanvasStore.getState().pasteClipboard()
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [screenToFlowPosition, cursorScreen, handleFiles, createPromptNode])

  /* ---------- Toast ---------- */
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(clearToast, 3200)
    return () => clearTimeout(t)
  }, [toast, clearToast])

  /* ---------- 右键菜单 ---------- */
  const openPaneMenu = useCallback(
    (e: React.MouseEvent | MouseEvent) => {
      e.preventDefault()
      const position = screenToFlowPosition({ x: e.clientX, y: e.clientY })
      setMenu({ screen: { x: e.clientX, y: e.clientY }, flow: position })
    },
    [screenToFlowPosition],
  )

  const openGroupMenu = useCallback(
    (e: React.MouseEvent, groupId: string) => {
      setMenu({
        screen: { x: e.clientX, y: e.clientY },
        flow: { x: 0, y: 0 },
        groupId,
      })
    },
    [],
  )

  const closeMenu = useCallback(() => setMenu(null), [])

  /* ---------- 拖拽对齐参考线（Smart Alignment Guides） ---------- */
  /**
   * 拖动节点时与其他节点的左/中/右、上/中/下边缘比对：
   * 屏幕距离阈值 6px 内吸附到精确对齐，并显示虚线参考线。
   * 多选拖拽 / 隐藏节点（折叠分组成员）不参与。
   */
  const ALIGN_THRESHOLD_SCREEN = 6
  const applyAlignment = useCallback(
    (dragged: Node<CanvasNodeData>, all: Node<CanvasNodeData>[]) => {
      const zoom = getZoom()
      const threshold = ALIGN_THRESHOLD_SCREEN / zoom
      const dw = dragged.measured?.width ?? 0
      const dh = dragged.measured?.height ?? 0
      const dxs = [dragged.position.x, dragged.position.x + dw / 2, dragged.position.x + dw]
      const dys = [dragged.position.y, dragged.position.y + dh / 2, dragged.position.y + dh]

      let bestV: { diff: number; line: number } | null = null
      let bestH: { diff: number; line: number } | null = null

      for (const other of all) {
        if (other.id === dragged.id || other.hidden) continue
        const ow = other.measured?.width ?? 0
        const oh = other.measured?.height ?? 0
        const oxs = [other.position.x, other.position.x + ow / 2, other.position.x + ow]
        const oys = [other.position.y, other.position.y + oh / 2, other.position.y + oh]
        for (const dx of dxs) {
          for (const ox of oxs) {
            const diff = ox - dx
            if (
              Math.abs(diff) <= threshold &&
              (!bestV || Math.abs(diff) < Math.abs(bestV.diff))
            ) {
              bestV = { diff, line: ox }
            }
          }
        }
        for (const dy of dys) {
          for (const oy of oys) {
            const diff = oy - dy
            if (
              Math.abs(diff) <= threshold &&
              (!bestH || Math.abs(diff) < Math.abs(bestH.diff))
            ) {
              bestH = { diff, line: oy }
            }
          }
        }
      }

      const snapX = bestV?.diff ?? 0
      const snapY = bestH?.diff ?? 0
      if (snapX !== 0 || snapY !== 0) {
        onNodesChange([
          {
            id: dragged.id,
            type: 'position',
            position: { x: dragged.position.x + snapX, y: dragged.position.y + snapY },
          },
        ])
      }
      useCanvasStore.getState().setGuides({
        vertical: bestV ? [bestV.line] : [],
        horizontal: bestH ? [bestH.line] : [],
      })
    },
    [getZoom, onNodesChange],
  )

  const onNodeDrag = useCallback(
    (_e: unknown, dragged: Node<CanvasNodeData>, draggedNodes: Node<CanvasNodeData>[]) => {
      const store = useCanvasStore.getState()
      const ids = (draggedNodes as { id: string }[]).map((n) => n.id)
      /* 分组成员拖拽预览：悬停命中分组框时实时高亮（多选拖拽也生效） */
      store.setGroupDragHint(ids.length > 0 ? store.computeGroupDragHint(ids) : null)
      if (draggedNodes.length !== 1) {
        store.setGuides(null)
        return
      }
      applyAlignment(dragged, useCanvasStore.getState().nodes)
    },
    [applyAlignment],
  )

  /* ---------- 连线校验 ---------- */
  const isValidConnection = useCallback(
    (conn: Connection | Edge) => {
      const src = useCanvasStore.getState().nodes.find((n) => n.id === conn.source)
      const tgt = useCanvasStore.getState().nodes.find((n) => n.id === conn.target)
      if (!src || !tgt || src.id === tgt.id) return false
      return isConnectionValid(
        { type: src.type as string, handleId: conn.sourceHandle ?? null },
        { type: tgt.type as string, handleId: conn.targetHandle ?? null },
        src.data,
      )
    },
    [],
  )

  /* ---------- connect-on-drop：拖线落空白弹「下一步」 ---------- */
  const onConnectEnd = useCallback(
    (
      event: MouseEvent | TouchEvent,
      connectionState: {
        isValid: boolean | null
        fromNode: { id: string } | null
        fromHandle: { id?: string | null; type?: string } | null
        toNode: unknown
        toHandle: unknown
      },
    ) => {
      // 落在节点/端口上（含校验失败）不弹菜单，只处理落空白
      if (connectionState.isValid !== null || connectionState.toNode || connectionState.toHandle) {
        return
      }
      const target = event.target as HTMLElement | null
      if (!target?.classList?.contains('react-flow__pane')) return
      const fromNodeId = connectionState.fromNode?.id
      const fromHandleId = connectionState.fromHandle?.id
      const handleType = connectionState.fromHandle?.type
      if (!fromNodeId || !fromHandleId || (handleType !== 'source' && handleType !== 'target')) {
        return
      }
      const fromNode = useCanvasStore.getState().nodes.find((n) => n.id === fromNodeId)
      const fromSpec = NODE_SPECS[fromNode?.type ?? '']
      if (!fromNode || !fromSpec) return
      const port =
        handleType === 'source'
          ? fromSpec.outputs.find((o) => o.id === fromHandleId)
          : fromSpec.inputs.find((i) => i.id === fromHandleId)
      if (!port) return
      const kind = port.kind
      // 按数据类型过滤：输出口拖出→能接该类型的输入节点；输入口拖出→能产该类型的输出节点
      const items: PickerItem[] = visibleSpecs(NODE_TYPE_LIST).flatMap((spec) => {
        if (handleType === 'source') {
          const inp =
            spec.inputs.find((i) => i.kind === kind && !portHidden(i)) ??
            spec.inputs.find((i) => i.kind === kind)
          return inp ? [{ spec, portLabel: inp.label, portKind: kind }] : []
        }
        const out =
          spec.outputs.find((o) => o.kind === kind && !portHidden(o)) ??
          spec.outputs.find((o) => o.kind === kind)
        return out ? [{ spec, portLabel: out.label, portKind: kind }] : []
      })
      if (items.length === 0) {
        showToast('info', `没有可连接的${kindMeta(kind).label}节点`)
        return
      }
      const point =
        'changedTouches' in event
          ? { x: event.changedTouches[0].clientX, y: event.changedTouches[0].clientY }
          : { x: event.clientX, y: event.clientY }
      setMenu(null)
      setPicker({
        screen: point,
        flow: screenToFlowPosition(point),
        title:
          handleType === 'source'
            ? `下一步 · 接「${fromNode.data.label ?? fromSpec.name}」的输出`
            : `上一步 · 为「${fromNode.data.label ?? fromSpec.name}」提供输入`,
        items,
        connect: { fromNodeId, fromHandleId, handleType, kind },
      })
    },
    [screenToFlowPosition, showToast],
  )

  /** picker 选中：普通添加，或建节点+自动连线（整批一次 commit，可一次撤销） */
  const onPickerPick = useCallback(
    (item: PickerItem) => {
      const current = picker
      setPicker(null)
      if (!current) return
      if (!current.connect) {
        addNodeAt(item.spec.type, current.flow)
        return
      }
      const { fromNodeId, fromHandleId, handleType, kind } = current.connect
      const store = useCanvasStore.getState()
      const fromNode = store.nodes.find((n) => n.id === fromNodeId)
      if (!fromNode) return
      const width = item.spec.width ?? 300
      const position =
        handleType === 'source'
          ? { x: current.flow.x, y: current.flow.y - 40 }
          : { x: current.flow.x - width, y: current.flow.y - 40 }
      const data = createNodeData(item.spec.type)
      // 素材/素材引用反向建上游时激活与目标类型匹配的输出端口
      if (item.spec.type === 'asset' || item.spec.type === 'material') {
        data.params.assetKind = kind
        if (item.spec.type === 'material') data.params.source = 'library'
      }
      const newId = makeLocalNodeId()
      const newNode: Node<CanvasNodeData> = {
        id: newId,
        type: item.spec.type,
        position,
        data,
        selected: true,
      }
      const targetPort =
        handleType === 'source'
          ? item.spec.inputs.find((i) => i.kind === kind && !portHidden(i)) ??
            item.spec.inputs.find((i) => i.kind === kind)
          : null
      const sourcePort =
        handleType === 'target'
          ? item.spec.outputs.find((o) => o.kind === kind && !portHidden(o)) ??
            item.spec.outputs.find((o) => o.kind === kind)
          : null
      const conn: Connection =
        handleType === 'source'
          ? {
              source: fromNodeId,
              sourceHandle: fromHandleId,
              target: newId,
              targetHandle: targetPort?.id ?? null,
            }
          : {
              source: newId,
              sourceHandle: sourcePort?.id ?? null,
              target: fromNodeId,
              targetHandle: fromHandleId,
            }
      const srcData = handleType === 'source' ? fromNode.data : data
      const srcType = handleType === 'source' ? (fromNode.type as string) : item.spec.type
      const tgtType = handleType === 'source' ? item.spec.type : (fromNode.type as string)
      if (
        !isConnectionValid(
          { type: srcType, handleId: conn.sourceHandle },
          { type: tgtType, handleId: conn.targetHandle },
          srcData,
        )
      ) {
        showToast('error', '端口类型不匹配，无法连接')
        return
      }
      store.commit()
      const newEdge: Edge = {
        id: `e_${conn.source}_${conn.sourceHandle}_${conn.target}_${conn.targetHandle}`,
        source: conn.source,
        sourceHandle: conn.sourceHandle,
        target: conn.target,
        targetHandle: conn.targetHandle,
        type: 'canvas',
      }
      useCanvasStore.setState((s) => ({
        nodes: [
          ...s.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)),
          newNode,
        ],
        // 同一目标输入端口仅保留一条连线；multiple 端口多线汇入不替换（与 store 规则一致）
        edges: [
          ...s.edges.filter(
            (e) =>
              (targetPort && portMultiple(targetPort)) ||
              !(e.target === conn.target && e.targetHandle === conn.targetHandle),
          ),
          newEdge,
        ],
        dirty: true,
        selectedNodeId: newId,
      }))
      store.syncGroupMemberships([newId])
    },
    [picker, addNodeAt, showToast],
  )

  /* ---------- 边重连：拖端点改接，类型校验（与新建连线同规则） ---------- */
  const onReconnect = useCallback(
    (oldEdge: Edge, newConnection: Connection) => {
      const store = useCanvasStore.getState()
      const src = store.nodes.find((n) => n.id === newConnection.source)
      const tgt = store.nodes.find((n) => n.id === newConnection.target)
      if (!src || !tgt || src.id === tgt.id) return
      const ok = isConnectionValid(
        { type: src.type as string, handleId: newConnection.sourceHandle },
        { type: tgt.type as string, handleId: newConnection.targetHandle },
        src.data,
      )
      if (!ok) {
        showToast('error', '端口类型不匹配，无法重连')
        return
      }
      const tgtPort = NODE_SPECS[tgt.type ?? '']?.inputs.find(
        (i) => i.id === newConnection.targetHandle,
      )
      const tgtMultiple = !!tgtPort && portMultiple(tgtPort)
      store.commit()
      // oldEdge 可能来自 displayEdges、带链路高亮注入的瞬态 data.dimmed，
      // 重连落 store 前剥离，避免发暗状态被持久化/长期残留
      const { dimmed: _dimmed, ...restEdgeData } =
        (oldEdge.data as Record<string, unknown> | undefined) ?? {}
      useCanvasStore.setState((s) => ({
        edges: [
          ...s.edges.filter(
            (e) =>
              e.id !== oldEdge.id &&
              (tgtMultiple ||
                !(
                  e.target === newConnection.target &&
                  e.targetHandle === newConnection.targetHandle
                )),
          ),
          {
            ...oldEdge,
            data:
              Object.keys(restEdgeData).length > 0 ? restEdgeData : undefined,
            id: `e_${newConnection.source}_${newConnection.sourceHandle}_${newConnection.target}_${newConnection.targetHandle}`,
            source: newConnection.source,
            sourceHandle: newConnection.sourceHandle,
            target: newConnection.target,
            targetHandle: newConnection.targetHandle,
            type: 'canvas',
            selected: true,
          },
        ],
        dirty: true,
      }))
    },
    [showToast],
  )

  /* ---------- ⌘F 搜索定位 ---------- */
  const locateNode = useCallback(
    (nodeId: string) => {
      const store = useCanvasStore.getState()
      const node = store.nodes.find((n) => n.id === nodeId)
      setSearchOpen(false)
      if (!node) return
      store.onNodesChange(
        store.nodes.map((n) => ({
          id: n.id,
          type: 'select' as const,
          selected: n.id === nodeId,
        })),
      )
      const w = node.measured?.width ?? node.width ?? NODE_SPECS[node.type ?? '']?.width ?? 300
      const h = node.measured?.height ?? node.height ?? 160
      void setCenter(node.position.x + w / 2, node.position.y + h / 2, {
        zoom: Math.min(1.2, Math.max(getZoom(), 0.85)),
        duration: 450,
      })
      if (node.hidden) {
        showToast('info', '该节点在折叠分组内，已定位到其位置')
      }
    },
    [setCenter, getZoom, showToast],
  )

  return (
    <div className="dark flex h-dvh w-screen flex-col overflow-hidden bg-zinc-950 text-zinc-100">
      <TopBar />
      <div className="relative flex min-h-0 flex-1">
        <Palette />
        <div
          ref={wrapper}
          className="relative min-w-0 flex-1"
          onDrop={onDrop}
          onDragOver={onDragOver}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as globalThis.Node | null)) {
              setFileDragOver(false)
            }
          }}
          onMouseMove={(e) => {
            mouseRef.current = { x: e.clientX, y: e.clientY }
          }}
          onDoubleClick={(e) => {
            // 双击空白落点搜索添加（节点/控件上的双击不触发）
            const t = e.target as HTMLElement
            if (t.classList.contains('react-flow__pane')) {
              openAddPicker({ x: e.clientX, y: e.clientY })
            }
          }}
        >
          <ReactFlow<Node<CanvasNodeData>, Edge>
            nodes={displayNodes}
            edges={displayEdges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onConnectEnd={onConnectEnd}
            onReconnect={onReconnect}
            edgesReconnectable
            onlyRenderVisibleElements
            isValidConnection={isValidConnection}
            snapToGrid={snapToGrid}
            snapGrid={[16, 16]}
            onBeforeDelete={async ({ nodes: delNodes }) => {
              if (delNodes.length > 1) {
                return window.confirm(
                  `确定删除选中的 ${delNodes.length} 个节点及其连线？`,
                )
              }
              return true
            }}
            onPaneContextMenu={openPaneMenu}
            onPaneClick={(e) => {
              closeMenu()
              useCanvasStore.getState().setSelectedGroupId(null)
            }}
            onMoveStart={() => {
              closeMenu()
              setPicker(null)
            }}
            onMoveEnd={onMoveEnd}
            onNodeClick={() => useCanvasStore.getState().setSelectedGroupId(null)}
            onNodeContextMenu={(e, node) => {
              e.preventDefault()
              setMenu({
                screen: { x: e.clientX, y: e.clientY },
                flow: node.position,
                nodeId: node.id,
              })
            }}
            onNodeDragStart={() => {
              closeMenu()
              setPicker(null)
              // 拖拽开始入撤销栈：整段拖动可一次撤销
              useCanvasStore.getState().commit()
              setNodeDragging(true)
            }}
            onSelectionDragStart={() => {
              useCanvasStore.getState().commit()
              setNodeDragging(true)
            }}
            onSelectionDragStop={() => setNodeDragging(false)}
            onNodeDrag={onNodeDrag}
            onNodeDragStop={(_e, node, draggedNodes) => {
              setNodeDragging(false)
              // 单节点拖拽：落点最终吸附（防止 mouseup 原始位置覆盖拖拽中的吸附）
              if ((draggedNodes as unknown[]).length === 1) {
                applyAlignment(node, useCanvasStore.getState().nodes)
              }
              // 清除对齐参考线
              useCanvasStore.getState().setGuides(null)
              // 清除分组成员拖拽预览
              useCanvasStore.getState().setGroupDragHint(null)
              // 拖拽落点同步分组成员关系（拖入分组框=加入，拖出=移出）
              const ids = (draggedNodes as { id: string }[]).map((n) => n.id)
              if (ids.length > 0) {
                useCanvasStore.getState().syncGroupMemberships(ids)
              }
            }}
            defaultEdgeOptions={{ type: 'canvas' }}
            deleteKeyCode={['Delete', 'Backspace']}
            multiSelectionKeyCode={['Shift', 'Meta']}
            selectionOnDrag
            panOnDrag={[1, 2]}
            panActivationKeyCode="Space"
            panOnScroll
            zoomOnDoubleClick={false}
            colorMode="dark"
            minZoom={0.05}
            maxZoom={4}
            proOptions={{ hideAttribution: false }}
            className="canvas-bg"
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={22}
              size={1.4}
              color="#3f3f46"
              className="opacity-70"
            />
            {/*
              节点分组渲染层：作为 ReactFlow 子元素渲染（z-1 < 视口 z-2），
              框体在节点之下——成员节点可正常拖拽/点选，框体空白区域可拖动整组；
              之前作为外部 overlay（z-1 > 画布 z-0 stacking context）会拦截全部成员节点的鼠标事件
            */}
            <GroupLayer onGroupContextMenu={openGroupMenu} />
            <Controls
              showInteractive={false}
              position="bottom-right"
              className="!mb-10 !shadow-none"
            />
            {miniMapVisible && (
            <MiniMap
              pannable
              zoomable
              position="bottom-right"
              className="!mb-10 !mr-14 hidden md:block"
              style={{ width: 168, height: 108, borderRadius: 12 }}
              maskColor="rgba(9,9,11,0.72)"
              nodeColor={(n) => {
                const rs = (n.data as CanvasNodeData | undefined)?.runState
                if (rs === 'running') return '#f59e0b'
                if (rs === 'queued') return '#38bdf8'
                if (rs === 'failed') return '#f43f5e'
                return getAccent(NODE_SPECS[n.type ?? '']?.accent).hex
              }}
              nodeStrokeColor={(n) => {
                const rs = (n.data as CanvasNodeData | undefined)?.runState
                if (rs === 'running') return '#fde68a'
                if (rs === 'failed') return '#fda4af'
                return 'transparent'
              }}
              nodeStrokeWidth={2}
            />
            )}
          </ReactFlow>

          {/* 文件拖入高亮 */}
          {fileDragOver && (
            <div className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-amber-400/60 bg-amber-500/[0.06]">
              <span className="flex items-center gap-2 rounded-xl bg-zinc-950/85 px-4 py-2.5 text-[12px] font-medium text-amber-200 shadow-2xl">
                <UploadCloud className="h-4 w-4" />
                松开以添加为素材节点（图片 / 视频 / 音频 / 文本）
              </span>
            </div>
          )}

          {/* 落点节点选择器 / 拖线下一步菜单 */}
          {picker && (
            <NodePicker
              screen={picker.screen}
              title={picker.title}
              items={picker.items}
              onPick={onPickerPick}
              onClose={() => setPicker(null)}
            />
          )}
          {searchOpen && (
            <CanvasSearch onClose={() => setSearchOpen(false)} onLocate={locateNode} />
          )}
          {helpOpen && <ShortcutsHelp onClose={() => setHelpOpen(false)} />}

          {/* 拖拽对齐参考线（overlay，pointer-events-none 不拦截事件） */}
          <AlignmentGuides />

          {/* 多选浮动工具栏（Figma 式：编组 / 运行所选 / 批量加入分组 / 删除） */}
          <MultiSelectToolbar dragging={nodeDragging} />

          {/* 右侧 Inspector 属性面板（选中单个节点时） */}
          <Inspector />

          {/* Agent 对话驱动画布（⌘J 开关） */}
          <AgentPanel open={agentOpen} onClose={() => setAgentOpen(false)} />
          {!agentOpen && (
            <button
              onClick={() => setAgentOpen(true)}
              title="Agent 驱动画布（Ctrl/⌘+J）"
              className="absolute bottom-4 left-4 z-30 flex items-center gap-1.5 rounded-xl border border-fuchsia-500/40 bg-zinc-950/85 px-3 py-2 text-[12px] font-medium text-fuchsia-200 shadow-2xl backdrop-blur transition hover:bg-fuchsia-500/15"
            >
              <Sparkles className="h-4 w-4" /> Agent
            </button>
          )}

          {/* 空画布引导 */}
          {nodes.length === 0 && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
              <div className="pointer-events-auto flex max-w-sm flex-col items-center gap-3 rounded-2xl border border-zinc-800/80 bg-zinc-950/80 px-8 py-8 text-center shadow-2xl backdrop-blur">
                <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-500/25 to-fuchsia-500/25">
                  <Sparkles className="h-6 w-6 text-amber-300" />
                </span>
                <h3 className="text-[15px] font-semibold text-zinc-100">开始你的 AI 视频创作</h3>
                <p className="text-[11px] leading-relaxed text-zinc-500">
                  从左侧节点库拖入「文本」「素材」「文生视频」等节点，
                  <br />
                  连线编排工作流，一键运行生成
                </p>
                <button
                  onClick={() => setTemplatesOpen(true)}
                  className="mt-1 rounded-lg bg-gradient-to-r from-amber-500 to-orange-500 px-4 py-2 text-[12px] font-semibold text-zinc-950 shadow-[0_0_24px_-6px_rgba(245,158,11,0.7)] transition hover:from-amber-400 hover:to-orange-400"
                >
                  浏览模板快速开始
                </button>
                <p className="mt-1 flex items-center gap-1 text-[10px] text-zinc-600">
                  <MousePointer2 className="h-3 w-3" />
                  双击空白 / Tab 搜索添加 · 拖入文件成素材 · ? 查看快捷键
                </p>
              </div>
            </div>
          )}

          {/* 右键菜单 */}
          {menu && (
            <div
              data-canvas-overlay=""
              className="fixed z-50 w-52 overflow-hidden rounded-xl border border-zinc-700/80 bg-zinc-900/97 py-1 shadow-2xl backdrop-blur"
              style={{
                left: Math.max(8, Math.min(menu.screen.x, window.innerWidth - 220)),
                top: Math.max(56, Math.min(menu.screen.y, window.innerHeight - 380 - 36)),
              }}
              onMouseLeave={closeMenu}
            >
              {menu.groupId ? (
                <GroupMenuItems
                  groupId={menu.groupId}
                  closeMenu={closeMenu}
                />
              ) : menu.nodeId ? (
                <NodeMenuItems
                  nodeId={menu.nodeId}
                  closeMenu={closeMenu}
                  batchIds={
                    selectedNodeCount > 1 &&
                    useCanvasStore.getState().nodes.find((n) => n.id === menu.nodeId)?.selected
                      ? useCanvasStore.getState().nodes.filter((n) => n.selected).map((n) => n.id)
                      : []
                  }
                />
              ) : (
                <>
                  {selectedNodeCount >= 2 && (
                    <>
                      <MenuItem
                        icon={<Boxes className="h-3.5 w-3.5 text-sky-300" />}
                        label={`将 ${selectedNodeCount} 个所选节点编组`}
                        onClick={() => {
                          useCanvasStore.getState().createGroupFromSelection()
                          closeMenu()
                        }}
                      />
                      <div className="mx-2 my-1 h-px bg-zinc-800" />
                    </>
                  )}
                  <p className="border-b border-zinc-800 px-3 pb-1.5 pt-1 text-[9px] uppercase tracking-wider text-zinc-600">
                    添加节点
                  </p>
                  <div className="max-h-72 overflow-y-auto scrollbar-thin">
                    {visibleSpecs(NODE_TYPE_LIST).map((s) => {
                      const accent = getAccent(s.accent)
                      return (
                        <MenuItem
                          key={s.type}
                          icon={
                            <span className={cn('h-2 w-2 rounded-full', accent.solid)} />
                          }
                          label={
                            <span className="flex items-center gap-1.5">
                              {s.name}
                              <SpecBadge spec={s} />
                            </span>
                          }
                          onClick={() => {
                            addNodeAt(s.type, menu.flow)
                            closeMenu()
                          }}
                        />
                      )
                    })}
                  </div>
                </>
              )}
            </div>
          )}

          {/* Toast */}
          {toast && (
            <div
              className={cn(
                'absolute bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-xl border px-4 py-2.5 text-[12px] shadow-2xl backdrop-blur animate-in fade-in slide-in-from-bottom-2 duration-300',
                toast.type === 'success' && 'border-emerald-500/30 bg-emerald-500/15 text-emerald-200',
                toast.type === 'error' && 'border-rose-500/30 bg-rose-500/15 text-rose-200',
                toast.type === 'info' && 'border-zinc-600/40 bg-zinc-800/90 text-zinc-200',
              )}
            >
              {toast.message}
            </div>
          )}
        </div>
      </div>
      <StatusBar
        miniMapVisible={miniMapVisible}
        onToggleMiniMap={() => setMiniMapVisible((v) => !v)}
        onOpenHelp={() => setHelpOpen(true)}
        onOpenSearch={() => setSearchOpen(true)}
      />
      <LibraryDialog />
      <TemplatesDialog />
      <AssetsDialog />
      <HistoryDialog />
      <SettingsDialog />
    </div>
  )
}

function MenuItem({
  icon,
  label,
  onClick,
  danger,
}: {
  icon: React.ReactNode
  label: React.ReactNode
  onClick: () => void
  danger?: boolean
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-2 px-3 py-1.5 text-left text-[11px] transition',
        danger ? 'text-rose-300 hover:bg-rose-500/15' : 'text-zinc-300 hover:bg-zinc-800',
      )}
    >
      {icon}
      {label}
    </button>
  )
}

/**
 * 节点右键菜单：多选批量区（编组/运行所选/批量入组/删除所选） + 单节点区
 * 分组加入/移出直接操作 groups（commit 入撤销栈），与拖拽同步同一套空组自动解散逻辑
 */
function NodeMenuItems({
  nodeId,
  closeMenu,
  batchIds = [],
}: {
  nodeId: string
  closeMenu: () => void
  batchIds?: string[]
}) {
  const node = useCanvasStore((s) => s.nodes.find((n) => n.id === nodeId))
  const groups = useCanvasStore((s) => s.groups)
  const removeNode = useCanvasStore((s) => s.removeNode)
  const duplicateNode = useCanvasStore((s) => s.duplicateNode)
  if (!node) return null
  const spec = NODE_SPECS[node.type ?? '']
  const ownGroup = groups.find((g) => g.nodeIds.includes(nodeId))
  const joinableGroups = groups.filter((g) => g.id !== ownGroup?.id)
  const isBatch = batchIds.length > 1
  const batchJoinable = groups.filter(
    (g) => !batchIds.every((id) => g.nodeIds.includes(id)),
  )

  /** 加入/移出分组：直接变更 nodeIds，空组自动解散（可撤销） */
  const mutateMembership = (target: 'remove' | string) => {
    const st = useCanvasStore.getState()
    st.commit()
    let nextGroups = st.groups.map((g) => ({ ...g, nodeIds: [...g.nodeIds] }))
    if (target === 'remove' && ownGroup) {
      nextGroups = nextGroups
        .map((g) =>
          g.id === ownGroup.id
            ? { ...g, nodeIds: g.nodeIds.filter((x) => x !== nodeId) }
            : g,
        )
        .filter((g) => g.nodeIds.length > 0)
      const dissolved = nextGroups.length < st.groups.length
      useCanvasStore.setState({
        groups: nextGroups,
        selectedGroupId:
          st.selectedGroupId === ownGroup.id && dissolved ? null : st.selectedGroupId,
        dirty: true,
      })
      st.showToast('success', `已将「${node.data.label ?? spec?.name ?? nodeId}」移出「${ownGroup.name}」`)
    } else if (target !== 'remove') {
      const g = nextGroups.find((x) => x.id === target)
      if (!g) return
      // 先移出原有分组再加入新组（一个节点同时只属于一个分组）
      nextGroups = nextGroups.map((x) => ({
        ...x,
        nodeIds: x.nodeIds.filter((id) => id !== nodeId),
      }))
      nextGroups = nextGroups
        .map((x) => (x.id === target ? { ...x, nodeIds: [...x.nodeIds, nodeId] } : x))
        .filter((x) => x.nodeIds.length > 0)
      useCanvasStore.setState({ groups: nextGroups, dirty: true })
      st.showToast('success', `已将「${node.data.label ?? spec?.name ?? nodeId}」加入「${g.name}」`)
    }
  }

  return (
    <>
      <p className="truncate border-b border-zinc-800 px-3 pb-1.5 pt-1 text-[9px] uppercase tracking-wider text-zinc-600">
        {isBatch ? `已选 ${batchIds.length} 个节点` : node.data.label ?? spec?.name ?? '节点操作'}
      </p>
      {/* 批量操作区（多选右键时置顶） */}
      {isBatch && (
        <>
          <MenuItem
            icon={<Boxes className="h-3.5 w-3.5 text-sky-300" />}
            label={`将 ${batchIds.length} 个节点编组`}
            onClick={() => {
              useCanvasStore.getState().createGroupFromSelection()
              closeMenu()
            }}
          />
          <MenuItem
            icon={<Play className="h-3.5 w-3.5 text-amber-300" />}
            label={`运行所选（自动补齐上游）`}
            onClick={() => {
              void runSelected()
              closeMenu()
            }}
          />
          {batchJoinable.length > 0 && (
            <div className="px-1.5 pb-0.5 pt-0.5">
              <p className="px-1.5 pb-1 text-[9px] text-zinc-600">批量加入分组</p>
              <div className={cn('space-y-0.5', batchJoinable.length > 4 && 'max-h-36 overflow-y-auto scrollbar-thin')}>
                {batchJoinable.map((g) => {
                  const c = getGroupColor(g.color)
                  return (
                    <button
                      key={g.id}
                      onClick={() => {
                        addNodesToGroup(batchIds, g.id)
                        closeMenu()
                      }}
                      className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-[11px] text-zinc-300 transition hover:bg-zinc-800"
                    >
                      <FolderInput className="h-3 w-3 text-emerald-300" />
                      <span className={cn('h-1.5 w-1.5 rounded-full', c.dot)} />
                      <span className="truncate">{g.name}</span>
                      <span className="ml-auto text-[9px] text-zinc-600">{g.nodeIds.length}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}
          <MenuItem
            icon={<Trash2 className="h-3.5 w-3.5 text-rose-300" />}
            label={`删除所选 ${batchIds.length} 个节点`}
            danger
            onClick={() => {
              batchIds.forEach((id) => removeNode(id))
              closeMenu()
            }}
          />
          <div className="mx-2 my-1 h-px bg-zinc-800" />
          <p className="px-3 pb-0.5 pt-0.5 text-[9px] text-zinc-600">
            指向节点：{node.data.label ?? spec?.name}
          </p>
        </>
      )}
      {spec?.executable && !isBatch && (
        <MenuItem
          icon={<Play className="h-3.5 w-3.5 text-amber-300" />}
          label="仅运行此节点"
          onClick={() => {
            void runNode(nodeId)
            closeMenu()
          }}
        />
      )}
      <MenuItem
        icon={<Copy className="h-3.5 w-3.5" />}
        label="复制节点"
        onClick={() => {
          duplicateNode(nodeId)
          closeMenu()
        }}
      />
      <MenuItem
        icon={<Pencil className="h-3.5 w-3.5 text-sky-300" />}
        label="重命名"
        onClick={() => {
          const name = window.prompt('重命名节点', String(node.data.label ?? spec?.name ?? ''))
          if (name && name.trim()) {
            useCanvasStore.getState().updateNodeData(nodeId, { label: name.trim() })
          }
          closeMenu()
        }}
      />
      <MenuItem
        icon={<PanelRight className="h-3.5 w-3.5 text-teal-300" />}
        label="属性面板"
        onClick={() => {
          useCanvasStore
            .getState()
            .onNodesChange([
              ...useCanvasStore.getState().nodes.map((n) => ({ id: n.id, type: 'select' as const, selected: n.id === nodeId })),
            ])
          closeMenu()
        }}
      />
      {/* 分组操作（单节点模式） */}
      {!isBatch && (joinableGroups.length > 0 || ownGroup) && (
        <div className="mx-2 my-1 h-px bg-zinc-800" />
      )}
      {!isBatch && joinableGroups.length > 0 && (
        <div className="px-1.5 pb-0.5 pt-1">
          <p className="px-1.5 pb-1 text-[9px] text-zinc-600">加入分组</p>
          <div className={cn('space-y-0.5', joinableGroups.length > 4 && 'max-h-36 overflow-y-auto scrollbar-thin')}>
            {joinableGroups.map((g) => {
              const c = getGroupColor(g.color)
              return (
                <button
                  key={g.id}
                  onClick={() => {
                    mutateMembership(g.id)
                    closeMenu()
                  }}
                  className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-[11px] text-zinc-300 transition hover:bg-zinc-800"
                >
                  <FolderInput className="h-3 w-3 text-emerald-300" />
                  <span className={cn('h-1.5 w-1.5 rounded-full', c.dot)} />
                  <span className="truncate">{g.name}</span>
                  <span className="ml-auto text-[9px] text-zinc-600">{g.nodeIds.length}</span>
                </button>
              )
            })}
          </div>
        </div>
      )}
      {!isBatch && ownGroup && (
        <MenuItem
          icon={<FolderMinus className="h-3.5 w-3.5 text-rose-300" />}
          label={`移出「${ownGroup.name}」`}
          onClick={() => {
            mutateMembership('remove')
            closeMenu()
          }}
        />
      )}
      {!isBatch && (
        <>
          <div className="mx-2 my-1 h-px bg-zinc-800" />
          <MenuItem
            icon={<Trash2 className="h-3.5 w-3.5 text-rose-300" />}
            label="删除节点"
            danger
            onClick={() => {
              removeNode(nodeId)
              closeMenu()
            }}
          />
        </>
      )}
    </>
  )
}

/**
 * 批量把节点加入分组：直接变更 nodeIds（commit 入撤销栈），
 * 每个节点单归属——加入前先从原有分组移除，空组自动解散。
 * 供多选工具栏 / 节点右键菜单共用。
 */
function addNodesToGroup(nodeIds: string[], groupId: string) {
  const st = useCanvasStore.getState()
  const g = st.groups.find((x) => x.id === groupId)
  if (!g || nodeIds.length === 0) return
  st.commit()
  const idSet = new Set(nodeIds)
  let nextGroups = st.groups.map((x) => ({
    ...x,
    nodeIds: x.nodeIds.filter((id) => !idSet.has(id)),
  }))
  nextGroups = nextGroups
    .map((x) => (x.id === groupId ? { ...x, nodeIds: [...x.nodeIds, ...nodeIds] } : x))
    .filter((x) => x.nodeIds.length > 0)
  const dissolved = nextGroups.length < st.groups.length
  useCanvasStore.setState({
    groups: nextGroups,
    selectedGroupId:
      st.selectedGroupId && dissolved && !nextGroups.some((x) => x.id === st.selectedGroupId)
        ? null
        : st.selectedGroupId,
    dirty: true,
  })
  st.showToast('success', `已将 ${nodeIds.length} 个节点加入「${g.name}」`)
}

/**
 * 多选对齐/分布：左对齐 / 顶对齐 / 水平等距 / 垂直等距（Figma 式，commit 可撤销）
 */
function alignSelected(mode: 'left' | 'top' | 'hdist' | 'vdist') {
  const st = useCanvasStore.getState()
  const sel = st.nodes.filter((n) => n.selected)
  if (sel.length < 2) return
  st.commit()
  const items = sel.map((n) => ({
    id: n.id,
    x: n.position.x,
    y: n.position.y,
    w: n.measured?.width ?? 300,
    h: n.measured?.height ?? 120,
  }))
  const pos = new Map<string, { x: number; y: number }>(items.map((n) => [n.id, { x: n.x, y: n.y }]))
  if (mode === 'left') {
    const L = Math.min(...items.map((n) => n.x))
    items.forEach((n) => pos.set(n.id, { x: L, y: n.y }))
  } else if (mode === 'top') {
    const T = Math.min(...items.map((n) => n.y))
    items.forEach((n) => pos.set(n.id, { x: n.x, y: T }))
  } else if (mode === 'hdist') {
    if (items.length < 3) return
    const sorted = [...items].sort((a, b) => a.x - b.x)
    const first = sorted[0]
    const last = sorted[sorted.length - 1]
    const totalW = sorted.reduce((a, n) => a + n.w, 0)
    const gap = (last.x + last.w - first.x - totalW) / (sorted.length - 1)
    let cur = first.x
    sorted.forEach((n) => {
      pos.set(n.id, { x: Math.round(cur), y: n.y })
      cur += n.w + gap
    })
  } else if (mode === 'vdist') {
    if (items.length < 3) return
    const sorted = [...items].sort((a, b) => a.y - b.y)
    const first = sorted[0]
    const last = sorted[sorted.length - 1]
    const totalH = sorted.reduce((a, n) => a + n.h, 0)
    const gap = (last.y + last.h - first.y - totalH) / (sorted.length - 1)
    let cur = first.y
    sorted.forEach((n) => {
      pos.set(n.id, { x: n.x, y: Math.round(cur) })
      cur += n.h + gap
    })
  }
  st.onNodesChange(
    [...pos.entries()].map(([id, position]) => ({ id, type: 'position' as const, position })),
  )
}

/**
 * 多选浮动工具栏（Figma 式）：选中 ≥2 个节点时浮现在选区上方，
 * 提供编组 / 运行所选 / 批量加入分组 / 对齐分布 / 删除；拖拽过程中隐藏避免闪烁。
 */
function MultiSelectToolbar({ dragging }: { dragging: boolean }) {
  /* 订阅收窄：只订阅选中节点（shallow 比较），无关节点变化不重渲染 */
  const selected = useCanvasStore(
    useShallow((s) => s.nodes.filter((n) => n.selected)),
  )
  const groups = useCanvasStore((s) => s.groups)
  const removeNode = useCanvasStore((s) => s.removeNode)
  const transform = useStore((s) => s.transform)
  const [groupMenuOpen, setGroupMenuOpen] = useState(false)
  const [alignMenuOpen, setAlignMenuOpen] = useState(false)

  const bounds = useMemo(() => {
    if (selected.length < 2) return null
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const n of selected) {
      const w = n.measured?.width ?? 300
      const h = n.measured?.height ?? 120
      minX = Math.min(minX, n.position.x)
      minY = Math.min(minY, n.position.y)
      maxX = Math.max(maxX, n.position.x + w)
      maxY = Math.max(maxY, n.position.y + h)
    }
    return { minX, minY, maxX, maxY }
  }, [selected])

  if (!bounds || dragging) return null
  const [tx, ty, zoom] = transform
  const left = bounds.minX * zoom + tx
  const top = bounds.minY * zoom + ty - 46

  const selectedIds = selected.map((n) => n.id)
  const joinableGroups = groups.filter(
    (g) => !selected.every((n) => g.nodeIds.includes(n.id)),
  )

  return (
    <div
      className="nodrag absolute z-20 flex animate-in fade-in slide-in-from-bottom-1 items-center gap-0.5 rounded-xl border border-zinc-700/80 bg-zinc-900/95 p-1 shadow-2xl backdrop-blur duration-150"
      style={{
        left: Math.max(8, left),
        top: Math.max(8, top),
      }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <span className="px-1.5 text-[10px] font-medium text-zinc-500">
        已选 {selected.length}
      </span>
      <div className="mx-0.5 h-4 w-px bg-zinc-800" />
      <ToolButton
        icon={<Boxes className="h-3.5 w-3.5" />}
        label="编组"
        tone="sky"
        title={`将 ${selected.length} 个节点编组（Ctrl+G）`}
        onClick={() => useCanvasStore.getState().createGroupFromSelection()}
      />
      <ToolButton
        icon={<Play className="h-3.5 w-3.5" />}
        label="运行所选"
        tone="amber"
        title="运行选中节点（自动补齐缺少输出的上游依赖）"
        onClick={() => void runSelected()}
      />
      {joinableGroups.length > 0 && (
        <div className="relative">
          <ToolButton
            icon={<FolderInput className="h-3.5 w-3.5" />}
            label="加入分组"
            tone="emerald"
            title="把所选节点批量加入分组"
            active={groupMenuOpen}
            onClick={() => {
              setGroupMenuOpen((v) => !v)
              setAlignMenuOpen(false)
            }}
          />
          {groupMenuOpen && (
            <div className="absolute left-0 top-full z-30 mt-1.5 w-44 overflow-hidden rounded-lg border border-zinc-700/80 bg-zinc-900/97 py-1 shadow-2xl backdrop-blur">
              <p className="px-2.5 pb-1 pt-0.5 text-[9px] uppercase tracking-wider text-zinc-600">
                加入到…
              </p>
              {joinableGroups.map((g) => {
                const c = getGroupColor(g.color)
                return (
                  <button
                    key={g.id}
                    onClick={() => {
                      addNodesToGroup(selectedIds, g.id)
                      setGroupMenuOpen(false)
                    }}
                    className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-[11px] text-zinc-300 transition hover:bg-zinc-800"
                  >
                    <span className={cn('h-1.5 w-1.5 rounded-full', c.dot)} />
                    <span className="truncate">{g.name}</span>
                    <span className="ml-auto text-[9px] text-zinc-600">{g.nodeIds.length}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}
      <div className="mx-0.5 h-4 w-px bg-zinc-800" />
      {/* 对齐 / 分布 */}
      <div className="relative">
        <ToolButton
          icon={<AlignHorizontalJustifyCenter className="h-3.5 w-3.5" />}
          label="对齐"
          tone="sky"
          title="对齐与分布"
          active={alignMenuOpen}
          onClick={() => {
            setAlignMenuOpen((v) => !v)
            setGroupMenuOpen(false)
          }}
        />
        {alignMenuOpen && (
          <div className="absolute left-0 top-full z-30 mt-1.5 w-40 overflow-hidden rounded-lg border border-zinc-700/80 bg-zinc-900/97 py-1 shadow-2xl backdrop-blur">
            {([
              { mode: 'left', label: '左对齐', icon: <AlignStartVertical className="h-3.5 w-3.5 text-sky-300" /> },
              { mode: 'top', label: '顶对齐', icon: <AlignStartHorizontal className="h-3.5 w-3.5 text-sky-300" /> },
              { mode: 'hdist', label: '水平等距分布', icon: <AlignHorizontalDistributeCenter className="h-3.5 w-3.5 text-sky-300" />, disabled: selected.length < 3 },
              { mode: 'vdist', label: '垂直等距分布', icon: <AlignVerticalDistributeCenter className="h-3.5 w-3.5 text-sky-300" />, disabled: selected.length < 3 },
            ] as { mode: 'left' | 'top' | 'hdist' | 'vdist'; label: string; icon: React.ReactNode; disabled?: boolean }[]).map(
              ({ mode, label, icon, disabled }) => (
                <button
                  key={mode}
                  disabled={disabled}
                  onClick={() => {
                    alignSelected(mode)
                    setAlignMenuOpen(false)
                  }}
                  className={cn(
                    'flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[11px] transition',
                    disabled
                      ? 'cursor-not-allowed text-zinc-700'
                      : 'text-zinc-300 hover:bg-zinc-800',
                  )}
                  title={disabled ? '等距分布需要至少 3 个节点' : undefined}
                >
                  {icon}
                  {label}
                </button>
              ),
            )}
          </div>
        )}
      </div>
      <div className="mx-0.5 h-4 w-px bg-zinc-800" />
      <ToolButton
        icon={<Trash2 className="h-3.5 w-3.5" />}
        label="删除"
        tone="rose"
        danger
        title={`删除所选 ${selected.length} 个节点（可撤销）`}
        onClick={() => {
          selectedIds.forEach((id) => removeNode(id))
        }}
      />
    </div>
  )
}

function ToolButton({
  icon,
  label,
  tone,
  title,
  onClick,
  danger,
  active,
}: {
  icon: React.ReactNode
  label: string
  tone: 'sky' | 'amber' | 'emerald' | 'rose'
  title: string
  onClick: () => void
  danger?: boolean
  active?: boolean
}) {
  const tones: Record<string, string> = {
    sky: 'text-sky-300 hover:bg-sky-500/15',
    amber: 'text-amber-300 hover:bg-amber-500/15',
    emerald: 'text-emerald-300 hover:bg-emerald-500/15',
    rose: 'text-rose-300 hover:bg-rose-500/15',
  }
  return (
    <button
      onClick={onClick}
      title={title}
      className={cn(
        'flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-medium transition',
        danger ? 'text-rose-300 hover:bg-rose-500/15' : tones[tone],
        active && 'bg-zinc-800',
      )}
    >
      {icon}
      {label}
    </button>
  )
}

export function Editor() {
  return (
    <ReactFlowProvider>
      <CanvasInner />
    </ReactFlowProvider>
  )
}

/** 分组右键菜单项：重命名 / 换色 / 解组 / 删除分组与成员 */
function GroupMenuItems({
  groupId,
  closeMenu,
}: {
  groupId: string
  closeMenu: () => void
}) {
  const group = useCanvasStore((s) => s.groups.find((g) => g.id === groupId))
  if (!group) return null
  const color = getGroupColor(group.color)
  return (
    <>
      <p className="flex items-center gap-1.5 border-b border-zinc-800 px-3 pb-1.5 pt-1 text-[9px] uppercase tracking-wider text-zinc-600">
        <span className={cn('h-2 w-2 rounded-full', color.dot)} />
        分组 · {group.nodeIds.length} 节点
      </p>
      <MenuItem
        icon={<Play className="h-3.5 w-3.5 text-amber-300" />}
        label="运行分组（自动补齐上游）"
        onClick={() => {
          void runGroup(group.id)
          closeMenu()
        }}
      />
      <MenuItem
        icon={
          group.collapsed ? (
            <ChevronsRight className="h-3.5 w-3.5 text-emerald-300" />
          ) : (
            <ChevronsLeft className="h-3.5 w-3.5 text-sky-300" />
          )
        }
        label={group.collapsed ? '展开分组' : '折叠分组（收起为卡片）'}
        onClick={() => {
          useCanvasStore.getState().toggleGroupCollapse(group.id)
          closeMenu()
        }}
      />
      <MenuItem
        icon={<FoldVertical className="h-3.5 w-3.5 text-zinc-300" />}
        label="折叠全部分组 / 展开"
        onClick={() => {
          const st = useCanvasStore.getState()
          const anyOpen = st.groups.some((g) => !g.collapsed)
          st.groups.forEach((g) => {
            if (anyOpen !== !!g.collapsed) {
              st.setGroupCollapsed(g.id, anyOpen, { silent: true })
            }
          })
          st.showToast('info', anyOpen ? '已折叠全部分组' : '已展开全部分组')
          closeMenu()
        }}
      />
      <MenuItem
        icon={<Pencil className="h-3.5 w-3.5" />}
        label="重命名分组"
        onClick={() => {
          const name = window.prompt('重命名分组', group.name)
          if (name && name.trim()) {
            useCanvasStore.getState().renameGroup(group.id, name.trim())
          }
          closeMenu()
        }}
      />
      <div className="flex items-center gap-1.5 px-3 py-1.5">
        <span className="text-[10px] text-zinc-500">颜色</span>
        <span className="flex items-center gap-1">
          {GROUP_COLORS.map((c) => (
            <button
              key={c.key}
              onClick={() => useCanvasStore.getState().setGroupColor(group.id, c.key)}
              className={cn(
                'h-3.5 w-3.5 rounded-full border transition hover:scale-110',
                c.dot,
                group.color === c.key
                  ? 'border-white/80 ring-1 ring-white/40'
                  : 'border-transparent',
              )}
              title={c.label}
            />
          ))}
        </span>
      </div>
      <div className="mx-2 my-0.5 h-px bg-zinc-800" />
      <MenuItem
        icon={<UngroupIcon className="h-3.5 w-3.5 text-zinc-300" />}
        label="解组（保留节点）"
        onClick={() => {
          useCanvasStore.getState().ungroup(group.id)
          closeMenu()
        }}
      />
      <MenuItem
        icon={<Trash2 className="h-3.5 w-3.5 text-rose-300" />}
        label="删除分组与全部成员"
        danger
        onClick={() => {
          if (
            window.confirm(
              `确定删除分组「${group.name}」及其 ${group.nodeIds.length} 个节点？可用撤销恢复。`,
            )
          ) {
            useCanvasStore.getState().deleteGroupAndNodes(group.id)
          }
          closeMenu()
        }}
      />
    </>
  )
}
