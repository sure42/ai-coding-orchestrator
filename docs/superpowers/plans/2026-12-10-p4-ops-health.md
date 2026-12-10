# P4 第一切片：服务器清单 + HTTP 健康检查 + 历史 + 告警 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在本地/自托管单机里纳管一组 HTTP(S) 服务器，周期性探活、落库历史、按规则开/解告警；`/ops` 看整体健康与清单，`/ops/[serverId]` 看单机详情、历史与告警；侧边栏新增「运维」入口。

**Architecture:** 新增 `lib/modules/ops/*` 模块（schema / checker / store / alerts / service / scheduler）与 `lib/core/ports.ts` 里的 ops 端口，复用 P1 的模块化单体边界：`ops` 模块拥有 `servers / server_checks / alerts / ops_audit` 四张表（由 `db.ts` 的 `migrate()` 接线），只依赖 node 内置（`fetch` + `AbortController` 探活），API 为薄层（复用 `errorResponse/readJson`），UI 复用现有设计语言（`panel/btn/status-badge/stat-ledger/kv-row/activity-row`）。团队范围靠 P2 的 `requireUser()/requireRole()` 守卫注入 `teamId`（`DEVFLOW_AUTH=off` 时恒 `local`），ops 自身不实现鉴权。

**Tech Stack:** Next.js 16 App Router、React 19、`node:sqlite`（`DatabaseSync`）、`node:http`（测试临时服务）、`node:test` + `tsx`、Playwright（Edge headless）。

**前置依赖（已存在）：** P2 身份/团队/RBAC 第一切片（`lib/modules/identity/guards.ts` 提供 `requireUser(): Promise<AuthUser>`、`requireRole(...roles): Promise<AuthUser>`，`AuthUser = { id, username, displayName, teamId, role }`；`DEVFLOW_AUTH=off` 时返回合成身份 `{ username:"local", teamId:"local", role:"owner" }`）。P1 已提供 `lib/devflow/{db,runtime}.ts` 的接线点、`lib/devflow/types.ts` 的 `DevflowError`、`lib/core/ports.ts` 的 `Clock/SystemClock`。

> 仓库当前有未提交改动（`feat/node-io-replay` 分支）。本计划**不包含 git commit 步骤**；每个任务以「测试/类型检查/构建通过」作为完成判据，提交由用户决定。

---

## 文件结构

| 文件 | 职责 |
|---|---|
| `lib/core/ports.ts` | **修改（追加）**：`CheckStatus/CheckResult/ServerChecker`、`Server/ServerCheck/ServerAlert`、`AlertType/AlertSeverity/AlertStatus`、`CreateServerInput/PatchServerInput`、`OpsStore/OpsSummary` 端口 |
| `lib/modules/ops/constants.ts` | **新建**：切片常量（间隔下限 / 告警阈值 / 保留条数 / TTL / 默认超时 / 默认团队） |
| `lib/modules/ops/schema.ts` | **新建**：四张 ops 表 DDL（`OPS_SCHEMA_SQL`）+ `migrateOps(db)` |
| `lib/modules/ops/checker.ts` | **新建**：`HttpServerChecker`、`parseBaseUrl`、`assertAllowedPort`（URL 归一 / 超时 / 错误分类 / SSRF 边界） |
| `lib/modules/ops/store.ts` | **新建**：`SqliteOpsStore`（实现 `OpsStore`，只读写 ops 四张表） |
| `lib/modules/ops/alerts.ts` | **新建**：告警状态机（连续失败计数、开/升/自动恢复、延迟阈值） |
| `lib/modules/ops/scheduler.ts` | **新建**：`OpsScheduler` + `SchedulerPort` + `noopScheduler` + `getOpsScheduler/resetOpsScheduler`（globalThis 单例） |
| `lib/modules/ops/service.ts` | **新建**：`OpsService`（校验 + 编排 + 手动/定时共用检查）+ `getOpsService/resetOpsService` + `actorName` |
| `lib/devflow/db.ts` | 修改：`migrate()` 末尾调用 `migrateOps(db)` |
| `lib/devflow/runtime.ts` | 修改：`resetRuntime()` 先 `resetOpsScheduler()` + `resetOpsService()` |
| `app/api/servers/route.ts` | **新建**：GET 清单 + POST 创建 |
| `app/api/servers/[serverId]/route.ts` | **新建**：GET 详情 / PATCH 更新 / DELETE 删除 |
| `app/api/servers/[serverId]/check/route.ts` | **新建**：POST 立即检查 |
| `app/api/servers/[serverId]/checks/route.ts` | **新建**：GET 检查历史分页 |
| `app/api/alerts/route.ts` | **新建**：GET 告警列表（status/serverId 过滤） |
| `app/api/alerts/[alertId]/ack/route.ts` | **新建**：POST 确认 |
| `app/api/alerts/[alertId]/resolve/route.ts` | **新建**：POST 恢复 |
| `app/api/ops/summary/route.ts` | **新建**：GET 仪表摘要 |
| `app/components/AppShell.tsx` | 修改：`NAV` 增 `{ href:"/ops", label:"运维" }` |
| `app/ops/page.tsx` | **新建**：`/ops` 摘要卡 + 服务器清单 + 添加/编辑/删除 |
| `app/ops/[serverId]/page.tsx` | **新建**：`/ops/[serverId]` 配置卡 + 历史分页 + 告警 ack/resolve |
| `app/globals.css` | 修改：末尾追加 `.ops-*` 网格与工具类 |
| `scripts/test-devflow.ts` | 修改：新增 ops 单元/集成测试 |
| `scripts/smoke-ops-api.ts` | **新建**：运维 API 冒烟（临时 `node:http` 目标服务） |
| `scripts/ui-check.ts` | 修改：`/ops` 与 `/ops/[id]` UI 冒烟 |
| `docs/2026-12/AI 研发流程控制台 产品化/需求记录.md` | 修改：P4 切片状态/进度/时间线回写 |
| `docs/2026-12/AI 研发流程控制台 产品化/部署变更清单.md` | 修改：数据库/菜单权限/定时任务/环境变量/代码摘要回写 |
| `docs/superpowers/specs/2026-12-10-p4-ops-health-design.md` | 修改：状态行「待评审」→「已实现」 |

**依赖方向**：`lib/core` 只依赖 node 内置；`lib/modules/ops/*` 依赖 `lib/core/ports` 端口与 `lib/devflow/types`（`DevflowError`）；`checker/store/alerts/scheduler` 互不依赖（alerts/store/checker 纯逻辑）；`service.ts` 组装 store + checker + scheduler（无循环依赖：scheduler.ts 不 import service.ts，service.ts 单向 import scheduler.ts）；组装发生在 `getOpsService()`（仿 `getVerificationService`）。

---

### Task 1: 骨架——ops schema + ports 端口 + 迁移接线 + 常量

**Files:**
- Create: `lib/modules/ops/constants.ts`
- Create: `lib/modules/ops/schema.ts`
- Modify: `lib/core/ports.ts`（末尾追加 ops 端口）
- Modify: `lib/devflow/db.ts:176`（`migrateVerification(db);` 之后）
- Test: `scripts/test-devflow.ts`

- [ ] **Step 1: 写失败测试**

在 `scripts/test-devflow.ts` import 区（第 43 行 `import { resetRuntime } from "../lib/devflow/runtime";` 之后）追加：

```ts
import { migrateOps, OPS_SCHEMA_SQL } from "../lib/modules/ops/schema";
```

在文件末尾追加测试：

```ts
test("运维 schema：迁移建表 + 幂等 + team 索引", () => {
  const db = new DatabaseSync(":memory:");
  try {
    migrateOps(db);
    migrateOps(db); // 幂等：再迁移不报错
    const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as any[])
      .map((r) => String(r.name));
    for (const t of ["servers", "server_checks", "alerts", "ops_audit"]) {
      assert.ok(tables.includes(t), `缺表 ${t}`);
    }
    const indexes = (db.prepare(`SELECT name FROM sqlite_master WHERE type='index'`).all() as any[])
      .map((r) => String(r.name));
    for (const i of [
      "idx_servers_team_name",
      "idx_servers_team",
      "idx_checks_server_time",
      "idx_alerts_server",
      "idx_alerts_status",
      "idx_ops_audit_time",
    ]) {
      assert.ok(indexes.includes(i), `缺索引 ${i}`);
    }
  } finally {
    db.close();
  }
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec tsx --test --test-name-pattern "运维 schema" scripts/test-devflow.ts`
Expected: FAIL，`Cannot find module '../lib/modules/ops/schema'`。

- [ ] **Step 3: 新建 `lib/modules/ops/constants.ts`**

```ts
// lib/modules/ops/constants.ts
// 本切片写死的运维常量；后续可迁入 settings。

/** interval_sec 下限（秒） */
export const MIN_INTERVAL_SEC = 15;
/** 连续失败开 down 告警的阈值 */
export const FAILS_TO_OPEN = 3;
/** 连续失败升 critical 的阈值 */
export const FAILS_TO_CRITICAL = 10;
/** 每服务器保留检查条数 */
export const KEEP_CHECKS = 500;
/** resolved 告警回收天数 */
export const ALERT_TTL_DAYS = 30;
/** 缺省超时（毫秒） */
export const DEFAULT_TIMEOUT_MS = 5000;
/** 本地模式团队（auth-off 恒为此值） */
export const DEFAULT_TEAM = "local";
/** 保留清理周期（毫秒） */
export const RETENTION_EVERY_MS = 10 * 60 * 1000;
```

- [ ] **Step 4: 新建 `lib/modules/ops/schema.ts`**

```ts
// lib/modules/ops/schema.ts
// 运维模块四张表的 DDL：servers / server_checks / alerts / ops_audit。
// 该 DDL 由 lib/devflow/db.ts 的 migrate() 调用；本模块只拥有 ops_* 相关表，
// 纯 CREATE TABLE IF NOT EXISTS + 索引，不改任何现有表。
import type { DatabaseSync } from "node:sqlite";

export const OPS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS servers (
    id TEXT PRIMARY KEY,
    team_id TEXT NOT NULL DEFAULT 'local',
    name TEXT NOT NULL,
    base_url TEXT NOT NULL,
    health_path TEXT NOT NULL DEFAULT '/',
    environment TEXT,
    tags TEXT NOT NULL DEFAULT '[]',
    enabled INTEGER NOT NULL DEFAULT 1,
    interval_sec INTEGER NOT NULL DEFAULT 60,
    timeout_ms INTEGER NOT NULL DEFAULT 5000,
    expected_status INTEGER NOT NULL DEFAULT 200,
    latency_warn_ms INTEGER,
    created_by TEXT NOT NULL DEFAULT 'me',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_servers_team_name ON servers(team_id, name);
  CREATE INDEX IF NOT EXISTS idx_servers_team ON servers(team_id, enabled);

  CREATE TABLE IF NOT EXISTS server_checks (
    id TEXT PRIMARY KEY,
    server_id TEXT NOT NULL,
    status TEXT NOT NULL,
    http_status INTEGER,
    latency_ms INTEGER,
    error TEXT,
    checked_at TEXT NOT NULL,
    FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_checks_server_time ON server_checks(server_id, checked_at);

  CREATE TABLE IF NOT EXISTS alerts (
    id TEXT PRIMARY KEY,
    server_id TEXT NOT NULL,
    type TEXT NOT NULL,
    severity TEXT NOT NULL DEFAULT 'warning',
    status TEXT NOT NULL DEFAULT 'open',
    message TEXT NOT NULL,
    opened_at TEXT NOT NULL,
    acked_at TEXT,
    resolved_at TEXT,
    ack_by TEXT,
    FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_alerts_server ON alerts(server_id, opened_at);
  CREATE INDEX IF NOT EXISTS idx_alerts_status ON alerts(status, server_id);

  CREATE TABLE IF NOT EXISTS ops_audit (
    id TEXT PRIMARY KEY,
    team_id TEXT NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT,
    target_id TEXT,
    detail TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ops_audit_time ON ops_audit(created_at);
`;

/** 建表（幂等）。 */
export function migrateOps(db: DatabaseSync): void {
  db.exec(OPS_SCHEMA_SQL);
}
```

- [ ] **Step 5: `lib/core/ports.ts` 末尾追加 ops 端口**

在文件末尾追加：

```ts
// ===== Ops（运维：服务器纳管 / HTTP 健康检查 / 告警）=====

export type CheckStatus = "up" | "down" | "timeout";

export interface CheckResult {
  status: CheckStatus;
  httpStatus: number | null;
  latencyMs: number | null;
  error?: string;
}

export interface ServerChecker {
  check(s: Server): Promise<CheckResult>;
}

export interface Server {
  id: string;
  teamId: string;
  name: string;
  baseUrl: string;
  healthPath: string;
  environment?: string;
  tags: string[];
  enabled: boolean;
  intervalSec: number;
  timeoutMs: number;
  expectedStatus: number;
  latencyWarnMs: number | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  /** 联表注入（最新一次检查），无检查时为 null */
  lastStatus: CheckStatus | null;
  lastLatencyMs: number | null;
  lastCheckedAt: string | null;
}

export interface ServerCheck {
  id: string;
  serverId: string;
  status: CheckStatus;
  httpStatus: number | null;
  latencyMs: number | null;
  error?: string;
  checkedAt: string;
}

export type AlertType = "down" | "latency";
export type AlertSeverity = "warning" | "critical";
export type AlertStatus = "open" | "ack" | "resolved";

export interface ServerAlert {
  id: string;
  serverId: string;
  type: AlertType;
  severity: AlertSeverity;
  status: AlertStatus;
  message: string;
  openedAt: string;
  ackedAt?: string;
  resolvedAt?: string;
  ackBy?: string;
}

export type ServerAlertWithName = ServerAlert & { serverName: string };

export interface CreateServerInput {
  teamId: string;
  name: string;
  baseUrl: string;
  healthPath?: string;
  environment?: string;
  tags?: string[];
  enabled?: boolean;
  intervalSec?: number;
  timeoutMs?: number;
  expectedStatus?: number;
  latencyWarnMs?: number | null;
  createdBy?: string;
}

export interface PatchServerInput {
  name?: string;
  baseUrl?: string;
  healthPath?: string;
  environment?: string;
  tags?: string[];
  enabled?: boolean;
  intervalSec?: number;
  timeoutMs?: number;
  expectedStatus?: number;
  latencyWarnMs?: number | null;
}

