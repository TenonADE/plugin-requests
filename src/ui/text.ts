// 界面文字。
import type { Harness, Kind, Note, Section } from "../messages.ts";

const zh = {
  requests: "请求列表", reading: "正在读取记录…", empty: "这个对话还没有请求", emptyDesc: "Agent 开始回复后，每次请求会出现在这里。",
  noFile: "没有找到记录", noFileDesc: "Agent 自己的记录可能已被清理，或还没有写入。",
  remote: "请在另一台电脑上查看", remoteDesc: "这个对话的 Agent 在另一台电脑上运行，请求记录也保存在那里。",
  someRemote: "有一部分在另一台电脑上运行，请到那台电脑查看。", unreadable: "没有认出这份记录里的请求，可以直接看原始记录。",
  older: "显示更早的请求", pick: "选择一次请求查看内容", back: "返回列表", close: "清除",
  rawRecords: "原始记录", badLines: "行无法解析", lines: "行", previous: "显示前面的内容", next: "显示后面的内容",
  search: "在这次请求里查找", searching: "正在查找…", noMatches: "没有找到", moreMatches: "只显示前 200 处",
  copy: "复制", copied: "已复制", more: "继续显示", loading: "正在读取…", failed: "读取失败，请再试一次", disconnected: "连接已断开",
  input: "输入", cacheRead: "缓存命中", cacheWrite: "写入缓存", output: "输出", took: "耗时", about: "约 ", unknownModel: "未知模型",
  subagent: "子 Agent", compact: "压缩上下文", stateFailed: "未完成", stateOpen: "还没有回复", calls: "次合计", noTime: "没有记录时间", chars: "字",
  noTokens: "没有记录 token",
};
const en: Record<keyof typeof zh, string> = {
  requests: "Requests", reading: "Reading records…", empty: "No requests in this chat yet", emptyDesc: "Each request will appear here once the agent starts replying.",
  noFile: "No records found", noFileDesc: "The agent's own records may have been cleaned up, or not written yet.",
  remote: "View this on the other computer", remoteDesc: "This chat's agent runs on another computer, and its request records are kept there.",
  someRemote: "Part of this chat ran on another computer. View those requests there.", unreadable: "No requests were recognized in these records. You can read the raw records instead.",
  older: "Show earlier requests", pick: "Select a request to see what was sent", back: "Back to list", close: "Clear",
  rawRecords: "Raw records", badLines: "lines couldn't be read", lines: "lines", previous: "Show what comes before", next: "Show what comes after",
  search: "Find in this request", searching: "Searching…", noMatches: "No matches", moreMatches: "Showing the first 200 matches",
  copy: "Copy", copied: "Copied", more: "Show more", loading: "Loading…", failed: "Couldn't read this. Please try again", disconnected: "Disconnected",
  input: "Input", cacheRead: "Cache read", cacheWrite: "Cache write", output: "Output", took: "Time", about: "about ", unknownModel: "Unknown model",
  subagent: "Subagent", compact: "Context compaction", stateFailed: "Not finished", stateOpen: "No reply yet", calls: "requests in total", noTime: "No time recorded", chars: "chars",
  noTokens: "No tokens recorded",
};

const sections: Record<"zh" | "en", Record<Section, string>> = {
  zh: { params: "请求参数", system: "系统提示", tools: "工具清单", history: "历史消息", output: "模型回复", raw: "原始记录" },
  en: { params: "Parameters", system: "System prompt", tools: "Tools", history: "Message history", output: "Model reply", raw: "Raw records" },
};
const kinds: Record<"zh" | "en", Record<Kind, string>> = {
  zh: { params: "参数", system: "系统提示", tool: "工具", user: "用户", assistant: "回复", thinking: "思考", call: "调用工具", result: "工具结果",
    context: "附加内容", image: "图片", raw: "原始行", missing: "没有原文" },
  en: { params: "Parameters", system: "System", tool: "Tool", user: "User", assistant: "Reply", thinking: "Thinking", call: "Tool call", result: "Tool result",
    context: "Added context", image: "Image", raw: "Raw line", missing: "Not recorded" },
};
const notes: Record<"zh" | "en", Record<Note, string>> = {
  zh: {
    absent: "这个 Agent 的记录里没有", inferred: "记录没有逐次写明发送了哪些消息。下面是对话记录里在它之前的内容，实际发送的可能不同。",
    placeholders: "发送时有少数位置换成了占位标记，这里显示原文。", otherModel: "这份系统提示是对话开始时为另一个模型保存的，实际发送的可能不同。",
    encrypted: "部分思考只有加密内容，无法显示。", noReply: "没有记录到回复", turnTotal: "这个 Agent 只记录整轮的 token 合计，显示在每轮的最后一次请求上。",
    range: "压缩时会带上当时的对话，记录里只写了范围，没有逐条列出。下面是额外附上的内容。",
  },
  en: {
    absent: "Not in this agent's records", inferred: "The records don't list which messages each request sent. This is the conversation recorded before it, and what was sent may differ.",
    placeholders: "A few places were replaced with placeholders when sent. The original text is shown here.", otherModel: "This system prompt was saved for a different model when the chat started. What was sent may differ.",
    encrypted: "Some thinking is only stored encrypted and can't be shown.", noReply: "No reply was recorded", turnTotal: "This agent only records token totals per turn. They are shown on the last request of each turn.",
    range: "Compaction sends the conversation so far. The records only give its range, not each message. Below is what was added to it.",
  },
};
export const harnessNames: Record<Harness, string> = { claude: "Claude", codex: "Codex", pi: "Pi", agy: "agy", grok: "Grok" };

const locale = () => window.tenonPanel.environment.locale;
export type TextKey = keyof typeof zh;
export const t = (key: TextKey) => (locale() === "zh" ? zh : en)[key];
export const sectionName = (section: Section) => sections[locale()][section];
export const kindName = (kind: Kind) => kinds[locale()][kind];
export const noteText = (note: Note) => notes[locale()][note];

const language = () => locale() === "zh" ? "zh-CN" : "en-US";
export const tokens = (value: number) => value < 1000 ? String(value) : value < 1e6 ? (value / 1000).toFixed(value < 1e4 ? 1 : 0) + "k" : (value / 1e6).toFixed(1) + "M";
export const count = (value: number) => value.toLocaleString(language());
export const duration = (ms: number) => ms < 60_000 ? (ms / 1000).toFixed(1) + "s" : `${Math.floor(ms / 60_000)}m ${Math.round(ms % 60_000 / 1000)}s`;
export const clock = (at: number) => new Date(at).toLocaleTimeString(language(), { hour12: false });
export const day = (at: number) => new Date(at).toLocaleDateString(language(), { month: "short", day: "numeric" });
