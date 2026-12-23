// 按原生会话 ID 找记录文件。只读，目录和 daemon 用的一致。
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { Harness } from "./messages.ts";

const env = process.env;
const root = (variable: string, ...fallback: string[]) => env[variable] || join(homedir(), ...fallback);

/** 目录不存在或没有权限时当作空的，界面会说明没有找到记录。 */
const names = (directory: string, recursive = false) => readdir(directory, { recursive }).catch((): string[] => []);

export async function locate(harness: Harness, id: string): Promise<string[]> {
  if (!/^[\w-]+$/.test(id)) return [];
  switch (harness) {
    case "claude": {
      const projects = join(root("CLAUDE_CONFIG_DIR", ".claude"), "projects");
      const found: string[] = [];
      for (const project of await names(projects)) {
        const directory = join(projects, project);
        const files = await names(directory);
        if (files.includes(id + ".jsonl")) found.push(join(directory, id + ".jsonl"));
        if (!files.includes(id)) continue;
        const children = join(directory, id, "subagents");
        for (const file of await names(children, true)) {
          if (/\.jsonl(\.record)?$/.test(file)) found.push(join(children, file));
        }
      }
      return found;
    }
    case "codex": {
      const home = root("CODEX_HOME", ".codex");
      for (const directory of [join(home, "sessions"), join(home, "archived_sessions")]) {
        const file = (await names(directory, true)).find(name => name.endsWith(id + ".jsonl") || name.endsWith(id + ".jsonl.zst"));
        if (file) return [join(directory, file)];
      }
      return [];
    }
    case "pi": {
      const sessions = join(root("PI_CODING_AGENT_DIR", ".pi", "agent"), "sessions");
      return (await names(sessions, true)).filter(name => basename(name).endsWith("_" + id + ".jsonl")).map(name => join(sessions, name));
    }
    case "agy": {
      const logs = join(root("ANTIGRAVITY_HOME", ".gemini", "antigravity-cli"), "brain", id, ".system_generated", "logs");
      const files = await names(logs);
      // 旧版只有长内容被截短的那一份。
      const file = ["transcript_full.jsonl", "transcript.jsonl"].find(name => files.includes(name));
      return file ? [join(logs, file)] : [];
    }
    case "grok": {
      const sessions = join(root("GROK_HOME", ".grok"), "sessions");
      for (const group of await names(sessions)) {
        const directory = join(sessions, group, id);
        if ((await names(directory)).includes("chat_history.jsonl")) return [join(directory, "chat_history.jsonl")];
      }
      return [];
    }
  }
}
