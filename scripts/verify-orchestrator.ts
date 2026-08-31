// 完整自测（stage 驱动状态机，不拉真实 CC 会话，MockAIClient 模拟各角色输出）。
// 场景 A：正常流程 + 卡点AC 修改意见往返
// 场景 B：对抗发现中高危 → autofix 自动修复 → 重新确认
// 场景 C：自定义角色（security_review）+ 新增卡点（confirm-sec）插入流程
// 跑完清理测试需求；场景 C 改配置后恢复。

import { FileStorage } from "../lib/storage/fileStorage";
import { AIClient, AIEvent, AIMessage, SendOptions } from "../lib/ai/AIClient";
import { Manager, ManagerEvent } from "../lib/manager/stateMachine";
import {
  loadOrchestratorConfig,
  saveOrchestratorConfig,
  OrchestratorConfig,
} from "../lib/config/orchestrator";

const TEST_REPO = "E:\\3.code\\1. 工作\\server\\tools\\orchestrator-test-repo";

function detectRole(systemPrompt: string): string {
  if (systemPrompt.includes("产品角色")) return "product";
  if (systemPrompt.includes("实现角色")) return "implementer";
  if (systemPrompt.includes("验收角色")) return "verifier";
  if (systemPrompt.includes("代码审查者")) return "reviewer";
  if (systemPrompt.includes("DBA")) return "dba";
  if (systemPrompt.includes("security_review")) return "security_review";
  return "unknown";
}

/** 场景 A：正常 + 修改意见 */
function mockA(role: string, n: number): string {
  switch (role) {
    case "product":
      if (n === 1)
        return "先澄清几个问题：\n1. sub 给谁用？\n2. 负数怎么处理？\n请回答。\n\n【总览】正在澄清。";
      if (n === 2)
        return "## 正常流程\n- AC1: index.js 新增 sub 函数\n- AC2: 两数相减返回差\n\n## 边界\n- AC3: 支持 0\n\n## 异常\n- AC4: 非数字返回 NaN\n\n## 待确认项\n- 负数场景待确认\n\n【总览】AC 草案已生成。";
      return "## 正常流程\n- AC1: index.js 新增 sub 函数\n- AC2: 两数相减返回差\n- AC3: 支持负数\n\n## 边界\n- AC4: 支持 0\n\n## 异常\n- AC5: 非数字返回 NaN\n\n## 待确认项\n- 无\n\n【总览】已按意见补充负数场景。";
    case "implementer":
      return "## 自测报告\n| AC | 验证方式 | 结果 |\n| AC1 | node 单测 | ✅ |\n| AC2 | 边界断言 | ✅ |\n\n全部通过。\n\n【总览】sub 已实现，自测全绿。";
    case "verifier":
      return "| AC编号 | 问题 | 严重程度 |\n|--------|------|----------|\n| 无 | 全部满足 | 无 |\n\n【总览】验收通过，无缺陷。";
    case "reviewer":
      return "| 位置 | 问题 | 严重程度 |\n|------|------|----------|\n| 无 | 无问题 | 无 |\n\n【总览】代码质量 OK。";
    case "dba":
      return "| 位置 | 问题 | 严重程度 |\n|------|------|----------|\n| 无 | 无数据库变更 | 无 |\n\n【总览】DBA 无问题。";
    default:
      return "未知角色";
  }
}

/** 场景 B：第一轮对抗有中/高危 → autofix */
function mockB(role: string, n: number): string {
  switch (role) {
    case "product":
      return n === 1
        ? "先澄清…请回答。\n\n【总览】正在澄清。"
        : "## 正常流程\n- AC1: index.js 新增 div 函数\n- AC2: 支持 0\n\n## 边界\n- AC3: 除零返回 Infinity\n\n## 异常\n- AC4: 非数字返回 NaN\n\n## 待确认项\n- 无\n\n【总览】AC 草案已生成。";
    case "implementer":
      return n === 1
        ? "## 自测报告\n| AC | 验证方式 | 结果 |\n| AC1 | node 单测 | ✅ |\n\n全部通过。\n\n【总览】div 已实现。"
        : "## 自测报告\n| AC | 验证方式 | 结果 |\n| AC1 | node 单测 | ✅ |\n| AC3 | 除零断言 | ✅ |\n\n已修复除零处理。\n\n【总览】已修复高危除零问题。";
    case "verifier":
      return n === 1
        ? "| AC编号 | 问题 | 严重程度 |\n|--------|------|----------|\n| AC3 | 除零未处理 | 高 |\n\n【总览】发现高危：除零边界缺失。"
        : "| AC编号 | 问题 | 严重程度 |\n|--------|------|----------|\n| 无 | 全部满足 | 无 |\n\n【总览】复查通过。";
    case "reviewer":
      return n === 1
        ? "| 位置 | 问题 | 严重程度 |\n|------|------|----------|\n| index.js | 无入参校验 | 中 |\n\n【总览】发现中危：无入参校验。"
        : "| 位置 | 问题 | 严重程度 |\n|------|------|----------|\n| 无 | 无问题 | 无 |\n\n【总览】复查通过。";
    case "dba":
      return "| 位置 | 问题 | 严重程度 |\n|------|------|----------|\n| 无 | 无数据库变更 | 无 |\n\n【总览】DBA 无问题。";
    default:
      return "未知角色";
  }
}

