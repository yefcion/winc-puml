// 协议级测试：用真实的 JSON-RPC 帧驱动 main.mjs，验证透明画布渲染、缩放/平移与导出图片。
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { exportButtonRect } from "../plugins/puml-preview/viewer.mjs";
import { applyChanges } from "../plugins/puml-preview/changes.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const plugin = process.env.WINC_PUML_PLUGIN_DIR
  ? path.resolve(process.env.WINC_PUML_PLUGIN_DIR)
  : path.resolve(here, "..", "plugins", "puml-preview");
const child = spawn(process.execPath, [path.join(plugin, "main.mjs")], { cwd: plugin, stdio: ["pipe", "pipe", "pipe"] });
child.stderr.on("data", (d) => process.stderr.write(d));

function frame(obj) {
  const body = Buffer.from(JSON.stringify(obj), "utf8");
  return Buffer.concat([Buffer.from("Content-Length: " + body.length + "\r\n\r\n"), body]);
}
function send(method, params) { child.stdin.write(frame({ jsonrpc: "2.0", method, params })); }
function respond(id, result) { child.stdin.write(frame({ jsonrpc: "2.0", id, result })); }
let nextId = 100;
function request(method, params) {
  const id = nextId++;
  child.stdin.write(frame({ jsonrpc: "2.0", id, method, params }));
  return id;
}

let buffer = Buffer.alloc(0);
const inbox = [];
child.stdout.on("data", (d) => {
  buffer = Buffer.concat([buffer, d]);
  for (;;) {
    const sep = buffer.indexOf("\r\n\r\n");
    if (sep < 0) break;
    const head = buffer.subarray(0, sep).toString();
    const m = /content-length:\s*(\d+)/i.exec(head);
    const len = parseInt(m[1], 10);
    if (buffer.length < sep + 4 + len) break;
    const body = JSON.parse(buffer.subarray(sep + 4, sep + 4 + len).toString());
    buffer = buffer.subarray(sep + 4 + len);
    inbox.push(body);
  }
});
const waitFor = (pred, ms = 20000) => new Promise((resolve, reject) => {
  const t0 = Date.now();
  const tick = () => {
    const i = inbox.findIndex(pred);
    if (i >= 0) return resolve(inbox.splice(i, 1)[0]);
    if (Date.now() - t0 > ms) return reject(new Error("timeout; inbox=" + JSON.stringify(inbox).slice(0, 800)));
    setTimeout(tick, 20);
  };
  tick();
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "puml-proto-"));
let tokenSeq = 1;
function canvasFrame(width, height, scale, events = [], format = "rgbaFile") {
  const id = nextId++;
  const params = {
    page: "preview",
    tab: 7,
    id: "diagram",
    width,
    height,
    scale,
    initial: false,
    events,
    format,
  };
  if (format === "rgbaFile") {
    const token = tokenSeq++;
    const file = path.join(tmpDir, "frame-" + token + ".rgba");
    fs.writeFileSync(file, Buffer.alloc(0));
    params.target = { token, path: file, remote: null, maxBytes: 64 << 20 };
  }
  child.stdin.write(frame({ jsonrpc: "2.0", id, method: "winc/canvasFrame", params }));
  return { id, file: params.target && params.target.path, token: params.target && params.target.token };
}
// 统计 alpha > 0 的像素（透明底上真正绘制出的内容）
const opaqueCount = (raw) => {
  let count = 0;
  for (let i = 3; i < raw.length; i += 4) if (raw[i] > 0) count++;
  return count;
};
const pixelAt = (raw, width, x, y) => {
  const i = (y * width + x) * 4;
  return [raw[i], raw[i + 1], raw[i + 2], raw[i + 3]];
};
const renderCanvasNode = (m) => m.method === "winc/render" && m.params.nodes.length === 1 && m.params.nodes[0].type === "canvas";
const isShowInput = (m) => m.method === "winc/showInput";
const isNotify = (m) => m.method === "winc/notify";

const puml = "@startuml\nAlice -> Bob : 你好\n@enduml\n";
const file = path.join(os.tmpdir(), "proto-test.puml");
fs.writeFileSync(file, puml);

send("winc/initialize", { protocol: 1, version: "0.4.0", locale: "zh-CN", settings: { serverUrl: "", serverTimeout: 15, renderDelay: 50 }, appearance: { dark: false, colors: { background: "#123456ff" } } });
send("winc/pageOpened", { page: "preview", tab: 7, path: file, remote: null, preview: { document: 3, revision: 1, language: "puml" } });
const loading = await waitFor((m) => m.method === "winc/render");
assert.equal(loading.params.nodes[0].type, "text");
console.log("1. pageOpened -> 占位节点:", loading.params.nodes[0].text);

