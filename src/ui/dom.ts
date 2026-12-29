// 建元素的小工具和图标。
type Text = string | (() => string);
type Child = Node | Text | false | undefined;

/** 用函数给出的文字。切换语言时原地重写，不重建元素，展开、查找和滚动位置都不变。 */
const texts = new WeakMap<Node, (() => void)[]>();

function live(node: Node, write: () => void) {
  write();
  texts.set(node, [...texts.get(node) ?? [], write]);
}

export function translate() {
  const walker = document.createTreeWalker(document.body);
  for (let node: Node | null = walker.currentNode; node; node = walker.nextNode()) texts.get(node)?.forEach(write => write());
}

function textNode(text: () => string) {
  const node = document.createTextNode("");
  live(node, () => { node.data = text(); });
  return node;
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attributes: Record<string, Text | undefined> = {}, ...children: Child[]) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (typeof value === "function") live(element, () => element.setAttribute(name, value()));
    else if (value !== undefined) element.setAttribute(name, value);
  }
  element.append(...children.filter(child => child !== undefined && child !== false).map(child => typeof child === "function" ? textNode(child) : child));
  return element;
}

const PATHS = {
  chevron: "M6 4l4 4-4 4",
  back: "M13 8H3.5M7.5 4l-4 4 4 4",
  left: "M9.5 4l-4 4 4 4",
  right: "M6.5 4l4 4-4 4",
  copy: "M5.5 5.5h7.5v7.5H5.5zM10.5 5.5V3H3v7.5h2.5",
  check: "M3.5 8.5l3 3 6-7",
  search: "M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM10.3 10.3L13.5 13.5",
  lines: "M3 4h10M3 8h10M3 12h6",
};

export function icon(name: keyof typeof PATHS) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("class", "icon icon-" + name);
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", PATHS[name]);
  svg.append(path);
  return svg;
}
