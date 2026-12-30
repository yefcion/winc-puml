#!/usr/bin/env node
// 构建 winc-registry 要求的六个平台/架构程序归档，以及可在 winc 中安装的插件 ZIP。
//
// 程序归档（puml-preview-<target>.zip）使用 ZIP STORE（不压缩），并固定条目顺序、
// 修改时间与权限，字节完全确定：本地与 GitHub Actions 构建出的 sha256/size 一致，
// 可以直接写进 plugin.json 的 main.binaries。
//
// 用法：
//   node scripts/package.mjs                    构建到 dist/
//   node scripts/package.mjs -o out             输出到指定目录
//   node scripts/package.mjs --verify           对照 plugin.json 的 main.binaries 校验
//   node scripts/package.mjs --update-manifest  构建并重写 plugin.json 的 main.binaries

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROGRAM_FILES, REPOSITORY, TARGETS } from "./program-files.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PLUGIN_DIR = path.join(ROOT, "plugins", "puml-preview");
const MANIFEST_PATH = path.join(PLUGIN_DIR, "plugin.json");

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** 用 STORE 方式把 [{ name, data }] 写成确定性的 ZIP（固定 1980-01-01、0644 权限）。 */
function zipStore(entries) {
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const local = [];
  const central = [];
  let offset = 0;
  for (const entry of sorted) {
    const name = Buffer.from(entry.name, "utf8");
    const data = entry.data;
    const crc = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6);
    header.writeUInt16LE(0, 8);
    header.writeUInt16LE(0, 10);
    header.writeUInt16LE(0x0021, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    header.writeUInt16LE(0, 28);
    local.push(header, name, data);

    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(0x0314, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt16LE(0, 10);
    dir.writeUInt16LE(0, 12);
    dir.writeUInt16LE(0x0021, 14);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(data.length, 20);
    dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt16LE(0, 30);
    dir.writeUInt16LE(0, 32);
    dir.writeUInt16LE(0, 34);
    dir.writeUInt16LE(0, 36);
    dir.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, name);

    offset += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(sorted.length, 8);
  end.writeUInt16LE(sorted.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...local, directory, end]);
}

function readEntries(names) {
  return names.map((name) => ({
    name,
    data: fs.readFileSync(path.join(PLUGIN_DIR, ...name.split("/"))),
  }));
}

function installEntries() {
  const names = ["plugin.json", "LICENSE", "README.md", "CHANGELOG.md", "icons/puml.svg"];
  for (const name of fs.readdirSync(PLUGIN_DIR).sort()) {
    if (/^README(\..+)?\.md$/i.test(name) && !names.includes(name)) names.push(name);
  }
  const locales = path.join(PLUGIN_DIR, "locales");
  for (const name of fs.readdirSync(locales).sort()) {
    if (name.endsWith(".json")) names.push("locales/" + name);
  }
  return readEntries(names);
}

function renderBinaries(version, results) {
  const lines = ['    "binaries": {'];
  results.forEach((item, index) => {
    const comma = index < results.length - 1 ? "," : "";
    lines.push('      "' + item.target + '": {');
    lines.push(
      '        "url": "https://github.com/' +
        REPOSITORY +
        "/releases/download/v" +
        version +
        "/" +
        item.name +
        '",',
    );
    lines.push('        "sha256": "' + item.sha256 + '",');
    lines.push('        "size": ' + item.size);
    lines.push("      }" + comma);
  });
  lines.push("    }");
  return lines.join("\n");
}

function replaceBinaries(text, block) {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim() === '"binaries": {');
  if (start < 0) throw new Error("plugin.json 中没有 main.binaries 块");
  let depth = 0;
  let end = -1;
  for (let i = start; i < lines.length; i++) {
    depth += (lines[i].match(/\{/g) || []).length - (lines[i].match(/\}/g) || []).length;
    if (depth === 0) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("plugin.json 中 main.binaries 块未闭合");
  const out = [...lines.slice(0, start), ...block.split("\n"), ...lines.slice(end + 1)].join("\n");
  return text.endsWith("\n") ? out + "\n" : out;
}

function parseArgs(argv) {
  const options = { output: path.join(ROOT, "dist"), verify: false, update: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-o" || arg === "--output") {
      options.output = path.resolve(argv[++i] || "");
    } else if (arg === "--verify") {
      options.verify = true;
    } else if (arg === "--update-manifest") {
      options.update = true;
    } else if (arg === "-h" || arg === "--help") {
      options.help = true;
    } else {
      throw new Error("未知参数：" + arg);
    }
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(
      [
        "用法：node scripts/package.mjs [-o 输出目录] [--verify | --update-manifest]",
        "  默认           构建 6 个平台程序归档与可安装插件 ZIP 到 dist/",
        "  --verify       构建后对照 plugin.json 的 main.binaries 校验 sha256 与大小",
        "  --update-manifest  构建后重写 plugin.json 的 main.binaries",
      ].join("\n"),
    );
    return;
  }
  const text = fs.readFileSync(MANIFEST_PATH, "utf8");
  const manifest = JSON.parse(text);
  const version = manifest.version;
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+/.test(version)) {
    throw new Error("plugin.json 的 version 不是有效的 SemVer");
  }
  const output = options.output;
  fs.mkdirSync(output, { recursive: true });

  const archive = zipStore(readEntries(PROGRAM_FILES));
  const sha256 = crypto.createHash("sha256").update(archive).digest("hex");
  const results = TARGETS.map((target) => ({
    target,
    name: "puml-preview-" + target + ".zip",
    sha256,
    size: archive.length,
  }));
  for (const item of results) {
    fs.writeFileSync(path.join(output, item.name), archive);
  }
  const installName = "puml-preview-" + version + ".zip";
  fs.writeFileSync(path.join(output, installName), zipStore(installEntries()));

  if (options.update) {
    fs.writeFileSync(MANIFEST_PATH, replaceBinaries(text, renderBinaries(version, results)));
    console.log("Updated " + path.relative(ROOT, MANIFEST_PATH));
  }
  if (options.verify) {
    const declared = manifest.main && manifest.main.binaries;
    if (!declared || typeof declared !== "object") {
      throw new Error("plugin.json 缺少 main.binaries");
    }
    for (const item of results) {
      const entry = declared[item.target];
      const expectedUrl =
        "https://github.com/" +
        REPOSITORY +
        "/releases/download/v" +
        version +
        "/" +
        item.name;
      if (!entry || entry.url !== expectedUrl || entry.sha256 !== item.sha256 || entry.size !== item.size) {
        throw new Error(
          "main.binaries 与构建结果不一致（" +
            item.target +
            "）：请运行 node scripts/package.mjs --update-manifest 并提交",
        );
      }
    }
    console.log("Verified main.binaries (" + results.length + " targets, " + archive.length + " bytes)");
  }

  console.log("Built in " + output + ":");
  for (const item of results) {
    console.log("  " + item.name + "  " + item.size + " bytes  sha256=" + item.sha256);
  }
  console.log("  " + installName);
}

try {
  main();
} catch (err) {
  console.error(err && err.message ? err.message : String(err));
  process.exit(1);
}
