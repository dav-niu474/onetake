import { describe, expect, test } from 'bun:test'
import {
  CATEGORY_META,
  DATA_KIND_META,
  NODE_SPECS,
  NODE_TYPE_LIST,
  VISIBLE_NODE_TYPE_LIST,
  createNodeData,
  isConnectionValid,
  type NodeOutput,
} from '../src/lib/ai-canvas/types'
import { TEMPLATES } from '../src/lib/ai-canvas/templates'
import { normalizeLoadedGraph } from '../src/lib/ai-canvas/persistence'
import { useCanvasStore } from '../src/lib/ai-canvas/store'
import {
  applyOpsToGraph,
  buildNodeCatalog,
  validateOps,
  type AgentGraph,
} from '../src/lib/ai-canvas/agent-ops'

const emptyGraph: AgentGraph = { nodes: [], edges: [], groups: [] }

describe('数据类型与分类契约', () => {
  test('DataKind 含 subtitle/mask 且有展示元数据', () => {
    expect(DATA_KIND_META.subtitle.label).toBe('字幕')
    expect(DATA_KIND_META.mask.label).toBe('蒙版')
    const out: NodeOutput = {
      kind: 'image',
      url: '/a.png',
      items: [{ kind: 'image', url: '/a.png' }, { kind: 'image', url: '/b.png' }],
    }
    expect(out.items?.length).toBe(2)
  })

  test('六个新分类齐全，所有 spec 分类合法', () => {
    expect(Object.keys(CATEGORY_META).sort()).toEqual(
      ['audio', 'compose', 'image', 'organize', 'textMaterial', 'video'].sort(),
    )
    expect(CATEGORY_META.textMaterial.label).toBe('文本与素材')
    expect(CATEGORY_META.compose.label).toBe('合成与导出')
    expect(CATEGORY_META.organize.label).toBe('组织标注')
    for (const spec of NODE_TYPE_LIST) {
      expect(CATEGORY_META[spec.category]).toBeDefined()
      expect(spec.type).toBeTruthy()
    }
  })

  test('旧节点 hidden 下架但 spec 保留，可见列表不含它们', () => {
    for (const t of ['imageUpload', 'asset', 'imagePreview', 'videoPreview', 'audioPreview']) {
      expect(NODE_SPECS[t]).toBeDefined()
      expect(NODE_SPECS[t].hidden).toBe(true)
      expect(VISIBLE_NODE_TYPE_LIST.some((s) => s.type === t)).toBe(false)
    }
  })
})

describe('保留改名与合并节点', () => {
  test('prompt→文本，enhancer→文本生成且 mode 五档默认 expand', () => {
    expect(NODE_SPECS.prompt.name).toBe('文本')
    expect(NODE_SPECS.enhancer.name).toBe('文本生成')
    const mode = NODE_SPECS.enhancer.params.find((p) => p.key === 'mode')
    expect(mode?.defaultValue).toBe('expand')
    expect(mode?.options?.map((o) => o.value)).toEqual([
      'expand',
      'script',
      'storyboard',
      'translate',
      'dialogue',
    ])
    // 存量参数保留
    expect(NODE_SPECS.enhancer.params.some((p) => p.key === 'style')).toBe(true)
    expect(createNodeData('enhancer').params.mode).toBe('expand')
  })

  test('material 合并素材：source 三档、assetKind 激活输出', () => {
    const spec = NODE_SPECS.material
    expect(spec.name).toBe('素材')
    expect(spec.hidden).toBeUndefined()
    const source = spec.params.find((p) => p.key === 'source')
    expect(source?.options?.map((o) => o.value)).toEqual(['upload', 'library', 'url'])
    expect(spec.outputs.map((o) => o.id)).toEqual(['image', 'video', 'audio'])
    const data = createNodeData('material')
    data.params.assetKind = 'audio'
    expect(
      isConnectionValid(
        { type: 'material', handleId: 'audio' },
        { type: 'avMerge', handleId: 'music' },
        data,
      ),
    ).toBe(true)
    expect(
      isConnectionValid(
        { type: 'material', handleId: 'video' },
        { type: 'avMerge', handleId: 'video' },
        data,
      ),
    ).toBe(false)
  })

  test('export 导出：四类输入输出同名直通 + format/resolution/bitrate', () => {
    const spec = NODE_SPECS.export
    expect(spec.inputs.map((p) => `${p.id}:${p.kind}`)).toEqual([
      'image:image',
      'video:video',
      'audio:audio',
      'subtitle:subtitle',
    ])
    expect(spec.outputs.map((p) => p.id)).toEqual(['image', 'video', 'audio', 'subtitle'])
    expect(spec.params.map((p) => p.key)).toEqual(['format', 'resolution', 'bitrate'])
  })
})

