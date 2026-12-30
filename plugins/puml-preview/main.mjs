// winc PlantUML 预览插件的主进程。
//
// winc 通过 stdin/stdout 用 Content-Length 分帧的 JSON-RPC 与插件通信：
//   - winc/initialize         保存设置与外观（明暗主题）
//   - winc/pageOpened         预览页打开（带源文件路径与源文档编号）
//   - winc/documentOpened     开始跟随源文档，携带完整文本
//   - winc/documentChanged    源文档内容变化（全文或增量修改）
//   - winc/canvasFrame        请求一帧画布像素（winc 发来的请求，需按 id 应答）
// 插件用 winc/render 把节点树发回编辑器：页面内容是一个 canvas 节点，由插件按视口
// 渲染高清帧并处理缩放/平移。winc 会把 Cmd/Ctrl + 滚轮与触控板捏合作为事件发给画布，
// 因此在「仅预览」和「分栏预览」下都能缩放。

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { renderLocal, renderServer } from "./renderer.mjs";
import { Rasterizer, svgPageInfo, pixelsBase64 } from "./raster.mjs";
import { createCanvas, setCanvasDiagram, applyCanvasEvents, renderCanvasFrame } from "./viewer.mjs";
import { applyChanges } from "./changes.mjs";

const PAGE_ID = "preview";
const DIAGRAM_ID = "diagram";

// ---------------------------------------------------------------- 输出通道

// stdout 是插件与 winc 的 JSON-RPC 通道。PlantUML 引擎（含 Graphviz）会通过 console 打日志，
// 这里全部改写到 stderr，避免任何杂散输出破坏消息帧。
function log(text) {
  if (process.env.WINC_PUML_DEBUG) process.stderr.write("[winc-puml] " + text + "\n");
}
for (const name of ["log", "info", "warn", "error", "debug"]) {
  console[name] = (...args) => {
    log(name + ": " + args.map((a) => (typeof a === "string" ? a : safeString(a))).join(" "));
  };
}
function safeString(value) {
  try {
    return typeof value === "object" && value !== null ? JSON.stringify(value) : String(value);
  } catch {
    return String(value);
  }
}

function writeMessage(message) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  process.stdout.write("Content-Length: " + body.length + "\r\n\r\n");
  process.stdout.write(body);
}
function notify(method, params) {
  writeMessage({ jsonrpc: "2.0", method, params });
}
function reply(id, result) {
  writeMessage({ jsonrpc: "2.0", id, result });
}
function replyError(id, code, message) {
  writeMessage({ jsonrpc: "2.0", id, error: { code, message: String(message).slice(0, 512) } });
}
function rpcError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

// 插件发起的请求（如 winc/showInput）按数字 id 等待 winc 的应答。
let nextRequestId = 1;
const awaiting = new Map();

function request(method, params, timeoutMs = 600000) {
  const id = nextRequestId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      awaiting.delete(String(id));
      reject(new Error("winc request timed out: " + method));
    }, timeoutMs);
    if (timer.unref) timer.unref();
    awaiting.set(String(id), { resolve, reject, timer });
    writeMessage({ jsonrpc: "2.0", id, method, params });
  });
}

function handleResponse(message) {
  const key = String(message.id);
  const entry = awaiting.get(key);
  if (!entry) return;
  awaiting.delete(key);
  clearTimeout(entry.timer);
  if (message.error) {
    const err = new Error(
      message.error.message || "winc request failed (" + String(message.error.code) + ")",
    );
    if (typeof message.error.code === "number") err.code = message.error.code;
    entry.reject(err);
  } else {
    entry.resolve(message.result);
  }
}

// 常驻的流式解析器：stdin 上按 Content-Length 帧切分 JSON 消息，逐个放入队列。
// 不能每读一条就 pause：没有其他句柄时 Node 会直接退出。
const messages = [];
let waiter = null;
let pending = Buffer.alloc(0);
let closed = false;

function pushMessage(message) {
  if (waiter) {
    const resolve = waiter;
    waiter = null;
    resolve(message);
  } else {
    messages.push(message);
  }
}

