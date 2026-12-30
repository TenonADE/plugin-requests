// 界面文字。
import type { Harness, Kind, Note, Section } from "../messages.ts";

/** {} 换成传入的值。英文用 | 分开单数和复数。 */
const zh = {
  mainAgent: "主 Agent",
  agent: "子 Agent",
  turnUnnamed: "未命名轮次",
  generation: "生成",
  generationSpeed: "生成速度",
  latency: "首字",
  latencyMedian: "首字中位数",
  timings: "耗时分析",
  toolsTime: "执行工具",
  approvals: "等待确认",
  modelTime: "模型",
  parallelNote: "同一时间可能有多项在运行，耗时不累加。请求位置按记录估算，留白表示没有计时。",
  trend: "上下文变化",
  contextLabel: "按主线请求的输入量绘制，点选查看这次请求。",
  trendBrief: "主线请求输入",
  partial: "部分数据",
  failedFilter: "异常",
  spike: "增长最多",
  slowest: "首字最慢",
  slowRate: "生成最慢",
  filter: "定位请求",
  compare: "与上次对比",
  addedField: "新增", removedField: "已移除",
  previousValue: "上次",
  nextValue: "本次",
  noDiff: "与上次相比没有变化",
  newRequest: "这是该记录的首次请求",
  addedCount: "本次新增 {} 条消息",
  differencesLimited: "只展示前 100 处变化。",
  noData: "没有可比较的数据",
  allRequests: "跨请求查找",
  matchRequest: "查看这次请求",
  cost: "费用",
  tokensUsed: "累计输入",
  threadCount: "{} 个子 Agent",
  requests: "请求列表", reading: "正在读取记录…", empty: "这个对话还没有请求", emptyDesc: "Agent 开始回复后，每次请求会出现在这里。",
  noFile: "没有找到记录", noFileDesc: "Agent 自己的记录可能已被清理，或还没有写入。",
  remote: "请在另一台电脑上查看", remoteDesc: "这个对话的 Agent 在另一台电脑上运行，请求记录也保存在那里。",
  someRemote: "有一部分在另一台电脑上运行，请到那台电脑查看。", unreadable: "没有认出这份记录里的请求，可以直接看原始记录。",
  older: "显示更早的", pick: "选择一次请求查看内容", back: "返回列表",
  count: "{} 次请求", loaded: "已加载 {} 次请求", colon: "：",
  taskDone: "后台任务结束", taskFailed: "后台任务失败", receipt: "委派交回", approval: "委派等待审批", continued: "自动继续",
  tidied: "整理了上下文", switched: "换成 {}", misses: "{} 次缓存没命中", failures: "{} 次未完成",
  request: "请求", took: "用时", speedUnit: "token/秒", steps: "共 {} 步", reply: "回复", outputTokens: "输出", hitRate: "缓存命中", context: "上下文",
  thisRequest: "这次请求", place: "第 {} 次",
  subagent: "子 Agent", compact: "压缩上下文", stateFailed: "未完成", stateOpen: "还没有回复", cacheMiss: "缓存没命中",
  unknownModel: "未知模型", noTime: "没有记录时间", rawRecords: "原始记录", files: "{} 份", badLines: "{} 行无法解析", lines: "{} 行",
  locating: "正在查找这次请求…", notLocated: "没有找到这次请求", notLocatedDesc: "它的记录可能已被清理，或者还没有写入。", showList: "查看请求列表",
  earlierRequest: "上一次请求", laterRequest: "下一次请求",
  speedName: "速度", speed: "{} token/秒", waiting: "等首字 {}", input: "输入", hit: "缓存命中 {}", fresh: "新输入 {}", uncached: "没走缓存 {}", cacheWrite: "写入缓存 {}",
  calls: "{} 次请求合计", missing: "没有记录",
  added: "新发给模型的内容", nothingAdded: "和上一次请求相比没有新增内容。", addedInferred: "记录没有写明每次发送了什么，这里按先后推断，实际发送的可能不同。",
  full: "完整内容", changed: "有变化", items: "{} 条", chars: "{} 字", noText: "没有原文",
  previous: "显示前面的内容", next: "显示后面的内容", more: "继续显示", expand: "展开全文（{} 字）", collapse: "收起",
  find: "查找", search: "在这次请求里查找", searching: "正在查找…", noMatches: "没有找到", moreMatches: "只显示前 200 处",
  copy: "复制", loading: "正在读取…", failed: "读取失败，请再试一次", disconnected: "连接已断开",
};
const en: Record<keyof typeof zh, string> = {
  mainAgent: "Main agent",
  agent: "Subagent",
  turnUnnamed: "Untitled turn",
  generation: "Generation",
  generationSpeed: "Generation speed",
  latency: "First token",
  latencyMedian: "Median first token",
  timings: "Timing",
  toolsTime: "Tools",
  approvals: "Approval",
  modelTime: "Model",
  parallelNote: "Concurrent work overlaps. Request positions are approximate. Blank periods have no timing.",
  trend: "Context trend",
  contextLabel: "Main request input sizes. Choose a point to inspect its request.",
  trendBrief: "Main request input",
  partial: "Partial",
  failedFilter: "Issues",
  spike: "Most growth",
  slowest: "Longest wait",
  slowRate: "Slowest rate",
  filter: "Find a request",
  compare: "Compare",
  addedField: "Added", removedField: "Removed",
  previousValue: "Previous",
  nextValue: "Current",
  noDiff: "No changes",
  newRequest: "First request in this record",
  addedCount: "{} new messages",
  differencesLimited: "Showing the first 100 changes.",
  noData: "No comparable data",
  allRequests: "Search across requests",
  matchRequest: "Open request",
  cost: "Cost",
  tokensUsed: "Total input",
  threadCount: "{} subagents",
  requests: "Requests", reading: "Reading records…", empty: "No requests in this chat yet", emptyDesc: "Each request will appear here once the agent starts replying.",
  noFile: "No records found", noFileDesc: "The agent's own records may have been cleaned up, or not written yet.",
  remote: "View this on the other computer", remoteDesc: "This chat's agent runs on another computer, and its request records are kept there.",
  someRemote: "Part of this chat ran on another computer. View those requests there.", unreadable: "No requests were recognized in these records. You can read the raw records instead.",
  older: "Show earlier", pick: "Select a request to see what was sent", back: "Back to list",
  count: "{} request|{} requests", loaded: "{} request loaded|{} requests loaded", colon: ": ",
  taskDone: "Background task ended", taskFailed: "Background task failed", receipt: "Delegation returned", approval: "Delegation waiting for approval", continued: "Continued automatically",
  tidied: "Context tidied up", switched: "Switched to {}", misses: "Cache missed|Cache missed {} times", failures: "{} not finished",
  request: "Request", took: "Time", speedUnit: "tokens/s", steps: "{} step|{} steps", reply: "Reply", outputTokens: "Output", hitRate: "From cache", context: "Context",
  thisRequest: "This request", place: "Request {}",
  subagent: "Subagent", compact: "Context compaction", stateFailed: "Not finished", stateOpen: "No reply yet", cacheMiss: "Cache missed",
  unknownModel: "Unknown model", noTime: "No time recorded", rawRecords: "Raw records", files: "{} file|{} files", badLines: "{} line couldn't be read|{} lines couldn't be read", lines: "{} line|{} lines",
  locating: "Looking for this request…", notLocated: "Couldn't find this request", notLocatedDesc: "Its record may have been cleaned up, or not written yet.", showList: "Show all requests",
  earlierRequest: "Previous request", laterRequest: "Next request",
  speedName: "Speed", speed: "{} tokens/s", waiting: "First token {}", input: "Input", hit: "{} from cache", fresh: "New {}", uncached: "Not cached {}", cacheWrite: "Written to cache {}",
  calls: "Total of {} requests", missing: "Not recorded",
  added: "Newly sent to the model", nothingAdded: "Nothing new since the previous request.", addedInferred: "The records don't say what each request sent. This is inferred from the order, and what was sent may differ.",
  full: "Everything sent", changed: "Changed", items: "{} item|{} items", chars: "{} char|{} chars", noText: "Not recorded",
  previous: "Show what comes before", next: "Show what comes after", more: "Show more", expand: "Show all ({} chars)", collapse: "Show less",
  find: "Find", search: "Find in this request", searching: "Searching…", noMatches: "No matches", moreMatches: "Showing the first 200 matches",
  copy: "Copy", loading: "Loading…", failed: "Couldn't read this. Please try again", disconnected: "Disconnected",
};

