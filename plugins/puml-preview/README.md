# PlantUML 预览插件（winc）

在 [winc](https://winc.si) 中实时预览 `.puml` 文件：编辑源码时，在旁边显示 PlantUML 渲染出的图，支持缩放查看与导出图片。

渲染默认使用随插件附带的 PlantUML 引擎（`@plantuml/core`，PlantUML 官方以 TeaVM 编译的 JavaScript 版），**不需要安装 Java、Graphviz，也不需要联网**。也可以在插件设置里指定 PlantUML HTTP 服务器（如 `https://www.plantuml.com/plantuml` 或自建服务器）。

## 安装

- **winc 插件市场**：在 **设置 › 插件 › 浏览** 中搜索 PlantUML 预览并安装。社区代码插件只在高于 0.4.0 的 winc 版本中显示；0.4.0 的市场还不包含它。
- **ZIP / GitHub（winc 0.4.0 可用）**：从本仓库的 Releases 下载 `puml-preview-<版本>.zip`，在 **设置 › 插件 › 添加插件** 中选择它；也可以添加 GitHub 地址 `https://github.com/yefcion/winc-puml`。安装时 winc 会按清单从同一个 Release 下载当前平台的程序归档到插件的 `.winc-bin` 目录，因此安装时需要能访问 GitHub。首次运行会请求「运行 node」和「读取文件」权限。
- **本地开发**：在仓库根目录运行 `node scripts/stage.mjs` 把程序文件放进 `plugins/puml-preview/.winc-bin`，再用 winc 的「加载开发插件」选择 `plugins/puml-preview` 目录。

运行环境：本机需要 Node.js 18 或更高版本（插件清单通过 `requires` 声明，缺少时会提示安装）。支持 macOS、Linux、Windows 的 arm64 与 x64。

## 使用

1. 打开任意 `.puml` 文件（支持 `*.puml`、`*.plantuml`、`*.pu`、`*.iuml`、`*.wsd`）。
2. 点击标签栏右端的预览按钮（或按切换预览的快捷键），让编辑器进入「源码 + 预览」或「仅预览」模式。
3. 左侧修改源码，右侧的图会自动重新渲染（默认在停止输入 400 毫秒后渲染）。
4. 在预览区按住 `Cmd`（macOS）或 `Ctrl`（其他系统）滚动鼠标滚轮即可放大/缩小图表，触控板双指捏合也可以缩放；放大后普通滚轮（或触控板滚动）可平移查看。「仅预览」和「分栏预览」都支持。图表不铺底色：页面只绘制 PlantUML 图形本身，其余区域保持透明，由 winc 的页面底色透出。
5. 点击预览区右上角的「导出图片」按钮，在弹出的输入框中确认或修改保存路径后回车即可导出：路径以 `.png` 结尾（或没有扩展名时自动补上）导出透明底 PNG，路径以 `.svg` 结尾导出原始 SVG 矢量图。默认路径为源文件同目录同名的 `.png` 文件，若目标已存在会自动改用 `name-1.png` 这类不冲突的名字，导出不会覆盖已有文件（直接输入已存在的路径时也会提示并填回不冲突的名字）；导出完成后 winc 会弹出提示，取消输入框则不导出。

> 首次打开文件时 winc 显示的是源码，这是 winc 对非 Markdown 文件的默认行为；切换到预览模式后，winc 会记住这个选择，之后打开同类文件会直接显示预览。

插件设置（**设置 › 插件 › PlantUML 预览**）：

| 设置 | 说明 | 默认值 |
| --- | --- | --- |
| PlantUML 服务器 | 留空则使用本地引擎；填写后优先使用服务器 | 空 |
| 服务器超时（秒） | 请求服务器的超时时间 | 15 |
| 渲染延迟（毫秒） | 停止输入多久后重新渲染 | 400 |

服务器不可用（代理、离线等）时，插件会自动回退到本地引擎。

## 权限、运行环境与数据说明

- **运行方式**：插件主进程以 `node ${plugin:dir}/.winc-bin/main.mjs` 启动；程序归档来自本仓库 Releases 中由 GitHub Actions 从同一份源码构建的 ZIP。
- **权限**：`process`（运行 `node`）与 `file`（scope `all`，用于读取源文件、系统字体和写入导出图片）。
- **读取的数据**：正在预览的 `.puml` 文本（由 winc 推送；没有预览关联信息时回退读取磁盘上的源文件）；渲染栅格化时读取系统已有的字体文件（如 macOS 的冬青黑体/Helvetica/Menlo，Windows 的微软雅黑/黑体，Linux 的 Noto CJK/DejaVu 等）；插件自身目录下的引擎文件。导出时只写入用户在输入框中确认的目标路径。
- **网络**：默认完全在本地渲染，不发起任何网络请求（本地引擎对引擎内部的网络访问一律拒绝）。只有在插件设置中填写了 PlantUML 服务器地址时，才会把 PlantUML 压缩编码后的图表源码发送到该服务器以获取 SVG；服务器不可达时回退本地引擎。插件不发送遥测数据。
- **本地存储**：插件不保存缓存或额外数据；插件设置与权限由 winc 管理，唯一的文件写入是用户确认的导出图片。

## 工作原理

winc 的代码插件是一个由编辑器启动的常驻进程，两者通过 stdin/stdout 上用 `Content-Length` 分帧的 JSON-RPC 通信：

1. 打开 `.puml` 文件并进入预览模式后，winc 发送 `winc/pageOpened` 与 `winc/documentOpened`（带完整文本）。
2. 编辑源码时 winc 发送 `winc/documentChanged`（全文或增量修改）。
3. 插件渲染出 SVG 后，用随插件附带的 resvg（WebAssembly）把当前视口栅格化为透明底 RGBA 帧，再通过 `winc/render` 发回一个 `canvas` 节点显示在预览区。
4. winc 把预览区里的 Cmd/Ctrl + 滚轮与触控板捏合作为 `pinch` 事件、普通滚轮作为 `wheel` 事件，随下一次 `winc/canvasFrame` 请求发给插件；插件据此更新缩放/平移状态，并用 `rgbaFile` 返回与屏幕物理像素一致的高清帧。
5. 导出按钮绘制在画布帧的右上角，点击通过画布的鼠标 down/up 事件传入；插件先应答该帧，再用 `winc/showInput` 请用户确认路径，写出 PNG（2 倍分辨率、透明底、最长边不超过 8192 像素）或 SVG，最后用 `winc/notify` 提示结果。

这里用 `canvas` 节点而不是 `documentView`：winc 0.4.0 的原生文档视图滚轮缩放只在「仅预览」下生效，画布节点在分栏预览中同样能收到缩放事件，而且由插件控制视口，缩放倍率和尺寸不受文档视图档位限制。

PlantUML 的 JavaScript 引擎原本面向浏览器，依赖少量 DOM API 和 Canvas 文本测量。插件在 Node 中通过打包成单文件的 jsdom 提供这些能力，并用按字符宽度估算的文本度量代替浏览器排版，因此无需浏览器或 Java 即可运行。字体可用环境变量 `WINC_PUML_FONT` 覆盖（多个路径用系统路径分隔符分隔）。

## 已知限制

- 需要本机有 Node.js（插件以 `node` 启动），建议 18 及以上版本。
- PlantUML 引擎支持 `!theme`、`skinparam` 等常用指令；`!includeurl` 等需要访问网络的指令在本地引擎下不可用（网络请求被有意禁止），需要时请配置 PlantUML 服务器。
- 引擎会通过 console 输出日志，插件把这些输出转到 stderr，不会破坏与 winc 的通信。
- 栅格化依赖系统字体（找不到字体时图形仍会显示，但文字可能缺失）；可用环境变量 `WINC_PUML_FONT` 指定字体文件。
- 文件超过 winc 的插件文本上限（16 MiB）时不会触发预览。
- 图表不设底色，颜色由 PlantUML 主题决定：在 winc 的暗色主题下，PlantUML 默认的深色线条可能与深色页面底色对比不足，可在 `.puml` 中用 `skinparam` 或 `!theme` 指定浅色/深色配色（或配置 PlantUML 服务器）。

## 许可证

插件代码：MIT（见 `LICENSE`）。随附的第三方组件：`@plantuml/core`（PlantUML，GPL-3.0-or-later，见 `vendor/plantuml-core/LICENSE`）、jsdom（MIT，见 `vendor/jsdom.LICENSE.txt`）与 `@resvg/resvg-wasm`（resvg-js，MPL-2.0，见 `vendor/resvg-wasm/LICENSE.txt`）。
