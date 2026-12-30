import { expect, test, type Page } from "../../../../desktop/node_modules/@playwright/test/index.mjs";
import { AGY, agy, CLAUDE, claude, CODEX, codex, GROK, grok, PI, pi } from "../fixtures";
import { tenon } from "../../../../desktop/e2e/desktop";
import { call, Conversation, result, text, type Step } from "./session";
import { language, run, shot } from "./setup";

const key = process.platform === "darwin" ? "Meta" : "Control";
const side = (page: Page) => page.getByRole("complementary", { name: "右侧边栏" });
const web = (page: Page) => page.locator("aside iframe").filter({ visible: true }).contentFrame();
const rows = (page: Page) => web(page).locator(".row");
const heads = (page: Page) => web(page).locator(".group-head");
const tab = (page: Page, name: string) => web(page).getByRole("button", { name, exact: true }).click();
const section = (page: Page, name: string) => web(page).locator(`[data-section=${name}]`);
const fold = (page: Page, name: string) => section(page, name).locator(".fold-head").first();
const open = async (page: Page, name: string) => {
  await page.getByRole("navigation").getByText(name, { exact: true }).click();
  // 每个任务的侧栏分别打开。
  await page.keyboard.press(`${key}+Backslash`);
  await side(page).getByRole("button", { name: "请求", exact: true }).click();
};
const top = async (locator: ReturnType<typeof rows>) => Math.round((await locator.boundingBox())!.y);
const overflow = (page: Page) => web(page).locator("html").evaluate(element => element.scrollWidth - element.clientWidth);

test("五种 Agent 的请求都能打开，没有的内容写明没有，宽窄、深浅和英文界面", async () => {
  await run(home => { for (const write of [claude, codex, pi, agy, grok]) write(home); },
    { claude: CLAUDE, codex: CODEX, pi: PI, agy: AGY, grok: GROK }, async page => {
      await open(page, "claude");
      await expect(rows(page)).toHaveCount(5);
      await shot(page, "requests-list");

      await heads(page).filter({ hasText: "看看 README" }).click();
      await rows(page).filter({ hasText: "这是示例项目" }).click();
      await expect(section(page, "output")).toContainText("这是示例项目");
      await expect(section(page, "system")).toBeHidden();
      await tab(page, "完整内容");
      await expect(section(page, "output")).toBeHidden();
      await fold(page, "system").click();
      await fold(page, "history").click();
      await expect(section(page, "history")).toContainText("没有原文");
      await shot(page, "requests-detail");
      await section(page, "history").getByRole("button", { name: /Read/ }).last().click();
      await expect(section(page, "history")).toContainText("# 示例");
      await web(page).getByRole("button", { name: "查找" }).click();
      await web(page).getByRole("textbox", { name: "在这次请求里查找" }).fill("示例");
      await expect(web(page).locator(".match")).toHaveCount(2);
      await shot(page, "requests-search");
      // 切换深浅和语言时，查找和展开的内容都还在。
      const kept = web(page).locator(".match .item-body pre").last();
      await web(page).locator(".match .item-head").last().click();
      await expect(kept).toHaveText("这是示例项目");
      await kept.evaluate(element => { element.dataset.kept = "yes"; });
      await page.evaluate(() => window.tenon!.setTheme({ appearance: "dark" }));
      await expect(web(page).locator("html")).toHaveAttribute("data-appearance", "dark");
      await expect(kept).toHaveAttribute("data-kept", "yes");
      await expect(web(page).getByRole("textbox", { name: "在这次请求里查找" })).toHaveValue("示例");
      await page.evaluate(() => window.tenon!.setTheme({ appearance: "light" }));
      await language(page, "English");
      await expect(web(page).getByRole("textbox", { name: "Find in this request" })).toHaveValue("示例");
      await expect(web(page).locator(".match-section").last()).toHaveText("Model reply");
      await expect(kept).toHaveAttribute("data-kept", "yes");
      await expect(kept).toBeVisible();
      await shot(page, "requests-search-en");
      await language(page, "中文");
      await web(page).getByRole("textbox", { name: "在这次请求里查找" }).press("Escape");
      await expect(web(page).getByRole("textbox")).toBeHidden();
      // 分段的展开状态和里面的内容也一样。
      await expect(section(page, "history")).toContainText("# 示例");

      const count: [string, number][] = [["codex", 2], ["pi", 3], ["agy", 2], ["grok", 2]];
      for (const [name, total] of count) {
        await open(page, name);
        await expect(rows(page)).toHaveCount(total);
        await rows(page).last().click();
        await expect(section(page, "output")).toBeVisible();
        await shot(page, "requests-" + name);
      }

      await page.getByRole("navigation").getByText("agy", { exact: true }).click();
      // 切回来时还停在刚才看的请求上。
      await tab(page, "完整内容");
      await expect(section(page, "system")).toContainText("这个 Agent 的记录里没有");
      await tab(page, "这次请求");
      await side(page).getByRole("button", { name: "最大化" }).click();
      await page.evaluate(() => window.tenon!.setTheme({ appearance: "dark" }));
      await expect(web(page).locator("html")).toHaveAttribute("data-appearance", "dark");
      await shot(page, "requests-wide-dark");
      await page.evaluate(() => window.tenon!.setTheme({ appearance: "light" }));
      await shot(page, "requests-wide");
      await side(page).getByRole("button", { name: "还原" }).click();

      const handle = side(page).getByRole("separator", { name: "调整右侧边栏宽度" });
      await handle.focus();
      for (let n = 0; n < 16; n++) await handle.press("ArrowRight");
      await expect.poll(async () => (await side(page).boundingBox())!.width).toBe(320);
      expect(await overflow(page)).toBe(0);
      await shot(page, "requests-narrow");
      await language(page, "English");
      await expect(web(page).getByText("Model reply")).toBeVisible();
      expect(await overflow(page)).toBe(0);
      await shot(page, "requests-narrow-en");
      await web(page).locator(".back").click();
      await web(page).getByRole("button", { name: /^Raw records/ }).click();
      await web(page).locator(".files .file").first().click();
      await expect(web(page).locator(".items")).toBeVisible();
      await shot(page, "requests-raw-en");
    });
});

