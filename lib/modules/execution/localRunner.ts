// lib/modules/execution/localRunner.ts
// RunnerPort 的本地实现：白名单可执行文件、shell=false、cwd 收容、env 白名单、
// 超时、取消（AbortSignal）、退出码映射。不是沙箱——受信本机用户仍可借白名单可执行文件做任意事。
import { spawn } from "cross-spawn";
import { realpathSync } from "node:fs";
import * as path from "node:path";
import { DevflowError } from "../../devflow/types";
import { RunnerLogEvent, RunnerPort, RunnerResult, RunCommand } from "../../core/ports";

export const ALLOWED_BINS = new Set([
  "pnpm", "pnpm.cmd", "npm", "npm.cmd", "npx", "npx.cmd",
  "node", "node.exe", "curl", "curl.exe", "git", "git.exe",
]);

const BASE_ENV = ["PATH", "PATHEXT", "SystemRoot", "TEMP", "TMP", "HOME", "USERPROFILE", "ComSpec"];

export function assertAllowedBin(argv0: string): void {
  const base = path.basename(argv0).toLowerCase();
  if (!ALLOWED_BINS.has(base)) {
    throw new DevflowError(`可执行文件不在白名单: ${argv0}`, 400, "BIN_NOT_ALLOWED");
  }
}

/** 把命令 cwd（相对 repoDir）解析并收容到 repoDir 内；未绑定 repoDir → REPO_NOT_BOUND。 */
export function resolveCommandCwd(repoDir: string | undefined, cwd?: string): string {
  if (!repoDir) throw new DevflowError("请先在需求详情绑定代码库目录", 409, "REPO_NOT_BOUND");
  const root = path.resolve(repoDir);
  const resolved = path.resolve(cwd ? path.resolve(root, cwd) : root);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new DevflowError("命令工作目录超出代码库范围", 409, "CWD_OUTSIDE_REPO");
  }
  let realRoot: string;
  let realResolved: string;
  try {
    realRoot = realpathSync(root);
    realResolved = realpathSync(resolved);
  } catch {
    throw new DevflowError("验证命令的 cwd 不存在", 409, "CWD_OUTSIDE_REPO");
  }
  if (realResolved !== realRoot && !realResolved.startsWith(realRoot + path.sep)) {
    throw new DevflowError("验证命令的 cwd 越出代码库", 409, "CWD_OUTSIDE_REPO");
  }
  return resolved;
}

export class LocalRunner implements RunnerPort {
  async *run(input: RunCommand): AsyncGenerator<RunnerLogEvent, RunnerResult> {
    assertAllowedBin(input.argv[0]);
    const startedAt = Date.now();
    const env = pickEnv(input.envAllowlist);

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(/*turbopackIgnore: true*/ input.argv[0], input.argv.slice(1), {
        shell: false,
        cwd: input.cwd,
        env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      throw new DevflowError(`无法启动验证命令: ${(err as Error).message}`, 500, "SPAWN_FAILED");
    }

    // spawn 的 ENOENT 是异步 error 事件；等 spawn/error 再继续，避免 unhandled error
    const spawnFailure = await new Promise<string | null>((resolve) => {
      child.once("spawn", () => resolve(null));
      child.once("error", (err: Error) => resolve(err.message));
    });
    if (spawnFailure) {
      throw new DevflowError(`无法启动验证命令: ${spawnFailure}`, 500, "SPAWN_FAILED");
    }

    const queue: RunnerLogEvent[] = [];
    let wake: (() => void) | null = null;
    let closed = false;
    let exitCode: number | null = null;
    const notify = () => {
      const w = wake;
      wake = null;
      w?.();
    };
    const push = (ev: RunnerLogEvent) => {
      queue.push(ev);
      notify();
    };

    child.stdout?.on("data", (chunk: Buffer) => push({ type: "log", stream: "stdout", text: chunk.toString("utf8") }));
    child.stderr?.on("data", (chunk: Buffer) => push({ type: "log", stream: "stderr", text: chunk.toString("utf8") }));
    child.once("close", (code) => {
      exitCode = code;
      closed = true;
      notify();
    });
    child.on("error", () => {
      closed = true;
      notify();
    });

    let timedOut = false;
    let cancelled = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch { /* ignore */ }
    }, input.timeoutMs);
    timer.unref?.();

    const onAbort = () => {
      cancelled = true;
      try { child.kill(); } catch { /* ignore */ }
    };
    if (input.signal.aborted) onAbort();
    else input.signal.addEventListener("abort", onAbort, { once: true });

    while (!closed || queue.length) {
      if (queue.length) yield queue.shift()!;
      else await new Promise<void>((r) => { wake = r; });
    }

    clearTimeout(timer);
    input.signal.removeEventListener("abort", onAbort);

    const status = timedOut
      ? "timed_out"
      : cancelled
        ? "cancelled"
        : exitCode === input.expectedExitCode
          ? "succeeded"
          : "failed";
    return { status, exitCode, durationMs: Date.now() - startedAt };
  }
}

function pickEnv(allowlist: string[]): NodeJS.ProcessEnv {
  const env = {} as NodeJS.ProcessEnv;
  for (const name of [...BASE_ENV, ...allowlist]) {
    const v = process.env[name];
    if (v !== undefined) env[name] = v;
  }
  return env;
}
