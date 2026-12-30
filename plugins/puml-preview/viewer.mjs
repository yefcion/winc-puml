// 画布视图的缩放、平移、视口渲染与悬浮导出按钮。
//
// 状态用 SVG 页面坐标表示：zoom 相对「适配可见区域」的基准比例，centerX/centerY 是
// 视口中心对应的页面坐标。这样窗口尺寸或设备像素比变化时，缩放位置保持稳定。

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 8;
const MARGIN = 20;

// 导出按钮固定在画布逻辑坐标的右上角，与缩放无关。
const BUTTON = { width: 76, height: 28, margin: 12 };
const CLICK_SLOP = 6;

export function createCanvas(diagram) {
  return {
    diagram,
    zoom: 1,
    centerX: diagram.width / 2,
    centerY: diagram.height / 2,
    /** 在导出按钮上按下时的位置；松开时仍在按钮内才视为点击 */
    exportPress: null,
  };
}

/** 更新画布对应的图表；reset 为真时回到适配视图。 */
export function setCanvasDiagram(canvas, diagram, reset = false) {
  canvas.diagram = diagram;
  if (reset) {
    canvas.zoom = 1;
    canvas.centerX = diagram.width / 2;
    canvas.centerY = diagram.height / 2;
    return;
  }
}

/** 导出按钮在画布逻辑坐标系中的矩形（窗口很窄时贴住左缘）。 */
export function exportButtonRect(viewWidth) {
  return {
    x: Math.max(BUTTON.margin, viewWidth - BUTTON.margin - BUTTON.width),
    y: BUTTON.margin,
    w: BUTTON.width,
    h: BUTTON.height,
  };
}

function insideRect(x, y, rect) {
  return x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
}

function escapeXml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fitScale(diagram, viewWidth, viewHeight) {
  const availWidth = Math.max(1, viewWidth - MARGIN * 2);
  const availHeight = Math.max(1, viewHeight - MARGIN * 2);
  return Math.max(1e-4, Math.min(availWidth / diagram.width, availHeight / diagram.height));
}

/** 限制视口不超出图表范围；图表比视口小时居中。 */
function clampCenter(canvas, viewWidth, viewHeight) {
  const { width, height } = canvas.diagram;
  const k = fitScale(canvas.diagram, viewWidth, viewHeight) * canvas.zoom;
  const halfWidth = viewWidth / (2 * k);
  const halfHeight = viewHeight / (2 * k);
  const minX = Math.min(halfWidth, width / 2);
  const maxX = Math.max(width - halfWidth, width / 2);
  const minY = Math.min(halfHeight, height / 2);
  const maxY = Math.max(height - halfHeight, height / 2);
  canvas.centerX = Math.min(maxX, Math.max(minX, canvas.centerX));
  canvas.centerY = Math.min(maxY, Math.max(minY, canvas.centerY));
}

/**
 * 依次应用 winc 发来的画布输入。事件坐标与位移都是逻辑像素（相对画布左上角）。
 *   - pinch: Cmd/Ctrl + 滚轮或触控板捏合，围绕指针位置缩放
 *   - wheel: 普通滚轮，平移视图
 *   - down/up: 在导出按钮内按下并松开时触发导出
 * 返回是否点击了导出按钮。
 */
