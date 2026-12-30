import { countOf, input, latency, sized } from "../metrics.ts";
import { speed, type Group, type RequestRow } from "../messages.ts";
import { h, icon } from "./dom.ts";
import { duration, rate, t, tokens, type TextKey } from "./text.ts";

type Marker = { start: number; end: number; kind: "wait" | "generate" | "tool" | "approval" | "child"; row?: RequestRow };

/** 每行独立画在同一时间轴上，执行、审批和子任务会重叠，不合计成串行耗时。 */
export function timeline(group: Group, choose: (key: string) => void, expanded: Set<string>) {
  const { rows, turn, key } = group;
  const model: Marker[] = [];
  for (const row of rows) {
    if (row.subagent || row.at === undefined || row.ms === undefined || row.calls || row.approximate) continue;
    const first = latency(row);
    if (first === undefined) continue;
    if (first > 0) model.push({ start: row.at, end: row.at + first, kind: "wait", row });
    if (row.ms > first) model.push({ start: row.at + first, end: row.at + row.ms, kind: "generate", row });
  }
  const intervals = rows.flatMap(r => r.intervals ?? []);
  const tracks: { name: () => string; spans: Marker[] }[] = [
    { name: () => t("modelTime"), spans: model },
    { name: () => t("toolsTime"), spans: intervals.filter(item => item.kind === "tool") },
    { name: () => t("approvals"), spans: intervals.filter(item => item.kind === "approval") },
  ];
  const seen = new Set<string>();
  for (const { child } of rows) {
    if (!child || seen.has(child.key) || child.startedAt === undefined || child.endedAt === undefined) continue;
    seen.add(child.key);
    const n = seen.size;
    tracks.push({ name: () => child.title || t("agent") + " " + n,
      spans: [{ start: child.startedAt, end: child.endedAt, kind: "child" }] });
  }
  const all = tracks.flatMap(item => item.spans);
  if (!all.length) return;
  const start = turn?.startedAt ?? Math.min(...all.map(item => item.start));
  const end = Math.max(turn?.endedAt ?? 0, ...all.map(item => item.end));
  if (end <= start) return;
  const x = (at: number) => Math.max(0, Math.min(100, (at - start) * 100 / (end - start)));
  const element = h("details", { class: "timeline" }, h("summary", {}, icon("chevron"), () => t("timings")),
    h("div", { class: "key" }, h("span", { class: "wait" }, () => t("latency")), h("span", { class: "generate" }, () => t("generation")),
      h("span", {}, duration(end - start))));
  element.open = expanded.has(key);
  element.ontoggle = () => {
    if (!element.isConnected) return;
    if (element.open) expanded.add(key);
    else expanded.delete(key);
  };
  for (const { name, spans } of tracks) {
    if (!spans.length) continue;
    const track = h("div", { class: "track" });
    for (const span of spans) {
      const label = () => [span.kind === "wait" ? t("latency") : span.kind === "generate" ? t("generation") : name(),
        duration(span.end - span.start)].join(" · ");
      const block = h(span.row ? "button" : "i", { class: span.kind, title: label, "aria-label": label });
      block.style.left = x(span.start) + "%";
      block.style.width = Math.max(0, x(span.end) - x(span.start)) + "%";
      if (span.row) block.addEventListener("click", () => choose(span.row!.key));
      track.append(block);
    }
    element.append(h("div", { class: "track-line" }, h("span", { title: name }, name), track));
  }
  element.append(h("p", { class: "section-note" }, () => t("parallelNote")));
  return element;
}

export function jumps(rows: RequestRow[], choose: (key: string) => void) {
  const main = rows.filter(r => !r.subagent);
  if (countOf(main) < 2) return;
  const buttons: HTMLButtonElement[] = [];
  const link = (name: TextKey, match: RequestRow | undefined, value?: string) => {
    if (!match) return;
    const button = h("button", { type: "button" }, () => t(name) + (value ? " " + value : ""));
    button.onclick = () => choose(match.key);
    buttons.push(button);
  };
  const waits = main.filter(row => latency(row) !== undefined);
  const rates = main.filter(row => speed(row) !== undefined);
  if (waits.length > 1) {
    const slow = waits.reduce((a, b) => latency(a)! >= latency(b)! ? a : b);
    link("slowest", slow, duration(latency(slow)!));
  }
  if (rates.length > 1) {
    const slow = rates.reduce((a, b) => speed(a)! <= speed(b)! ? a : b);
    link("slowRate", slow, rate(speed(slow)!));
  }
  const sizes = sized(rows);
  let increase = 0;
  let peak: RequestRow | undefined;
  for (let i = 1; i < sizes.length; i++) {
    const delta = input(sizes[i]!) - input(sizes[i - 1]!);
    if (delta > increase && tokens(input(sizes[i]!)) !== tokens(input(sizes[i - 1]!))) { peak = sizes[i]; increase = delta; }
  }
  link("spike", peak, "+" + tokens(increase));
  link("failedFilter", rows.find(row => row.cacheMiss || row.state === "failed"));
  return buttons.length ? h("div", { class: "jumps", "aria-label": () => t("filter") }, ...buttons) : undefined;
}