/** 场景 C：自定义角色 security_review */
function mockC(role: string, n: number): string {
  if (role === "security_review")
    return "| 位置 | 问题 | 严重程度 |\n|------|------|----------|\n| index.js | 输入未做类型校验 | 低 |\n\n【总览】安全审查通过，1 条低危建议。";
  return mockA(role, n);
}

/** 按角色轮次返回预设输出 */
class MockAIClient implements AIClient {
  private calls: Record<string, number> = {};
  constructor(private fn: (role: string, n: number) => string) {}
  async *send(
    _sessionId: string,
    systemPrompt: string,
    _messages: AIMessage[],
    _opts?: SendOptions,
  ): AsyncGenerator<AIEvent> {
    const role = detectRole(systemPrompt);
    const n = (this.calls[role] ?? 0) + 1;
    this.calls[role] = n;
    yield { type: "result", content: this.fn(role, n) };
  }
}

let pass = 0;
let fail = 0;
function check(cond: boolean, label: string) {
  if (cond) {
    pass++;
    console.log(`  ✅ ${label}`);
  } else {
    fail++;
    console.error(`  ❌ ${label}`);
    throw new Error(`断言失败: ${label}`);
  }
}

/** 跑 manager 事件流，收集事件序列 */
async function run(
  manager: Manager,
  gen: AsyncGenerator<ManagerEvent>,
  events: string[],
) {
  for await (const ev of gen) {
    if (ev.type === "checkpoint") events.push(`cp:${ev.content}`);
    else if (ev.type === "manager") events.push(`m:${ev.content}`);
  }
}

