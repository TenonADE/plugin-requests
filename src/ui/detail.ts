// 一次请求的内容：分段折叠，可以查找。也用来显示整份原始记录。
import type { RequestRow, Section, SectionPage } from "../messages.ts";
import { ask } from "./channel.ts";
import { h, icon } from "./dom.ts";
import { itemElement, type Load } from "./items.ts";
import { clock, count, day, duration, noteText, sectionName, t } from "./text.ts";

const note = (text: string | (() => string)) => h("p", { class: "section-note" }, text);
const link = (text: () => string, run: () => Promise<void>) => {
  const button = h("button", { class: "link", type: "button" }, text);
  button.addEventListener("click", () => {
    button.disabled = true;
    run().catch(() => { button.disabled = false; });
  });
  return button;
};

export function stats(row: RequestRow) {
  const values: [() => string, () => string][] = [];
  if (row.input !== undefined) values.push([() => t("input"), () => count(row.input!)]);
  if (row.cacheRead !== undefined) values.push([() => t("cacheRead"), () => count(row.cacheRead!)]);
  if (row.cacheWrite) values.push([() => t("cacheWrite"), () => count(row.cacheWrite!)]);
  if (row.output !== undefined) values.push([() => t("output"), () => count(row.output!)]);
  if (row.ms !== undefined) values.push([() => t("took"), () => (row.approximate ? t("about") : "") + duration(row.ms!)]);
  return h("dl", { class: "stats" }, ...values.map(([name, value]) => h("div", {}, h("dt", {}, name), h("dd", {}, value))),
    row.input === undefined && h("div", {}, h("dt", {}, () => t("noTokens"))),
    row.calls !== undefined && h("div", {}, h("dt", {}, () => `${row.calls} ${t("calls")}`)));
}

const text = (key: string, section: Section, index: number): Load => from => ask({ type: "text", key, section, index, from }, "text");

function sectionElement(key: string, first: SectionPage, opened: Set<Section>) {
  const { name, notes, total } = first;
  const absent = !total && notes.includes("absent");
  const head = h("button", { class: "section-head", type: "button", "aria-expanded": absent ? undefined : String(opened.has(name)), disabled: absent ? "" : undefined },
    absent ? h("span", { class: "indent" }) : icon("chevron"), h("span", { class: "section-name" }, () => sectionName(name)),
    h("span", { class: "section-count" }, () => absent ? noteText("absent") : total ? count(total) : ""));
  const items = h("div", { class: "items" });
  const body = h("div", { class: "section-body", hidden: opened.has(name) ? undefined : "" });
  const render = (page: SectionPage) => page.items.map((item, index) => itemElement(item, text(key, name, page.from + index)));
  const load = async (from: number) => (await ask({ type: "items", key, section: name, from }, "items")).page;

  let filled = false;
  function fill() {
    filled = true;
    for (const each of notes) if (each !== "absent") body.append(note(() => noteText(each)));
    let start = first.from;
    let end = first.from + first.items.length;
    items.append(...render(first));
    const earlier = link(() => t("previous"), async () => {
      const size = Math.min(100, start);
      const page = await load(start - size);
      items.prepend(...render({ ...page, items: page.items.slice(0, size) }));
      start = page.from;
      earlier.disabled = false;
      earlier.hidden = !start;
    });
    const later = link(() => t("next"), async () => {
      const page = await load(end);
      items.append(...render(page));
      end += page.items.length;
      later.disabled = false;
      later.hidden = end >= total;
    });
    earlier.hidden = !start;
    later.hidden = end >= total;
    body.append(earlier, items, later);
  }
  if (opened.has(name)) fill();
  head.addEventListener("click", () => {
    body.hidden = !body.hidden;
    head.setAttribute("aria-expanded", String(!body.hidden));
    if (body.hidden) opened.delete(name);
    else opened.add(name);
    if (!filled) fill();
  });
  return h("section", { "data-section": name }, head, body);
}

export class Detail {
  readonly element = h("div", { class: "detail" });
  /** 切换请求时保持展开的段。 */
  private readonly opened = new Set<Section>(["output"]);
  private version = 0;

  clear() {
    this.version++;
    this.element.replaceChildren(h("div", { class: "note" }, () => t("pick")));
  }

  async show(row: RequestRow) {
    const version = ++this.version;
    let detail;
    try {
      detail = await ask({ type: "detail", key: row.key }, "detail");
    } catch (error) {
      if (version === this.version) this.element.replaceChildren(h("p", { class: "section-note" }, (error as Error).message));
      return;
    }
    if (version !== this.version) return;
    const sections = h("div", {}, ...detail.sections.map(section => sectionElement(row.key, section, this.opened)));
    const results = h("div", { class: "results", hidden: "" });
    const input = h("input", { type: "text", placeholder: () => t("search"), "aria-label": () => t("search"), spellcheck: "false" });
    const clear = h("button", { class: "button", type: "button", "aria-label": () => t("close"), hidden: "" }, icon("clear"));
    let timer = 0;
    let latest = 0;
    const search = async () => {
      const query = input.value.trim();
      const mine = ++latest;
      clear.hidden = !input.value;
      results.hidden = !query;
      sections.hidden = !!query;
      if (!query) return results.replaceChildren();
      results.replaceChildren(note(() => t("searching")));
      try {
        const { matches, more } = await ask({ type: "search", key: row.key, query }, "found");
        if (mine !== latest) return;
        results.replaceChildren(...matches.map(({ section, index, item, snippet }) =>
          h("div", { class: "match" }, h("div", { class: "match-section" }, () => sectionName(section)),
            itemElement(item, text(row.key, section, index), { query, snippet }))),
        ...(matches.length ? [] : [note(() => t("noMatches"))]), ...(more ? [note(() => t("moreMatches"))] : []));
      } catch (error) {
        if (mine === latest) results.replaceChildren(note((error as Error).message));
      }
    };
    input.addEventListener("input", () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => void search(), 250);
    });
    clear.addEventListener("click", () => { input.value = ""; void search(); input.focus(); });
    this.element.replaceChildren(stats(detail.row), h("div", { class: "search" }, icon("search"), input, clear), results, sections);
  }

  async raw(source: number, file: number) {
    const version = ++this.version;
    const items = h("div", { class: "items" });
    this.element.replaceChildren(items);
    let end = 0;
    const load = async () => {
      const page = await ask({ type: "lines", source, file, from: end }, "lines");
      if (version !== this.version) return;
      items.append(...page.items.map((item, index) => {
        const line = page.from + index;
        return itemElement({ ...item, name: `${line + 1} ${item.name ?? ""}` }, from => ask({ type: "line", source, file, line, from }, "text"));
      }));
      end += page.items.length;
      more.disabled = false;
      more.hidden = end >= page.total;
    };
    const more = link(() => t("next"), load);
    this.element.append(more);
    await load().catch(error => this.element.replaceChildren(note((error as Error).message)));
  }
}

export const title = (row: RequestRow) => h("div", { class: "title" }, h("span", { class: "name" }, () => row.model ?? t("unknownModel")),
  h("span", { class: "when" }, () => row.at === undefined ? t("noTime") : `${day(row.at)} ${clock(row.at)}`));
