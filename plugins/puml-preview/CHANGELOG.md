# 更新记录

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