function onData(chunk) {
  pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
  for (;;) {
    const sep = pending.indexOf("\r\n\r\n");
    if (sep < 0) break;
    const head = pending.subarray(0, sep).toString("utf8");
    const m = /content-length:\s*(\d+)/i.exec(head);
    if (!m) {
      pending = pending.subarray(sep + 4);
      continue;
    }
    const length = parseInt(m[1], 10);
    const start = sep + 4;
    if (pending.length < start + length) break;
    const body = pending.subarray(start, start + length).toString("utf8");
    pending = pending.subarray(start + length);
    try {
      pushMessage(JSON.parse(body));
    } catch (err) {
      log("bad JSON from winc: " + (err && err.message));
    }
  }
}

function onEnd() {
  closed = true;
  if (waiter) {
    const resolve = waiter;
    waiter = null;
    resolve(null);
  }
}

process.stdin.on("data", onData);
process.stdin.on("end", onEnd);
process.stdin.on("error", onEnd);
process.stdin.resume();

function readMessage() {
  if (messages.length) return Promise.resolve(messages.shift());
  if (closed) return Promise.resolve(null);
  return new Promise((resolve) => {
    waiter = resolve;
  });
}

// ---------------------------------------------------------------- 状态

const state = {
  settings: { serverUrl: "", serverTimeout: 15, renderDelay: 400 },
  dark: false,
  /** 界面语言（如 zh-CN、en-US），用于导出按钮与提示文字 */
  locale: "en",
  /** 以页面标签编号为键的预览页 */
  pages: new Map(),
};

const rasterizer = new Rasterizer();

