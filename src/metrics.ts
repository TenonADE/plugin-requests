import { median, waitMs } from "@tenonade/protocol/usage";
import { speed, type RequestRow, type TurnSummary, type Group } from "./messages.ts";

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

// 每行都是一次请求。Grok 最后一行的 calls 只说明这组 token 覆盖了几次。
export const countOf = (rows: RequestRow[]) => rows.length;
export const input = (row: RequestRow) => (row.input ?? 0) + (row.cacheRead ?? 0) + (row.cacheWrite ?? 0);
export const sized = (rows: RequestRow[]) => rows.filter(r => !r.subagent && !r.compact && r.input !== undefined && !r.calls);
export const latency = (row: RequestRow) => row.approximate ? undefined :
  waitMs({ firstTokenMs: row.firstTokenMs, durationMs: row.ms, calls: row.calls });

export function elapsed(rows: RequestRow[], turn?: RequestRow["turn"]) {
  if (turn?.startedAt !== undefined && turn.endedAt !== undefined) return Math.max(0, turn.endedAt - turn.startedAt);
  if (turn?.status === "running" || !rows.length || rows.some(r => r.at === undefined || r.ms === undefined && r.state !== "failed")) return;
  return Math.max(...rows.map(r => r.at! + (r.ms ?? 0))) - Math.min(...rows.map(r => r.at!));
}

export function lanes(rows: RequestRow[]) {
  const result = new Map<string, RequestRow[]>();
  for (const row of rows) {
    const id = row.subagent ? row.child?.key ?? "child" : "main";
    if (!result.has(id)) result.set(id, []);
    result.get(id)!.push(row);
  }
  return [...result.values()].sort((a, b) => Number(!!a[0]?.subagent) - Number(!!b[0]?.subagent));
}

const coverage = (rows: RequestRow[]) => rows.reduce((n, row) => n + (row.calls ?? 1), 0);

export function totals(rows: RequestRow[]) {
  const known = rows.filter(r => r.input !== undefined);
  const outputs = rows.filter(r => r.output !== undefined);
  const cached = known.filter(r => r.cacheRead !== undefined);
  const measured = cached.reduce((n, r) => n + input(r), 0);
  return {
    count: countOf(rows),
    costUsd: rows.length && rows.every(r => r.costUsd !== undefined) ? rows.reduce((sum, r) => sum + r.costUsd!, 0) : undefined,
    input: known.length ? known.reduce((n, r) => n + input(r), 0) : undefined,
    output: outputs.length ? outputs.reduce((n, r) => n + r.output!, 0) : undefined,
    partial: outputs.length > 0 && coverage(outputs) < rows.length || known.length > 0 && coverage(known) < rows.length,
    hit: measured ? cached.reduce((n, r) => n + r.cacheRead!, 0) / measured : undefined,
  };
}

export function summarize({ key, turn, rows }: Group): TurnSummary {
  const main = rows.filter(row => !row.subagent);
  const points = sized(rows).map(input);
  const groups = lanes(rows);
  let childNumber = 0;
  return {
    key, title: turn?.title, source: turn?.source, state: turn?.status, at: turn?.startedAt ?? rows[0]?.at,
    ms: elapsed(rows, turn), ...totals(rows),
    first: median(main.flatMap(row => latency(row) ?? [])), speed: speed(main),
    failed: rows.filter(row => row.state === "failed").length, misses: rows.filter(row => row.cacheMiss).length,
    open: rows.some(row => row.state === "open"), subagent: !main.length,
    // 只发趋势点，不发送每条请求的正文或文件位置。
    points: points.length <= 32 ? points : Array.from({length: 32}, (_, i) => points[Math.round(i * (points.length - 1) / 31)]!),
    lanes: groups.length > 1 ? groups.map(group => {
      const child = group[0]!.child;
      return { child: group[0]!.subagent ? ++childNumber : undefined, title: child?.title, ...totals(group),
        ms: child?.startedAt !== undefined && child.endedAt !== undefined ? child.endedAt - child.startedAt : elapsed(group) };
    }) : [],
  };
}