describe('多参考与合成端口', () => {
  test('图生视频首帧/尾帧/参考图(multiple)，文生图/图生图 refs(multiple)', () => {
    const i2v = NODE_SPECS.imageToVideo.inputs
    expect(i2v.map((p) => p.id)).toEqual(['image', 'lastFrame', 'refs', 'text'])
    expect(i2v.find((p) => p.id === 'image')?.label).toBe('首帧')
    expect(i2v.find((p) => p.id === 'image')?.required).toBe(true)
    expect(i2v.find((p) => p.id === 'lastFrame')?.label).toBe('尾帧')
    expect(i2v.find((p) => p.id === 'refs')?.multiple).toBe(true)
    expect(NODE_SPECS.imageGen.inputs.find((p) => p.id === 'refs')?.multiple).toBe(true)
    expect(NODE_SPECS.imageEdit.inputs.find((p) => p.id === 'refs')?.multiple).toBe(true)
  })

  test('avMerge 多轨 video/audio配音/music/subtitle + 浏览器合成徽标', () => {
    const spec = NODE_SPECS.avMerge
    expect(spec.badge).toBe('浏览器合成')
    expect(spec.inputs.map((p) => `${p.id}:${p.kind}`)).toEqual([
      'video:video',
      'audio:audio',
      'music:audio',
      'subtitle:subtitle',
    ])
    expect(spec.inputs.find((p) => p.id === 'audio')?.label).toBe('配音')
    expect(spec.inputs.find((p) => p.id === 'audio')?.required).toBeFalsy()
    expect(spec.params.some((p) => p.key === 'musicVolume')).toBe(true)
  })

  test('concat v1-v8 + segmentCount 控制显示数 + 徽标', () => {
    const spec = NODE_SPECS.concat
    expect(spec.badge).toBe('浏览器合成')
    expect(spec.inputs.map((p) => p.id)).toEqual([
      'v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7', 'v8',
    ])
    expect(spec.inputs[0].required).toBe(true)
    expect(spec.inputs[2].required).toBeFalsy()
    const seg = spec.params.find((p) => p.key === 'segmentCount')
    expect(seg?.defaultValue).toBe(4)
    expect(seg?.min).toBe(2)
    expect(seg?.max).toBe(8)
  })

  test('subtitle/mask 连线类型校验', () => {
    expect(
      isConnectionValid(
        { type: 'subtitle', handleId: 'subtitle' },
        { type: 'avMerge', handleId: 'subtitle' },
      ),
    ).toBe(true)
    expect(
      isConnectionValid(
        { type: 'cutout', handleId: 'mask' },
        { type: 'inpaint', handleId: 'mask' },
      ),
    ).toBe(true)
    expect(
      isConnectionValid(
        { type: 'cutout', handleId: 'mask' },
        { type: 'imageEdit', handleId: 'image' },
      ),
    ).toBe(false)
  })
})

