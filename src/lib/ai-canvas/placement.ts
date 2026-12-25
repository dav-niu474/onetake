/**
 * 画布落点与布局的纯几何逻辑：
 * - 连续同点添加错位避让（不与已有节点重叠）
 * - 添加时钳制进当前视口（高节点底部不截断）
 * - 整理布局横向分层、按实际宽高排布
 */
export interface Size { width: number; height: number }
export interface Rect extends Size { x: number; y: number }
export interface Point { x: number; y: number }

const GAP = 24

export function rectsOverlap(a: Rect, b: Rect, gap = 0): boolean {
  return (
    a.x < b.x + b.width + gap &&
    a.x + a.width + gap > b.x &&
    a.y < b.y + b.height + gap &&
    a.y + a.height + gap > b.y
  )
}

export function clampToBounds(pos: Point, size: Size, bounds: Rect, margin = 16): Point {
  const maxX = bounds.x + bounds.width - size.width - margin
  const maxY = bounds.y + bounds.height - size.height - margin
  return {
    x: Math.min(Math.max(pos.x, bounds.x + margin), Math.max(bounds.x + margin, maxX)),
    y: Math.min(Math.max(pos.y, bounds.y + margin), Math.max(bounds.y + margin, maxY)),
  }
}

function insideBounds(pos: Point, size: Size, bounds: Rect): boolean {
  return (
    pos.x >= bounds.x &&
    pos.y >= bounds.y &&
    pos.x + size.width <= bounds.x + bounds.width &&
    pos.y + size.height <= bounds.y + bounds.height
  )
}

/**
 * 在 desired 附近找不与 blockers 重叠的位置。
 * 候选按距离由近到远（右/下/左/上及对角的整节点步长 + 级联小步），
 * 有 bounds 时优先返回 bounds 内的候选；找不到才允许落到 bounds 外（调用方再平移视口跟随）。
 */
export function findFreePosition(
  desired: Point,
  size: Size,
  blockers: Rect[],
  bounds?: Rect,
): Point {
  const start = bounds ? clampToBounds(desired, size, bounds) : desired
  const isFree = (p: Point) =>
    !blockers.some((b) => rectsOverlap({ ...p, ...size }, b, 8))
  if (isFree(start)) return start

  const stepX = size.width + GAP
  const stepY = size.height + GAP
  const candidates: Point[] = []
  // 异类高度：候选贴每个已有节点的右/下/左/上边缘（按其实际高度），
  // 只按新节点步长跳格会落在高节点下半截上
  for (const b of blockers) {
    candidates.push(
      { x: b.x + b.width + GAP, y: b.y },
      { x: b.x, y: b.y + b.height + GAP },
      { x: b.x - size.width - GAP, y: b.y },
      { x: b.x, y: b.y - size.height - GAP },
      { x: b.x + b.width + GAP, y: start.y },
      { x: start.x, y: b.y + b.height + GAP },
    )
  }
  for (let ring = 1; ring <= 6; ring++) {
    for (let dx = -ring; dx <= ring; dx++) {
      for (let dy = -ring; dy <= ring; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue
        candidates.push({ x: start.x + dx * stepX, y: start.y + dy * stepY })
      }
    }
    // 级联小步：整节点步长太远时，斜向错开也能露出标题栏
    candidates.push({ x: start.x + ring * 48, y: start.y + ring * 48 })
  }
  candidates.sort(
    (a, b) =>
      Math.hypot(a.x - start.x, a.y - start.y) - Math.hypot(b.x - start.x, b.y - start.y),
  )
  const free = candidates.filter(isFree)
  if (bounds) {
    const inBounds = free.find((p) => insideBounds(p, size, bounds))
    if (inBounds) return inBounds
  }
  return free[0] ?? { x: start.x + stepX, y: start.y }
}

/** 横向分层布局：深度决定列组，列内按实际高度累计；单列过高时换子列（横向多列），
 * 目标整体宽高比 ~1.9，避免无连线节点全挤一列 fitView 缩到 27% 不可读 */
export function layoutPositions(
  nodes: { id: string; width: number; height: number }[],
  edges: { source: string; target: string }[],
): Record<string, Point> {
  const depth: Record<string, number> = {}
  nodes.forEach((n) => (depth[n.id] = 0))
  for (let i = 0; i < nodes.length; i++) {
    edges.forEach((e) => {
      if (depth[e.target] !== undefined && depth[e.source] !== undefined) {
        depth[e.target] = Math.max(depth[e.target], depth[e.source] + 1)
      }
    })
  }
  const layers = new Map<number, typeof nodes>()
  nodes.forEach((n) => {
    const d = depth[n.id] ?? 0
    layers.set(d, [...(layers.get(d) ?? []), n])
  })
  // 按总面积与目标宽高比定单列目标高度；至少容纳最高节点、至少约 2 个节点高
  const area = nodes.reduce((sum, n) => sum + (n.width + 96) * (n.height + 48), 0)
  const tallest = Math.max(0, ...nodes.map((n) => n.height))
  const targetColH = Math.max(1150, tallest + 48, Math.sqrt(area / 1.9))
  const pos: Record<string, Point> = {}
  let x = 0
  const sortedDepths = [...layers.keys()].sort((a, b) => a - b)
  for (const d of sortedDepths) {
    const layer = layers.get(d)!
    let colX = x
    let y = 60
    let colW = 0
    for (const n of layer) {
      if (y > 60 && y + n.height > 60 + targetColH) {
        colX += colW + 64
        y = 60
        colW = 0
      }
      pos[n.id] = { x: colX, y }
      y += n.height + 48
      colW = Math.max(colW, n.width)
    }
    x = colX + colW + 120
  }
  return pos
}
