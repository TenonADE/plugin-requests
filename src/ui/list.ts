// 请求列表：一轮一行，从旧到新，点开看这一轮的每次请求。
import { speed, type Harness, type RequestRow, type TurnSource } from "../messages.ts";
import { h, icon } from "./dom.ts";
import { tags } from "./stats.ts";
import { clock, day, duration, harnessNames, minute, percent, plain, rate, t, tokens, toolNames, type TextKey } from "./text.ts";

export interface Group { key: string; rows: RequestRow[]; turn?: RequestRow["turn"] }

const SOURCES: Record<TurnSource, TextKey> = { taskDone: "taskDone", taskFailed: "taskFailed", receipt: "receipt", approval: "approval", event: "continued" };

/** 没有轮次的请求各自成一组。 */
export function groupsOf(rows: RequestRow[]) {
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const key = row.turn?.key ?? row.key;
    const group = groups.get(key);
    if (!group) groups.set(key, { key, rows: [row], turn: row.turn });
    else {
      group.rows.push(row);
      if (!group.turn?.title && row.turn?.title) group.turn = row.turn;
    }
  }
  return [...groups.values()];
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

export function titleOf({ action, model }: RequestRow) {
  if (!action) return model ?? t("unknownModel");
  return "tools" in action ? action.label ?? toolNames(action.tools) : plain(action.reply);
}

const input = (row: RequestRow) => (row.input ?? 0) + (row.cacheRead ?? 0) + (row.cacheWrite ?? 0);
/** 主线请求才占用对话的上下文。按整轮合计的不是某一次的大小。 */
const mainline = (rows: RequestRow[]) => rows.filter(row => !row.subagent && !row.compact);
const sized = (rows: RequestRow[]) => mainline(rows).filter(row => row.input !== undefined && (row.calls ?? 1) === 1);
/** 键的开头是原生会话的序号。 */
const source = (row: RequestRow) => row.key.split(":", 1)[0];

/** 换了原生会话的组，写明前后的上下文大小。有的 Agent 只报整轮合计，这时没有大小。 */
export function splitsOf(groups: Group[]) {
  const splits = new Map<string, { harness: Harness; same: boolean; sizes?: [number, number] }>();
  let last: RequestRow | undefined;
  let size: number | undefined;
  for (const { key, rows } of groups) {
    const main = mainline(rows);
    const first = main[0];
    if (!first) continue;
    const known = sized(rows);
    if (last && source(first) !== source(last)) {
      splits.set(key, { harness: first.harness, same: first.harness === last.harness,
        ...(size !== undefined && known.length > 0 && { sizes: [size, input(known[0]!)] }) });
      size = undefined;
    }
    last = main.at(-1);
    if (known.length) size = input(known.at(-1)!);
  }
  return splits;
}

/** 从第一次请求发出到最后一次回复结束。 */
function elapsed(rows: RequestRow[]) {
  if (rows.some(({ at, ms, state }) => at === undefined || ms === undefined && state !== "failed")) return;
  return Math.max(...rows.map(({ at, ms = 0 }) => at! + ms)) - Math.min(...rows.map(({ at }) => at!));
}

/** 收起时也要看到的异常和进行中。 */
function alerts(rows: RequestRow[]) {
  const missed = rows.filter(({ cacheMiss }) => cacheMiss).length;
  const failed = rows.filter(({ state }) => state === "failed").length;
  return [
    missed > 0 && h("span", { class: "tag miss" }, () => t("misses", missed)),
    failed > 0 && h("span", { class: "tag error" }, () => t("failures", failed)),
    rows.at(-1)!.state === "open" && h("span", { class: "tag running" }, () => t("stateOpen")),
  ].filter(tag => !!tag);
}

function headElement({ rows, turn }: Group, partial: boolean) {
  const { title, source } = turn!;
  const value = speed(rows);
  const total = partial ? undefined : elapsed(rows);
  const found = alerts(rows);
  const at = rows[0]!.at;
  const name = () => source ? [t(SOURCES[source]), title].filter(Boolean).join(t("colon")) : title ?? t("turn");
  return h("button", { class: source ? "group-head auto" : "group-head", type: "button", title: name }, icon("chevron"),
    h("span", { class: "group-title" }, name), h("span", { class: "took" }, total !== undefined && (() => duration(total))),
    (!source || partial || found.length > 0) && h("span", { class: "meta" }, h("span", {}, () => [
      ...(at === undefined ? [] : [minute(at)]), t(partial ? "loaded" : "count", rows.length), ...(value === undefined ? [] : [rate(value)]),
    ].join(" · ")), ...found));
}