async function main() {
  const storage = new FileStorage();

  // ===== 场景 A：正常流程 + AC 修改意见 =====
  console.log("\n========== 场景 A：正常流程 + AC 修改意见 ==========");
  {
    const manager = new Manager(new MockAIClient(mockA), storage);
    const events: string[] = [];
    let reqId = "";

    await run(manager, manager.start("给测试仓库加 sub 函数", TEST_REPO), events);
    check(events[0] === "m:收到需求，拉起产品角色", "start 拉起产品角色");
    reqId = (await listFirst(storage)).id;

    // 用户回答 → 出 AC → 卡点A
    events.length = 0;
    await run(manager, manager.process(reqId, "给工具库用，支持负数相减"), events);
    check(events.includes("cp:confirm-ac"), "产品出 AC 后进入卡点A(confirm-ac)");

    // 卡点A：给修改意见 → product 改 AC → 回卡点A
    events.length = 0;
    await run(manager, manager.process(reqId, "AC 漏了负数场景"), events);
    check(events.includes("cp:confirm-ac"), "修改意见后回到卡点A");
    const record = JSON.parse(
      (await storage.readDoc(reqId, "record.json")) ?? "{}",
    );
    check(record.ac.includes("支持负数"), "AC 已更新含负数场景");

    // 卡点A 确认 → 实现 → 自测 → 卡点B
    events.length = 0;
    await run(manager, manager.process(reqId, "确认"), events);
    check(events.includes("cp:confirm-selftest"), "确认 AC 后实现，出自测 → 卡点B");

    // 卡点B 确认 → 对抗 → 卡点C
    events.length = 0;
    await run(manager, manager.process(reqId, "确认"), events);
    check(events.includes("cp:confirm-verdict"), "确认自测后对抗完成 → 卡点C");

    // 卡点C 确认 → done
    events.length = 0;
    await run(manager, manager.process(reqId, "确认"), events);
    check(events.includes("cp:done"), "卡点C 确认 → done");
  }

  // ===== 场景 B：autofix 自动修复 =====
  console.log("\n========== 场景 B：autofix 自动修复循环 ==========");
  {
    const manager = new Manager(new MockAIClient(mockB), storage);
    const events: string[] = [];
    let reqId = "";
    await run(manager, manager.start("给测试仓库加 div 函数", TEST_REPO), events);
    reqId = (await listFirst(storage)).id;

    await run(manager, manager.process(reqId, "够了出AC"), events);
    await run(manager, manager.process(reqId, "确认"), events); // 卡点A → 实现
    await run(manager, manager.process(reqId, "确认"), events); // 卡点B → 对抗(第1轮 高/中危)

    // 对抗第1轮完成 → 应触发自动修复 → 跳回 confirm-selftest
    const stateB = JSON.parse((await storage.readDoc(reqId, "state.json")) ?? "{}");
    check(stateB.fixRound === 1, "autofix 触发，fixRound=1");
    check(stateB.stageIndex === 3, "自动修复后跳到 confirm-selftest（stageIndex=3）");

    // 确认修复后自测 → 重新对抗（第2轮无问题）→ 卡点C
    events.length = 0;
    await run(manager, manager.process(reqId, "确认"), events);
    check(events.includes("cp:confirm-verdict"), "修复后重新对抗无问题 → 卡点C");
    await run(manager, manager.process(reqId, "确认"), events);
    check(events.includes("cp:done"), "场景B 确认 → done");
  }

  // ===== 场景 C：自定义角色 + 新增卡点 =====
  console.log("\n========== 场景 C：自定义角色 + 新增卡点 ==========");
  {
    const original = await loadOrchestratorConfig();
    // 临时配置：加 security_review 角色 + 在 confirm-selftest 后插 security role + confirm-sec checkpoint
    const cfg: OrchestratorConfig = JSON.parse(JSON.stringify(original));
    cfg.roles["security_review"] = {
      systemPrompt:
        "你是 security_review 角色，审查代码安全。\n\n每次输出末尾，另起一行以【总览】开头写一句可理解的对话版总结：讲清这轮做了什么/问了什么重点，一两句话即可，不要用省略号截断正文。",
      permission: "read",
    };
    const insertAt = cfg.flow.stages.findIndex((s) => s.id === "review");
    cfg.flow.stages.splice(
      insertAt,
      0,
      { id: "security", type: "role", role: "security_review" },
      { id: "confirm-sec", type: "checkpoint", editRole: "security_review" },
    );
    await saveOrchestratorConfig(cfg);

    try {
      const manager = new Manager(new MockAIClient(mockC), storage);
      const events: string[] = [];
      let reqId = "";
      await run(manager, manager.start("给测试仓库加 sub 函数（安全审查版）", TEST_REPO), events);
      reqId = (await listFirst(storage)).id;

      await run(manager, manager.process(reqId, "够了出AC"), events);
      await run(manager, manager.process(reqId, "确认"), events); // 卡点A → 实现
      await run(manager, manager.process(reqId, "确认"), events); // 卡点B → 进入 security stage

      // security stage：用户发消息 → security_review 输出 → 停留
      events.length = 0;
      await run(manager, manager.process(reqId, "开始安全审查"), events);
      const record = JSON.parse((await storage.readDoc(reqId, "record.json")) ?? "{}");
      check(!!record.findings["security_review"], "自定义角色 security_review 输出已落盘");

      // 用户确认 → 推进到 confirm-sec 卡点
      events.length = 0;
      await run(manager, manager.process(reqId, "确认"), events);
      check(events.includes("cp:confirm-sec"), "自定义角色后进入新增卡点 confirm-sec");

      // 确认 → 进入 review → 对抗 → 卡点C → done
      events.length = 0;
      await run(manager, manager.process(reqId, "确认"), events);
      check(events.includes("cp:confirm-verdict"), "新增卡点确认后对抗完成 → 卡点C");
      await run(manager, manager.process(reqId, "确认"), events);
      check(events.includes("cp:done"), "场景C 确认 → done");
    } finally {
      await saveOrchestratorConfig(original); // 恢复配置
    }
  }

  console.log(`\n\n========== 自测结果：通过 ${pass} 项 ==========`);
  if (fail) {
    console.error(`失败 ${fail} 项`);
    process.exit(1);
  }
}

async function listFirst(storage: FileStorage) {
  const all = await storage.listRequirements();
  return all[0];
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
