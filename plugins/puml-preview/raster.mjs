// 把 PlantUML 生成的 SVG 栅格化成 winc 画布需要的 RGBA 帧或导出的 PNG 图片。
//
// winc 的 canvas 节点在预览区（含分栏预览）都能收到 Cmd/Ctrl + 滚轮缩放事件，且
// 支持用 rgbaFile 传输整帧像素，因此由插件负责缩放、平移并渲染当前视口的高清帧。
// 这里用随插件打包的 resvg（WebAssembly）渲染 SVG，并使用系统已有字体。
// 栅格化不设置底色：图表以外的像素保持透明，由 winc 透出预览页的底色。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RESVG_DIR = path.join(HERE, "vendor", "resvg-wasm");

function fmt(n) {
  if (!Number.isFinite(n)) return "0";
  const s = n.toFixed(4);
  return s.replace(/\.?0+$/, "");
}

/**
 * 解析 SVG 根节点的页面尺寸。页面单位取自 viewBox（没有时退回 width/height），
 * 返回的 minX/minY/width/height 用于建立页面坐标与栅格视口之间的映射。
 */
export function svgPageInfo(svg) {
  const match = /<svg\b[^>]*>/i.exec(svg);
  if (!match) throw new Error("PlantUML 输出不是有效的 SVG");
  const openTag = match[0];
  const attr = (name) => {
    const re = new RegExp("\\b" + name + "\\s*=\\s*(['\"])(.*?)\\1", "i");
    const found = re.exec(openTag);
    return found ? found[2] : null;
  };
  let minX = 0;
  let minY = 0;
  let width = 0;
  let height = 0;
  let hasViewBox = false;
  const viewBox = attr("viewBox");
  if (viewBox) {
    const parts = viewBox.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
      [minX, minY, width, height] = parts;
      hasViewBox = true;
    }
  }
  if (!hasViewBox) {
    const length = (value) => {
      if (!value) return NaN;
      const m = /^\s*([0-9]*\.?[0-9]+)\s*(?:px)?\s*$/i.exec(value);
      return m ? parseFloat(m[1]) : NaN;
    };
    width = length(attr("width"));
    height = length(attr("height"));
    if (!(width > 0) || !(height > 0)) throw new Error("SVG 缺少有效的页面尺寸");
  }
  return {
    svg,
    openTag,
    tagStart: match.index,
    tagEnd: match.index + openTag.length,
    minX,
    minY,
    width,
    height,
  };
}

/** 在 SVG 根元素末尾（</svg> 之前）插入额外图形，例如悬浮的导出按钮。 */
function insertOverlay(svg, overlay) {
  if (!overlay) return svg;
  const at = svg.lastIndexOf("</svg>");
  if (at < 0) return svg;
  return svg.slice(0, at) + overlay + svg.slice(at);
}

/** 把 SVG 根节点改成指定视口和像素尺寸，去掉原有尺寸属性以免冲突。 */
function rewriteRoot(info, width, height, vbX, vbY, vbW, vbH) {
  let open = info.openTag.replace(
    /\s(?:width|height|viewBox|preserveAspectRatio)\s*=\s*(?:"[^"]*"|'[^']*')/gi,
    "",
  );
  const attrs = ` width="${fmt(width)}" height="${fmt(height)}" viewBox="${fmt(vbX)} ${fmt(vbY)} ${fmt(vbW)} ${fmt(vbH)}" preserveAspectRatio="none"`;
  open = open.replace(/\s*(\/?>)$/, (_, end) => attrs + end);
  return info.svg.slice(0, info.tagStart) + open + info.svg.slice(info.tagEnd);
}

/** 按当前平台挑选可覆盖中文与西文的系统字体；找不到时返回空列表（不阻塞渲染）。 */
function discoverFontFiles() {
  const override = process.env.WINC_PUML_FONT;
  if (override) {
    const files = override
      .split(path.delimiter)
      .map((s) => s.trim())
      .filter(Boolean)
      .filter((file) => {
        try {
          const stat = fs.statSync(file);
          return stat.isFile() && stat.size > 0;
        } catch {
          return false;
        }
      });
    if (files.length) return files;
  }
  const groups = [];
  if (process.platform === "darwin") {
    groups.push(
      [
        "/System/Library/Fonts/Hiragino Sans GB.ttc",
        "/System/Library/Fonts/PingFang.ttc",
        "/System/Library/Fonts/STHeiti Light.ttc",
        "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
        "/Library/Fonts/Arial Unicode.ttf",
      ],
      ["/System/Library/Fonts/Helvetica.ttc", "/System/Library/Fonts/SFNS.ttf"],
      ["/System/Library/Fonts/Menlo.ttc", "/System/Library/Fonts/Supplemental/Courier New.ttf"],
    );
  } else if (process.platform === "win32") {
    const win = process.env.WINDIR || "C:\\Windows";
    const dir = path.join(win, "Fonts");
    groups.push(
      [
        path.join(dir, "msyh.ttc"),
        path.join(dir, "simhei.ttf"),
        path.join(dir, "simsun.ttc"),
        path.join(dir, "Deng.ttf"),
      ],
      [path.join(dir, "segoeui.ttf"), path.join(dir, "arial.ttf")],
      [path.join(dir, "consola.ttf"), path.join(dir, "cour.ttf")],
    );
  } else {
    groups.push(
      [
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
        "/usr/share/fonts/wenquanyi/wqy-microhei/wqy-microhei.ttc",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.otf",
      ],
      [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
      ],
      [
        "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf",
      ],
    );
  }
  const files = [];
  for (const group of groups) {
    for (const file of group) {
      try {
        const stat = fs.statSync(file);
        if (stat.isFile() && stat.size > 0 && !files.includes(file)) {
          files.push(file);
          break;
        }
      } catch {
        // 该字体不存在，尝试下一个候选
      }
    }
  }
  return files;
}

