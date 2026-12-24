/**
 * Agent 操作纯逻辑单测（bun test）
 * 覆盖：校验通过路径、非法 op 逐条拒绝、连线端口类型、参数白名单、
 * 应用到图（布局避重叠/连线替换/删除清组）、模型输出解析、提示词构建。
 */
/// <reference types="bun-types" />
import { describe, expect, test } from 'bun:test'
import {
  applyOpsToGraph,
  buildAgentSystemPrompt,
  parseAgentResponse,
  validateOps,
  type AgentGraph,
} from '../src/lib/ai-canvas/agent-ops'
import { createNodeData } from '../src/lib/ai-canvas/types'

function node(id: string, type: string, x = 0, y = 0, label?: string) {
  const data = createNodeData(type)
  if (label) data.label = label
  return { id, type, position: { x, y }, data }
}

function baseGraph(): AgentGraph {
  return {
    nodes: [
      node('p1', 'prompt', 0, 0, '创意'),
      node('img1', 'imageGen', 400, 0, '主图'),
      node('vid1', 'imageToVideo', 800, 0, '成片'),
    ],
    edges: [
      { id: 'e1', source: 'p1', sourceHandle: 'text', target: 'img1', targetHandle: 'text' },
    ],
    groups: [{ id: 'g1', name: '组', color: 'amber', nodeIds: ['p1', 'img1'] }],
  }
}

describe('validateOps 通过路径', () => {
  test('新建+连线+设参+运行整批通过，ref 可被后续引用', () => {
    const { valid, rejected } = validateOps(
      [
        { op: 'addNode', ref: 'tts1', type: 'tts', label: '旁白', params: { fallbackText: '你好世界' } },
        { op: 'connect', source: 'p1', target: 'tts1' },
        { op: 'setParam', node: '$tts1', key: 'speed', value: 1.2 },
        { op: 'run', node: 'tts1' },
      ],
      baseGraph(),
    )
    expect(rejected).toEqual([])
    expect(valid).toHaveLength(4)
    // connect 端口按类型推断补全
    const conn = valid[1].op
    expect(conn.op).toBe('connect')
    if (conn.op === 'connect') {
      expect(conn.sourceHandle).toBe('text')
      expect(conn.targetHandle).toBe('text')
    }
    expect(valid[0].description).toContain('旁白')
  })

  test('无 ref 的 addNode 也能被系统占位引用校验通过', () => {
    const { valid, rejected } = validateOps(
      [{ op: 'addNode', type: 'prompt', params: { text: '一只猫' } }],
      baseGraph(),
    )
    expect(rejected).toEqual([])
    expect(valid).toHaveLength(1)
  })

  test('run 无 node = 运行整个工作流', () => {
    const { valid, rejected } = validateOps([{ op: 'run' }], baseGraph())
    expect(rejected).toEqual([])
    expect(valid[0].description).toContain('整个工作流')
  })
})

describe('validateOps 非法 op 拒绝', () => {
  test('未知操作/未知节点类型/引用不存在逐条拒绝且不影响合法项', () => {
    const { valid, rejected } = validateOps(
      [
        { op: 'explode' },
        { op: 'addNode', type: 'hologram' },
        { op: 'setLabel', node: '不存在的id', label: 'x' },
        { op: 'setLabel', node: 'p1', label: '新创意' },
      ],
      baseGraph(),
    )
    expect(valid).toHaveLength(1)
    expect(rejected).toHaveLength(3)
    expect(rejected[0].reason).toContain('未知操作')
    expect(rejected[1].reason).toContain('未知节点类型')
    expect(rejected[2].reason).toContain('不存在')
  })

  test('引用尚未创建的 ref（顺序错误）被拒绝', () => {
    const { valid, rejected } = validateOps(
      [
        { op: 'connect', source: 'later', target: 'img1' },
        { op: 'addNode', ref: 'later', type: 'prompt' },
      ],
      baseGraph(),
    )
    expect(valid).toHaveLength(1)
    expect(rejected).toHaveLength(1)
  })

  test('删除后再引用被拒绝；重复 ref 被拒绝', () => {
    const { rejected } = validateOps(
      [
        { op: 'remove', node: 'img1' },
        { op: 'setParam', node: 'img1', key: 'prompt', value: 'x' },
        { op: 'addNode', ref: 'a', type: 'prompt' },
        { op: 'addNode', ref: 'a', type: 'prompt' },
      ],
      baseGraph(),
    )
    expect(rejected).toHaveLength(2)
  })

  test('不可执行节点不能单独 run', () => {
    const { valid, rejected } = validateOps([{ op: 'run', node: 'p1' }], baseGraph())
    expect(valid).toHaveLength(0)
    expect(rejected[0].reason).toContain('不可执行')
  })

  test('ops 不是数组时整体拒绝', () => {
    const { valid, rejected } = validateOps('nope', baseGraph())
    expect(valid).toHaveLength(0)
    expect(rejected).toHaveLength(1)
  })
})