describe('新增节点 spec', () => {
  test('storyboard / anchor / subtitle / music', () => {
    expect(NODE_SPECS.storyboard.inputs[0].kind).toBe('text')
    expect(NODE_SPECS.storyboard.outputs[0].kind).toBe('text')
    const anchorRefs = NODE_SPECS.anchor.inputs.find((p) => p.id === 'refs')
    expect(anchorRefs?.multiple).toBe(true)
    expect(anchorRefs?.required).toBe(true)
    expect(NODE_SPECS.anchor.params.map((p) => p.key)).toEqual(['anchorName', 'description'])
    expect(NODE_SPECS.anchor.outputs[0].kind).toBe('image')

    expect(NODE_SPECS.subtitle.outputs).toEqual([
      { id: 'subtitle', label: '字幕', kind: 'subtitle' },
    ])
    expect(
      NODE_SPECS.subtitle.params.find((p) => p.key === 'mode')?.options?.map((o) => o.value),
    ).toEqual(['fromText', 'manual', 'asr'])
    expect(NODE_SPECS.subtitle.inputs.map((p) => p.id)).toEqual(['video', 'audio', 'text'])

    expect(
      NODE_SPECS.music.params.find((p) => p.key === 'mode')?.options?.map((o) => o.value),
    ).toEqual(['music', 'sfx'])
    expect(NODE_SPECS.music.outputs[0].kind).toBe('audio')
  })

  test('upscale / outpaint / inpaint / cutout / batch', () => {
    for (const t of ['upscale', 'outpaint', 'inpaint', 'cutout', 'batch']) {
      expect(NODE_SPECS[t]).toBeDefined()
      expect(NODE_SPECS[t].category).toBe('image')
      expect(NODE_SPECS[t].executable).toBe(true)
    }
    expect(NODE_SPECS.inpaint.inputs.find((p) => p.id === 'mask')?.required).toBe(true)
    expect(NODE_SPECS.cutout.outputs.map((o) => o.kind)).toEqual(['image', 'mask'])
    expect(NODE_SPECS.batch.params.map((p) => p.key)).toContain('prompts')
    expect(NODE_SPECS.batch.params.map((p) => p.key)).toContain('count')
  })

  test('videoExtend / extractFrame / trimVideo', () => {
    expect(NODE_SPECS.videoExtend.inputs[0]).toMatchObject({ id: 'video', required: true })
    expect(NODE_SPECS.videoExtend.outputs[0].kind).toBe('video')
    expect(NODE_SPECS.extractFrame.outputs[0].kind).toBe('image')
    expect(NODE_SPECS.extractFrame.badge).toBe('浏览器处理')
    expect(NODE_SPECS.trimVideo.badge).toBe('浏览器合成')
    expect(NODE_SPECS.trimVideo.params.map((p) => p.key)).toEqual(['start', 'end'])
    expect(createNodeData('trimVideo').params).toMatchObject({ start: 0, end: 10 })
  })
})

describe('模板迁移', () => {
  test('无预览/旧素材节点，含合成的模板标注浏览器合成，边全部合法', () => {
    for (const t of TEMPLATES) {
      const { nodes, edges } = t.build()
      const byId = new Map(nodes.map((n) => [n.id, n]))
      for (const n of nodes) {
        expect(['imagePreview', 'videoPreview', 'audioPreview', 'imageUpload', 'asset'])
          .not.toContain(n.type as string)
        expect(NODE_SPECS[n.type as string]).toBeDefined()
        if (n.type === 'material') {
          expect(['upload', 'library', 'url']).toContain(n.data.params.source)
        }
      }
      const hasCompose = nodes.some((n) => n.type === 'avMerge' || n.type === 'concat')
      expect(t.badge).toBe(hasCompose ? '浏览器合成' : undefined)
      for (const e of edges) {
        const src = byId.get(e.source)!
        const tgt = byId.get(e.target)!
        // 存量既有：enhance-only 的 enhancer→prompt 展示边（prompt 无输入端口）
        if (t.id === 'enhance-only' && e.targetHandle === 'text' && tgt.type === 'prompt') {
          continue
        }
        expect(
          isConnectionValid(
            { type: src.type as string, handleId: e.sourceHandle ?? null },
            { type: tgt.type as string, handleId: e.targetHandle ?? null },
            src.data,
          ),
        ).toBe(true)
      }
    }
    // 至少有模板用到 material 与 export
    const allTypes = TEMPLATES.flatMap((t) => t.build().nodes.map((n) => n.type))
    expect(allTypes).toContain('material')
    expect(allTypes).toContain('export')
  })
})

