// 最小真实 CC 探针：验证 stream-json stdin 输入 / session-id / 输出解析。
// 用法：pnpm exec tsx scripts/probe-claude.ts（会消耗极少量额度）
import { randomUUID } from "node:crypto";
import { ClaudeCodeClient } from "../lib/ai/claudeCodeClient";

async function main() {
  const client = new ClaudeCodeClient();
  const sessionId = randomUUID();
  const permission = (process.env.PROBE_PERMISSION ?? "none") as
    | "none"
    | "read"
    | "write";
  const prompt = process.env.PROBE_PROMPT ?? "只回复 OK";
  const dir = process.env.PROBE_DIR;
  let assistant = "";
  let result = "";
  let failed = "";
  for await (const ev of client.send(
    sessionId,
    "你是测试角色。只回复用户要求的内容，除非用户明确让你读文件。",
    [{ role: "user", content: prompt }],
    {
      permission,
      resume: false,
      addDir: dir,
      cwd: dir,
    },
  )) {
    if (ev.type === "assistant") assistant += ev.content;
    else if (ev.type === "result") result = ev.content;
    else if (ev.type === "error") failed = ev.message;
  }
  console.log("session:", sessionId);
  console.log("assistant:", JSON.stringify(assistant));
  console.log("result:", JSON.stringify(result));
  if (failed || !result.trim()) {
    console.error("probe failed:", failed || "empty result");
    process.exit(1);
  }
  console.log("probe ok");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