function summary(rows: RequestRow[]) {
  const outputs = rows.flatMap(({ output }) => output ?? []);
  const main = sized(rows);
  const cached = main.filter(({ cacheRead }) => cacheRead !== undefined);
  const total = cached.reduce((sum, row) => sum + input(row), 0);
  const first = main[0], last = main.at(-1);
  const cell = (name: TextKey, value: string) => h("div", {}, h("span", {}, () => t(name)), h("b", {}, value));
  const cells = [
    outputs.length > 0 && cell("outputTokens", tokens(outputs.reduce((sum, output) => sum + output, 0))),
    total > 0 && cell("hitRate", percent(cached.reduce((sum, row) => sum + row.cacheRead!, 0) / total)),
    first && cell("context", first === last ? tokens(input(first)) : `${tokens(input(first))} → ${tokens(input(last!))}`),
  ].filter(cell => !!cell);
  return cells.length > 0 && h("div", { class: "summary" }, ...cells);
}

function rowElement(row: RequestRow, common: string | undefined) {
  const { action, model, ms, at } = row;
  const value = speed(row);
  const count = action && "tools" in action ? action.count ?? 1 : 1;
  const title = () => titleOf(row);
  return h("button", { class: "row", type: "button", title: () => `${at === undefined ? "" : clock(at) + "  "}${title()}` },
    h("span", { class: "what" }, ...tags(row), h("span", { class: "label" }, () => (action && "reply" in action ? t("reply") + t("colon") : "") + title()),
      count > 1 && h("span", { class: "more" }, () => t("steps", count)),
      action && model && model !== common && h("span", { class: "more model" }, model)),
    h("span", { class: "rate" }, value !== undefined && String(value < 10 ? Math.round(value * 10) / 10 : Math.round(value))),
    h("span", { class: "took" }, ms !== undefined && (() => duration(ms))));
}

export class RequestList {
  readonly element = h("div", { class: "list", role: "region", "aria-label": () => t("requests") });
  private readonly rows = new Map<string, HTMLElement>();
  private readonly heads = new Map<string, HTMLElement>();
  /** 请求所在的轮次。 */
  private readonly owners = new Map<string, string>();
  private readonly opened = new Set<string>();
  /** 最近一次自动展开的轮次。 */
  private latest?: string;
  /** 停在最下面，跟着新内容走。打开时就是。 */
  private follow = true;
  private height = 0;
  private readonly choose: (key: string) => void;
  private selected?: string;