send("winc/documentOpened", { document: 3, revision: 1, name: "proto-test.puml", path: file, language: "puml", text: puml });
const r1 = await waitFor(renderCanvasNode);
const node = r1.params.nodes[0];
assert.equal(node.id, "diagram");
assert.equal(node.version, 1);
assert.deepEqual(node.formats, ["rgbaFile"]);
assert.equal(r1.params.tab, 7);
assert.equal(r1.params.page, "preview");
console.log("2. 初始渲染 canvas 节点，格式:", node.formats.join(","));

const W = 1040;
const H = 790;
const SCALE = 2;
const VIEW_W = W / SCALE;
let req = canvasFrame(W, H, SCALE, [], "rgbaFile");
let res = await waitFor((m) => m.id === req.id);
assert.ok(!res.error, JSON.stringify(res.error));
assert.equal(res.result.token, req.token);
assert.equal(res.result.width, W);
assert.equal(res.result.height, H);
assert.equal(res.result.bytes, W * H * 4);
const frame1 = fs.readFileSync(req.file);
assert.equal(frame1.length, W * H * 4);
// 透明底：角落 alpha 为 0，图表内容区域有不透明像素
assert.deepEqual(pixelAt(frame1, W, 2, 2), [0, 0, 0, 0]);
const drawn1 = opaqueCount(frame1);
assert.ok(drawn1 > 500, "首帧应包含绘制内容（含中文）: " + drawn1);
console.log("3. canvasFrame 首帧透明底:", W + "×" + H, "不透明像素", drawn1);

// 导出按钮画在画布右上角：检查按钮位置像素为深色半透明
const btn = exportButtonRect(VIEW_W);
const btnPx = pixelAt(frame1, W, Math.round((btn.x + 7) * SCALE), Math.round((btn.y + btn.h / 2) * SCALE));
assert.ok(btnPx[3] > 120 && btnPx[0] < 140 && btnPx[1] < 140 && btnPx[2] < 140, "导出按钮应为深色半透明: " + btnPx.join(","));
console.log("4. 导出按钮叠加在右上角:", JSON.stringify(btn), "像素", btnPx.join(","));

// Cmd/Ctrl + 滚轮放大：winc 以 pinch 事件发送，坐标是逻辑像素
req = canvasFrame(W, H, SCALE, [{ type: "pinch", factor: 1.25, x: VIEW_W / 2, y: H / SCALE / 2 }], "rgbaFile");
res = await waitFor((m) => m.id === req.id);
assert.ok(!res.error, JSON.stringify(res.error));
const frame2 = fs.readFileSync(req.file);
const drawn2 = opaqueCount(frame2);
assert.notDeepEqual(frame2, frame1);
assert.ok(drawn2 > drawn1 * 1.15, "放大后图形应占据更大面积: " + drawn1 + " -> " + drawn2);
console.log("5. pinch 放大后不透明像素:", drawn1, "->", drawn2);

// 普通滚轮：放大后可以平移视图
req = canvasFrame(W, H, SCALE, [{ type: "wheel", dx: 60, dy: 30 }], "rgbaFile");
res = await waitFor((m) => m.id === req.id);
assert.ok(!res.error, JSON.stringify(res.error));
const frame3 = fs.readFileSync(req.file);
assert.notDeepEqual(frame3, frame2);
console.log("6. wheel 平移后画面发生变化");

// rgbaBase64 兼容路径
req = canvasFrame(200, 150, 1, [], "rgbaBase64");
res = await waitFor((m) => m.id === req.id);
assert.ok(!res.error, JSON.stringify(res.error));
assert.equal(Buffer.from(res.result.data, "base64").length, 200 * 150 * 4);
console.log("7. rgbaBase64 帧应答正常");

// 源文档修改：通过 redrawCanvas 通知请求重绘，不重新挂载节点（保留缩放）
send("winc/documentChanged", { document: 3, revision: 2, modified: true, baseRevision: 1, changes: [{ start: { line: 2, column: 1 }, end: { line: 2, column: 20 }, text: "Carol -> Dave : 你好" }] });
const redraw = await waitFor((m) => m.method === "winc/redrawCanvas");
assert.equal(redraw.params.id, "diagram");
assert.equal(redraw.params.page, "preview");
assert.equal(redraw.params.tab, 7);
req = canvasFrame(W, H, SCALE, [], "rgbaFile");
res = await waitFor((m) => m.id === req.id);
assert.ok(!res.error, JSON.stringify(res.error));
const frame4 = fs.readFileSync(req.file);
assert.notDeepEqual(frame4, frame3);
console.log("8. 修改文档后 redrawCanvas 重绘新内容");