function settingsFrom(raw) {
  const s = raw && typeof raw === "object" ? raw : {};
  const num = (v, fallback, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  return {
    serverUrl: typeof s.serverUrl === "string" ? s.serverUrl.trim() : "",
    serverTimeout: num(s.serverTimeout, 15, 1, 120),
    renderDelay: num(s.renderDelay, 400, 0, 10000),
  };
}

const key = (tab) => String(tab);

function applyAppearance(appearance) {
  if (!appearance || typeof appearance !== "object") return;
  state.dark = Boolean(appearance.dark);
}

// ---------------------------------------------------------------- 渲染

function schedule(page, immediate = false) {
  const delay = immediate ? 0 : Math.max(0, state.settings.renderDelay);
  if (page.timer) clearTimeout(page.timer);
  page.timer = setTimeout(() => {
    page.timer = null;
    render(page);
  }, delay);
}

/** 当前生效的渲染条件指纹，用于跳过没有变化的重复渲染。 */
function fingerprint(page) {
  return [
    state.dark ? "d" : "l",
    state.settings.serverUrl,
    state.settings.serverTimeout,
    page.text,
  ].join("\u0000");
}

async function render(page) {
  const fp = fingerprint(page);
  if (page.last === fp) return;
  page.last = fp;
  const seq = (page.seq = (page.seq || 0) + 1);

  let diagram = null;
  let nodes = null;
  try {
    if (page.text.trim() === "") {
      nodes = [{ type: "text", muted: true, text: "（没有可渲染的 PlantUML 内容）" }];
    } else {
      let svg;
      if (state.settings.serverUrl) {
        // 配置了 PlantUML 服务器时优先使用服务器；服务器不可达（代理、离线等）时
        // 自动回退到随插件附带的本地引擎，图不会因此消失。
        try {
          svg = await renderServer(state.settings.serverUrl, page.text, {
            timeoutMs: state.settings.serverTimeout * 1000,
          });
        } catch (serverErr) {
          const reason = serverErr && serverErr.message ? serverErr.message : String(serverErr);
          log("PlantUML 服务器不可用，改用本地引擎：" + reason);
          svg = await renderLocal(page.text, { dark: state.dark });
        }
      } else {
        svg = await renderLocal(page.text, { dark: state.dark });
      }
      const info = svgPageInfo(svg);
      diagram = {
        svg,
        info,
        width: info.width,
        height: info.height,
        stamp: crypto.createHash("sha256").update(svg).digest("hex").slice(0, 32),
      };
    }
  } catch (err) {
    nodes = [
      { type: "text", tone: "error", text: "渲染失败：" + (err && err.message ? err.message : String(err)) },
      { type: "text", muted: true, text: "请检查 PlantUML 语法，或插件设置中的服务器地址。" },
    ];
  }

  // 期间页面已关闭、或被更新的渲染取代：丢弃本次结果。
  if (seq !== page.seq || !state.pages.has(key(page.tab))) return;

  if (diagram) {
    const previous = page.diagram;
    const unchanged =
      previous && page.viewShown && page.canvas && previous.stamp === diagram.stamp;
    page.diagram = diagram;
    if (unchanged) {
      setCanvasDiagram(page.canvas, diagram, false);
      return;
    }
    if (page.viewShown && page.canvas) {
      // 画布节点本身不变，只更新图表并请求重绘一帧（保留缩放与位置）。
      setCanvasDiagram(page.canvas, diagram, false);
      notify("winc/redrawCanvas", { page: PAGE_ID, tab: page.tab, id: DIAGRAM_ID });
    } else {
      page.canvas = createCanvas(diagram);
      page.viewShown = true;
      // 单一根节点的 canvas 会铺满整个预览区域；Cmd/Ctrl + 滚轮由 winc 转为 pinch 事件。
      notify("winc/render", {
        page: PAGE_ID,
        tab: page.tab,
        nodes: [
          {
            type: "canvas",
            id: DIAGRAM_ID,
            version: 1,
            formats: ["rgbaFile"],
            label: "PlantUML 图表",
          },
        ],
      });
    }
  } else {
    page.viewShown = false;
    page.canvas = null;
    notify("winc/render", { page: PAGE_ID, tab: page.tab, nodes });
  }
}

// ---------------------------------------------------------------- 画布请求

function pageForCanvas(params) {
  if (params.tab != null) {
    const page = state.pages.get(key(params.tab));
    if (page) return page;
  }
  if (state.pages.size === 1) return state.pages.values().next().value;
  for (const page of state.pages.values()) {
    if (page.canvas) return page;
  }
  return null;
}

async function handleCanvasFrame(params) {
  if (params.page !== PAGE_ID || String(params.id) !== DIAGRAM_ID) {
    throw rpcError(-32602, "未知的画布");
  }
  const page = pageForCanvas(params);
  if (!page) throw rpcError(-32602, "预览页未打开");
  if (!page.diagram) throw rpcError(-32603, "图表尚未渲染完成");
  if (!page.canvas) page.canvas = createCanvas(page.diagram);
  else if (page.canvas.diagram !== page.diagram) {
    setCanvasDiagram(page.canvas, page.diagram, false);
  }
  const width = Number(params.width);
  const height = Number(params.height);
  const scale = Number(params.scale) || 1;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > 8192 ||
    height > 8192 ||
    !Number.isFinite(scale) ||
    scale <= 0
  ) {
    throw rpcError(-32602, "画布尺寸无效");
  }
  const viewWidth = width / scale;
  const viewHeight = height / scale;
  const exportClicked = applyCanvasEvents(page.canvas, params.events, viewWidth, viewHeight);
  let rendered;
  try {
    rendered = await renderCanvasFrame(page.canvas, width, height, scale, rasterizer, {
      exportLabel: uiText().button,
    });
  } catch (err) {
    throw rpcError(-32603, err && err.message ? err.message : String(err));
  }
  const bytes = rendered.pixels.byteLength;
  if (params.format === "rgbaFile") {
    const target = params.target;
    if (
      !target ||
      typeof target !== "object" ||
      typeof target.path !== "string" ||
      typeof target.token !== "number"
    ) {
      throw rpcError(-32602, "缺少画布文件凭据");
    }
    if (Number.isFinite(target.maxBytes) && bytes > target.maxBytes) {
      throw rpcError(-32603, "画布帧超过大小限制");
    }
    try {
      fs.writeFileSync(
        target.path,
        Buffer.from(rendered.pixels.buffer, rendered.pixels.byteOffset, bytes),
      );
    } catch (err) {
      throw rpcError(-32603, "写入画布帧失败：" + (err && err.message ? err.message : String(err)));
    }
    return {
      result: { width: rendered.width, height: rendered.height, token: target.token, bytes },
      exportClicked,
      page,
    };
  }
  if (params.format === "rgbaBase64") {
    return {
      result: { width: rendered.width, height: rendered.height, data: pixelsBase64(rendered) },
      exportClicked,
      page,
    };
  }
  throw rpcError(-32602, "不支持的画布格式：" + String(params.format));
}

