// 只内联本地脚本和样式。Web 版外层的 CSP 也从这里读脚本哈希。
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { build, transform } from "esbuild";

const target = ["safari15", "chrome100"];
const asset = "../../mobile/assets/requests.html";
const js = await build({
  entryPoints: ["src/ui/mobile.ts"], bundle: true, minify: true, write: false,
  platform: "browser", target, format: "iife", charset: "utf8",
});
const script = js.outputFiles[0].text;
const hash = createHash("sha256").update(script).digest("base64");
const csp = `default-src 'none'; connect-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'`;
const css = (await Promise.all(["panel", "mobile"].map(name => readFile("src/ui/" + name + ".css", "utf8")))).join("\n");
const style = (await transform(css, { loader: "css", minify: true, target, charset: "utf8" })).code;
const html = `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="format-detection" content="telephone=no">
<style>${style}</style></head><body><script>${script}</script></body></html>
`;
if (process.argv.includes("--check")) {
  if (html !== await readFile(asset, "utf8")) throw new Error("Run node build-mobile.mjs to refresh the mobile requests page");
} else await writeFile(asset, html);