describe('store 多线汇入', () => {
  test('multiple 端口保留多条、去重相同一条；普通端口仍替换', () => {
    const mk = (id: string, type: string) => ({
      id,
      type,
      position: { x: 0, y: 0 },
      data: createNodeData(type),
    })
    useCanvasStore.setState({
      nodes: [mk('a', 'imageGen'), mk('b', 'imageGen'), mk('c', 'imageGen'), mk('g', 'imageGen')],
      edges: [],
      past: [],
      future: [],
    })
    const { onConnect } = useCanvasStore.getState()
    onConnect({ source: 'a', sourceHandle: 'image', target: 'g', targetHandle: 'refs' })
    onConnect({ source: 'b', sourceHandle: 'image', target: 'g', targetHandle: 'refs' })
    expect(useCanvasStore.getState().edges.length).toBe(2)
    // 完全相同的一条不重复
    onConnect({ source: 'a', sourceHandle: 'image', target: 'g', targetHandle: 'refs' })
    expect(useCanvasStore.getState().edges.length).toBe(2)
    // 普通 text 端口：新线替换旧线
    useCanvasStore.setState({
      nodes: [mk('p1', 'prompt'), mk('p2', 'prompt'), mk('g', 'imageGen')],
      edges: [],
      past: [],
      future: [],
    })
    onConnect({ source: 'p1', sourceHandle: 'text', target: 'g', targetHandle: 'text' })
    onConnect({ source: 'p2', sourceHandle: 'text', target: 'g', targetHandle: 'text' })
    const edges = useCanvasStore.getState().edges
    expect(edges.length).toBe(1)
    expect(edges[0].source).toBe('p2')
  })
})

describe('persistence 存量兼容', () => {
  test('旧类型/未知类型保留、补新参数默认、concat 段数不小于存量边', () => {
    const graph = {
      nodes: [
        { id: 'n1', type: 'imageUpload', position: { x: 0, y: 0 }, data: { params: {}, outputs: {} } },
        { id: 'n2', type: 'videoPreview', position: { x: 1, y: 1 }, data: { params: {}, outputs: {} } },
        { id: 'n3', type: 'enhancer', position: { x: 2, y: 2 }, data: { params: { style: 'anime' }, outputs: {} } },
        { id: 'n4', type: 'concat', position: { x: 3, y: 3 }, data: { params: {}, outputs: {} } },
        { id: 'n5', type: 'someFutureNode', position: { x: 4, y: 4 }, data: { params: { x: 1 }, outputs: {} } },
        { id: 'n6', type: 'avMerge', position: { x: 5, y: 5 } },
      ],
      edges: [
        { id: 'e1', source: 'n1', sourceHandle: 'image', target: 'n4', targetHandle: 'v5', data: { dimmed: true } },
        { id: 'e2', source: 'n4', sourceHandle: 'video', target: 'n2', targetHandle: 'video' },
      ],
      groups: [],
    }
    const { nodes, edges } = normalizeLoadedGraph(graph)
    expect(nodes.map((n) => n.type)).toEqual([
      'imageUpload', 'videoPreview', 'enhancer', 'concat', 'someFutureNode', 'avMerge',
    ])
    expect(edges.length).toBe(2)
    expect(edges[0].targetHandle).toBe('v5')
    expect((edges[0] as { data?: unknown }).data).toBeUndefined()
    const enhancer = nodes.find((n) => n.id === 'n3')!
    expect(enhancer.data.params.mode).toBe('expand')
    expect(enhancer.data.params.style).toBe('anime')
    const concat = nodes.find((n) => n.id === 'n4')!
    expect(concat.data.params.segmentCount).toBe(5)
    const avMerge = nodes.find((n) => n.id === 'n6')!
    expect(avMerge.data.params.musicVolume).toBe(0.4)
    expect(avMerge.data.outputs).toEqual({})
    expect(avMerge.data.runState).toBe('idle')
  })
})

