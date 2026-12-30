// 两端共用数值和主线上下文趋势；选择某个点时，桌面打开对应的请求。
import type { TurnSummary } from "../messages.ts";
import { h } from "./dom.ts";
import { count, duration, percent, rate, t, tokens, type TextKey } from "./text.ts";

export function metrics(summary: TurnSummary) {
  const { input, output, hit, first, speed, partial } = summary;
  const cell = (key: TextKey, value: string) => h("div", {}, h("span", {}, () => t(key)), h("b", {}, value));
  const cells = [
    input !== undefined && cell("tokensUsed", tokens(input)), output !== undefined && cell("outputTokens", tokens(output)),
    hit !== undefined && cell("hitRate", percent(hit)), first !== undefined && cell("latencyMedian", duration(first)),
    speed !== undefined && cell("generationSpeed", rate(speed)),
    summary.costUsd !== undefined && cell("cost", "$" + summary.costUsd.toFixed(3)),
  ].filter(Boolean);
  return cells.length ? h("div", { class: "summary" }, ...cells, partial && h("span", {}, () => t("partial"))) : undefined;
}

export function trend(points: number[], select?: (index: number) => void) {
  if (points.length < 2) return;
  const max = Math.max(1, ...points);
  // 最小值和最大值很接近时，几枚 token 不应画成跨越整图的陡降。
  const range = Math.max(max * .25, max - Math.min(...points));
  const x = (i: number) => i * 300 / (points.length - 1);
  const y = (n: number) => 6 + 32 * (max - n) / range;
  const path = points.map((n, i) => x(i) + "," + y(n)).join(" ");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 300 44");
  svg.setAttribute("preserveAspectRatio", "none");
  const line = document.createElementNS(svg.namespaceURI, "polyline");
  line.setAttribute("points", path);
  svg.append(line);
  const label = h("span", {}, tokens(points[0]!) + " → " + tokens(points.at(-1)!));
  const chart = h("div", { class: "trend", title: () => t(select ? "contextLabel" : "trendBrief") },
    h("div", {}, h("span", {}, () => t("trend")), label), svg);
  if (select) {
    let current = points.length - 1;
    const pick = (event: MouseEvent) => {
      const bounds = svg.getBoundingClientRect();
      current = Math.max(0, Math.min(points.length - 1, Math.round((event.clientX - bounds.left) / bounds.width * (points.length - 1))));
      label.textContent = "#" + (current + 1) + " · " + count(points[current]!);
      chart.style.setProperty("--point", x(current) / 3 + "%");
    };
    svg.addEventListener("mousemove", pick);
    svg.addEventListener("click", event => { pick(event); select(current); });
    svg.addEventListener("mouseleave", () => {
      label.textContent = tokens(points[0]!) + " → " + tokens(points.at(-1)!);
      chart.style.removeProperty("--point");
    });
    chart.classList.add("interactive");
  }
  return chart;
}

export function laneLabel(lane: TurnSummary["lanes"][number]) {
  const name = () => lane.child ? [t("agent") + " " + lane.child, lane.title].filter(Boolean).join(" · ") : t("mainAgent");
  return h("div", { class: "lane-title" }, h("span", { title: name }, name),
    h("span", {}, () => t("count", lane.count)), h("span", {}, lane.ms === undefined ? "–" : duration(lane.ms)));
}

export function laneUsage(lane: TurnSummary["lanes"][number]) {
  return h("div", { class: "lane-usage" }, () => [
    lane.input === undefined ? "" : t("input") + " " + tokens(lane.input),
    lane.output === undefined ? "" : t("outputTokens") + " " + tokens(lane.output),
    lane.costUsd === undefined ? "" : "$" + lane.costUsd.toFixed(3),
    lane.partial ? t("partial") : "",
  ].filter(Boolean).join(" · "));
}
