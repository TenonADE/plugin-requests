// 回复里常见的 Markdown：标题、粗体、行内代码、链接和代码块。其他原样显示。
import { h } from "./dom.ts";

const INLINE = /\*\*(.+?)\*\*|`([^`\n]+)`|\[([^\]\n]+)\]\([^)\s]+\)/gu;

function inline(text: string) {
  const nodes: Node[] = [];
  let end = 0;
  for (const { 0: whole, 1: bold, 2: code, 3: link, index } of text.matchAll(INLINE)) {
    nodes.push(document.createTextNode(text.slice(end, index)));
    nodes.push(bold !== undefined ? h("strong", {}, ...inline(bold)) : code !== undefined ? h("code", {}, code) : document.createTextNode(link!));
    end = index + whole.length;
  }
  return [...nodes, document.createTextNode(text.slice(end))];
}

export function rich(text: string) {
  // 奇数段在代码块里。没写完的代码块一直到末尾。
  return text.split(/^```.*\n?/mu).flatMap((part, index) => {
    if (index % 2) return h("pre", {}, part.replace(/\n$/u, ""));
    return part.split(/^(#{1,6} .*)$/mu).flatMap((piece, at) => at % 2 ? h("strong", {}, ...inline(piece.replace(/^#+ /u, ""))) : inline(piece));
  });
}