describe('agent-ops 支持新类型', () => {
  test('新建新节点 + multiple refs 多线汇入整批通过并落图', () => {
    const { valid, rejected } = validateOps(
      [
        { op: 'addNode', ref: 'm1', type: 'material', params: { source: 'upload', assetKind: 'image' } },
        { op: 'addNode', ref: 'm2', type: 'material', params: { source: 'library', assetKind: 'image' } },
        { op: 'addNode', ref: 'anc', type: 'anchor', params: { anchorName: '女主' } },
        { op: 'addNode', ref: 'sb', type: 'storyboard', params: { shotCount: 8 } },
        { op: 'addNode', ref: 'sub', type: 'subtitle', params: { mode: 'fromText' } },
        { op: 'addNode', ref: 'ex', type: 'export' },
        { op: 'connect', source: 'm1', sourceHandle: 'image', target: 'anc', targetHandle: 'refs' },
        { op: 'connect', source: 'm2', sourceHandle: 'image', target: 'anc', targetHandle: 'refs' },
        { op: 'connect', source: 'sub', sourceHandle: 'subtitle', target: 'ex', targetHandle: 'subtitle' },
      ],
      emptyGraph,
    )
    expect(rejected).toEqual([])
    expect(valid.length).toBe(9)
    let i = 0
    const applied = applyOpsToGraph(emptyGraph, valid, { makeId: () => `id${++i}` })
    const refEdges = applied.edges.filter((e) => e.targetHandle === 'refs')
    expect(refEdges.length).toBe(2)
  })

  test('connect 推断尊重 material 激活类型（audio 素材不连 video 端口）', () => {
    const { valid, rejected } = validateOps(
      [
        { op: 'addNode', ref: 'm', type: 'material', params: { assetKind: 'audio' } },
        { op: 'addNode', ref: 'merge', type: 'avMerge' },
        { op: 'connect', source: 'm', target: 'merge' },
      ],
      emptyGraph,
    )
    expect(rejected).toEqual([])
    const connect = valid.find((v) => v.op.op === 'connect')!.op
    expect(connect).toMatchObject({ sourceHandle: 'audio', targetHandle: 'audio' })
  })

  test('material 带 assetUrl 派生 outputs；改 assetKind 使连线不合法时拒绝', () => {
    const { valid, rejected } = validateOps(
      [
        {
          op: 'addNode',
          ref: 'm',
          type: 'material',
          params: { source: 'url', assetKind: 'image', assetUrl: 'https://x/a.png' },
        },
      ],
      emptyGraph,
    )
    expect(rejected).toEqual([])
    const applied = applyOpsToGraph(emptyGraph, valid, { makeId: () => 'm1' })
    expect(applied.nodes[0].data.outputs.image?.url).toBe('https://x/a.png')
    expect(applied.nodes[0].data.runState).toBe('success')

    const graph: AgentGraph = {
      nodes: [
        {
          id: 'm1',
          type: 'material',
          position: { x: 0, y: 0 },
          data: { ...createNodeData('material'), params: { source: 'upload', assetKind: 'image', assetUrl: '', assetName: '' } },
        },
        {
          id: 'g1',
          type: 'imageGen',
          position: { x: 400, y: 0 },
          data: createNodeData('imageGen'),
        },
      ],
      edges: [
        { id: 'e1', source: 'm1', sourceHandle: 'image', target: 'g1', targetHandle: 'refs' },
      ],
      groups: [],
    }
    const res = validateOps(
      [{ op: 'setParam', node: 'm1', key: 'assetKind', value: 'audio' }],
      graph,
    )
    expect(res.valid.length).toBe(0)
    expect(res.rejected[0].reason).toContain('不合法')
  })

  test('节点目录含新类型与多线汇入标注、不含下架旧类型', () => {
    const catalog = buildNodeCatalog()
    for (const t of ['material', 'export', 'storyboard', 'anchor', 'subtitle', 'music',
      'upscale', 'outpaint', 'inpaint', 'cutout', 'batch', 'videoExtend',
      'extractFrame', 'trimVideo']) {
      expect(catalog).toContain(`- ${t}「`)
    }
    expect(catalog).toContain('多线汇入')
    expect(catalog).toContain('浏览器合成')
    for (const t of ['imageUpload', 'asset', 'imagePreview', 'videoPreview', 'audioPreview']) {
      expect(catalog).not.toContain(`- ${t}「`)
    }
  })
})

import {
  connectedEmptyOptionalPorts,
  concatSegmentUrls,
  resolveBatchPlan,
  stripBlobOutputs,
} from '../src/lib/ai-canvas/execution-guards'
import {
  assertSafeRemoteUrl,
  isPrivateIp,
  resolvePublicPath,
} from '../src/lib/ai-canvas/safe-fetch'
import { parseStoryboardShots } from '../src/components/ai-canvas/nodes/node-ui'

