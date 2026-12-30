# winc-puml

[winc](https://winc.si) 的 PlantUML 实时预览插件：编辑 `.puml` 源码时在旁边显示渲染出的图，支持 Cmd/Ctrl + 滚轮缩放、透明背景与导出 PNG/SVG。渲染使用随插件附带的 PlantUML 本地引擎（无需 Java，默认不联网），也可在设置中改用 PlantUML 服务器。

插件目录：[`plugins/puml-preview`](plugins/puml-preview)，插件文档见 [plugins/puml-preview/README.md](plugins/puml-preview/README.md)。

## 安装

- **winc 插件市场**（Winc 版本高于 0.4.0）：设置 › 插件 › 浏览，搜索 PlantUML 预览。
- **winc 0.4.0 / 离线**：从 [Releases](https://github.com/yefcion/winc-puml/releases) 下载 `puml-preview-<版本>.zip`，在 设置 › 插件 › 添加插件 中选择；或添加 Git 地址 `https://github.com/yefcion/winc-puml`。安装时 winc 会从同一 Release 下载当前平台的程序归档到 `.winc-bin`。
- 本机需要 Node.js 18 及以上版本。

## 仓库结构

```
plugins/puml-preview/   插件目录（plugin.json、主进程、渲染与画布代码、vendor、语言文件、README、LICENSE、CHANGELOG）
examples/               示例 .puml 文件
scripts/                program-files.mjs（程序文件列表）、package.mjs（构建平台归档与插件 ZIP）、stage.mjs（开发暂存到 .winc-bin）
tests/protocol-test.mjs 协议级测试：用真实 JSON-RPC 帧驱动主进程
registry/               提交到 DEEIX-AI/winc-registry 用的注册文件模板
docs/SUBMIT.md          发布与提交到 winc 社区的步骤
.github/workflows/      测试、构建平台归档并创建 GitHub Release
```

## 开发

```sh
# 把程序文件暂存到 plugins/puml-preview/.winc-bin（winc 加载开发插件时运行这里）
node scripts/stage.mjs

# 检查清单、运行协议测试
winc plugin check plugins/puml-preview
node tests/protocol-test.mjs

# 直接验证暂存的程序目录
WINC_PUML_PLUGIN_DIR=plugins/puml-preview/.winc-bin node tests/protocol-test.mjs

# 构建 6 个平台程序归档与可安装插件 ZIP 到 dist/
node scripts/package.mjs --verify

# 生成可安装 ZIP（插件包，安装时由 winc 从 Release 下载平台程序归档）
winc plugin pack plugins/puml-preview -o dist/puml-preview-0.3.1.zip
```

修改版本号后需要重新生成清单里的归档摘要：

```sh
node scripts/package.mjs --update-manifest
```

## 发布与提交

发布流程与向 winc-registry 提交注册 PR 的步骤见 [docs/SUBMIT.md](docs/SUBMIT.md)；注册文件模板在 [registry/yefcion.puml-preview.toml](registry/yefcion.puml-preview.toml)。

## 许可证

插件代码：MIT（见 [plugins/puml-preview/LICENSE](plugins/puml-preview/LICENSE)）。随附第三方组件：`@plantuml/core`（GPL-3.0-or-later）、jsdom（MIT）、`@resvg/resvg-wasm`（MPL-2.0），许可证文件位于 `plugins/puml-preview/vendor/` 下。