export interface OpsSummary {
  total: number;
  up: number;
  down: number;
  unknown: number;
  openAlerts: number;
  criticalAlerts: number;
  lastCheckedAt: string | null;
}

export interface OpsStore {
  listServers(teamId: string): Server[];
  getServer(teamId: string, id: string): Server | null;
  createServer(input: CreateServerInput): Server;
  updateServer(teamId: string, id: string, patch: PatchServerInput): Server;
  deleteServer(teamId: string, id: string): void;
  insertCheck(serverId: string, r: CheckResult, checkedAt: string): ServerCheck;
  listChecks(serverId: string, offset: number, limit: number): { checks: ServerCheck[]; total: number };
  /** 最近 n 条检查，按 checked_at 倒序（最新在前），供告警求值 */
  lastNChecks(serverId: string, n: number): ServerCheck[];
  getOpenAlert(serverId: string, type: AlertType): ServerAlert | null;
  openAlert(serverId: string, type: AlertType, severity: AlertSeverity, message: string, now: string): ServerAlert;
  escalateAlert(id: string, severity: AlertSeverity): void;
  updateAlertMessage(id: string, message: string): void;
  resolveAlert(id: string, now: string): void;
  ackAlert(id: string, by: string, now: string): ServerAlert | null;
  listAlerts(teamId: string, filter?: { status?: AlertStatus; serverId?: string }): ServerAlertWithName[];
  getAlert(teamId: string, id: string): ServerAlert | null;
  audit(teamId: string, actor: string, action: string, targetType: string | null, targetId: string | null, detail?: string): void;
  runRetention(keepChecks: number, alertTtlDays: number): void;
  summary(teamId: string): OpsSummary;
}
```

- [ ] **Step 6: 接线 `lib/devflow/db.ts`**

顶部 import 区（`import { migrateVerification } from "../modules/verification/schema";` 之后）追加：

```ts
import { migrateOps } from "../modules/ops/schema";
```

把 `migrate()` 末尾的：

```ts
  migrateVerification(db);
}
```

改为：

```ts
  migrateVerification(db);
  migrateOps(db);
}
```

- [ ] **Step 7: 运行测试确认通过**

Run: `pnpm exec tsx --test --test-name-pattern "运维 schema" scripts/test-devflow.ts`
Expected: PASS。

- [ ] **Step 8: 类型检查**

Run: `pnpm typecheck`
Expected: 无错误。

---

### Task 2: 服务器检查器（`HttpServerChecker`）

**Files:**
- Create: `lib/modules/ops/checker.ts`
- Test: `scripts/test-devflow.ts`

- [ ] **Step 1: 写失败测试**

在 `scripts/test-devflow.ts` import 区追加：

```ts
import { HttpServerChecker, parseBaseUrl } from "../lib/modules/ops/checker";
import { createServer as createHttpServer } from "node:http";
import type { Server } from "../lib/core/ports";
```

在文件末尾追加测试与辅助：

```ts
function makeServer(over: Partial<Server> = {}): Server {
  return {
    id: "s1",
    teamId: "local",
    name: "t",
    baseUrl: "http://127.0.0.1:1",
    healthPath: "/",
    tags: [],
    enabled: true,
    intervalSec: 60,
    timeoutMs: 5000,
    expectedStatus: 200,
    latencyWarnMs: null,
    createdBy: "me",
    createdAt: "t",
    updatedAt: "t",
    lastStatus: null,
    lastLatencyMs: null,
    lastCheckedAt: null,
    ...over,
  };
}

test("运维：HTTP 检查 up（200 与 latency 记录）", async () => {
  const http = createHttpServer((_req, res) => { res.writeHead(200); res.end("ok"); });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  try {
    const port = (http.address() as { port: number }).port;
    const checker = new HttpServerChecker();
    const r = await checker.check(makeServer({ baseUrl: `http://127.0.0.1:${port}` }));
    assert.equal(r.status, "up");
    assert.equal(r.httpStatus, 200);
    assert.ok(typeof r.latencyMs === "number");
  } finally {
    await new Promise<void>((r) => http.close(() => r()));
  }
});

test("运维：HTTP 检查 down（期望 200 实得 500，记录 http_status）", async () => {
  const http = createHttpServer((_req, res) => { res.writeHead(500); res.end("boom"); });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  try {
    const port = (http.address() as { port: number }).port;
    const checker = new HttpServerChecker();
    const r = await checker.check(makeServer({ baseUrl: `http://127.0.0.1:${port}` }));
    assert.equal(r.status, "down");
    assert.equal(r.httpStatus, 500);
    assert.match(r.error ?? "", /期望 200 实得 500/);
  } finally {
    await new Promise<void>((r) => http.close(() => r()));
  }
});

test("运维：HTTP 检查超时（timeout_ms=150）→ timeout", async () => {
  const http = createHttpServer(() => { /* 永不响应 */ });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  try {
    const port = (http.address() as { port: number }).port;
    const checker = new HttpServerChecker();
    const r = await checker.check(makeServer({ baseUrl: `http://127.0.0.1:${port}`, timeoutMs: 150 }));
    assert.equal(r.status, "timeout");
    assert.equal(r.httpStatus, null);
  } finally {
    await new Promise<void>((r) => http.close(() => r()));
  }
});

test("运维：非 http(s) 或带凭据 URL 被拒绝（INVALID_URL）", () => {
  assert.throws(() => parseBaseUrl("ftp://x/y"), (e: any) => e.code === "INVALID_URL");
  assert.throws(() => parseBaseUrl("not-a-url"), (e: any) => e.code === "INVALID_URL");
  assert.throws(() => parseBaseUrl("http://user:pw@127.0.0.1/"), (e: any) => e.code === "INVALID_URL");
  assert.doesNotThrow(() => parseBaseUrl("https://example.com/base"));
});

test("运维：OPS_ALLOWED_PORTS 白名单（命中放行，未命中拒绝）", () => {
  const prev = process.env.OPS_ALLOWED_PORTS;
  process.env.OPS_ALLOWED_PORTS = "80,443";
  try {
    assert.throws(() => parseBaseUrl("http://127.0.0.1:8080/"), (e: any) => e.code === "INVALID_URL");
    assert.doesNotThrow(() => parseBaseUrl("http://127.0.0.1:80/"));
  } finally {
    if (prev === undefined) delete process.env.OPS_ALLOWED_PORTS;
    else process.env.OPS_ALLOWED_PORTS = prev;
  }
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec tsx --test --test-name-pattern "HTTP 检查|非 http|OPS_ALLOWED" scripts/test-devflow.ts`
Expected: FAIL，`Cannot find module '../lib/modules/ops/checker'`。

- [ ] **Step 3: 实现 `lib/modules/ops/checker.ts`**

```ts
// lib/modules/ops/checker.ts
// ServerChecker 的 HTTP 实现：只 fetch + AbortController 探活。
// 防护止于「拒非 http(s)、拒 URL 凭据、可选端口白名单」；不做 IP 黑名单、不做重定向后二次校验。
// 面向受信本机用户，探活内网/本机地址是预期用途。
import { performance } from "node:perf_hooks";
import { DevflowError } from "../../devflow/types";
import { CheckResult, Server, ServerChecker } from "../../core/ports";
import { DEFAULT_TIMEOUT_MS } from "./constants";

export class HttpServerChecker implements ServerChecker {
  async check(s: Server): Promise<CheckResult> {
    const base = parseBaseUrl(s.baseUrl);
    const target = new URL(s.healthPath || "/", base);
    const timeoutMs =
      Number.isFinite(s.timeoutMs) && s.timeoutMs > 0 ? s.timeoutMs : DEFAULT_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const start = performance.now();
    try {
      const res = await fetch(target, {
        method: "GET",
        redirect: "follow",
        signal: controller.signal,
      });
      const latencyMs = Math.round(performance.now() - start);
      if (res.status === s.expectedStatus) {
        return { status: "up", httpStatus: res.status, latencyMs };
      }
      return {
        status: "down",
        httpStatus: res.status,
        latencyMs,
        error: `期望 ${s.expectedStatus} 实得 ${res.status}`,
      };
    } catch (e) {
      const err = e as Error & { code?: string; cause?: { code?: string; name?: string } };
      if (err.name === "AbortError" || err.cause?.name === "AbortError") {
        return { status: "timeout", httpStatus: null, latencyMs: null, error: "超时" };
      }
      const code = err.code ?? err.cause?.code ?? "";
      if (/^(ENOTFOUND|EAI_AGAIN)$/.test(code)) {
        return { status: "down", httpStatus: null, latencyMs: null, error: "DNS 解析失败" };
      }
      if (/^(CERT_|UNABLE_TO_VERIFY_LEAF_SIGNATURE|DEPTH_ZERO_SELF_SIGNED_CERT|ERR_TLS)/.test(code)) {
        return { status: "down", httpStatus: null, latencyMs: null, error: "TLS 错误" };
      }
      if (code === "ECONNREFUSED") {
        return { status: "down", httpStatus: null, latencyMs: null, error: "连接拒绝" };
      }
      return { status: "down", httpStatus: null, latencyMs: null, error: err.message };
    } finally {
      clearTimeout(timer);
    }
  }
}

/** 解析并归一化服务器地址：仅 http(s)、拒绝 URL 内嵌凭据；非法抛 400 INVALID_URL。 */
export function parseBaseUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(String(raw ?? ""));
  } catch {
    throw new DevflowError("服务器地址不合法", 400, "INVALID_URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new DevflowError("仅支持 http/https 地址", 400, "INVALID_URL");
  }
  if (url.username || url.password) {
    throw new DevflowError("地址不能携带凭据", 400, "INVALID_URL");
  }
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  assertAllowedPort(port);
  return url;
}

/** 可选端口白名单：OPS_ALLOWED_PORTS（逗号分隔，如 80,443,8080）；为空则不限。 */
export function assertAllowedPort(port: string): void {
  const raw = process.env.OPS_ALLOWED_PORTS?.trim();
  if (!raw) return;
  const allowed = raw.split(",").map((p) => p.trim()).filter(Boolean);
  if (!allowed.includes(port)) {
    throw new DevflowError(`端口 ${port} 不在 OPS_ALLOWED_PORTS 白名单内`, 400, "INVALID_URL");
  }
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm exec tsx --test --test-name-pattern "HTTP 检查|非 http|OPS_ALLOWED" scripts/test-devflow.ts`
Expected: 5 tests PASS。

- [ ] **Step 5: 类型检查**

Run: `pnpm typecheck`
Expected: 无错误。

---

### Task 3: Ops 存储（`SqliteOpsStore`）

**Files:**
- Create: `lib/modules/ops/store.ts`
- Test: `scripts/test-devflow.ts`

- [ ] **Step 1: 写失败测试**

在 `scripts/test-devflow.ts` import 区追加：

```ts
import { SqliteOpsStore } from "../lib/modules/ops/store";
```

在文件末尾追加测试：

```ts
test("运维存储：服务器 CRUD + 最新检查联表注入 + 团队隔离", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const s = store.createServer({ teamId: "local", name: "api", baseUrl: "http://127.0.0.1:8080" });
    assert.equal(s.intervalSec, 60);
    assert.equal(s.timeoutMs, 5000);
    assert.equal(s.expectedStatus, 200);
    assert.equal(s.lastStatus, null);

    store.insertCheck(s.id, { status: "up", httpStatus: 200, latencyMs: 12 }, "2026-12-10T00:00:00.000Z");
    store.insertCheck(s.id, { status: "down", httpStatus: null, latencyMs: null, error: "连接拒绝" }, "2026-12-10T00:01:00.000Z");
    const withLast = store.getServer("local", s.id)!;
    assert.equal(withLast.lastStatus, "down");
    assert.equal(withLast.lastCheckedAt, "2026-12-10T00:01:00.000Z");

    // 团队隔离：另一团队不可见
    assert.equal(store.getServer("team-b", s.id), null);
    assert.equal(store.listServers("team-b").length, 0);
    assert.equal(store.listServers("local").length, 1);

    const updated = store.updateServer("local", s.id, { name: "api-2", intervalSec: 30 });
    assert.equal(updated.name, "api-2");
    assert.equal(updated.intervalSec, 30);
    store.deleteServer("local", s.id);
    assert.equal(store.getServer("local", s.id), null);
  } finally {
    db.close();
  }
});

test("运维存储：检查分页 + 保留最近 500 条", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const s = store.createServer({ teamId: "local", name: "x", baseUrl: "http://127.0.0.1:1" });
    for (let i = 0; i < 505; i++) {
      store.insertCheck(s.id, { status: "up", httpStatus: 200, latencyMs: i }, new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString());
    }
    assert.equal(store.listChecks(s.id, 0, 10).total, 505);
    assert.equal(store.listChecks(s.id, 0, 10).checks.length, 10);
    // 倒序：最新在前
    assert.equal(store.listChecks(s.id, 0, 1).checks[0].latencyMs, 504);

    store.runRetention(500, 30);
    assert.equal(store.listChecks(s.id, 0, 1000).total, 500);
    // 保留的是最新的 500 条（latency 5..504）
    assert.equal(store.listChecks(s.id, 0, 1).checks[0].latencyMs, 504);
  } finally {
    db.close();
  }
});

test("运维存储：告警生命周期 + 列表联表 serverName + 30 天回收", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const s = store.createServer({ teamId: "local", name: "srv", baseUrl: "http://127.0.0.1:1" });

    const opened = store.openAlert(s.id, "down", "warning", "连续 3 次失败", "2026-12-10T00:00:00.000Z");
    assert.equal(opened.status, "open");
    store.escalateAlert(opened.id, "critical");
    assert.equal(store.getOpenAlert(s.id, "down")!.severity, "critical");

    const acked = store.ackAlert(opened.id, "me", "2026-12-10T00:01:00.000Z");
    assert.equal(acked!.status, "ack");
    assert.equal(acked!.ackBy, "me");
    // 非 open 不可再 ack
    assert.equal(store.ackAlert(opened.id, "me", "2026-12-10T00:02:00.000Z"), null);

    store.resolveAlert(opened.id, new Date().toISOString());
    assert.equal(store.getOpenAlert(s.id, "down"), null);

    const list = store.listAlerts("local", {});
    assert.equal(list.length, 1);
    assert.equal(list[0].serverName, "srv");

    // 30 天回收：40 天前 resolved 的告警被删
    const old = store.openAlert(s.id, "down", "warning", "old", "2026-01-01T00:00:00.000Z");
    store.resolveAlert(old.id, new Date(Date.now() - 40 * 86400000).toISOString());
    store.runRetention(500, 30);
    assert.equal(store.listAlerts("local", {}).length, 1); // 只剩刚 resolve 的那条
  } finally {
    db.close();
  }
});

