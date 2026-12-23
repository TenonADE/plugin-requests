// 面板入口：请求列表和所选请求的内容，窄时一次显示一页。
import type {} from "@tenonade/protocol/panel";
import type { RequestRow, ToPage } from "../messages.ts";
import { receive, send } from "./channel.ts";
import { Detail, title } from "./detail.ts";
import { h, icon } from "./dom.ts";
import { clock, count, day, duration, harnessNames, t, tokens } from "./text.ts";

type List = Extract<ToPage, { type: "list" }>;

const panel = window.tenonPanel;
const PAGE = 100;
const list = h("div", { class: "list", role: "listbox" });
const foot = h("div", { class: "foot" });
const heading = h("div", { class: "heading" });
const back = h("button", { class: "button back", type: "button" }, icon("back"));
const detail = new Detail();
const rows = new Map<string, HTMLElement>();
let current: List | undefined;
let status: "reading" | "remote" | undefined = "reading";
let limit = PAGE;
let selected: string | undefined;
/** 选中的那次请求显示时的内容，进行中的请求有变化时重新读。 */
let shown = "";

document.body.append(h("nav", {}, list, foot), h("main", {}, h("header", {}, back, heading), detail.element));

function message(title: string, description = "") {
  return h("div", { class: "note" }, h("p", {}, title), description && h("p", { class: "note-detail" }, description));
}

function describe(row: RequestRow) {
  if (row.input === undefined) return row.state === "open" ? "" : t("noTokens");
  const parts = [`${t("input")} ${tokens(row.input)}`];
  if (row.cacheRead) parts.push(`${t("cacheRead")} ${tokens(row.cacheRead)}`);
  if (row.output !== undefined) parts.push(`${t("output")} ${tokens(row.output)}`);
  if (row.calls) parts.push(`${row.calls} ${t("calls")}`);
  return parts.join(" · ");
}

function rowElement(row: RequestRow) {
  const tag = (text: string, tone = "") => h("span", { class: "tag " + tone }, text);
  const element = h("button", { class: "row", type: "button", role: "option", "aria-selected": String(row.key === selected) },
    h("span", { class: "row-top" }, h("span", { class: "time" }, row.at === undefined ? "–" : clock(row.at)),
      h("span", { class: "model" }, row.model ?? harnessNames[row.harness]),
      row.compact && tag(t("compact")), row.subagent && tag(t("subagent")),
      row.state === "failed" && tag(t("stateFailed"), "error"), row.state === "open" && tag(t("stateOpen"), "running"),
      row.ms !== undefined && h("span", { class: "ms" }, duration(row.ms))),
    h("span", { class: "row-bottom" }, describe(row)));
  element.addEventListener("click", () => select(row.key));
  return element;
}

function show(view: "list" | "detail") {
  document.body.dataset.view = view;
}

function select(key: string) {
  const row = current?.rows.find(row => row.key === key);
  if (!row) return;
  selected = key;
  shown = JSON.stringify(row);
  for (const [other, element] of rows) element.setAttribute("aria-selected", String(other === key));
  heading.replaceChildren(title(row));
  show("detail");
  void detail.show(row);
  panel.update({ state: { selected: key } });
}

function raw(source: number, file: number, name: string) {
  selected = undefined;
  for (const element of rows.values()) element.setAttribute("aria-selected", "false");
  heading.replaceChildren(h("div", { class: "title" }, h("span", { class: "name" }, t("rawRecords")), h("span", { class: "when" }, name)));
  show("detail");
  void detail.raw(source, file);
}

function render() {
  back.title = t("back");
  back.setAttribute("aria-label", t("back"));
  list.setAttribute("aria-label", t("requests"));
  rows.clear();
  if (status === "remote") {
    document.body.dataset.empty = "";
    foot.replaceChildren();
    return list.replaceChildren(message(t("remote"), t("remoteDesc")));
  }
  if (!current) return list.replaceChildren(message(t("reading")));
  const { sources, total, remoteRuns } = current;
  const files = sources.flatMap(({ files }) => files);
  const older = h("button", { class: "link", type: "button" }, t("older"));
  older.addEventListener("click", () => {
    limit += PAGE * 3;
    older.disabled = true;
    void send({ type: "list", limit });
  });
  const elements: HTMLElement[] = [];
  let date = "";
  // 最新的在最上面。
  for (const row of current.rows.toReversed()) {
    const next = row.at === undefined ? date : day(row.at);
    if (next !== date) elements.push(h("div", { class: "date" }, date = next));
    const element = rowElement(row);
    rows.set(row.key, element);
    elements.push(element);
  }
  if (current.rows.length < total) elements.push(older);
  if (!total) {
    if (!sources.length) elements.push(remoteRuns ? message(t("remote"), t("remoteDesc")) : message(t("empty"), t("emptyDesc")));
    else elements.push(files.length ? message(files.some(({ lines }) => lines) ? t("unreadable") : t("empty")) : message(t("noFile"), t("noFileDesc")));
  }
  list.replaceChildren(...elements);

  if (total) document.body.removeAttribute("data-empty");
  else document.body.dataset.empty = "";
  foot.replaceChildren(...(total && remoteRuns ? [h("p", {}, t("someRemote"))] : []),
    ...sources.flatMap((source, index) => source.files.map(({ name, lines, bad }, file) => {
      const button = h("button", { class: "file", type: "button", title: name }, icon("lines"),
        h("span", { class: "file-name" }, file ? name : `${harnessNames[source.harness]} ${t("rawRecords")}`),
        h("span", { class: bad ? "bad" : "" }, bad ? `${count(bad)} ${t("badLines")}` : `${count(lines)} ${t("lines")}`));
      button.addEventListener("click", () => raw(index, file, name));
      return button;
    })));
}

back.addEventListener("click", () => show("list"));
list.addEventListener("keydown", event => {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const all = [...rows.values()];
  const next = all[all.indexOf(document.activeElement as HTMLElement) + (event.key === "ArrowDown" ? 1 : -1)];
  if (!next) return;
  event.preventDefault();
  next.focus();
});

panel.onMessage(payload => {
  const message = payload as object as ToPage;
  if (message.type === "remote" || message.type === "reading") {
    status = message.type;
    return render();
  }
  if (message.type !== "list") return receive(message);
  status = undefined;
  current = message;
  const { scrollTop } = list;
  render();
  list.scrollTop = scrollTop;
  const row = message.rows.find(row => row.key === selected);
  if (row && !shown) select(row.key);
  else if (row && shown !== JSON.stringify(row)) {
    shown = JSON.stringify(row);
    void detail.show(row);
  }
});

panel.onEnvironment(() => {
  render();
  if (selected) select(selected);
  else {
    // 原始记录不分语言，回到列表重新选。
    heading.replaceChildren();
    detail.clear();
    show("list");
  }
});

show("list");
detail.clear();
render();
const { state } = await panel.ready;
const saved = (state as { selected?: string } | undefined)?.selected;
if (saved && !selected) {
  selected = saved;
  select(saved);
}
