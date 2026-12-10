// UI 冒烟：用本机 Edge（playwright-core）打开关键页面，收集 console/page errors 并截图。
// 用法：BASE_URL=http://127.0.0.1:3100 REQ_ID=<id> pnpm exec tsx scripts/ui-check.ts
import { chromium } from "playwright-core";
import * as path from "node:path";
import * as os from "node:os";
import { mkdirSync } from "node:fs";

const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const REQ_ID = process.env.REQ_ID ?? "";
const OUT = process.env.OUT_DIR ?? path.join(os.tmpdir(), "devflow-ui");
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

  // 运维页冒烟（OPS_UI=1 时启用）：导航「运维」、摘要卡、服务器行（无则先经表单创建）、详情页
  if (process.env.OPS_UI === "1") {
    await shot("ops", `${BASE}/ops`);
    if ((await page.getByRole("link", { name: "运维" }).count()) === 0) {
      throw new Error("导航缺少「运维」");
    }
    await page.locator(".stat-ledger").waitFor({ timeout: 10000 });
    if ((await page.locator(".ops-row").count()) === 0) {
      await page.getByRole("button", { name: "添加服务器" }).click();
      await page.getByLabel("服务器名称").fill(`ui-check-${Date.now()}`);
      await page.getByLabel("服务器地址").fill("http://127.0.0.1:9");
      await page.getByRole("button", { name: "保存" }).click();
      await page.locator(".ops-row").first().waitFor({ timeout: 10000 });
    }
    await page.locator(".ops-row a").first().click();
    await page.waitForTimeout(1200);
    await page.locator(".kv-row").first().waitFor({ timeout: 10000 });
    await page.screenshot({ path: path.join(OUT, "ops-detail.png") });
    console.log("✓ ops-detail");
  }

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
        await page.locator(".graph-canvas").waitFor({ timeout: 10000 });

        // 打开运行/intent 节点，覆盖全部节点类型映射
        const showAll = page.locator(".graph-toolbar input[type=checkbox]");
        if ((await showAll.count()) > 0) await showAll.check();
        await page.waitForTimeout(600);

        const kinds = ["artifact", "agent_run", "ac", "requirement"];
        for (const kind of kinds) {
          const node = page.locator(`.rf-node.rf-kind-${kind}`).first();
          if ((await node.count()) === 0) {
            console.log(`· 跳过 ${kind}（当前图无该类型节点）`);
            continue;
          }
          await node.click({ force: true });
          await page.locator(".node-drawer").waitFor({ timeout: 10000 });
          const title = (await page.locator(".node-drawer-title").innerText()).trim();
          if (!title) throw new Error(`${kind} 抽屉标题为空`);
          const sections = await page.locator(".node-drawer .drawer-section").count();
          if (sections === 0) throw new Error(`${kind} 抽屉没有分区`);
          await page.screenshot({
            path: path.join(OUT, `req-drawer-${kind}.png`),
          });
          console.log(`✓ req-drawer-${kind}`);
          await page.getByRole("button", { name: "关闭节点详情" }).click();
          await page.locator(".node-drawer").waitFor({ state: "detached" });
        }
      }
      await page.screenshot({ path: path.join(OUT, `${name}.png`) });
      console.log(`✓ ${name}`);
    }

    // 验证面板（阶段 5/6）：切回概览页断言面板渲染；VERIFY_UI=1 时跑完整流式冒烟并断言门禁不被自动勾选
    await page.getByRole("tab", { name: "概览" }).click();
    await page.waitForTimeout(1200);
    const verifyBtn = page.getByRole("button", { name: "去验证" });
    if ((await verifyBtn.count()) === 0) throw new Error("验证面板未渲染（阶段 5/6 应有「去验证」按钮）");
    await page.locator(".verification-panel").waitFor({ timeout: 10000 });
    if (process.env.VERIFY_UI === "1") {
      await verifyBtn.first().click();
      await page.locator(".verification-console .log-line").first().waitFor({ timeout: 30000 });
      await page.screenshot({ path: path.join(OUT, "req-verification.png") });
      console.log("✓ req-verification");
      const checked = await page
        .locator(".gate-row input[type=checkbox]")
        .evaluateAll((els) => (els as HTMLInputElement[]).filter((e) => e.checked).length);
      if (checked > 0) throw new Error("验证结果自动勾选了门禁复选框");
    } else {
      console.log("✓ verification-panel（未点击；VERIFY_UI=1 可跑完整流式冒烟）");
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