test("运维存储：summary 统计与 audit 写入", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    store.createServer({ teamId: "local", name: "a", baseUrl: "http://127.0.0.1:1" });
    const b = store.createServer({ teamId: "local", name: "b", baseUrl: "http://127.0.0.1:2" });
    store.insertCheck(b.id, { status: "down", httpStatus: null, latencyMs: null }, "2026-12-10T00:00:00.000Z");
    store.openAlert(b.id, "down", "critical", "x", "2026-12-10T00:00:00.000Z");
    store.audit("local", "me", "server.create", "server", b.id, "b");

    const sum = store.summary("local");
    assert.equal(sum.total, 2);
    assert.equal(sum.up, 0);
    assert.equal(sum.down, 1);
    assert.equal(sum.unknown, 1);
    assert.equal(sum.openAlerts, 1);
    assert.equal(sum.criticalAlerts, 1);
    assert.equal(sum.lastCheckedAt, "2026-12-10T00:00:00.000Z");

    const audits = (db.prepare(`SELECT * FROM ops_audit WHERE team_id='local'`).all() as any[]);
    assert.equal(audits.length, 1);
    assert.equal(audits[0].action, "server.create");
  } finally {
    db.close();
  }
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec tsx --test --test-name-pattern "运维存储" scripts/test-devflow.ts`
Expected: FAIL，`Cannot find module '../lib/modules/ops/store'`。

- [ ] **Step 3: 实现 `lib/modules/ops/store.ts`**

```ts
// lib/modules/ops/store.ts
// SqliteOpsStore：运维四张表的 SQLite 实现，只读写 servers/server_checks/alerts/ops_audit，
// 永不 SELECT flow / verification 表。
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { DevflowError } from "../../devflow/types";
import {
  AlertStatus,
  AlertType,
  AlertSeverity,
  CheckResult,
  CheckStatus,
  CreateServerInput,
  OpsStore,
  OpsSummary,
  PatchServerInput,
  Server,
  ServerAlert,
  ServerAlertWithName,
  ServerCheck,
  SystemClock,
} from "../../core/ports";
import { DEFAULT_TIMEOUT_MS } from "./constants";

const SERVER_SELECT = `
  SELECT s.*,
    (SELECT c.status FROM server_checks c WHERE c.server_id = s.id ORDER BY c.checked_at DESC LIMIT 1) AS last_status,
    (SELECT c.latency_ms FROM server_checks c WHERE c.server_id = s.id ORDER BY c.checked_at DESC LIMIT 1) AS last_latency_ms,
    (SELECT c.checked_at FROM server_checks c WHERE c.server_id = s.id ORDER BY c.checked_at DESC LIMIT 1) AS last_checked_at
  FROM servers s
`;

export class SqliteOpsStore implements OpsStore {
  constructor(private readonly db: DatabaseSync) {}

  listServers(teamId: string): Server[] {
    const rows = this.db
      .prepare(`${SERVER_SELECT} WHERE s.team_id = ? ORDER BY s.created_at ASC`)
      .all(teamId) as any[];
    return rows.map(mapServer);
  }

  /** 仅供调度器启动时使用：列出全部服务器（不按团队过滤）。 */
  listAllServers(): Server[] {
    const rows = this.db.prepare(`${SERVER_SELECT} ORDER BY s.created_at ASC`).all() as any[];
    return rows.map(mapServer);
  }

  getServer(teamId: string, id: string): Server | null {
    const row = this.db
      .prepare(`${SERVER_SELECT} WHERE s.team_id = ? AND s.id = ?`)
      .get(teamId, id) as any;
    return row ? mapServer(row) : null;
  }

  createServer(input: CreateServerInput): Server {
    const id = randomUUID();
    const now = SystemClock.nowIso();
    this.db
      .prepare(`
        INSERT INTO servers
          (id, team_id, name, base_url, health_path, environment, tags, enabled,
           interval_sec, timeout_ms, expected_status, latency_warn_ms, created_by, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(
        id,
        input.teamId,
        input.name,
        input.baseUrl,
        input.healthPath ?? "/",
        input.environment ?? null,
        JSON.stringify(input.tags ?? []),
        (input.enabled ?? true) ? 1 : 0,
        Math.trunc(input.intervalSec ?? 60),
        Math.trunc(input.timeoutMs ?? DEFAULT_TIMEOUT_MS),
        Math.trunc(input.expectedStatus ?? 200),
        input.latencyWarnMs ?? null,
        input.createdBy ?? "me",
        now,
        now,
      );
    return this.getServer(input.teamId, id)!;
  }

  updateServer(teamId: string, id: string, patch: PatchServerInput): Server {
    if (!this.getServer(teamId, id)) throw new DevflowError("服务器不存在", 404, "SERVER_NOT_FOUND");
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (patch.name !== undefined) { sets.push("name = ?"); vals.push(patch.name); }
    if (patch.baseUrl !== undefined) { sets.push("base_url = ?"); vals.push(patch.baseUrl); }
    if (patch.healthPath !== undefined) { sets.push("health_path = ?"); vals.push(patch.healthPath); }
    if (patch.environment !== undefined) { sets.push("environment = ?"); vals.push(patch.environment ?? null); }
    if (patch.tags !== undefined) { sets.push("tags = ?"); vals.push(JSON.stringify(patch.tags)); }
    if (patch.enabled !== undefined) { sets.push("enabled = ?"); vals.push(patch.enabled ? 1 : 0); }
    if (patch.intervalSec !== undefined) { sets.push("interval_sec = ?"); vals.push(Math.trunc(patch.intervalSec)); }
    if (patch.timeoutMs !== undefined) { sets.push("timeout_ms = ?"); vals.push(Math.trunc(patch.timeoutMs)); }
    if (patch.expectedStatus !== undefined) { sets.push("expected_status = ?"); vals.push(Math.trunc(patch.expectedStatus)); }
    if (patch.latencyWarnMs !== undefined) { sets.push("latency_warn_ms = ?"); vals.push(patch.latencyWarnMs); }
    if (!sets.length) return this.getServer(teamId, id)!;
    sets.push("updated_at = ?");
    vals.push(SystemClock.nowIso(), teamId, id);
    this.db
      .prepare(`UPDATE servers SET ${sets.join(", ")} WHERE team_id = ? AND id = ?`)
      .run(...vals);
    return this.getServer(teamId, id)!;
  }

  deleteServer(teamId: string, id: string): void {
    this.db.prepare(`DELETE FROM servers WHERE team_id = ? AND id = ?`).run(teamId, id);
  }

  insertCheck(serverId: string, r: CheckResult, checkedAt: string): ServerCheck {
    const id = randomUUID();
    this.db
      .prepare(`
        INSERT INTO server_checks (id, server_id, status, http_status, latency_ms, error, checked_at)
        VALUES (?,?,?,?,?,?,?)`)
      .run(id, serverId, r.status, r.httpStatus, r.latencyMs, r.error ?? null, checkedAt);
    return { id, serverId, status: r.status, httpStatus: r.httpStatus, latencyMs: r.latencyMs, error: r.error, checkedAt };
  }

  listChecks(serverId: string, offset: number, limit: number): { checks: ServerCheck[]; total: number } {
    const total = Number(
      (this.db.prepare(`SELECT COUNT(*) AS n FROM server_checks WHERE server_id = ?`).get(serverId) as any).n,
    );
    const rows = this.db
      .prepare(`SELECT * FROM server_checks WHERE server_id = ? ORDER BY checked_at DESC LIMIT ? OFFSET ?`)
      .all(serverId, limit, offset) as any[];
    return { checks: rows.map(mapCheck), total };
  }

  lastNChecks(serverId: string, n: number): ServerCheck[] {
    const rows = this.db
      .prepare(`SELECT * FROM server_checks WHERE server_id = ? ORDER BY checked_at DESC LIMIT ?`)
      .all(serverId, n) as any[];
    return rows.map(mapCheck);
  }

  getOpenAlert(serverId: string, type: AlertType): ServerAlert | null {
    const row = this.db
      .prepare(`SELECT * FROM alerts WHERE server_id = ? AND type = ? AND status IN ('open','ack') ORDER BY opened_at DESC LIMIT 1`)
      .get(serverId, type) as any;
    return row ? mapAlert(row) : null;
  }

  openAlert(serverId: string, type: AlertType, severity: AlertSeverity, message: string, now: string): ServerAlert {
    const id = randomUUID();
    this.db
      .prepare(`INSERT INTO alerts (id, server_id, type, severity, status, message, opened_at) VALUES (?,?,?,?,?,?,?)`)
      .run(id, serverId, type, severity, "open", message, now);
    return this.getAlertById(id)!;
  }

  escalateAlert(id: string, severity: AlertSeverity): void {
    this.db.prepare(`UPDATE alerts SET severity = ? WHERE id = ?`).run(severity, id);
  }

  updateAlertMessage(id: string, message: string): void {
    this.db.prepare(`UPDATE alerts SET message = ? WHERE id = ?`).run(message, id);
  }

  resolveAlert(id: string, now: string): void {
    this.db.prepare(`UPDATE alerts SET status = 'resolved', resolved_at = ? WHERE id = ?`).run(now, id);
  }

  ackAlert(id: string, by: string, now: string): ServerAlert | null {
    const res = this.db
      .prepare(`UPDATE alerts SET status = 'ack', acked_at = ?, ack_by = ? WHERE id = ? AND status = 'open'`)
      .run(now, by, id);
    if (Number(res.changes) === 0) return null;
    return this.getAlertById(id);
  }

  listAlerts(teamId: string, filter?: { status?: AlertStatus; serverId?: string }): ServerAlertWithName[] {
    let sql = `SELECT a.*, s.name AS server_name FROM alerts a JOIN servers s ON s.id = a.server_id WHERE s.team_id = ?`;
    const args: unknown[] = [teamId];
    if (filter?.status) { sql += ` AND a.status = ?`; args.push(filter.status); }
    if (filter?.serverId) { sql += ` AND a.server_id = ?`; args.push(filter.serverId); }
    sql += ` ORDER BY a.opened_at DESC`;
    const rows = this.db.prepare(sql).all(...args) as any[];
    return rows.map((r) => ({ ...mapAlert(r), serverName: String(r.server_name) }));
  }

  getAlert(teamId: string, id: string): ServerAlert | null {
    const row = this.db
      .prepare(`SELECT a.* FROM alerts a JOIN servers s ON s.id = a.server_id WHERE a.id = ? AND s.team_id = ?`)
      .get(id, teamId) as any;
    return row ? mapAlert(row) : null;
  }

  audit(teamId: string, actor: string, action: string, targetType: string | null, targetId: string | null, detail?: string): void {
    this.db
      .prepare(`
        INSERT INTO ops_audit (id, team_id, actor, action, target_type, target_id, detail, created_at)
        VALUES (?,?,?,?,?,?,?,?)`)
      .run(randomUUID(), teamId, actor, action, targetType, targetId, detail ?? null, SystemClock.nowIso());
  }

  runRetention(keepChecks: number, alertTtlDays: number): void {
    const serverIds = (this.db.prepare(`SELECT DISTINCT server_id FROM server_checks`).all() as any[])
      .map((r) => String(r.server_id));
    const del = this.db.prepare(`
      DELETE FROM server_checks
      WHERE server_id = ? AND id NOT IN (
        SELECT id FROM server_checks WHERE server_id = ? ORDER BY checked_at DESC LIMIT ?
      )`);
    for (const sid of serverIds) del.run(sid, sid, keepChecks);
    const cutoff = new Date(Date.now() - alertTtlDays * 86400000).toISOString();
    this.db.prepare(`DELETE FROM alerts WHERE status = 'resolved' AND resolved_at < ?`).run(cutoff);
  }

  summary(teamId: string): OpsSummary {
    const servers = this.listServers(teamId);
    let up = 0;
    let down = 0;
    let unknown = 0;
    for (const s of servers) {
      if (s.lastStatus === "up") up++;
      else if (s.lastStatus === "down" || s.lastStatus === "timeout") down++;
      else unknown++;
    }
    const openAlerts = Number(
      (this.db.prepare(`
        SELECT COUNT(*) AS n FROM alerts a JOIN servers s ON s.id = a.server_id
        WHERE s.team_id = ? AND a.status IN ('open','ack')`).get(teamId) as any).n,
    );
    const criticalAlerts = Number(
      (this.db.prepare(`
        SELECT COUNT(*) AS n FROM alerts a JOIN servers s ON s.id = a.server_id
        WHERE s.team_id = ? AND a.severity = 'critical' AND a.status IN ('open','ack')`).get(teamId) as any).n,
    );
    const lastCheckedAt =
      (this.db.prepare(`
        SELECT MAX(c.checked_at) AS m FROM server_checks c JOIN servers s ON s.id = c.server_id
        WHERE s.team_id = ?`).get(teamId) as any).m ?? null;
    return { total: servers.length, up, down, unknown, openAlerts, criticalAlerts, lastCheckedAt };
  }

  private getAlertById(id: string): ServerAlert | null {
    const row = this.db.prepare(`SELECT * FROM alerts WHERE id = ?`).get(id) as any;
    return row ? mapAlert(row) : null;
  }
}

function mapServer(r: any): Server {
  return {
    id: String(r.id),
    teamId: String(r.team_id),
    name: String(r.name),
    baseUrl: String(r.base_url),
    healthPath: String(r.health_path),
    environment: r.environment ?? undefined,
    tags: parseJsonArray(r.tags),
    enabled: !!r.enabled,
    intervalSec: Number(r.interval_sec),
    timeoutMs: Number(r.timeout_ms),
    expectedStatus: Number(r.expected_status),
    latencyWarnMs: r.latency_warn_ms == null ? null : Number(r.latency_warn_ms),
    createdBy: String(r.created_by),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    lastStatus: (r.last_status ?? null) as CheckStatus | null,
    lastLatencyMs: r.last_latency_ms == null ? null : Number(r.last_latency_ms),
    lastCheckedAt: r.last_checked_at ?? null,
  };
}

function mapCheck(r: any): ServerCheck {
  return {
    id: String(r.id),
    serverId: String(r.server_id),
    status: String(r.status) as CheckStatus,
    httpStatus: r.http_status == null ? null : Number(r.http_status),
    latencyMs: r.latency_ms == null ? null : Number(r.latency_ms),
    error: r.error ?? undefined,
    checkedAt: String(r.checked_at),
  };
}

function mapAlert(r: any): ServerAlert {
  return {
    id: String(r.id),
    serverId: String(r.server_id),
    type: String(r.type) as AlertType,
    severity: String(r.severity) as AlertSeverity,
    status: String(r.status) as AlertStatus,
    message: String(r.message),
    openedAt: String(r.opened_at),
    ackedAt: r.acked_at ?? undefined,
    resolvedAt: r.resolved_at ?? undefined,
    ackBy: r.ack_by ?? undefined,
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
```

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm exec tsx --test --test-name-pattern "运维存储" scripts/test-devflow.ts`
Expected: 4 tests PASS。

- [ ] **Step 5: 类型检查**

Run: `pnpm typecheck`
Expected: 无错误。

---

### Task 4: 告警求值器（状态机）

**Files:**
- Create: `lib/modules/ops/alerts.ts`
- Test: `scripts/test-devflow.ts`

- [ ] **Step 1: 写失败测试**

在 `scripts/test-devflow.ts` import 区追加：

```ts
import { countConsecutiveFails, evaluateAlerts } from "../lib/modules/ops/alerts";
```

在文件末尾追加测试：

```ts
test("运维告警：连续 3 次失败开启 down 告警，恢复后自动 resolved", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const s = store.createServer({ teamId: "local", name: "x", baseUrl: "http://127.0.0.1:1" });
    const now = "2026-12-10T00:00:00.000Z";
    const fail = { status: "down" as const, httpStatus: null, latencyMs: null, error: "连接拒绝" };

    store.insertCheck(s.id, fail, now);
    assert.deepEqual(evaluateAlerts(store, s, store.listChecks(s.id, 0, 1).checks[0], now), []);
    store.insertCheck(s.id, fail, now);
    assert.deepEqual(evaluateAlerts(store, s, store.listChecks(s.id, 0, 1).checks[0], now), []);
    store.insertCheck(s.id, fail, now);
    const opened = evaluateAlerts(store, s, store.listChecks(s.id, 0, 1).checks[0], now);
    assert.equal(opened.length, 1);
    assert.equal(opened[0].type, "down");
    assert.equal(opened[0].severity, "warning");
    assert.equal(store.getOpenAlert(s.id, "down")!.status, "open");

    // 恢复：一次 up 自动 resolved
    store.insertCheck(s.id, { status: "up", httpStatus: 200, latencyMs: 5 }, now);
    const resolved = evaluateAlerts(store, s, store.listChecks(s.id, 0, 1).checks[0], now);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].status, "resolved");
    assert.equal(store.getOpenAlert(s.id, "down"), null);
  } finally {
    db.close();
  }
});

