import { addedFrom, type Changes, type Difference, type Reply } from "../messages.ts";
import { ask } from "./channel.ts";
import { h } from "./dom.ts";
import { note } from "./items.ts";
import { comparison, sectionName, t } from "./text.ts";

type Content = Extract<Reply, { type: "detail" }>;

function values(item: Difference) {
  const field = (text: string, before: boolean) => h("div", { class: before ? "before" : "after" },
    h("span", {}, () => t(before ? "previousValue" : "nextValue")), h("code", {}, text));
  return h("div", { class: "difference" }, item.path && h("b", {}, item.path),
    (item.before === undefined || item.after === undefined) && h("span", { class: "tag" }, () => t(item.after === undefined ? "removedField" : "addedField")),
    item.before !== undefined && field(item.before, true), item.after !== undefined && field(item.after, false));
}

/** 首次打开时才取具体变化，未记录的字段和历史中断分别提示。 */
export async function drawComparison(element: HTMLElement, { added, changes, sections, row }: Content) {
  if (added.status === "first") return element.replaceChildren(note(() => t("newRequest")));
  const from = addedFrom(added);
  const total = sections.find(section => section.name === "history")!.total;
  const history = h("div", { class: "diff-intro" }, () => from === undefined ? comparison(added.status as "mismatch" | "compacted")
    : from < total ? t("addedCount", total - from) : t("nothingAdded"));
  element.replaceChildren(history, note(() => t("loading")));
  try {
    const { items, more } = Object.values(changes).includes("changed")
      ? await ask({ type: "diff", key: row.key }, "diff") : { items: [], more: false };
    const nodes = (["params", "system", "tools"] as (keyof Changes)[]).map(section => {
      const data = items.filter(item => item.section === section);
      const status = changes[section];
      return h("section", {}, h("h3", {}, () => sectionName(section),
        status === "changed" && h("span", { class: "tag" }, () => t("changed"))),
        ...data.map(values), !data.length && note(() => t(status === "unchanged" ? "noDiff" : more && status === "changed" ? "differencesLimited" : "noData")));
    });
    element.replaceChildren(history, ...nodes);
    if (more) element.append(note(() => t("differencesLimited")));
  } catch (error) {
    element.replaceChildren(history, note((error as Error).message));
  }
}