async function handleRequest(message) {
  const id = message.id;
  const method = message.method;
  const params = message.params || {};
  try {
    if (method === "winc/canvasFrame") {
      const outcome = await handleCanvasFrame(params);
      reply(id, outcome.result);
      // 先应答画布帧，再弹出导出路径输入框：此时用户点击画布的交互仍在有效期内。
      if (outcome.exportClicked && outcome.page) void runExport(outcome.page);
      return;
    }
    throw rpcError(-32601, "未知的请求：" + method);
  } catch (err) {
    const code = err && typeof err.code === "number" ? err.code : -32603;
    const messageText = err && err.message ? err.message : String(err);
    log("request " + method + " failed: " + messageText);
    replyError(id, code, messageText);
  }
}

// ---------------------------------------------------------------- 导出图片

/** 按界面语言返回导出相关的文字。 */
function uiText() {
  const zh = /^zh/i.test(state.locale);
  if (zh) {
    return {
      button: "导出图片",
      title: "导出 PlantUML 图片",
      placeholder: "保存路径（.png 导出位图，.svg 导出矢量图）",
      exported: (target, detail) => "已导出" + detail + "：" + target,
      failed: (reason) => "导出失败：" + reason,
      empty: "图表尚未渲染完成，无法导出",
      sameFile: "不能覆盖正在编辑的源文件",
      exists: (target, suggestion) => "文件已存在，未覆盖 " + target + "；已改为 " + suggestion,
      noPath: "请输入导出路径",
      png: " PNG 图片",
      svg: " SVG 矢量图",
      renderFailed: "生成图片失败：",
      writeFailed: "写入文件失败：",
    };
  }
  return {
    button: "Export",
    title: "Export PlantUML diagram",
    placeholder: "Save path (.png for image, .svg for vector)",
    exported: (target, detail) => "Exported" + detail + ": " + target,
    failed: (reason) => "Export failed: " + reason,
    empty: "The diagram is not rendered yet",
    sameFile: "Refusing to overwrite the source file",
    exists: (target, suggestion) => "File already exists, not overwriting " + target + "; using " + suggestion,
    noPath: "Please enter a destination path",
    png: " PNG image",
    svg: " SVG vector",
    renderFailed: "Rendering image failed: ",
    writeFailed: "Writing file failed: ",
  };
}

function errorText(err) {
  return err && err.message ? err.message : String(err);
}

/** 通知文字：去掉换行并截断到 winc 允许的长度以内（500 字符）。 */
function clipNotice(text) {
  const line = String(text).replace(/[\r\n]+/g, " ").trim();
  return line.length > 460 ? line.slice(0, 459) + "…" : line;
}

function notifyMessage(message, isError = false) {
  const params = { message: clipNotice(message) };
  if (isError) params.level = "error";
  notify("winc/notify", params);
}

/** 默认导出路径：与源文件同目录同名，扩展名为 .png；已存在时自动取一个不冲突的名字。 */
function suggestedExportPath(page) {
  if (page.path) {
    const dir = path.dirname(page.path);
    const name = path.basename(page.path, path.extname(page.path)) || "diagram";
    return uniqueExportPath(path.join(dir, name + ".png"));
  }
  return uniqueExportPath(path.join(os.homedir(), "diagram.png"));
}

/** 目标文件已存在时，返回 name-1.png、name-2.png 这样第一个不冲突的路径。 */
function uniqueExportPath(target) {
  if (!fs.existsSync(target)) return target;
  const dir = path.dirname(target);
  const ext = path.extname(target);
  const base = path.basename(target, ext);
  for (let i = 1; i <= 999; i++) {
    const candidate = path.join(dir, base + "-" + i + ext);
    if (!fs.existsSync(candidate)) return candidate;
  }
  return path.join(dir, base + "-" + Date.now() + ext);
}

