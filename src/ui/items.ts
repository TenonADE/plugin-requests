// 一段里的条目。默认折叠，展开时才读正文，长内容分段显示。
import type { ItemRow, Section, SectionPage } from "../messages.ts";
import { ask } from "./channel.ts";
import { h, icon } from "./dom.ts";
import { rich } from "./rich.ts";
import { kindName, t, toolName } from "./text.ts";

/** 从指定位置读一段正文。 */
export type Load = (from: number) => Promise<{ text: string; total: number }>;

/** 一次放进页面的字数，太多会让页面变慢。 */
const SHOWN = 20_000;
/** 回复先显示这么多字、这么多行，其余点开再看。 */
const EXCERPT = 600;
const EXCERPT_LINES = 12;

export const note = (text: string | (() => string)) => h("p", { class: "section-note" }, text);
export function link(text: () => string, run: () => Promise<void>) {
  const button = h("button", { class: "link", type: "button" }, text);
  button.addEventListener("click", () => {
    button.disabled = true;
    run().catch(() => {}).finally(() => { button.disabled = false; });
  });
  return button;
}

async function whole(load: Load) {
  let text = "";
  for (;;) {
    const part = await load(text.length);
    text += part.text;
    if (!part.text || text.length >= part.total) return text;
  }
}

export function copyButton(load: Load) {
  const button = h("button", { class: "button", type: "button", title: () => t("copy"), "aria-label": () => t("copy") }, icon("copy"));
  button.addEventListener("click", async () => {
    const text = whole(load);
    if (window.copyRequestText) await window.copyRequestText(text);
    else {
      // 先把 Promise 交给剪贴板，读取较慢时也不会失去这次点击的授权。
      const blob = text.then(value => new Blob([value], { type: "text/plain" }));
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
    }
    button.replaceChildren(icon("check"));
    setTimeout(() => button.replaceChildren(icon("copy")), 1200);
  });
  return button;
}

function highlight(target: HTMLElement, query: string) {
  if (!query) return;
  const node = target.firstChild;
  const at = node?.textContent?.toLowerCase().indexOf(query.toLowerCase()) ?? -1;
  if (!node || at < 0) return;
  const range = document.createRange();
  range.setStart(node, at);
  range.setEnd(node, at + query.length);
  const mark = h("mark");
  range.surroundContents(mark);
  mark.scrollIntoView({ block: "center" });
}

/** JSON 对象按字段列出，字符串里的换行照常换行。不是对象时返回 undefined。 */
function fieldsOf(text: string, label?: string) {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  // 说明已经写在标题里。
  return Object.entries(value).flatMap(([key, each]) => each === label ? [] :
    [h("div", { class: "field" }, key), h("pre", {}, typeof each === "string" ? each : JSON.stringify(each, null, 2))]);
}

/** 这几种的正文是 JSON，展开后按字段看。 */
const STRUCTURED: readonly string[] = ["call", "tool", "params"];

export function itemElement(item: ItemRow, load: Load, options: { query?: string; snippet?: string } = {}) {
  const { kind, name, label, preview, size } = item;
  const closed = kind === "missing" || kind === "image" || !size;
  const head = h("button", { class: "item-head", type: "button", "aria-expanded": closed ? undefined : "false", disabled: closed ? "" : undefined },
    closed ? h("span", { class: "indent" }) : icon("chevron"), h("span", { class: "kind kind-" + kind }, () => kindName(kind)),
    (label ?? name) !== undefined && h("span", { class: "item-name", title: name }, label ?? toolName(name!)),
    // 有名字的调用、结果和工具，开头那段 JSON 或输出看不出什么。
    h("span", { class: "preview" }, kind === "thinking" && !size ? () => t("noText")
      : options.snippet ?? (name && ["call", "result", "tool"].includes(kind) ? "" : preview)),
    size > 0 && kind !== "call" && h("span", { class: "size" }, () => t("chars", size)));
  const element = h("div", { class: "item" }, head);
  let body: HTMLElement | undefined;

  async function expand() {
    const text = h("pre", {}, t("loading"));
    const more = h("button", { class: "link", type: "button", hidden: "" }, () => t("more"));
    body = h("div", { class: "item-body" }, h("div", { class: "item-tools" }, copyButton(load)), text, more);
    element.append(body);
    if (STRUCTURED.includes(kind) && !options.query && size <= SHOWN) {
      const fields = await whole(load).then(text => fieldsOf(text, label), () => undefined);
      if (fields?.length) return text.replaceWith(...fields);
    }
    let loaded = "";
    let shown = 0;
    let total = 0;
    const show = async () => {
      if (loaded.length < shown + SHOWN && (!loaded || loaded.length < total)) {
        const part = await load(loaded.length);
        loaded += part.text;
        ({ total } = part);
      }
      let next = Math.min(loaded.length, shown + SHOWN);
      // 查找的内容在后面时一直显示到它为止。
      const at = options.query && !shown ? loaded.toLowerCase().indexOf(options.query.toLowerCase()) : -1;
      if (at >= next) next = Math.min(loaded.length, at + SHOWN);
      if (shown) text.append(loaded.slice(shown, next));
      else text.textContent = loaded.slice(0, next);
      if (!shown) highlight(text, options.query ?? "");
      shown = next;
      more.hidden = shown >= total;
    };
    more.addEventListener("click", () => void show());
    try {
      await show();
    } catch (error) {
      text.textContent = (error as Error).message;
    }
  }

  function toggle() {
    const open = head.getAttribute("aria-expanded") !== "true";
    head.setAttribute("aria-expanded", String(open));
    if (open && !body) void expand();
    else if (body) body.hidden = !open;
  }
  head.addEventListener("click", toggle);
  return element;
}

