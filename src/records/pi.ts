// Pi：~/.pi/agent/sessions/<目录>/<时间>_<会话>.jsonl。每行指向上一行，重新编辑会分出新的支线。
import type { RequestRow } from "../messages.ts";
import {
  array, call, image, item, number, object, orAbsent, part, raw, string, time, turn,
  type Entry, type Fields, type Item, type Reader, type Where,
} from "./record.ts";

interface Node {
  id: string;
  parent?: Node;
  items: Item[];
  turn?: RequestRow["turn"];
  compacted?: boolean;
  /** 系统提示按名称分段，后面的行只写有变化的段。 */
  system?: [string, Item][];
  tools?: Item[];
  /** 压缩：之前的内容换成摘要，从这一行起保留。 */
  keepFrom?: string;
  /** 事后改掉前面某一行的内容。 */
  edits?: { target: string; items: Item[] };
}

export class PiReader implements Reader {
  readonly entries: Entry[] = [];
  private readonly nodes = new Map<string, Node>();

  line(row: Fields, where: Where) {
    const id = string(row.id);
    if (!id || row.type === "session") return;
    const node: Node = { id, parent: this.nodes.get(string(row.parentId) ?? ""), items: [] };
    node.turn = node.parent?.turn;
    node.compacted = node.parent?.compacted;
    this.nodes.set(id, node);
    const message = object(row.message);
    switch (row.type) {
      case "custom_message": node.items = [item("context", row.content, where("content"), string(row.customType))]; break;
      case "branch_summary": node.items = [item("context", row.summary, where("summary"), "branch_summary")]; break;
      case "compaction":
        node.items = [item("context", row.summary, where("summary"), "compaction")];
        node.compacted = true;
        node.keepFrom = string(row.firstKeptEntryId) ?? id;
        break;
      case "context_edit": {
        const content = object(row.replacement).content ?? row.replacement;
        node.edits = { target: string(row.targetId) ?? "", items: content ? [item("context", content, where("replacement"))] : [] };
        break;
      }
      case "message":
        if (message.role === "system") {
          const sections = Object.entries(object(message.sections));
          node.system = sections.map(([name, text]) => [name, item("system", text, where("message", "sections", name), name)]);
          if (string(message.content)) node.system.push(["", item("system", message.content, where("message", "content"))]);
          node.tools = array(message.toolsAdded).map((tool, index) =>
            item("tool", tool, where("message", "toolsAdded", index), string(object(tool).name)));
        } else {
          node.items = this.items(message, where);
          if (message.role === "user") node.turn = turn(id, message.content);
          if (message.role === "assistant") this.request(row, message, node, where);
        }
    }
  }

  private items(message: Fields, where: Where): Item[] {
    const { role, content } = message;
    const kind = role === "assistant" ? "assistant" : role === "user" ? "user" : "context";
    if (role === "toolResult") return [item("result", content, where("message", "content"), string(message.toolName))];
    if (!Array.isArray(content)) return [item(kind, content ?? message, content === undefined ? where("message") : where("message", "content"), kind === "context" ? string(role) : undefined)];
    return content.map((block, index) => {
      const fields = object(block);
      const at = (...path: string[]) => where("message", "content", index, ...path);
      switch (fields.type) {
        case "thinking": return item("thinking", fields.thinking, at("thinking"));
        case "toolCall": return call(fields.arguments, at("arguments"), string(fields.name));
        case "image": return image(at());
        default: return item(kind, block, at());
      }
    });
  }

  private request(row: Fields, message: Fields, node: Node, where: Where) {
    const usage = object(message.usage);
    const at = time(message.timestamp) ?? time(row.timestamp);
    const end = time(row.timestamp);
    const reported = number(message.durationMs);
    const { stopReason } = message;
    const request: RequestRow = {
      key: node.id, harness: "pi", turn: node.turn, at, model: string(message.model),
      ms: reported ?? (at && end ? end - at : undefined), ...(reported === undefined && { approximate: true as const }),
      costUsd: number(object(usage.cost).total),
      input: number(usage.input), cacheRead: number(usage.cacheRead), cacheWrite: number(usage.cacheWrite), output: number(usage.output),
      state: stopReason === "error" || stopReason === "aborted" ? "failed" : "done",
    };
    const line = raw(row, where);
    const hidden = array(message.content).some(block => object(block).type === "thinking" && !object(block).thinking);
    this.entries.push({ row: request, output: node.items, compacted: node.compacted, parts: () => {
      const { system, tools, history } = context(node.parent);
      return {
        params: part([], "absent"), system: orAbsent(system), tools: orAbsent(tools), history: part(history, "inferred"),
        output: node.items.length ? part(node.items, ...(hidden ? ["encrypted" as const] : [])) : part([], "noReply"), raw: part([line]),
      };
    } });
    node.compacted = false;
  }
}

/** 从支线的末尾走回开头，得到这次请求之前的内容。 */
function context(last?: Node) {
  const chain: Node[] = [];
  for (let node = last; node; node = node.parent) chain.push(node);
  chain.reverse();
  const system = new Map<string, Item>();
  const tools = new Map<string, Item>();
  let kept: { id: string; items: Item[] }[] = [];
  for (const { id, items, system: sections, tools: added, keepFrom, edits } of chain) {
    for (const [name, section] of sections ?? []) system.set(name, section);
    for (const tool of added ?? []) tools.set(tool.name ?? "", tool);
    if (edits) kept = kept.map(entry => entry.id === edits.target ? { id: entry.id, items: edits.items } : entry);
    if (keepFrom) {
      const from = kept.findIndex(entry => entry.id === keepFrom);
      kept = [{ id, items }, ...(from < 0 ? [] : kept.slice(from))];
    } else kept.push({ id, items });
  }
  return { system: [...system.values()], tools: [...tools.values()], history: kept.flatMap(({ items }) => items) };
}
