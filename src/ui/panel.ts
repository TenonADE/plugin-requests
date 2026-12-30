// 面板入口：请求列表和所选请求的内容，窄时一次显示一页。
import type {} from "@tenonade/protocol/panel";
import type { RequestRow, ToPage } from "../messages.ts";
import { ask, receive, send } from "./channel.ts";
import { Detail } from "./detail.ts";
import { h, icon, translate } from "./dom.ts";
import { groupsOf, RequestList, titleOf } from "./list.ts";
import { clock, day, harnessNames, minute, t, type TextKey } from "./text.ts";

type List = Extract<ToPage, { type: "list" }>;

const panel = window.tenonPanel;
const PAGE = 100;
const list = new RequestList(select);
const foot = h("div", { class: "foot" });
const heading = h("div", { class: "heading" });
const button = (name: "back" | "left" | "right", label: TextKey) =>
  h("button", { class: `button ${name}`, type: "button", title: () => t(label), "aria-label": () => t(label) }, icon(name));
const back = button("back", "back");
const earlier = button("left", "earlierRequest");
const later = button("right", "laterRequest");
const detail = new Detail(key => { if (select(key)) list.reveal("center"); });
const tools = h("div", { class: "tools", hidden: "" }, earlier, later, detail.find);
const nav = h("nav", {}, list.element, foot);
let current: List | undefined;
let pending: RequestRow[] = [];
let status: "reading" | "remote" | undefined = "reading";
let limit = PAGE;
/** 底部的原始记录有没有展开。 */
let records = false;
let selected: string | undefined;
/** 选中的那次请求显示时的内容，进行中的请求有变化时重新读。 */
let shown = "";
/** 每次改看别的内容都加一，先前的跳转不再生效。 */
let visit = 0;

document.body.append(nav, h("main", {}, h("header", {}, back, heading, tools), detail.search, detail.element));

function message(title: () => string, description?: () => string, ...rest: Node[]) {
  return h("div", { class: "note" }, h("p", {}, title), description && h("p", { class: "note-detail" }, description), ...rest);
}

function show(view: "list" | "detail") {
  // 用键盘操作时，焦点跟到换上的那一页。
  const moved = document.hasFocus() && document.activeElement !== document.body;
  document.body.dataset.view = view;
  if (!moved) return;
  if (view === "list") list.focus();
  else if (getComputedStyle(nav).visibility === "hidden" && nav.contains(document.activeElement)) back.focus();
}

function title(row: RequestRow) {
  const { at, model } = row;
  const { rows } = current!;
  const group = row.turn && groupsOf(rows).find(({ key }) => key === row.turn!.key)!.rows;
  // 更早的还没加载时，不知道是这一轮的第几次。
  const known = group && !row.partialTurn;
  heading.replaceChildren(h("div", { class: "when", title: () => titleOf(row) }, () => titleOf(row)), h("div", { class: "name" }, () => [
    ...(known ? [t("place", `${group.indexOf(row) + 1}/${group.length}`)] : []), at === undefined ? t("noTime") : `${day(at)} ${clock(at)}`, model ?? t("unknownModel"),
  ].join(" · ")));
}

const position = () => current?.rows.findIndex(({ key }) => key === selected) ?? -1;

/** 到头时按钮会禁用，焦点交给另一个。 */
function pager() {
  const at = position();
  const focused = document.activeElement;
  earlier.disabled = at <= 0;
  later.disabled = at < 0 || at === current!.rows.length - 1;
  if (focused === earlier && earlier.disabled) later.focus();
  if (focused === later && later.disabled) earlier.focus();
}

function select(key: string) {
  const row = current?.rows.find(row => row.key === key);
  if (!row) return false;
  visit++;
  selected = key;
  shown = JSON.stringify(row);
  list.select(key);
  title(row);
  tools.hidden = false;
  pager();
  show("detail");
  void detail.show(key);
  panel.update({ state: { selected: key } });
  return true;
}

function step(by: number) {
  const row = current?.rows[position() + by];
  if (row && select(row.key)) list.reveal("nearest");
}

/** 不看某一次请求时，内容区换成别的。 */
function leave() {
  visit++;
  selected = undefined;
  list.select(undefined);
  heading.replaceChildren();
  tools.hidden = true;
}

function pick() {
  leave();
  detail.message(message(() => t("pick")));
  show("list");
}

function raw(source: number, file: number, name: string) {
  leave();
  heading.replaceChildren(h("div", { class: "when" }, () => t("rawRecords")), h("div", { class: "name" }, name));
  show("detail");
  void detail.raw(source, file);
}

