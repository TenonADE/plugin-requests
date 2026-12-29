// 一次请求的内容。“这次请求”看数字、回复和新增内容，“完整内容”逐段看发送的全部，手机没有后者。也用来显示整份原始记录。
import { addedFrom, type Added, type Reply, type Section, type SectionPage } from "../messages.ts";
import { ask } from "./channel.ts";
import { h, icon } from "./dom.ts";
import { itemElement, Items, link, note, textLoad } from "./items.ts";
import { stats, tags } from "./stats.ts";
import { comparison, noteText, sectionName, t } from "./text.ts";

type Content = Extract<Reply, { type: "detail" }>;
type Tab = "request" | "full";
/** 详情里独立更新的一块。grow 能接上新内容时返回 true，否则整块重建。 */
interface Block { element: HTMLElement; ready?: Promise<unknown>; grow?(content: Content): boolean }

const REQUEST = ["history", "system", "tools", "params"] as const;
const page = ({ sections }: Content, name: Section) => sections.find(section => section.name === name)!;
const countText = (total: number) => h("span", { class: "section-count" }, () => t("items", total));

async function addedContent(key: string, added: Added, history: SectionPage) {
  const from = addedFrom(added);
  if (from === undefined) return [note(() => comparison(added.status as "compacted" | "mismatch"))];
  if (from >= history.total) return [note(() => t("nothingAdded"))];
  // history 的首页从末尾取，新增内容可能从更早的地方开始。
  const first = from >= history.from ? { ...history, from, items: history.items.slice(from - history.from) }
    : (await ask({ type: "items", key, section: "history", from }, "items")).page;
  return [...(history.notes.includes("inferred") ? [note(() => t("addedInferred"))] : []), new Items(key, first, from).element];
}

export class Detail {
  readonly element = h("div", { class: "detail" });
  readonly find = h("button", { class: "button", type: "button", title: () => t("find"), "aria-label": () => t("find"), "aria-expanded": "false" }, icon("search"));
  readonly search = h("div", { class: "search", hidden: "" });
  private readonly body = h("div", { class: "content" });
  private readonly results = h("div", { class: "content", hidden: "" });
  private readonly query = h("input", { type: "text", placeholder: () => t("search"), "aria-label": () => t("search"), spellcheck: "false" });
  /** 切换请求时保持展开的段。 */
  private readonly opened = new Set<Section>();
  private tab: Tab = "request";
  private readonly blocks = new Map<string, Block & { data: string }>();
  private key?: string;
  private version = 0;
  private searches = 0;
  /** 查找前看到的位置。 */
  private position = 0;

