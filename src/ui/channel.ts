// 与插件进程通信：每个请求带编号，等对应的回复。
import type { Reply, ToProcess } from "../messages.ts";
import { t } from "./text.ts";

type Ask = Exclude<ToProcess, { type: "list" }>;
type WithoutId<T> = T extends { id: number } ? Omit<T, "id"> : never;
type Answer<T extends Reply["type"]> = Extract<Reply, { type: T }>;

const waiting = new Map<number, PromiseWithResolvers<Reply>>();
let nextId = 0;

export const send = (message: ToProcess) => window.tenonPanel.send(message as object as Record<string, never>);

export async function ask<T extends Reply["type"]>(message: WithoutId<Ask>, _reply: T): Promise<Answer<T>> {
  const id = ++nextId;
  const pending = Promise.withResolvers<Reply>();
  waiting.set(id, pending);
  send({ ...message, id } as Ask).catch(() => {
    waiting.delete(id);
    pending.reject(new Error(t("disconnected")));
  });
  return await pending.promise as Answer<T>;
}

export function receive(reply: Reply) {
  const pending = waiting.get(reply.id);
  waiting.delete(reply.id);
  if (reply.type === "failed") pending?.reject(new Error(t("failed")));
  else pending?.resolve(reply);
}