const sections: Record<"zh" | "en", Record<Section, string>> = {
  zh: { params: "请求参数", system: "系统提示", tools: "工具清单", history: "历史消息", output: "模型回复", raw: "原始记录" },
  en: { params: "Parameters", system: "System prompt", tools: "Tools", history: "Message history", output: "Model reply", raw: "Raw records" },
};
const kinds: Record<"zh" | "en", Record<Kind, string>> = {
  zh: { params: "参数", system: "系统提示", tool: "工具", user: "用户", assistant: "回复", thinking: "思考", call: "调用", result: "结果",
    context: "附加内容", image: "图片", raw: "原始行", missing: "没有原文" },
  en: { params: "Parameters", system: "System", tool: "Tool", user: "User", assistant: "Reply", thinking: "Thinking", call: "Call", result: "Result",
    context: "Added context", image: "Image", raw: "Raw line", missing: "Not recorded" },
};
const notes: Record<"zh" | "en", Record<Note, string>> = {
  zh: {
    absent: "这个 Agent 的记录里没有", inferred: "记录没有逐次写明发送了哪些消息。下面是对话记录里在它之前的内容，实际发送的可能不同。",
    placeholders: "发送时有少数位置换成了占位标记，这里显示原文。", otherModel: "这份系统提示是对话开始时为另一个模型保存的，实际发送的可能不同。",
    encrypted: "有些思考没有保存原文。", noReply: "没有记录到回复", turnTotal: "这个 Agent 只记录整轮的 token 合计，显示在每轮的最后一次请求上。",
    range: "压缩时会带上当时的对话，记录里只写了范围，没有逐条列出。下面是额外附上的内容。",
  },
  en: {
    absent: "Not in this agent's records", inferred: "The records don't list which messages each request sent. This is the conversation recorded before it, and what was sent may differ.",
    placeholders: "A few places were replaced with placeholders when sent. The original text is shown here.", otherModel: "This system prompt was saved for a different model when the chat started. What was sent may differ.",
    encrypted: "Some thinking wasn't saved as readable text.", noReply: "No reply was recorded", turnTotal: "This agent only records token totals per turn. They are shown on the last request of each turn.",
    range: "Compaction sends the conversation so far. The records only give its range, not each message. Below is what was added to it.",
  },
};
const comparisons: Record<"zh" | "en", Record<"compacted" | "mismatch", string>> = {
  zh: { compacted: "上下文刚压缩过，不和上一次请求比较。", mismatch: "和上一次请求对不上，无法比较。" },
  en: { compacted: "The context was just compacted, so this isn't compared with the previous request.",
    mismatch: "This doesn't line up with the previous request, so they can't be compared." },
};
export const harnessNames: Record<Harness, string> = { claude: "Claude", codex: "Codex", pi: "Pi", agy: "agy", grok: "Grok" };

