// 插件进程入口：stdio JSON-RPC。
import { createInterface } from "node:readline";
import type { PluginRpcId, PluginRpcMessage } from "@tenonade/protocol/plugin-rpc";
import type { ToProcess } from "./messages.ts";
import { Panel, type Host } from "./panel.ts";

const write = (message: PluginRpcMessage) => process.stdout.write(JSON.stringify(message) + "\n");

const waiting = new Map<PluginRpcId, PromiseWithResolvers<unknown>>();
let nextId = 0;

function call(message: { method: "host.request" | "host.panelMessage"; params: object }) {
  const id = ++nextId;
  const reply = Promise.withResolvers<unknown>();
  waiting.set(id, reply);
  write({ jsonrpc: "2.0", id, ...message } as PluginRpcMessage);
  return reply.promise;
}

const panels = new Map<string, Panel>();

const host = (streamId: string): Host => ({
  request: command => call({ method: "host.request", params: { command } }),
  push: payload => call({ method: "host.panelMessage", params: { streamId, payload } }),
  // 只写错误信息，不含记录内容。
  log: message => write({ jsonrpc: "2.0", method: "log", params: { level: "warn", message } }),
});

for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line) as PluginRpcMessage;
  if (!("method" in message)) {
    const reply = waiting.get(message.id!);
    waiting.delete(message.id!);
    if ("error" in message) reply?.reject(new Error(message.error.message));
    else reply?.resolve(message.result);
    continue;
  }
  switch (message.method) {
    case "initialize": case "shutdown":
      write({ jsonrpc: "2.0", id: message.id, result: null });
      break;
    case "panel.open": {
      const { streamId, context, state } = message.params;
      write({ jsonrpc: "2.0", id: message.id, result: null });
      panels.set(streamId, new Panel(host(streamId), context, !!state && typeof state === "object" && !Array.isArray(state) && state.basic === true));
      break;
    }
    case "panel.message": {
      const { streamId, payload } = message.params;
      // 面板关闭后发送会失败，不用处理。
      panels.get(streamId)?.receive(payload as object as ToProcess).catch(() => {});
      break;
    }
    case "panel.close":
      panels.get(message.params.streamId)?.close();
      panels.delete(message.params.streamId);
      break;
    default:
      if ("id" in message) write({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Unknown method" } });
  }
}

// 宿主断开后，定时器仍会让进程活着。
process.exit();
