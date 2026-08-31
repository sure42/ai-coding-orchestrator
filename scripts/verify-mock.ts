// 验证 F2 自动修复循环（不拉真实 CC 会话，用 MockAIClient 模拟各角色输出）
// 第一轮对抗返回高/中危缺陷 → 触发自动修复 → 修复后自测 → 再对抗 → 无问题 → awaitingVerdict
import { FileStorage } from "../lib/storage/fileStorage";
import { AIClient, AIEvent, AIMessage, SendOptions } from "../lib/ai/AIClient";
import { Manager, ManagerEvent } from "../lib/manager/stateMachine";

const TEST_REPO = "E:\\3.code\\1. 工作\\server\\tools\\orchestrator-test-repo";

/** 按 systemPrompt 判断角色 */
function detectRole(systemPrompt: string): string {
  if (systemPrompt.includes("产品角色")) return "product";
  if (systemPrompt.includes("实现角色")) return "implementer";
  if (systemPrompt.includes("验收角色")) return "verifier";
  if (systemPrompt.includes("代码审查者")) return "reviewer";
  if (systemPrompt.includes("DBA")) return "dba";
  return "unknown";
}

/** 按角色 + 调用次数返回预设输出 */
function mockOutput(role: string, n: number): string {
  switch (role) {
    case "product":
      return n === 1
        ? "我先澄清几个问题：\n1. 这个函数给谁用？\n2. 正常流程是什么？\n3. 边界怎么处理？\n请回答。"
        : "## 正常流程\n- AC1: index.js 新增 div 函数\n- AC2: 支持 0/负/小数\n\n## 边界\n- AC3: 除零返回 Infinity\n\n## 异常\n- AC4: 非数字返回 NaN\n\n## 待确认项\n- 无\n\n【总览】AC 草案已生成，覆盖正常/边界/异常。";
    case "implementer":
      return n === 1
        ? "## 自测报告\n| AC | 验证方式 | 结果 |\n| AC1 | node 单测 | ✅ |\n| AC2 | 边界断言 | ✅ |\n\n全部通过。\n\n【总览】div 已实现，自测全绿。"
        : "## 自测报告\n| AC | 验证方式 | 结果 |\n| AC1 | node 单测 | ✅ |\n| AC2 | 除零断言 | ✅ |\n\n已修复除零处理。\n\n【总览】已修复高危除零问题，重新自测通过。";
    case "verifier":
      return n === 1
        ? "| AC编号 | 问题 | 严重程度 |\n|--------|------|----------|\n| AC2 | 除零处理不符合预期 | 高 |\n\n【总览】发现高危缺陷：除零边界未覆盖。"
        : "| AC编号 | 问题 | 严重程度 |\n|--------|------|----------|\n| 无 | 全部满足 | 无 |\n\n【总览】复查通过，无缺陷。";
    case "reviewer":
      return n === 1
        ? "| 位置 | 问题 | 严重程度 |\n|------|------|----------|\n| index.js | 无参数校验 | 中 |\n\n【总览】发现中危问题：无入参校验。"
        : "| 位置 | 问题 | 严重程度 |\n|------|------|----------|\n| 无 | 无问题 | 无 |\n\n【总览】复查通过。";
    case "dba":
      return "| 位置 | 问题 | 严重程度 |\n|------|------|----------|\n| 无 | 无数据库变更 | 无 |\n\n【总览】DBA 无问题。";
    default:
      return "未知角色输出";
  }
}

/** 按调用次数返回预设输出，驱动状态机 */
class MockAIClient implements AIClient {
  private calls: Record<string, number> = {};
  async *send(
    _sessionId: string,
    systemPrompt: string,
    _messages: AIMessage[],
    _opts?: SendOptions,
  ): AsyncGenerator<AIEvent> {
    const role = detectRole(systemPrompt);
    const n = (this.calls[role] ?? 0) + 1;
    this.calls[role] = n;
    yield { type: "result", content: mockOutput(role, n) };
  }
}

async function main() {
  const storage = new FileStorage();
  const manager = new Manager(new MockAIClient(), storage);
  let reqId = "";

  const log = (ev: ManagerEvent) => {
    if (ev.type === "requirement") {
      reqId = ev.id;
      console.log(`\n[需求] ${ev.title} (id=${ev.id})`);
    } else if (ev.type === "manager") console.log(`\n[管理者] ${ev.content}`);
    else if (ev.type === "role") {
      const brief = ev.content.slice(0, 60).replace(/\n/g, " ");
      console.log(`\n[${ev.role}] ${brief}…`);
    } else if (ev.type === "user") console.log(`\n[用户] ${ev.content}`);
    else if (ev.type === "checkpoint") console.log(`\n[卡点] ${ev.content}`);
    else if (ev.type === "error") console.error(`\n[错误] ${ev.message}`);
  };

  const step = (t: string) => console.log(`\n\n========== ${t} ==========`);

  step("1. 新建需求（自动带 repoDir）");
  for await (const ev of manager.start("给测试仓库加 div 函数", TEST_REPO)) {
    log(ev);
  }

  step("2. 强制出 AC");
  for await (const ev of manager.process(reqId, "够了出AC")) {
    log(ev);
  }

  step("3. 确认 AC → 实现");
  for await (const ev of manager.process(reqId, "确认")) {
    log(ev);
  }

  step("4. 确认自测 → 对抗（第一轮，含高/中危）→ 应触发自动修复");
  for await (const ev of manager.process(reqId, "确认")) {
    log(ev);
  }

  step("5. 修复后自测确认 → 对抗（第二轮，无问题）");
  for await (const ev of manager.process(reqId, "确认")) {
    log(ev);
  }

  step("6. 确认通过 → done");
  for await (const ev of manager.process(reqId, "确认")) {
    log(ev);
  }

  console.log("\n\n========== 状态机最终状态 ==========");
  const state = await storage.readDoc(reqId, "state.json");
  console.log(state);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