const T = new Date(2026, 11, 27, 23, 58).getTime();
const list = Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 条`).join("\n");
const read = [call("t1", "Read", { path: "a.ts" }), call("t2", "Bash", { command: "ls" })];

test("一轮一行从旧到新，点开看每次请求，再看数字、回复和新增内容，刷新时不打断", async () => {
  const steps: Step[] = [
    { at: T, user: "整理列表", reply: read, usage: [2, 9000, 1000, 700], ms: 8000 },
    { at: T + 10_000, user: [result("t1", "代码"), result("t2", "a.ts")], reply: [{ type: "thinking", thinking: "", signature: "x" }, call("t3", "Edit", { path: "a.ts" })], usage: [2, 800, 9198, 1084], ms: 9900 },
    { at: T + 20_000, user: [result("t3", "好")], model: "small-demo", reply: [text("改好了")], usage: [2, 9000, 1000, 90], ms: 2000 },
  ];
  const usage = steps.map(({ at, model = "claude-demo", usage: [inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens] = [0, 0, 0, 0], ms }, i) =>
    ({ at: at + 500, model, inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, durationMs: ms, firstTokenMs: [500, 700, 300][i] }));
  let talk: Conversation;
  await run(home => {
    talk = new Conversation(home, CLAUDE);
    for (let i = 0; i < 130; i++) talk.step({ at: T - 86_400_000 + i * 5000, ...(i ? {} : { user: "早先的一轮" }), reply: [text(`早先 ${i}`)] });
    for (const step of steps) talk.step(step);
    talk.shape("新的系统提示", ["Read"]);
    // 新增内容超过一页，开头不在首次读到的历史里。
    talk.step({ at: T + 180_000, user: [text("写一份清单"), ...Array.from({ length: 119 }, (_, i) => text(`材料 ${i + 1}`))], reply: [text(list)] });
  }, { claude: CLAUDE }, async page => {
    await open(page, "claude");
    await expect(rows(page)).toHaveCount(100);
    // 从旧到新，只展开最新一轮，停在最下面，不被底部的原始记录挡住。
    await expect(heads(page)).toHaveCount(3);
    await expect(heads(page).nth(0)).toContainText("早先的一轮");
    await expect(heads(page).nth(0)).toContainText("已加载 96 次请求");
    // 3 次请求共输出 1,874，生成 18.4 秒。从第一次发出到最后一次回复共 22 秒。
    await expect(heads(page).nth(1)).toHaveText("整理列表22.0 秒23:58 · 3 次请求102 token/秒1 次缓存没命中");
    await expect(heads(page).nth(2)).toHaveText("写一份清单1.0 秒00:01 · 1 次请求");
    await expect(rows(page).filter({ visible: true })).toHaveCount(1);
    const rest = () => web(page).locator(".list").evaluate(({ scrollHeight, scrollTop, clientHeight }) => Math.round(scrollHeight - scrollTop - clientHeight));
    await expect(rows(page).last()).toBeInViewport({ ratio: 1 });
    expect(await rest()).toBe(0);
    await expect(web(page).locator(".date").filter({ visible: true })).toHaveText(["12月27日", "12月28日"]);
    await heads(page).nth(1).click();
    const list = rows(page).filter({ visible: true });
    await expect(list).toHaveText(["Read a.ts共 2 步0.5 秒938.0 秒", "缓存没命中Edit a.ts0.7 秒1189.9 秒", "回复：改好了small-demo0.3 秒532.0 秒", /^回复：第 1 条/]);
    await expect(web(page).locator(".summary").filter({ visible: true }).first()).toHaveText("累计输入30k输出1.9k缓存命中63%首字中位数0.5 秒生成速度102 token/秒");
    await expect(web(page).locator(".trend").filter({ visible: true }).first()).toHaveText("上下文变化10k → 10k");
    await web(page).getByText("耗时分析", { exact: true }).click();
    await shot(page, "requests-rounds");

    // 加载更早的请求，接着又来了新请求，看到的位置都不动。
    await heads(page).nth(0).click();
    const seen = rows(page).filter({ hasText: /早先 40/ });
    await seen.scrollIntoViewIfNeeded();
    await seen.click();
    await web(page).getByRole("button", { name: "返回列表" }).click();
    await expect(seen).toBeFocused();
    const place = await top(seen);
    await web(page).getByRole("button", { name: "显示更早的" }).evaluate(element => (element as HTMLElement).click());
    await expect(rows(page)).toHaveCount(134);
    await expect(heads(page).nth(0)).toContainText("130 次请求");
    expect(await top(seen)).toBe(place);
    // 这一轮跨过零点，组内也写出日期。
    await expect(web(page).locator(".group-body .date")).toHaveText("12月27日");
    talk.ask({ at: T + 300_000, user: "再查一次" });
    await expect(rows(page)).toHaveCount(135);
    expect(await top(seen)).toBe(place);
    await expect(seen).toBeFocused();
    await seen.press("ArrowDown");
    await expect(web(page).getByTitle(/早先 41$/)).toBeFocused();

    const edit = rows(page).filter({ hasText: "Edit a.ts" });
    await edit.click();
    await expect(web(page).locator(".heading")).toHaveText(/^Edit a\.ts第 2\/3 次 · 12月27日 23:58:10 · claude-demo$/);
    await expect(web(page).locator(".stats")).toHaveText("速度118 token/秒用时9.9 秒等首字 0.7 秒输入10,000缓存命中 8% · 新输入 9.2k输出1,084");
    await expect(web(page).getByTitle("没走缓存 2 · 写入缓存 9,198")).toHaveCount(1);
    await expect(section(page, "output").locator(".item")).toHaveCount(1);
    await expect(section(page, "output")).toContainText("有些思考没有保存原文");
    // 上一次的调用不再重复列出，结果写明是哪次调用的。
    await expect(section(page, "added")).toContainText("2 条");
    await expect(section(page, "added").locator(".items")).toHaveText("结果Read a.ts2 字结果ls4 字");
    await section(page, "output").getByRole("button", { name: /Edit a\.ts/ }).click();
    await expect(section(page, "output").locator(".field")).toHaveText(["path"]);
    await shot(page, "requests-detail-top");
    await tab(page, "完整内容");
    await expect(section(page, "system")).toBeVisible();
    await tab(page, "这次请求");

    await web(page).getByRole("button", { name: "下一次请求" }).click();
    await expect(section(page, "output")).toContainText("改好了");
    await web(page).getByRole("button", { name: "下一次请求" }).click();
    await expect(section(page, "added")).toContainText("120 条");
    await expect(section(page, "added").locator(".item").first()).toContainText("写一份清单");
    await expect(section(page, "added").locator(".item")).toHaveCount(100);
    await section(page, "added").getByRole("button", { name: "显示后面的内容" }).click();
    await expect(section(page, "added").locator(".item")).toHaveCount(120);
    await tab(page, "完整内容");
    await expect(fold(page, "tools")).toContainText("有变化");
    await tab(page, "与上次对比");
    await expect(web(page).locator(".compare")).toContainText("新的系统提示");
    await shot(page, "requests-compare");
    await tab(page, "这次请求");
    const reply = section(page, "output").locator(".reply-text");
    await expect(reply).not.toContainText("第 13 条");
    await web(page).getByRole("button", { name: /^展开全文/ }).click();
    await expect(reply).toContainText("第 30 条");

    // 等回复的请求：展开一条，回复到了以后它还在原处。
    const later = web(page).getByRole("button", { name: "下一次请求" });
    await later.click();
    await expect(section(page, "output")).toContainText("还没有回复");
    await expect(web(page).locator(".stats")).toBeHidden();
    await expect(later).toBeDisabled();
    await expect(web(page).getByRole("button", { name: "上一次请求" })).toBeEnabled();
    await tab(page, "完整内容");
    await expect(fold(page, "tools")).not.toContainText("有变化");
    await fold(page, "history").click();
    const item = section(page, "history").locator(".item").last();
    await item.getByRole("button").first().click();
    await expect(item.locator("pre")).toHaveText("再查一次");
    await web(page).locator(".detail").evaluate(element => element.scrollTo(0, element.scrollHeight));
    expect(await web(page).locator(".detail").evaluate(element => element.scrollTop)).toBeGreaterThan(300);
    const spot = await top(item);
    talk.answer({ at: T + 300_000, reply: [text("查完了")], usage: [2, 9000, 500, 40], ms: 3000 });
    await expect(section(page, "output")).toContainText("查完了");
    await expect(web(page).locator(".stats")).toContainText("3.0 秒");
    await expect(item.locator("pre")).toHaveText("再查一次");
    expect(Math.abs(await top(item) - spot)).toBeLessThanOrEqual(1);
    await web(page).getByRole("button", { name: "返回列表" }).click();
    await expect(web(page).locator('[aria-current="true"]')).toBeFocused();
  }, { claude: usage }, { text: "整理列表", start: T, end: T + 22_000 });
});

test("从别处跳到某次请求，找不到时说明，以后来的为准", async () => {
  await run(home => {
    const talk = new Conversation(home, CLAUDE);
    for (let i = 0; i < 150; i++) talk.step({ at: T + i * 5000, ...(i ? {} : { user: "一轮" }), reply: [text(`回复 ${i}`)], usage: [i + 1, 0, 0, 5] });
  }, { claude: CLAUDE }, async (page, home) => {
    // 桌面端把目标交给网页的端口，用来模拟从别处点进来。
    await page.addInitScript(() => {
      const { MessageChannel } = window;
      window.MessageChannel = class extends MessageChannel {
        constructor() {
          super();
          (window as unknown as { port: MessagePort }).port ??= this.port1;
        }
      };
    });
    const { requests: [record] } = tenon(home, "usage", "list") as { requests: { sessionId: string; runId: string; request: { at: number } }[] };
    const { sessionId, runId, request: { at } } = record!;
    const known = { type: "request", sessionId, runId, at };
    const unknown = { ...known, at: 1 };
    const jump = (...targets: object[]) => web(page).locator("body").evaluate((_, targets) => {
      const { port } = window as unknown as { port: MessagePort };
      for (const target of targets) port.onmessage!(new MessageEvent("message", { data: { type: "target", target } }));
    }, targets);
    await open(page, "claude");
    await expect(rows(page)).toHaveCount(100);

    await jump(unknown);
    await expect(web(page).getByText("没有找到这次请求")).toBeVisible();
    await shot(page, "requests-not-found");
    await web(page).getByRole("button", { name: "查看请求列表" }).click();
    await expect(rows(page).last()).toBeVisible();

    // 目标比已加载的更早。
    await jump(unknown, known);
    await expect(section(page, "output")).toContainText("回复 3");
    await expect(web(page).locator(".note")).toHaveCount(0);
    await web(page).getByRole("button", { name: "返回列表" }).click();
    await expect(rows(page)).toHaveCount(147);
    await expect(web(page).locator('[aria-current="true"]')).toBeInViewport();
    await expect(web(page).locator('[aria-current="true"]')).toContainText("回复 3");

    await jump(known, unknown);
    await expect(web(page).getByText("没有找到这次请求")).toBeVisible();
    await expect(web(page).locator(".note")).toHaveCount(1);
  }, { claude: [{ at: T + 15_500, model: "claude-demo", inputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5 }] });
});