function excerpt(text: string) {
  const end = text.split("\n", EXCERPT_LINES).join("\n").length;
  return text.slice(0, Math.min(end, EXCERPT));
}

/** 直接显示正文的回复。ready 在开头读到后完成。 */
function replyElement(item: ItemRow, load: Load) {
  const text = h("div", { class: "reply-text" }, item.preview);
  const element = h("div", { class: "reply" }, copyButton(load), text);
  const ready = load(0).then(part => {
    let full = part.text;
    const short = excerpt(full);
    text.replaceChildren(...rich(short));
    if (short.length === part.total) return;
    const expand = h("button", { class: "link", type: "button", "aria-expanded": "false" }, () => t("expand", part.total));
    const collapse = h("button", { class: "link", type: "button", "aria-expanded": "true", hidden: "" }, () => t("collapse"));
    const toggle = async (open: boolean) => {
      if (open && full.length < part.total) full = await whole(load);
      text.replaceChildren(...rich(open ? full : short));
      expand.hidden = open;
      collapse.hidden = !open;
      (open ? collapse : expand).focus({ preventScroll: true });
      if (!open) element.scrollIntoView({ block: "nearest" });
    };
    expand.addEventListener("click", () => void toggle(true));
    collapse.addEventListener("click", () => void toggle(false));
    element.append(expand, collapse);
  }).catch(error => { text.textContent = (error as Error).message; });
  return { element, ready };
}

export const textLoad = (key: string, section: Section, index: number): Load => from => ask({ type: "text", key, section, index, from }, "text");

/** 从 floor 开始的条目，两头没读到的按页接着读。 */
export class Items {
  readonly element = h("div");
  /** 直接显示的正文都读到后完成。 */
  readonly ready: Promise<unknown>;
  private readonly key: string;
  private readonly section: Section;
  private readonly first: ItemRow[];
  private readonly later: HTMLButtonElement;
  private readonly list = h("div", { class: "items" });
  private readonly loads: Promise<unknown>[] = [];
  private end: number;
  private total: number;

  constructor(key: string, { name, from, items, total }: SectionPage, floor = 0) {
    this.key = key;
    this.section = name;
    this.first = items;
    this.end = from + items.length;
    this.total = total;
    let start = from;
    const earlier = link(() => t("previous"), async () => {
      const size = Math.min(100, start - floor);
      const page = await this.load(start - size);
      this.list.prepend(...this.render(page.from, page.items.slice(0, size)));
      start = page.from;
      earlier.hidden = start <= floor;
    });
    this.later = link(() => t("next"), async () => this.append((await this.load(this.end)).items));
    earlier.hidden = start <= floor;
    this.later.hidden = this.end >= total;
    this.list.append(...this.render(from, items));
    this.element.append(earlier, this.list, this.later);
    this.ready = Promise.all(this.loads);
  }

  private async load(from: number) {
    return (await ask({ type: "items", key: this.key, section: this.section, from }, "items")).page;
  }

  private render(from: number, items: ItemRow[]) {
    const { key, section, loads } = this;
    return items.flatMap((item, index) => {
      const load = textLoad(key, section, from + index);
      if (section === "output" && item.kind === "thinking" && !item.size) return [];
      if (section !== "output" || item.kind !== "assistant" || !item.size) return itemElement(item, load);
      const { element, ready } = replyElement(item, load);
      loads.push(ready);
      return element;
    });
  }

  private append(items: ItemRow[]) {
    this.list.append(...this.render(this.end, items));
    this.end += items.length;
    this.later.hidden = this.end >= this.total;
  }

  /** 进行中的请求只会往后加。接上新条目，已经显示的不动。前面的内容变了返回 false。 */
  grow({ from, items, total }: SectionPage) {
    if (JSON.stringify(items.slice(0, this.first.length)) !== JSON.stringify(this.first)) return false;
    this.total = total;
    this.append(items.slice(Math.max(0, this.end - from)));
    return true;
  }
}
