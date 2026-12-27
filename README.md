# plugin-requests

Tenon 的“请求”插件。在桌面端右侧边栏查看当前对话向模型发出的每次请求，只读。打开面板时才启动，不注入工具或说明，不联网。

## 功能

- **列表**：时间、模型、耗时、输入、缓存命中和输出 token。包含子任务和压缩上下文的请求，Agent 写入新记录后自动更新。
- **内容**：请求参数、系统提示、工具清单、历史消息（含工具结果和思考）、模型回复和对应的原始行。分段折叠，长内容点开才读取，可以查找和复制。
- **原始记录**：逐行查看 Agent 自己的记录文件。认不出的行会计数，也能在这里看到。
- 对话的 Agent 在另一台电脑上运行时，提示到那台电脑查看。

## 能看到什么

内容来自各 Agent 自己的本机记录。记录里没有的会写明没有，推断出的会注明。

| Agent | 位置 | 系统提示、工具 | 历史消息 | token 和耗时 | 看不到或不准确的 |
| --- | --- | --- | --- | --- | --- |
| Claude | `~/.claude/projects` | 有 | 按请求清单还原，与发送的一致 | 有 | 旧记录没有请求清单，历史按先后推断。少数位置发送时换成了占位标记。压缩请求只写了范围。部分思考没有原文 |
| Codex | `~/.codex/sessions`、`archived_sessions` | 有，旧版没有工具清单 | 按记录标出的范围 | 有，耗时由前后记录推算 | 没有请求参数。思考多数加密。系统提示可能是为开始时的另一个模型保存的 |
| Pi | `~/.pi/agent/sessions` | 有，旧版没有 | 沿对话分支推断 | 有 | 没有请求参数 |
| agy | `~/.gemini/antigravity-cli/brain` | 没有 | 按步骤推断 | 部分版本有 token，没有耗时 | 没有请求参数 |
| Grok | `~/.grok/sessions` | 有 | 按先后推断 | 只有整轮合计，显示在每轮最后一次请求上 | 没有请求参数。思考多数加密。压缩或回退后，之前的请求不再保留 |

设置过 `CLAUDE_CONFIG_DIR`、`CODEX_HOME`、`PI_CODING_AGENT_DIR`、`ANTIGRAVITY_HOME`、`GROK_HOME` 时使用相应目录。

## 实现要点

- 用对话快照和用量记录里的原生会话 ID 找文件，网页只传请求 ID、段落和序号，不能指定路径。
- 记录按行流式读取，内存里只保留每行的位置和摘要，正文按位置重新读。追加的内容接着读，文件重写后从头读。
- 只读取记录，不写入各 Agent 的目录，日志里不含内容。

## 结构

- `src/main.ts`、`src/panel.ts`：插件进程，处理协议消息。
- `src/source.ts`、`src/lines.ts`、`src/locate.ts`：找文件、增量索引、按位置取正文。
- `src/records/`：五种 Agent 各自的解析。
- `src/messages.ts`：网页和进程之间的消息。
- `src/ui/`：面板网页。

## 开发

用 Node 24 和 pnpm，按 `protocol/`、`daemon/`、`desktop/`、`plugins/requests/` 并排检出，先构建协议。

```sh
pnpm install
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

构建结果在 `package/`，随 daemon 发行。端到端测试使用同级已构建的 desktop，以及用 `pnpm build:bundled` 构建的 daemon。它在临时目录里运行，记录都是自编的，截图写到系统临时目录下的 `tn-w2-usage-plugins/`。并行跑多份测试时，给每份设置不同的 `TMPDIR`。

```sh
pnpm e2e
```