function emptyMessage({ sources, remoteRuns }: List) {
  if (!sources.length) return remoteRuns ? message(() => t("remote"), () => t("remoteDesc")) : message(() => t("empty"), () => t("emptyDesc"));
  const files = sources.flatMap(({ files }) => files);
  if (!files.length) return message(() => t("noFile"), () => t("noFileDesc"));
  return message(() => t(files.some(({ lines }) => lines) ? "unreadable" : "empty"));
}

function render() {
  document.body.toggleAttribute("data-empty", !current?.total);
  if (status === "remote") {
    foot.replaceChildren();
    return list.render([], false, message(() => t("remote"), () => t("remoteDesc")));
  }
  if (!current) return list.render([], false, message(() => t("reading")));
  const { rows, sources, total, remoteRuns } = current;
  const more = rows.length < total;
  const older = h("button", { class: "link", type: "button" }, () => t("older"));
  older.addEventListener("click", () => {
    limit += PAGE * 3;
    older.disabled = true;
    void send({ type: "list", limit });
  });
  list.render(rows, more, ...(more ? [older] : []), ...(total ? [] : [emptyMessage(current)]));
  const files = sources.flatMap((source, index) => source.files.map((file, at) => {
    const { name, lines, bad, from, to, subagent } = file;
    const button = h("button", { class: "file", type: "button", title: name },
      h("span", { class: "file-name" }, () => [harnessNames[source.harness], ...(subagent ? [t("subagent")] : []),
        ...(from === undefined ? [] : [span(from, to)])].join(" · ")),
      h("span", { class: bad ? "bad" : "" }, () => bad ? t("badLines", bad) : t("lines", lines)));
    button.addEventListener("click", () => raw(index, at, name));
    return button;
  }));
  const shelf = h("div", { class: "files", hidden: records ? undefined : "" }, ...files);
  const toggle = h("button", { class: "file", type: "button", "aria-expanded": String(records) }, icon("chevron"),
    h("span", { class: "file-name" }, () => t("rawRecords")), h("span", {}, () => t("files", files.length)));
  toggle.addEventListener("click", () => {
    records = !records;
    shelf.hidden = !records;
    toggle.setAttribute("aria-expanded", String(records));
  });
  foot.replaceChildren(...(total && remoteRuns ? [h("p", {}, () => t("someRemote"))] : []), ...(files.length ? [toggle, shelf] : []));
}

const span = (from: number, to = from) =>
  `${day(from)} ${minute(from)}–${new Date(from).toDateString() === new Date(to).toDateString() ? "" : day(to) + " "}${minute(to)}`;

back.addEventListener("click", () => {
  if (!selected) return pick();
  visit++;
  show("list");
  list.reveal("nearest");
});
earlier.addEventListener("click", () => step(-1));
later.addEventListener("click", () => step(1));

panel.onMessage(payload => {
  const message = payload as object as ToPage;
  if (message.type === "summary" || message.type === "steps") return;
  if (message.type === "remote" || message.type === "reading") {
    status = message.type;
    return render();
  }
  if (message.type !== "list") return receive(message);
  if (message.more) {
    pending.push(...message.rows);
    return;
  }
  if (pending.length) {
    message.rows = pending.concat(message.rows);
    pending = [];
  }
  limit = Math.max(limit, message.rows.length);
  status = undefined;
  current = message;
  render();
  const row = message.rows.find(row => row.key === selected);
  if (row && !shown) select(row.key);
  else if (row) {
    pager();
    if (shown === JSON.stringify(row)) return;
    shown = JSON.stringify(row);
    title(row);
    void detail.show(row.key);
  }
});

panel.onOpen(async target => {
  if (target.type !== "request") return;
  leave();
  const mine = visit;
  detail.message(message(() => t("locating")));
  show("detail");
  const found = await ask({ type: "locate", target }, "located").catch(() => undefined);
  // 期间又打开了别的请求，或者用户自己选了一条。
  if (mine !== visit) return;
  if (status === "remote") return show("list");
  if (found?.key && select(found.key)) return list.reveal("center");
  const all = h("button", { class: "link", type: "button" }, () => t("showList"));
  all.addEventListener("click", pick);
  detail.message(found ? message(() => t("notLocated"), () => t("notLocatedDesc"), all) : message(() => t("failed"), undefined, all));
});

let { locale } = panel.environment;
panel.onEnvironment(environment => {
  // 深浅和主题由 CSS 处理。
  if (environment.locale === locale) return;
  ({ locale } = environment);
  translate();
});

pick();
render();
const started = visit;
void panel.ready.then(({ state }) => {
  const saved = (state as { selected?: string } | undefined)?.selected;
  if (saved && visit === started) {
    selected = saved;
    select(saved);
  }
});