test("运维告警：10 次失败升 critical（同一条告警原地升级）", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const s = store.createServer({ teamId: "local", name: "x", baseUrl: "http://127.0.0.1:1" });
    const now = "2026-12-10T00:00:00.000Z";
    const fail = { status: "down" as const, httpStatus: null, latencyMs: null, error: "x" };
    let last: any;
    for (let i = 0; i < 10; i++) {
      store.insertCheck(s.id, fail, now);
      last = store.listChecks(s.id, 0, 1).checks[0];
      evaluateAlerts(store, s, last, now);
    }
    assert.equal(countConsecutiveFails(store, s.id), 10);
    const alert = store.getOpenAlert(s.id, "down")!;
    assert.equal(alert.severity, "critical");
    // 同一条：未新开
    assert.equal(store.listAlerts("local", { serverId: s.id }).length, 1);
  } finally {
    db.close();
  }
});

test("运维告警：延迟阈值开启 latency 告警，回落自动 resolved", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const s = store.createServer({ teamId: "local", name: "x", baseUrl: "http://127.0.0.1:1", latencyWarnMs: 1000 });
    const now = "2026-12-10T00:00:00.000Z";

    store.insertCheck(s.id, { status: "up", httpStatus: 200, latencyMs: 1200 }, now);
    const opened = evaluateAlerts(store, s, store.listChecks(s.id, 0, 1).checks[0], now);
    assert.equal(opened.length, 1);
    assert.equal(opened[0].type, "latency");
    assert.equal(opened[0].severity, "warning");
    assert.equal(store.getOpenAlert(s.id, "latency")!.status, "open");

    // 延迟回落自动 resolved
    store.insertCheck(s.id, { status: "up", httpStatus: 200, latencyMs: 50 }, now);
    const resolved = evaluateAlerts(store, s, store.listChecks(s.id, 0, 1).checks[0], now);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].status, "resolved");
    assert.equal(store.getOpenAlert(s.id, "latency"), null);
  } finally {
    db.close();
  }
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec tsx --test --test-name-pattern "运维告警" scripts/test-devflow.ts`
Expected: FAIL，`Cannot find module '../lib/modules/ops/alerts'`。

- [ ] **Step 3: 实现 `lib/modules/ops/alerts.ts`**

```ts
// lib/modules/ops/alerts.ts
// 告警状态机：连续失败计数、开 down 告警、升 critical、恢复自动 resolved、延迟阈值。
// 纯函数式（只依赖 OpsStore 端口），每次检查入库后由 service 调用。
import { OpsStore, Server, ServerAlert, ServerCheck } from "../../core/ports";
import { FAILS_TO_CRITICAL, FAILS_TO_OPEN } from "./constants";

/** 从库推导：最近若干条检查里「从最新往前连续非 up」的条数（重启安全）。 */
export function countConsecutiveFails(store: OpsStore, serverId: string): number {
  const recent = store.lastNChecks(serverId, FAILS_TO_CRITICAL);
  let n = 0;
  for (const c of recent) {
    if (c.status === "up") break;
    n += 1;
  }
  return n;
}