/** 把用户输入的路径解析为导出目标：.svg 导出矢量图，其余导出 PNG。 */
function exportPlan(page, input) {
  let expanded = input.trim();
  if (expanded === "~" || /^~[\\/]/.test(expanded)) {
    expanded = path.join(os.homedir(), expanded.slice(1));
  }
  const base = page.path ? path.dirname(page.path) : process.cwd();
  let target = path.resolve(base, expanded);
  const ext = path.extname(target).toLowerCase();
  if (ext === ".svg") return { target, svg: true };
  if (ext !== ".png") {
    target = (ext ? target.slice(0, -ext.length) : target) + ".png";
  }
  return { target, svg: false };
}

function isSourceFile(page, target) {
  if (!page.path) return false;
  if (path.resolve(page.path) === path.resolve(target)) return true;
  try {
    return fs.realpathSync(page.path) === fs.realpathSync(target);
  } catch {
    return false;
  }
}

/** 点击画布上的导出按钮后：确认路径并写出透明底 PNG 或原始 SVG 文件。 */
async function runExport(page) {
  if (page.exporting) return;
  page.exporting = true;
  const text = uiText();
  try {
    if (!page.diagram || !page.diagram.info) {
      notifyMessage(text.empty, true);
      return;
    }
    // 路径由用户确认；目标文件已存在时不覆盖，改为提示并把不冲突的名字填回输入框。
    let value = suggestedExportPath(page);
    let plan = null;
    for (;;) {
      let answer;
      try {
        answer = await request("winc/showInput", {
          title: text.title,
          value,
          placeholder: text.placeholder,
        });
      } catch (err) {
        // 已有别的对话框占用或请求失败：提示后结束。
        notifyMessage(text.failed(errorText(err)), true);
        return;
      }
      const answered = answer && typeof answer === "object" ? answer.value : null;
      if (answered == null) return; // 用户取消
      const input = typeof answered === "string" ? answered.trim() : "";
      if (!input) {
        notifyMessage(text.failed(text.noPath), true);
        return;
      }
      if (!page.diagram || !page.diagram.info) {
        notifyMessage(text.empty, true);
        return;
      }
      const candidate = exportPlan(page, input);
      if (isSourceFile(page, candidate.target)) {
        notifyMessage(text.failed(text.sameFile), true);
        return;
      }
      if (!fs.existsSync(candidate.target)) {
        plan = candidate;
        break;
      }
      value = uniqueExportPath(candidate.target);
      notifyMessage(text.failed(text.exists(candidate.target, value)), true);
    }
    const diagram = page.diagram;
    if (!diagram || !diagram.info) {
      notifyMessage(text.empty, true);
      return;
    }
    if (plan.svg) {
      try {
        fs.writeFileSync(plan.target, diagram.svg, "utf8");
      } catch (err) {
        notifyMessage(text.failed(text.writeFailed + errorText(err)), true);
        return;
      }
      notifyMessage(text.exported(plan.target, text.svg));
      return;
    }
    let png;
    try {
      png = await rasterizer.exportPng(diagram.info, { scale: 2 });
    } catch (err) {
      notifyMessage(text.failed(text.renderFailed + errorText(err)), true);
      return;
    }
    try {
      fs.writeFileSync(plan.target, png.bytes);
    } catch (err) {
      notifyMessage(text.failed(text.writeFailed + errorText(err)), true);
      return;
    }
    notifyMessage(text.exported(plan.target, text.png + " " + png.width + "×" + png.height));
  } finally {
    page.exporting = false;
  }
}

// ---------------------------------------------------------------- 事件

/**
 * 找到一条消息对应的预览页。页面事件带 tab；文档事件只带源文档编号 document
 * （documentOpened / documentChanged）或文档路径，需要按源文档关联查找。
 */
function findPage(params) {
  if (params.tab != null) {
    const page = state.pages.get(key(params.tab));
    if (page) return page;
  }
  const source = params.preview && typeof params.preview === "object" ? params.preview.document : null;
  if (source != null) {
    for (const page of state.pages.values()) {
      if (page.document === source) return page;
    }
  }
  if (params.document != null) {
    for (const page of state.pages.values()) {
      if (page.document === params.document) return page;
    }
  }
  if (params.path) {
    for (const page of state.pages.values()) {
      if (page.path && page.path === params.path) return page;
    }
  }
  if (state.pages.size === 1) return state.pages.values().next().value;
  return null;
}

