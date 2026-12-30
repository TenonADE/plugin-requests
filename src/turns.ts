import type { Snapshot, SubagentItem } from "@tenonade/protocol";
import { brief, turn } from "./records/record.ts";
import type { Listed } from "./rows.ts";
import type { RequestRow, Interval } from "./messages.ts";

type Title = NonNullable<RequestRow["turn"]>;

/** 只保留面板所需的时间和短标题，不在内存长期保留会话快照的正文。 */
export class TurnIndex {
  readonly headers = new Map<string, Title>();
  readonly children = new Map<string, NonNullable<RequestRow["child"]>>();
  readonly spans = new Map<string, Interval[]>();

  constructor(snapshot: Snapshot) {
    for (const entry of snapshot.entities) {
      if (entry.type !== "Turn") continue;
      const { id, text, startedAt, endedAt, status } = entry;
      const label = text.startsWith("tenon:item:") ? { key: id } : turn(id, text);
      this.headers.set(id, { ...label, startedAt, endedAt, status });
    }
    for (const item of [...snapshot.items ?? [], ...snapshot.outsideItems ?? []]) {
      if (!item.turnId) continue;
      if (item.type === "userMessage") {
        // 分页快照的 Turn.text 留空，用户输入在对应消息里。
        const header = this.headers.get(item.turnId);
        if (header && !header.title && !header.source) Object.assign(header, turn(item.turnId, item.text));
      }
      if (item.type === "subagent") this.child(item);
      if (item.type !== "tool" && item.type !== "approval" && item.type !== "question") continue;
      const { startedAt: start, endedAt: end, turnId } = item;
      if (start === undefined || end === undefined || end <= start) continue;
      const spans = this.spans.get(turnId) ?? [];
      spans.push({ start, end, kind: item.type === "tool" ? "tool" : "approval" });
      this.spans.set(turnId, spans);
    }
  }

  private child(item: SubagentItem) {
    const { childSessionId: key, startedAt, endedAt, turnId } = item;
    const title = item.task && !item.taskPending ? brief(item.task).slice(0, 72) : item.agentName;
    this.children.set(key, { key, title, startedAt, endedAt, turnId });
  }
}

/** 以父卡片和用量中明确的关联为准。子线程和主线程并行，不能按时间猜归属。 */
export function linkTurns(entries: Listed[], index?: TurnIndex) {
  const headers = new Map<string, Title>(index?.headers);
  // 同一原生轮次有唯一归属时，补齐因重复用量而无法逐条匹配的记录。
  const owners = new Map<string, { id: string; child?: string } | undefined>();
  for (const { row, usage } of entries) {
    if (!row.turn || !usage) continue;
    const child = usage.childSessionId;
    const id = usage.parentTurnId ?? (child ? index?.children.get(child)?.turnId : usage.turnId);
    if (!id) continue;
    const key = row.turn.key;
    const owner = owners.get(key);
    if (!owners.has(key)) owners.set(key, { id, child });
    else if (owner?.id !== id || owner.child !== child) owners.set(key, undefined);
    if (row.subagent) continue;
    const known = headers.get(id);
    headers.set(id, { ...row.turn, ...known, key: id, title: known?.title ?? row.turn.title });
  }
  const assigned = new Set<string>();
  for (const { row, usage } of entries) {
    const owner = row.turn && owners.get(row.turn.key);
    const childId = usage?.childSessionId ?? owner?.child ?? row.child?.key;
    const child = childId ? index?.children.get(childId) : undefined;
    const id = usage?.parentTurnId ?? child?.turnId ?? row.child?.turnId ??
      (usage?.childSessionId ? undefined : usage?.turnId) ?? owner?.id;
    if (row.subagent) {
      row.child = child ?? { ...row.child, key: childId ?? row.turn?.key ?? row.key };
      if (!row.turn) row.turn = { key: row.child.key, title: row.child.title };
    }
    if (!id) continue;
    // 新的后台通知自己成轮，不要把它挂到之前的用户输入上。
    const header = headers.get(id);
    if (!row.subagent && row.turn?.source && row.turn.source !== header?.source) continue;
    row.turn = header ?? { key: id };
    if (row.subagent || assigned.has(id)) continue;
    assigned.add(id);
    const spans = index?.spans.get(id);
    if (spans?.length) row.intervals = spans;
  }
}
