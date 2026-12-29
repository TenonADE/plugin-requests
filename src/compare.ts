import { isDeepStrictEqual } from "node:util";
import type { Added, Change, Changes, Section } from "./messages.ts";
import type { Entry, Item, Part } from "./records/record.ts";
import { values } from "./source.ts";

function added(entry: Entry, history: Part, before?: Part): Added {
  if (entry.compacted) return { status: "compacted" };
  if (!before) return { status: "first" };
  // 解析器复用同一条历史的 Item，前缀不一致说明有改写、回退或缺失。
  if (history.notes.includes("range") || before.notes.includes("range") ||
      before.items.some((item, index) => history.items[index] !== item)) return { status: "mismatch" };
  // 上一次的回复也会带上，它已经在那一次里显示过。
  let from = before.items.length;
  while (["assistant", "thinking", "call"].includes(history.items[from]?.kind ?? "")) from++;
  return { status: "added", from };
}

async function comparable(items: Item[]) {
  const result: unknown[] = [];
  for await (const { index, value } of values(items)) {
    // Claude 的压缩请求把选取的消息范围和摘要也放在 sent 里。
    if (items[index]!.kind === "params" && value && typeof value === "object" && !Array.isArray(value)) {
      const { turns: _turns, from: _from, cutDigest: _cut, digest: _digest, ...params } = value;
      result[index] = params;
    } else result[index] = value;
  }
  return result;
}

async function change(current: Part, before?: Part): Promise<Change> {
  if (!before || before.notes.includes("absent") || current.notes.includes("absent")) return "unknown";
  const a = current.items, b = before.items;
  if (a.length !== b.length || a.some((item, i) => item.name !== b[i]!.name)) return "changed";
  if (a.every((item, i) => item === b[i])) return "unchanged";
  return isDeepStrictEqual(await comparable(a), await comparable(b)) ? "unchanged" : "changed";
}

export async function compare(entry: Entry, parts: Record<Section, Part>, previous?: Entry) {
  const before = previous?.parts();
  const changes: Changes = {
    system: await change(parts.system, before?.system),
    tools: await change(parts.tools, before?.tools),
    params: await change(parts.params, before?.params),
  };
  return { added: added(entry, parts.history, before?.history), changes };
}
