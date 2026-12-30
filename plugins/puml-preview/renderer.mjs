// PlantUML 渲染器：优先使用随插件打包的 @plantuml/core 本地引擎，
// 也可以在插件设置中指定 PlantUML HTTP 服务器。
//
// 本地引擎是 PlantUML 官方构建的 TeaVM（JavaScript）产物，原本运行在浏览器里，
// 这里用 jsdom 提供它需要的少量 DOM 能力，并用一个按字符宽度估算的 Canvas 文本度量
// 代替浏览器排版，因此无需 Java、Graphviz 或网络。

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VENDOR = path.join(HERE, "vendor");
const CORE_DIR = path.join(VENDOR, "plantuml-core");

// 本地引擎会把 globalThis.fetch 换成只读插件目录的版本（见 loadEngine），
// 这里先保存 Node 自带的 fetch，供 renderServer 访问用户配置的 PlantUML 服务器。
const nativeFetch = globalThis.fetch;

let engine = null;
let engineError = null;
let enginePromise = null;

function approxTextWidth(text, size) {
  let units = 0;
  for (const ch of String(text)) {
    const code = ch.codePointAt(0);
    if (code > 0x2e7f) units += 1.0; // CJK 及全角字符
    else if (code === 0x20) units += 0.28;
    else if ("ilj.,:;'|!()[]".includes(ch)) units += 0.3;
    else if ("mwMW@%&#".includes(ch)) units += 0.85;
    else if (code >= 0x30 && code <= 0x39) units += 0.56;
    else if (code >= 0x41 && code <= 0x5a) units += 0.68;
    else units += 0.53;
  }
  return units * size;
}

function makeCanvasContext() {
  return {
    font: "12px sans-serif",
    measureText(text) {
      const match = /(\d+(?:\.\d+)?)px/.exec(this.font);
      const size = match ? parseFloat(match[1]) : 12;
      const width = approxTextWidth(text, size);
      return {
        width,
        actualBoundingBoxAscent: size * 0.8,
        actualBoundingBoxDescent: size * 0.2,
        fontBoundingBoxAscent: size * 0.8,
        fontBoundingBoxDescent: size * 0.2,
      };
    },
  };
}

async function loadEngine() {
  if (engine) return engine;
  if (enginePromise) return enginePromise;
  enginePromise = (async () => {
    // jsdom 已用 esbuild 打包成单文件（vendor/jsdom.cjs），避免依赖目录树无法随插件打包。
    const { createRequire } = await import("node:module");
    const require = createRequire(import.meta.url);
    const { JSDOM } = require(path.join(VENDOR, "jsdom.cjs"));
    const coreUrl = pathToFileURL(path.join(CORE_DIR, "plantuml.js")).href;
    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: pathToFileURL(path.join(CORE_DIR, "index.html")).href,
      runScripts: "outside-only",
      pretendToBeVisual: true,
    });
    const w = dom.window;
    w.HTMLCanvasElement.prototype.getContext = () => makeCanvasContext();
    const createElement = w.document.createElement.bind(w.document);
    w.document.createElement = (name, ...rest) => {
      const el = createElement(name, ...rest);
      if (String(name).toLowerCase() === "canvas") el.getContext = () => makeCanvasContext();
      return el;
    };
    w.SVGElement.prototype.getBBox = function getBBox() {
      const text = this.textContent || "";
      const sizeAttr = this.getAttribute && this.getAttribute("font-size");
      const size = sizeAttr ? parseFloat(sizeAttr) : 12;
      return { x: 0, y: -size * 0.8, width: approxTextWidth(text, size), height: size * 1.2 };
    };
    Object.defineProperty(w.document, "currentScript", {
      value: { src: coreUrl, tagName: "SCRIPT" },
      configurable: true,
    });
    globalThis.window = w;
    globalThis.document = w.document;
    globalThis.DOMParser = w.DOMParser;
    globalThis.XMLSerializer = w.XMLSerializer;
    // 主题（!theme）定义在 themes.js 中，脚本会把它们挂在 window 上。
    try {
      w.eval(fs.readFileSync(path.join(CORE_DIR, "themes.js"), "utf8"));
      if (w.PLANTUML_THEMES) globalThis.PLANTUML_THEMES = w.PLANTUML_THEMES;
    } catch {
      // 主题不可用时引擎会退回到无主题渲染
    }
    // Graphviz 布局引擎（viz-global.js，Viz.js）：类图、组件图等用 dot 布局。
    // 它是 UMD 脚本，在 jsdom 的 window 上执行后挂到 window.Viz。
    try {
      w.eval(fs.readFileSync(path.join(CORE_DIR, "viz-global.js"), "utf8"));
      if (w.Viz && typeof w.Viz.instance === "function") globalThis.PLANTUML_VIZ = w.Viz;
    } catch {
      // 加载失败时引擎会退回到自带的 Smetana 布局
    }
    // 引擎会按相对地址读取自身资源（emoji、openiconic 等）。只允许读取插件目录下的文件；
    // 网络请求一律拒绝，避免编辑时意外等待或泄露内容。
    globalThis.fetch = async (input) => {
      const url = String(typeof input === "string" ? input : input && input.url);
      try {
        if (url.startsWith("file:")) {
          return new Response(fs.readFileSync(fileURLToPath(url)));
        }
      } catch {
        // 文件不存在时按 404 处理
      }
      return new Response("", { status: 404 });
    };
    const core = await import(coreUrl);
    if (typeof core.renderToString !== "function") throw new Error("plantuml.js 未导出 renderToString");
    engine = core;
    return core;
  })();
  try {
    return await enginePromise;
  } catch (err) {
    engineError = err;
    enginePromise = null;
    throw err;
  }
}

