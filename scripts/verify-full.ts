// 完整四阶段端到端验证：
// 产品澄清 → AC → 确认 → 实现角色真改测试仓库 → 自测确认 → 验收/Review/DBA 对抗 → 判断 → done
import * as fs from "node:fs";
import { FileStorage } from "../lib/storage/fileStorage";
import { ClaudeCodeClient } from "../lib/ai/claudeCodeClient";
import { Manager, ManagerEvent } from "../lib/manager/stateMachine";

const TEST_REPO = "E:\\3.code\\1. 工作\\server\\tools\\orchestrator-test-repo";

async function main() {
  const storage = new FileStorage();
  const manager = new Manager(new ClaudeCodeClient(), storage);
  let reqId = "";

  const log = (ev: ManagerEvent) => {
    if (ev.type === "requirement") {
      reqId = ev.id;
      console.log(`\n[需求] ${ev.title} (id=${ev.id})`);
    } else if (ev.type === "manager") console.log(`\n[管理者] ${ev.content}`);
    else if (ev.type === "role") process.stdout.write(ev.content);
    else if (ev.type === "user") console.log(`\n[用户] ${ev.content}`);
    else if (ev.type === "checkpoint") console.log(`\n[卡点] ${ev.content}`);
    else if (ev.type === "error") console.error(`\n[错误] ${ev.message}`);
  };

  const step = (t: string) => console.log(`\n\n========== ${t} ==========`);

  step("1. 新需求（测试仓库加 sub 函数）");
  for await (const ev of manager.start(
    "给测试仓库 index.js 加一个 sub 函数，两数相减返回差",
  )) {
    log(ev);
  }

  step("2. 澄清回答");
  for await (const ev of manager.process(reqId, "给计算工具用，输入两个数返回差值")) {
    log(ev);
  }

  step("3. 强制出 AC");
  for await (const ev of manager.process(reqId, "够了出AC")) {
    log(ev);
  }

  step("4. 绑定代码库 + 确认 AC");
  await storage.updateRequirement(reqId, { repoDir: TEST_REPO });
  console.log(`已绑定 repoDir: ${TEST_REPO}`);
  for await (const ev of manager.process(reqId, "确认")) {
    log(ev);
  }

  step("5. 确认自测报告 → 对抗验证");
  for await (const ev of manager.process(reqId, "确认")) {
    log(ev);
  }

  step("6. 合并判断：确认通过");
  for await (const ev of manager.process(reqId, "确认")) {
    log(ev);
  }

  // 检查测试仓库是否真的被改
  console.log("\n\n========== index.js 落盘检查 ==========");
  const idx = fs.readFileSync(TEST_REPO + "\\index.js", "utf8");
  console.log(idx);
  console.log(`sub 已添加: ${/function sub/.test(idx)}`);

  // 打印需求记录关键章节
  console.log("\n========== 需求记录.md（实现自测/缺陷清单） ==========");
  const meta = await storage.getRequirement(reqId);
  if (meta) {
    const md = fs.readFileSync(meta.dir + "\\需求记录.md", "utf8");
    const lines = md.split("\n");
    const inSection = ["## 实现自测报告", "## 验收缺陷清单", "## Review 问题清单", "## DBA 审查意见"];
    let printing = false;
    for (const l of lines) {
      if (inSection.includes(l)) {
        printing = true;
        console.log("\n" + l);
      } else if (printing && l.startsWith("## ")) {
        printing = false;
      } else if (printing && l.trim()) {
        console.log(l);
      }
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
