# P1 模块化骨架 + 单机验证 Runner Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 阶段 5（门禁）/ 阶段 6（人工验证）点「去验证」，在本地运行一条白名单内的验证命令（测试 / 类型检查 / 构建 / 健康检查），流式看到日志，作业与证据持久化；结果只作为证据挂到阶段，绝不自动勾选门禁或通过卡点。

**Architecture:** 最小首次提取——新建 `lib/core/ports.ts`（端口）与 `lib/modules/{verification,execution}`（验证领域 + 本地 Runner），不搬动任何 `lib/devflow/*`。复用现有 `registerRun/abortRun/unregisterRun`、`publish/subscribe`、`RUN_EVENT_MAX_BYTES`、`errorResponse`；SQLite 新增两张验证表（由 `db.ts` 的 `migrate()` 接线）；API 为薄层，UI 复用现有设计语言。

**Tech Stack:** Next.js 16 App Router、React 19、`node:sqlite`、`node:test` + `tsx`、cross-spawn、Playwright（Edge headless）。

> 仓库当前有大量未提交改动（`feat/node-io-replay` 分支，含大量未跟踪文件与删除）。本计划**不包含 git commit 步骤**；每个任务以「测试通过 / 类型检查通过」作为完成判据，提交由用户决定。

---

## 文件结构

| 文件 | 职责 |
|---|---|
| `lib/core/ports.ts` | **新建**：`Clock`/`SystemClock`、`EventBusPort`、`RunnerPort`、`VerificationStore` 端口与 `VerificationCommand`/`VerificationJob` 等类型 |
| `lib/adapters/sse/eventBus.ts` | **新建**：`EventBusPort` 薄封装现有 `lib/devflow/events.ts` |
| `lib/modules/verification/schema.ts` | **新建**：两张验证表 DDL、默认种子、`migrateVerification`、`recoverStaleVerificationJobs` |
| `lib/modules/verification/store.ts` | **新建**：`SqliteVerificationStore`（实现 `VerificationStore`） |
| `lib/modules/execution/localRunner.ts` | **新建**：`LocalRunner`、`ALLOWED_BINS`、`assertAllowedBin`、`resolveCommandCwd` |
| `lib/modules/execution/verificationLog.ts` | **新建**：`VerificationLog` 写入器（20MB 截断）与 `readVerificationLog` |
| `lib/modules/verification/service.ts` | **新建**：`VerificationService`（作业编排）+ `getVerificationService` 组装 |
| `app/api/requirements/[id]/verifications/commands/route.ts` | **新建**：GET 命令列表 |
| `app/api/requirements/[id]/verifications/route.ts` | **新建**：GET 作业列表 + POST 启动验证（SSE） |
| `app/api/requirements/[id]/verifications/[jobId]/route.ts` | **新建**：GET 作业详情 |
| `app/api/requirements/[id]/verifications/[jobId]/logs/route.ts` | **新建**：GET 日志分页 |
| `app/api/requirements/[id]/verifications/[jobId]/cancel/route.ts` | **新建**：POST 取消 |
| `app/api/settings/commands/route.ts` | **新建**：GET/PUT 验证命令（设置页编辑） |
| `app/components/VerificationPanel.tsx` | **新建**：命令下拉 + 去验证/取消 + 流式日志 + 最近作业 + 结果徽标 |
| `lib/devflow/db.ts` | 修改：`migrate()` 末尾调用 `migrateVerification(db)` |
| `lib/devflow/runtime.ts` | 修改：`getRepository()` 中调用 `recoverStaleVerificationJobs(repo.database)` |
| `lib/devflow/repo.ts` | 修改：新增 `get database()` 访问器（verification 复用同一连接） |
| `app/components/ui.tsx` | 修改：`toneOf` 增加 `succeeded`/`timed_out`/`cancelled` 色调 |
| `app/requirements/[id]/RequirementView.tsx` | 修改：overview 侧栏阶段 5/6 接入 `VerificationPanel` |
| `app/settings/page.tsx` | 修改：新增「验证命令」编辑区（增删改 + enabled） |
| `app/globals.css` | 修改：验证面板与命令编辑器样式 |
| `scripts/test-devflow.ts` | 修改：新增单元/集成测试 |
| `scripts/smoke-api.ts` | 修改：阶段 5 验证作业冒烟 |
| `scripts/ui-check.ts` | 修改：验证面板 UI 冒烟 |

**依赖方向**：`lib/core` 只依赖 node 内置；`lib/modules/*` 依赖 `lib/core` 端口，并通过既有适配器复用 `lib/devflow/*`（只读 `repo.getRequirement/getStage`，永不 SELECT flow 表）；`db.ts`（存储适配器）依赖 `schema.ts` 的 DDL；组装发生在 `runtime.ts` 与 `service.ts` 的 `getVerificationService`。

---

### Task 1: 骨架——core 端口与 SSE 事件总线适配器

**Files:**
- Create: `lib/core/ports.ts`
- Create: `lib/adapters/sse/eventBus.ts`
- Test: `scripts/test-devflow.ts`

- [ ] **Step 1: 写失败测试**

在 `scripts/test-devflow.ts` 的 import 区（`import { RunIO, ... } from "../lib/devflow/runIO";` 之后）追加：

```ts
import { eventBus } from "../lib/adapters/sse/eventBus";
```

在文件末尾追加测试：

```ts
test("EventBus 适配器：subscribe/publish 透传 devflow/events", () => {
  const received: any[] = [];
  const off = eventBus.subscribe("req-a", (e) => received.push(e));
  eventBus.publish({ type: "x", requirementId: "req-a", n: 1 });
  eventBus.publish({ type: "y", requirementId: "req-b" });
  off();
  eventBus.publish({ type: "z", requirementId: "req-a" });
  assert.equal(received.length, 1);
  assert.equal(received[0].n, 1);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec tsx --test --test-name-pattern "EventBus 适配器" scripts/test-devflow.ts`
Expected: FAIL，`Cannot find module '../lib/adapters/sse/eventBus'`。

- [ ] **Step 3: 新建 `lib/core/ports.ts`**

```ts
// lib/core/ports.ts
// 领域端口与共享类型：模块只依赖这些契约，不依赖具体实现。
// 本文件只依赖 node 内置（SystemClock 用 Date）。

export interface Clock {
  nowIso(): string;
}

export const SystemClock: Clock = {
  nowIso: () => new Date().toISOString(),
};

export type DevflowEvent = {
  type: string;
  requirementId?: string;
  [key: string]: unknown;
};

export interface EventBusPort {
  subscribe(requirementId: string | "global", fn: (e: DevflowEvent) => void): () => void;
  publish(e: DevflowEvent): void;
}

export type RunnerStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "timed_out";

export type RunnerLogEvent =
  | { type: "job_started"; jobId: string; commandKey: string; argv: string[]; cwd: string }
  | { type: "log"; stream: "stdout" | "stderr"; text: string }
  | { type: "truncated"; reason: "size_limit"; limitBytes: number }
  | { type: "job_done"; jobId: string; status: RunnerStatus; exitCode: number | null; durationMs: number };

export interface RunCommand {
  commandKey: string;
  argv: string[];          // argv[0] 必须命中白名单；shell=false
  cwd: string;             // 已校验包含在 repoDir 内（绝对路径）
  envAllowlist: string[];  // 额外透传的环境变量名
  timeoutMs: number;
  expectedExitCode: number;
  signal: AbortSignal;
}

export interface RunnerResult {
  status: RunnerStatus;    // succeeded | failed | cancelled | timed_out
  exitCode: number | null;
  durationMs: number;
}

export interface RunnerPort {
  run(input: RunCommand): AsyncGenerator<RunnerLogEvent, RunnerResult>;
}

export type GateKey =
  | "ac"
  | "smoke"
  | "regression"
  | "regressionFinalCode"
  | "manualTest"
  | null;

export interface VerificationCommand {
  key: string;
  projectKey: string;      // 本次恒为 "default"
  label: string;
  argv: string[];
  cwd?: string;            // 相对 repoDir；缺省=repoDir 根
  timeoutMs: number;
  envAllowlist: string[];
  expectedExitCode: number;
  gateKey: GateKey;
  enabled: boolean;
}

export interface CreateVerificationJob {
  requirementId: string;
  projectKey: string;
  stage: number;
  commandKey: string;
  commandLabel: string;
  commandArgv: string[];
  cwd: string;
  expectedExitCode: number;
  timeoutMs: number;
  gateKey: GateKey;
  triggeredBy: "human" | "system";
}

export interface JobStatusPatch {
  status: RunnerStatus;
  startedAt?: string;
  endedAt?: string;
  exitCode?: number | null;
  error?: string;
  logPath?: string;
}

export interface JobEvidence {
  commandKey: string;
  status: RunnerStatus;
  exitCode: number | null;
  expectedExitCode: number;
  durationMs: number | null;
  gateKey: GateKey;
  logPath: string;
  passed: boolean;
}

export interface VerificationJob {
  id: string;
  requirementId: string;
  projectKey: string;
  stage: number;
  commandKey: string;
  commandLabel: string;
  commandArgv: string[];
  cwd: string;
  status: RunnerStatus;
  exitCode: number | null;
  expectedExitCode: number;
  timeoutMs: number;
  startedAt?: string;
  endedAt?: string;
  triggeredBy: "human" | "system";
  logPath?: string;
  evidence: JobEvidence;
  error?: string;
  createdAt: string;
  gateKey: GateKey;        // 由 commandKey 联表注入
}

export interface VerificationStore {
  listCommands(projectKey?: string): VerificationCommand[];
  getCommand(projectKey: string, key: string): VerificationCommand | null;
  upsertCommands(projectKey: string, cmds: VerificationCommand[]): void;
  createJob(input: CreateVerificationJob): VerificationJob;
  getJob(requirementId: string, jobId: string): VerificationJob;
  listJobs(requirementId: string, stage?: number): VerificationJob[];
  setJobStatus(requirementId: string, jobId: string, patch: JobStatusPatch): VerificationJob;
  setJobEvidence(requirementId: string, jobId: string, evidence: JobEvidence): VerificationJob;
}
```

- [ ] **Step 4: 新建 `lib/adapters/sse/eventBus.ts`**

