# 更新记录

## 0.3.1

- 插件 id 由 `dev.puml-preview` 改为 `yefcion.puml-preview`（winc-registry 要求用作者命名；注册后不可更改）。
- 修复一次批量修改（多光标、格式化、多处粘贴）后预览与源码不一致：`winc/documentChanged` 的多条增量修改按顺序逐条生效，每条的位置相对上一条的结果计算。
- 修复在设置里填写的 PlantUML 服务器不生效：本地引擎接管 `globalThis.fetch` 后，服务器请求一律 404 并回退本地引擎；现在服务器请求使用 Node 自带的 `fetch`。
- 导出不再静默覆盖已有文件：默认导出名自动避开同名文件（`name-1.png`、`name-2.png`…），输入已存在的路径时提示并把不冲突的名字填回输入框。

## 0.3.0

- 画布改为透明背景：只绘制 PlantUML 图形本身，其余区域透出 winc 页面底色（修复暗色主题下整页白底）。
- 新增导出图片：预览区右上角「导出图片」按钮，确认路径后导出透明底 PNG（2 倍分辨率，最长边不超过 8192）或 SVG 矢量图。
- 导出成功或失败通过 winc 通知提示，支持中文与英文界面。
- 按 winc 插件市场（winc-registry）要求改为发布平台程序归档，清单通过 `main.binaries` 指向 GitHub Release 中的 ZIP；本地开发使用 `.winc-bin` 暂存脚本。

## 0.2.0

- 改用 canvas 节点渲染视口，支持 Cmd/Ctrl + 滚轮与触控板捏合缩放、滚轮平移，仅预览和分栏预览都可用。
- 支持 `rgbaFile` 高清帧，窗口与缩放变化时保持清晰。

## 0.1.0

- 初始版本：`.puml` 实时预览，随插件附带 PlantUML 本地引擎、jsdom 与 resvg-wasm，无需 Java 或联网；也可配置 PlantUML 服务器。