export function localEngineAvailable() {
  return !engineError;
}

/** 本地引擎渲染，返回 SVG 文本。 */
export async function renderLocal(text, { dark = false } = {}) {
  const core = await loadEngine();
  const lines = String(text).replace(/\r\n?/g, "\n").split("\n");
  return await new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      reject(new Error("PlantUML 渲染超时"));
    }, 60000);
    try {
      core.renderToString(
        lines,
        (svg) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(svg);
        },
        (message) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          reject(new Error(String(message || "PlantUML 渲染失败")));
        },
        dark ? { dark: true } : {},
      );
    } catch (err) {
      if (!done) {
        done = true;
        clearTimeout(timer);
        reject(err);
      }
    }
  });
}

/** PlantUML 的 ~1 文本编码（deflate + base64 变体）。 */
function encode6bit(b) {
  if (b < 10) return String.fromCharCode(48 + b);
  b -= 10;
  if (b < 26) return String.fromCharCode(65 + b);
  b -= 26;
  if (b < 26) return String.fromCharCode(97 + b);
  b -= 26;
  if (b === 0) return "-";
  if (b === 1) return "_";
  return "?";
}

function append3bytes(b1, b2, b3, out) {
  const c1 = b1 >> 2;
  const c2 = ((b1 & 0x3) << 4) | (b2 >> 4);
  const c3 = ((b2 & 0xf) << 2) | (b3 >> 6);
  const c4 = b3 & 0x3f;
  out.push(encode6bit(c1 & 0x3f), encode6bit(c2 & 0x3f), encode6bit(c3 & 0x3f), encode6bit(c4 & 0x3f));
}

/** 把 PlantUML 文本编码为服务器 URL 路径中使用的字符串。 */
export function encodePlantUML(text) {
  const data = zlib.deflateRawSync(Buffer.from(String(text), "utf8"));
  let out = "";
  const chunk = [];
  for (let i = 0; i < data.length; i += 3) {
    const b1 = data[i];
    const b2 = i + 1 < data.length ? data[i + 1] : 0;
    const b3 = i + 2 < data.length ? data[i + 2] : 0;
    append3bytes(b1, b2, b3, chunk);
  }
  out = chunk.join("");
  return out;
}

/** 向 PlantUML HTTP 服务器请求 SVG。 */
export async function renderServer(baseUrl, text, { timeoutMs = 15000 } = {}) {
  const base = String(baseUrl).replace(/\/+$/, "");
  const url = base + "/svg/" + encodePlantUML(text);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await nativeFetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error("PlantUML 服务器返回 HTTP " + response.status);
    const svg = await response.text();
    if (!/<svg[\s>]/i.test(svg)) throw new Error("PlantUML 服务器没有返回 SVG");
    return svg;
  } catch (err) {
    if (err && err.name === "AbortError") throw new Error("PlantUML 服务器请求超时");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export { engineError };