```ts
// lib/adapters/sse/eventBus.ts
// EventBusPort 适配器：薄封装 lib/devflow/events（进程内 SSE 事件总线），不产生行为差异。
import type { DevflowEvent, EventBusPort } from "../../core/ports";
import { publish as devflowPublish, subscribe as devflowSubscribe } from "../../devflow/events";

export const eventBus: EventBusPort = {
  subscribe(requirementId: string | "global", fn: (e: DevflowEvent) => void) {
    return devflowSubscribe(requirementId, fn);
  },
  publish(e: DevflowEvent) {
    devflowPublish(e);
  },
};
```

- [ ] **Step 5: 运行测试确认通过**

Run: `pnpm exec tsx --test --test-name-pattern "EventBus 适配器" scripts/test-devflow.ts`
Expected: PASS。

- [ ] **Step 6: 类型检查**

Run: `pnpm typecheck`
Expected: 无错误。

---

### Task 2: 验证 schema + 迁移接线 + 默认种子 + 遗留作业恢复

**Files:**
- Create: `lib/modules/verification/schema.ts`
- Modify: `lib/devflow/db.ts:169-174`（`migrate()` 末尾）
- Modify: `lib/devflow/repo.ts:75-77`（`close()` 之后）
- Modify: `lib/devflow/runtime.ts:33`（`recoverStaleRuns()` 之后）
- Test: `scripts/test-devflow.ts`

- [ ] **Step 1: 写失败测试**

在 `scripts/test-devflow.ts` import 区追加：

```ts
import { migrateVerification, recoverStaleVerificationJobs } from "../lib/modules/verification/schema";
```

在文件末尾追加测试：