  constructor() {
    this.element.append(this.results, this.body);
    this.search.append(this.query);
    this.find.addEventListener("click", () => this.toggleSearch(!!this.search.hidden));
    this.search.addEventListener("keydown", event => {
      if (event.key !== "Escape") return;
      this.toggleSearch(false);
      this.find.focus();
    });
    let timer = 0;
    this.query.addEventListener("input", () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => void this.runSearch(), 250);
    });
  }

  toggleSearch(open: boolean) {
    this.search.hidden = !open;
    this.find.setAttribute("aria-expanded", String(open));
    if (open) this.query.focus();
    else {
      this.query.value = "";
      void this.runSearch();
    }
  }

  private async runSearch() {
    const { key, results, body } = this;
    const query = this.query.value.trim();
    const mine = ++this.searches;
    if (results.hidden) this.position = this.element.scrollTop;
    const closing = !query && !results.hidden;
    results.hidden = !query;
    body.hidden = !!query;
    if (closing) this.element.scrollTop = this.position;
    if (!query || !key) return results.replaceChildren();
    results.replaceChildren(note(() => t("searching")));
    try {
      const { matches, more } = await ask({ type: "search", key, query }, "found");
      if (mine !== this.searches) return;
      results.replaceChildren(...matches.map(({ section, index, item, snippet }) =>
        h("div", { class: "match" }, h("div", { class: "match-section" }, () => sectionName(section)),
          itemElement(item, textLoad(key, section, index), { query, snippet }))),
      ...(matches.length ? [] : [note(() => t("noMatches"))]), ...(more ? [note(() => t("moreMatches"))] : []));
    } catch (error) {
      if (mine === this.searches) results.replaceChildren(note((error as Error).message));
    }
  }

  /** 换成一段说明或别的内容。 */
  message(...content: Node[]) {
    this.version++;
    this.key = undefined;
    this.blocks.clear();
    this.toggleSearch(false);
    this.body.replaceChildren(...content);
    this.element.scrollTop = 0;
  }

  /** 显示一次请求。正在看的就是它时只更新有变化的部分，看到的位置不动。 */
  async show(key: string) {
    const version = ++this.version;
    let content;
    try {
      content = await ask({ type: "detail", key, ...(window.briefRequests && { brief: true }) }, "detail");
    } catch (error) {
      if (version === this.version && key !== this.key) this.message(note((error as Error).message));
      return;
    }
    if (version !== this.version) return;
    const parts = this.parts(content);
    if (key === this.key) {
      for (const [name, value, make] of parts) {
        const old = this.blocks.get(name)!;
        const data = JSON.stringify(value);
        if (old.data === data) continue;
        if (old.grow?.(content)) old.data = data;
        else {
          const block = make();
          old.element.replaceWith(block.element);
          this.blocks.set(name, { ...block, data });
        }
      }
      return;
    }
    const blocks = parts.map(([name, value, make]) => [name, { ...make(), data: JSON.stringify(value) }] as const);
    // 等直接显示的正文读到再换上，翻看时不闪动。
    await Promise.all(blocks.map(([, { ready }]) => ready));
    if (version !== this.version) return;
    this.key = key;
    this.blocks.clear();
    for (const [name, block] of blocks) this.blocks.set(name, block);
    this.body.replaceChildren(...this.pages(Object.fromEntries(blocks.map(([name, { element }]) => [name, element]))));
    this.element.scrollTop = this.position = 0;
    if (this.query.value.trim()) void this.runSearch();
  }

  /** 从上到下的各块：名字、决定要不要更新的数据、建法。 */
  private parts(content: Content): [string, unknown, () => Block][] {
    const { row, added, changes } = content;
    const history = page(content, "history");
    return [
      ["tags", row, () => ({ element: h("div", { class: "tags" }, ...tags(row)) })],
      ["stats", row, () => ({ element: stats(row) })],
      ["output", [row.state, page(content, "output")], () => output(content)],
      ["added", [added, history], () => addedBlock(row.key, added, history)],
      ...(window.briefRequests ? [] : [
        ...REQUEST.map((name): [string, unknown, () => Block] =>
          [name, [name !== "history" && changes[name], page(content, name)], () => ({ element: this.sent(name, content) })]),
        ["raw", page(content, "raw"), () => this.records(content)] satisfies [string, unknown, () => Block],
      ]),
    ];
  }

  /** 两个页签。切换请求时停在同一个页签。 */
  private pages(blocks: Record<string, HTMLElement>) {
    if (window.briefRequests) return Object.values(blocks);
    const { tags, stats, output, added, ...full } = blocks;
    const pages: Record<Tab, HTMLElement> = { request: h("div", {}, tags, stats, output, added), full: h("div", {}, ...Object.values(full)) };
    const names: Record<Tab, () => string> = { request: () => t("thisRequest"), full: () => t("full") };
    const tabs = Object.keys(pages) as Tab[];
    const buttons = tabs.map(tab => h("button", { class: "tab", type: "button", "data-tab": tab }, names[tab]));
    const apply = () => tabs.forEach((tab, index) => {
      pages[tab].hidden = tab !== this.tab;
      buttons[index]!.setAttribute("aria-pressed", String(tab === this.tab));
    });
    buttons.forEach((button, index) => button.addEventListener("click", () => {
      this.tab = tabs[index]!;
      apply();
      this.element.scrollTop = 0;
    }));
    apply();
    return [h("div", { class: "tabs" }, ...buttons), ...Object.values(pages)];
  }

  private fold(name: Section, title: () => string, aside: Node[], fill: () => Node[]) {
    const { opened } = this;
    const body = h("div", { class: "fold-body" });
    const head = h("button", { class: "fold-head", type: "button" }, icon("chevron"), h("span", { class: "fold-name" }, title), ...aside);
    let filled = false;
    const apply = () => {
      const open = opened.has(name);
      head.setAttribute("aria-expanded", String(open));
      body.hidden = !open;
      if (open && !filled) body.append(...fill());
      filled ||= open;
    };
    head.addEventListener("click", () => {
      if (!opened.delete(name)) opened.add(name);
      apply();
    });
    apply();
    return h("section", { "data-section": name }, h("h3", {}, head), body);
  }

  private sent(name: (typeof REQUEST)[number], { row: { key }, changes, sections }: Content) {
    const first = sections.find(section => section.name === name)!;
    const title = () => sectionName(name);
    if (!first.total && first.notes.includes("absent")) {
      return h("section", { "data-section": name }, h("h3", { class: "absent" }, h("span", { class: "fold-name" }, title), h("span", {}, () => noteText("absent"))));
    }
    const changed = name !== "history" && changes[name] === "changed" && h("span", { class: "tag" }, () => t("changed"));
    return this.fold(name, title, [countText(first.total), ...(changed ? [changed] : [])],
      () => [...first.notes.map(each => note(() => noteText(each))), new Items(key, first).element]);
  }

  private records(content: Content): Block {
    let latest = page(content, "raw");
    let count = countText(latest.total);
    let items: Items | undefined;
    const element = this.fold("raw", () => sectionName("raw"), [count], () => [(items = new Items(content.row.key, latest)).element]);
    return { element, grow(content) {
      latest = page(content, "raw");
      if (items && !items.grow(latest)) return false;
      const old = count;
      old.replaceWith(count = countText(latest.total));
      return true;
    } };
  }

  async raw(source: number, file: number) {
    const items = h("div", { class: "items" });
    let end = 0;
    const more = link(() => t("next"), async () => {
      const page = await ask({ type: "lines", source, file, from: end }, "lines");
      items.append(...page.items.map((item, index) => {
        const line = page.from + index;
        return itemElement({ ...item, name: `${line + 1} ${item.name ?? ""}` }, from => ask({ type: "line", source, file, line, from }, "text"));
      }));
      end += page.items.length;
      more.hidden = end >= page.total;
    });
    this.message(items, more);
    more.click();
  }
}

function output(content: Content): Block {
  const items = new Items(content.row.key, page(content, "output"));
  const notes = h("div");
  const explain = ({ row, sections }: Content) => {
    const { notes: found, items: shown } = sections.find(({ name }) => name === "output")!;
    const hidden = shown.some(({ kind, size }) => kind === "thinking" && !size);
    const all = new Set([...found, ...(hidden ? ["encrypted" as const] : [])]);
    notes.replaceChildren(...[...all].map(each => note(() => each === "noReply" && row.state === "open" ? t("stateOpen") : noteText(each))));
  };
  explain(content);
  return {
    element: h("section", { "data-section": "output" }, h("h3", {}, () => sectionName("output")), items.element, notes), ready: items.ready,
    grow(content) {
      if (!items.grow(page(content, "output"))) return false;
      explain(content);
      return true;
    },
  };
}

function addedBlock(key: string, added: Added, history: SectionPage): Block {
  const from = addedFrom(added);
  const element = h("section", { "data-section": "added" }, h("h3", {}, () => t("added"), from !== undefined && countText(history.total - from)));
  return { element, ready: addedContent(key, added, history).then(content => element.append(...content), error => element.append(note((error as Error).message))) };
}
