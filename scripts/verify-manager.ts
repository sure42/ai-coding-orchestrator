// 验证管理者状态机 + 产品角色 + 桩落盘：
// 新需求 → 澄清 → AC → 卡点 → 确认 → 查看需求记录.md
import * as fs from "node:fs";
import { FileStorage } from "../lib/storage/fileStorage";
import { ClaudeCodeClient } from "../lib/ai/claudeCodeClient";
import { Manager, ManagerEvent } from "../lib/manager/stateMachine";

async function main() {
  const storage = new FileStorage();
  const manager = new Manager(new ClaudeCodeClient(), storage);

  let reqId = "";
  const log = (ev: ManagerEvent) => {
    if (ev.type === "requirement") {
      reqId = ev.id;
      console.log(`\n[需求] ${ev.title} (id=${ev.id})`);
    } else if (ev.type === "manager") console.log(`[管理者] ${ev.content}`);
    else if (ev.type === "role") process.stdout.write(ev.content);
    else if (ev.type === "user") console.log(`[用户] ${ev.content}`);
    else if (ev.type === "checkpoint") console.log(`\n[卡点] ${ev.content}`);
    else if (ev.type === "error") console.error(`\n[错误] ${ev.message}`);
  };

  console.log("=== 1. 新需求 ===");
  for await (const ev of manager.start("给门户端加一个订单导出功能，支持按时间范围导出 Excel")) {
    log(ev);
  }

  console.log("\n\n=== 2. 用户回答澄清 ===");
  for await (const ev of manager.process(reqId, "给省分管理员用，在订单列表页点导出按钮，选时间范围导出")) {
    log(ev);
  }

  console.log("\n\n=== 3. 用户回答边界 ===");
  for await (const ev of manager.process(reqId, "时间范围必选，导出的 Excel 要包含订单号、金额、状态")) {
    log(ev);
  }

  console.log("\n\n=== 4. 用户强制出 AC ===");
  for await (const ev of manager.process(reqId, "够了，出AC")) {
    log(ev);
  }

  console.log("\n\n=== 5. 用户确认 ===");
  for await (const ev of manager.process(reqId, "确认")) {
    log(ev);
  }

  console.log("\n\n=== 需求记录.md 落盘内容 ===");
  const meta = await storage.getRequirement(reqId);
  if (meta) {
    const md = fs.readFileSync(`${meta.dir}\\需求记录.md`, "utf8");
    console.log(md);
  } else {
    console.log("未找到需求");
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
