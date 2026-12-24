# 实施计划（文件所有权，防冲突）

- 路1 A+B：editor.tsx、canvas-edge.tsx、persistence.ts、新增 node-picker.tsx / shortcuts-help.tsx / canvas-search.tsx。不改 store/types/graph-node（用现有 actions；拖拽 commit 在 editor onNodeDragStart 调 commit()）。
- 路2 C：types.ts（note/section spec、collapsed/bypass/outputHistory 字段）、nodes/graph-node.tsx（Resizer/折叠/bypass/历史翻页/便签画框渲染）、executor.ts（bypass 直通）、store.ts（setNodeOutput 追加历史、selectOutputVersion）。editor 边重连归路1（onReconnect）。
- 路3 D：新增 components/agent-panel.tsx、lib/agent-ops.ts（纯校验/应用计划）、lib/agent-client.ts、app/api/agent/route.ts、tests/agent-ops.test.mjs（node:test，纯 JS 镜像或 tsx 不可用时测编译后逻辑——优先把纯逻辑写成可被 node 直接 import 的 .ts？Next 项目无 tsx，改用 bun test）。
- 协调者集成：editor 挂 AgentPanel+⌘J、冲突合并、tsc/build、截图、审查、PR、CF 预览。

验证：bunx tsc --noEmit（cf-build node_modules 可借用）、bun test、next build（cf-build 同步后）、本地 dev 截图。