export class Rasterizer {
  constructor() {
    this.loading = null;
    this.Resvg = null;
    this.font = null;
  }

  /** 懒加载 wasm 与字体：只有第一次真正需要栅格化帧时才付出这份开销。 */
  async load() {
    if (!this.loading) {
      this.loading = (async () => {
        const mod = await import(pathToFileURL(path.join(RESVG_DIR, "index.mjs")).href);
        const wasm = fs.readFileSync(path.join(RESVG_DIR, "index_bg.wasm"));
        await mod.initWasm(wasm);
        const fontBuffers = [];
        for (const file of discoverFontFiles()) {
          try {
            fontBuffers.push(new Uint8Array(fs.readFileSync(file)));
          } catch {
            // 读不到的字体直接跳过
          }
        }
        this.Resvg = mod.Resvg;
        this.font = { fontBuffers, loadSystemFonts: false };
        return this;
      })().catch((err) => {
        this.loading = null;
        throw err;
      });
    }
    return this.loading;
  }

  renderSvg(svg, outWidth, outHeight) {
    const resvg = new this.Resvg(svg, {
      fitTo: { mode: "original" },
      font: this.font,
    });
    let image = null;
    try {
      image = resvg.render();
      const pixels = image.pixels;
      if (image.width !== outWidth || image.height !== outHeight) {
        throw new Error(
          "SVG 栅格尺寸不符：" + image.width + "×" + image.height + "，期望 " + outWidth + "×" + outHeight,
        );
      }
      return { width: image.width, height: image.height, pixels };
    } finally {
      try {
        if (image) image.free();
      } catch {
        /* 忽略释放错误 */
      }
      try {
        resvg.free();
      } catch {
        /* 忽略释放错误 */
      }
    }
  }

  /**
   * 渲染页面坐标系中的一块区域（x/y/width/height 以 SVG 页面单位计），
   * 输出精确为 outWidth×outHeight 像素的透明底 RGBA 图像。
   * options.overlay 为要叠加在图表之上的 SVG 片段（页面坐标）。
   */
  async renderRegion(info, x, y, width, height, outWidth, outHeight, options = {}) {
    await this.load();
    if (!(width > 0) || !(height > 0) || !(outWidth > 0) || !(outHeight > 0)) {
      throw new Error("无效的渲染区域");
    }
    const svg = insertOverlay(
      rewriteRoot(info, outWidth, outHeight, info.minX + x, info.minY + y, width, height),
      options.overlay,
    );
    return this.renderSvg(svg, outWidth, outHeight);
  }

  /**
   * 把整张图表导出为透明底 PNG。默认按 2 倍渲染，最长边不超过 maxEdge 像素。
   * 返回 { width, height, bytes }。
   */
  async exportPng(info, { scale = 2, maxEdge = 8192 } = {}) {
    await this.load();
    const longest = Math.max(info.width, info.height);
    const factor = Math.min(scale, maxEdge / longest);
    const outWidth = Math.max(1, Math.round(info.width * factor));
    const outHeight = Math.max(1, Math.round(info.height * factor));
    const svg = rewriteRoot(info, outWidth, outHeight, info.minX, info.minY, info.width, info.height);
    const resvg = new this.Resvg(svg, { fitTo: { mode: "original" }, font: this.font });
    let image = null;
    try {
      image = resvg.render();
      const png = image.asPng();
      return { width: image.width, height: image.height, bytes: Buffer.from(png) };
    } finally {
      try {
        if (image) image.free();
      } catch {
        /* 忽略释放错误 */
      }
      try {
        resvg.free();
      } catch {
        /* 忽略释放错误 */
      }
    }
  }
}

/** 把 RGBA 像素编码为 base64（rgbaBase64 帧格式使用）。 */
export function pixelsBase64(image) {
  return Buffer.from(image.pixels.buffer, image.pixels.byteOffset, image.pixels.byteLength).toString(
    "base64",
  );
}
