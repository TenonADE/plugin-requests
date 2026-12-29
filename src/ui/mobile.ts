// 每个通道配一份页面。宿主固定对话和插件，只接收本地打包的页面发出的消息。
import type { PluginRequestLink } from "@tenonade/protocol";
import type { JsonValue, PanelEnvironment, PanelFromPage, PanelToPage, TenonPanel } from "@tenonade/protocol/panel";
import type { ToPage } from "../messages.ts";

type Init = { type: "init"; environment: PanelEnvironment; target?: PluginRequestLink; state?: { selected: string; limit: number } };
type Incoming = PanelToPage | Init | { type: "back" };

declare global {
  interface Window {
    TenonPanel?: { postMessage(message: string): void };
    panelReceive(message: Incoming): void;
    copyRequestText?(text: Promise<string>): Promise<void>;
    /** 手机只看“这次请求”，完整内容和原始记录留给电脑。 */
    briefRequests?: true;
  }
}

function post(message: PanelFromPage | { type: "loaded" | "ready" | "close" | "failed" } | { type: "copy"; text: string; id: number }) {
  const data = JSON.stringify(message);
  if (window.TenonPanel) window.TenonPanel.postMessage(data);
  else window.parent.postMessage(data, "*");
}

let environment: PanelEnvironment;
let onEnvironment: Parameters<TenonPanel["onEnvironment"]>[0];
let onMessage: Parameters<TenonPanel["onMessage"]>[0];
let onOpen: Parameters<TenonPanel["onOpen"]>[0];
let direct = false;
let located: string | null = null;
let firstRead: number;
let locating = false;
let limit = 0;
let count = 0;
let nextId = 0;
const waiting = new Map<number, { resolve(): void; reject(): void }>();

function send(message: { type: "send"; payload: JsonValue } | { type: "copy"; text: string }) {
  const id = ++nextId;
  return new Promise<void>((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    post({ ...message, id });
  });
}

function apply(env: PanelEnvironment) {
  environment = env;
  const root = document.documentElement;
  root.lang = env.locale;
  root.style.colorScheme = env.appearance;
  for (const [key, value] of Object.entries(env.theme)) root.style.setProperty(key, value);
  onEnvironment?.(env);
}

async function install({ environment: env, target, state }: Init) {
  if (window.tenonPanel) return;
  apply(env);
  direct = !!target;
  window.briefRequests = true;
  window.copyRequestText = async text => send({ type: "copy", text: await text });
  window.tenonPanel = {
    ready: Promise.resolve({ context: {}, state }),
    get environment() { return environment; },
    send: payload => send({ type: "send", payload }),
    onMessage(listener) { onMessage = listener; },
    onEnvironment(listener) { onEnvironment = listener; },
    onOpen(listener) { onOpen = listener; },
    update({ state }) {
      // 直接进入的那次在重连后重新按用量定位，其他选择沿用面板的行标识。
      const { selected } = state as { selected: string };
      post({ type: "update", change: { state: selected === located ? null : { selected, limit } } });
    },
    open() {},
  };
  await import("./panel.ts");
  // 电脑接受了打开，但插件没有给出首批数据或定位结果时，也能重试。
  locating = !!target && !state;
  firstRead = window.setTimeout(() => post({ type: "failed" }), 60_000);
  post({ type: "ready" });
  if (state) await send({ type: "send", payload: { type: "list", limit: state.limit } });
  else if (target) onOpen(target);
}

window.panelReceive = message => {
  switch (message.type) {
    case "init": return void install(message).catch(() => post({ type: "failed" }));
    case "environment": return apply(message.environment);
    case "back":
      if (direct || document.body.dataset.view !== "detail" || getComputedStyle(document.querySelector("nav")!).visibility === "visible") {
        return post({ type: "close" });
      }
      document.querySelector<HTMLButtonElement>(".back")!.click();
      post({ type: "update", change: { state: null } });
      break;
    case "sent": {
      const pending = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) pending?.reject();
      else pending?.resolve();
      break;
    }
    case "message": {
      const data = message.payload as object as ToPage;
      if (data.type === "located") located = data.key;
      if (data.type === "remote" || data.type === "failed" || data.type === "located" ||
          (!locating && data.type === "list" && !data.more)) clearTimeout(firstRead);
      if (data.type === "list") {
        count += data.rows.length;
        if (!data.more) {
          limit = count;
          count = 0;
        }
      }
      onMessage(message.payload);
      post({ type: "received" });
      break;
    }
  }
};
if (window.parent !== window) window.addEventListener("message", event => {
  if (event.source === window.parent && typeof event.data === "string") window.panelReceive(JSON.parse(event.data) as Incoming);
});
post({ type: "loaded" });
