// 插件程序运行所需的文件（相对插件目录），以及镜像仓库与平台目标。
//
// winc 安装代码插件时会把 release 中对应平台的 ZIP 解压到 ${plugin:dir}/.winc-bin，
// 插件清单 main.command 运行的是其中的入口文件。

export const REPOSITORY = "yefcion/winc-puml";

export const TARGETS = [
  "macos-arm64",
  "macos-x64",
  "linux-arm64",
  "linux-x64",
  "windows-arm64",
  "windows-x64",
];

export const PROGRAM_FILES = [
  "main.mjs",
  "changes.mjs",
  "renderer.mjs",
  "raster.mjs",
  "viewer.mjs",
  "vendor/jsdom.cjs",
  "vendor/jsdom.LICENSE.txt",
  "vendor/xhr-sync-worker.js",
  "vendor/plantuml-core/plantuml.js",
  "vendor/plantuml-core/viz-global.js",
  "vendor/plantuml-core/themes.js",
  "vendor/plantuml-core/emoji.js",
  "vendor/plantuml-core/openiconic.js",
  "vendor/plantuml-core/LICENSE",
  "vendor/resvg-wasm/index.mjs",
  "vendor/resvg-wasm/index_bg.wasm",
  "vendor/resvg-wasm/LICENSE.txt",
];
