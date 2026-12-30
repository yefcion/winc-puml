#!/usr/bin/env node
// 把插件程序文件复制到 plugins/puml-preview/.winc-bin，供加载开发插件时运行
// （winc 从 winc-registry 安装时会自动把 release 里的平台归档解压到这个目录）。
//
// 用法：node scripts/stage.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROGRAM_FILES } from "./program-files.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_DIR = path.join(ROOT, "plugins", "puml-preview");
const TARGET = path.join(PLUGIN_DIR, ".winc-bin");

fs.rmSync(TARGET, { recursive: true, force: true });
for (const name of PROGRAM_FILES) {
  const from = path.join(PLUGIN_DIR, ...name.split("/"));
  const to = path.join(TARGET, ...name.split("/"));
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}
console.log("Staged " + TARGET);
