// lib/devflow/agent/claudeCliAdapter.ts
// Claude Code headless 子进程适配器：每次运行一个独立会话，输出 stream-json。
// 角色上下文由阶段口令 + 产物上下文 + 变更集注入，不依赖历史会话。

import { randomUUID } from "node:crypto";
import { ClaudeCodeClient } from "../../ai/claudeCodeClient";
import { parseContract } from "../contract";
import { AgentAdapter, AgentEvent, AgentInput, AgentResult } from "./AgentAdapter";

// 写角色的 best-effort 危险命令 denylist；真正的隔离仍靠工作目录与人工复核。
const DENIED_BASH = [
  "Bash(rm -rf *)",
  "Bash(rm -fr *)",
  "Bash(git push *)",
  "Bash(git reset --hard *)",
  "Bash(curl * | sh)",
  "Bash(wget * | sh)",
];

export class ClaudeCliAdapter implements AgentAdapter {
  kind = "claude-cli" as const;

  constructor(private readonly bin?: string) {}

  async *run(input: AgentInput): AsyncGenerator<AgentEvent, AgentResult> {
    yield { type: "started", role: input.role, stage: input.stage };
    const client = new ClaudeCodeClient();
    const sessionId = randomUUID();
    const permission =
      input.role === "implementer"
        ? ("write" as const)
        : input.role === "product"
          ? ("none" as const)
          : ("read" as const);
    const canAccessRepo = permission === "read" || permission === "write";

    let buffer = "";
    let failed: string | null = null;
    for await (const ev of client.send(
      sessionId,
      input.systemPrompt,
      [{ role: "user", content: input.prompt }],
      {
        resume: false,
        addDir: canAccessRepo ? input.repoDir ?? input.workspace : undefined,
        cwd: canAccessRepo ? input.repoDir ?? input.workspace : input.workspace,
        permission,
        disallowedTools: permission === "write" ? DENIED_BASH : undefined,
        bin: this.bin,
        signal: input.signal,
      },
    )) {
      if (ev.type === "raw") {
        yield { type: "raw", payload: ev.payload };
        continue;
      }
      if (ev.type === "assistant") {
        buffer += ev.content;
        yield { type: "log", content: ev.content };
      } else if (ev.type === "result") {
        buffer = ev.content || buffer;
      } else if (ev.type === "error") {
        failed = ev.message;
        yield { type: "error", message: ev.message };
      }
    }

    if (failed) {
      return { content: buffer, contract: null, contractError: failed };
    }
    const parsed = parseContract(buffer);
    if (parsed.contract === null) {
      yield {
        type: "needs_approval",
        message: `契约解析失败，已回退 Markdown：${parsed.error ?? "未知原因"}`,
      };
    }
    return {
      content: buffer,
      contract: parsed.contract,
      contractError: parsed.error,
      contractRaw: parsed.raw,
      // 只有真正拿到结果才标记会话已创建（避免超时后 resume 指向不存在的会话）
      sessionId,
      sessionCreated: true,
    };
  }
}
