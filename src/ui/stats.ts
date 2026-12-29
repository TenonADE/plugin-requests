// 一次请求的标记和数字。
import { speed, type RequestRow } from "../messages.ts";
import { h } from "./dom.ts";
import { count, duration, percent, rate, t, tokens, type TextKey } from "./text.ts";

type Text = () => string;

export function tags(row: RequestRow) {
  const tag = (text: Text, tone = "") => h("span", { class: "tag " + tone }, text);
  return [
    row.compact && tag(() => t("compact")), row.subagent && tag(() => t("subagent")), row.cacheMiss && tag(() => t("cacheMiss"), "miss"),
    row.state === "failed" && tag(() => t("stateFailed"), "error"), row.state === "open" && tag(() => t("stateOpen"), "running"),
  ].filter(tag => !!tag);
}

function cell(name: TextKey, value: Text | undefined, aside: (Text | false)[] = [], title?: Text) {
  const shown = aside.filter(text => !!text);
  return h("div", { "data-stat": name, title }, h("span", {}, () => t(name)), value ? h("b", {}, value) : h("i", {}, () => t("missing")),
    shown.length > 0 && h("small", {}, () => shown.map(text => text()).join(" · ")));
}

/** 速度、用时、输入和输出。还没有回复时没有数字可写。 */
export function stats(row: RequestRow) {
  const { ms, firstTokenMs: first, output, calls, input, cacheRead: hit, cacheWrite: write = 0 } = row;
  const value = speed(row);
  const fresh = (input ?? 0) + write;
  const total = fresh + (hit ?? 0);
  return h("div", { class: "stats", hidden: row.state === "open" ? "" : undefined },
    value !== undefined && cell("speedName", () => rate(value)),
    // 推算的总耗时和首字时间不是同一个口径。
    cell("took", ms === undefined ? undefined : () => duration(ms), [ms !== undefined && first !== undefined && ms > first && !row.approximate && (() => t("waiting", duration(first)))]),
    cell("input", input === undefined ? undefined : () => count(total), [
      hit !== undefined && total > 0 && (() => t("hit", percent(hit / total))), hit !== undefined && total > 0 && (() => t("fresh", tokens(fresh))),
    ], write ? () => t("uncached", input) + " · " + t("cacheWrite", write) : undefined),
    cell("outputTokens", output === undefined ? undefined : () => count(output), [calls !== undefined && (() => t("calls", calls))]));
}
