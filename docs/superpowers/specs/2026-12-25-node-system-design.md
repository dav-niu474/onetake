# OneTake 节点体系三批改造设计（2026-12-25）

用户批准整批。存量兼容、无供应商能力明示不伪造、只推分支不合 main。

## 接口契约（并行实现共同遵守）

### 数据类型
`DataKind = text | image | video | audio | subtitle | mask`
`NodeOutput` 新增可选 `items?: NodeOutput[]`（多参考/批量/锚点集合，首项为代表）。
`PortDef` 新增可选 `multiple?: boolean`（多线汇入，executor 收集为 items）、`hidden?: boolean`（旧端口兼容不渲染新连线入口但存量边可显示）。
`NodeSpec` 新增可选 `hidden?: boolean`（节点库下架、存量兼容）、`badge?: string`（如「浏览器合成」）。
分类：`textMaterial 文本与素材 | image 图像 | video 视频 | audio 音频 | compose 合成与导出 | organize 组织标注`。

### 节点清单
保留改名：prompt→文本；enhancer→文本生成（LLM），params.mode=expand|script|storyboard|translate|dialogue。
合并：新增 material 素材（params.source=upload|library|url, assetKind/assetUrl/assetName，输出 image/video/audio 按类型激活）；imageUpload/asset 保留 spec hidden，存量不报错。
下架：imagePreview/videoPreview/audioPreview hidden；新增 export 导出（输入 image/video/audio/subtitle 各一，输出同名直通，params.format/resolution/bitrate）。
图生视频：输入 image=首帧（旧 id 兼容）、lastFrame=尾帧、refs=参考图(multiple)、text；文生图/图生图新增 refs(multiple)。
合成：avMerge 输入 video、audio=配音（旧 id）、music=配乐、subtitle=字幕；concat 输入 v1..v8（v3 起可选，params.segmentCount 控制显示数，存量边超数仍显示）。
新增：storyboard 脚本分镜（text→text，输出 text 为 JSON 镜头数组+meta.shots 数量；UI 扇出按钮生成 文本+文生图/图生视频 节点链）、anchor 角色/场景锚点（refs image multiple→image items，params.anchorName/description）、subtitle 字幕（video/audio/text→subtitle，params.mode=fromText|manual|asr，asr 无供应商明示报错，输出 text 为 SRT 全文）、music 配乐/音效（text→audio，params.mode=music|sfx，无音乐供应商明示报错不伪造）、upscale 放大、outpaint 扩图、inpaint 局部重绘（image+mask+text）、cutout 抠图、batch 批量扇出（text/image→image items，params.prompts 每行一条/count）、videoExtend 视频延长（video+text→video）、extractFrame 抽帧（video→image，浏览器 canvas）、trimVideo 截取片段（video→video，浏览器 ffmpeg.wasm，params.start/end 秒）。

### 执行
- 服务端 runner 新增上述可服务端执行的 case；供应商不支持的能力抛中文明示错误，绝不产占位文件。
- 浏览器端：executor 拦截 avMerge/concat/trimVideo/extractFrame 走 ffmpeg.wasm（动态 import @ffmpeg/ffmpeg + @ffmpeg/util，core 从 CDN 加载并明示；失败透传原因并提示降档 fastPreview）。产物 blob 上传走现有 uploads 链路落库；上传失败则以 blob URL 呈现并明示未落库。进度回写 node progress/stage。
- executor resolveInputs 支持 multiple 端口收集 items；bypass 直通同 kind 保持。
- 模板迁移：预览节点删除换 export 或直连；imageUpload/asset 换 material；含 avMerge/concat 模板标注「浏览器合成」。
- persistence 加载迁移：未知/旧类型不丢弃；旧边端口 id 保持有效。

## 分工
A 核心注册表/模板/迁移/store 多线/agent-ops；B runner/executor/浏览器合成/新 lib；C UI（graph-node/palette/picker/inspector/editor 扇出与徽标）。集成后测试+独立审查+CF 预览。