/** 每次检查入库后求值；返回「本次新开 / 升级 / 自动恢复」的告警（供 API 响应）。 */
export function evaluateAlerts(
  store: OpsStore,
  server: Server,
  check: ServerCheck,
  now: string,
): ServerAlert[] {
  const changed: ServerAlert[] = [];

  if (check.status === "up") {
    const downAlert = store.getOpenAlert(server.id, "down");
    if (downAlert) {
      store.resolveAlert(downAlert.id, now);
      changed.push({ ...downAlert, status: "resolved", resolvedAt: now });
    }
    if (server.latencyWarnMs != null && check.latencyMs != null) {
      const lat = store.getOpenAlert(server.id, "latency");
      if (check.latencyMs > server.latencyWarnMs) {
        if (!lat) {
          const opened = store.openAlert(
            server.id,
            "latency",
            "warning",
            `延迟 ${check.latencyMs}ms > ${server.latencyWarnMs}ms`,
            now,
          );
          changed.push(opened);
        } else {
          store.updateAlertMessage(lat.id, `延迟 ${check.latencyMs}ms > ${server.latencyWarnMs}ms`);
        }
      } else if (lat) {
        store.resolveAlert(lat.id, now);
        changed.push({ ...lat, status: "resolved", resolvedAt: now });
      }
    }
    return changed;
  }

  // down / timeout
  const fails = countConsecutiveFails(store, server.id);
  const downAlert = store.getOpenAlert(server.id, "down");
  if (!downAlert) {
    if (fails >= FAILS_TO_OPEN) {
      const opened = store.openAlert(
        server.id,
        "down",
        "warning",
        `连续 ${FAILS_TO_OPEN} 次失败（最近：${check.error ?? "检查失败"}）`,
        now,
      );
      changed.push(opened);
    }
  } else if (fails >= FAILS_TO_CRITICAL && downAlert.severity !== "critical") {
    store.escalateAlert(downAlert.id, "critical");
    changed.push({ ...downAlert, severity: "critical" });
  }
  return changed;
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm exec tsx --test --test-name-pattern "运维告警" scripts/test-devflow.ts`
Expected: 3 tests PASS。

- [ ] **Step 5: 类型检查**

Run: `pnpm typecheck`
Expected: 无错误。

---

### Task 5: Ops 服务 + 调度器

**Files:**
- Create: `lib/modules/ops/scheduler.ts`
- Create: `lib/modules/ops/service.ts`
- Modify: `lib/devflow/runtime.ts:51-59`（`resetRuntime()`）
- Test: `scripts/test-devflow.ts`

- [ ] **Step 1: 写失败测试**

在 `scripts/test-devflow.ts` import 区追加：

```ts
import { OpsScheduler, getOpsScheduler, resetOpsScheduler, SchedulerPort } from "../lib/modules/ops/scheduler";
import { OpsService, getOpsService, resetOpsService, actorName } from "../lib/modules/ops/service";
import { HttpServerChecker } from "../lib/modules/ops/checker";
import type { CheckResult, ServerChecker, Server } from "../lib/core/ports";
```

在 `scripts/test-devflow.ts` 的 `tempEnv()` 函数之后追加辅助：

```ts
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

class FakeChecker implements ServerChecker {
  calls = 0;
  pending: { resolve: (r: CheckResult) => void }[] = [];
  check(): Promise<CheckResult> {
    this.calls += 1;
    const d = deferred<CheckResult>();
    this.pending.push(d);
    return d.promise;
  }
}
```

在文件末尾追加测试：

```ts
test("运维服务：创建校验（NAME/URL/INTERVAL/TIMEOUT/STATUS/重名）与审计", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const svc = new OpsService({ store, checker: new HttpServerChecker(), clock: SystemClock, scheduler: new OpsScheduler() });
    assert.throws(() => svc.createServer({ teamId: "local", name: "", baseUrl: "http://x" }), (e: any) => e.code === "NAME_REQUIRED");
    assert.throws(() => svc.createServer({ teamId: "local", name: "a", baseUrl: "ftp://x" }), (e: any) => e.code === "INVALID_URL");
    assert.throws(() => svc.createServer({ teamId: "local", name: "a", baseUrl: "http://x", intervalSec: 5 }), (e: any) => e.code === "INVALID_INTERVAL");
    assert.throws(() => svc.createServer({ teamId: "local", name: "a", baseUrl: "http://x", timeoutMs: 10 }), (e: any) => e.code === "INVALID_TIMEOUT");
    assert.throws(() => svc.createServer({ teamId: "local", name: "a", baseUrl: "http://x", expectedStatus: 99 }), (e: any) => e.code === "INVALID_STATUS");

    const created = svc.createServer({ teamId: "local", name: "a", baseUrl: "http://127.0.0.1:1" });
    assert.equal(created.name, "a");
    assert.throws(() => svc.createServer({ teamId: "local", name: "a", baseUrl: "http://127.0.0.1:2" }), (e: any) => e.code === "SERVER_NAME_EXISTS");
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM ops_audit`).get() as any).n, 1);
  } finally {
    db.close();
  }
});

test("运维服务：手动检查在途 409，定时检查在途跳过（不重叠）", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const sched = new OpsScheduler();
    const checker = new FakeChecker();
    const svc = new OpsService({ store, checker, clock: SystemClock, scheduler: sched });
    const server = store.createServer({ teamId: "local", name: "s1", baseUrl: "http://127.0.0.1:1" });

    const manual = svc.checkNow("local", server.id, "me"); // 不 await，让其在途
    await new Promise((r) => setTimeout(r, 10));
    // 定时路径：同服务器在途 → 跳过（返回 null）
    assert.equal(await svc.runCheckServer(server), null);
    // 手动路径：在途 → 409
    await assert.rejects(() => svc.checkNow("local", server.id, "me"), (e: any) => e.code === "CHECK_IN_FLIGHT");

    // 释放第一个检查
    checker.pending[0].resolve({ status: "up", httpStatus: 200, latencyMs: 1 });
    const done = await manual;
    assert.equal(done.check.status, "up");
    assert.equal(done.alerts.length, 0);
  } finally {
    db.close();
  }
});

test("运维调度器：reschedule/stopServer 生命周期、单例与重置", () => {
  resetOpsScheduler();
  const s1 = getOpsScheduler();
  assert.equal(getOpsScheduler(), s1); // globalThis 单例
  const server: Server = {
    id: "x", teamId: "local", name: "x", baseUrl: "http://127.0.0.1:1", healthPath: "/",
    tags: [], enabled: true, intervalSec: 15, timeoutMs: 5000, expectedStatus: 200,
    latencyWarnMs: null, createdBy: "me", createdAt: "t", updatedAt: "t",
    lastStatus: null, lastLatencyMs: null, lastCheckedAt: null,
  };
  s1.reschedule(server);
  assert.equal(s1.pendingCount, 1);
  s1.stopServer("x");
  assert.equal(s1.pendingCount, 0);
  s1.reschedule({ ...server, enabled: false });
  assert.equal(s1.pendingCount, 0); // disabled 不起定时器
  s1.reschedule({ ...server, intervalSec: 1 });
  assert.equal(s1.pendingCount, 1); // 1 秒被钳制到 15 秒，但仍起一个定时器
  resetOpsScheduler();
  assert.notEqual(getOpsScheduler(), s1);
  resetOpsScheduler();
});

test("运维服务：ack/resolve 状态机（非 open 不可 ack）", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const svc = new OpsService({ store, checker: new HttpServerChecker(), clock: SystemClock, scheduler: new OpsScheduler() });
    const s = store.createServer({ teamId: "local", name: "x", baseUrl: "http://127.0.0.1:1" });
    const a = store.openAlert(s.id, "down", "warning", "m", "2026-12-10T00:00:00.000Z");
    assert.equal(svc.ackAlert("local", a.id, "me").status, "ack");
    assert.throws(() => svc.ackAlert("local", a.id, "me"), (e: any) => e.code === "ALERT_NOT_OPEN");
    assert.equal(svc.resolveAlert("local", a.id, "me").status, "resolved");
    assert.throws(() => svc.resolveAlert("local", a.id, "me"), (e: any) => e.code === "ALERT_NOT_OPEN");
    assert.equal(actorName({ username: "local" }), "me");
    assert.equal(actorName({ username: "alice" }), "alice");
  } finally {
    db.close();
  }
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec tsx --test --test-name-pattern "运维服务|运维调度器" scripts/test-devflow.ts`
Expected: FAIL，`Cannot find module '../lib/modules/ops/scheduler'`。

- [ ] **Step 3: 实现 `lib/modules/ops/scheduler.ts`**

```ts
// lib/modules/ops/scheduler.ts
// 进程内调度器：每服务器一个 timer（interval 钳制 >=15s，首次触发加抖动），
// 不重叠（in-flight 集合），globalThis 单例规避 Next dev 热更新重复实例。
import { Server } from "../../core/ports";
import { MIN_INTERVAL_SEC, RETENTION_EVERY_MS } from "./constants";

/** service 依赖的调度器端口（便于测试注入）。 */
export interface SchedulerPort {
  start(servers: Server[]): void;
  stop(): void;
  reschedule(server: Server): void;
  stopServer(serverId: string): void;
  /** 尝试占用某服务器检查权；已被占用返回 false。 */
  tryAcquire(serverId: string): boolean;
  release(serverId: string): void;
}

export const noopScheduler: SchedulerPort = {
  start() {}, stop() {}, reschedule() {}, stopServer() {},
  tryAcquire() { return true; }, release() {},
};

export class OpsScheduler implements SchedulerPort {
  /** 由组装层注入：执行一次检查（内部自行处理 in-flight 跳过/409）。 */
  runCheck: (server: Server) => Promise<void> = async () => {};
  /** 由组装层注入：保留清理。 */
  runRetention: () => void = () => {};

  private timers = new Map<string, ReturnType<typeof setInterval>>();
  private retentionTimer: ReturnType<typeof setInterval> | null = null;
  private inFlight = new Set<string>();

  get pendingCount(): number {
    return this.timers.size;
  }

  /** 启动：为所有已启用服务器起定时器 + 起保留清理定时器；重复 start 先 stop。 */
  start(servers: Server[]): void {
    this.stop();
    for (const s of servers) this.reschedule(s);
    this.retentionTimer = setInterval(() => this.runRetention(), RETENTION_EVERY_MS);
    this.retentionTimer.unref?.();
  }

  stop(): void {
    for (const t of this.timers.values()) clearInterval(t);
    this.timers.clear();
    if (this.retentionTimer) {
      clearInterval(this.retentionTimer);
      this.retentionTimer = null;
    }
  }

  /** 每服务器一个 timer：先清旧；enabled=false 时移除；首次触发加抖动。 */
  reschedule(server: Server): void {
    this.stopServer(server.id);
    if (!server.enabled) return;
    const intervalSec = Math.max(MIN_INTERVAL_SEC, Math.trunc(server.intervalSec) || MIN_INTERVAL_SEC);
    const intervalMs = intervalSec * 1000;
    const jitterMs = Math.floor(Math.random() * intervalMs);
    const first = setTimeout(() => {
      this.timers.delete(server.id);
      void this.tick(server);
      const iv = setInterval(() => void this.tick(server), intervalMs);
      this.timers.set(server.id, iv);
    }, jitterMs);
    first.unref?.();
    this.timers.set(server.id, first);
  }

  stopServer(serverId: string): void {
    const t = this.timers.get(serverId);
    if (t) {
      clearInterval(t);
      clearTimeout(t);
      this.timers.delete(serverId);
    }
  }

  tryAcquire(serverId: string): boolean {
    if (this.inFlight.has(serverId)) return false;
    this.inFlight.add(serverId);
    return true;
  }

  release(serverId: string): void {
    this.inFlight.delete(serverId);
  }

  private async tick(server: Server): Promise<void> {
    await this.runCheck(server); // 跳过/409 逻辑在 service.runCheckServer 内统一处理
  }
}

declare global {
  // eslint-disable-next-line no-var
  var __devflowOpsScheduler: OpsScheduler | undefined;
}

/** 幂等返回进程内单例（规避 Next dev 热更新重复实例）。 */
export function getOpsScheduler(): OpsScheduler {
  if (!globalThis.__devflowOpsScheduler) {
    globalThis.__devflowOpsScheduler = new OpsScheduler();
  }
  return globalThis.__devflowOpsScheduler;
}

export function resetOpsScheduler(): void {
  globalThis.__devflowOpsScheduler?.stop();
  globalThis.__devflowOpsScheduler = undefined;
}
```

- [ ] **Step 4: 实现 `lib/modules/ops/service.ts`**

```ts
// lib/modules/ops/service.ts
// OpsService：参数校验 → store/checker → 触发调度器 reschedule → 审计；
// 手动与定时检查共用 runCheckServer（in-flight 由 scheduler 的 tryAcquire/release 共享）。
import { resolveDbPath, resolveWorkspaceRoot } from "../../devflow/config";
import { getDevflowConfig, getRepository } from "../../devflow/runtime";
import { DevflowError } from "../../devflow/types";
import {
  AlertStatus,
  Clock,
  CreateServerInput,
  OpsStore,
  OpsSummary,
  PatchServerInput,
  Server,
  ServerAlert,
  ServerCheck,
  ServerChecker,
  SystemClock,
} from "../../core/ports";
import { evaluateAlerts } from "./alerts";
import { HttpServerChecker, parseBaseUrl } from "./checker";
import { ALERT_TTL_DAYS, KEEP_CHECKS, MIN_INTERVAL_SEC } from "./constants";
import { getOpsScheduler, noopScheduler, SchedulerPort } from "./scheduler";
import { SqliteOpsStore } from "./store";

export interface OpsServiceDeps {
  store: OpsStore;
  checker: ServerChecker;
  clock: Clock;
  scheduler?: SchedulerPort;
}

/** P2 开时记用户名，否则（auth-off 合成身份 username='local'）记 'me'。 */
export function actorName(user: { username: string }): string {
  return user.username === "local" ? "me" : user.username;
}

export class OpsService {
  constructor(private readonly deps: OpsServiceDeps) {}

  private get scheduler(): SchedulerPort {
    return this.deps.scheduler ?? noopScheduler;
  }

  listServers(teamId: string): Server[] {
    return this.deps.store.listServers(teamId);
  }

  getServerDetail(teamId: string, id: string): { server: Server; latestCheck: ServerCheck | null; openAlerts: ServerAlert[] } {
    const server = this.deps.store.getServer(teamId, id);
    if (!server) throw new DevflowError("服务器不存在", 404, "SERVER_NOT_FOUND");
    const page = this.deps.store.listChecks(id, 0, 1);
    const openAlerts = this.deps.store.listAlerts(teamId, { serverId: id }).filter((a) => a.status !== "resolved");
    return { server, latestCheck: page.checks[0] ?? null, openAlerts };
  }

  createServer(input: CreateServerInput): Server {
    const name = String(input.name ?? "").trim();
    if (!name) throw new DevflowError("服务器名称不能为空", 400, "NAME_REQUIRED");
    parseBaseUrl(input.baseUrl); // 400 INVALID_URL
    this.validateInterval(input.intervalSec);
    this.validateTimeout(input.timeoutMs);
    this.validateStatus(input.expectedStatus);
    if (this.deps.store.listServers(input.teamId).some((s) => s.name === name)) {
      throw new DevflowError("同团队下已存在同名服务器", 409, "SERVER_NAME_EXISTS");
    }
    const server = this.deps.store.createServer({ ...input, name });
    this.deps.store.audit(input.teamId, input.createdBy ?? "me", "server.create", "server", server.id, name);
    this.scheduler.reschedule(server);
    return server;
  }

  updateServer(teamId: string, id: string, patch: PatchServerInput): Server {
    const existing = this.deps.store.getServer(teamId, id);
    if (!existing) throw new DevflowError("服务器不存在", 404, "SERVER_NOT_FOUND");
    if (patch.name != null && !String(patch.name).trim()) throw new DevflowError("服务器名称不能为空", 400, "NAME_REQUIRED");
    if (patch.baseUrl != null) parseBaseUrl(patch.baseUrl);
    if (patch.intervalSec != null) this.validateInterval(patch.intervalSec);
    if (patch.timeoutMs != null) this.validateTimeout(patch.timeoutMs);
    if (patch.expectedStatus != null) this.validateStatus(patch.expectedStatus);
    if (patch.name != null) {
      const name = String(patch.name).trim();
      if (this.deps.store.listServers(teamId).some((s) => s.name === name && s.id !== id)) {
        throw new DevflowError("同团队下已存在同名服务器", 409, "SERVER_NAME_EXISTS");
      }
    }
    const server = this.deps.store.updateServer(teamId, id, patch);
    this.deps.store.audit(teamId, "me", "server.update", "server", id, JSON.stringify(patch));
    this.scheduler.reschedule(server);
    return server;
  }

  deleteServer(teamId: string, id: string): void {
    const existing = this.deps.store.getServer(teamId, id);
    if (!existing) throw new DevflowError("服务器不存在", 404, "SERVER_NOT_FOUND");
    this.scheduler.stopServer(id);
    this.deps.store.deleteServer(teamId, id);
    this.deps.store.audit(teamId, "me", "server.delete", "server", id, existing.name);
  }

  async checkNow(teamId: string, id: string, actor: string): Promise<{ check: ServerCheck; alerts: ServerAlert[] }> {
    const server = this.deps.store.getServer(teamId, id);
    if (!server) throw new DevflowError("服务器不存在", 404, "SERVER_NOT_FOUND");
    if (!server.enabled) throw new DevflowError("服务器已停用", 409, "SERVER_DISABLED");
    return (await this.runCheckServer(server, { manual: true, actor }))!;
  }

  /** 定时与手动共用：同一服务器不重叠；定时在途时跳过（null），手动在途时 409。 */
  async runCheckServer(
    server: Server,
    opts?: { manual?: boolean; actor?: string },
  ): Promise<{ check: ServerCheck; alerts: ServerAlert[] } | null> {
    if (!this.scheduler.tryAcquire(server.id)) {
      if (opts?.manual) throw new DevflowError("该服务器正在检查中", 409, "CHECK_IN_FLIGHT");
      return null;
    }
    try {
      const result = await this.deps.checker.check(server);
      const now = this.deps.clock.nowIso();
      const check = this.deps.store.insertCheck(server.id, result, now);
      const alerts = evaluateAlerts(this.deps.store, server, check, now);
      if (opts?.manual) {
        this.deps.store.audit(
          server.teamId,
          opts.actor ?? "me",
          "server.check",
          "server",
          server.id,
          `${check.status}${check.latencyMs != null ? ` ${check.latencyMs}ms` : ""}`,
        );
      }
      return { check, alerts };
    } finally {
      this.scheduler.release(server.id);
    }
  }

  listChecks(teamId: string, serverId: string, offset: number, limit: number): { checks: ServerCheck[]; total: number } {
    if (!this.deps.store.getServer(teamId, serverId)) throw new DevflowError("服务器不存在", 404, "SERVER_NOT_FOUND");
    return this.deps.store.listChecks(serverId, offset, limit);
  }

  listAlerts(teamId: string, filter?: { status?: AlertStatus; serverId?: string }) {
    return this.deps.store.listAlerts(teamId, filter);
  }

  ackAlert(teamId: string, id: string, by: string): ServerAlert {
    const alert = this.deps.store.getAlert(teamId, id);
    if (!alert) throw new DevflowError("告警不存在", 404, "ALERT_NOT_FOUND");
    const updated = this.deps.store.ackAlert(id, by, this.deps.clock.nowIso());
    if (!updated) throw new DevflowError("仅未确认的告警可确认", 409, "ALERT_NOT_OPEN");
    this.deps.store.audit(teamId, by, "alert.ack", "alert", id);
    return updated;
  }

  resolveAlert(teamId: string, id: string, by: string): ServerAlert {
    const alert = this.deps.store.getAlert(teamId, id);
    if (!alert) throw new DevflowError("告警不存在", 404, "ALERT_NOT_FOUND");
    if (alert.status === "resolved") throw new DevflowError("告警已恢复", 409, "ALERT_NOT_OPEN");
    this.deps.store.resolveAlert(id, this.deps.clock.nowIso());
    this.deps.store.audit(teamId, by, "alert.resolve", "alert", id);
    return this.deps.store.getAlert(teamId, id)!;
  }

  summary(teamId: string): OpsSummary {
    return this.deps.store.summary(teamId);
  }

  private validateInterval(v?: number): void {
    if (v == null) return;
    if (!Number.isInteger(v) || v < MIN_INTERVAL_SEC) {
      throw new DevflowError(`检查间隔不能小于 ${MIN_INTERVAL_SEC} 秒`, 400, "INVALID_INTERVAL");
    }
  }

  private validateTimeout(v?: number): void {
    if (v == null) return;
    if (!Number.isInteger(v) || v < 100 || v > 60000) {
      throw new DevflowError("超时必须在 100-60000 毫秒之间", 400, "INVALID_TIMEOUT");
    }
  }

  private validateStatus(v?: number): void {
    if (v == null) return;
    if (!Number.isInteger(v) || v < 100 || v > 599) {
      throw new DevflowError("预期状态码必须在 100-599 之间", 400, "INVALID_STATUS");
    }
  }
}

// ===== 组装（composition root）：进程内单例，随数据库/工作区路径失效重建 =====

let svc: OpsService | null = null;
let svcKey = "";

/** 清空进程内单例缓存；由 runtime.resetRuntime() 在关闭数据库前调用。 */
export function resetOpsService(): void {
  svc = null;
  svcKey = "";
}

export async function getOpsService(): Promise<OpsService> {
  const cfg = await getDevflowConfig();
  const key = `${resolveDbPath(cfg)}|${resolveWorkspaceRoot(cfg)}`;
  if (!svc || key !== svcKey) {
    const repo = await getRepository();
    const store = new SqliteOpsStore(repo.database);
    const scheduler = getOpsScheduler();
    svc = new OpsService({ store, checker: new HttpServerChecker(), clock: SystemClock, scheduler });
    scheduler.runCheck = async (server) => { await svc!.runCheckServer(server); };
    scheduler.runRetention = () => store.runRetention(KEEP_CHECKS, ALERT_TTL_DAYS);
    scheduler.start(store.listAllServers());
    svcKey = key;
  }
  return svc;
}
```

- [ ] **Step 5: 接线 `lib/devflow/runtime.ts`**

顶部 import 区（`import { resetVerificationService } from "../modules/verification/service";` 之后）追加：

```ts
import { resetOpsService } from "../modules/ops/service";
import { resetOpsScheduler } from "../modules/ops/scheduler";
```

把 `resetRuntime()` 的：

```ts
export function resetRuntime(): void {
  // 先清掉验证服务单例：它包装了下面要关闭的同一个 DatabaseSync，避免残留已关闭连接的陈旧服务
  resetVerificationService();
  repo?.close();
```

改为：

```ts
export function resetRuntime(): void {
  // 先清掉验证服务单例：它包装了下面要关闭的同一个 DatabaseSync，避免残留已关闭连接的陈旧服务
  resetVerificationService();
  // 先停调度器（其回调闭包引用旧 service/store），再清 service 单例，最后关数据库
  resetOpsScheduler();
  resetOpsService();
  repo?.close();
```

- [ ] **Step 6: 运行测试确认通过**

Run: `pnpm exec tsx --test --test-name-pattern "运维服务|运维调度器" scripts/test-devflow.ts`
Expected: 4 tests PASS。

- [ ] **Step 7: 全量测试 + 类型检查**

Run: `pnpm test`
Expected: 全绿（既有 42 项 + 新增约 17 项）。

Run: `pnpm typecheck`
Expected: 无错误。

---

### Task 6: API 路由（8 个 Route Handler）

**Files:**
- Create: `app/api/servers/route.ts`
- Create: `app/api/servers/[serverId]/route.ts`
- Create: `app/api/servers/[serverId]/check/route.ts`
- Create: `app/api/servers/[serverId]/checks/route.ts`
- Create: `app/api/alerts/route.ts`
- Create: `app/api/alerts/[alertId]/ack/route.ts`
- Create: `app/api/alerts/[alertId]/resolve/route.ts`
- Create: `app/api/ops/summary/route.ts`

> 说明：路由是薄层，写操作走 `requireRole("owner")`、读操作走 `requireUser()`（均来自 P2 `@/lib/modules/identity/guards`，`DEVFLOW_AUTH=off` 时返回合成身份 `role="owner"`，全部放行）。本任务以 `pnpm typecheck` + `pnpm build` 为通过判据，端到端行为由 Task 8 冒烟覆盖。

- [ ] **Step 1: `app/api/servers/route.ts`（GET 清单 + POST 创建）**

```ts
// GET /api/servers — 当前团队服务器清单
// POST /api/servers — 创建服务器（owner）
import { errorResponse, readJson } from "@/lib/devflow/http";
import { requireRole, requireUser } from "@/lib/modules/identity/guards";
import { actorName, getOpsService } from "@/lib/modules/ops/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await requireUser();
    const service = await getOpsService();
    return Response.json({ servers: service.listServers(user.teamId) });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: Request) {
  try {
    const user = await requireRole("owner");
    const body = await readJson<any>(req);
    const service = await getOpsService();
    const server = service.createServer({
      teamId: user.teamId,
      name: body.name,
      baseUrl: body.baseUrl,
      healthPath: body.healthPath,
      environment: body.environment,
      tags: body.tags,
      enabled: body.enabled,
      intervalSec: body.intervalSec,
      timeoutMs: body.timeoutMs,
      expectedStatus: body.expectedStatus,
      latencyWarnMs: body.latencyWarnMs,
      createdBy: actorName(user),
    });
    return Response.json({ server }, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
```

- [ ] **Step 2: `app/api/servers/[serverId]/route.ts`（GET 详情 / PATCH / DELETE）**

```ts
// GET    /api/servers/[serverId] — 详情 + 最近检查 + 未恢复告警
// PATCH  /api/servers/[serverId] — 部分更新（owner）
// DELETE /api/servers/[serverId] — 删除（级联删检查/告警，owner）
import { errorResponse, readJson } from "@/lib/devflow/http";
import { requireRole, requireUser } from "@/lib/modules/identity/guards";
import { getOpsService } from "@/lib/modules/ops/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ serverId: string }> },
) {
  try {
    const { serverId } = await params;
    const user = await requireUser();
    const service = await getOpsService();
    return Response.json(service.getServerDetail(user.teamId, serverId));
  } catch (e) {
    return errorResponse(e);
  }
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ serverId: string }> },
) {
  try {
    const { serverId } = await params;
    const user = await requireRole("owner");
    const body = await readJson<any>(req);
    const service = await getOpsService();
    const server = service.updateServer(user.teamId, serverId, {
      name: body.name,
      baseUrl: body.baseUrl,
      healthPath: body.healthPath,
      environment: body.environment,
      tags: body.tags,
      enabled: body.enabled,
      intervalSec: body.intervalSec,
      timeoutMs: body.timeoutMs,
      expectedStatus: body.expectedStatus,
      latencyWarnMs: body.latencyWarnMs,
    });
    return Response.json({ server });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ serverId: string }> },
) {
  try {
    const { serverId } = await params;
    const user = await requireRole("owner");
    const service = await getOpsService();
    service.deleteServer(user.teamId, serverId);
    return Response.json({ deleted: true });
  } catch (e) {
    return errorResponse(e);
  }
}
```

- [ ] **Step 3: `app/api/servers/[serverId]/check/route.ts`（POST 立即检查）**

```ts
// POST /api/servers/[serverId]/check — 立即检查（owner）；在途 409、停用 409
import { errorResponse } from "@/lib/devflow/http";
import { requireRole } from "@/lib/modules/identity/guards";
import { actorName, getOpsService } from "@/lib/modules/ops/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ serverId: string }> },
) {
  try {
    const { serverId } = await params;
    const user = await requireRole("owner");
    const service = await getOpsService();
    return Response.json(await service.checkNow(user.teamId, serverId, actorName(user)));
  } catch (e) {
    return errorResponse(e);
  }
}
```

- [ ] **Step 4: `app/api/servers/[serverId]/checks/route.ts`（GET 历史分页）**

```ts
// GET /api/servers/[serverId]/checks?offset=0&limit=50 — 检查历史（按 checked_at 倒序，limit<=200）
import { errorResponse } from "@/lib/devflow/http";
import { requireUser } from "@/lib/modules/identity/guards";
import { getOpsService } from "@/lib/modules/ops/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ serverId: string }> },
) {
  try {
    const { serverId } = await params;
    const user = await requireUser();
    const url = new URL(req.url);
    const offset = clampInt(url.searchParams.get("offset"), 0);
    const limit = clampInt(url.searchParams.get("limit"), 50, 1, 200);
    const service = await getOpsService();
    const page = service.listChecks(user.teamId, serverId, offset, limit);
    return Response.json({ checks: page.checks, total: page.total, offset, limit });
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

- [ ] **Step 5: `app/api/alerts/route.ts`（GET 告警列表）**

```ts
// GET /api/alerts?status=&serverId= — 当前团队告警（status 缺省不过滤）
import { errorResponse } from "@/lib/devflow/http";
import { requireUser } from "@/lib/modules/identity/guards";
import { getOpsService } from "@/lib/modules/ops/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const user = await requireUser();
    const url = new URL(req.url);
    const status = url.searchParams.get("status") ?? undefined;
    const serverId = url.searchParams.get("serverId") ?? undefined;
    const service = await getOpsService();
    const filter: { status?: "open" | "ack" | "resolved"; serverId?: string } = {};
    if (status) filter.status = status as "open" | "ack" | "resolved";
    if (serverId) filter.serverId = serverId;
    return Response.json({ alerts: service.listAlerts(user.teamId, filter) });
  } catch (e) {
    return errorResponse(e);
  }
}
```

- [ ] **Step 6: `app/api/alerts/[alertId]/ack/route.ts`（POST 确认）**

```ts
// POST /api/alerts/[alertId]/ack — 仅 status='open' 可 ack（owner）；否则 409 ALERT_NOT_OPEN
import { errorResponse, readJson } from "@/lib/devflow/http";
import { requireRole } from "@/lib/modules/identity/guards";
import { actorName, getOpsService } from "@/lib/modules/ops/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ alertId: string }> },
) {
  try {
    const { alertId } = await params;
    const user = await requireRole("owner");
    const body = await readJson<{ by?: string }>(req);
    const service = await getOpsService();
    const alert = service.ackAlert(user.teamId, alertId, body.by ?? actorName(user));
    return Response.json({ alert });
  } catch (e) {
    return errorResponse(e);
  }
}
```

- [ ] **Step 7: `app/api/alerts/[alertId]/resolve/route.ts`（POST 恢复）**

```ts
// POST /api/alerts/[alertId]/resolve — 仅 open|ack 可 resolve（owner）；否则 409 ALERT_NOT_OPEN
import { errorResponse } from "@/lib/devflow/http";
import { requireRole } from "@/lib/modules/identity/guards";
import { actorName, getOpsService } from "@/lib/modules/ops/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ alertId: string }> },
) {
  try {
    const { alertId } = await params;
    const user = await requireRole("owner");
    const service = await getOpsService();
    const alert = service.resolveAlert(user.teamId, alertId, actorName(user));
    return Response.json({ alert });
  } catch (e) {
    return errorResponse(e);
  }
}
```

- [ ] **Step 8: `app/api/ops/summary/route.ts`（GET 摘要）**

```ts
// GET /api/ops/summary — 仪表摘要（总数/正常/异常/未知/未处理告警/严重告警/最近检查）
import { errorResponse } from "@/lib/devflow/http";
import { requireUser } from "@/lib/modules/identity/guards";
import { getOpsService } from "@/lib/modules/ops/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await requireUser();
    const service = await getOpsService();
    return Response.json(service.summary(user.teamId));
  } catch (e) {
    return errorResponse(e);
  }
}
```

- [ ] **Step 9: 类型检查与构建**

Run: `pnpm typecheck`
Expected: 无错误。

Run: `pnpm build`
Expected: 构建成功。

---

### Task 7: UI——导航「运维」、`/ops` 列表、`/ops/[serverId]` 详情、样式

**Files:**
- Modify: `app/components/AppShell.tsx:19-24`（`NAV`）
- Create: `app/ops/page.tsx`
- Create: `app/ops/[serverId]/page.tsx`
- Modify: `app/globals.css`（末尾追加）

- [ ] **Step 1: `AppShell.tsx` 增加导航项**

把：

```ts
const NAV = [
  { href: "/", label: "总览" },
  { href: "/board", label: "看板" },
  { href: "/templates", label: "模板库" },
  { href: "/settings", label: "设置" },
];
```

改为：

```ts
const NAV = [
  { href: "/", label: "总览" },
  { href: "/board", label: "看板" },
  { href: "/templates", label: "模板库" },
  { href: "/ops", label: "运维" },
  { href: "/settings", label: "设置" },
];
```

- [ ] **Step 2: 新建 `app/ops/page.tsx`**

```tsx
"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AppShell, PageHeader } from "@/app/components/AppShell";
import { EmptyState, formatTime } from "@/app/components/ui";