export function applyCanvasEvents(canvas, events, viewWidth, viewHeight) {
  if (!Array.isArray(events) || events.length === 0) return false;
  let exportClicked = false;
  for (const event of events) {
    if (!event || typeof event !== "object") continue;
    if (event.type === "pinch") {
      const factor = Number(event.factor);
      if (!Number.isFinite(factor) || factor <= 0) continue;
      clampCenter(canvas, viewWidth, viewHeight);
      const fit = fitScale(canvas.diagram, viewWidth, viewHeight);
      const k = fit * canvas.zoom;
      const px = Number(event.x) || 0;
      const py = Number(event.y) || 0;
      // 指针下方的页面坐标在缩放前后保持不动
      const anchorX = canvas.centerX + (px - viewWidth / 2) / k;
      const anchorY = canvas.centerY + (py - viewHeight / 2) / k;
      const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, canvas.zoom * factor));
      canvas.zoom = zoom;
      const nextK = fit * zoom;
      canvas.centerX = anchorX - (px - viewWidth / 2) / nextK;
      canvas.centerY = anchorY - (py - viewHeight / 2) / nextK;
      clampCenter(canvas, viewWidth, viewHeight);
    } else if (event.type === "wheel") {
      const dx = Number(event.dx) || 0;
      const dy = Number(event.dy) || 0;
      if (dx === 0 && dy === 0) continue;
      const fit = fitScale(canvas.diagram, viewWidth, viewHeight);
      const k = fit * canvas.zoom;
      canvas.centerX += dx / k;
      canvas.centerY += dy / k;
      clampCenter(canvas, viewWidth, viewHeight);
    } else if (event.type === "down" && event.button === "left") {
      const x = Number(event.x);
      const y = Number(event.y);
      const rect = exportButtonRect(viewWidth);
      canvas.exportPress =
        Number.isFinite(x) && Number.isFinite(y) && insideRect(x, y, rect) ? { x, y } : null;
    } else if (event.type === "up" && event.button === "left") {
      const press = canvas.exportPress;
      canvas.exportPress = null;
      if (!press) continue;
      const x = Number(event.x);
      const y = Number(event.y);
      const rect = exportButtonRect(viewWidth);
      if (
        Number.isFinite(x) &&
        Number.isFinite(y) &&
        insideRect(x, y, rect) &&
        Math.abs(x - press.x) <= CLICK_SLOP &&
        Math.abs(y - press.y) <= CLICK_SLOP
      ) {
        exportClicked = true;
      }
    } else if (event.type === "cancel") {
      canvas.exportPress = null;
    }
  }
  return exportClicked;
}

/** 生成叠在图表之上的导出按钮（把屏幕上的按钮矩形换算成 SVG 页面坐标）。 */
function exportButtonOverlay(rect, left, top, k, label) {
  const x = left + rect.x / k;
  const y = top + rect.y / k;
  const w = rect.w / k;
  const h = rect.h / k;
  const fontSize = 12 / k;
  const radius = 6 / k;
  const stroke = 1 / k;
  const cx = x + w / 2;
  const baseline = y + h / 2 + fontSize * 0.36;
  const text = escapeXml(label);
  return (
    '<g class="puml-export-button">' +
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${radius}" ry="${radius}" ` +
    'fill="#22252d" fill-opacity="0.86" stroke="#ffffff" stroke-opacity="0.28" ' +
    `stroke-width="${stroke}"/>` +
    `<text x="${cx}" y="${baseline}" font-family="sans-serif" font-size="${fontSize}" ` +
    `fill="#ffffff" text-anchor="middle">${text}</text></g>`
  );
}

/**
 * 按当前视图状态渲染一帧；输出像素尺寸与 winc 请求一致。
 * options.exportLabel 为悬浮导出按钮的文字（为空时不绘制按钮）。
 */
export async function renderCanvasFrame(canvas, width, height, scale, rasterizer, options = {}) {
  const dpr = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const viewWidth = width / dpr;
  const viewHeight = height / dpr;
  clampCenter(canvas, viewWidth, viewHeight);
  const k = fitScale(canvas.diagram, viewWidth, viewHeight) * canvas.zoom;
  const regionWidth = viewWidth / k;
  const regionHeight = viewHeight / k;
  const left = canvas.centerX - regionWidth / 2;
  const top = canvas.centerY - regionHeight / 2;
  const overlay = options.exportLabel
    ? exportButtonOverlay(exportButtonRect(viewWidth), left, top, k, options.exportLabel)
    : undefined;
  return rasterizer.renderRegion(
    canvas.diagram.info,
    left,
    top,
    regionWidth,
    regionHeight,
    width,
    height,
    { overlay },
  );
}
