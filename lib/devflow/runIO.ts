// lib/devflow/runIO.ts
// AgentRun 输入/输出落盘与读取。大文本走 workspace 文件，SQLite 只存相对路径。

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import * as path from "node:path";
import { AgentRun } from "./types";

export const RUN_EVENT_MAX_BYTES = 20 * 1024 * 1024;

export type RunIOStatus = "recorded" | "legacy" | "missing";
export type RunFile = "input.md" | "events.jsonl" | "output.md";

export function runRelPath(runId: string, file: RunFile): string {
  return `runs/${runId}/${file}`;
}

export class RunIO {
  private readonly dir: string;
  private bytes: number;
  private truncated = false;

  constructor(
    workspaceDir: string,
    readonly runId: string,
  ) {
    this.dir = path.join(workspaceDir, "runs", runId);
    mkdirSync(this.dir, { recursive: true });
    this.bytes = fileSize(path.join(this.dir, "events.jsonl"));
  }

  get inputPath(): string {
    return runRelPath(this.runId, "input.md");
  }

  get eventsPath(): string {
    return runRelPath(this.runId, "events.jsonl");
  }

  get outputPath(): string {
    return runRelPath(this.runId, "output.md");
  }

  writeInput(systemPrompt: string, prompt: string): string {
    const body = `# System prompt\n\n${systemPrompt}\n\n# User prompt\n\n${prompt}\n`;
    writeFileSync(path.join(this.dir, "input.md"), body, "utf8");
    return this.inputPath;
  }

  appendEvent(source: "adapter" | "engine", event: unknown): void {
    if (this.truncated) return;
    const line = JSON.stringify({
      at: new Date().toISOString(),
      source,
      event,
    }) + "\n";
    const size = Buffer.byteLength(line);
    if (this.bytes + size > RUN_EVENT_MAX_BYTES) {
      appendFileSync(
        path.join(this.dir, "events.jsonl"),
        JSON.stringify({
          at: new Date().toISOString(),
          source: "engine",
          event: { type: "truncated", reason: "size_limit", limitBytes: RUN_EVENT_MAX_BYTES },
        }) + "\n",
      );
      this.truncated = true;
      return;
    }
    appendFileSync(path.join(this.dir, "events.jsonl"), line);
    this.bytes += size;
  }

  writeOutput(status: "succeeded" | "failed" | "aborted", content: string): string {
    const prefix = status === "succeeded" ? "" : `[status: ${status}]\n\n`;
    writeFileSync(path.join(this.dir, "output.md"), prefix + content, "utf8");
    return this.outputPath;
  }
}

export interface RunEventRow {
  index: number;
  event?: unknown;
  raw?: string;
}

export function readRunIO(
  workspaceDir: string,
  run: Pick<AgentRun, "inputPath" | "eventsPath" | "outputPath">,
): { status: RunIOStatus; input: string | null; output: string | null } {
  const hasPaths = !!(run.inputPath || run.eventsPath || run.outputPath);
  if (!hasPaths) return { status: "legacy", input: null, output: null };
  const input = readText(workspaceDir, run.inputPath);
  const output = readText(workspaceDir, run.outputPath);
  const eventsExists = fileExists(workspaceDir, run.eventsPath);
  return {
    status: input !== null || output !== null || eventsExists ? "recorded" : "missing",
    input,
    output,
  };
}

export function readRunEvents(
  workspaceDir: string,
  run: Pick<AgentRun, "eventsPath">,
  offset = 0,
  limit = 500,
): { events: RunEventRow[]; total: number; truncated: boolean } {
  const text = readText(workspaceDir, run.eventsPath);
  if (!text) return { events: [], total: 0, truncated: false };
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const parsed = lines.map((line) => {
    try {
      return { parsed: true as const, value: JSON.parse(line) };
    } catch {
      return { parsed: false as const, value: line };
    }
  });
  const truncated = parsed.some(
    (row) =>
      row.parsed &&
      (row.value as any)?.source === "engine" &&
      (row.value as any)?.event?.type === "truncated",
  );
  const events: RunEventRow[] = parsed
    .slice(offset, offset + limit)
    .map((row, i) =>
      row.parsed
        ? { index: offset + i, event: row.value }
        : { index: offset + i, raw: row.value as string },
    );
  return { events, total: lines.length, truncated };
}

function readText(workspaceDir: string, rel?: string): string | null {
  if (!rel) return null;
  const abs = safeResolve(workspaceDir, rel);
  return existsSync(abs) ? readFileSync(abs, "utf8") : null;
}

function fileExists(workspaceDir: string, rel?: string): boolean {
  if (!rel) return false;
  return existsSync(safeResolve(workspaceDir, rel));
}

function safeResolve(workspaceDir: string, rel: string): string {
  const root = path.resolve(workspaceDir);
  const abs = path.resolve(root, rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    throw new Error(`非法运行文件路径: ${rel}`);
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