type OpsServer = {
  id: string;
  name: string;
  baseUrl: string;
  healthPath: string;
  environment?: string;
  tags: string[];
  enabled: boolean;
  intervalSec: number;
  timeoutMs: number;
  expectedStatus: number;
  latencyWarnMs: number | null;
  lastStatus: string | null;
  lastLatencyMs: number | null;
  lastCheckedAt: string | null;
};

type Summary = {
  total: number;
  up: number;
  down: number;
  unknown: number;
  openAlerts: number;
  criticalAlerts: number;
  lastCheckedAt: string | null;
};

const DEFAULT_FORM = {
  name: "",
  baseUrl: "",
  healthPath: "/",
  environment: "",
  tags: "",
  intervalSec: 60,
  timeoutMs: 5000,
  expectedStatus: 200,
  latencyWarnMs: "",
};

function ServerStatusBadge({ status }: { status: string | null }) {
  const tone = status === "up" ? "ok" : status === "down" || status === "timeout" ? "alert" : "muted";
  const label = status === "up" ? "正常" : status === "down" ? "异常" : status === "timeout" ? "超时" : "未知";
  return (
    <span className={`status-badge tone-${tone}`}>
      <span className="status-dot" aria-hidden="true" />
      {label}
    </span>
  );
}

export default function OpsPage() {
  const [servers, setServers] = useState<OpsServer[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [editing, setEditing] = useState<OpsServer | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [form, setForm] = useState(DEFAULT_FORM);

  const load = useCallback(async () => {
    try {
      const [s, m] = await Promise.all([fetch("/api/servers"), fetch("/api/ops/summary")]);
      const sd = await s.json();
      const md = await m.json();
      if (s.ok) setServers(Array.isArray(sd.servers) ? sd.servers : []);
      if (m.ok) setSummary(md);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [load]);

  function openCreate() {
    setEditing(null);
    setForm(DEFAULT_FORM);
    setShowForm(true);
    setError("");
  }

  function openEdit(s: OpsServer) {
    setEditing(s);
    setForm({
      name: s.name,
      baseUrl: s.baseUrl,
      healthPath: s.healthPath,
      environment: s.environment ?? "",
      tags: s.tags.join(","),
      intervalSec: s.intervalSec,
      timeoutMs: s.timeoutMs,
      expectedStatus: s.expectedStatus,
      latencyWarnMs: s.latencyWarnMs == null ? "" : String(s.latencyWarnMs),
    });
    setShowForm(true);
    setError("");
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const payload = {
      name: form.name.trim(),
      baseUrl: form.baseUrl.trim(),
      healthPath: form.healthPath.trim() || "/",
      environment: form.environment.trim() || undefined,
      tags: form.tags.split(",").map((t) => t.trim()).filter(Boolean),
      intervalSec: Number(form.intervalSec),
      timeoutMs: Number(form.timeoutMs),
      expectedStatus: Number(form.expectedStatus),
      latencyWarnMs: form.latencyWarnMs.trim() === "" ? null : Number(form.latencyWarnMs),
    };
    try {
      const res = await fetch(editing ? `/api/servers/${editing.id}` : "/api/servers", {
        method: editing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "保存失败");
      setShowForm(false);
      load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function checkNow(id: string) {
    try {
      const res = await fetch(`/api/servers/${id}/check`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "检查失败");
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function remove(id: string) {
    if (!confirm("确认删除该服务器？其检查历史与告警将一并删除。")) return;
    try {
      const res = await fetch(`/api/servers/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const d = await res.json();
        throw new Error(d.error ?? "删除失败");
      }
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <AppShell>
      <PageHeader
        kicker="运维"
        title="服务器健康"
        description="纳管 HTTP(S) 服务器，周期性探活，按规则开/解告警。"
        actions={
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            添加服务器
          </button>
        }
      />

      {summary ? (
        <section className="stat-ledger">
          <div>
            <span className="stat-number">{summary.total}</span>
            <span className="stat-label">纳管服务器</span>
          </div>
          <div>
            <span className="stat-number">{summary.up}</span>
            <span className="stat-label">正常</span>
          </div>
          <div>
            <span className="stat-number">{summary.down}</span>
            <span className="stat-label">异常</span>
          </div>
          <div>
            <span className="stat-number">{summary.openAlerts}</span>
            <span className="stat-label">未处理告警</span>
          </div>
        </section>
      ) : null}

      {error ? <p className="form-error banner">{error}</p> : null}

      {showForm ? (
        <section className="panel ops-form">
          <div className="panel-head">
            <div>
              <p className="panel-title">{editing ? "编辑服务器" : "添加服务器"}</p>
              <p className="panel-note">地址仅支持 http/https，不带凭据</p>
            </div>
          </div>
          <form onSubmit={submit}>
            <div className="form-grid">
              <label className="field">
                <span>名称</span>
                <input aria-label="服务器名称" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
              </label>
              <label className="field">
                <span>地址（http/https）</span>
                <input aria-label="服务器地址" value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} placeholder="http://127.0.0.1:8080" required />
              </label>
              <label className="field">
                <span>健康路径</span>
                <input aria-label="健康路径" value={form.healthPath} onChange={(e) => setForm({ ...form, healthPath: e.target.value })} />
              </label>
              <label className="field">
                <span>环境</span>
                <input aria-label="环境" value={form.environment} onChange={(e) => setForm({ ...form, environment: e.target.value })} placeholder="dev|staging|prod" />
              </label>
              <label className="field">
                <span>标签（逗号分隔）</span>
                <input aria-label="标签" value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} />
              </label>
              <label className="field">
                <span>检查间隔（秒，≥15）</span>
                <input aria-label="检查间隔" type="number" min={15} value={form.intervalSec} onChange={(e) => setForm({ ...form, intervalSec: Number(e.target.value) })} />
              </label>
              <label className="field">
                <span>超时（毫秒）</span>
                <input aria-label="超时" type="number" value={form.timeoutMs} onChange={(e) => setForm({ ...form, timeoutMs: Number(e.target.value) })} />
              </label>
              <label className="field">
                <span>预期状态码</span>
                <input aria-label="预期状态码" type="number" value={form.expectedStatus} onChange={(e) => setForm({ ...form, expectedStatus: Number(e.target.value) })} />
              </label>
              <label className="field">
                <span>延迟告警阈值（毫秒，可空）</span>
                <input aria-label="延迟告警阈值" type="number" value={form.latencyWarnMs} onChange={(e) => setForm({ ...form, latencyWarnMs: e.target.value })} />
              </label>
            </div>
            <div className="ops-form-actions">
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                {busy ? "保存中…" : "保存"}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowForm(false)}>
                取消
              </button>
            </div>
          </form>
        </section>
      ) : null}

      <section className="panel">
        <div className="panel-head">
          <div>
            <p className="panel-title">服务器清单</p>
            <p className="panel-note">状态来自最近一次检查</p>
          </div>
        </div>
        {servers.length === 0 ? (
          <EmptyState title="还没有纳管服务器">
            <p>点右上角「添加服务器」，把需要探活的 HTTP 服务纳管进来。</p>
          </EmptyState>
        ) : (
          <div className="ledger">
            <div className="ops-row ops-head">
              <span>服务器</span>
              <span>地址</span>
              <span>环境</span>
              <span>状态</span>
              <span>延迟 / 检查</span>
              <span />
            </div>
            {servers.map((s) => (
              <div key={s.id} className="ops-row">
                <Link href={`/ops/${s.id}`} className="ledger-title">
                  {s.name}
                  {s.tags.length ? <span className="queue-meta"> {s.tags.join(" ")}</span> : null}
                </Link>
                <span className="ops-cell">{s.baseUrl}{s.healthPath}</span>
                <span className="ops-cell">{s.environment ?? "—"}</span>
                <ServerStatusBadge status={s.lastStatus} />
                <span className="ops-cell">
                  {s.lastLatencyMs != null ? `${s.lastLatencyMs}ms` : "—"}
                  {s.lastCheckedAt ? ` · ${formatTime(s.lastCheckedAt)}` : ""}
                </span>
                <span className="ops-row-actions">
                  <button type="button" className="btn btn-sm" onClick={() => checkNow(s.id)}>立即检查</button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => openEdit(s)}>编辑</button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => remove(s.id)}>删除</button>
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </AppShell>
  );
}
```

- [ ] **Step 3: 新建 `app/ops/[serverId]/page.tsx`**

```tsx
"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { AppShell, PageHeader } from "@/app/components/AppShell";
import { EmptyState, formatDateTime } from "@/app/components/ui";

type ServerDetail = {
  server: {
    id: string; name: string; baseUrl: string; healthPath: string;
    environment?: string; tags: string[]; enabled: boolean;
    intervalSec: number; timeoutMs: number; expectedStatus: number; latencyWarnMs: number | null;
    lastStatus: string | null; lastLatencyMs: number | null; lastCheckedAt: string | null;
  };
  latestCheck: { status: string; httpStatus: number | null; latencyMs: number | null; error?: string; checkedAt: string } | null;
  openAlerts: AlertRow[];
};

type CheckRow = {
  id: string; status: string; httpStatus: number | null; latencyMs: number | null; error?: string; checkedAt: string;
};

type AlertRow = {
  id: string; serverId: string; serverName: string; type: string; severity: string;
  status: string; message: string; openedAt: string; ackedAt?: string; resolvedAt?: string; ackBy?: string;
};

const PAGE = 50;
const CHECK_LABEL: Record<string, string> = { up: "正常", down: "异常", timeout: "超时" };
const ALERT_TYPE_LABEL: Record<string, string> = { down: "宕机", latency: "延迟" };
const ALERT_STATUS_LABEL: Record<string, string> = { open: "未处理", ack: "已确认", resolved: "已恢复" };

function tone(status: string | null): string {
  return status === "up" ? "ok" : status === "down" || status === "timeout" ? "alert" : "muted";
}

export default function OpsServerPage() {
  const { serverId } = useParams<{ serverId: string }>();
  const [detail, setDetail] = useState<ServerDetail | null>(null);
  const [checks, setChecks] = useState<CheckRow[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!serverId) return;
    try {
      const [d, c, a] = await Promise.all([
        fetch(`/api/servers/${serverId}`),
        fetch(`/api/servers/${serverId}/checks?offset=0&limit=${PAGE}`),
        fetch(`/api/alerts?serverId=${serverId}`),
      ]);
      const dd = await d.json();
      const cd = await c.json();
      const ad = await a.json();
      if (!d.ok) throw new Error(dd.error ?? "加载失败");
      setDetail({ server: dd.server, latestCheck: dd.latestCheck, openAlerts: ad.alerts ?? [] });
      setChecks(cd.checks ?? []);
      setTotal(cd.total ?? 0);
      setOffset(0);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [serverId]);

  useEffect(() => {
    load();
  }, [load]);

  async function loadMore() {
    const next = offset + PAGE;
    try {
      const res = await fetch(`/api/servers/${serverId}/checks?offset=${next}&limit=${PAGE}`);
      const data = await res.json();
      setChecks((prev) => [...prev, ...(data.checks ?? [])]);
      setOffset(next);
      setTotal(data.total ?? total);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function alertAction(id: string, action: "ack" | "resolve") {
    try {
      const res = await fetch(`/api/alerts/${id}/${action}`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "操作失败");
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  if (!detail) {
    return (
      <AppShell>
        <PageHeader kicker="运维" title={error || "加载中…"} />
        <p className="panel-note view-loading">{error ? "" : "加载中…"}</p>
      </AppShell>
    );
  }

  const s = detail.server;

  return (
    <AppShell>
      <PageHeader
        kicker="运维"
        title={s.name}
        description={s.baseUrl + s.healthPath}
        actions={<Link href="/ops" className="btn btn-ghost">返回清单</Link>}
      />

      {error ? <p className="form-error banner">{error}</p> : null}

      <div className="ops-grid">
        <section className="panel">
          <div className="panel-head">
            <div>
              <p className="panel-title">当前状态</p>
              <p className="panel-note">最近一次检查</p>
            </div>
            <span className={`status-badge tone-${tone(s.lastStatus)}`}>
              <span className="status-dot" aria-hidden="true" />
              {CHECK_LABEL[s.lastStatus ?? ""] ?? "未知"}
            </span>
          </div>
          <div className="kv-row"><span>地址</span><code>{s.baseUrl}{s.healthPath}</code></div>
          <div className="kv-row"><span>环境</span><span>{s.environment ?? "—"}</span></div>
          <div className="kv-row"><span>标签</span><span>{s.tags.length ? s.tags.join(", ") : "—"}</span></div>
          <div className="kv-row"><span>检查间隔</span><span>{s.intervalSec}s · 超时 {s.timeoutMs}ms</span></div>
          <div className="kv-row"><span>预期状态码</span><span>{s.expectedStatus}</span></div>
          <div className="kv-row"><span>延迟阈值</span><span>{s.latencyWarnMs != null ? `${s.latencyWarnMs}ms` : "不启用"}</span></div>
          <div className="kv-row">
            <span>最近检查</span>
            <span>
              {s.lastCheckedAt ? formatDateTime(s.lastCheckedAt) : "从未检查"}
              {s.lastLatencyMs != null ? ` · ${s.lastLatencyMs}ms` : ""}
            </span>
          </div>
          {detail.latestCheck?.error ? (
            <div className="kv-row"><span>错误</span><code>{detail.latestCheck.error}</code></div>
          ) : null}
        </section>

        <section className="panel">
          <div className="panel-head">
            <div>
              <p className="panel-title">告警</p>
              <p className="panel-note">未处理 / 已恢复</p>
            </div>
          </div>
          {detail.openAlerts.length === 0 ? (
            <EmptyState title="没有告警" />
          ) : (
            <div className="activity-list">
              {detail.openAlerts.map((a) => (
                <div key={a.id} className="activity-row">
                  <span className="activity-time">{formatDateTime(a.openedAt)}</span>
                  <span className="activity-main">
                    <span className={`status-badge tone-${a.severity === "critical" ? "alert" : "wait"}`}>
                      <span className="status-dot" aria-hidden="true" />
                      {ALERT_TYPE_LABEL[a.type] ?? a.type} · {a.severity === "critical" ? "严重" : "警告"}
                    </span>
                    <span className="activity-action">{a.message}</span>
                  </span>
                  <span className="ops-row-actions">
                    <span className="activity-action">{ALERT_STATUS_LABEL[a.status] ?? a.status}</span>
                    {a.status === "open" ? (
                      <button type="button" className="btn btn-sm" onClick={() => alertAction(a.id, "ack")}>ack</button>
                    ) : null}
                    {a.status === "open" || a.status === "ack" ? (
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => alertAction(a.id, "resolve")}>resolve</button>
                    ) : null}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <section className="panel">
        <div className="panel-head">
          <div>
            <p className="panel-title">检查历史</p>
            <p className="panel-note">共 {total} 条，按时间倒序</p>
          </div>
        </div>
        {checks.length === 0 ? (
          <EmptyState title="还没有检查记录">
            <p>点清单页「立即检查」或在配置里启用周期性检查。</p>
          </EmptyState>
        ) : (
          <>
            <div className="run-table">
              <div className="ops-history-row ops-history-head">
                <span>时间</span>
                <span>状态</span>
                <span>HTTP</span>
                <span>延迟</span>
                <span>错误</span>
              </div>
              {checks.map((c) => (
                <div key={c.id} className="ops-history-row">
                  <span className="ops-cell">{formatDateTime(c.checkedAt)}</span>
                  <span className={`status-badge tone-${tone(c.status)}`}>
                    <span className="status-dot" aria-hidden="true" />
                    {CHECK_LABEL[c.status] ?? c.status}
                  </span>
                  <span className="ops-cell">{c.httpStatus ?? "—"}</span>
                  <span className="ops-cell">{c.latencyMs != null ? `${c.latencyMs}ms` : "—"}</span>
                  <span className="ops-cell">{c.error ?? ""}</span>
                </div>
              ))}
            </div>
            {offset + checks.length < total ? (
              <div className="ops-form-actions">
                <button type="button" className="btn btn-ghost btn-sm" onClick={loadMore}>加载更多</button>
              </div>
            ) : null}
          </>
        )}
      </section>
    </AppShell>
  );
}
```

- [ ] **Step 4: `app/globals.css` 末尾追加 `.ops-*` 样式**

在文件末尾追加：

```css
/* ===== ops（运维） ===== */

.ops-row {
  display: grid;
  grid-template-columns: minmax(160px, 1.1fr) minmax(190px, 1.5fr) 90px 110px minmax(140px, 0.8fr) auto;
  align-items: center;
  gap: 12px;
  padding: 11px 4px;
  border-top: 1px solid var(--line);
  font-size: 13px;
}

.ops-row:not(.ops-head):hover {
  background: rgba(21, 34, 32, 0.03);
}

.ops-head {
  color: var(--muted);
  font-size: 11px;
  font-weight: 600;
  border-top: 0;
}

.ops-row-actions {
  display: flex;
  gap: 6px;
  justify-content: flex-end;
  align-items: center;
}

.ops-cell {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted);
}

.ops-form {
  margin-bottom: 16px;
}

.ops-form-actions {
  display: flex;
  gap: 8px;
  margin-top: 14px;
}

.ops-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(320px, 0.9fr);
  gap: 16px;
  margin-bottom: 16px;
  align-items: start;
}

.ops-history-row {
  display: grid;
  grid-template-columns: 150px 90px 70px 90px minmax(0, 1fr);
  gap: 10px;
  align-items: center;
  padding: 7px 4px;
  border-top: 1px solid var(--line);
  font-size: 12px;
}

.ops-history-head {
  color: var(--muted);
  font-size: 10px;
  font-weight: 600;
  border-top: 0;
}
```

- [ ] **Step 5: 类型检查与构建**

Run: `pnpm typecheck`
Expected: 无错误。

Run: `pnpm build`
Expected: 构建成功。

---

### Task 8: 冒烟 + 全量门禁 + 文档回写

**Files:**
- Create: `scripts/smoke-ops-api.ts`
- Modify: `scripts/ui-check.ts`（追加运维页冒烟）
- Modify: `docs/2026-12/AI 研发流程控制台 产品化/需求记录.md`
- Modify: `docs/2026-12/AI 研发流程控制台 产品化/部署变更清单.md`
- Modify: `docs/superpowers/specs/2026-12-10-p4-ops-health-design.md`

- [ ] **Step 1: 新建 `scripts/smoke-ops-api.ts`**

```ts
// 运维 API 冒烟：起临时 node:http 目标服务 → 建服务器 → 检查 up → 停服务 → 3 次失败开告警 → ack/resolve → 汇总。
// 用法：BASE_URL=http://127.0.0.1:3100 pnpm exec tsx scripts/smoke-ops-api.ts
import { createServer, Server as HttpServer } from "node:http";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3100";

async function api<T = any>(pathname: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${pathname}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`${init?.method ?? "GET"} ${pathname} → ${res.status}: ${text}`);
  return data as T;
}

async function main() {
  // 1) 临时目标服务
  const target: HttpServer = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("ok");
  });
  await new Promise<void>((r) => target.listen(0, "127.0.0.1", r));
  const port = (target.address() as { port: number }).port;
  const targetUrl = `http://127.0.0.1:${port}`;

  // 2) 建服务器
  const created = await api<any>("/api/servers", {
    method: "POST",
    body: JSON.stringify({ name: `ops-smoke-${Date.now()}`, baseUrl: targetUrl, healthPath: "/", intervalSec: 60, timeoutMs: 2000, expectedStatus: 200 }),
  });
  const serverId = created.server.id as string;
  console.log(`创建服务器：${serverId}`);

  // 3) 检查 up
  const up = await api<any>(`/api/servers/${serverId}/check`, { method: "POST" });
  if (up.check.status !== "up") throw new Error(`首次检查应为 up，实得 ${up.check.status}`);
  console.log(`检查 up：latency ${up.check.latencyMs}ms`);

  // 4) 停目标服务 → 3 次失败开 down 告警
  await new Promise<void>((r) => target.close(() => r()));
  for (let i = 0; i < 3; i++) {
    const c = await api<any>(`/api/servers/${serverId}/check`, { method: "POST" });
    console.log(`失败检查 ${i + 1}：${c.check.status}（${c.check.error ?? ""}）`);
  }
  const alerts = await api<any>(`/api/alerts?serverId=${serverId}`);
  const down = alerts.alerts.find((a: any) => a.type === "down");
  if (!down) throw new Error("3 次失败后未开出 down 告警");
  console.log(`down 告警：${down.severity} ${down.status}`);

  // 5) ack → resolve
  const acked = await api<any>(`/api/alerts/${down.id}/ack`, { method: "POST", body: JSON.stringify({ by: "smoke" }) });
  if (acked.alert.status !== "ack") throw new Error("ack 失败");
  const resolved = await api<any>(`/api/alerts/${down.id}/resolve`, { method: "POST" });
  if (resolved.alert.status !== "resolved") throw new Error("resolve 失败");
  console.log("ack/resolve 通过");

  // 6) checks 分页
  const page = await api<any>(`/api/servers/${serverId}/checks?offset=0&limit=2`);
  if (!Array.isArray(page.checks) || page.checks.length !== 2 || page.total < 4) {
    throw new Error(`checks 分页异常：${JSON.stringify(page)}`);
  }
  console.log(`checks 分页：${page.total} 条`);

  // 7) summary
  const sum = await api<any>("/api/ops/summary");
  if (typeof sum.total !== "number" || typeof sum.down !== "number") throw new Error("summary 异常");
  console.log(`summary：${sum.total} 服务器 / ${sum.down} 异常 / ${sum.openAlerts} 未处理告警`);

  // 8) 清理
  await api<any>(`/api/servers/${serverId}`, { method: "DELETE" });
  console.log("\n运维 API 冒烟通过 ✅");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
```

- [ ] **Step 2: `scripts/ui-check.ts` 追加运维页冒烟**

在 `scripts/ui-check.ts` 的 `await shot("settings", `${BASE}/settings`);`（第 38 行）之后追加：

```ts
  // 运维页：导航「运维」、摘要卡、服务器行（无则先经表单创建）、详情页历史与告警区
  await shot("ops", `${BASE}/ops`);
  if ((await page.getByRole("link", { name: "运维" }).count()) === 0) {
    throw new Error("导航缺少「运维」");
  }
  await page.locator(".stat-ledger").waitFor({ timeout: 10000 });
  if ((await page.locator(".ops-row").count()) === 0) {
    await page.getByRole("button", { name: "添加服务器" }).click();
    await page.getByLabel("服务器名称").fill(`ui-check-${Date.now()}`);
    await page.getByLabel("服务器地址").fill("http://127.0.0.1:9");
    await page.getByRole("button", { name: "保存" }).click();
    await page.locator(".ops-row").first().waitFor({ timeout: 10000 });
  }
  await page.locator(".ops-row a").first().click();
  await page.waitForTimeout(1200);
  await page.locator(".kv-row").first().waitFor({ timeout: 10000 });
  await page.screenshot({ path: path.join(OUT, "ops-detail.png") });
  console.log("✓ ops-detail");
```

- [ ] **Step 3: 运行全量门禁**

先启动服务（另开终端）：

Run: `pnpm dev --port 3100`

随后依次：

Run: `pnpm test`
Expected: 全绿（既有 + 新增 ops 用例）。

Run: `pnpm typecheck`
Expected: 无错误。

Run: `pnpm build`
Expected: 构建成功。

Run: `pnpm exec tsx scripts/smoke-ops-api.ts`
Expected: 输出「运维 API 冒烟通过 ✅」。

Run: `pnpm exec tsx scripts/ui-check.ts`
Expected: 输出「UI 冒烟通过」，截图目录含 `ops.png`、`ops-detail.png`。

- [ ] **Step 4: 文档回写——需求记录**

`docs/2026-12/AI 研发流程控制台 产品化/需求记录.md`：

把（第 57 行）：

```markdown
- [ ] P4 第一切片：服务器清单 + HTTP 健康检查 + 历史 + 告警（不做 SSH/部署）
```

改为：

```markdown
- [x] P4 第一切片：服务器清单 + HTTP 健康检查 + 历史 + 告警（不做 SSH/部署）
```

把（第 76 行「其他：未开始」）改为：

```markdown
- P4 服务器清单 + HTTP 健康检查 + 历史 + 告警：✅ 完成（`servers/server_checks/alerts/ops_audit` 四表、`HttpServerChecker`（fetch + AbortController）、`SqliteOpsStore`、告警状态机（3 次开 down / 10 次升 critical / 恢复自动 resolved / 延迟阈值）、`OpsScheduler`（globalThis 单例 + in-flight 不重叠）、8 个 API 路由、`/ops` 与 `/ops/[serverId]` 页面）
- 其他：未开始
```

在「## 时间线」末尾追加：

```markdown
- [2026-12-10] P4 第一切片实现完成：`pnpm test` 全绿、typecheck、build 通过；运维 API 冒烟（建服务器→检查 up→停服务 3 次失败开告警→ack/resolve→summary）通过；UI 冒烟 `/ops`、`/ops/[id]` 无 console/page error。
```

- [ ] **Step 5: 文档回写——部署变更清单**

`docs/2026-12/AI 研发流程控制台 产品化/部署变更清单.md`：

把（第 3 行状态行）改为：

```markdown
> 状态：P1（模块化骨架 + 单机验证 Runner）、P4（服务器清单 + HTTP 健康检查 + 历史 + 告警）已实现（2026-12-10）；团队/在线版、商业化能力仍待定。
```

在「## 数据库变更」末尾追加：

```markdown
- 新增 `servers` / `server_checks` / `alerts` / `ops_audit` 四张表（运维模块），由启动迁移自动建表，纯增量、不改动现有表；`servers` 带 `team_id` 列（auth-off 恒 `local`）；`server_checks`/`alerts` 通过外键 `ON DELETE CASCADE` 随服务器删除。
```

把「## 菜单/权限变更」的「待定（账号、团队、RBAC 引入后补充）。」改为：

```markdown
- 侧边栏新增「运维」入口（`/ops` 列表 + `/ops/[serverId]` 详情）。
- 运维读写经 P2 守卫按团队隔离：读走 `requireUser()`，写（服务器增删改/立即检查/告警 ack/resolve）走 `requireRole("owner")`；`DEVFLOW_AUTH=off` 时恒 `team_id='local'`、合成身份 role=owner 全放行。
```

把「## 定时任务变更」的「待定（监控、备份、清理任务）。」改为：

```markdown
- 进程内调度器 `OpsScheduler`（globalThis 单例）：每服务器一个 `setInterval`（间隔钳制 ≥15s，首次触发加抖动），in-flight 不重叠；每 10 分钟顺带执行保留清理（每服务器只留最近 500 条检查，resolved 告警 30 天回收）。
```

把「## 环境变量 / 配置增量」的「- 无新增环境变量；」改为：

```markdown
- 新增可选环境变量 `OPS_ALLOWED_PORTS`（逗号分隔端口白名单，为空不限），用于收紧探活目标端口。
```

并在「## 代码变更摘要」表格末尾追加：

```markdown
| 运维模块 | `lib/modules/ops/{constants,schema,checker,store,alerts,service,scheduler}.ts`、`lib/core/ports.ts`、`lib/devflow/db.ts`、`lib/devflow/runtime.ts` | ops 四表建表/存储、HTTP 检查器（超时/状态码/DNS/TLS 分类、SSRF 边界）、告警状态机、调度器单例与不重叠、组装层 |
| 运维 API | `app/api/servers/**`、`app/api/alerts/**`、`app/api/ops/summary/route.ts` | 服务器 CRUD、立即检查、历史分页、告警列表/ack/resolve、仪表摘要共 8 个路由 |
| 运维 UI | `app/ops/page.tsx`、`app/ops/[serverId]/page.tsx`、`app/components/AppShell.tsx`、`app/globals.css` | 「运维」导航、服务器清单/增删改、详情历史与告警操作、`.ops-*` 网格 |
| 运维自测 | `scripts/test-devflow.ts`、`scripts/smoke-ops-api.ts`、`scripts/ui-check.ts` | 单元/集成测试（schema/checker/store/alerts/service/scheduler）；运维 API 冒烟（临时 node:http 目标）；UI 冒烟 `/ops`、`/ops/[id]` |
```

- [ ] **Step 6: 文档回写——设计稿状态**

`docs/superpowers/specs/2026-12-10-p4-ops-health-design.md` 第 3 行：

把：

```markdown
> 日期：2026-12-10 ｜ 状态：待评审（仅设计，未实现）
```

改为：

```markdown
> 日期：2026-12-10 ｜ 状态：已实现（实现计划见 `../plans/2026-12-10-p4-ops-health.md`）
```

---

### Task 9: 验收标准与风险

- [ ] **Step 1: 对照验收标准自检（无需改代码）**

逐条确认：

1. `/ops` 显示服务器清单（up/down/unknown 徽标、延迟、最后检查、立即检查），可增删改；`/ops/[id]` 可看配置、检查历史分页与告警 ack/resolve。→ Task 6/7 覆盖。
2. 定时与手动检查均只 GET http(s)，超时/状态码不符/DNS/TLS 分类正确并落库。→ Task 2/3 覆盖（`HttpServerChecker` + `insertCheck`）。
3. 连续 3 次失败开 `down` 告警、10 次升 critical、恢复自动 resolved、延迟阈值开/解、ack/resolve 生效且非法转移 409。→ Task 4/5 覆盖（`evaluateAlerts` + `OpsService.ackAlert/resolveAlert`）。
4. 调度器进程内单例、热更新存活、间隔 ≥15s、不重叠；保留最近 500 条检查；告警 30 天回收。→ Task 5/3 覆盖（`getOpsScheduler` globalThis 单例 + `runRetention`）。
5. 服务器按 team 隔离（P2 开时），本地模式恒 `local`；与需求/仓库无关联。→ Task 3/6 覆盖（store 全部按 `team_id` 过滤；API 用 P2 守卫注入 teamId）。
6. server 增删改、手动检查、告警 ack/resolve 留审计。→ Task 5 覆盖（`store.audit` + `ops_audit`）。
7. `pnpm test`、`pnpm typecheck`、`pnpm build`、API/UI 冒烟全绿。→ Task 8 门禁。

- [ ] **Step 2: 记录风险与限制（无需改代码）**

- **进程内调度器随进程死**：应用停则不再探活；重启后从历史推导连续失败计数继续工作。不提供宕机期间的离线检测（需外部 cron/worker，后续切片）。
- **不是完整监控系统**：无指标/图表、无通知、无 HA、无分布式调度；仅面向本地/小规模自托管。
- **SSRF 局部信任**：允许探活内网/本机是有意设计；防护弱（协议 + 凭据 + 可选端口），不适用于多租户公网场景。
- **fetch 重定向默认跟随**：不做重定向目标二次校验；受信环境下可接受。
- **告警无通知**：当前仅页面可见，Webhook/邮件留后续；`warning→critical` 升级阈值写死常量，后续可配置化。
- **团队隔离依赖 P2**：ops 自身不实现鉴权，只接收 `teamId`；P2 未就绪时（auth-off）恒 `local` 单团队语义。

---

## 完成判据

- `pnpm test` 全绿（既有 42 项 + 新增 ops 用例约 17 项）。
- `pnpm typecheck`、`pnpm build` 通过。
- `pnpm exec tsx scripts/smoke-ops-api.ts` 输出「运维 API 冒烟通过 ✅」。
- `pnpm exec tsx scripts/ui-check.ts` 输出「UI 冒烟通过」，含 `ops.png`、`ops-detail.png`，无 console/page error。
