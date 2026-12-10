// UI 冒烟：用本机 Edge（playwright-core）打开关键页面，收集 console/page errors 并截图。
// 用法：BASE_URL=http://127.0.0.1:3100 REQ_ID=<id> pnpm exec tsx scripts/ui-check.ts
import { chromium } from "playwright-core";
import * as path from "node:path";
import { mkdirSync } from "node:fs";

const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const REQ_ID = process.env.REQ_ID ?? "";
const OUT = process.env.OUT_DIR ?? path.join(process.env.TEMP ?? ".", "devflow-ui");
const EDGE =
  process.env.EDGE_BIN ??
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

async function main() {
  mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    executablePath: EDGE,
    headless: true,
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
  });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));

  async function shot(name: string, url: string) {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForTimeout(1800);
    await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: false });
    console.log(`✓ ${name}: ${url}`);
  }

  await shot("home", `${BASE}/`);
  await shot("board", `${BASE}/board`);
  await shot("templates", `${BASE}/templates`);
  await shot("settings", `${BASE}/settings`);

  if (REQ_ID) {
    await shot("req-overview", `${BASE}/requirements/${REQ_ID}`);
    for (const [tab, name] of [
      ["产物", "req-artifacts"],
      ["脑图", "req-graph"],
      ["运行", "req-runs"],
    ]) {
      await page.getByRole("tab", { name: new RegExp(tab) }).click();
      await page.waitForTimeout(1200);
      if (tab === "脑图") {
        const stillInline = await page.locator(".node-panel").count();
        if (stillInline) throw new Error("图下方仍存在 node-panel");
        await page.locator(".rf-node").first().click({ force: true });
        await page.locator(".node-drawer").waitFor({ timeout: 10000 });
        await page.screenshot({ path: path.join(OUT, "req-drawer.png") });
        console.log("✓ req-drawer");
        await page.getByRole("button", { name: "关闭节点详情" }).click();
        await page.locator(".node-drawer").waitFor({ state: "detached" });
      }
      await page.screenshot({ path: path.join(OUT, `${name}.png`) });
      console.log(`✓ ${name}`);
    }
  }

  await browser.close();
  if (errors.length) {
    console.error("\n页面错误：");
    for (const e of errors) console.error(" -", e);
    process.exit(1);
  }
  console.log(`\nUI 冒烟通过，截图目录：${OUT}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