// 暗色主题：帧仍然透明（由 winc 页面底色决定背景）
send("winc/appearanceChanged", { dark: true, colors: { background: "#1a1b26ff" }, font: {} });
await sleep(150);
req = canvasFrame(W, H, SCALE, [], "rgbaFile");
res = await waitFor((m) => m.id === req.id);
assert.ok(!res.error, JSON.stringify(res.error));
const darkFrame = fs.readFileSync(req.file);
assert.deepEqual(pixelAt(darkFrame, W, 2, 2), [0, 0, 0, 0]);
console.log("9. 暗色主题下帧仍为透明底");

// 点击导出按钮：用 down/up 事件模拟点击；插件应答画布帧后发 winc/showInput 询问路径
const clickEvents = [
  { type: "down", button: "left", x: btn.x + btn.w / 2, y: btn.y + btn.h / 2, clicks: 1 },
  { type: "up", button: "left", x: btn.x + btn.w / 2, y: btn.y + btn.h / 2, clicks: 1 },
];
req = canvasFrame(W, H, SCALE, clickEvents, "rgbaFile");
res = await waitFor((m) => m.id === req.id);
assert.ok(!res.error, JSON.stringify(res.error));
const ask1 = await waitFor(isShowInput);
assert.equal(typeof ask1.id, "number");
assert.equal(ask1.params.title, "导出 PlantUML 图片");
assert.equal(ask1.params.value, path.join(path.dirname(file), "proto-test.png"));
assert.ok(typeof ask1.params.placeholder === "string" && ask1.params.placeholder.length > 0);
const pngPath = path.join(tmpDir, "export-out.png");
respond(ask1.id, { value: pngPath });
const note1 = await waitFor(isNotify);
assert.ok(!note1.params.level, JSON.stringify(note1));
assert.ok(note1.params.message.includes("已导出") && note1.params.message.includes(pngPath), note1.params.message);
assert.ok(fs.existsSync(pngPath));
const pngBuf = fs.readFileSync(pngPath);
assert.deepEqual([...pngBuf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
assert.equal(pngBuf.toString("ascii", 12, 16), "IHDR");
// 文档已修改为 Carol -> Dave，图表尺寸为 116×122，2 倍导出即 232×244
assert.equal(pngBuf.readUInt32BE(16), 232);
assert.equal(pngBuf.readUInt32BE(20), 244);
assert.equal(pngBuf[25], 6, "导出的 PNG 应为 RGBA（透明底）");
console.log("10. 点击导出按钮 -> showInput -> PNG 导出:", pngBuf.length, "字节，232×244");

// 取消导出：应答 value 为 null，不写文件也不提示成功
const cancelled = path.join(tmpDir, "cancelled.png");
req = canvasFrame(W, H, SCALE, clickEvents, "rgbaFile");
res = await waitFor((m) => m.id === req.id);
const ask2 = await waitFor(isShowInput);
respond(ask2.id, { value: null });
await sleep(400);
assert.ok(!fs.existsSync(cancelled));
assert.equal(inbox.filter(isNotify).length, 0, "取消导出不应产生通知");
console.log("11. 取消导出静默结束");

// 导出 SVG 矢量图：路径以 .svg 结尾
const svgPath = path.join(tmpDir, "export-out.svg");
req = canvasFrame(W, H, SCALE, clickEvents, "rgbaFile");
res = await waitFor((m) => m.id === req.id);
const ask3 = await waitFor(isShowInput);
respond(ask3.id, { value: svgPath });
const note3 = await waitFor(isNotify);
assert.ok(!note3.params.level, JSON.stringify(note3));
assert.ok(note3.params.message.includes("SVG"), note3.params.message);
const svgText = fs.readFileSync(svgPath, "utf8");
assert.ok(svgText.startsWith("<svg") && svgText.includes("</svg>"));
console.log("12. 点击导出按钮 -> 导出 SVG:", svgText.length, "字符");

// 空路径：给出错误提示
req = canvasFrame(W, H, SCALE, clickEvents, "rgbaFile");
res = await waitFor((m) => m.id === req.id);
const ask4 = await waitFor(isShowInput);
respond(ask4.id, { value: "   " });
const note4 = await waitFor(isNotify);
assert.equal(note4.params.level, "error");
assert.ok(note4.params.message.includes("请输入导出路径"), note4.params.message);
console.log("13. 空路径提示错误");

// 点击非按钮区域（图表空白处）不触发导出
req = canvasFrame(W, H, SCALE, [
  { type: "down", button: "left", x: 10, y: H / SCALE - 10, clicks: 1 },
  { type: "up", button: "left", x: 10, y: H / SCALE - 10, clicks: 1 },
], "rgbaFile");
res = await waitFor((m) => m.id === req.id);
assert.ok(!res.error, JSON.stringify(res.error));
await sleep(400);
assert.equal(inbox.filter(isShowInput).length, 0, "非按钮点击不应弹出导出路径输入框");
console.log("14. 非按钮区域点击不触发导出");

// 空内容退回文本节点，再恢复内容时重新挂载画布
send("winc/documentChanged", { document: 3, revision: 3, modified: true, text: "" });
const empty = await waitFor((m) => m.method === "winc/render");
assert.equal(empty.params.nodes[0].type, "text");
send("winc/documentChanged", { document: 3, revision: 4, modified: true, text: puml });
const again = await waitFor(renderCanvasNode);
assert.equal(again.params.nodes[0].type, "canvas");
console.log("15. 空内容显示提示，恢复后重新渲染 canvas");

// applyChanges：多条 changes 按顺序生效，每条的位置相对上一条的结果计算
const ch = (sl, sc, el, ec, text) => ({ start: { line: sl, column: sc }, end: { line: el, column: ec }, text });
// 第一条把 B 换成 XY（ABC -> AXYC），第二条的列 3..4 在上一步的结果里是 Y，换成 Z -> AXZC。
// 若都按原始文本计算，第二条会删掉 C 得到 ABZ。
assert.equal(applyChanges("ABC\n", [ch(1, 2, 1, 3, "XY"), ch(1, 3, 1, 4, "Z")]), "AXZC\n");
// 同一位置连续插入：aXb -> aXYb
assert.equal(applyChanges("ab", [ch(1, 2, 1, 2, "X"), ch(1, 3, 1, 3, "Y")]), "aXYb");
// 先删第一行，再删掉剩下的第一行（原文本的第一行已经不存在）
assert.equal(
  applyChanges("@startuml\n@enduml", [ch(1, 1, 2, 1, ""), ch(1, 1, 1, 9, "")]),
  "",
);
console.log("16. applyChanges 逐条按顺序应用");

// 导出不覆盖已有文件：提示并把不冲突的名字填回输入框
const existing = path.join(tmpDir, "already.png");
fs.writeFileSync(existing, "original-bytes");
req = canvasFrame(W, H, SCALE, clickEvents, "rgbaFile");
res = await waitFor((m) => m.id === req.id);
assert.ok(!res.error, JSON.stringify(res.error));
const ask5 = await waitFor(isShowInput);
respond(ask5.id, { value: existing });
const note5 = await waitFor(isNotify);
assert.equal(note5.params.level, "error", JSON.stringify(note5));
assert.ok(note5.params.message.includes("文件已存在"), note5.params.message);
const ask6 = await waitFor(isShowInput);
assert.equal(ask6.params.value, path.join(tmpDir, "already-1.png"));
respond(ask6.id, { value: ask6.params.value });
const note6 = await waitFor(isNotify);
assert.ok(!note6.params.level, JSON.stringify(note6));
assert.equal(fs.readFileSync(existing, "utf8"), "original-bytes", "已有文件不应被覆盖");
assert.ok(fs.existsSync(path.join(tmpDir, "already-1.png")));
console.log("17. 导出不覆盖已有文件，提示后导出到不冲突的名字");

// 本地引擎接管 globalThis.fetch 之后，PlantUML 服务器请求仍须可用
{
  const svgBody = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>';
  const server = http.createServer((rq, rs) => {
    rs.writeHead(200, { "Content-Type": "image/svg+xml" });
    rs.end(svgBody);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const { renderLocal, renderServer } = await import("../plugins/puml-preview/renderer.mjs");
  await renderLocal(puml); // 加载本地引擎（会替换 globalThis.fetch）
  const served = await renderServer("http://127.0.0.1:" + port + "/", puml, { timeoutMs: 5000 });
  assert.ok(served.includes("<svg"), served.slice(0, 120));
  server.close();
  console.log("18. 本地引擎加载后 PlantUML 服务器请求仍可用");
}

// 一次批量修改（多条 changes）按顺序应用：两条删除后文档为空，回到提示节点
const batchSource = "@startuml\n@enduml";
send("winc/documentChanged", { document: 3, revision: 5, modified: true, text: batchSource });
await waitFor((m) => m.method === "winc/redrawCanvas");
send("winc/documentChanged", {
  document: 3,
  revision: 6,
  modified: true,
  baseRevision: 5,
  changes: [ch(1, 1, 2, 1, ""), ch(1, 1, 1, 9, "")],
});
const cleared = await waitFor((m) => m.method === "winc/render");
assert.equal(cleared.params.nodes[0].type, "text");
console.log("19. 批量修改按顺序应用后文档为空");

send("winc/pageClosed", { page: "preview", tab: 7 });
send("winc/exit", {});
child.stdin.end();
await new Promise((res) => child.on("exit", res));
fs.rmSync(tmpDir, { recursive: true, force: true });
fs.rmSync(file, { force: true });
console.log("ALL OK");
