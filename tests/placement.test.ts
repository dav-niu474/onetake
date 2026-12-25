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
})
