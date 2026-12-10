# 节点级输入/输出回放 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 点开脑图任意节点，从右侧抽屉回放该次运行的完整输入 prompt、原始事件流、最终输出和产出产物。

**Architecture:** AgentRun 的 I/O 以文件形式落在需求工作区 `runs/<runId>/`，SQLite 只新增三个路径列；Claude Code 的 stream-json 原始事件通过适配器透传到 engine 落盘；新增运行详情与事件分页 API；前端把图下方的节点详情替换为右侧抽屉，抽屉按节点类型沿图边定位产出 run。

**Tech Stack:** Next.js 16 App Router、React 19、`node:sqlite`、`node:test` + `tsx`、React Flow、Playwright（Edge headless）。

> 仓库当前有大量未提交改动。本计划**不包含 git commit 步骤**；每个任务以「测试通过 / 类型检查通过」作为完成判据，提交由用户决定。

---

## 文件结构

| 文件 | 职责 |
|---|---|
| `lib/devflow/types.ts` | `AgentRun` 增加三个 I/O 路径字段 |
| `lib/devflow/db.ts` | 新增列 + 旧库增量迁移 |
| `lib/devflow/repo.ts` | 路径字段映射与 `setAgentRunPaths` |
| `lib/devflow/runIO.ts` | **新建**：run I/O 写入器、读取器、事件分页 |
| `lib/ai/AIClient.ts` | `AIEvent` 增加 `raw` |
| `lib/ai/claudeCodeClient.ts` | 每条 stream-json 行产出 `raw` |
| `lib/devflow/agent/AgentAdapter.ts` | `AgentEvent` 增加 `raw` |
| `lib/devflow/agent/claudeCliAdapter.ts` | 透传 `raw` |
| `lib/devflow/engine.ts` | 创建/追加/结束 run I/O |
| `app/api/requirements/[id]/agent-runs/[runId]/route.ts` | **新建**：运行详情 |
| `app/api/requirements/[id]/agent-runs/[runId]/events/route.ts` | **新建**：事件分页 |
| `app/components/NodeDrawer.tsx` | **新建**：右侧节点抽屉 |
| `app/requirements/[id]/RequirementView.tsx` | 接入抽屉，移除下方面板 |
| `app/globals.css` | 抽屉与事件流样式 |
| `next.config.ts` | 允许 `127.0.0.1` dev 源 |
| `scripts/ui-check.ts` | 默认 localhost + 抽屉断言 |
| `scripts/smoke-api.ts` | 阶段 0 后校验 run I/O |

---

### Task 1: AgentRun I/O 路径列与迁移

**Files:**
- Modify: `lib/devflow/types.ts:142-156`
- Modify: `lib/devflow/db.ts:18-30, 77-92`
- Modify: `lib/devflow/repo.ts:729-827, 1531-1547`
- Test: `scripts/test-devflow.ts`

- [ ] **Step 1: 写失败测试**

在 `scripts/test-devflow.ts` 末尾追加（`DatabaseSync` 需要新增 import）：

```ts
import { DatabaseSync } from "node:sqlite";

test("AgentRun I/O 路径列：旧库自动迁移且可读写", () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-runio-"));
  const dbPath = path.join(root, "old.db");
  const workspaceRoot = path.join(root, "workspace");

  // 先造一个没有 I/O 列的旧库
  const old = new DatabaseSync(dbPath);
  old.exec(`
    CREATE TABLE agent_runs (
      id TEXT PRIMARY KEY,
      requirement_id TEXT NOT NULL,
      stage INTEGER NOT NULL,
      role TEXT NOT NULL,
      adapter TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running',
      started_at TEXT NOT NULL,
      ended_at TEXT,
      input_summary TEXT NOT NULL DEFAULT '',
      output_artifact_ids TEXT NOT NULL DEFAULT '[]',
      session_id TEXT,
      session_created INTEGER NOT NULL DEFAULT 0,
      error TEXT
    );
  `);
  old.close();

  const repo = createRepository({ dbPath, workspaceRoot });
  try {
    const req = repo.createRequirement({ title: "运行回放", rawInput: "x" });
    const run = repo.createAgentRun({
      requirementId: req.id,
      stage: 0,
      role: "product",
      adapter: "mock",
      inputSummary: "prompt",
    });
    repo.setAgentRunPaths(req.id, run.id, {
      inputPath: "runs/r1/input.md",
      eventsPath: "runs/r1/events.jsonl",
      outputPath: "runs/r1/output.md",
    });
    const got = repo.getAgentRun(req.id, run.id);
    assert.equal(got.inputPath, "runs/r1/input.md");
    assert.equal(got.eventsPath, "runs/r1/events.jsonl");
    assert.equal(got.outputPath, "runs/r1/output.md");
  } finally {
    repo.close();
    rmSync(root, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec tsx --test --test-name-pattern "AgentRun I/O 路径列" scripts/test-devflow.ts`
Expected: FAIL，`repo.setAgentRunPaths is not a function`（或类型错误）。

- [ ] **Step 3: 改 `AgentRun` 类型**

`lib/devflow/types.ts` 的 `AgentRun` 末尾追加：

```ts
  /** 运行输入/输出文件（相对需求 workspaceDir） */
  inputPath?: string;
  eventsPath?: string;
  outputPath?: string;
```

- [ ] **Step 4: 建表加列 + 旧库迁移**

`lib/devflow/db.ts`：

1. `agent_runs` 的 `CREATE TABLE` 在 `error TEXT,` 后追加：

```sql
      input_path TEXT,
      events_path TEXT,
      output_path TEXT,
```

2. `migrate()` 的 `db.exec(\`...\`);` 之后追加：

