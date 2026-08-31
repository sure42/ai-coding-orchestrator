// lib/ai/claudeCodeClient.ts
// AIClient 的 Claude Code headless 实现：
// 拉起 fs.exe 子进程，给输入（-p prompt）、监听输出（--output-format stream-json）。
// 每个角色 = 一个独立 --session-id 会话，上下文天然隔离。

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { AIClient, AIEvent, AIMessage, SendOptions } from "./AIClient";

// 本机 CC 可执行文件（本机装的叫 fs，不是 claude）。可用环境变量 CC_BIN 覆盖。
const CC_BIN =
  process.env.CC_BIN ??
  "D:\\npm-global\\node_modules\\@anthropic-ai\\claude-code\\bin\\fs.exe";

export class ClaudeCodeClient implements AIClient {
  async *send(
    sessionId: string,
    systemPrompt: string,
    messages: AIMessage[],
    opts: SendOptions = {},
  ): AsyncGenerator<AIEvent> {
    // 取最后一条用户消息作为本次输入，历史由 CC 会话自持
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    if (!lastUser) {
      yield { type: "error", message: "缺少用户消息" };
      return;
    }

    // 首次用 --session-id 新建；后续用 --resume 恢复（同一 ID 不可重复新建）
    const sessionArgs = opts.resume
      ? ["--resume", sessionId]
      : ["--session-id", sessionId];

    const args = [
      "-p",
      lastUser.content,
      "--output-format",
      "stream-json",
      "--verbose",
      "--bare", // 跳过 hooks / CLAUDE.md 自动发现，保证角色上下文干净
      "--system-prompt",
      systemPrompt,
      ...sessionArgs,
    ];

    // 绑定业务代码库（实现/验收/Review 角色读代码）
    if (opts.addDir) {
      args.push("--add-dir", opts.addDir);
    }
    // 权限模式：read 只读；write 可改代码 + 跑验证
    if (opts.permission === "read") {
      args.push("--allowedTools", "Read Glob Grep");
    } else if (opts.permission === "write") {
      args.push(
        "--permission-mode",
        "acceptEdits",
        "--allowedTools",
        "Read Glob Grep Edit Write Bash",
      );
    }

    let child;
    try {
      // CC_BIN 为运行时环境变量，路径无法静态分析，忽略 Turbopack 全量 trace（本地运行不需要打包依赖）
      child = spawn(/*turbopackIgnore: true*/ CC_BIN, args, {
        windowsHide: true,
      });
    } catch (err) {
      yield {
        type: "error",
        message: `无法启动 CC 子进程: ${(err as Error).message}`,
      };
      return;
    }

    // 超时保护：CC 写代码/跑验证可能较久，超时则杀掉进程（CC_TIMEOUT_MS 可配置，默认 10 分钟）
    const TIMEOUT_MS = Number(process.env.CC_TIMEOUT_MS ?? 10 * 60 * 1000);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {
        /* 忽略 */
      }
    }, TIMEOUT_MS);
    timer.unref?.();

    const rl = createInterface({ input: child.stdout });
    let gotResult = false;
    let stderr = "";

    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let ev: any;
      try {
        ev = JSON.parse(trimmed);
      } catch {
        continue; // 非 JSON 行（如 hook 原始输出）跳过
      }

      if (ev.type === "assistant") {
        const text = extractText(ev);
        if (text) yield { type: "assistant", content: text };
      } else if (ev.type === "result") {
        gotResult = true;
        const content =
          typeof ev.result === "string" ? ev.result : extractText(ev) || "";
        yield { type: "result", content };
      }
    }

    clearTimeout(timer);

    if (!gotResult) {
      const detail = timedOut
        ? `超时（${Math.round(TIMEOUT_MS / 1000)}s），已终止本次调用，可稍后重试`
        : stderr.trim() || `退出码 ${child.exitCode ?? "未知"}`;
      yield { type: "error", message: `CC 未返回结果: ${detail}` };
    }
  }
}

// 从 assistant 事件里提取文本（content 可能是字符串或分段数组）
function extractText(ev: any): string {
  const c = ev?.message?.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) {
    return c
      .filter((p: any) => p?.type === "text")
      .map((p: any) => p.text ?? "")
      .join("");
  }
  return "";
}
