// 一次请求的标记、耗时和输入。
import { speed, type RequestRow } from "../messages.ts";
import { h } from "./dom.ts";
import { duration, rate, t } from "./text.ts";

type Text = () => string;
/** wait、hit 用灰色，fresh、generate 用蓝色，和用量弹层的含义一致。 */
interface Segment { tone: "quiet" | "active"; value: number; text: Text; title?: Text }

const joined = (...parts: (Text | false)[]) => () => parts.flatMap(part => part ? part() : []).join(" · ");

export function tags(row: RequestRow) {
  const tag = (text: Text, tone = "") => h("span", { class: "tag " + tone }, text);
  return [
    row.compact && tag(() => t("compact")), row.subagent && tag(() => t("subagent")), row.cacheMiss && tag(() => t("cacheMiss"), "miss"),
    row.state === "failed" && tag(() => t("stateFailed"), "error"), row.state === "open" && tag(() => t("stateOpen"), "running"),
  ].filter(tag => !!tag);
}

function bar(...segments: Segment[]) {
  return h("div", {},
    h("div", { class: "bar", "aria-hidden": "true" }, ...segments.map(({ tone, value, title }) => value > 0 && h("span", { class: tone, style: `flex-grow: ${Number(value)}`, title }))),
    h("div", { class: "legend" }, ...segments.map(({ tone, text, title }) => h("span", { class: tone, title }, text))));
}

/** 还没有回复时没有数字可写，整段不显示。 */
function figure(row: RequestRow, name: string, title: Text, value: Text | undefined, missing: Text, aside: Text, chart?: Node | false) {
  return h("section", { class: "figure", "data-section": name, hidden: !value && row.state === "open" ? "" : undefined }, h("h3", {}, title),
    h("div", { class: "figure-line" }, value ? h("strong", {}, value) : h("span", {}, missing), h("span", {}, aside)), chart);
}

export function timing(row: RequestRow) {
  const { ms, firstTokenMs: first, output, calls } = row;
  const value = speed(row);
  return figure(row, "timing", () => t("timing"),
    value !== undefined ? () => rate(value) : ms !== undefined ? () => duration(ms) : undefined, () => t("noTiming"),
    joined(calls !== undefined && (() => t("calls", calls)), output !== undefined && (() => t("output", output)),
      value !== undefined && ms !== undefined && (() => t("total", duration(ms)))),
    // 推算的总耗时减去首字时间没有意义。
    ms !== undefined && first !== undefined && ms > first && !row.approximate && bar(
      { tone: "quiet", value: first, text: () => t("waiting", duration(first)) },
      { tone: "active", value: ms - first, text: () => t("generating", duration(ms - first)) }));
}

export function input(row: RequestRow) {
  const { input = 0, cacheRead: hit, cacheWrite: write = 0, calls } = row;
  const fresh = input + write;
  const total = fresh + (hit ?? 0);
  return figure(row, "input", () => t("input"), row.input === undefined ? undefined : () => t("tokens", total), () => t("noTokens"),
    joined(calls !== undefined && (() => t("calls", calls)), hit !== undefined && total > 0 && (() => t("hitRate", Math.round(hit / total * 100) + "%"))),
    hit !== undefined && total > 0 && bar(
      { tone: "quiet", value: hit, text: () => t("hit", hit) },
      { tone: "active", value: fresh, text: () => t("fresh", fresh), title: write ? joined(() => t("uncached", input), () => t("cacheWrite", write)) : undefined }));
}
