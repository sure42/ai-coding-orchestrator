// lib/modules/execution/verificationLog.ts
// 验证作业日志落盘：workspace/verifications/<jobId>/log.txt，JSONL 逐行追加，20MB 截断（只写一次标记）。
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import * as path from "node:path";
import { RUN_EVENT_MAX_BYTES } from "../../devflow/runIO";

export type VerificationLogStream = "stdout" | "stderr" | "system";

export class VerificationLog {
  private readonly file: string;
  private bytes: number;
  private truncated = false;
  readonly relPath: string;

  constructor(workspaceDir: string, jobId: string) {
    this.file = path.join(workspaceDir, "verifications", jobId, "log.txt");
    mkdirSync(path.dirname(this.file), { recursive: true });
    this.bytes = fileSize(this.file);
    this.relPath = `verifications/${jobId}/log.txt`;
  }

  /** 返回 "ok"；首次超限时写截断标记并返回 "truncated"。 */
  append(stream: VerificationLogStream, text: string): "ok" | "truncated" {
    if (this.truncated) return "ok";
    const line = JSON.stringify({ at: new Date().toISOString(), stream, text }) + "\n";
    const size = Buffer.byteLength(line);
    if (this.bytes + size > RUN_EVENT_MAX_BYTES) {
      appendFileSync(
        this.file,
        JSON.stringify({
          at: new Date().toISOString(),
          stream: "system",
          text: `[日志已截断: ${RUN_EVENT_MAX_BYTES} bytes]`,
        }) + "\n",
      );
      this.truncated = true;
      return "truncated";
    }
    appendFileSync(this.file, line);
    this.bytes += size;
    return "ok";
  }
}

export interface VerificationLogRow {
  index: number;
  stream?: string;
  text?: string;
  raw?: string;
}

export function readVerificationLog(
  workspaceDir: string,
  relPath: string | undefined,
  offset = 0,
  limit = 500,
): { lines: VerificationLogRow[]; total: number; truncated: boolean } {
  if (!relPath) return { lines: [], total: 0, truncated: false };
  const abs = safeResolve(workspaceDir, relPath);
  if (!existsSync(abs)) return { lines: [], total: 0, truncated: false };
  const rawLines = readFileSync(abs, "utf8").split(/\r?\n/).filter((l) => l.trim().length > 0);
  const parsed = rawLines.map((line, i) => {
    try {
      const o = JSON.parse(line);
      return {
        parsed: true as const,
        index: i,
        stream: String(o.stream ?? "system"),
        text: String(o.text ?? ""),
      };
    } catch {
      return { parsed: false as const, index: i, raw: line };
    }
  });
  const truncated = parsed.some(
    (p) => p.parsed && p.stream === "system" && p.text.includes("日志已截断"),
  );
  const lines: VerificationLogRow[] = parsed
    .slice(offset, offset + limit)
    .map((p) => (p.parsed ? { index: p.index, stream: p.stream, text: p.text } : { index: p.index, raw: p.raw }));
  return { lines, total: parsed.length, truncated };
}

function safeResolve(workspaceDir: string, rel: string): string {
  const root = path.resolve(workspaceDir);
  const abs = path.resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    throw new Error(`非法日志路径: ${rel}`);
  }
  return abs;
}

function fileSize(file: string): number {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}