```ts
test("验证 schema：迁移建表 + 默认种子 + 幂等 + 遗留作业恢复", () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-vschema-"));
  try {
    const dbPath = path.join(root, "v.db");
    const db = new DatabaseSync(dbPath);
    migrateVerification(db);
    const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as any[])
      .map((r) => String(r.name));
    assert.ok(tables.includes("verification_commands"));
    assert.ok(tables.includes("verification_jobs"));
    const keys = (db.prepare(`SELECT key, gate_key FROM verification_commands ORDER BY key`).all() as any[])
      .map((r) => `${r.key}:${r.gate_key}`);
    assert.deepEqual(keys, ["build:regression", "health:smoke", "test:ac", "typecheck:ac"]);
    // 幂等：再迁移不报错、种子不重复
    migrateVerification(db);
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM verification_commands`).get() as any).n, 4);
    // 遗留作业恢复
    const now = new Date().toISOString();
    const ins = db.prepare(`
      INSERT INTO verification_jobs
        (id, requirement_id, project_key, stage, command_key, command_label, command_argv, cwd,
         status, expected_exit_code, timeout_ms, triggered_by, evidence_json, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    ins.run("j1", "r1", "default", 5, "test", "运行测试", "[]", ".", "running", 0, 60000, "human", "{}", now);
    ins.run("j2", "r1", "default", 5, "test", "运行测试", "[]", ".", "queued", 0, 60000, "human", "{}", now);
    recoverStaleVerificationJobs(db);
    const rows = db.prepare(`SELECT id, status FROM verification_jobs ORDER BY id`).all() as any[];
    assert.deepEqual(rows.map((r) => `${r.id}:${r.status}`), ["j1:failed", "j2:failed"]);
    db.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec tsx --test --test-name-pattern "验证 schema" scripts/test-devflow.ts`
Expected: FAIL，`Cannot find module '../lib/modules/verification/schema'`。

- [ ] **Step 3: 新建 `lib/modules/verification/schema.ts`**

```ts
// lib/modules/verification/schema.ts
// 验证命令 / 验证作业两张表的 DDL、默认种子、迁移与遗留作业恢复。
// 该 DDL 由 lib/devflow/db.ts 的 migrate() 调用；本模块只拥有 verification_* 表。
import type { DatabaseSync } from "node:sqlite";
import { SystemClock, VerificationCommand } from "../../core/ports";

export const VERIFICATION_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS verification_commands (
    key TEXT NOT NULL,
    project_key TEXT NOT NULL DEFAULT 'default',
    label TEXT NOT NULL,
    argv TEXT NOT NULL,
    cwd TEXT,
    timeout_ms INTEGER NOT NULL DEFAULT 600000,
    env_allowlist TEXT NOT NULL DEFAULT '[]',
    expected_exit_code INTEGER NOT NULL DEFAULT 0,
    gate_key TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (project_key, key)
  );
  CREATE INDEX IF NOT EXISTS idx_vcommands_project ON verification_commands(project_key, enabled);

  CREATE TABLE IF NOT EXISTS verification_jobs (
    id TEXT PRIMARY KEY,
    requirement_id TEXT NOT NULL,
    project_key TEXT NOT NULL DEFAULT 'default',
    stage INTEGER NOT NULL,
    command_key TEXT NOT NULL,
    command_label TEXT NOT NULL,
    command_argv TEXT NOT NULL,
    cwd TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    exit_code INTEGER,
    expected_exit_code INTEGER NOT NULL DEFAULT 0,
    timeout_ms INTEGER NOT NULL,
    started_at TEXT,
    ended_at TEXT,
    triggered_by TEXT NOT NULL DEFAULT 'human',
    log_path TEXT,
    evidence_json TEXT NOT NULL DEFAULT '{}',
    error TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (requirement_id) REFERENCES requirements(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_vjobs_req_stage ON verification_jobs(requirement_id, stage, created_at);
  CREATE INDEX IF NOT EXISTS idx_vjobs_status ON verification_jobs(status, started_at);
`;

export const DEFAULT_COMMANDS: VerificationCommand[] = [
  { key: "test", projectKey: "default", label: "运行测试", argv: ["pnpm", "test"], cwd: undefined, timeoutMs: 600000, envAllowlist: [], expectedExitCode: 0, gateKey: "ac", enabled: true },
  { key: "typecheck", projectKey: "default", label: "类型检查", argv: ["pnpm", "typecheck"], cwd: undefined, timeoutMs: 300000, envAllowlist: [], expectedExitCode: 0, gateKey: "ac", enabled: true },
  { key: "build", projectKey: "default", label: "构建", argv: ["pnpm", "build"], cwd: undefined, timeoutMs: 600000, envAllowlist: [], expectedExitCode: 0, gateKey: "regression", enabled: true },
  { key: "health", projectKey: "default", label: "健康检查", argv: ["curl", "-fsS", "http://localhost:3000/api/health"], cwd: undefined, timeoutMs: 30000, envAllowlist: [], expectedExitCode: 0, gateKey: "smoke", enabled: true },
];

/** 建表（幂等）+ 仅当表为空时导入默认种子。 */
export function migrateVerification(db: DatabaseSync): void {
  db.exec(VERIFICATION_SCHEMA_SQL);
  seedDefaultCommands(db);
}

/** 启动时兜底：把上次进程遗留的 running/queued 作业标为 failed（与 recoverStaleRuns 同源）。 */
export function recoverStaleVerificationJobs(db: DatabaseSync): void {
  db.prepare(
    `UPDATE verification_jobs
     SET status='failed', ended_at=?, error=COALESCE(error, '进程重启，作业中断')
     WHERE status IN ('running','queued')`,
  ).run(SystemClock.nowIso());
}

function seedDefaultCommands(db: DatabaseSync): void {
  const n = (db.prepare(`SELECT COUNT(*) AS n FROM verification_commands`).get() as any).n;
  if (n > 0) return;
  const now = SystemClock.nowIso();
  const insert = db.prepare(`
    INSERT INTO verification_commands
      (key, project_key, label, argv, cwd, timeout_ms, env_allowlist, expected_exit_code, gate_key, enabled, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  for (const c of DEFAULT_COMMANDS) {
    insert.run(
      c.key, c.projectKey, c.label, JSON.stringify(c.argv), c.cwd ?? null, c.timeoutMs,
      JSON.stringify(c.envAllowlist), c.expectedExitCode, c.gateKey, c.enabled ? 1 : 0, now,
    );
  }
}
```

- [ ] **Step 4: 接线 `lib/devflow/db.ts`**

顶部 import 区（`import { DatabaseSync } from "node:sqlite";` 之后）追加：

```ts
import { migrateVerification } from "../modules/verification/schema";
```

`migrate()` 末尾，把

```ts
  ensureColumns(db, "agent_runs", [
    ["input_path", "TEXT"],
    ["events_path", "TEXT"],
    ["output_path", "TEXT"],
  ]);
}
```

改为：

```ts
  ensureColumns(db, "agent_runs", [
    ["input_path", "TEXT"],
    ["events_path", "TEXT"],
    ["output_path", "TEXT"],
  ]);

  migrateVerification(db);
}
```

- [ ] **Step 5: `lib/devflow/repo.ts` 增加数据库访问器**

在 `close(): void { this.db.close(); }`（约第 75-77 行）之后新增：

```ts
  /** verification 模块复用同一 SQLite 连接（只管理自己的 verification_* 表，不触碰 flow 表）。 */
  get database(): DatabaseSync {
    return this.db;
  }
```

- [ ] **Step 6: `lib/devflow/runtime.ts` 恢复遗留验证作业**

顶部 import 区追加：

```ts
import { recoverStaleVerificationJobs } from "../modules/verification/schema";
```

把 `getRepository()` 中的

```ts
    repo.recoverStaleRuns();
    currentKey = key;
```

改为：

```ts
    repo.recoverStaleRuns();
    recoverStaleVerificationJobs(repo.database);
    currentKey = key;
```

- [ ] **Step 7: 运行测试确认通过**

Run: `pnpm exec tsx --test --test-name-pattern "验证 schema" scripts/test-devflow.ts`
Expected: PASS。

- [ ] **Step 8: 类型检查**

Run: `pnpm typecheck`
Expected: 无错误。

---

### Task 3: SqliteVerificationStore

**Files:**
- Create: `lib/modules/verification/store.ts`
- Test: `scripts/test-devflow.ts`

- [ ] **Step 1: 写失败测试**

在 `scripts/test-devflow.ts` import 区追加：

```ts
import { SqliteVerificationStore } from "../lib/modules/verification/store";
import { VERIFICATION_SCHEMA_SQL } from "../lib/modules/verification/schema";
import type { JobEvidence } from "../lib/core/ports";
```

在文件末尾追加测试：

```ts
test("验证存储：命令 CRUD 与作业生命周期", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(VERIFICATION_SCHEMA_SQL); // 只建表，不种默认命令，隔离测试 CRUD
    const store = new SqliteVerificationStore(db);
    store.upsertCommands("default", [
      { key: "test", projectKey: "default", label: "运行测试", argv: ["pnpm", "test"], cwd: undefined, timeoutMs: 600000, envAllowlist: [], expectedExitCode: 0, gateKey: "ac", enabled: true },
      { key: "build", projectKey: "default", label: "构建", argv: ["pnpm", "build"], cwd: undefined, timeoutMs: 600000, envAllowlist: [], expectedExitCode: 0, gateKey: "regression", enabled: false },
    ]);
    assert.equal(store.getCommand("default", "test")?.label, "运行测试");
    assert.equal(store.listCommands("default").length, 2);

    const job = store.createJob({
      requirementId: "r1", projectKey: "default", stage: 5, commandKey: "test",
      commandLabel: "运行测试", commandArgv: ["pnpm", "test"], cwd: "/x",
      expectedExitCode: 0, timeoutMs: 600000, gateKey: "ac", triggeredBy: "human",
    });
    assert.equal(job.status, "queued");
    assert.equal(job.gateKey, "ac"); // 联表注入

    store.setJobStatus("r1", job.id, { status: "running", startedAt: "t", logPath: "verifications/x/log.txt" });
    const ev: JobEvidence = { commandKey: "test", status: "succeeded", exitCode: 0, expectedExitCode: 0, durationMs: 12, gateKey: "ac", logPath: "verifications/x/log.txt", passed: true };
    const done = store.setJobEvidence("r1", job.id, ev);
    assert.equal(done.evidence.passed, true);
    assert.equal(done.logPath, "verifications/x/log.txt");

    assert.equal(store.listJobs("r1", 5).length, 1);
    assert.equal(store.listJobs("r1", 6).length, 0);
    assert.throws(() => store.getJob("r1", "nope"), (e: any) => e.code === "JOB_NOT_FOUND");
  } finally {
    db.close();
  }
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec tsx --test --test-name-pattern "验证存储" scripts/test-devflow.ts`
Expected: FAIL，`Cannot find module '../lib/modules/verification/store'`。

- [ ] **Step 3: 实现 `lib/modules/verification/store.ts`**

```ts
// lib/modules/verification/store.ts
// SqliteVerificationStore：验证命令与作业的 SQLite 实现。
// 只读写 verification_commands / verification_jobs 两张表，永不 SELECT flow 表。
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { DevflowError } from "../../devflow/types";
import {
  CreateVerificationJob,
  GateKey,
  JobEvidence,
  JobStatusPatch,
  RunnerStatus,
  SystemClock,
  VerificationCommand,
  VerificationJob,
  VerificationStore,
} from "../../core/ports";

export class SqliteVerificationStore implements VerificationStore {
  constructor(private readonly db: DatabaseSync) {}

  listCommands(projectKey = "default"): VerificationCommand[] {
    const rows = this.db
      .prepare(`SELECT * FROM verification_commands WHERE project_key = ? ORDER BY key ASC`)
      .all(projectKey) as any[];
    return rows.map(mapCommand);
  }

  getCommand(projectKey: string, key: string): VerificationCommand | null {
    const row = this.db
      .prepare(`SELECT * FROM verification_commands WHERE project_key = ? AND key = ?`)
      .get(projectKey, key) as any;
    return row ? mapCommand(row) : null;
  }

  upsertCommands(projectKey: string, cmds: VerificationCommand[]): void {
    const now = SystemClock.nowIso();
    const upsert = this.db.prepare(`
      INSERT INTO verification_commands
        (key, project_key, label, argv, cwd, timeout_ms, env_allowlist, expected_exit_code, gate_key, enabled, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(project_key, key) DO UPDATE SET
        label=excluded.label, argv=excluded.argv, cwd=excluded.cwd, timeout_ms=excluded.timeout_ms,
        env_allowlist=excluded.env_allowlist, expected_exit_code=excluded.expected_exit_code,
        gate_key=excluded.gate_key, enabled=excluded.enabled, updated_at=excluded.updated_at
    `);
    for (const c of cmds) {
      upsert.run(
        c.key, projectKey, c.label, JSON.stringify(c.argv), c.cwd ?? null, c.timeoutMs,
        JSON.stringify(c.envAllowlist), c.expectedExitCode, c.gateKey, c.enabled ? 1 : 0, now,
      );
    }
  }

  createJob(input: CreateVerificationJob): VerificationJob {
    const id = randomUUID();
    const now = SystemClock.nowIso();
    this.db
      .prepare(`
        INSERT INTO verification_jobs
          (id, requirement_id, project_key, stage, command_key, command_label, command_argv, cwd,
           status, expected_exit_code, timeout_ms, triggered_by, log_path, evidence_json, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(
        id, input.requirementId, input.projectKey, input.stage, input.commandKey,
        input.commandLabel, JSON.stringify(input.commandArgv), input.cwd, "queued",
        input.expectedExitCode, input.timeoutMs, input.triggeredBy, null, "{}", now,
      );
    return this.getJob(input.requirementId, id);
  }

  getJob(requirementId: string, jobId: string): VerificationJob {
    const row = this.db
      .prepare(`
        SELECT j.*, c.gate_key AS gate_key
        FROM verification_jobs j
        LEFT JOIN verification_commands c ON c.project_key = j.project_key AND c.key = j.command_key
        WHERE j.requirement_id = ? AND j.id = ?`)
      .get(requirementId, jobId) as any;
    if (!row) throw new DevflowError("验证作业不存在", 404, "JOB_NOT_FOUND");
    return mapJob(row);
  }

  listJobs(requirementId: string, stage?: number): VerificationJob[] {
    const base = `
      SELECT j.*, c.gate_key AS gate_key
      FROM verification_jobs j
      LEFT JOIN verification_commands c ON c.project_key = j.project_key AND c.key = j.command_key
      WHERE j.requirement_id = ?`;
    const rows = (stage == null
      ? this.db.prepare(`${base} ORDER BY j.created_at DESC`).all(requirementId)
      : this.db.prepare(`${base} AND j.stage = ? ORDER BY j.created_at DESC`).all(requirementId, stage)) as any[];
    return rows.map(mapJob);
  }

  setJobStatus(requirementId: string, jobId: string, patch: JobStatusPatch): VerificationJob {
    this.getJob(requirementId, jobId);
    const sets: string[] = ["status = ?"];
    const vals: unknown[] = [patch.status];
    if (patch.startedAt !== undefined) { sets.push("started_at = ?"); vals.push(patch.startedAt); }
    if (patch.endedAt !== undefined) { sets.push("ended_at = ?"); vals.push(patch.endedAt); }
    if (patch.exitCode !== undefined) { sets.push("exit_code = ?"); vals.push(patch.exitCode); }
    if (patch.error !== undefined) { sets.push("error = ?"); vals.push(patch.error); }
    if (patch.logPath !== undefined) { sets.push("log_path = ?"); vals.push(patch.logPath); }
    vals.push(requirementId, jobId);
    this.db
      .prepare(`UPDATE verification_jobs SET ${sets.join(", ")} WHERE requirement_id = ? AND id = ?`)
      .run(...vals);
    return this.getJob(requirementId, jobId);
  }

  setJobEvidence(requirementId: string, jobId: string, evidence: JobEvidence): VerificationJob {
    this.getJob(requirementId, jobId);
    this.db
      .prepare(`UPDATE verification_jobs SET evidence_json = ? WHERE requirement_id = ? AND id = ?`)
      .run(JSON.stringify(evidence), requirementId, jobId);
    return this.getJob(requirementId, jobId);
  }
}

function mapCommand(r: any): VerificationCommand {
  return {
    key: String(r.key),
    projectKey: String(r.project_key),
    label: String(r.label),
    argv: parseJsonArray(r.argv),
    cwd: r.cwd ?? undefined,
    timeoutMs: Number(r.timeout_ms),
    envAllowlist: parseJsonArray(r.env_allowlist),
    expectedExitCode: Number(r.expected_exit_code),
    gateKey: (r.gate_key ?? null) as GateKey,
    enabled: !!r.enabled,
  };
}

function mapJob(r: any): VerificationJob {
  return {
    id: String(r.id),
    requirementId: String(r.requirement_id),
    projectKey: String(r.project_key),
    stage: Number(r.stage),
    commandKey: String(r.command_key),
    commandLabel: String(r.command_label),
    commandArgv: parseJsonArray(r.command_argv),
    cwd: String(r.cwd),
    status: String(r.status) as RunnerStatus,
    exitCode: r.exit_code == null ? null : Number(r.exit_code),
    expectedExitCode: Number(r.expected_exit_code),
    timeoutMs: Number(r.timeout_ms),
    startedAt: r.started_at ?? undefined,
    endedAt: r.ended_at ?? undefined,
    triggeredBy: String(r.triggered_by),
    logPath: r.log_path ?? undefined,
    evidence: parseJsonObject(r.evidence_json) as JobEvidence,
    error: r.error ?? undefined,
    createdAt: String(r.created_at),
    gateKey: (r.gate_key ?? null) as GateKey,
  };
}

function parseJsonArray(s: unknown): string[] {
  if (typeof s !== "string") return [];
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v.map((x) => String(x)) : [];
  } catch {
    return [];
  }
}

function parseJsonObject(s: unknown): unknown {
  if (typeof s !== "string") return {};
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm exec tsx --test --test-name-pattern "验证存储" scripts/test-devflow.ts`
Expected: PASS。

- [ ] **Step 5: 类型检查**

Run: `pnpm typecheck`
Expected: 无错误。

---

### Task 4: LocalRunner 与 VerificationLog

**Files:**
- Create: `lib/modules/execution/localRunner.ts`
- Create: `lib/modules/execution/verificationLog.ts`
- Test: `scripts/test-devflow.ts`

- [ ] **Step 1: 写失败测试**

在 `scripts/test-devflow.ts` import 区追加：

```ts
import { LocalRunner, assertAllowedBin, resolveCommandCwd } from "../lib/modules/execution/localRunner";
import { VerificationLog, readVerificationLog } from "../lib/modules/execution/verificationLog";
```

在 `scripts/test-devflow.ts` 末尾追加测试与辅助函数：

```ts
async function drainRunner<T, R>(gen: AsyncGenerator<T, R>): Promise<{ events: T[]; result: R }> {
  const events: T[] = [];
  let step = await gen.next();
  while (!step.done) {
    events.push(step.value);
    step = await gen.next();
  }
  return { events, result: step.value };
}

test("本地 Runner：非白名单可执行文件被拒绝", async () => {
  const runner = new LocalRunner();
  await assert.rejects(
    async () => {
      await drainRunner(runner.run({
        commandKey: "x", argv: ["sh", "-c", "echo hi"], cwd: process.cwd(),
        envAllowlist: [], timeoutMs: 1000, expectedExitCode: 0,
        signal: new AbortController().signal,
      }));
    },
    (e: any) => e.code === "BIN_NOT_ALLOWED",
  );
  assert.throws(() => assertAllowedBin("rm"), (e: any) => e.code === "BIN_NOT_ALLOWED");
  assert.doesNotThrow(() => assertAllowedBin("pnpm.cmd"));
});

test("本地 Runner：cwd 越界被拒绝", () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-cwd-"));
  try {
    assert.throws(() => resolveCommandCwd(root, "../outside"), (e: any) => e.code === "CWD_OUTSIDE_REPO");
    assert.throws(() => resolveCommandCwd(undefined, undefined), (e: any) => e.code === "REPO_NOT_BOUND");
    assert.equal(resolveCommandCwd(root, undefined), path.resolve(root));
    assert.equal(resolveCommandCwd(root, "sub"), path.resolve(root, "sub"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("本地 Runner：超时标记 timed_out 并杀掉进程", { timeout: 15000 }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-timeout-"));
  try {
    const runner = new LocalRunner();
    const { result } = await drainRunner(runner.run({
      commandKey: "x", argv: ["node", "-e", "setTimeout(()=>{},10000)"], cwd: root,
      envAllowlist: [], timeoutMs: 300, expectedExitCode: 0,
      signal: new AbortController().signal,
    }));
    assert.equal(result.status, "timed_out");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("本地 Runner：cancel 后状态 cancelled", { timeout: 15000 }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-cancel-"));
  try {
    const controller = registerRun("vjob-cancel");
    const runner = new LocalRunner();
    const p = drainRunner(runner.run({
      commandKey: "x", argv: ["node", "-e", "setTimeout(()=>{},10000)"], cwd: root,
      envAllowlist: [], timeoutMs: 10000, expectedExitCode: 0,
      signal: controller.signal,
    }));
    await new Promise((r) => setTimeout(r, 200));
    abortRun("vjob-cancel");
    const { result } = await p;
    assert.equal(result.status, "cancelled");
    unregisterRun("vjob-cancel");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("本地 Runner：退出码与 expected 不符 → failed", { timeout: 15000 }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-exit-"));
  try {
    const runner = new LocalRunner();
    const { result, events } = await drainRunner(runner.run({
      commandKey: "x", argv: ["node", "-e", "process.exit(3)"], cwd: root,
      envAllowlist: [], timeoutMs: 10000, expectedExitCode: 0,
      signal: new AbortController().signal,
    }));
    assert.equal(result.status, "failed");
    assert.equal(result.exitCode, 3);
    assert.ok(events.some((e) => e.type === "log"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("本地 Runner：env 白名单只透传白名单变量", { timeout: 15000 }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-env-"));
  const prev = process.env.DEVFLOW_TEST_LEAK;
  process.env.DEVFLOW_TEST_LEAK = "secret";
  try {
    const runner = new LocalRunner();
    const logText = (evs: { type: string; text?: string }[]) =>
      evs.filter((e) => e.type === "log").map((e) => e.text ?? "").join("");
    const stripped = await drainRunner(runner.run({
      commandKey: "x", argv: ["node", "-e", "console.log(process.env.DEVFLOW_TEST_LEAK ?? 'none')"], cwd: root,
      envAllowlist: [], timeoutMs: 10000, expectedExitCode: 0,
      signal: new AbortController().signal,
    }));
    const leaked = await drainRunner(runner.run({
      commandKey: "x", argv: ["node", "-e", "console.log(process.env.DEVFLOW_TEST_LEAK ?? 'none')"], cwd: root,
      envAllowlist: ["DEVFLOW_TEST_LEAK"], timeoutMs: 10000, expectedExitCode: 0,
      signal: new AbortController().signal,
    }));
    assert.match(logText(stripped.events as any), /none/);
    assert.match(logText(leaked.events as any), /secret/);
  } finally {
    if (prev === undefined) delete process.env.DEVFLOW_TEST_LEAK;
    else process.env.DEVFLOW_TEST_LEAK = prev;
    rmSync(root, { recursive: true, force: true });
  }
});

test("验证日志：超 20MB 写截断标记且只写一次", () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-vlog-"));
  try {
    const file = path.join(root, "verifications", "vj", "log.txt");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "");
    truncateSync(file, RUN_EVENT_MAX_BYTES);
    appendFileSync(file, "\n");
    const log = new VerificationLog(root, "vj");
    log.append("stdout", "should-drop");
    log.append("stdout", "still-drop");
    const text = readFileSync(file, "utf8");
    assert.equal((text.match(/日志已截断/g) ?? []).length, 1);
    assert.ok(!text.includes("should-drop"));
    const page = readVerificationLog(root, log.relPath, 0, 10);
    assert.equal(page.truncated, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec tsx --test --test-name-pattern "本地 Runner" scripts/test-devflow.ts`
Expected: FAIL，`Cannot find module '../lib/modules/execution/localRunner'`。

- [ ] **Step 3: 实现 `lib/modules/execution/verificationLog.ts`**

```ts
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
```

- [ ] **Step 4: 实现 `lib/modules/execution/localRunner.ts`**

```ts
// lib/modules/execution/localRunner.ts
// RunnerPort 的本地实现：白名单可执行文件、shell=false、cwd 收容、env 白名单、
// 超时、取消（AbortSignal）、退出码映射。不是沙箱——受信本机用户仍可借白名单可执行文件做任意事。
import { spawn } from "cross-spawn";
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

function pickEnv(allowlist: string[]): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of [...BASE_ENV, ...allowlist]) {
    const v = process.env[name];
    if (v !== undefined) env[name] = v;
  }
  return env;
}
```

- [ ] **Step 5: 运行测试确认通过**

Run: `pnpm exec tsx --test --test-name-pattern "本地 Runner" scripts/test-devflow.ts`
Expected: 6 tests PASS（非白名单 / cwd / 超时 / cancel / 退出码 / env）。

Run: `pnpm exec tsx --test --test-name-pattern "验证日志" scripts/test-devflow.ts`
Expected: PASS。

- [ ] **Step 6: 类型检查**

Run: `pnpm typecheck`
Expected: 无错误。

---

### Task 5: VerificationService

**Files:**
- Create: `lib/modules/verification/service.ts`
- Test: `scripts/test-devflow.ts`

- [ ] **Step 1: 写失败测试**

在 `scripts/test-devflow.ts` import 区追加：

```ts
import { VerificationService } from "../lib/modules/verification/service";
import { LocalRunner } from "../lib/modules/execution/localRunner";
import { SqliteVerificationStore } from "../lib/modules/verification/store";
import { eventBus } from "../lib/adapters/sse/eventBus";
import { SystemClock } from "../lib/core/ports";
```

在文件末尾追加测试：

```ts
test("验证服务：阶段 5 去验证 → succeeded → 卡点不自动通过", { timeout: 15000 }, async () => {
  const env = tempEnv();
  const repoDir = mkdtempSync(path.join(tmpdir(), "devflow-vrepo-"));
  try {
    const req = env.repo.createRequirement({ title: "验证服务", rawInput: "x", repoDir });
    for (let s = 0; s < 5; s++) {
      env.repo.enterStage(req.id, s);
      env.repo.skipStage(req.id, s, `跳过${s}`);
    }
    env.repo.enterStage(req.id, 5);

    const store = new SqliteVerificationStore(env.repo.database);
    store.upsertCommands("default", [
      { key: "mock-run", projectKey: "default", label: "Mock 运行", argv: ["node", "-e", "console.log('ok')"], cwd: undefined, timeoutMs: 30000, envAllowlist: [], expectedExitCode: 0, gateKey: "ac", enabled: true },
    ]);
    const svc = new VerificationService({
      repo: env.repo,
      store,
      runner: new LocalRunner(),
      bus: eventBus,
      clock: SystemClock,
    });

    const events: any[] = [];
    for await (const ev of svc.start(req.id, 5, "mock-run")) events.push(ev);

    const done = events.find((e) => e.type === "job_done");
    assert.equal(done.status, "succeeded");
    assert.equal(done.passed, true);

    const job = store.listJobs(req.id, 5)[0];
    assert.equal(job.status, "succeeded");
    assert.equal(job.evidence.passed, true);
    assert.ok(job.logPath);
    assert.ok(existsSync(path.join(req.workspaceDir, job.logPath!)));

    // 结果只产生证据，不自动通过卡点、不自动勾选门禁（阶段状态仍停在可签字态，绝非 approved）
    assert.notEqual(env.repo.getStage(req.id, 5).status, "approved");
    const approved = env.repo.listCheckpoints(req.id, 5).filter((c) => c.decision === "approved");
    assert.equal(approved.length, 0);
  } finally {
    env.close();
    rmSync(repoDir, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec tsx --test --test-name-pattern "验证服务" scripts/test-devflow.ts`
Expected: FAIL，`Cannot find module '../lib/modules/verification/service'`。

- [ ] **Step 3: 实现 `lib/modules/verification/service.ts`**

```ts
// lib/modules/verification/service.ts
// 验证作业编排：校验 → 建作业 → 注册中止 → LocalRunner 流式执行 → 落盘日志 → 更新状态/证据 → 发布事件。
import { eventBus } from "../../adapters/sse/eventBus";
import { resolveDbPath, resolveWorkspaceRoot, getDevflowConfig } from "../../devflow/config";
import { Repository } from "../../devflow/repo";
import { abortRun, registerRun, unregisterRun } from "../../devflow/runRegistry";
import { getRepository } from "../../devflow/runtime";
import { RUN_EVENT_MAX_BYTES } from "../../devflow/runIO";
import { DevflowError } from "../../devflow/types";
import {
  Clock,
  EventBusPort,
  JobEvidence,
  RunnerPort,
  RunnerResult,
  RunnerStatus,
  SystemClock,
  VerificationCommand,
  VerificationJob,
  VerificationStore,
} from "../../core/ports";
import { LocalRunner, assertAllowedBin, resolveCommandCwd } from "../execution/localRunner";
import { VerificationLog, readVerificationLog } from "../execution/verificationLog";
import { SqliteVerificationStore } from "./store";

export type VerificationStreamEvent =
  | { type: "job_started"; jobId: string; commandKey: string; commandLabel: string; stage: number }
  | { type: "log"; stream: "stdout" | "stderr" | "system"; text: string }
  | { type: "job_done"; jobId: string; status: RunnerStatus; exitCode: number | null; durationMs: number; passed: boolean }
  | { type: "error"; message: string };

export function jobSummary(j: VerificationJob) {
  return {
    id: j.id,
    stage: j.stage,
    commandKey: j.commandKey,
    commandLabel: j.commandLabel,
    status: j.status,
    exitCode: j.exitCode,
    expectedExitCode: j.expectedExitCode,
    startedAt: j.startedAt,
    endedAt: j.endedAt,
    triggeredBy: j.triggeredBy,
    gateKey: j.gateKey,
  };
}

export interface VerificationServiceDeps {
  repo: Repository;
  store: VerificationStore;
  runner: RunnerPort;
  bus: EventBusPort;
  clock: Clock;
}

export class VerificationService {
  constructor(private readonly deps: VerificationServiceDeps) {}

  listCommands(): VerificationCommand[] {
    return this.deps.store.listCommands("default").filter((c) => c.enabled);
  }

  listCommandsAll(): VerificationCommand[] {
    return this.deps.store.listCommands("default");
  }

  upsertCommands(cmds: VerificationCommand[]): void {
    this.deps.store.upsertCommands("default", cmds);
  }

  listJobs(requirementId: string, stage?: number): VerificationJob[] {
    this.deps.repo.getRequirement(requirementId);
    return this.deps.store.listJobs(requirementId, stage);
  }

  getJob(requirementId: string, jobId: string): VerificationJob {
    this.deps.repo.getRequirement(requirementId);
    return this.deps.store.getJob(requirementId, jobId);
  }

  readLog(requirementId: string, jobId: string, offset = 0, limit = 500) {
    const req = this.deps.repo.getRequirement(requirementId);
    const job = this.deps.store.getJob(requirementId, jobId);
    return readVerificationLog(req.workspaceDir, job.logPath, offset, limit);
  }

  cancel(requirementId: string, jobId: string): { cancelled: true; jobId: string } {
    this.deps.repo.getRequirement(requirementId);
    const job = this.deps.store.getJob(requirementId, jobId);
    if (job.status !== "running" && job.status !== "queued") {
      throw new DevflowError("作业不在运行中", 409, "JOB_NOT_RUNNING");
    }
    const aborted = abortRun(jobId);
    if (job.status === "queued" || !aborted) {
      this.deps.store.setJobStatus(requirementId, jobId, {
        status: "cancelled",
        endedAt: this.deps.clock.nowIso(),
        error: "已取消",
      });
    }
    return { cancelled: true, jobId };
  }

  async *start(
    requirementId: string,
    stage: number,
    commandKey: string,
  ): AsyncGenerator<VerificationStreamEvent, void> {
    const { repo, store, runner, bus, clock } = this.deps;

    const req = repo.getRequirement(requirementId); // 404 REQUIREMENT_NOT_FOUND
    if (stage !== 5 && stage !== 6) {
      throw new DevflowError("验证只支持阶段 5（门禁）与阶段 6（人工验证）", 400, "INVALID_STAGE");
    }
    const state = repo.getStage(requirementId, stage);
    if (!["in_progress", "awaiting_checkpoint", "blocked"].includes(state.status)) {
      throw new DevflowError(`阶段 ${stage} 当前状态 ${state.status}，不能验证`, 409, "STAGE_DONE");
    }
    if (!req.repoDir) {
      throw new DevflowError("请先在需求详情绑定代码库目录", 409, "REPO_NOT_BOUND");
    }
    const cmd = store.getCommand("default", commandKey);
    if (!cmd || !cmd.enabled) {
      throw new DevflowError("验证命令不存在或已停用", 404, "COMMAND_NOT_FOUND");
    }
    assertAllowedBin(cmd.argv[0]); // 400 BIN_NOT_ALLOWED
    const cwd = resolveCommandCwd(req.repoDir, cmd.cwd); // 409 REPO_NOT_BOUND / CWD_OUTSIDE_REPO

    const active = store.listJobs(requirementId).filter(
      (j) => j.status === "running" || j.status === "queued",
    );
    if (active.length) {
      throw new DevflowError("该需求已有验证作业运行中", 409, "JOB_ALREADY_RUNNING");
    }

    const job = store.createJob({
      requirementId,
      projectKey: "default",
      stage,
      commandKey: cmd.key,
      commandLabel: cmd.label,
      commandArgv: cmd.argv,
      cwd,
      expectedExitCode: cmd.expectedExitCode,
      timeoutMs: cmd.timeoutMs,
      gateKey: cmd.gateKey,
      triggeredBy: "human",
    });

    yield { type: "job_started", jobId: job.id, commandKey: cmd.key, commandLabel: cmd.label, stage };
    bus.publish({ type: "verification.job_started", requirementId, jobId: job.id, commandKey: cmd.key, stage });

    const controller = registerRun(job.id);
    const startedAt = clock.nowIso();
    const log = new VerificationLog(req.workspaceDir, job.id);
    store.setJobStatus(requirementId, job.id, { status: "running", startedAt, logPath: log.relPath });

    const startMs = Date.now();
    let result: RunnerResult;
    let errorMessage: string | undefined;
    let truncatedReported = false;
    try {
      const gen = runner.run({
        commandKey: cmd.key,
        argv: cmd.argv,
        cwd,
        envAllowlist: cmd.envAllowlist,
        timeoutMs: cmd.timeoutMs,
        expectedExitCode: cmd.expectedExitCode,
        signal: controller.signal,
      });
      let step = await gen.next();
      while (!step.done) {
        const ev = step.value;
        if (ev.type === "log") {
          const wrote = log.append(ev.stream, ev.text);
          if (wrote === "truncated" && !truncatedReported) {
            truncatedReported = true;
            yield { type: "log", stream: "system", text: `[日志已截断: ${RUN_EVENT_MAX_BYTES} bytes]` };
            bus.publish({ type: "verification.log", requirementId, jobId: job.id, stream: "system", text: `[日志已截断: ${RUN_EVENT_MAX_BYTES} bytes]` });
          }
          yield { type: "log", stream: ev.stream, text: ev.text };
          bus.publish({ type: "verification.log", requirementId, jobId: job.id, stream: ev.stream, text: ev.text });
        } else if (ev.type === "truncated" && !truncatedReported) {
          truncatedReported = true;
          yield { type: "log", stream: "system", text: `[日志已截断: ${RUN_EVENT_MAX_BYTES} bytes]` };
        }
        step = await gen.next();
      }
      result = step.value;
    } catch (e) {
      result = { status: "failed", exitCode: null, durationMs: Date.now() - startMs };
      errorMessage = (e as Error).message;
      yield { type: "error", message: errorMessage };
      bus.publish({ type: "verification.error", requirementId, jobId: job.id, message: errorMessage });
    } finally {
      unregisterRun(job.id);
    }

    const endedAt = clock.nowIso();
    const evidence: JobEvidence = {
      commandKey: cmd.key,
      status: result.status,
      exitCode: result.exitCode,
      expectedExitCode: cmd.expectedExitCode,
      durationMs: result.durationMs,
      gateKey: cmd.gateKey,
      logPath: log.relPath,
      passed: result.status === "succeeded",
    };
    const finalError =
      errorMessage ??
      (result.status === "failed"
        ? `退出码 ${result.exitCode} 与预期 ${cmd.expectedExitCode} 不符`
        : result.status === "timed_out"
          ? `超时（${cmd.timeoutMs}ms）`
          : result.status === "cancelled"
            ? "已取消"
            : undefined);
    store.setJobStatus(requirementId, job.id, {
      status: result.status,
      endedAt,
      exitCode: result.exitCode,
      error: finalError,
    });
    store.setJobEvidence(requirementId, job.id, evidence);

    yield {
      type: "job_done",
      jobId: job.id,
      status: result.status,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      passed: evidence.passed,
    };
    bus.publish({
      type: "verification.job_done",
      requirementId,
      jobId: job.id,
      status: result.status,
      exitCode: result.exitCode,
      passed: evidence.passed,
    });
  }
}

// ===== 组装（composition root）：进程内单例，随数据库/工作区路径失效重建 =====

let svc: VerificationService | null = null;
let svcKey = "";

export async function getVerificationService(): Promise<VerificationService> {
  const cfg = await getDevflowConfig();
  const key = `${resolveDbPath(cfg)}|${resolveWorkspaceRoot(cfg)}`;
  if (!svc || key !== svcKey) {
    const repo = await getRepository();
    svc = new VerificationService({
      repo,
      store: new SqliteVerificationStore(repo.database),
      runner: new LocalRunner(),
      bus: eventBus,
      clock: SystemClock,
    });
    svcKey = key;
  }
  return svc;
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm exec tsx --test --test-name-pattern "验证服务" scripts/test-devflow.ts`
Expected: PASS。

- [ ] **Step 5: 类型检查**

Run: `pnpm typecheck`
Expected: 无错误。

---

### Task 6: 六个 API 路由

**Files:**
- Create: `app/api/requirements/[id]/verifications/commands/route.ts`
- Create: `app/api/requirements/[id]/verifications/route.ts`
- Create: `app/api/requirements/[id]/verifications/[jobId]/route.ts`
- Create: `app/api/requirements/[id]/verifications/[jobId]/logs/route.ts`
- Create: `app/api/requirements/[id]/verifications/[jobId]/cancel/route.ts`
- Create: `app/api/settings/commands/route.ts`

- [ ] **Step 1: 命令列表路由**

```ts
// GET /api/requirements/[id]/verifications/commands — 白名单验证命令（仅 enabled）
import { errorResponse } from "@/lib/devflow/http";
import { getVerificationService } from "@/lib/modules/verification/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await params;
    const service = await getVerificationService();
    const commands = service.listCommands().map((c) => ({
      key: c.key,
      label: c.label,
      argv: c.argv,
      cwd: c.cwd ?? null,
      timeoutMs: c.timeoutMs,
      expectedExitCode: c.expectedExitCode,
      gateKey: c.gateKey,
      enabled: c.enabled,
    }));
    return Response.json({ commands });
  } catch (e) {
    return errorResponse(e);
  }
}
```

- [ ] **Step 2: 作业列表 + 启动（SSE）路由**

```ts
// GET  /api/requirements/[id]/verifications?stage=5 — 作业列表
// POST /api/requirements/[id]/verifications — 启动验证，SSE 流式返回事件
// body: { stage: 5|6, commandKey: string }
import { errorResponse, parseStage, readJson } from "@/lib/devflow/http";
import { getVerificationService, jobSummary } from "@/lib/modules/verification/service";
import { abortRun } from "@/lib/devflow/runRegistry";
import { DevflowError } from "@/lib/devflow/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const service = await getVerificationService();
    const url = new URL(req.url);
    const stageParam = url.searchParams.get("stage");
    const stage = stageParam == null ? undefined : parseStage(stageParam);
    return Response.json({ jobs: service.listJobs(id, stage).map(jobSummary) });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const body = await readJson<{ stage?: number | string; commandKey?: string }>(req);
    if (body.commandKey == null || String(body.commandKey).trim() === "") {
      throw new DevflowError("缺少 commandKey", 400, "COMMAND_KEY_REQUIRED");
    }
    if (body.stage == null) throw new DevflowError("缺少 stage", 400, "STAGE_REQUIRED");
    const stage = parseStage(String(body.stage));
    const commandKey = String(body.commandKey).trim();
    const service = await getVerificationService();

    // 预触发生成器：校验 + 建作业在打开流之前完成，错误走 HTTP 状态码
    const gen = service.start(id, stage, commandKey);
    const first = await gen.next();

    const stream = new ReadableStream({
      async start(controller) {
        const encoder = new TextEncoder();
        let currentJobId: string | null = null;
        const send = (data: any) => {
          if (data?.type === "job_started") currentJobId = data.jobId;
          if (data?.type === "job_done") currentJobId = null;
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
          } catch {
            /* 客户端已断开 */
          }
        };
        req.signal.addEventListener("abort", () => {
          if (currentJobId) abortRun(currentJobId);
        });
        try {
          send({ type: "stream_ready", requirementId: id, stage });
          if (!first.done) send({ ...first.value, requirementId: id });
          for await (const ev of gen) send({ ...ev, requirementId: id });
          send({ type: "end", requirementId: id, stage });
        } catch (e) {
          send({ type: "error", requirementId: id, message: (e as Error).message });
        } finally {
          try {
            controller.close();
          } catch {
            /* ignore */
          }
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (e) {
    return errorResponse(e);
  }
}
```

- [ ] **Step 3: 作业详情路由**

```ts
// GET /api/requirements/[id]/verifications/[jobId] — 作业详情 + 证据
import { errorResponse } from "@/lib/devflow/http";
import { getVerificationService } from "@/lib/modules/verification/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string; jobId: string }> },
) {
  try {
    const { id, jobId } = await params;
    const service = await getVerificationService();
    const job = service.getJob(id, jobId);
    const { evidence, ...jobFields } = job;
    return Response.json({ job: jobFields, evidence });
  } catch (e) {
    return errorResponse(e);
  }
}
```

- [ ] **Step 4: 日志分页路由**

```ts
// GET /api/requirements/[id]/verifications/[jobId]/logs?offset=0&limit=500
import { errorResponse } from "@/lib/devflow/http";
import { getVerificationService } from "@/lib/modules/verification/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string; jobId: string }> },
) {
  try {
    const { id, jobId } = await params;
    const url = new URL(req.url);
    const offset = clampInt(url.searchParams.get("offset"), 0);
    const limit = clampInt(url.searchParams.get("limit"), 500, 1, 1000);
    const service = await getVerificationService();
    return Response.json(service.readLog(id, jobId, offset, limit));
  } catch (e) {
    return errorResponse(e);
  }
}

function clampInt(raw: string | null, fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}
```

- [ ] **Step 5: 取消路由**

```ts
// POST /api/requirements/[id]/verifications/[jobId]/cancel — 取消运行中的作业
import { errorResponse } from "@/lib/devflow/http";
import { getVerificationService } from "@/lib/modules/verification/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string; jobId: string }> },
) {
  try {
    const { id, jobId } = await params;
    const service = await getVerificationService();
    return Response.json(service.cancel(id, jobId));
  } catch (e) {
    return errorResponse(e);
  }
}
```

- [ ] **Step 6: 设置页命令路由**

```ts
// GET /api/settings/commands — 全部验证命令（含停用）
// PUT /api/settings/commands — 批量 upsert（body: { commands: VerificationCommand[] }）
import { errorResponse, readJson } from "@/lib/devflow/http";
import { getVerificationService } from "@/lib/modules/verification/service";
import { assertAllowedBin } from "@/lib/modules/execution/localRunner";
import { DevflowError } from "@/lib/devflow/types";
import { GateKey, VerificationCommand } from "@/lib/core/ports";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GATE_KEYS = new Set(["ac", "smoke", "regression", "regressionFinalCode", "manualTest", null]);

export async function GET() {
  try {
    const service = await getVerificationService();
    return Response.json({ commands: service.listCommandsAll() });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function PUT(req: Request) {
  try {
    const body = await readJson<{ commands?: any[] }>(req);
    if (!Array.isArray(body.commands)) {
      throw new DevflowError("commands 必须是数组", 400, "BAD_COMMANDS");
    }
    const service = await getVerificationService();
    const commands: VerificationCommand[] = body.commands.map((c) => normalizeCommand(c));
    service.upsertCommands(commands);
    return Response.json({ commands: service.listCommandsAll() });
  } catch (e) {
    return errorResponse(e);
  }
}

function normalizeCommand(c: any): VerificationCommand {
  const key = String(c.key ?? "").trim();
  const label = String(c.label ?? "").trim();
  if (!key) throw new DevflowError("命令 key 不能为空", 400, "BAD_COMMANDS");
  if (!label) throw new DevflowError("命令 label 不能为空", 400, "BAD_COMMANDS");
  if (!Array.isArray(c.argv) || c.argv.length === 0 || c.argv.some((x: any) => typeof x !== "string")) {
    throw new DevflowError("argv 必须是非空字符串数组", 400, "BAD_COMMANDS");
  }
  const argv = c.argv.map((x: any) => String(x));
  assertAllowedBin(argv[0]); // 400 BIN_NOT_ALLOWED
  const gateKey = GATE_KEYS.has(c.gateKey ?? null) ? (c.gateKey ?? null) : null;
  const timeoutMs = clampInt(c.timeoutMs, 600000, 1000, 3600000);
  const expectedExitCode = Number.isInteger(Number(c.expectedExitCode)) ? Number(c.expectedExitCode) : 0;
  const envAllowlist = Array.isArray(c.envAllowlist)
    ? c.envAllowlist.map((x: any) => String(x))
    : [];
  return {
    key,
    projectKey: "default",
    label,
    argv,
    cwd: typeof c.cwd === "string" && c.cwd.trim() ? c.cwd.trim() : undefined,
    timeoutMs,
    envAllowlist,
    expectedExitCode,
    gateKey: gateKey as GateKey,
    enabled: c.enabled !== false,
  };
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}
```

- [ ] **Step 7: 类型检查与构建**

Run: `pnpm typecheck`
Expected: 无错误。

Run: `pnpm build`
Expected: 构建成功。

- [ ] **Step 8: 手工冒烟（服务已启动时可选）**

Run: `pnpm dev --port 3100`（另开终端）

Run: `curl -s http://127.0.0.1:3100/api/settings/commands`
Expected: `{"commands":[{...test...},{...typecheck...},{...build...},{...health...}]}`。

---

### Task 7: UI——VerificationPanel、接入、设置页编辑器与样式

**Files:**
- Create: `app/components/VerificationPanel.tsx`
- Modify: `app/components/ui.tsx:86-109`（`toneOf`）
- Modify: `app/requirements/[id]/RequirementView.tsx:5, 841-849`
- Modify: `app/settings/page.tsx:203-205`
- Modify: `app/globals.css`（末尾追加）

- [ ] **Step 1: `toneOf` 增加验证状态色调**

`app/components/ui.tsx` 的 `toneOf` switch 中，把：

```ts
    case "approved":
    case "confirmed":
    case "completed":
      return "ok";
```

改为：

```ts
    case "approved":
    case "confirmed":
    case "completed":
    case "succeeded":
      return "ok";
```

把：

```ts
    case "blocked":
    case "changes_requested":
    case "failed":
    case "open":
      return "alert";
```

改为：

```ts
    case "blocked":
    case "changes_requested":
    case "failed":
    case "timed_out":
    case "open":
      return "alert";
```

把：

```ts
    case "skipped":
    case "superseded":
    case "archived":
      return "muted";
```

改为：

```ts
    case "skipped":
    case "superseded":
    case "archived":
    case "cancelled":
      return "muted";
```

- [ ] **Step 2: 新建 `app/components/VerificationPanel.tsx`**

```tsx
"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StatusBadge, formatTime } from "./ui";

type Command = {
  key: string;
  label: string;
  argv: string[];
  cwd: string | null;
  timeoutMs: number;
  expectedExitCode: number;
  gateKey: string | null;
  enabled: boolean;
};

type Job = {
  id: string;
  stage: number;
  commandKey: string;
  commandLabel: string;
  status: string;
  exitCode: number | null;
  expectedExitCode: number;
  startedAt?: string;
  endedAt?: string;
  triggeredBy: string;
  gateKey: string | null;
};

const GATE_LABEL: Record<string, string> = {
  ac: "AC",
  smoke: "冒烟",
  regression: "回归",
  regressionFinalCode: "回归复核",
  manualTest: "人工验证",
};

const VERIFY_STATUS_LABEL: Record<string, string> = {
  queued: "排队中",
  running: "运行中",
  succeeded: "成功",
  failed: "失败",
  cancelled: "已取消",
  timed_out: "超时",
};

export function VerificationPanel({
  requirementId,
  stage,
  stageState,
}: {
  requirementId: string;
  stage: number;
  stageState: { status: string };
}) {
  const [commands, setCommands] = useState<Command[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [selected, setSelected] = useState("");
  const [logs, setLogs] = useState<{ stream: string; text: string }[]>([]);
  const [running, setRunning] = useState(false);
  const [currentJobId, setCurrentJobId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [finalStatus, setFinalStatus] = useState<string | null>(null);
  const consoleRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const [cr, jr] = await Promise.all([
        fetch(`/api/requirements/${requirementId}/verifications/commands`),
        fetch(`/api/requirements/${requirementId}/verifications?stage=${stage}`),
      ]);
      const cd = await cr.json();
      const jd = await jr.json();
      if (cr.ok && Array.isArray(cd.commands)) {
        setCommands(cd.commands);
        setSelected((s) => s || cd.commands[0]?.key || "");
      }
      if (jr.ok && Array.isArray(jd.jobs)) setJobs(jd.jobs);
    } catch {
      /* 面板独立加载，失败不打断页面 */
    }
  }, [requirementId, stage]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    consoleRef.current?.scrollTo(0, consoleRef.current.scrollHeight);
  }, [logs]);

  const actionable = ["in_progress", "awaiting_checkpoint", "blocked"].includes(stageState.status);

  async function run() {
    if (!selected || running) return;
    setRunning(true);
    setError("");
    setFinalStatus(null);
    setLogs([]);
    setCurrentJobId(null);
    try {
      const res = await fetch(`/api/requirements/${requirementId}/verifications`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage, commandKey: selected }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? "启动验证失败");
      }
      if (!res.body) throw new Error("没有事件流");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx = buffer.indexOf("\n\n");
        while (idx >= 0) {
          const chunk = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const line = chunk.split("\n").find((l) => l.startsWith("data:"))?.slice(5).trim();
          if (line) {
            try {
              handleEvent(JSON.parse(line));
            } catch {
              /* ignore non-json */
            }
          }
          idx = buffer.indexOf("\n\n");
        }
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRunning(false);
      setCurrentJobId(null);
      load();
    }
  }

  function handleEvent(ev: any) {
    if (ev.type === "job_started") {
      setCurrentJobId(ev.jobId);
      setLogs((l) => [...l, { stream: "system", text: `启动 ${ev.commandKey}…` }]);
    } else if (ev.type === "log") {
      setLogs((l) => [...l, { stream: ev.stream, text: String(ev.text ?? "") }]);
    } else if (ev.type === "job_done") {
      setFinalStatus(ev.status);
      setLogs((l) => [...l, { stream: "system", text: `作业结束：${ev.status}（exit ${ev.exitCode ?? "—"}）` }]);
    } else if (ev.type === "error") {
      setError(String(ev.message ?? ""));
      setLogs((l) => [...l, { stream: "system", text: `错误：${ev.message}` }]);
    }
  }

  async function cancel() {
    if (!currentJobId) return;
    try {
      const res = await fetch(
        `/api/requirements/${requirementId}/verifications/${currentJobId}/cancel`,
        { method: "POST" },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "取消失败");
      setLogs((l) => [...l, { stream: "system", text: "已请求取消" }]);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const recent = useMemo(() => jobs.filter((j) => j.stage === stage), [jobs, stage]);

  return (
    <div className="verification-panel">
      <div className="verification-head">
        <p className="panel-title">验证</p>
        <span className="panel-note">白名单命令，结果作为证据，不自动通过卡点</span>
      </div>

      {commands.length === 0 ? (
        <p className="panel-note">没有启用的验证命令（可在「设置」页配置）。</p>
      ) : (
        <div className="verification-controls">
          <select
            value={selected}
            onChange={(e) => setSelected(e.target.value)}
            disabled={running}
            aria-label="验证命令"
          >
            {commands.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
                {c.gateKey ? ` · ${GATE_LABEL[c.gateKey] ?? c.gateKey}` : ""}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={running || !actionable}
            onClick={run}
          >
            {running ? "运行中…" : "去验证"}
          </button>
          {running && currentJobId ? (
            <button type="button" className="btn btn-ghost btn-sm" onClick={cancel}>
              取消
            </button>
          ) : null}
        </div>
      )}

      {!actionable ? (
        <p className="panel-note">当前阶段状态为 {stageState.status}，进入阶段后才能验证。</p>
      ) : null}
      {error ? <p className="form-error">{error}</p> : null}
      {finalStatus ? (
        <div className="verification-result">
          <StatusBadge status={finalStatus} label={VERIFY_STATUS_LABEL[finalStatus] ?? finalStatus} />
        </div>
      ) : null}

      {logs.length > 0 || running ? (
        <div className="log-console verification-console" ref={consoleRef} aria-live="polite">
          {logs.length === 0 ? (
            <p className="log-empty">等待输出…</p>
          ) : (
            logs.map((l, i) => (
              <div key={i} className={`log-line${l.stream === "stderr" ? " error" : ""}`}>
                {l.text}
              </div>
            ))
          )}
        </div>
      ) : null}

      <div className="verification-jobs">
        <p className="mini-heading">最近作业</p>
        {recent.length === 0 ? (
          <p className="panel-note">该阶段还没有验证作业。</p>
        ) : (
          recent.slice(0, 6).map((j) => (
            <div key={j.id} className="verification-job-row">
              <StatusBadge status={j.status} label={VERIFY_STATUS_LABEL[j.status] ?? j.status} />
              <span className="verification-job-name">{j.commandLabel}</span>
              <span className="verification-job-meta">
                exit {j.exitCode ?? "—"} / {j.expectedExitCode} · {formatTime(j.startedAt)}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
```

- [ ] **Step 3: 接入 `RequirementView.tsx`**

`app/requirements/[id]/RequirementView.tsx` import 区（第 5 行 `import { CheckpointPanel } ...` 之后）追加：

```ts
import { VerificationPanel } from "@/app/components/VerificationPanel";
```

把 overview 侧栏：

```tsx
              <div className="overview-side">
                <CheckpointPanel
                  requirementId={id}
                  stageDef={stageDef!}
                  stageState={stageState!}
                  checkpoints={detail.checkpoints}
                  onDone={load}
                />
              </div>
```

改为：

```tsx
              <div className="overview-side">
                <CheckpointPanel
                  requirementId={id}
                  stageDef={stageDef!}
                  stageState={stageState!}
                  checkpoints={detail.checkpoints}
                  onDone={load}
                />
                {stageDef && (stageDef.stage === 5 || stageDef.stage === 6) ? (
                  <VerificationPanel
                    requirementId={id}
                    stage={stageDef.stage}
                    stageState={stageState!}
                  />
                ) : null}
              </div>
```

- [ ] **Step 4: 设置页新增验证命令编辑区**

`app/settings/page.tsx` 末尾（`export default function SettingsPage` 的 `}` 之后）新增组件：

```tsx
type Cmd = {
  key: string;
  projectKey: string;
  label: string;
  argv: string[];
  cwd?: string;
  timeoutMs: number;
  envAllowlist: string[];
  expectedExitCode: number;
  gateKey: string | null;
  enabled: boolean;
};

function VerificationCommandsEditor() {
  const [commands, setCommands] = useState<Cmd[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function load() {
    try {
      const res = await fetch("/api/settings/commands");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "读取命令失败");
      setCommands(Array.isArray(data.commands) ? data.commands : []);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  function patch(index: number, p: Partial<Cmd>) {
    setCommands((cs) => cs.map((c, i) => (i === index ? { ...c, ...p } : c)));
  }

  function add() {
    setCommands((cs) => [
      ...cs,
      { key: "", projectKey: "default", label: "", argv: ["pnpm", "test"], cwd: undefined, timeoutMs: 600000, envAllowlist: [], expectedExitCode: 0, gateKey: "ac", enabled: true },
    ]);
  }

  function remove(index: number) {
    setCommands((cs) => cs.filter((_, i) => i !== index));
  }

  async function save() {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/settings/commands", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ commands }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "保存失败");
      setCommands(Array.isArray(data.commands) ? data.commands : []);
      setNotice("验证命令已保存。");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <Spinner label="读取验证命令…" />;

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <p className="panel-title">验证命令</p>
          <p className="panel-note">
            阶段 5/6「去验证」可执行的白名单命令；argv[0] 必须是 pnpm / npm / npx / node / curl / git。
          </p>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={add}>
          新增命令
        </button>
      </div>
      {commands.length === 0 ? (
        <p className="panel-note">还没有验证命令。</p>
      ) : (
        <div className="command-editor">
          {commands.map((c, i) => (
            <div key={i} className="command-editor-row">
              <label className="field">
                <span>key</span>
                <input value={c.key} onChange={(e) => patch(i, { key: e.target.value })} placeholder="test" />
              </label>
              <label className="field">
                <span>label</span>
                <input value={c.label} onChange={(e) => patch(i, { label: e.target.value })} placeholder="运行测试" />
              </label>
              <label className="field">
                <span>argv（空格分隔）</span>
                <input value={c.argv.join(" ")} onChange={(e) => patch(i, { argv: e.target.value.split(/\s+/).filter(Boolean) })} />
              </label>
              <label className="field">
                <span>cwd（相对 repoDir，可空）</span>
                <input value={c.cwd ?? ""} onChange={(e) => patch(i, { cwd: e.target.value || undefined })} />
              </label>
              <label className="field">
                <span>超时 ms</span>
                <input type="number" min={1000} step={1000} value={c.timeoutMs} onChange={(e) => patch(i, { timeoutMs: Number(e.target.value) || 600000 })} />
              </label>
              <label className="field">
                <span>预期退出码</span>
                <input type="number" value={c.expectedExitCode} onChange={(e) => patch(i, { expectedExitCode: Number(e.target.value) || 0 })} />
              </label>
              <label className="field">
                <span>门禁项</span>
                <select value={c.gateKey ?? ""} onChange={(e) => patch(i, { gateKey: e.target.value || null })}>
                  <option value="">无</option>
                  <option value="ac">ac</option>
                  <option value="smoke">smoke</option>
                  <option value="regression">regression</option>
                  <option value="regressionFinalCode">regressionFinalCode</option>
                  <option value="manualTest">manualTest</option>
                </select>
              </label>
              <label className="field">
                <span>启用</span>
                <input type="checkbox" checked={c.enabled} onChange={(e) => patch(i, { enabled: e.target.checked })} />
              </label>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => remove(i)}>
                删除
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="button-row">
        <button type="button" className="btn btn-primary" disabled={saving} onClick={save}>
          {saving ? "保存中…" : "保存命令"}
        </button>
      </div>
      {notice ? <p className="form-notice">{notice}</p> : null}
      {error ? <p className="form-error">{error}</p> : null}
    </section>
  );
}
```

在 `SettingsPage` 的 settings-grid 中，`<section className="panel settings-foot">`（约第 205 行）之前插入：

```tsx
          <VerificationCommandsEditor />
```

- [ ] **Step 5: 追加样式到 `app/globals.css`**

`app/globals.css` 末尾追加：

```css
.verification-panel {
  display: grid;
  gap: 10px;
}

.verification-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.verification-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.verification-controls select {
  flex: 1;
  min-width: 140px;
}

.verification-console {
  height: 180px;
}

.verification-result {
  display: flex;
  align-items: center;
  gap: 8px;
}

.verification-jobs {
  display: grid;
  gap: 6px;
}

.verification-job-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}

.verification-job-name {
  font-weight: 600;
}

.verification-job-meta {
  margin-left: auto;
  color: var(--muted);
}

.command-editor {
  display: grid;
  gap: 12px;
}

.command-editor-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 8px;
  align-items: end;
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: 3px;
}

.command-editor-row .field input[type="checkbox"] {
  width: 18px;
  height: 18px;
}
```

- [ ] **Step 6: 类型检查与构建**

Run: `pnpm typecheck`
Expected: 无错误。

Run: `pnpm build`
Expected: 构建成功。

---

### Task 8: 冒烟脚本与全量验证

**Files:**
- Modify: `scripts/smoke-api.ts:1-4, 77-87, 100-121, 152`
- Modify: `scripts/ui-check.ts:39-61`
- Run: `pnpm test` / `pnpm typecheck` / `pnpm build` / 冒烟脚本

- [ ] **Step 1: smoke-api 增加验证作业冒烟**

`scripts/smoke-api.ts` 顶部（第 3 行 `const BASE = ...` 之前）追加：

```ts
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
```

在 `streamAgent` 函数之后新增：

```ts
async function streamVerification(requirementId: string, stage: number, commandKey: string) {
  const res = await fetch(`${BASE}/api/requirements/${requirementId}/verifications`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ stage, commandKey }),
  });
  if (!res.ok || !res.body) {
    throw new Error(`verifications stage ${stage} → ${res.status}: ${await res.text()}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events: any[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx = buffer.indexOf("\n\n");
    while (idx >= 0) {
      const chunk = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const line = chunk.split("\n").find((l) => l.startsWith("data:"))?.slice(5).trim();
      if (line) {
        const ev = JSON.parse(line);
        events.push(ev);
        if (ev.type === "error") throw new Error(`verification error: ${ev.message}`);
      }
      idx = buffer.indexOf("\n\n");
    }
  }
  return events;
}

async function verifySmoke(requirementId: string) {
  const cmds = await api<any>(`/api/requirements/${requirementId}/verifications/commands`);
  if (!Array.isArray(cmds.commands) || cmds.commands.length === 0) throw new Error("验证命令列表为空");
  const events = await streamVerification(requirementId, 5, "typecheck");
  const done = events.find((e) => e.type === "job_done");
  if (!done || done.status !== "succeeded") {
    throw new Error(`验证作业未成功: ${JSON.stringify(done)}`);
  }
  const jobs = await api<any>(`/api/requirements/${requirementId}/verifications?stage=5`);
  const jobId = jobs.jobs[0].id;
  const logs = await api<any>(`/api/requirements/${requirementId}/verifications/${jobId}/logs?offset=0&limit=50`);
  if (!Array.isArray(logs.lines) || logs.lines.length === 0) throw new Error("验证日志为空");
  console.log(`  验证作业：${done.status} · 日志 ${logs.total} 行`);
}
```

把 `main()` 开头（`const title = ...` 之后、`const created = ...` 之前）改为：

```ts
  const title = `API 冒烟 ${new Date().toISOString().slice(11, 19)}`;
  // 临时 repoDir：让验证作业 typecheck 能跑 pnpm typecheck（脚本里换成 node -e）
  const repoDir = mkdtempSync(path.join(tmpdir(), "devflow-smoke-repo-"));
  writeFileSync(
    path.join(repoDir, "package.json"),
    JSON.stringify({
      name: "smoke",
      version: "0.0.0",
      scripts: { typecheck: "node -e \"console.log('smoke-ok')\"" },
    }),
    "utf8",
  );
  const created = await api("/api/requirements", {
    method: "POST",
    body: JSON.stringify({
      title,
      rawInput: "验证九阶段控制台 API 全链路：Mock 适配器从阶段 0 走到阶段 8",
      repoDir,
    }),
  });
```

在循环中，把：

```ts
    const events = await streamAgent(id, stage);
    if (stage === 0) {
```

改为：

```ts
    const events = await streamAgent(id, stage);
    if (stage === 5) {
      await verifySmoke(id);
    }
    if (stage === 0) {
```

在 `console.log("\nAPI 冒烟通过 ✅");` 之前追加：

```ts
  rmSync(repoDir, { recursive: true, force: true });
```

- [ ] **Step 2: ui-check 增加验证面板冒烟**

`scripts/ui-check.ts` 的 `if (REQ_ID) { ... }` 块内，标签页循环结束之后（`console.log(\`✓ ${name}\`)` 的 `}` 之后、`if (REQ_ID)` 的收尾 `}` 之前）插入：

```ts
    // 验证面板（阶段 5/6）：面板渲染；VERIFY_UI=1 时跑完整流式冒烟并断言门禁不被自动勾选
    const verifyBtn = page.getByRole("button", { name: "去验证" });
    if ((await verifyBtn.count()) > 0) {
      await page.locator(".verification-panel").waitFor({ timeout: 10000 });
      if (process.env.VERIFY_UI === "1") {
        await verifyBtn.first().click();
        await page.locator(".verification-console .log-line").first().waitFor({ timeout: 30000 });
        await page.screenshot({ path: path.join(OUT, "req-verification.png") });
        console.log("✓ req-verification");
        const checked = await page
          .locator(".gate-row input[type=checkbox]")
          .evaluateAll((els) => (els as HTMLInputElement[]).filter((e) => e.checked).length);
        if (checked > 0) throw new Error("验证结果自动勾选了门禁复选框");
      } else {
        console.log("✓ verification-panel（未点击；VERIFY_UI=1 可跑完整流式冒烟）");
      }
    }
```

- [ ] **Step 3: 全量单测**

Run: `pnpm test`
Expected: 全部 PASS（原有 28 项 + 新增约 13 项）。

- [ ] **Step 4: 类型检查与构建**

Run: `pnpm typecheck`
Expected: 无错误。

Run: `pnpm build`
Expected: 构建成功。

- [ ] **Step 5: API 冒烟（服务需已启动）**

Run: `pnpm dev --port 3100`（另开终端）

Run: `BASE_URL=http://127.0.0.1:3100 pnpm exec tsx scripts/smoke-api.ts`
Expected: 阶段 5 打印「验证作业：succeeded · 日志 N 行」，最终「API 冒烟通过 ✅」。

- [ ] **Step 6: UI 冒烟（服务需已启动，可选点击）**

Run: `BASE_URL=http://127.0.0.1:3100 REQ_ID=<阶段5/6需求id> OUT_DIR=$TEMP/devflow-ui pnpm exec tsx scripts/ui-check.ts`
Expected: 打印 `✓ verification-panel`（或设置 `VERIFY_UI=1` 后 `✓ req-verification`），无 console/page error。

---

### Task 9: 文档与部署清单回写

**Files:**
- Modify: `docs/2026-12/AI 研发流程控制台/部署变更清单.md`
- Modify: `docs/2026-12/AI 研发流程控制台/需求记录.md`
- Modify: `docs/superpowers/specs/2026-12-10-p1-modular-runner-design.md`

- [ ] **Step 1: 部署变更清单**

`docs/2026-12/AI 研发流程控制台/部署变更清单.md`：

「数据库变更」末尾追加一条：

```markdown
- 新增 `verification_commands` / `verification_jobs` 两张表（验证命令 + 验证作业），由启动迁移自动建表；验证日志落 `<workspace>/<需求>/verifications/<jobId>/log.txt`（JSONL，20MB 截断）。
```

「代码变更摘要」表末尾追加两行：

```markdown
| 验证模块 | `lib/core/ports.ts`、`lib/modules/verification/*`、`lib/modules/execution/localRunner.ts` | 端口接口；验证命令/作业存储；本地 Runner（白名单 / shell=false / cwd 收容 / env 剥离 / 超时 / 20MB 截断 / 取消）；验证作业编排 |
| API/UI | `app/api/requirements/[id]/verifications/**`、`app/api/settings/commands/route.ts`、`app/components/VerificationPanel.tsx`、`app/settings/page.tsx` | 验证命令/作业/日志/取消接口与设置页命令编辑；阶段 5/6「去验证」面板与流式日志 |
```

- [ ] **Step 2: 需求记录**

`docs/2026-12/AI 研发流程控制台/需求记录.md`：

「当前任务」末尾（第 290 行之后）追加：

```markdown
- [x] 新增：P1 模块化骨架 + 单机验证 Runner（阶段 5/6「去验证」白名单命令 + 流式日志 + 证据落库；不自动通过卡点）
```

「进度」末尾（第 318 行之后）追加：

```markdown
- P1 模块化骨架 + 单机验证 Runner：✅ 完成（端口骨架、验证存储、LocalRunner、验证服务、6 个 API 路由、验证面板与设置页命令编辑）
```

「时间线」末尾（第 338 行之后）追加：

```markdown
- [2026-12-10] P1 模块化骨架 + 单机验证 Runner 实现完成：`pnpm test` 全绿、typecheck、build 通过；API 冒烟阶段 5 验证作业 succeeded；UI 冒烟验证面板无 console/page error。
```

「需求变更」末尾（第 304 行之后）追加：

```markdown
- [2026-12-10] 新增功能：P1 模块化骨架 + 单机验证 Runner。阶段 5/6 提供「去验证」白名单命令执行，日志流式展示、作业与证据落库；结果只作证据，不自动勾选门禁/通过卡点。设计见 `docs/superpowers/specs/2026-12-10-p1-modular-runner-design.md`。
```

- [ ] **Step 3: 设计稿状态**

`docs/superpowers/specs/2026-12-10-p1-modular-runner-design.md` 第 3 行 `> 日期：2026-12-10 ｜ 状态：设计稿` 改为：

```markdown
> 日期：2026-12-10 ｜ 状态：已实现
```

- [ ] **Step 4: 类型检查（确认文档改动不影响构建）**

Run: `pnpm typecheck`
Expected: 无错误。

---

## 验证清单

- [ ] `pnpm test` 全绿（原有 28 项 + 新增约 13 项：事件总线适配器、验证 schema、验证存储、LocalRunner×6、验证日志截断、验证服务全链路）
- [ ] `pnpm typecheck` 无错误
- [ ] `pnpm build` 成功
- [ ] `BASE_URL=http://127.0.0.1:3100` API 冒烟通过，阶段 5 打印「验证作业：succeeded」
- [ ] UI 冒烟 `✓ verification-panel`（`VERIFY_UI=1` 时 `✓ req-verification` 且门禁复选框未被自动勾选）
- [ ] 手动：阶段 5/6 侧栏出现「去验证」；点击后日志流式滚动；结果徽标正确；卡点仍需人工勾选并通过
- [ ] 手动：设置页新增/编辑/停用验证命令后，需求页命令下拉同步