describe('审查修复 H1 SSRF/路径穿越', () => {
  test('私网/保留 IP 识别', () => {
    for (const ip of ['127.0.0.1', '10.0.0.5', '172.16.1.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1']) {
      expect(isPrivateIp(ip)).toBe(true)
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) {
      expect(isPrivateIp(ip)).toBe(false)
    }
  })
  test('协议白名单与私网主机拦截', async () => {
    await expect(assertSafeRemoteUrl('file:///etc/passwd')).rejects.toThrow('协议不允许')
    await expect(assertSafeRemoteUrl('gopher://example.com/x')).rejects.toThrow('协议不允许')
    await expect(assertSafeRemoteUrl('http://127.0.0.1:3000/x.png')).rejects.toThrow('私网')
    await expect(assertSafeRemoteUrl('http://169.254.169.254/latest/meta-data')).rejects.toThrow('私网')
    await expect(assertSafeRemoteUrl('http://localhost/x.png')).rejects.toThrow('内网')
    await expect(assertSafeRemoteUrl('https://8.8.8.8/x.png')).resolves.toBeInstanceOf(URL)
  })
  test('站内路径规范化在 public 内', async () => {
    await expect(resolvePublicPath('/../package.json')).rejects.toThrow('超出站内目录')
    await expect(resolvePublicPath('/%2e%2e/%2e%2e/etc/passwd')).rejects.toThrow('超出站内目录')
    await expect(resolvePublicPath('/generated/../../src/lib/db.ts')).rejects.toThrow('超出站内目录')
    const ok = await resolvePublicPath('/generated/a.png')
    expect(ok.endsWith('/public/generated/a.png')).toBe(true)
  })
})

describe('审查修复 H2/H3/H4', () => {
  test('H2 export 明示不转码仅记录', () => {
    expect(NODE_SPECS.export.badge).toContain('不转码')
    expect(NODE_SPECS.export.description).toContain('不转码')
    for (const key of ['format', 'resolution', 'bitrate']) {
      const f = NODE_SPECS.export.params.find((p) => p.key === key)!
      expect(f.label).toContain('仅记录')
      expect(f.hint).toContain('不转码')
    }
  })
  test('H3 已连接可选端口无数据明示', () => {
    expect(
      connectedEmptyOptionalPorts('imageToVideo', {}, ['image', 'lastFrame', 'refs'], {
        image: { kind: 'image', url: '/a.png' },
      }),
    ).toEqual(['尾帧', '参考图'])
    expect(
      connectedEmptyOptionalPorts('avMerge', {}, ['video', 'music', 'subtitle'], {
        video: { kind: 'video', url: '/v.mp4' },
        music: { kind: 'audio', url: '/m.wav' },
      }),
    ).toEqual(['字幕'])
    // concat 段在 segmentCount 内守卫、超出不报错
    expect(
      connectedEmptyOptionalPorts('concat', { segmentCount: 3 }, ['v1', 'v2', 'v3', 'v5'], {
        v1: { kind: 'video', url: '/1.mp4' },
        v2: { kind: 'video', url: '/2.mp4' },
      }),
    ).toEqual(['段 3'])
    // 未连接可选端口不报错
    expect(connectedEmptyOptionalPorts('imageGen', {}, ['text'], {})).toEqual([])
  })
  test('H4 blob 输出剥离（含 items/历史形态）', () => {
    const { record, stripped } = stripBlobOutputs({
      video: { kind: 'video', url: 'blob:http://localhost/abc' },
      image: {
        kind: 'image',
        url: 'blob:x',
        items: [
          { kind: 'image', url: 'blob:y' },
          { kind: 'image', url: '/generated/ok.png' },
        ],
      },
      text: { kind: 'text', text: '保留' },
    })
    expect(stripped).toBe(3)
    expect(record.video).toBeUndefined()
    expect(record.image.url).toBe('/generated/ok.png')
    expect(record.image.items?.length).toBe(1)
    expect(record.text.text).toBe('保留')
  })
  test('H4 persistence 载入剥离存量 blob', () => {
    const { nodes } = normalizeLoadedGraph({
      nodes: [
        {
          id: 'n1',
          type: 'concat',
          position: { x: 0, y: 0 },
          data: {
            params: {},
            outputs: { video: { kind: 'video', url: 'blob:dead' } },
          },
        },
      ],
      edges: [],
      groups: [],
    })
    expect(nodes[0].data.outputs).toEqual({})
  })
})

