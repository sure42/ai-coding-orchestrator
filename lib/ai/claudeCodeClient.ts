// lib/ai/claudeCodeClient.ts
// AIClient 的 Claude Code headless 实现：
// 拉起 Claude Code 子进程，给输入（-p prompt）、监听输出（--output-format stream-json）。
// 每个角色 = 一个独立 --session-id 会话，上下文天然隔离。

import { spawn } from "cross-spawn";
import { createInterface } from "node:readline";
import { AIClient, AIEvent, AIMessage, SendOptions } from "./AIClient";

// CC 可执行文件优先级：调用方传入 bin > 环境变量 CC_BIN > claude。
// Windows 下 cross-spawn 会解析 npm 的 .cmd shim。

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

    // 用 stream-json 从 stdin 喂消息，避免长 prompt（变更集/上下文）撞 Windows 命令行长度上限
    // Windows .cmd shim 经 cmd.exe 启动时参数不能含换行；系统提示词压成单行，正文仍经 stdin
    const safeSystemPrompt = systemPrompt.replace(/[\r\n]+/g, " ").trim();
    const args = [
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--bare", // 跳过 hooks / CLAUDE.md 自动发现，保证角色上下文干净
      "--system-prompt",
      safeSystemPrompt,
      ...sessionArgs,
    ];

    // 绑定业务代码库（实现/验收/Review 角色读代码）
    if (opts.addDir) {
      args.push("--add-dir", opts.addDir);
    }
    // 权限模式：none 禁用工具；read 只读；write 可改代码 + 跑验证。
    // 显式传 --permission-mode / --tools，避免继承本机 bypassPermissions 配置。
    if (opts.permission === "read") {
      args.push(
        "--permission-mode",
        "plan",
        "--tools",
        "Read,Glob,Grep",
        "--allowedTools",
        "Read Glob Grep",
      );
    } else if (opts.permission === "write") {
      args.push(
        "--permission-mode",
        "acceptEdits",
        "--tools",
        "Read,Glob,Grep,Edit,Write,Bash",
        "--allowedTools",
        "Read Glob Grep Edit Write Bash",
      );
    } else {
      args.push("--permission-mode", "plan", "--tools", "");
    }
    // 危险命令 best-effort denylist（不是沙箱；CC 权限规则语法可能随版本变化）
    if (opts.disallowedTools?.length) {
      args.push("--disallowedTools", opts.disallowedTools.join(","));
    }

    let stderr = "";
    let child;
    try {
      const bin = opts.bin ?? process.env.CC_BIN ?? "claude";
      // CC 可执行文件为运行时配置，路径无法静态分析，忽略 Turbopack 全量 trace（本地运行不需要打包依赖）
      child = spawn(/*turbopackIgnore: true*/ bin, args, {
        windowsHide: true,
        cwd: opts.cwd,
      });
    } catch (err) {
      yield {
        type: "error",
        message: `无法启动 CC 子进程: ${(err as Error).message}`,
      };
      return;
    }

    // spawn 的 ENOENT 是异步 error 事件；等 spawn/error 再继续，避免 unhandled error
    const spawnFailure = await new Promise<string | null>((resolve) => {
      child!.once("spawn", () => resolve(null));
      child!.once("error", (err: Error) => resolve(err.message));
    });
    if (spawnFailure) {
      yield {
        type: "error",
        message: `无法启动 CC 子进程: ${spawnFailure}（检查 CC_BIN）`,
      };
      return;
    }
    child.on("error", (err: Error) => {
      stderr += err.message;
    });

    const onAbort = () => {
      try {
        child!.kill();
      } catch {
        /* ignore */
      }
    };
    if (opts.signal?.aborted) onAbort();
    else opts.signal?.addEventListener("abort", onAbort, { once: true });

    // 写入一条 user 消息后关闭 stdin；CC 在 EOF 后返回 result
    try {
      child.stdin?.on("error", () => {
        /* EPIPE：进程已退出，由 stdout/超时分支处理 */
      });
      child.stdin?.write(
        JSON.stringify({
          type: "user",
          message: {
            role: "user",
            content: [{ type: "text", text: lastUser.content }],
          },
        }) + "\n",
      );
      child.stdin?.end();
    } catch {
      /* 交给退出码/超时处理 */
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

    const rl = createInterface({ input: child.stdout! });
    let gotResult = false;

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

      yield { type: "raw", payload: ev };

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
    opts.signal?.removeEventListener("abort", onAbort);

    if (!gotResult) {
      if (opts.signal?.aborted) {
        yield { type: "error", message: "运行已中止" };
        return;
      }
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
