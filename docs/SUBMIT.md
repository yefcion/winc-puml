# 发布并提交到 winc 社区（winc-registry）

winc 的插件市场索引由 [DEEIX-AI/winc-registry](https://github.com/DEEIX-AI/winc-registry) 维护：社区插件通过向该仓库提 PR 新增一个 `plugins/<插件id>.toml` 注册文件来上架。本文以仓库 `yefcion/winc-puml`、版本 `0.3.1` 为例。

> 注意：Winc 0.4.0 的市场只显示官方代码插件，社区代码插件要等高于 0.4.0 的 winc 版本才会出现在市场中。0.4.0 用户仍可通过 GitHub / ZIP 安装。

## 1. 推送到公开 GitHub 仓库

仓库需为公开仓库，默认分支为 `main`（当前目录还不是 git 仓库，需要先初始化）：

```sh
cd /Users/zte00145227/workspace/tools/winc-puml
git init -b main
git add .
git commit -m "PlantUML preview plugin 0.3.1"
git remote add origin https://github.com/yefcion/winc-puml.git
git push -u origin main
```

如果 GitHub 上还没有 `yefcion/winc-puml`，先在网页新建一个空的公开仓库（不要勾选初始化 README/LICENSE）。

## 2. 打 tag 发布程序归档

```sh
git tag v0.3.1
git push origin v0.3.1
```

推送后 GitHub Actions 的 **Release** 工作流会：

1. 在 Ubuntu 上运行协议测试（`node tests/protocol-test.mjs`）；
2. 运行 `node scripts/package.mjs --verify -o dist`，校验清单中的摘要并生成 6 个平台程序归档；
3. 创建 GitHub Release `v0.3.1` 并上传 `puml-preview-macos-arm64.zip`、`puml-preview-macos-x64.zip`、`puml-preview-linux-arm64.zip`、`puml-preview-linux-x64.zip`、`puml-preview-windows-arm64.zip`、`puml-preview-windows-x64.zip` 以及可安装的 `puml-preview-0.3.1.zip`。

也可以在 GitHub 仓库的 **Actions › Release › Run workflow** 手动填写 tag `v0.3.1` 触发。发布完成后记录该次 Actions 运行链接（提交 PR 时要附上），并确认 Release 中的 6 个归档都在。

## 3. 填写注册信息

需要的信息：

- `owner_id`、`repository_id`：在浏览器打开 <https://api.github.com/repos/yefcion/winc-puml>，其中 `owner.id` 是 `owner_id`，`id` 是 `repository_id`；或安装 [GitHub CLI](https://cli.github.com) 后运行：

  ```sh
  gh api repos/yefcion/winc-puml --jq '{repository: .full_name, owner_id: .owner.id, repository_id: .id}'
  ```

- `commit`：默认分支上包含 0.3.1 版本的完整 40 位 commit SHA，`git rev-parse HEAD` 的输出（`v0.3.1` 标签所指向的提交）。

把 `registry/yefcion.puml-preview.toml` 复制为 winc-registry 仓库里的 `plugins/yefcion.puml-preview.toml` 并填入真实值：

```toml
repository = "yefcion/winc-puml"
owner_id = 12345678
repository_id = 1234567890
path = "plugins/puml-preview"
version = "0.3.1"
commit = "0123456789abcdef0123456789abcdef01234567"

[[authors]]
name = "yefcion"
github = "yefcion"
```

文件名与清单 `id`（`yefcion.puml-preview`）一致，`version` 与 `plugin.json` 的 `version` 一致。

插件 `id` 一经注册就不能更改，也不要用 `dev` 这类看不出作者的通用前缀：请以 GitHub 用户名作前缀（本仓库为 `yefcion.puml-preview`），并在第一次提交注册 PR 前就定下来。

## 4. 提交注册 PR

1. 在 GitHub 上 Fork [DEEIX-AI/winc-registry](https://github.com/DEEIX-AI/winc-registry)。
2. 在自己的 fork 中新增 `plugins/yefcion.puml-preview.toml`（内容见上）。
3. 向 `DEEIX-AI/winc-registry` 的 `main` 分支发起 Pull Request，说明以下内容：
   - 上游提交链接：`https://github.com/yefcion/winc-puml/commit/<commit>`
   - 构建程序归档的 GitHub Actions 运行链接：`https://github.com/yefcion/winc-puml/actions/runs/<run-id>`
   - 插件类型：代码插件；运行命令 `node ${plugin:dir}/.winc-bin/main.mjs`
   - 所需程序：Node.js 18+（清单 `requires` 中声明 `node`）
   - 权限：`process`（运行 `node`）、`file`（scope `all`：读取源文件与系统字体、写入用户确认的导出文件）
   - 数据访问：默认不联网，仅使用本地 PlantUML 引擎；仅当用户配置 PlantUML 服务器地址时把图表源码发送到该地址；不保存额外数据、无遥测（详见插件 README 的「权限、运行环境与数据说明」）

PR 描述模板：

```markdown
Register yefcion.puml-preview 0.3.1.

- Upstream commit: https://github.com/yefcion/winc-puml/commit/<commit>
- Build workflow run: https://github.com/yefcion/winc-puml/actions/runs/<run-id>
- Command: node ${plugin:dir}/.winc-bin/main.mjs
- Requires: Node.js 18+
- Permissions: process (node), file (all)
- Data: local PlantUML engine, no network by default; network only to the PlantUML server configured by the user; no telemetry.
```

## 5. 等待检查与合并

GitHub Actions 会校验注册文件、固定提交的源码、清单与引用文件；维护者会审查命令、权限、依赖与程序归档。合并后由 Actions 更新 `index.json`，之后支持社区代码插件的 winc 版本即可在市场搜索安装。

## 后续版本更新

1. 提高 `plugins/puml-preview/plugin.json` 的版本号（SemVer）；
2. 运行 `node scripts/package.mjs --update-manifest` 更新 `main.binaries` 中的地址与摘要并提交；
3. 推送新的 tag（如 `v0.3.1`）由工作流创建 Release；
4. 向 winc-registry 提 PR 更新 `plugins/yefcion.puml-preview.toml` 的 `version` 与 `commit`。
