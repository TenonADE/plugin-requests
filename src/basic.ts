// 手机仅接收轮次概览和用户展开后的操作数字。使用白名单，不能把源文件路径、命令和回复预览带过去。
import type { BasicMessage, BasicRow, RequestRow, TurnSummary } from "./messages.ts";
import { groupsOf, input, latency, summarize } from "./metrics.ts";
import { speed } from "./messages.ts";

function basicRow(row: RequestRow, children: Map<string, number>): BasicRow {
  const name = row.action && "tools" in row.action ? row.action.tools[0] : undefined;
  const tool = name && /^[\w.:-]{1,80}$/u.test(name) ? name : undefined;
  const id = row.subagent && (row.child?.key ?? "child");
  if (id && !children.has(id)) children.set(id, children.size + 1);
  return {
    ms: row.ms, state: row.state, cacheMiss: row.cacheMiss, compact: row.compact,
    child: id ? children.get(id) : undefined, tool, reply: row.action && "reply" in row.action || undefined,
    model: row.action ? undefined : row.model?.slice(0, 80),
    input: row.input !== undefined ? input(row) : undefined, output: row.output,
    first: latency(row), speed: speed(row), calls: row.calls,
  };
}

export class BasicFeed {
  limit = 20;
  private readonly pages = new Map<string, { sent: string[] }>();
  private order?: string;
  private last = new Map<string, string>();
  private readonly ids = new Map<string, string>();

  // 不把原生会话 ID、文件位置或子任务正文发往手机。
  private id(key: string) {
    if (!this.ids.has(key)) this.ids.set(key, String(this.ids.size + 1));
    return this.ids.get(key)!;
  }

  expand(key: string, open: boolean) {
    // 收起立刻作废旧缓存。在途推送即使晚到，也不会覆盖重开后的状态。
    if (open) this.pages.set(key, { sent: [] });
    else this.pages.delete(key);
  }

  async update(rows: RequestRow[], push: (message: BasicMessage) => Promise<unknown>) {
    const all = groupsOf(rows);
    const visible = all.slice(-this.limit).map(group => ({ ...group, key: this.id(group.key) }));
    const keys = visible.map(g => g.key);
    const order = JSON.stringify([keys, all.length]);
    const updated: TurnSummary[] = [];
    const next = new Map<string, string>();
    for (const group of visible) {
      const summary = summarize(group);
      if (summary.source || summary.subagent) delete summary.title;
      else summary.title = summary.title?.slice(0, 60);
      for (const lane of summary.lanes) delete lane.title;
      const json = JSON.stringify(summary);
      if (this.last.get(group.key) !== json) updated.push(summary);
      next.set(group.key, json);
    }
    if (this.order !== order || updated.length) {
      for (let i = 0; i < Math.max(1, updated.length); i += 40) {
        await push({ type: "summary", ...(i === 0 && this.order !== order && { keys }), total: all.length, updated: updated.slice(i, i + 40) });
      }
      this.order = order;
      this.last = next;
    }
    for (const id of this.pages.keys()) if (!next.has(id)) this.pages.delete(id);
    for (const { key, rows } of visible) {
      const page = this.pages.get(key);
      if (!page) continue;
      const children = new Map<string, number>();
      const list = rows.map(row => basicRow(row, children));
      const fresh = list.map(item => JSON.stringify(item));
      const old = page.sent;
      let first = 0;
      while (first < fresh.length && old[first] === fresh[first]) first++;
      if (first === fresh.length && first === old.length) continue;
      for (let i = first; i < Math.max(first + 1, list.length); i += 200) {
        if (this.pages.get(key) !== page) break;
        await push({ type: "steps", key, start: i, rows: list.slice(i, i + 200) });
      }
      page.sent = fresh;
    }
  }
}
