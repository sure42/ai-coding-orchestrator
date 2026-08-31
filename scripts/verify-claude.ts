// 验证 ClaudeCodeClient：能拉起 CC 子进程、流式事件正确、同一 --session-id 保持上下文
import { ClaudeCodeClient } from "../lib/ai/claudeCodeClient";
import { SendOptions } from "../lib/ai/AIClient";

async function run(
  client: ClaudeCodeClient,
  sid: string,
  prompt: string,
  label: string,
  opts: SendOptions = {},
): Promise<void> {
  console.log(`\n=== ${label} ===`);
  for await (const ev of client.send(
    sid,
    "你是测试助手，简洁回复，不要调用任何工具。",
    [{ role: "user", content: prompt }],
    opts,
  )) {
    if (ev.type === "assistant") process.stdout.write(ev.content);
    else if (ev.type === "result") console.log("\n[result] 完整输出已到");
    else if (ev.type === "error") console.error("\n[err]", ev.message);
  }
}

async function main() {
  const client = new ClaudeCodeClient();
  // 固定合法 UUID：验证同一会话的上下文保持
  const sid = "00000000-0000-4000-8000-000000000001";

  await run(
    client,
    sid,
    '记住一个词：苹果。只回复"记住了"',
    "第 1 次：--session-id 创建会话并写入记忆",
    { resume: false },
  );

  await run(
    client,
    sid,
    "我让你记住的词是什么？只回复那个词",
    "第 2 次：--resume 恢复，测试记忆是否保持",
    { resume: true },
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
