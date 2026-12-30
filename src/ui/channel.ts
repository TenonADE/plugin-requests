// 与插件进程通信：每个请求带编号，等对应的回复。
import type { Reply, ToProcess } from "../messages.ts";
import { t } from "./text.ts";

type Ask = Exclude<ToProcess, { type: "list" | "expand" }>;
type WithoutId<T> = T extends { id: number } ? Omit<T, "id"> : never;
type Answer<T extends Reply["type"]> = Extract<Reply, { type: T }>;

const waiting = new Map<number, { resolve(reply: Reply): void; reject(error: Error): void }>();
let nextId = 0;

export const send = (message: ToProcess) => window.tenonPanel.send(message as object as Record<string, never>);

export async function ask<T extends Reply["type"]>(message: WithoutId<Ask>, _reply: T): Promise<Answer<T>> {
  const id = ++nextId;
  return await new Promise<Reply>((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    send({ ...message, id } as Ask).catch(() => {
      waiting.delete(id);
      reject(new Error(t("disconnected")));
    });
  }) as Answer<T>;
}

export function receive(reply: Reply) {
  const pending = waiting.get(reply.id);
  waiting.delete(reply.id);
  if (reply.type === "failed") pending?.reject(new Error(t("failed")));
  else pending?.resolve(reply);
}