  constructor(choose: (key: string) => void) {
    this.choose = choose;
    this.element.addEventListener("scroll", () => this.settle());
    // 底栏出现、窗口变矮或刚显示出来时，仍贴着最下面。
    new ResizeObserver(() => {
      this.height = this.element.clientHeight;
      if (this.follow) this.element.scrollTop = this.element.scrollHeight;
    }).observe(this.element);
    this.element.addEventListener("keydown", event => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const all = [...this.element.querySelectorAll<HTMLElement>(".group-head, .row")].filter(each => each.offsetParent);
      const next = all[all.indexOf(document.activeElement as HTMLElement) + (event.key === "ArrowDown" ? 1 : -1)];
      if (!next) return;
      event.preventDefault();
      next.focus();
    });
  }

  private settle() {
    const { scrollTop, clientHeight, scrollHeight } = this.element;
    // 没显示出来，或高度刚变、还没重新贴底时，都不算用户离开。
    if (clientHeight && clientHeight === this.height) this.follow = scrollTop + clientHeight >= scrollHeight - 8;
  }

  /** before 接在列表前面。more 表示还有更早的请求没加载。 */
  render(requests: RequestRow[], more: boolean, ...before: Node[]) {
    const { element, rows, heads, owners, opened, follow } = this;
    const groups = groupsOf(requests);
    const newest = groups.at(-1)?.key;
    // 停在最下面时跟着新内容走，否则正在看的那一行留在原处。
    const top = element.getBoundingClientRect().top;
    const entries = [...heads, ...rows];
    // 更早的请求会插在轮次标题和已有的行之间，先认行，没有展开的再认标题。
    const anchor = follow ? undefined : [...rows, ...heads].map(([key, each]) => ({ key, box: each.getBoundingClientRect() }))
      .find(({ box }) => box.height && box.bottom > top && box.top < top + element.clientHeight);
    // 面板没有焦点时不能抢走别处的。
    const focused = document.hasFocus() ? entries.find(([, each]) => each === document.activeElement)?.[0] : undefined;
    if (newest !== this.latest) {
      if (follow && this.latest && this.latest !== owners.get(this.selected ?? "")) opened.delete(this.latest);
      if (newest) opened.add(newest);
      this.latest = newest;
    }
    rows.clear();
    heads.clear();
    owners.clear();
    const list = h("div");
    const dates = () => {
      let date = "";
      return ({ at }: RequestRow) => {
        const next = at === undefined ? date : new Date(at).toDateString();
        if (next === date) return [];
        date = next;
        return [h("div", { class: "date" }, () => day(at!))];
      };
    };
    const dated = dates();
    const splits = splitsOf(groups);
    for (const group of groups) {
      list.append(...dated(group.rows[0]!));
      const split = splits.get(group.key);
      if (split) {
        const { harness, same, sizes } = split;
        list.append(h("div", { class: "split" }, () => (same ? t("tidied") : t("switched", harnessNames[harness])) + (sizes ? ` · ${sizes.map(tokens).join(" → ")}` : "")));
      }
      const common = commonModel(group.rows);
      const body = h("div", { class: "group-body" });
      // 跨过零点的一轮在里面另写日期，收起时不影响下一轮。
      const within = dates();
      within(group.rows[0]!);
      if (group.turn) {
        const head = headElement(group, more && group.rows.includes(requests[0]!));
        head.addEventListener("click", () => {
          if (!opened.delete(group.key)) opened.add(group.key);
          this.fold(group.key);
          this.settle();
        });
        heads.set(group.key, head);
        const total = summary(group.rows);
        const timed = group.rows.some(row => speed(row) !== undefined);
        body.classList.toggle("untimed", !timed);
        body.append(...(total ? [total] : []), h("div", { class: "columns", "aria-hidden": "true" }, h("span", {}, () => t("request")),
          h("span", {}, timed && (() => t("speedUnit"))), h("span", {}, () => t("took"))));
        list.append(head);
      }
      for (const row of group.rows) {
        const button = rowElement(row, common);
        button.addEventListener("click", () => this.choose(row.key));
        rows.set(row.key, button);
        owners.set(row.key, group.key);
        body.append(...within(row), button);
      }
      list.append(body);
      if (group.turn) this.fold(group.key, body);
    }
    element.replaceChildren(...before, ...(requests.length ? [list] : []));
    this.select(this.selected);
    const kept = anchor && (rows.get(anchor.key) ?? heads.get(anchor.key));
    if (kept) element.scrollTop += kept.getBoundingClientRect().top - anchor.box.top;
    else if (follow) element.scrollTop = element.scrollHeight;
    if (focused) (heads.get(focused) ?? rows.get(focused))?.focus({ preventScroll: true });
  }

  private fold(key: string, body = this.heads.get(key)!.nextElementSibling as HTMLElement) {
    const open = this.opened.has(key);
    this.heads.get(key)!.setAttribute("aria-expanded", String(open));
    body.hidden = !open;
  }

  select(key: string | undefined) {
    this.selected = key;
    const owner = this.owners.get(key ?? "");
    if (owner && this.heads.has(owner) && !this.opened.has(owner)) {
      this.opened.add(owner);
      this.fold(owner);
    }
    for (const [other, row] of this.rows) row.setAttribute("aria-current", String(other === key));
  }

  reveal(block: ScrollLogicalPosition) {
    this.rows.get(this.selected ?? "")?.scrollIntoView({ block });
    // 刚显示出来时也以这次定位为准，不再贴底。
    this.height = this.element.clientHeight;
    this.settle();
  }

  focus() {
    (this.rows.get(this.selected ?? "") ?? this.heads.get(this.latest ?? ""))?.focus({ preventScroll: true });
  }
}
