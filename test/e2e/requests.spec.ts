import { expect, test, type Page } from "../../../../desktop/node_modules/@playwright/test/index.mjs";
import { AGY, agy, CLAUDE, claude, CODEX, codex, GROK, grok, PI, pi } from "../fixtures";
import { language, run, shot } from "./setup";

const key = process.platform === "darwin" ? "Meta" : "Control";
const side = (page: Page) => page.getByRole("complementary", { name: "右侧边栏" });
const web = (page: Page) => page.locator("aside iframe").filter({ visible: true }).contentFrame();
const rows = (page: Page) => web(page).getByRole("option");
const section = (page: Page, name: string) => web(page).locator(`[data-section=${name}]`);
const overflow = (page: Page) => web(page).locator("html").evaluate(element => element.scrollWidth - element.clientWidth);

test("五种 Agent 的请求都能打开，没有的内容写明没有，宽窄、深浅和英文界面", async () => {
  await run(home => { for (const write of [claude, codex, pi, agy, grok]) write(home); },
    { claude: CLAUDE, codex: CODEX, pi: PI, agy: AGY, grok: GROK }, async page => {
      const task = (name: string) => page.getByRole("navigation").getByText(name, { exact: true });
      await task("claude").click();
      await page.keyboard.press(`${key}+Backslash`);
      await side(page).getByRole("button", { name: "请求", exact: true }).click();
      await expect(rows(page)).toHaveCount(5);
      await shot(page, "requests-list");

      await rows(page).filter({ hasText: "claude-demo" }).nth(2).click();
      await expect(section(page, "output")).toContainText("这是示例项目");
      await section(page, "system").getByRole("button").first().click();
      await section(page, "history").getByRole("button").first().click();
      await expect(section(page, "history")).toContainText("没有原文");
      await shot(page, "requests-detail");
      await section(page, "history").getByRole("button", { name: /Read/ }).last().click();
      await expect(section(page, "history")).toContainText("# 示例");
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
      await web(page).getByRole("button", { name: "清除" }).click();
      // 分段的展开状态和里面的内容也一样。
      await expect(section(page, "history")).toContainText("# 示例");

      const count: [string, number][] = [["codex", 2], ["pi", 3], ["agy", 2], ["grok", 2]];
      for (const [name, total] of count) {
        await task(name).click();
        // 每个任务的侧栏分别打开。
        await page.keyboard.press(`${key}+Backslash`);
        await side(page).getByRole("button", { name: "请求", exact: true }).click();
        await expect(rows(page)).toHaveCount(total);
        await rows(page).first().click();
        await expect(section(page, "output")).toBeVisible();
        await shot(page, "requests-" + name);
      }

      await task("agy").click();
      // 切回来时还停在刚才看的请求上。
      await expect(section(page, "system")).toContainText("这个 Agent 的记录里没有");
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
      await web(page).locator(".file").first().click();
      await expect(web(page).locator(".items")).toBeVisible();
      await shot(page, "requests-raw-en");
    });
});
