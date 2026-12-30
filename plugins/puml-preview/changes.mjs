// 增量修改的计算。
//
// winc 在 winc/documentChanged 中按顺序给出多条 changes，每条的位置（行号与列号，
// 都以 1 起算，列号按字符即码点计）指向「上一条修改应用之后」的文本，因此必须逐条
// 应用到上一步的结果上；若都按原始文本计算偏移，一次批量编辑（多光标、格式化、
// 粘贴多处）之后预览就会与源码不一致。

/** 把文本中 (line, column) 换算为 JS 字符串下标（以码元计）。 */
function offsetOf(text, line, column) {
  let lineStart = 0;
  for (let i = 0; i < line - 1; i++) {
    const nl = text.indexOf("\n", lineStart);
    if (nl < 0) return text.length;
    lineStart = nl + 1;
  }
  let offset = lineStart;
  let remaining = Math.max(0, column - 1);
  while (remaining > 0 && offset < text.length && text[offset] !== "\n") {
    const code = text.codePointAt(offset);
    offset += code > 0xffff ? 2 : 1;
    remaining--;
  }
  return Math.min(offset, text.length);
}

/** 依次应用 winc 发来的增量修改，每条的位置相对上一条的结果计算。 */
export function applyChanges(text, changes) {
  let out = String(text == null ? "" : text);
  for (const change of changes || []) {
    if (!change || !change.start || !change.end) continue;
    const start = offsetOf(out, change.start.line, change.start.column);
    const end = offsetOf(out, change.end.line, change.end.column);
    out = out.slice(0, start) + (change.text || "") + out.slice(Math.max(start, end));
  }
  return out;
}