const locale = () => window.tenonPanel?.environment.locale ?? (document.documentElement.lang === "zh" ? "zh" : "en");
export type TextKey = keyof typeof zh;
export function t(key: TextKey, value: number | string = "") {
  const [one = "", many = one] = (locale() === "zh" ? zh : en)[key].split("|");
  return (value === 1 ? one : many).replace("{}", () => typeof value === "number" ? count(value) : value);
}
export const sectionName = (section: Section) => sections[locale()][section];
export const kindName = (kind: Kind) => kinds[locale()][kind];
export const noteText = (note: Note) => notes[locale()][note];
export const comparison = (status: keyof typeof comparisons.zh) => comparisons[locale()][status];
/** MCP 工具的内部名写成“服务: 工具”。 */
export const toolName = (name: string) => name.replace(/^mcp__(.+?)__(.+)$/u, "$1: $2");
export const toolNames = (values: string[]) => values.map(toolName).join(locale() === "zh" ? "、" : ", ");
/** 一行摘要里不留 Markdown 记号。 */
export const plain = (text: string) => text.replace(/\[([^\]]+)\]\([^)\s]*\)/gu, "$1").replace(/\*\*|`|^#+ /gu, "");

const language = () => locale() === "zh" ? "zh-CN" : "en-US";
export const tokens = (value: number) => value < 1000 ? String(value) : value < 1e6 ? (value / 1000).toFixed(value < 1e4 ? 1 : 0) + "k" : (value / 1e6).toFixed(1) + "M";
export const count = (value: number) => value.toLocaleString(language());
export const rate = (value: number) => t("speed", value < 10 ? Math.round(value * 10) / 10 : Math.round(value));
export function duration(ms: number) {
  const [minute, second] = locale() === "zh" ? [" 分 ", " 秒"] : ["m ", "s"];
  if (ms < 100) return Math.round(ms) + (locale() === "zh" ? " 毫秒" : "ms");
  if (ms < 59_950) return (ms / 1000).toFixed(1) + second;
  const seconds = Math.round(ms / 1000);
  return Math.floor(seconds / 60) + minute + seconds % 60 + second;
}
export const percent = (value: number) => Math.round(value * 100) + "%";
export const minute = (at: number) => new Date(at).toLocaleTimeString(language(), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const clock = (at: number) => new Date(at).toLocaleTimeString(language(), { hour12: false });
export const day = (at: number) => new Date(at).toLocaleDateString(language(), { month: "short", day: "numeric" });
