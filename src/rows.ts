import type { UsageRecord } from "@tenonade/protocol";
import type { RequestRow } from "./messages.ts";
import type { Entry, Item } from "./records/record.ts";
import type { Source } from "./source.ts";

export interface Listed {
  row: RequestRow;
  entry: Entry;
  previous?: Entry;
  usage?: UsageRecord;
}

function action(output: Item[]): RequestRow["action"] {
  const calls = output.filter(({ kind, name }) => kind === "call" && name);
  if (calls.length) return { tools: [...new Set(calls.map(({ name }) => name!))], label: calls[0]!.label, count: calls.length };
  const reply = output.find(({ kind, preview }) => kind === "assistant" && preview)?.preview.slice(0, 80);
  if (reply) return { reply };
}

const input = (row: RequestRow) => (row.input ?? 0) + (row.cacheRead ?? 0) + (row.cacheWrite ?? 0);

function missed(row: RequestRow, previous?: RequestRow) {
  return previous && !row.subagent && !row.compact && !previous.compact && row.model && row.model === previous.model &&
    previous.cacheRead !== undefined && row.cacheRead !== undefined && input(previous) >= 8192 && row.cacheRead * 5 < input(row);
}

const bucket = (child: boolean | undefined, fresh: number | undefined, read = 0, write = 0) =>
  [!!child, fresh, read, write].join(":");

function compatible({ row }: Listed, { request }: UsageRecord) {
  return (!request.model || request.model === row.model) &&
    (request.outputTokens === undefined || request.outputTokens === row.output);
}

/** 两边都是从旧到新。Claude 的 at 记在开始输出时，其他 Agent 记在用量上报时，不能拿来对时。 */
function match(listed: Listed[], records: UsageRecord[]) {
  const candidates = Map.groupBy(listed.filter(({ row }) => row.input !== undefined && (row.calls ?? 1) === 1),
    ({ row }) => bucket(row.subagent, row.input, row.cacheRead, row.cacheWrite));
  const groups = Map.groupBy(records.filter(({ request }) => (request.calls ?? 1) === 1),
    ({ request: r, childSessionId }) => bucket(r.subagent || !!childSessionId, r.inputTokens, r.cacheReadTokens, r.cacheWriteTokens));
  for (const [key, group] of groups) {
    const rows = candidates.get(key);
    if (!rows) continue;
    // 数量不符时不猜重复项。并发子 Agent 分文件记录，文件顺序也不能用来消歧。
    if (rows.length === group.length && !rows[0]!.row.subagent && rows.every((row, i) => compatible(row, group[i]!))) {
      rows.forEach((row, i) => row.usage = group[i]);
    } else {
      for (const record of group) {
        const hits = rows.filter(row => compatible(row, record));
        if (hits.length === 1 && group.filter(other => compatible(hits[0]!, other)).length === 1) hits[0]!.usage = record;
      }
    }
  }
  // 主线在两个序列中必须保持先后顺序。交叉的两端都不补。
  const order = new Map(records.map((record, i) => [record, i]));
  const main = listed.filter(item => item.usage && !item.row.subagent);
  let max = -1;
  let min = records.length;
  const positions = main.map(item => order.get(item.usage!)!);
  for (let i = 0; i < main.length; i++) {
    const j = main.length - 1 - i;
    if (positions[i]! < max) main[i]!.usage = undefined;
    if (positions[j]! > min) main[j]!.usage = undefined;
    max = Math.max(max, positions[i]!);
    min = Math.min(min, positions[j]!);
  }
}

export function rowsFor(source: Source, index: number, records: UsageRecord[], child = false) {
  const listed: Listed[] = [];
  for (const [fileIndex, { reader }] of source.files.entries()) {
    let previous: Entry | undefined;
    for (const entry of reader.entries) {
      const row: RequestRow = { ...entry.row, key: index + ":" + entry.row.key, action: action(entry.output) };
      if (child) row.subagent = true;
      if (row.subagent) row.child = { key: index + ":" + fileIndex, title: row.turn?.title };
      if (row.turn) row.turn = { ...row.turn, key: index + ":" + fileIndex + ":" + row.turn.key };
      if (!entry.compacted && missed(row, previous?.row)) row.cacheMiss = true;
      listed.push({ row, entry, previous });
      previous = entry;
    }
  }
  match(listed, records);
  // 一个原生线程可以被多次唤醒。只有整份文件归属唯一，才能补全未匹配的行。
  const owner = child && records.length && records.every(record => record.childSessionId === records[0]!.childSessionId &&
    record.parentTurnId === records[0]!.parentTurnId) ? records[0] : undefined;
  for (const { row, usage } of listed) {
    if (owner?.childSessionId) row.child = { key: owner.childSessionId, turnId: owner.parentTurnId, title: row.child?.title };
    if (!usage) continue;
    const { durationMs, firstTokenMs } = usage.request;
    if (durationMs !== undefined) {
      row.ms = durationMs;
      delete row.approximate;
    }
    if (firstTokenMs !== undefined) {
      row.firstTokenMs = firstTokenMs;
      if (durationMs === undefined && row.ms !== undefined) row.approximate = true;
    }
    if (!row.turn && usage.turnId) row.turn = { key: usage.turnId };
  }
  return listed;
}
