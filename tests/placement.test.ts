import { describe, expect, test } from 'bun:test'
import {
  clampToBounds,
  findFreePosition,
  layoutPositions,
  rectsOverlap,
} from '../src/lib/ai-canvas/placement'

describe('placement', () => {
  test('同点连续添加错位避让不重叠', () => {
    const size = { width: 300, height: 320 }
    const first = { x: 100, y: 100, ...size }
    const pos = findFreePosition({ x: 100, y: 100 }, size, [first])
    expect(rectsOverlap({ ...pos, ...size }, first)).toBe(false)
    const second = { ...pos, ...size }
    const pos2 = findFreePosition({ x: 100, y: 100 }, size, [first, second])
    expect(rectsOverlap({ ...pos2, ...size }, first)).toBe(false)
    expect(rectsOverlap({ ...pos2, ...size }, second)).toBe(false)
  })

  test('高节点钳制进视口 bounds', () => {
    const pos = clampToBounds(
      { x: 900, y: 700 },
      { width: 300, height: 420 },
      { x: 0, y: 0, width: 1200, height: 800 },
    )
    expect(pos.x + 300).toBeLessThanOrEqual(1200)
    expect(pos.y + 420).toBeLessThanOrEqual(800)
    expect(pos.y).toBeGreaterThanOrEqual(0)
  })

  test('避让优先落在 bounds 内', () => {
    const size = { width: 300, height: 300 }
    const bounds = { x: 0, y: 0, width: 1000, height: 700 }
    const pos = findFreePosition({ x: 650, y: 350 }, size, [{ x: 650, y: 350, ...size }], bounds)
    expect(pos.x).toBeGreaterThanOrEqual(0)
    expect(pos.y).toBeGreaterThanOrEqual(0)
    expect(pos.x + size.width).toBeLessThanOrEqual(bounds.width)
    expect(pos.y + size.height).toBeLessThanOrEqual(bounds.height)
  })

  test('整理布局横向分层且按实际高度排布不重叠', () => {
    const nodes = [
      { id: 'a', width: 300, height: 500 },
      { id: 'b', width: 300, height: 200 },
      { id: 'c', width: 320, height: 300 },
    ]
    const pos = layoutPositions(nodes, [{ source: 'a', target: 'c' }, { source: 'b', target: 'c' }])
    expect(pos.c.x).toBeGreaterThan(pos.a.x + 300)
    expect(pos.b.y).toBeGreaterThanOrEqual(pos.a.y + 500)
    expect(rectsOverlap({ ...pos.a, width: 300, height: 500 }, { ...pos.b, width: 300, height: 200 })).toBe(false)
  })
  test('异类不同高度连续添加不重叠（字幕压文本生成回归）', () => {
    // 文本生成实际高 560、字幕 480：旧估算统一 380 时候选落在高节点下半截
    const tall = { x: 100, y: 100, width: 280, height: 560 }
    const subSize = { width: 300, height: 480 }
    const pos = findFreePosition({ x: 100, y: 100 }, subSize, [tall])
    expect(rectsOverlap({ ...pos, ...subSize }, tall)).toBe(false)
    const placed = [tall, { ...pos, ...subSize }]
    const pos2 = findFreePosition({ x: 100, y: 100 }, { width: 300, height: 300 }, placed)
    for (const b of placed) expect(rectsOverlap({ ...pos2, width: 300, height: 300 }, b)).toBe(false)
  })

  test('整理布局无连线多节点横向多列而非单列', () => {
    const nodes = Array.from({ length: 16 }, (_, i) => ({ id: `n${i}`, width: 300, height: 450 }))
    const pos = layoutPositions(nodes, [])
    const xs = new Set(Object.values(pos).map((p) => p.x))
    const maxY = Math.max(...Object.values(pos).map((p) => p.y + 450))
    const maxX = Math.max(...Object.values(pos).map((p) => p.x + 300))
    expect(xs.size).toBeGreaterThanOrEqual(3)
    // 宽高比接近视口，fitView 缩放明显高于单列的 ~13-27%
    expect(maxX / maxY).toBeGreaterThan(0.8)
    expect(maxY).toBeLessThan(16 * 498 / 2)
    const rects = nodes.map((n) => ({ ...pos[n.id], width: n.width, height: n.height }))
    for (let i = 0; i < rects.length; i++)
      for (let j = i + 1; j < rects.length; j++)
        expect(rectsOverlap(rects[i], rects[j])).toBe(false)
  })
})
