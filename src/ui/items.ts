// 折叠的条目。展开时才读正文，长内容分段显示。
import type { ItemRow } from "../messages.ts";
import { h, icon } from "./dom.ts";
import { count, kindName, t } from "./text.ts";

/** 从指定位置读一段正文。 */
export type Load = (from: number) => Promise<{ text: string; total: number }>;

/** 一次放进页面的字数，太多会让页面变慢。 */
const SHOWN = 20_000;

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
    // 先把 Promise 交给剪贴板，读取较慢时也不会失去这次点击的授权。
    const blob = whole(load).then(text => new Blob([text], { type: "text/plain" }));
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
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

export function itemElement(item: ItemRow, load: Load, options: { query?: string; open?: boolean; snippet?: string } = {}) {
  const { kind, name, preview, size } = item;
  const closed = kind === "missing" || kind === "image" || !size;
  const head = h("button", { class: "item-head", type: "button", "aria-expanded": closed ? undefined : "false", disabled: closed ? "" : undefined, title: size ? () => `${count(size)} ${t("chars")}` : undefined },
    closed ? h("span", { class: "indent" }) : icon("chevron"), h("span", { class: "kind kind-" + kind }, () => kindName(kind)),
    name && h("span", { class: "item-name" }, name), h("span", { class: "preview" }, options.snippet ?? preview),
    size > 0 && h("span", { class: "size" }, count(size)));
  const element = h("div", { class: "item" }, head);
  let body: HTMLElement | undefined;

  async function expand() {
    const text = h("pre", {}, t("loading"));
    const more = h("button", { class: "link", type: "button", hidden: "" }, () => t("more"));
    body = h("div", { class: "item-body" }, h("div", { class: "item-tools" }, copyButton(load)), text, more);
    element.append(body);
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
  if (options.open && !closed) toggle();
  return element;
}