function handleInitialize(params) {
  state.settings = settingsFrom(params.settings);
  if (typeof params.locale === "string" && params.locale.trim() !== "") {
    state.locale = params.locale.trim();
  }
  applyAppearance(params.appearance);
}

function handlePageOpened(params) {
  if (params.page !== PAGE_ID) return;
  const page = {
    tab: params.tab,
    path: params.path || null,
    document: params.preview && params.preview.document != null ? params.preview.document : null,
    revision: params.preview && params.preview.revision != null ? params.preview.revision : null,
    text: "",
    seq: 0,
    timer: null,
    last: null,
    diagram: null,
    canvas: null,
    viewShown: false,
    exporting: false,
  };
  state.pages.set(key(params.tab), page);
  if (page.document == null && page.path) {
    // 没有预览关联信息时的兜底：直接读取磁盘内容。
    try {
      page.text = fs.readFileSync(page.path, "utf8");
    } catch {
      /* 保持空文本 */
    }
    schedule(page);
    return;
  }
  notify("winc/render", {
    page: PAGE_ID,
    tab: page.tab,
    nodes: [{ type: "text", muted: true, text: "正在渲染…" }],
  });
}

function handleDocumentOpened(params) {
  const page = findPage(params);
  if (!page) return;
  if (params.path) page.path = params.path;
  if (typeof params.text === "string") page.text = params.text;
  if (params.revision != null) page.revision = params.revision;
  schedule(page);
}

function handleDocumentChanged(params) {
  const page = findPage(params);
  if (!page) return;
  if (typeof params.text === "string") {
    page.text = params.text;
  } else if (Array.isArray(params.changes)) {
    page.text = applyChanges(page.text, params.changes);
  } else {
    return;
  }
  if (params.revision != null) page.revision = params.revision;
  schedule(page);
}

function handleClick(params) {
  if (params.page !== PAGE_ID || params.id !== "reload") return;
  const page = findPage(params);
  if (!page) return;
  if (page.path) {
    try {
      page.text = fs.readFileSync(page.path, "utf8");
    } catch {
      /* 保留旧文本 */
    }
  }
  page.last = null;
  schedule(page, true);
}

function handlePageClosed(params) {
  if (params.page !== PAGE_ID) return;
  const page = state.pages.get(key(params.tab));
  if (!page) return;
  if (page.timer) clearTimeout(page.timer);
  page.seq++;
  state.pages.delete(key(params.tab));
}

function handleAppearanceChanged(params) {
  if (!params || typeof params !== "object") return;
  applyAppearance(params);
  for (const page of state.pages.values()) schedule(page);
}

function handleSettingsChanged(params) {
  state.settings = settingsFrom(params.settings);
  for (const page of state.pages.values()) schedule(page);
}

// ---------------------------------------------------------------- 主循环

async function main() {
  for (;;) {
    const message = await readMessage();
    if (message == null) break;
    if (typeof message !== "object") continue;
    const method = message.method;
    const params = message.params || {};
    if (message.id != null && method) {
      // winc 发来的请求（canvasFrame）：异步应答，不阻塞后续消息。
      void handleRequest(message);
      continue;
    }
    if (message.id != null && !method) {
      // winc 对插件请求（winc/showInput 等）的应答。
      handleResponse(message);
      continue;
    }
    if (!method) continue;
    try {
      switch (method) {
        case "winc/initialize":
          handleInitialize(params);
          break;
        case "winc/settingsChanged":
          handleSettingsChanged(params);
          break;
        case "winc/appearanceChanged":
          handleAppearanceChanged(params);
          break;
        case "winc/pageOpened":
          handlePageOpened(params);
          break;
        case "winc/pageClosed":
          handlePageClosed(params);
          break;
        case "winc/documentOpened":
          handleDocumentOpened(params);
          break;
        case "winc/documentChanged":
          handleDocumentChanged(params);
          break;
        case "winc/click":
          handleClick(params);
          break;
        case "winc/releaseView":
        case "$/cancelRequest":
          break;
        case "winc/exit":
          return;
        default:
          break;
      }
    } catch (err) {
      log(method + " failed: " + (err && err.stack ? err.stack : err));
    }
  }
}

main().catch((err) => {
  log("fatal: " + (err && err.stack ? err.stack : err));
  process.exit(1);
});
