// 请求列表：按轮次分组，最新的在最上面。
import { speed, type RequestRow } from "../messages.ts";
import { h } from "./dom.ts";
import { tags } from "./stats.ts";
import { clock, day, duration, harnessNames, names, rate, t, tokens } from "./text.ts";

function groupsOf(rows: RequestRow[]) {
  const turns = new Map<string, RequestRow[]>();
  const groups: RequestRow[][] = [];
  for (const row of rows.slice().reverse()) {
    const group = row.turn && turns.get(row.turn.key);
    if (group) group.push(row);
    else {
      groups.push([row]);
      if (row.turn) turns.set(row.turn.key, groups[groups.length - 1]!);
    }
  }
  return groups;
}

/** 组内多数请求用的模型，不用逐行写出。 */
function commonModel(group: RequestRow[]) {
  const counts = new Map<string | undefined, number>();
  for (const { model } of group) {
    const count = (counts.get(model) ?? 0) + 1;
    if (count * 2 > group.length) return model;
    counts.set(model, count);
  }
}

function headElement(group: RequestRow[], title: string | undefined, partial: boolean) {
  const outputs = group.flatMap(({ output }) => output ?? []);
  const value = speed(group);
  return h("div", { class: "group-head" }, h("div", { class: "group-title", title }, title ?? (() => t("turn"))),
    h("div", { class: "group-stats" }, () => [
      t(partial ? "loaded" : "count", group.length),
      ...(outputs.length ? [t("output", tokens(outputs.reduce((sum, output) => sum + output, 0)))] : []),
      ...(value === undefined ? [] : [rate(value)]),
    ].join(" · ")));
}

function rowElement(row: RequestRow, common: string | undefined) {
  const { action, model, ms, at } = row;
  const value = speed(row);
  const what = action && ("tools" in action ? () => t("called", names(action.tools)) : action.reply);
  return h("button", { class: "row", type: "button", role: "option" },
    h("span", { class: "what" }, what ?? model ?? harnessNames[row.harness]),
    h("span", { class: "rate" }, value !== undefined && (() => rate(value))),
    h("span", { class: "meta" }, h("span", { class: "time" }, at === undefined ? "–" : () => clock(at)), ...tags(row),
      what && model && model !== common && h("span", { class: "model" }, model)),
    h("span", { class: "took" }, ms !== undefined && (() => duration(ms))));
}

export class RequestList {
  readonly element = h("div", { class: "list" });
  private readonly rows = new Map<string, HTMLElement>();
  private readonly choose: (key: string) => void;
  private selected?: string;

  constructor(choose: (key: string) => void) {
    this.choose = choose;
    this.element.addEventListener("keydown", event => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const all = [...this.rows.values()];
      const next = all[all.indexOf(document.activeElement as HTMLElement) + (event.key === "ArrowDown" ? 1 : -1)];
      if (!next) return;
      event.preventDefault();
      next.focus();
    });
  }

  /** after 接在列表后面。more 表示还有更早的请求没加载。 */
  render(requests: RequestRow[], more: boolean, ...after: Node[]) {
    const { element, rows } = this;
    // 上面多出新请求时，正在看的那一行留在原处。
    const top = element.getBoundingClientRect().top;
    const anchor = element.scrollTop ? [...rows].find(([, row]) => row.getBoundingClientRect().bottom > top) : undefined;
    const offset = anchor?.[1].getBoundingClientRect().top ?? 0;
    // 面板没有焦点时不能抢走别处的。
    const focused = document.hasFocus() ? [...rows].find(([, row]) => row === document.activeElement)?.[0] : undefined;
    rows.clear();
    const list = h("div", { role: "listbox", "aria-label": () => t("requests") });
    let date = "";
    const dated = ({ at }: RequestRow) => {
      const next = at === undefined ? date : new Date(at).toDateString();
      if (next === date) return [];
      date = next;
      return [h("div", { class: "date", role: "presentation" }, () => day(at!))];
    };
    for (const group of groupsOf(requests)) {
      list.append(...dated(group[0]!));
      const titled = !!group[0]!.turn;
      const title = group.find(({ turn }) => turn?.title)?.turn?.title;
      const box = h("div", titled ? { class: "group", role: "group", "aria-label": title ?? (() => t("turn")) } : { class: "single" },
        titled && headElement(group, title, more && group.includes(requests[0]!)));
      const common = commonModel(group);
      for (const row of group) {
        const button = rowElement(row, common);
        button.addEventListener("click", () => this.choose(row.key));
        rows.set(row.key, button);
        box.append(...dated(row), button);
      }
      list.append(box);
    }
    element.replaceChildren(...(requests.length ? [list] : []), ...after);
    this.select(this.selected);
    const kept = anchor && rows.get(anchor[0]);
    if (kept) element.scrollTop += kept.getBoundingClientRect().top - offset;
    if (focused) rows.get(focused)?.focus({ preventScroll: true });
  }

  /** 选中的一行可以用 Tab 走到，其他行用上下键。 */
  select(key: string | undefined) {
    this.selected = key;
    const stop = key !== undefined && this.rows.has(key) ? key : this.rows.keys().next().value;
    for (const [other, row] of this.rows) {
      row.setAttribute("aria-selected", String(other === key));
      row.tabIndex = other === stop ? 0 : -1;
    }
  }

  reveal(block: ScrollLogicalPosition) {
    this.rows.get(this.selected ?? "")?.scrollIntoView({ block });
  }

  focus() {
    [...this.rows.values()].find(row => row.tabIndex === 0)?.focus({ preventScroll: true });
  }
}