describe('审查修复 M1/M2/M3/M4/M6/M7/M8', () => {
  test('M1 batch 多行按行数、单条按 count、截断明示', () => {
    const lines = resolveBatchPlan(['a', 'b', 'c'], '', 4)
    expect(lines).toMatchObject({ mode: 'lines', requested: 3, truncated: 0 })
    expect(lines.prompts).toEqual(['a', 'b', 'c'])
    const repeat = resolveBatchPlan([], '主题', 4)
    expect(repeat).toMatchObject({ mode: 'repeat', requested: 4 })
    expect(repeat.prompts.length).toBe(4)
    const many = resolveBatchPlan(Array.from({ length: 15 }, (_, i) => `p${i}`), '', 4)
    expect(many.prompts.length).toBe(12)
    expect(many.truncated).toBe(3)
    expect(NODE_SPECS.batch.params.find((p) => p.key === 'count')?.hint).toContain('多行提示词按行数')
  })
  test('M2 videoExtend duration 明示未精确生效', () => {
    expect(NODE_SPECS.videoExtend.badge).toContain('时长由模型决定')
    expect(NODE_SPECS.videoExtend.params.find((p) => p.key === 'duration')?.hint).toContain('仅作目标记录')
  })
  test('M3 outpaint 方向枚举与 size 默认 auto 不覆盖方向', () => {
    const dir = NODE_SPECS.outpaint.params.find((p) => p.key === 'direction')!
    expect(dir.options?.map((o) => o.value)).toContain('horizontal')
    expect(dir.options?.map((o) => o.value)).toContain('vertical')
    const size = NODE_SPECS.outpaint.params.find((p) => p.key === 'size')!
    expect(size.defaultValue).toBe('auto')
    expect(createNodeData('outpaint').params.size).toBe('auto')
  })
  test('M4 storyboard 解析保留 action/dialogue/duration', () => {
    const shots = parseStoryboardShots(
      JSON.stringify([
        {
          shotType: '近景',
          camera: '推镜',
          scene: '旧书店',
          action: '女主回头',
          prompt: '女主站在书架前',
          dialogue: '你来了',
          durationSec: 6,
        },
      ]),
    )
    expect(shots[0]).toMatchObject({
      action: '女主回头',
      dialogue: '你来了',
      durationSec: 6,
      scene: '旧书店',
      shotType: '近景',
      camera: '推镜',
    })
  })
  test('M6 素材类型切换校验出边（store 拒绝）', () => {
    const mk = (id: string, type: string) => ({
      id,
      type,
      position: { x: 0, y: 0 },
      data: createNodeData(type),
    })
    useCanvasStore.setState({
      nodes: [mk('m', 'material'), mk('g', 'imageGen')],
      edges: [
        { id: 'e1', source: 'm', sourceHandle: 'image', target: 'g', targetHandle: 'refs' },
      ],
      past: [],
      future: [],
    })
    useCanvasStore.getState().updateNodeParam('m', 'assetKind', 'audio')
    const m = useCanvasStore.getState().nodes.find((n) => n.id === 'm')!
    expect(m.data.params.assetKind).toBe('image')
    expect(useCanvasStore.getState().toast?.message).toContain('断开')
    // 断开后可切换
    useCanvasStore.setState({ edges: [] })
    useCanvasStore.getState().updateNodeParam('m', 'assetKind', 'audio')
    expect(
      useCanvasStore.getState().nodes.find((n) => n.id === 'm')!.data.params.assetKind,
    ).toBe('audio')
  })
  test('M7 burnSubtitle 默认关 + 字体风险明示', () => {
    const f = NODE_SPECS.avMerge.params.find((p) => p.key === 'burnSubtitle')!
    expect(f.defaultValue).toBe(false)
    expect(f.hint).toContain('字体')
    expect(createNodeData('avMerge').params.burnSubtitle).toBe(false)
  })
  test('M8 concat segmentCount 执行端尊重', () => {
    const inputs = {
      v1: { url: '/1.mp4' },
      v2: { url: '/2.mp4' },
      v3: { url: '/3.mp4' },
      v4: { url: '/4.mp4' },
    }
    const r = concatSegmentUrls(inputs, { segmentCount: 2 })
    expect(r.urls).toEqual(['/1.mp4', '/2.mp4'])
    expect(r.ignoredConnected).toBe(2)
    // 无显式段数兼容全段参与
    expect(concatSegmentUrls(inputs, {}).urls.length).toBe(4)
  })
})