describe('连线端口类型校验', () => {
  test('image 输出连 text 输入被拒绝并说明类型', () => {
    const { valid, rejected } = validateOps(
      [
        {
          op: 'connect',
          source: 'img1',
          sourceHandle: 'image',
          target: 'vid1',
          targetHandle: 'text',
        },
      ],
      baseGraph(),
    )
    expect(valid).toHaveLength(0)
    expect(rejected[0].reason).toContain('类型不匹配')
  })

  test('image→image 合法；重复连线与自连被拒绝', () => {
    const ok = validateOps(
      [{ op: 'connect', source: 'img1', target: 'vid1', targetHandle: 'image' }],
      baseGraph(),
    )
    expect(ok.rejected).toEqual([])

    const dup = validateOps(
      [{ op: 'connect', source: 'p1', sourceHandle: 'text', target: 'img1', targetHandle: 'text' }],
      baseGraph(),
    )
    expect(dup.rejected[0].reason).toContain('已存在')

    const self = validateOps(
      [{ op: 'connect', source: 'img1', target: 'img1' }],
      baseGraph(),
    )
    expect(self.rejected[0].reason).toContain('自己')
  })

  test('不存在的端口被拒绝；成环被拒绝', () => {
    const badPort = validateOps(
      [{ op: 'connect', source: 'img1', sourceHandle: 'nope', target: 'vid1', targetHandle: 'image' }],
      baseGraph(),
    )
    expect(badPort.rejected).toHaveLength(1)

    const graph: AgentGraph = {
      nodes: [node('a', 'enhancer'), node('b', 'enhancer', 400)],
      edges: [{ id: 'e', source: 'a', sourceHandle: 'text', target: 'b', targetHandle: 'text' }],
    }
    const cycle = validateOps(
      [{ op: 'connect', source: 'b', sourceHandle: 'text', target: 'a', targetHandle: 'text' }],
      graph,
    )
    expect(cycle.rejected[0].reason).toContain('环路')
  })

  test('素材引用节点只能从当前 assetKind 端口连出', () => {
    const asset = node('as1', 'asset')
    asset.data.params.assetKind = 'video'
    const graph: AgentGraph = { nodes: [asset, node('vp', 'videoPreview', 400), node('ip', 'imagePreview', 400, 300)], edges: [] }
    const bad = validateOps(
      [{ op: 'connect', source: 'as1', sourceHandle: 'image', target: 'ip', targetHandle: 'image' }],
      graph,
    )
    expect(bad.rejected).toHaveLength(1)
    const good = validateOps(
      [{ op: 'connect', source: 'as1', sourceHandle: 'video', target: 'vp', targetHandle: 'video' }],
      graph,
    )
    expect(good.rejected).toEqual([])
  })

  test('同批 setParam 改 assetKind 后连线按新类型校验', () => {
    const asset = node('as1', 'asset')
    const graph: AgentGraph = { nodes: [asset, node('vp', 'videoPreview', 400)], edges: [] }
    const { rejected } = validateOps(
      [
        { op: 'setParam', node: 'as1', key: 'assetKind', value: 'video' },
        { op: 'connect', source: 'as1', sourceHandle: 'video', target: 'vp', targetHandle: 'video' },
      ],
      graph,
    )
    expect(rejected).toEqual([])
  })
})

describe('参数白名单', () => {
  test('白名单外参数、select 越界、slider 超范围、类型错误均拒绝', () => {
    const cases: unknown[][] = [
      [{ op: 'setParam', node: 'img1', key: 'apiKey', value: 'sk-x' }],
      [{ op: 'setParam', node: 'img1', key: 'size', value: '9999x9999' }],
      [{ op: 'addNode', type: 'tts', params: { speed: 99 } }],
      [{ op: 'addNode', type: 'textToVideo', params: { withAudio: 'yes' } }],
      [{ op: 'addNode', type: 'prompt', params: { text: 42 } }],
    ]
    for (const ops of cases) {
      const { valid, rejected } = validateOps(ops, baseGraph())
      expect(valid).toHaveLength(0)
      expect(rejected).toHaveLength(1)
    }
  })

  test('合法 select/slider/switch 通过', () => {
    const { rejected } = validateOps(
      [
        { op: 'setParam', node: 'img1', key: 'size', value: '576x1024' },
        { op: 'addNode', type: 'textToVideo', params: { quality: 'speed', withAudio: true } },
      ],
      baseGraph(),
    )
    expect(rejected).toEqual([])
  })
})