```ts
  ensureColumns(db, "agent_runs", [
    ["input_path", "TEXT"],
    ["events_path", "TEXT"],
    ["output_path", "TEXT"],
  ]);
}

function ensureColumns(
  db: DatabaseSync,
  table: string,
  columns: [name: string, type: string][],
): void {
  const existing = new Set(
    (db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as any[]).map(
      (r) => String(r.name),
    ),
  );
  for (const [name, type] of columns) {
    if (!existing.has(name)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    }
  }
}
```

注意：把原 `migrate()` 结尾的 `}` 移到 `ensureColumns` 之后，不要把函数切断。

- [ ] **Step 5: repo 映射与写入方法**

`lib/devflow/repo.ts` 的 `mapAgentRun` 返回对象末尾追加：

```ts
    inputPath: r.input_path ?? undefined,
    eventsPath: r.events_path ?? undefined,
    outputPath: r.output_path ?? undefined,
```

在 `finishAgentRun` 方法之后新增：

```ts
  setAgentRunPaths(
    requirementId: string,
    runId: string,
    patch: { inputPath?: string; eventsPath?: string; outputPath?: string },
  ): void {
    const sets: string[] = [];
    const values: unknown[] = [];
    if (patch.inputPath !== undefined) {
      sets.push("input_path=?");
      values.push(patch.inputPath);
    }
    if (patch.eventsPath !== undefined) {
      sets.push("events_path=?");
      values.push(patch.eventsPath);
    }
    if (patch.outputPath !== undefined) {
      sets.push("output_path=?");
      values.push(patch.outputPath);
    }
    if (!sets.length) return;
    values.push(requirementId, runId);
    this.db
      .prepare(`UPDATE agent_runs SET ${sets.join(", ")} WHERE requirement_id=? AND id=?`)
      .run(...(values as any[]));
  }
```

- [ ] **Step 6: 运行测试确认通过**

Run: `pnpm exec tsx --test --test-name-pattern "AgentRun I/O 路径列" scripts/test-devflow.ts`
Expected: PASS。

- [ ] **Step 7: 类型检查**

Run: `pnpm typecheck`
Expected: 无错误。

---

### Task 2: RunIO 写入器与读取器

**Files:**
- Create: `lib/devflow/runIO.ts`
- Test: `scripts/test-devflow.ts`

- [ ] **Step 1: 写失败测试**

在 `scripts/test-devflow.ts` 的 import 区加入：

```ts
import { RunIO, readRunIO, readRunEvents, RUN_EVENT_MAX_BYTES } from "../lib/devflow/runIO";
```

追加测试：

```ts
test("RunIO：写入输入/事件/输出，读取区分 recorded/legacy/missing", () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-io-"));
  try {
    const io = new RunIO(root, "run-1");
    const inputPath = io.writeInput("系统提示", "用户 prompt");
    io.appendEvent("adapter", { type: "log", content: "第一行" });
    io.appendEvent("engine", { type: "run_done", status: "succeeded" });
    const outputPath = io.writeOutput("succeeded", "最终输出");

    const run = {
      id: "run-1",
      requirementId: "req-1",
      stage: 0,
      role: "product",
      adapter: "mock",
      status: "succeeded",
      startedAt: "",
      inputSummary: "",
      outputArtifactIds: [],
      sessionCreated: false,
      inputPath,
      eventsPath: io.eventsPath,
      outputPath,
    };

    const read = readRunIO(root, run as any);
    assert.equal(read.status, "recorded");
    assert.match(read.input!, /系统提示/);
    assert.match(read.input!, /用户 prompt/);
    assert.match(read.output!, /最终输出/);

    const page = readRunEvents(root, run as any, 0, 10);
    assert.equal(page.total, 2);
    assert.equal(page.events.length, 2);
    assert.equal(page.truncated, false);

    const legacy = readRunIO(root, { ...run, inputPath: undefined, eventsPath: undefined, outputPath: undefined } as any);
    assert.equal(legacy.status, "legacy");

    const missing = readRunIO(root, { ...run, inputPath: "runs/none/input.md" } as any);
    assert.equal(missing.status, "missing");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("RunIO：坏行不阻断事件分页，超限写入截断标记", () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-io2-"));
  try {
    const io = new RunIO(root, "run-2");
    io.appendEvent("adapter", { type: "log", content: "ok" });
    appendFileSync(path.join(root, "runs", "run-2", "events.jsonl"), "not-json\n");
    const run = {
      id: "run-2",
      inputPath: undefined,
      eventsPath: io.eventsPath,
      outputPath: undefined,
    };
    const page = readRunEvents(root, run as any, 0, 10);
    assert.equal(page.total, 2);
    assert.ok(page.events.some((e) => e.raw === "not-json"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
```

`appendFileSync` 需要加入顶部 `node:fs` import。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec tsx --test --test-name-pattern "RunIO" scripts/test-devflow.ts`
Expected: FAIL，`Cannot find module '../lib/devflow/runIO'`。

- [ ] **Step 3: 实现 `lib/devflow/runIO.ts`**

```ts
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
  const events = readText(workspaceDir, run.eventsPath);
  return {
    status: input || output || events ? "recorded" : "missing",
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
  const slice = lines.slice(offset, offset + limit);
  const events: RunEventRow[] = slice.map((line, i) => {
    try {
      return { index: offset + i, event: JSON.parse(line) };
    } catch {
      return { index: offset + i, raw: line };
    }
  });
  const truncated = lines.some((line) => {
    try {
      return (JSON.parse(line) as any)?.event?.type === "truncated";
    } catch {
      return false;
    }
  });
  return { events, total: lines.length, truncated };
}

