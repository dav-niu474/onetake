'use client'

/**
 * 快捷键面板（? 打开）：画布手势与键盘操作一览
 */
import { useEffect } from 'react'
import { Keyboard, X } from 'lucide-react'

const GROUPS: { title: string; rows: [string, string][] }[] = [
  {
    title: '添加节点',
    rows: [
      ['双击 / Tab / N', '在落点搜索添加节点'],
      ['拖线到空白处', '弹出「下一步」菜单，建节点并自动连线'],
      ['T / I / V / U', '新建提示词 / 文生图 / 文生视频 / 图片上传'],
      ['拖入 / 粘贴图片', '上传并生成素材节点'],
      ['粘贴文本', '生成提示词节点'],
      ['右键空白处', '添加节点菜单'],
    ],
  },
  {
    title: '画布',
    rows: [
      ['空格 + 拖拽', '临时平移画布'],
      ['滚轮 / ⌘+滚轮', '平移 / 缩放（5%–400%）'],
      ['F', '适应全部节点'],
      ['M', '小地图开关'],
      ['⌘F', '搜索节点并定位'],
      ['⌘J', 'Agent 对话驱动画布'],
      ['框选 / Shift+点', '多选节点'],
    ],
  },
  {
    title: '编辑',
    rows: [
      ['⌘A', '全选节点'],
      ['⌘D', '原地复制所选（含内部连线）'],
      ['⌘C / ⌘V', '复制 / 粘贴所选'],
      ['方向键 (+Shift)', '微移所选（1px / 10px）'],
      ['拖边端点', '重连到其他端口（类型校验）'],
      ['Delete', '删除所选节点 / 连线'],
      ['⌘Z / ⌘⇧Z', '撤销 / 重做'],
      ['⌘G / ⌘⇧G', '编组 / 解组'],
    ],
  },
  {
    title: '运行与文件',
    rows: [
      ['⌘Enter', '运行整个工作流'],
      ['⌘S', '保存工作流'],
      ['选中节点', '高亮上下游链路，其余降透明'],
      ['?', '打开 / 关闭本面板'],
      ['Esc', '关闭菜单与面板'],
    ],
  },
]

export function ShortcutsHelp({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm animate-in fade-in duration-150"
      onMouseDown={onClose}
    >
      <div
        data-canvas-overlay=""
        className="max-h-[86vh] w-[min(680px,92vw)] overflow-y-auto rounded-2xl border border-zinc-700/80 bg-zinc-950 shadow-2xl scrollbar-thin"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 flex items-center gap-2 border-b border-zinc-800 bg-zinc-950/95 px-5 py-3.5 backdrop-blur">
          <Keyboard className="h-4 w-4 text-amber-300" />
          <h2 className="text-[13px] font-semibold text-zinc-100">快捷键与手势</h2>
          <span className="text-[10px] text-zinc-600">输入框聚焦时单键快捷键不触发</span>
          <button
            onClick={onClose}
            className="ml-auto rounded-md p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
            title="关闭（Esc）"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="grid gap-x-8 gap-y-5 px-5 py-4 sm:grid-cols-2">
          {GROUPS.map((g) => (
            <section key={g.title}>
              <h3 className="mb-2 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                {g.title}
              </h3>
              <dl className="space-y-0.5">
                {g.rows.map(([keys, desc]) => (
                  <div key={keys} className="flex min-h-[28px] items-center gap-3">
                    <dt className="w-36 shrink-0">
                      <kbd className="inline-flex h-[22px] items-center whitespace-nowrap rounded border border-zinc-700/80 bg-zinc-900 px-1.5 font-mono text-[10px] leading-none text-zinc-300">
                        {keys}
                      </kbd>
                    </dt>
                    <dd className="min-w-0 flex-1 text-[11px] leading-snug text-zinc-400">{desc}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}