describe('applyOpsToGraph', () => {
  let seq = 0
  const makeId = () => `new_${++seq}`

  test('整批应用：新建/连线/设参/运行目标，入参不被修改', () => {
    const graph = baseGraph()
    const snapshot = JSON.stringify(graph)
    const { valid } = validateOps(
      [
        { op: 'addNode', ref: 'tts1', type: 'tts', label: '旁白' },
        { op: 'connect', source: 'p1', target: 'tts1' },
        { op: 'setParam', node: 'tts1', key: 'fallbackText', value: '台词' },
        { op: 'run', node: 'tts1' },
      ],
      graph,
    )
    const res = applyOpsToGraph(graph, valid, { anchorId: 'p1', makeId })
    expect(JSON.stringify(graph)).toBe(snapshot)
    expect(res.changed).toBe(true)
    const created = res.nodes.find((n) => n.id === res.createdIds.tts1)!
    expect(created.data.label).toBe('旁白')
    expect(created.data.params.fallbackText).toBe('台词')
    expect(created.selected).toBe(true)
    expect(res.edges.some((e) => e.target === created.id && e.type === 'canvas')).toBe(true)
    expect(res.runTargets).toEqual([created.id])
    expect(res.selectedNodeId).toBe(created.id)
  })

  test('新节点布局在锚点右侧且不与已有节点重叠', () => {
    const graph = baseGraph()
    // 锚点右侧已有 img1/vid1 占位，新节点必须避让
    const { valid } = validateOps(
      [
        { op: 'addNode', ref: 'a', type: 'tts' },
        { op: 'addNode', ref: 'b', type: 'tts' },
        { op: 'addNode', ref: 'c', type: 'tts' },
      ],
      graph,
    )
    const res = applyOpsToGraph(graph, valid, { anchorId: 'p1', makeId })
    const news = res.nodes.filter((n) => Object.values(res.createdIds).includes(n.id))
    expect(news).toHaveLength(3)
    for (const n of news) expect(n.position.x).toBeGreaterThan(0)
    const rects = res.nodes.map((n) => ({ x: n.position.x, y: n.position.y, w: 300, h: 220 }))
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i]
        const b = rects[j]
        const overlap = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
        expect(overlap).toBe(false)
      }
    }
  })

  test('连线替换同目标端口旧线；删除清连线与分组', () => {
    const graph = baseGraph()
    const { valid } = validateOps(
      [
        { op: 'addNode', ref: 'p2', type: 'prompt', params: { text: '新提示' } },
        { op: 'connect', source: 'p2', target: 'img1', targetHandle: 'text' },
        { op: 'remove', node: 'p1' },
      ],
      graph,
    )
    const res = applyOpsToGraph(graph, valid, { makeId })
    const intoImg = res.edges.filter((e) => e.target === 'img1' && e.targetHandle === 'text')
    expect(intoImg).toHaveLength(1)
    expect(intoImg[0].source).toBe(res.createdIds.p2)
    expect(res.nodes.some((n) => n.id === 'p1')).toBe(false)
    expect(res.groups[0].nodeIds).toEqual(['img1'])
  })

  test('仅 run 操作不算结构变更', () => {
    const { valid } = validateOps([{ op: 'run' }], baseGraph())
    const res = applyOpsToGraph(baseGraph(), valid, { makeId })
    expect(res.changed).toBe(false)
    expect(res.runTargets).toEqual([null])
  })
})

describe('parseAgentResponse', () => {
  test('纯 JSON / 代码围栏 / 前后杂字均可解析', () => {
    expect(parseAgentResponse('{"reply":"好","ops":[]}').reply).toBe('好')
    const fenced = parseAgentResponse('```json\n{"reply":"好","ops":[{"op":"run"}]}\n```')
    expect(fenced.parseFailed).toBe(false)
    expect(fenced.ops).toHaveLength(1)
    const noisy = parseAgentResponse('好的，我来处理：{"reply":"已建","ops":[]} 完成')
    expect(noisy.reply).toBe('已建')
  })

  test('无法解析时保留原文且 ops 为空（不伪造操作）', () => {
    const res = parseAgentResponse('我没法输出 JSON')
    expect(res.parseFailed).toBe(true)
    expect(res.reply).toBe('我没法输出 JSON')
    expect(res.ops).toEqual([])
  })
})