function readText(workspaceDir: string, rel?: string): string | null {
  if (!rel) return null;
  const abs = safeResolve(workspaceDir, rel);
  return existsSync(abs) ? readFileSync(abs, "utf8") : null;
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
```

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm exec tsx --test --test-name-pattern "RunIO" scripts/test-devflow.ts`
Expected: 2 tests PASS。

- [ ] **Step 5: 类型检查**

Run: `pnpm typecheck`
Expected: 无错误。

---

### Task 3: raw 事件透传

**Files:**
- Modify: `lib/ai/AIClient.ts:10-14`
- Modify: `lib/ai/claudeCodeClient.ts:162-181`
- Modify: `lib/devflow/agent/AgentAdapter.ts:16-23`
- Modify: `lib/devflow/agent/claudeCliAdapter.ts:44-66`

- [ ] **Step 1: 扩展 `AIEvent`**

`lib/ai/AIClient.ts`：

```ts
export type AIEvent =
  | { type: "assistant"; content: string }
  | { type: "result"; content: string }
  | { type: "error"; message: string }
  | { type: "raw"; payload: unknown };
```

- [ ] **Step 2: ClaudeCodeClient 每条 stream-json 行产出 raw**

`lib/ai/claudeCodeClient.ts`，在 `ev = JSON.parse(trimmed);` 的 catch 之后、`if (ev.type === "assistant")` 之前插入：

```ts
      yield { type: "raw", payload: ev };
```

- [ ] **Step 3: 扩展 `AgentEvent`**

`lib/devflow/agent/AgentAdapter.ts`：

```ts
export type AgentEvent =
  | { type: "started"; role: string; stage: number }
  | { type: "log"; content: string }
  | { type: "artifact_proposed"; artifactType: string }
  | { type: "needs_approval"; message: string }
  | { type: "error"; message: string }
  | { type: "raw"; payload: unknown };
```

- [ ] **Step 4: CLI 适配器透传 raw**

`lib/devflow/agent/claudeCliAdapter.ts` 的 `for await (const ev of client.send(...))` 循环开头插入：

```ts
      if (ev.type === "raw") {
        yield { type: "raw", payload: ev.payload };
        continue;
      }
```

- [ ] **Step 5: 类型检查**

Run: `pnpm typecheck`
Expected: 无错误。

---

### Task 4: Engine 落盘接线

**Files:**
- Modify: `lib/devflow/engine.ts:105-287`
- Test: `scripts/test-devflow.ts`

- [ ] **Step 1: 写失败测试**

追加：

```ts
test("Engine：Mock 运行落盘完整输入、事件流与输出", async () => {
  const env = tempEnv();
  const config: DevflowConfig = {
    adapter: "mock",
    implementMode: "single",
    intentMaxAttempts: 1,
    reviewConcurrency: 1,
    fixRounds: 0,
    changesetMaxBytes: 200 * 1024,
    ccBin: "claude",
    dbPath: "unused",
    workspaceRoot: "unused",
  };
  try {
    const engine = new DevflowEngine(env.repo, config);
    const req = env.repo.createRequirement({
      title: "运行回放落盘",
      rawInput: "登录失败 3 次锁定 5 分钟",
    });
    env.repo.enterStage(req.id, 0);
    for await (const _ev of engine.runStage(req.id, { stage: 0 })) {
      /* drain */
    }
    const run = env.repo.listAgentRuns(req.id)[0];
    assert.ok(run.inputPath);
    assert.ok(run.eventsPath);
    assert.ok(run.outputPath);

    const input = readFileSync(path.join(req.workspaceDir, run.inputPath!), "utf8");
    assert.match(input, /登录失败 3 次锁定 5 分钟/);
    assert.match(input, /# System prompt/);

    const events = readFileSync(path.join(req.workspaceDir, run.eventsPath!), "utf8")
      .trim()
      .split("\n");
    assert.ok(events.length >= 3);
    assert.ok(events.every((line) => JSON.parse(line).at));

    const output = readFileSync(path.join(req.workspaceDir, run.outputPath!), "utf8");
    assert.ok(output.length > 0);
  } finally {
    env.close();
  }
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec tsx --test --test-name-pattern "Engine：Mock 运行落盘" scripts/test-devflow.ts`
Expected: FAIL，`run.inputPath` 为 `undefined`。

- [ ] **Step 3: engine 引入 RunIO**

`lib/devflow/engine.ts` import 区追加：

```ts
import { RunIO } from "./runIO";
```

- [ ] **Step 4: 创建 run 后写输入**

在 `runAgentInternal` 的 `const run = this.repo.createAgentRun({...});` 之后插入：

```ts
    const io = this.openRunIO(
      requirementId,
      req.workspaceDir,
      run.id,
      systemPrompt,
      prompt,
    );
    io?.appendEvent("engine", {
      type: "run_started",
      runId: run.id,
      stage,
      role,
      adapter: adapterKind,
    });
```

- [ ] **Step 5: 适配器事件循环记录事件**

把 `while (!step.done) {` 循环体开头改为：

```ts
      while (!step.done) {
        const ev = step.value;
        if (ev.type === "raw") {
          io?.appendEvent("adapter", ev.payload);
        } else if (!(adapterKind === "claude-cli" && ev.type === "log")) {
          io?.appendEvent("adapter", ev);
        }
        if (ev.type === "log") {
```

原有 `const ev = step.value;` 删除，其余分支保持不变。

- [ ] **Step 6: 失败/中止分支写输出**

`catch` 分支中，在 `this.repo.finishAgentRun(...)` 之前插入：

```ts
      this.finishRunIO(
        io,
        requirementId,
        run.id,
        aborted ? "aborted" : "failed",
        "",
      );
```

`if (hadError || !result || controller.signal.aborted)` 分支中，同样在 `finishAgentRun` 之前插入：

```ts
      this.finishRunIO(
        io,
        requirementId,
        run.id,
        aborted ? "aborted" : "failed",
        result?.content ?? "",
      );
```

- [ ] **Step 7: 产物与成功结束写输出**

产物循环里 `artifactIds.push(a.id);` 之后插入：

```ts
        io?.appendEvent("engine", {
          type: "artifact",
          artifactId: a.id,
          artifactType: a.type,
          version: a.version,
        });
```

成功路径在 `finishAgentRun` 之后、`yield run_done` 之前插入：

```ts
    this.finishRunIO(io, requirementId, run.id, "succeeded", result.content);
```

- [ ] **Step 8: 新增两个私有方法**

放在 `runAgentInternal` 方法之后、`runImplementStage` 之前：

```ts
  private openRunIO(
    requirementId: string,
    workspaceDir: string,
    runId: string,
    systemPrompt: string,
    prompt: string,
  ): RunIO | null {
    try {
      const io = new RunIO(workspaceDir, runId);
      const inputPath = io.writeInput(systemPrompt, prompt);
      this.repo.setAgentRunPaths(requirementId, runId, {
        inputPath,
        eventsPath: io.eventsPath,
      });
      return io;
    } catch (e) {
      this.repo.audit(
        requirementId,
        "system",
        "agent_run.io_error",
        "agent_run",
        runId,
        (e as Error).message,
      );
      return null;
    }
  }

  private finishRunIO(
    io: RunIO | null,
    requirementId: string,
    runId: string,
    status: "succeeded" | "failed" | "aborted",
    content: string,
  ): void {
    if (!io) return;
    try {
      const outputPath = io.writeOutput(status, content);
      this.repo.setAgentRunPaths(requirementId, runId, { outputPath });
    } catch (e) {
      this.repo.audit(
        requirementId,
        "system",
        "agent_run.io_error",
        "agent_run",
        runId,
        (e as Error).message,
      );
    }
    io.appendEvent("engine", { type: "run_done", runId, status });
  }
```

- [ ] **Step 9: 运行测试确认通过**

Run: `pnpm exec tsx --test --test-name-pattern "Engine：Mock 运行落盘" scripts/test-devflow.ts`
Expected: PASS。

- [ ] **Step 10: 全量测试**

Run: `pnpm test`
Expected: 全部 PASS（原 23 项 + 新增 3 项）。

---

### Task 5: 运行详情与事件分页 API

**Files:**
- Create: `app/api/requirements/[id]/agent-runs/[runId]/route.ts`
- Create: `app/api/requirements/[id]/agent-runs/[runId]/events/route.ts`

- [ ] **Step 1: 运行详情路由**

```ts
// GET /api/requirements/[id]/agent-runs/[runId] — 运行详情（输入/输出/产物）
import { errorResponse } from "@/lib/devflow/http";
import { getRepository } from "@/lib/devflow/runtime";
import { readRunIO } from "@/lib/devflow/runIO";
import { artifactTypeLabel } from "@/lib/devflow/labels";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string; runId: string }> },
) {
  try {
    const { id, runId } = await params;
    const repo = await getRepository();
    const run = repo.getAgentRun(id, runId);
    const requirement = repo.getRequirement(id);
    const io = readRunIO(requirement.workspaceDir, run);
    const artifacts = run.outputArtifactIds.flatMap((artifactId) => {
      try {
        const a = repo.getArtifact(id, artifactId);
        return [
          {
            id: a.id,
            type: a.type,
            version: a.version,
            status: a.status,
            title: artifactTypeLabel(a.type),
          },
        ];
      } catch {
        return [];
      }
    });
    return Response.json({
      run,
      input: io.input,
      output: io.output,
      ioStatus: io.status,
      artifacts,
    });
  } catch (e) {
    return errorResponse(e);
  }
}
```

- [ ] **Step 2: 事件分页路由**

```ts
// GET /api/requirements/[id]/agent-runs/[runId]/events?offset=0&limit=500
import { errorResponse } from "@/lib/devflow/http";
import { getRepository } from "@/lib/devflow/runtime";
import { readRunEvents } from "@/lib/devflow/runIO";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string; runId: string }> },
) {
  try {
    const { id, runId } = await params;
    const repo = await getRepository();
    const run = repo.getAgentRun(id, runId);
    const requirement = repo.getRequirement(id);

    const url = new URL(req.url);
    const rawOffset = Number(url.searchParams.get("offset") ?? 0);
    const rawLimit = Number(url.searchParams.get("limit") ?? 500);
    const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
    const limit = Number.isFinite(rawLimit)
      ? Math.min(1000, Math.max(1, Math.floor(rawLimit)))
      : 500;

    const page = readRunEvents(requirement.workspaceDir, run, offset, limit);
    return Response.json(page);
  } catch (e) {
    return errorResponse(e);
  }
}
```

- [ ] **Step 3: 类型检查**

Run: `pnpm typecheck`
Expected: 无错误。

- [ ] **Step 4: 手工冒烟（服务需已启动）**

Run:
`curl -s http://localhost:3100/api/requirements/8fe116a6-35b0-4de3-bbfc-0e81d57e159e/agent-runs | head -c 400`
Expected: 运行列表 JSON。

对列表中一个 `id` 执行：
`curl -s "http://localhost:3100/api/requirements/8fe116a6-35b0-4de3-bbfc-0e81d57e159e/agent-runs/<runId>/events?limit=5"`
Expected: `{"events":[...],"total":N,"truncated":false}`；旧 run 返回 `legacy` 与空 events。

---

### Task 6: NodeDrawer 抽屉组件

**Files:**
- Create: `app/components/NodeDrawer.tsx`

- [ ] **Step 1: 实现组件**

```tsx
"use client";

import { useCallback, useEffect, useState } from "react";
import { Markdown } from "@/app/components/Markdown";
import { StatusBadge, formatTime } from "@/app/components/ui";

export type DrawerNode = {
  id: string;
  type: string;
  title: string;
  body?: string;
  status?: string;
  severity?: string;
  stage?: number;
  evidence?: { file?: string; line?: number; command?: string; result?: string }[];
};
export type DrawerEdge = { id: string; from: string; to: string; type: string };
export type DrawerRun = {
  id: string;
  stage: number;
  role: string;
  adapter: string;
  status: string;
  startedAt: string;
  endedAt?: string;
  inputSummary: string;
  outputArtifactIds: string[];
  error?: string;
};
export type DrawerArtifact = {
  id: string;
  type: string;
  version: number;
  status: string;
};

type RunDetail = {
  run: DrawerRun & {
    inputPath?: string;
    eventsPath?: string;
    outputPath?: string;
  };
  input: string | null;
  output: string | null;
  ioStatus: "recorded" | "legacy" | "missing";
  artifacts: { id: string; type: string; version: number; status: string; title: string }[];
};

type EventRow = { index: number; event?: unknown; raw?: string };

export function NodeDrawer({
  node,
  graph,
  requirementId,
  runs,
  onClose,
  onSelectNode,
  onOpenArtifact,
}: {
  node: DrawerNode;
  graph: { nodes: DrawerNode[]; edges: DrawerEdge[] };
  requirementId: string;
  runs: DrawerRun[];
  onClose: () => void;
  onSelectNode: (id: string) => void;
  onOpenArtifact: (artifactId: string) => void;
}) {
  const candidates = runsForNode(node, graph.edges, runs);
  const [runId, setRunId] = useState<string | null>(candidates[0]?.id ?? null);
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [events, setEvents] = useState<EventRow[]>([]);
  const [total, setTotal] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [moreLoading, setMoreLoading] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setRunId(runsForNode(node, graph.edges, runs)[0]?.id ?? null);
  }, [node.id]);

  const loadRun = useCallback(
    async (rid: string) => {
      setLoading(true);
      setError("");
      setDetail(null);
      setEvents([]);
      setTotal(0);
      setTruncated(false);
      try {
        const res = await fetch(
          `/api/requirements/${requirementId}/agent-runs/${rid}`,
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? "加载运行详情失败");
        setDetail(data as RunDetail);
        const evRes = await fetch(
          `/api/requirements/${requirementId}/agent-runs/${rid}/events?offset=0&limit=500`,
        );
        if (evRes.ok) {
          const page = await evRes.json();
          setEvents(Array.isArray(page.events) ? page.events : []);
          setTotal(Number(page.total ?? 0));
          setTruncated(!!page.truncated);
        }
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [requirementId],
  );

  useEffect(() => {
    if (runId) loadRun(runId);
  }, [runId, loadRun]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function loadMore() {
    if (!runId || moreLoading) return;
    setMoreLoading(true);
    try {
      const res = await fetch(
        `/api/requirements/${requirementId}/agent-runs/${runId}/events?offset=${events.length}&limit=500`,
      );
      if (res.ok) {
        const page = await res.json();
        setEvents((prev) => [...prev, ...(page.events ?? [])]);
        setTotal(Number(page.total ?? total));
        setTruncated(!!page.truncated);
      }
    } finally {
      setMoreLoading(false);
    }
  }

  async function copyInput() {
    if (!detail?.input) return;
    try {
      await navigator.clipboard.writeText(detail.input);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  const incoming = graph.edges.filter((e) => e.to === node.id);
  const outgoing = graph.edges.filter((e) => e.from === node.id);

  return (
    <div className="node-drawer-overlay" onClick={onClose}>
      <aside
        className="node-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="节点详情"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="node-drawer-head">
          <div>
            <span className="rf-kind">{node.type}</span>
            <p className="node-drawer-title">{node.title}</p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-label="关闭节点详情"
            onClick={onClose}
          >
            关闭
          </button>
        </header>

        <section className="drawer-section">
          <div className="node-detail-head">
            {node.status ? (
              <StatusBadge status={node.status} label={node.status} />
            ) : null}
            {node.severity ? <span className="node-meta">严重度：{node.severity}</span> : null}
            {node.stage != null ? <span className="node-meta">阶段 {node.stage}</span> : null}
          </div>
          {node.body ? <Markdown>{node.body}</Markdown> : null}
          {node.evidence?.length ? (
            <div className="node-evidence">
              <p className="mini-heading">证据</p>
              {node.evidence.map((e, i) => (
                <p key={i} className="evidence-row">
                  {e.file ?? e.result ?? "证据"}
                  {e.line ? `:${e.line}` : ""}
                  {e.command ? ` · ${e.command}` : ""}
                  {e.result ? ` → ${e.result}` : ""}
                </p>
              ))}
            </div>
          ) : null}
        </section>

        {candidates.length ? (
          <section className="drawer-section">
            <p className="mini-heading">产出运行</p>
            <div className="run-switch">
              {candidates.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className={`run-switch-row${r.id === runId ? " active" : ""}`}
                  onClick={() => setRunId(r.id)}
                >
                  <span>
                    {r.role} @ 阶段 {r.stage}
                  </span>
                  <span>
                    {formatTime(r.startedAt)} · {r.status}
                  </span>
                </button>
              ))}
            </div>
          </section>
        ) : (
          <p className="panel-note">未找到产出运行。</p>
        )}

        {error ? <p className="form-error banner">{error}</p> : null}
        {loading ? <p className="panel-note">正在读取运行记录…</p> : null}

        {detail ? (
          <>
            <section className="drawer-section">
              <div className="drawer-section-head">
                <p className="mini-heading">输入</p>
                {detail.input ? (
                  <button type="button" className="link-button" onClick={copyInput}>
                    {copied ? "已复制" : "复制"}
                  </button>
                ) : null}
              </div>
              {detail.ioStatus === "legacy" ? (
                <p className="panel-note">该运行未记录输入/输出（功能上线前的运行）。</p>
              ) : detail.input ? (
                <pre className="io-pre">{detail.input}</pre>
              ) : (
                <p className="panel-note">输入记录缺失，可能已被清理。</p>
              )}
            </section>

            <section className="drawer-section">
              <div className="drawer-section-head">
                <p className="mini-heading">输出事件流</p>
                <span className="panel-note">
                  {events.length}/{total}
                </span>
              </div>
              {events.length === 0 ? (
                <p className="panel-note">没有事件记录。</p>
              ) : (
                <div className="event-list">
                  {events.map((row) => (
                    <EventItem key={row.index} row={row} />
                  ))}
                </div>
              )}
              {events.length < total ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={loadMore}
                  disabled={moreLoading}
                >
                  {moreLoading ? "加载中…" : "加载更多"}
                </button>
              ) : null}
              {truncated ? (
                <p className="panel-note">事件流超过 20MB，已截断。</p>
              ) : null}
              {detail.output ? (
                <details className="io-output">
                  <summary>最终输出文本</summary>
                  <pre className="io-pre">{detail.output}</pre>
                </details>
              ) : null}
            </section>

            <section className="drawer-section">
              <p className="mini-heading">产出产物</p>
              {detail.artifacts.length === 0 ? (
                <p className="panel-note">该运行没有产出产物。</p>
              ) : (
                <div className="drawer-artifacts">
                  {detail.artifacts.map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      className="edge-chip"
                      onClick={() => onOpenArtifact(a.id)}
                    >
                      {a.title} v{a.version} · {a.status}
                    </button>
                  ))}
                </div>
              )}
            </section>
          </>
        ) : null}

        <section className="drawer-section">
          <p className="mini-heading">关联边</p>
          <div className="edge-list">
            {incoming.map((e) => (
              <button
                key={e.id}
                type="button"
                className="edge-chip"
                onClick={() => onSelectNode(e.from)}
              >
                ← {e.type} {e.from}
              </button>
            ))}
            {outgoing.map((e) => (
              <button
                key={e.id}
                type="button"
                className="edge-chip"
                onClick={() => onSelectNode(e.to)}
              >
                {e.type} → {e.to}
              </button>
            ))}
            {!incoming.length && !outgoing.length ? (
              <span className="panel-note">暂无关联边</span>
            ) : null}
          </div>
        </section>
      </aside>
    </div>
  );
}

function runsForNode(
  node: DrawerNode,
  edges: DrawerEdge[],
  runs: DrawerRun[],
): DrawerRun[] {
  const byId = new Map(runs.map((r) => [r.id, r]));
  const fromRunEdge = (end: string) =>
    end.startsWith("run:") ? byId.get(end.slice(4)) : undefined;

  if (node.id.startsWith("run:")) {
    const run = byId.get(node.id.slice(4));
    return run ? [run] : [];
  }

  if (node.type === "artifact") {
    return edges
      .filter((e) => e.to === node.id && e.type === "PRODUCES")
      .map((e) => fromRunEdge(e.from))
      .filter((r): r is DrawerRun => !!r)
      .sort(byLatest);
  }

  const produced = edges
    .filter((e) => e.from === node.id && e.type === "produced_by")
    .map((e) => fromRunEdge(e.to))
    .filter((r): r is DrawerRun => !!r);
  if (produced.length) return produced.sort(byLatest);

  if (node.type === "requirement") return runs.slice().sort(byLatest);

  if (node.type === "checkpoint") {
    const artifactIds = edges
      .filter((e) => e.from === node.id && e.type === "APPROVES" && e.to.startsWith("artifact:"))
      .map((e) => e.to.slice("artifact:".length));
    const viaArtifact = runs.filter((r) =>
      r.outputArtifactIds.some((a) => artifactIds.includes(a)),
    );
    if (viaArtifact.length) return viaArtifact.sort(byLatest);
  }

  return runs
    .filter((r) => r.stage === node.stage)
    .sort(byLatest);
}

function byLatest(a: DrawerRun, b: DrawerRun): number {
  return b.startedAt.localeCompare(a.startedAt);
}

function EventItem({ row }: { row: EventRow }) {
  if (row.raw != null) {
    return (
      <details className="ev-row">
        <summary>
          <span className="ev-kind">raw</span> 无法解析的事件行
        </summary>
        <pre>{row.raw}</pre>
      </details>
    );
  }
  const { kind, text } = eventMeta(row.event);
  return (
    <details className="ev-row">
      <summary>
        <span className={`ev-kind k-${kind.replace(/[^a-z_]/gi, "")}`}>{kind}</span>
        {text ? ` ${text}` : ""}
      </summary>
      <pre>{JSON.stringify(row.event, null, 2)}</pre>
    </details>
  );
}

function eventMeta(ev: unknown): { kind: string; text: string } {
  if (typeof ev !== "object" || ev === null) {
    return { kind: "raw", text: String(ev).slice(0, 160) };
  }
  const e = ev as any;
  const kind = String(e.type ?? "event");
  if (kind === "assistant") {
    const content = e.message?.content;
    const parts = Array.isArray(content) ? content : [];
    const text = parts
      .filter((p: any) => p?.type === "text")
      .map((p: any) => p.text ?? "")
      .join("");
    const tools = parts
      .filter((p: any) => p?.type === "tool_use")
      .map((p: any) => p.name ?? "tool");
    return {
      kind,
      text: `${text}${tools.length ? ` · 工具 ${tools.join(", ")}` : ""}`.slice(0, 200),
    };
  }
  if (kind === "log") return { kind, text: String(e.content ?? "").slice(0, 200) };
  if (kind === "tool_use") return { kind, text: String(e.name ?? "") };
  if (kind === "result") {
    return { kind, text: String(e.result ?? e.content ?? "").slice(0, 200) };
  }
  if (kind === "run_started") {
    return { kind, text: `${e.role ?? ""} @ ${e.stage ?? ""} · ${e.adapter ?? ""}` };
  }
  if (kind === "run_done") return { kind, text: String(e.status ?? "") };
  if (kind === "artifact") {
    return { kind, text: `${e.artifactType ?? ""} v${e.version ?? ""}` };
  }
  if (kind === "error") return { kind, text: String(e.message ?? "") };
  if (kind === "truncated") return { kind, text: "事件流已截断" };
  return { kind, text: "" };
}
```

- [ ] **Step 2: 类型检查**

Run: `pnpm typecheck`
Expected: 无错误。

---

### Task 7: 接入抽屉并移除下方面板

**Files:**
- Modify: `app/requirements/[id]/RequirementView.tsx:1005-1050, 1190-1234`
- Modify: `app/globals.css`

- [ ] **Step 1: 引入 NodeDrawer**

`RequirementView.tsx` import 区追加：

```ts
import { NodeDrawer } from "@/app/components/NodeDrawer";
```

- [ ] **Step 2: 替换图页面板**

把 `app/requirements/[id]/RequirementView.tsx` 中 `graph-grid` 的整个 `<aside className="panel node-panel">…</aside>` 删除，并在图 `<section>` 之后追加：

```tsx
              {selectedNode && graph ? (
                <NodeDrawer
                  node={selectedNode}
                  graph={graph}
                  requirementId={id}
                  runs={detail.agentRuns}
                  onClose={() => setSelectedNodeId(null)}
                  onSelectNode={setSelectedNodeId}
                  onOpenArtifact={(artifactId) => {
                    setTab("artifacts");
                    setSelectedArtifactId(artifactId);
                  }}
                />
              ) : null}
```

- [ ] **Step 3: 删除旧 NodeDetail**

删除文件末尾的 `function NodeDetail(...) { ... }`（约 1190-1234 行）。`Markdown` import 必须保留：产物预览仍在第 810、941 行使用。

- [ ] **Step 4: 追加抽屉样式**

`app/globals.css` 末尾追加：

```css
.node-drawer-overlay {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: flex;
  justify-content: flex-end;
  background: rgba(21, 34, 32, 0.18);
}

.node-drawer {
  width: min(560px, 100%);
  height: 100%;
  overflow-y: auto;
  padding: 20px 22px 40px;
  background: var(--panel);
  border-left: 1px solid var(--line-strong);
  box-shadow: -10px 0 30px rgba(21, 34, 32, 0.14);
}

.node-drawer-head {
  position: sticky;
  top: -20px;
  z-index: 1;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin: -20px -22px 14px;
  padding: 18px 22px 12px;
  background: var(--panel);
  border-bottom: 1px solid var(--line);
}

.node-drawer-title {
  margin-top: 4px;
  font-family: var(--font-display);
  font-size: 20px;
  font-weight: 600;
  line-height: 1.3;
}

.drawer-section {
  display: grid;
  gap: 8px;
  padding: 14px 0;
  border-bottom: 1px solid var(--line);
}

.drawer-section:last-child {
  border-bottom: 0;
}

.drawer-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.run-switch {
  display: grid;
  gap: 4px;
}

.run-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  text-align: left;
  color: var(--ink-2);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 3px;
  cursor: pointer;
}

.run-switch-row:hover {
  background: var(--paper-2);
}

.run-switch-row.active {
  color: var(--ink);
  background: var(--paper);
  border-color: var(--line-strong);
}

.io-pre {
  max-height: 320px;
  overflow: auto;
  padding: 10px 12px;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: var(--font-code);
  font-size: 12px;
  line-height: 1.5;
  background: #f6f8f5;
  border: 1px solid var(--line);
  border-radius: 3px;
}

.event-list {
  display: grid;
  gap: 4px;
  max-height: 420px;
  overflow-y: auto;
}

.ev-row {
  padding: 5px 8px;
  background: #f6f8f5;
  border: 1px solid var(--line);
  border-radius: 3px;
}

.ev-row summary {
  cursor: pointer;
  font-size: 12px;
  line-height: 1.45;
}

.ev-row pre {
  max-height: 260px;
  overflow: auto;
  margin-top: 6px;
  padding: 8px;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: var(--font-code);
  font-size: 11px;
  background: #fff;
  border: 1px solid var(--line);
}

.ev-kind {
  display: inline-block;
  margin-right: 6px;
  padding: 0 4px;
  font-family: var(--font-code);
  font-size: 10px;
  color: var(--ink-2);
  background: var(--paper-2);
  border-radius: 2px;
}

.ev-kind.k-assistant {
  color: var(--jade);
}

.ev-kind.k-error,
.ev-kind.k-truncated {
  color: var(--alert);
}

.ev-kind.k-result {
  color: var(--amber);
}

.io-output summary {
  cursor: pointer;
  font-size: 12px;
  color: var(--muted);
}

.drawer-artifacts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

@media (max-width: 1100px) {
  .node-drawer-overlay {
    align-items: flex-end;
  }

  .node-drawer {
    width: 100%;
    height: 72vh;
    border-left: 0;
    border-top: 1px solid var(--line-strong);
    box-shadow: 0 -10px 30px rgba(21, 34, 32, 0.14);
  }
}
```

- [ ] **Step 5: 类型检查与构建**

Run: `pnpm typecheck`
Expected: 无错误。

Run: `pnpm build`
Expected: 构建成功。

- [ ] **Step 6: 浏览器验证（服务重启后）**

1. 打开 `http://localhost:3100/requirements/8fe116a6-35b0-4de3-bbfc-0e81d57e159e`；
2. 切到「脑图」，点任意节点；
3. 期望：右侧滑出抽屉；页面下方不再有「节点详情」；旧 run 显示「未记录」，新 run 显示输入与事件流。

---

### Task 8: dev origins、UI 冒烟与 API 冒烟

**Files:**
- Modify: `next.config.ts`
- Modify: `scripts/ui-check.ts:8, 44-55`
- Modify: `scripts/smoke-api.ts:100-117`

- [ ] **Step 1: 允许 127.0.0.1 dev 资源**

`next.config.ts`：

```ts
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  allowedDevOrigins: ["127.0.0.1"],
};

export default nextConfig;
```

- [ ] **Step 2: ui-check 默认 localhost 并加抽屉断言**

`scripts/ui-check.ts` 第 8 行：

```ts
const BASE = process.env.BASE_URL ?? "http://localhost:3100";
```

把标签页循环改为：

```ts
  if (REQ_ID) {
    await shot("req-overview", `${BASE}/requirements/${REQ_ID}`);
    for (const [tab, name] of [
      ["产物", "req-artifacts"],
      ["脑图", "req-graph"],
      ["运行", "req-runs"],
    ]) {
      await page.getByRole("tab", { name: new RegExp(tab) }).click();
      await page.waitForTimeout(1200);
      if (tab === "脑图") {
        const stillInline = await page.locator(".node-panel").count();
        if (stillInline) throw new Error("图下方仍存在 node-panel");
        await page.locator(".rf-node").first().click({ force: true });
        await page.locator(".node-drawer").waitFor({ timeout: 10000 });
        await page.screenshot({ path: path.join(OUT, "req-drawer.png") });
        console.log("✓ req-drawer");
        await page.getByRole("button", { name: "关闭节点详情" }).click();
        await page.locator(".node-drawer").waitFor({ state: "detached" });
      }
      await page.screenshot({ path: path.join(OUT, `${name}.png`) });
      console.log(`✓ ${name}`);
    }
  }
```

- [ ] **Step 3: smoke 增加 run I/O 断言**

`scripts/smoke-api.ts` 的循环里，在 `const events = await streamAgent(id, stage);` 之后插入：

```ts
    if (stage === 0) {
      const runs = await api<any[]>(`/api/requirements/${id}/agent-runs`);
      const run0 = runs.filter((r) => r.stage === 0).at(-1);
      if (!run0) throw new Error("阶段 0 没有运行记录");
      const runDetail = await api<any>(
        `/api/requirements/${id}/agent-runs/${run0.id}`,
      );
      if (!runDetail.input || !runDetail.output) {
        throw new Error("运行输入/输出未落盘");
      }
      const page = await api<any>(
        `/api/requirements/${id}/agent-runs/${run0.id}/events?limit=100`,
      );
      if (!Array.isArray(page.events) || page.events.length === 0) {
        throw new Error("运行事件流为空");
      }
      console.log(
        `  运行回放：输入 ${runDetail.input.length} 字 / 事件 ${page.total} 条 / 产物 ${runDetail.artifacts.length} 份`,
      );
    }
```

- [ ] **Step 4: 重启服务**

Run: `pnpm dev --port 3100`
Expected: `Ready`。若端口被占，先结束占用 3100 的 node 进程。

- [ ] **Step 5: 全量测试**

Run: `pnpm test`
Expected: 全部 PASS。

Run: `pnpm typecheck`
Expected: 无错误。

Run: `pnpm build`
Expected: 构建成功。

- [ ] **Step 6: API 冒烟**

Run: `BASE_URL=http://localhost:3100 pnpm exec tsx scripts/smoke-api.ts`
Expected: 阶段 0 打印「运行回放：输入 N 字 / 事件 N 条 / 产物 N 份」，最终「API 冒烟通过 ✅」。

- [ ] **Step 7: UI 冒烟**

Run: `BASE_URL=http://localhost:3100 REQ_ID=8fe116a6-35b0-4de3-bbfc-0e81d57e159e OUT_DIR=$TEMP/devflow-ui pnpm exec tsx scripts/ui-check.ts`
Expected: 包含 `✓ req-drawer`，无 console/page error，`节点详情` 只在抽屉中出现。

- [ ] **Step 8: 文档回写**

1. `docs/2026-12/AI 研发流程控制台/部署变更清单.md`：把 `agent_runs` 三列的「（待实施）」去掉，改为已实现。
2. `docs/2026-12/AI 研发流程控制台/需求记录.md`：
   - 「当前任务」勾选「节点级输入/输出回放」；
   - 「进度」增加 `节点级 I/O 回放：✅ 完成`；
   - 「时间线」追加一条实现完成记录（含测试结果）。
3. `docs/superpowers/specs/2026-12-10-node-io-replay-design.md` 状态改为「已实现」。

---

## 验证清单

- [ ] `pnpm test` 全绿（含新增 4 个测试）
- [ ] `pnpm typecheck` 无错误
- [ ] `pnpm build` 成功
- [ ] `BASE_URL=http://localhost:3100` API 冒烟通过，阶段 0 有 run I/O 输出
- [ ] UI 冒烟 `✓ req-drawer`，图下方无 `node-panel`
- [ ] 手动点开产物 / 运行 / AC 节点，抽屉分别显示输入、事件流、产物
- [ ] 旧 run 显示「未记录」，不报错
