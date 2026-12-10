// lib/devflow/changeset.ts
// 采集本次需求产生的全部改动：git status --porcelain + git diff + diff --stat。
// 只读操作；无 repoDir / 非 git 仓库时由调用方决定跳过或报错。

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Changeset, DevflowError } from "./types";

const execFileAsync = promisify(execFile);

const DEFAULT_MAX_BYTES = 200 * 1024;

async function git(cwd: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      encoding: "utf8",
    });
    return stdout;
  } catch (e) {
    throw new DevflowError(
      `git ${args.join(" ")} 失败: ${(e as Error).message}`,
      400,
      "GIT_FAILED",
    );
  }
}

export async function collectChangeset(
  repoDir: string,
  maxBytes = DEFAULT_MAX_BYTES,
): Promise<Changeset> {
  if (!repoDir?.trim()) {
    throw new DevflowError("未绑定代码库目录", 400, "REPO_MISSING");
  }
  const status = await git(repoDir, ["status", "--porcelain"]);
  // 空仓库没有 HEAD：stat/diff 都退化为不带 HEAD 的形式
  let hasHead = true;
  try {
    await git(repoDir, ["rev-parse", "--verify", "HEAD"]);
  } catch {
    hasHead = false;
  }
  const stat = hasHead
    ? await git(repoDir, ["diff", "--stat", "HEAD"])
    : await git(repoDir, ["diff", "--stat"]);
  let diff = hasHead
    ? await git(repoDir, ["diff", "HEAD"])
    : await git(repoDir, ["diff"]);

  const files = status
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const p = line.slice(3).trim();
      const arrow = p.split(" -> ");
      return (arrow[arrow.length - 1] ?? p).replace(/^"|"$/g, "");
    });

  const bytes = Buffer.byteLength(diff, "utf8");
  let truncated = false;
  if (bytes > maxBytes) {
    diff = Buffer.from(diff, "utf8").subarray(0, maxBytes).toString("utf8");
    diff += `\n\n[changeset 已截断：原始 ${bytes} 字节，保留前 ${maxBytes} 字节]`;
    truncated = true;
  }

  return { status, stat, diff, truncated, files };
}