describe('buildAgentSystemPrompt', () => {
  test('含节点目录、画布摘要、焦点详情与输出格式要求', () => {
    const graph = baseGraph()
    graph.nodes[0].data.params.text = '橘猫窗台'
    const prompt = buildAgentSystemPrompt(graph, ['p1'])
    expect(prompt).toContain('imageGen')
    expect(prompt).toContain('id=p1')
    expect(prompt).toContain('橘猫窗台')
    expect(prompt).toContain('"ops"')
    expect(prompt).toContain('addNode')
  })

  test('空画布摘要干净', () => {
    const prompt = buildAgentSystemPrompt({ nodes: [], edges: [] })
    expect(prompt).toContain('画布为空')
  })
})

describe('审查修复：assetKind / asset 输出 / section 布局', () => {
  let seq2 = 100
  const makeId2 = () => `fix_${++seq2}`

  test('setParam 改 assetKind 使已有连线不合法时拒绝该 op', () => {
    const asset = node('as1', 'asset')
    const graph: AgentGraph = {
      nodes: [asset, node('ip', 'imagePreview', 400)],
      edges: [
        { id: 'e', source: 'as1', sourceHandle: 'image', target: 'ip', targetHandle: 'image' },
      ],
    }
    const bad = validateOps(
      [{ op: 'setParam', node: 'as1', key: 'assetKind', value: 'video' }],
      graph,
    )
    expect(bad.valid).toHaveLength(0)
    expect(bad.rejected[0].reason).toContain('已有连线不合法')
    // 改成同类型不影响连线，放行
    const ok = validateOps(
      [{ op: 'setParam', node: 'as1', key: 'assetKind', value: 'image' }],
      graph,
    )
    expect(ok.rejected).toEqual([])
  })

  test('asset 新建带 assetUrl 时派生 outputs 并就绪', () => {
    const { valid, rejected } = validateOps(
      [
        {
          op: 'addNode',
          ref: 'a',
          type: 'asset',
          params: { assetKind: 'video', assetUrl: '/api/files/x.mp4' },
        },
      ],
      { nodes: [], edges: [] },
    )
    expect(rejected).toEqual([])
    const res = applyOpsToGraph({ nodes: [], edges: [] }, valid, { makeId: makeId2 })
    const created = res.nodes[0]
    expect(created.data.outputs.video?.url).toBe('/api/files/x.mp4')
    expect(created.data.runState).toBe('success')
  })

  test('apply setParam 改 assetKind 清 outputHistory', () => {
    const asset = node('as1', 'asset')
    asset.data.outputs = { image: { kind: 'image', url: '/a.png' } }
    asset.data.outputHistory = [
      { outputs: { image: { kind: 'image', url: '/a.png' } }, at: 1 },
    ]
    asset.data.outputHistoryIndex = 0
    const graph: AgentGraph = { nodes: [asset], edges: [] }
    const { valid } = validateOps(
      [{ op: 'setParam', node: 'as1', key: 'assetKind', value: 'video' }],
      graph,
    )
    const res = applyOpsToGraph(graph, valid, { makeId: makeId2 })
    expect(res.nodes[0].data.outputs).toEqual({})
    expect(res.nodes[0].data.outputHistory).toBeUndefined()
    expect(res.nodes[0].data.outputHistoryIndex).toBeUndefined()
  })

  test('addNode section 置底 zIndex:-1，布局高度按 spec 避重叠', () => {
    const { valid, rejected } = validateOps(
      [
        { op: 'addNode', ref: 's', type: 'section' },
        { op: 'addNode', ref: 'p', type: 'prompt' },
      ],
      { nodes: [], edges: [] },
    )
    expect(rejected).toEqual([])
    const res = applyOpsToGraph({ nodes: [], edges: [] }, valid, { makeId: makeId2 })
    const section = res.nodes.find((n) => n.type === 'section')!
    const prompt = res.nodes.find((n) => n.type === 'prompt')!
    expect(section.zIndex).toBe(-1)
    // section spec 高 420：prompt 不能排进画框高度内（旧固定 220 会重叠）
    const overlapY =
      prompt.position.y < section.position.y + 420 &&
      prompt.position.y + 220 > section.position.y
    const overlapX =
      prompt.position.x < section.position.x + 640 &&
      prompt.position.x + 300 > section.position.x
    expect(overlapX && overlapY).toBe(false)
  })
})
