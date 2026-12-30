// 手机上的请求面板仅接收轮次概览和选中的操作记录，不加载桌面详情页。
import type { PanelEnvironment, PanelToPage } from "@tenonade/protocol/panel";
import type { BasicMessage, BasicRow, ToPage, TurnSummary } from "../messages.ts";
import { groupsOf, summarize } from "../metrics.ts";
import { h, icon } from "./dom.ts";
import { laneLabel, laneUsage, metrics, trend } from "./overview.ts";
import { day, duration, minute, rate, t, tokens, toolName } from "./text.ts";

type Incoming = PanelToPage | { type: "init"; environment: PanelEnvironment } | { type: "back" };
declare global {
  interface Window {
    TenonPanel?: { postMessage(message: string): void };
    panelReceive(message: Incoming): void;
  }
}
function post(message: object) {
  const data = JSON.stringify(message);
  if (window.TenonPanel) window.TenonPanel.postMessage(data);
  else window.parent.postMessage(data, "*");
}

let seq = 0;
const send = (payload: object) => post({ type: "send", payload, id: ++seq });
const list = h("div", { class: "list" });
const summaries = new Map<string, TurnSummary>();
const expanded = new Map<string, BasicRow[]>();
let keys: string[] = [];
let total = 0;
let old = false;
let timer = 0;
let first = true;

function env(environment: PanelEnvironment) {
  const root = document.documentElement;
  root.lang = environment.locale;
  root.style.colorScheme = environment.appearance;
  for (const [key, value] of Object.entries(environment.theme)) root.style.setProperty(key, value);
}

function step(row: BasicRow, index: number) {
  const title = row.compact ? t("compact") : row.tool ? toolName(row.tool) : row.reply ? t("reply") : row.model ?? t("request");
  const metrics = [
    row.calls ? t("calls", row.calls) : "", row.first === undefined ? "" : t("waiting", duration(row.first)), row.speed === undefined ? "" : rate(row.speed),
    row.input === undefined ? "" : t("input") + " " + tokens(row.input), row.output === undefined ? "" : t("outputTokens") + " " + tokens(row.output),
    row.state === "failed" ? t("stateFailed") : row.state === "open" ? t("stateOpen") : "", row.cacheMiss ? t("cacheMiss") : "",
  ].filter(Boolean);
  return h("div", { class: "basic-step" },
    h("div", {}, h("span", {}, "#" + (index + 1) + " · " + (row.child ? t("agent") + " " + row.child + " · " : "") + title),
      h("span", { class: "took" }, row.ms === undefined ? "" : duration(row.ms))),
    h("span", { class: "meta" }, metrics.join(" · ")));
}

function render() {
  const anchor = [...list.querySelectorAll<HTMLElement>("[data-key]")].find(el => el.getBoundingClientRect().bottom > 0);
  const offset = anchor?.getBoundingClientRect().top ?? 0;
  const nodes: HTMLElement[] = [];
  if (keys.length < total) {
    const earlier = h("button", { class: "link" }, t("older"));
    earlier.onclick = () => send({ type: "list", limit: Math.min(2000, keys.length + 20) });
    nodes.push(earlier);
  }
  let date = "";
  for (const key of keys) {
    const item = summaries.get(key);
    if (!item) continue;
    if (item.at !== undefined && date !== day(item.at)) {
      date = day(item.at);
      nodes.push(h("div", { class: "date" }, date));
    }
    const steps = expanded.get(key);
    const title = item.subagent ? t("agent") : item.source ? t("continued") : item.title || t("turnUnnamed");
    const head = h("button", { class: "group-head", type: "button", "aria-expanded": String(!!steps) },
      !old && icon("chevron"), h("span", { class: "group-title" }, title),
      h("span", { class: "took" }, item.ms !== undefined ? duration(item.ms) : ""),
      h("span", { class: "meta" }, [
        item.at === undefined ? "" : minute(item.at), t("count", item.count),
        item.failed ? t("failures", item.failed) : "", item.misses ? t("misses", item.misses) : "",
        item.open || item.state === "running" ? t("stateOpen") : "",
      ].filter(Boolean).join(" · ")));
    head.disabled = old;
    head.onclick = () => {
      if (steps) expanded.delete(key);
      else expanded.set(key, []);
      send({ type: "expand", key, open: !steps });
      render();
    };
    nodes.push(h("div", { class: "basic-turn", "data-key": key }, head,
      h("div", { class: "group-body" }, metrics(item),
        ...item.lanes.map(lane => h("div", { class: "lane" }, laneLabel(lane), laneUsage(lane))),
        trend(item.points),
        steps && h("div", { class: "basic-steps" }, ...(steps.length ? steps.map(step) : [h("p", { class: "meta" }, t("reading"))])))));
  }
  list.replaceChildren(...(nodes.length ? nodes : [h("div", { class: "note" }, t("empty"))]));
  if (first && nodes.length) {
    const last = list.lastElementChild as HTMLElement;
    list.scrollTop = Math.min(last.offsetTop, list.scrollHeight - list.clientHeight);
    first = false;
  } else if (anchor) {
    const next = nodes.find(node => node.dataset.key === anchor.dataset.key);
    if (next) list.scrollTop += next.getBoundingClientRect().top - offset;
  }
}

function update(data: BasicMessage) {
  if (data.type === "summary") {
    if (data.keys) {
      keys = data.keys;
      const kept = new Set(keys);
      for (const key of summaries.keys()) if (!kept.has(key)) { summaries.delete(key); expanded.delete(key); }
    }
    total = Math.min(2000, data.total);
    for (const row of data.updated) summaries.set(row.key, row);
  } else {
    const current = expanded.get(data.key);
    if (current) expanded.set(data.key, current.slice(0, data.start).concat(data.rows));
  }
  render();
}

window.panelReceive = message => {
  switch (message.type) {
    case "init":
      env(message.environment);
      document.body.append(h("nav", {}, list));
      list.append(h("div", { class: "note" }, t("reading")));
      timer = window.setTimeout(() => post({ type: "failed" }), 60_000);
      post({ type: "ready" });
      break;
    case "environment": env(message.environment); render(); break;
    case "back": post({ type: "close" }); break;
    case "sent": if (message.error) post({ type: "failed" }); break;
    case "message": {
      const data = message.payload as object as ToPage;
      if (data.type !== "reading") clearTimeout(timer);
      if (data.type === "summary" || data.type === "steps") update(data);
      if (data.type === "remote") list.replaceChildren(h("div", { class: "note" }, t("remote")));
      // 旧版电脑一次推送整页，仅读取列表的基本统计，不发内容查询。
      if (data.type === "list" && !data.more) {
        old = true;
        const groups = groupsOf(data.rows).map(summarize);
        update({ type: "summary", keys: groups.map(row => row.key), total: groups.length, updated: groups });
      }
      post({ type: "received" });
      break;
    }
  }
};
if (window.parent !== window) window.addEventListener("message", event => {
  if (event.source === window.parent && typeof event.data === "string") window.panelReceive(JSON.parse(event.data) as Incoming);
});
post({ type: "loaded" });
