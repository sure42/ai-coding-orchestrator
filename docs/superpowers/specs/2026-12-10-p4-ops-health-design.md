# P4 第一切片：服务器清单 + HTTP 健康检查 + 历史 + 告警 — 设计

> 日期：2026-12-10 ｜ 状态：已实现（实现计划见 `../plans/2026-12-10-p4-ops-health.md`）
> 所属需求：[AI 研发流程控制台 产品化](../../2026-12/AI%20研发流程控制台%20产品化/需求记录.md)
> 关联设计：[P1 模块化骨架 + 单机验证 Runner](./2026-12-10-p1-modular-runner-design.md)

## 1. 目标 / 非目标

**目标**：本地/自托管单机里纳管一组 HTTP(S) 服务器，周期性探活，落库历史，按规则开/解告警，人在 `/ops` 页面看到整体健康、单机详情并可手动「立即检查」。为「在线开发 + 运维」商业形态打第一个可视化的地基。

**非目标**：SSH、部署/回滚、指标采集（Prometheus）、日志收集、通知（Webhook/邮件/IM）、Postgres、独立 worker、多进程高可用。以上均留后续切片。

**用户看到什么**：
- `/ops`：顶部仪表摘要（总数 / 正常 / 异常 / 未知 / 未处理告警），下方服务器清单（名称、地址、环境、标签、状态徽标、最近延迟、最后检查时间、「立即检查」、编辑/删除），右上「添加服务器」。
- `/ops/[serverId]`：详情（配置 + 当前状态），最近检查历史表（状态 / HTTP 状态码 / 延迟 / 错误 / 时间，offset/limit 分页），告警列表（ack / resolve 按钮）。
- 侧边栏导航新增「运维」项。

## 2. 数据模型（全新增量，`lib/modules/ops/schema.ts` 导出，由 `db.ts` 的 `migrate()` 调用）

```sql
CREATE TABLE IF NOT EXISTS servers (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL DEFAULT 'local',   -- P2 认证开时=团队；关时恒 'local'
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,                  -- 如 http://127.0.0.1:8080
  health_path TEXT NOT NULL DEFAULT '/',
  environment TEXT,                        -- prod|staging|dev（自由文本）
  tags TEXT NOT NULL DEFAULT '[]',         -- JSON 字符串数组
  enabled INTEGER NOT NULL DEFAULT 1,
  interval_sec INTEGER NOT NULL DEFAULT 60,
  timeout_ms INTEGER NOT NULL DEFAULT 5000,
  expected_status INTEGER NOT NULL DEFAULT 200,
  latency_warn_ms INTEGER,                 -- NULL=不启用延迟告警
  created_by TEXT NOT NULL DEFAULT 'me',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_servers_team_name ON servers(team_id, name);
CREATE INDEX IF NOT EXISTS idx_servers_team ON servers(team_id, enabled);

CREATE TABLE IF NOT EXISTS server_checks (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL,
  status TEXT NOT NULL,                    -- up|down|timeout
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
  type TEXT NOT NULL,                      -- down|latency
  severity TEXT NOT NULL DEFAULT 'warning',-- warning|critical
  status TEXT NOT NULL DEFAULT 'open',     -- open|ack|resolved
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
  actor TEXT NOT NULL,                     -- human|system
  action TEXT NOT NULL,                    -- server.create|server.update|server.delete|server.check|alert.ack|alert.resolve
  target_type TEXT,
  target_id TEXT,
  detail TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ops_audit_time ON ops_audit(created_at);
```

说明：`ops` 模块拥有 `servers/server_checks/alerts/ops_audit` 四张表，不读 flow / verification 表；审计不写 flow 的 `audit_log`（它强制 `requirement_id NOT NULL`），用独立 `ops_audit`。迁移纯 `CREATE TABLE IF NOT EXISTS` + 索引，不改任何现有表。

### 2.1 领域类型与存储端口（追加进 `lib/core/ports.ts`）

```ts
export interface Server {
  id: string; teamId: string; name: string; baseUrl: string; healthPath: string;
  environment?: string; tags: string[]; enabled: boolean;
  intervalSec: number; timeoutMs: number; expectedStatus: number; latencyWarnMs: number | null;
  createdBy: string; createdAt: string; updatedAt: string;
  // 联表注入（最新一次检查），无检查时为 null
  lastStatus: CheckStatus | null; lastLatencyMs: number | null; lastCheckedAt: string | null;
}
export interface ServerCheck { id: string; serverId: string; status: CheckStatus; httpStatus: number | null; latencyMs: number | null; error?: string; checkedAt: string }
export type AlertType = "down" | "latency";
export type AlertSeverity = "warning" | "critical";
export type AlertStatus = "open" | "ack" | "resolved";
export interface ServerAlert { id: string; serverId: string; type: AlertType; severity: AlertSeverity; status: AlertStatus; message: string; openedAt: string; ackedAt?: string; resolvedAt?: string; ackBy?: string }

export interface CreateServerInput { teamId: string; name: string; baseUrl: string; healthPath?: string; environment?: string; tags?: string[]; enabled?: boolean; intervalSec?: number; timeoutMs?: number; expectedStatus?: number; latencyWarnMs?: number | null; createdBy?: string }
export interface PatchServerInput { name?: string; baseUrl?: string; healthPath?: string; environment?: string; tags?: string[]; enabled?: boolean; intervalSec?: number; timeoutMs?: number; expectedStatus?: number; latencyWarnMs?: number | null }

export interface OpsStore {
  listServers(teamId: string): Server[];
  getServer(teamId: string, id: string): Server | null;
  createServer(input: CreateServerInput): Server;
  updateServer(teamId: string, id: string, patch: PatchServerInput): Server;
  deleteServer(teamId: string, id: string): void;
  insertCheck(serverId: string, r: CheckResult, checkedAt: string): ServerCheck;
  listChecks(serverId: string, offset: number, limit: number): { checks: ServerCheck[]; total: number };
  lastNChecks(serverId: string, n: number): ServerCheck[];   // 告警求值用
  getOpenAlert(serverId: string, type: AlertType): ServerAlert | null;
  openAlert(serverId: string, type: AlertType, severity: AlertSeverity, message: string, now: string): ServerAlert;
  escalateAlert(id: string, severity: AlertSeverity): void;
  resolveAlert(id: string, now: string): void;
  ackAlert(id: string, by: string, now: string): ServerAlert | null;
  listAlerts(teamId: string, filter?: { status?: AlertStatus; serverId?: string }): (ServerAlert & { serverName: string })[];
  getAlert(teamId: string, id: string): ServerAlert | null;
  audit(teamId: string, actor: string, action: string, targetType: string | null, targetId: string | null, detail?: string): void;
  runRetention(keepChecks: number, alertTtlDays: number): void;
  summary(teamId: string): { total: number; up: number; down: number; unknown: number; openAlerts: number; criticalAlerts: number; lastCheckedAt: string | null };
}
```

### 2.2 组装（composition root）

`getOpsService()` / `getOpsScheduler()` 仿 `getVerificationService()`：按 `dbPath|workspaceRoot` 做进程内单例缓存，`resetRuntime()` 时清缓存并 `stop()` 调度器。`OpsService` 依赖 `{ store: OpsStore, checker: ServerChecker, clock: Clock }`，只做参数校验、调 store/checker、触发调度器 reschedule；`SqliteOpsStore` 只读写 ops 四张表。

## 3. 检查器（`lib/modules/ops/checker.ts`）

端口（追加进 `lib/core/ports.ts`，仅依赖 node 内置）：

```ts
export type CheckStatus = "up" | "down" | "timeout";
export interface CheckResult { status: CheckStatus; httpStatus: number | null; latencyMs: number | null; error?: string }
export interface ServerChecker { check(s: Server): Promise<CheckResult> }
```

`HttpServerChecker implements ServerChecker`，全程只 `fetch` + `AbortController`：

1. **URL 归一化**：`new URL(server.base_url)`；协议非 `http:`/`https:` → 抛 `DevflowError(400,"INVALID_URL")`；`url.username || url.password`（URL 里带凭据）→ `INVALID_URL`；最终探活地址 `new URL(server.health_path, baseUrl)`。
2. **方法**：`GET`；`redirect: "follow"`（undici 默认上限 20 跳，不再自实现）。
3. **超时**：`AbortController` + `setTimeout(timeout_ms)`；触发即 `{ status:"timeout", httpStatus:null, latencyMs:null, error:"超时" }`，并 `clearTimeout`。
4. **预期状态**：`http_status === expected_status` → `up`；否则 `down`，`error="期望 200 实得 500"`。`latency_ms = round(performance.now() - start)`，`http_status` 均记录。
5. **错误分类**（catch 内）：`AbortError` → timeout；`ENOTFOUND/EAI_AGAIN` → `down`，`error:"DNS 解析失败"`；`CERT_*`/TLS → `down`，`error:"TLS 错误"`；其余 → `down`，`error:e.message`。
6. **SSRF 边界（明示）**：本切片面向受信本机用户，探活内网/本机地址是**预期用途**；防护止于「拒非 http(s)、拒 URL 凭据」；可选端口白名单：环境变量 `OPS_ALLOWED_PORTS`（逗号分隔，如 `80,443,8080`；为空则不限）。不做 IP 黑名单、不做重定向后二次校验。

## 4. 调度器（`lib/modules/ops/scheduler.ts`）

- **进程内单例，经 `globalThis` 存续**：`globalThis.__devflowOpsScheduler`，规避 Next dev 热更新重复实例；`getOpsScheduler()` 幂等返回。
- **每服务器一个 `setInterval`**：`interval_sec` 钳制 `>=15`；首次触发加抖动 `Math.random()*interval_ms`，避免同秒齐发。
- **不重叠**：进程内 `inFlight:Set<serverId>`；触发时若已在途则 `skip` 本次；手动检查与定时检查共用同一路径，在途时手动检查返回 `409 CHECK_IN_FLIGHT`。
- **生命周期**：`resetRuntime()` 时 `stop()`（`clearInterval` 全部 + 置空单例）；新建/更新/启用切换服务器时 `reschedule(serverId)`（先清旧 timer 再按新配置起）。重启后无残留状态（checks 只是历史，无需 `recoverStale`）。
- **保留策略**：每服务器只留最近 **500** 条 `server_checks`（检查入库后 `DELETE ... WHERE server_id=? AND id NOT IN (SELECT id ... ORDER BY checked_at DESC LIMIT 500)`）；`alerts` 删除 `status='resolved' AND resolved_at < now-30天`。清理挂在每 N 次 tick（约 10 分钟一次）顺带执行。

## 5. 告警规则（状态机，`lib/modules/ops/service.ts` 内 evaluator）

常量：`FAILS_TO_OPEN = 3`、`FAILS_TO_CRITICAL = 10`。每次检查入库后按序求值：

1. 计算 `consecutiveFails` = 该服务器最近 `server_checks` 里**从尾部向前连续非 up** 的条数（从库推导，重启安全）。
2. **本次 up**：
   - 存在同服务器 `type='down'` 且 `status ∈ {open, ack}` 的告警 → 自动 `resolved`（`resolved_at=now`）。
   - 若 `latency_warn_ms` 已设且 `latency_ms > latency_warn_ms`：无 open/ack 的 `latency` 告警则开一条 `warning`；已有则不动（message 覆盖为最新「延迟 1200ms > 1000ms」）。
   - 若 `latency_warn_ms` 已设且 `latency_ms <= latency_warn_ms`：open/ack 的 `latency` 告警自动 `resolved`。
3. **本次 down/timeout**：
   - 无 open/ack 的 `down` 告警且 `consecutiveFails >= 3` → 开 `down`（`severity='warning'`，`message="连续 3 次失败（最近：连接拒绝）"`）。
   - 已有 open/ack 的 `down` 告警且 `consecutiveFails >= 10` → 原地 `severity='critical'`（不新开）。
4. **状态机转移**：`open → ack`（人）、`open|ack → resolved`（自动恢复或人手动 resolve）。已 `resolved` 不再变化；同服务器同类型同一时刻最多一条 open/ack 告警，新一轮故障等上一条 resolved 后再开新行。

模块常量（`lib/modules/ops/constants.ts`，本切片写死，后续可入 settings）：

| 常量 | 值 | 含义 |
|---|---|---|
| `MIN_INTERVAL_SEC` | 15 | interval_sec 下限 |
| `FAILS_TO_OPEN` | 3 | 连续失败开 down 告警 |
| `FAILS_TO_CRITICAL` | 10 | 连续失败升 critical |
| `KEEP_CHECKS` | 500 | 每服务器保留检查条数 |
| `ALERT_TTL_DAYS` | 30 | resolved 告警回收 |
| `DEFAULT_TIMEOUT_MS` | 5000 | 缺省超时 |
| `DEFAULT_TEAM` | `'local'` | 本地模式团队 |

## 6. API（Route Handler，沿用 `runtime="nodejs"` + `dynamic="force-dynamic"` + `errorResponse/readJson`；参数经 `await params`）

错误码：`400 BAD_JSON / NAME_REQUIRED / INVALID_URL / INVALID_INTERVAL / INVALID_TIMEOUT / INVALID_STATUS`；`404 SERVER_NOT_FOUND / ALERT_NOT_FOUND`；`409 CHECK_IN_FLIGHT / ALERT_NOT_OPEN / SERVER_DISABLED`；`500 INTERNAL`。

1. `GET /api/servers` → `{ servers:[{ id,name,baseUrl,healthPath,environment,tags,enabled,intervalSec,timeoutMs,expectedStatus,latencyWarnMs,teamId,createdAt,updatedAt,lastStatus,lastLatencyMs,lastCheckedAt }] }`；`lastStatus` 取最新一条 check（无检查=null，UI 显示 unknown）。
2. `POST /api/servers` — body `{ name, baseUrl, healthPath?, environment?, tags?, enabled?, intervalSec?, timeoutMs?, expectedStatus?, latencyWarnMs? }`；校验 name 非空、baseUrl 过 `new URL`（非 http(s)/带凭据 → 400）、`intervalSec>=15`、`100<=timeoutMs<=60000`、`100<=expectedStatus<=599`；同 team 重名 → 409 `SERVER_NAME_EXISTS`；→ `201 { server }`，随后 `reschedule`。
3. `GET /api/servers/[serverId]` → `{ server, latestCheck, openAlerts }`。
4. `PATCH /api/servers/[serverId]` — body 同上可部分；→ `{ server }`；变更后 `reschedule`。
5. `DELETE /api/servers/[serverId]` → `{ deleted:true }`（级联删 checks/alerts）。
6. `POST /api/servers/[serverId]/check` — 立即检查；在途 → 409；`enabled=0` → 409 `SERVER_DISABLED`；→ `{ check, alerts:[本次新开/解开的告警] }`。
7. `GET /api/servers/[serverId]/checks?offset=0&limit=50` — 分页：默认 0/50，`limit<=200`；→ `{ checks:[{ id,status,httpStatus,latencyMs,error,checkedAt }], total, offset, limit }`（按 `checked_at DESC`）。
8. `GET /api/alerts?status=&serverId=` → `{ alerts:[{ id,serverId,serverName,type,severity,status,message,openedAt,ackedAt,resolvedAt,ackBy }] }`；`status` 缺省不过滤。
9. `POST /api/alerts/[alertId]/ack` — body `{ by? }`；仅 `status='open'` 可 ack（否则 409 `ALERT_NOT_OPEN`）→ `{ alert }`。
10. `POST /api/alerts/[alertId]/resolve` — 仅 `open|ack` 可 resolve → `{ alert }`。
11. `GET /api/ops/summary` → `{ total, up, down, unknown, openAlerts, criticalAlerts, lastCheckedAt }`。

所有读接口按当前 team 过滤（见 §8）。审计写入：server.create/update/delete、server.check（手动）、alert.ack/resolve。

示例：

```jsonc
// POST /api/servers
{ "name": "devflow-api", "baseUrl": "http://127.0.0.1:3000", "healthPath": "/api/health",
  "environment": "dev", "tags": ["console"], "intervalSec": 30, "timeoutMs": 3000, "expectedStatus": 200 }

// POST /api/servers/[id]/check → 200
{ "check": { "id": "c1", "serverId": "s1", "status": "up", "httpStatus": 200, "latencyMs": 41, "checkedAt": "2026-12-10T09:00:00.000Z" },
  "alerts": [] }
// 同服务器已 down 两次后再次 check → alerts 携带新开的 down 告警
{ "check": { "status": "down", "httpStatus": null, "latencyMs": null, "error": "连接拒绝" },
  "alerts": [{ "id": "a1", "type": "down", "severity": "warning", "status": "open", "message": "连续 3 次失败（最近：连接拒绝）" }] }
```

## 7. UI

- **导航**：`AppShell.tsx` 的 `NAV` 增 `{ href:"/ops", label:"运维" }`。
- **`/ops` 页**（`app/ops/page.tsx`）：顶部 `stat-ledger` 四格（总数/正常/异常/未处理告警，来自 `/api/ops/summary`）；`panel` 内服务器清单，复用 `queue-row`/`ledger-row` 布局——状态徽标复用 `status-badge`：`tone-ok`(up) / `tone-alert`(down) / `tone-muted`(unknown，从未检查)；延迟与最后检查时间复用 `queue-meta`；每行「立即检查」（`btn-sm`）+「编辑」+「删除」；「添加服务器」弹层（`node-drawer` 式面板或内联 `panel`，表单字段见 §6.2）。
- **`/ops/[serverId]` 页**（`app/ops/[serverId]/page.tsx`）：配置卡（`kv-row`）+ 当前状态徽标 + 最近延迟；检查历史表复用 `run-table/run-row` 或 `ledger-row`，「加载更多」沿用 `offset/limit` 模式；告警列表复用 `activity-row`，`open/ack` 显示「ack」「resolve」按钮。
- **样式**：全部复用现有 token/class（`panel/btn/btn-sm/btn-ghost/status-badge/stat-ledger/queue-row/ledger-row/kv-row/field`），`globals.css` 只新增少量 `.ops-*` 网格（如 `.ops-grid`），不新引入组件库。

## 8. 团队范围与资源归属

- **P2 认证关（本地模式）**：所有读写用 `team_id='local'`（`DEFAULT_TEAM`）；不显示团队概念。
- **P2 认证开**：`getTeamId()` 从会话取当前团队，作为 `team_id` 参数注入 ops 的 store/service；无会话 → 401（复用 P2 中间件）。ops 模块自身不实现鉴权，只接收 `teamId` 参数。
- **与需求/仓库的关系**：本切片**不建立** servers ↔ requirements/repo 关联（不加 `repo_dir`/`project_id` 列）。服务器是独立运维资源；后续「部署流水线」切片再加项目归属。理由：健康检查不依赖任何需求上下文，先做最小闭环。

## 9. 审计

`ops_audit` 表记录：`server.create / server.update / server.delete / server.check（手动，detail=结果状态+延迟）/ alert.ack / alert.resolve`。actor：手动操作记 `human`（P2 开时记用户名，否则 `me`）；定时检查触发的开/解告警不写审计（避免刷屏），只有手动检查与人工 ack/resolve 记。`GET /api/alerts` 详情页可另接 `GET /api/ops/audit?limit=100`（可选，实现时随 §6.8 一起，若超范围则并入 P4 下一片）。

## 10. 测试（精确命名 + 命令）

单元/集成（扩 `scripts/test-devflow.ts`，`pnpm test` = `pnpm exec tsx --test scripts/test-devflow.ts`；用 `node:http` 起临时服务，`listen(0)` 取 ephemeral 端口）：

- `运维：HTTP 检查 up（200 与 latency 记录）`
- `运维：HTTP 检查 down（期望 200 实得 500，记录 http_status）`
- `运维：HTTP 检查超时（timeout_ms=150）→ timeout`
- `运维：非 http(s) 或带凭据 URL 被拒绝（INVALID_URL）`
- `运维：连续 3 次失败开启 down 告警，恢复后自动 resolved`
- `运维：10 次失败升 critical（同一条告警原地升级）`
- `运维：延迟阈值开启 latency 告警，回落自动 resolved`
- `运维：告警 ack / resolve 状态机（非 open 不可 ack）`
- `运维：保留最近 500 条检查（多余被删）`
- `运维：调度器同服务器不重叠（in-flight 跳过）`

API 冒烟（`scripts/smoke-ops-api.ts`，或并入 `smoke-api.ts`）：起一个本地 `node:http` 服务 → `POST /api/servers` → `POST .../check` 得 `up` → `GET .../checks` 分页正确 → 停服务再 `check` 三次断言 `GET /api/alerts` 出现 `down` → `ack` → `resolve` → `GET /api/ops/summary` 计数正确。

UI 冒烟（`scripts/ui-check.ts`）：`/ops` 出现「运维」导航、摘要卡与服务器行；添加服务器表单可提交；`/ops/[id]` 历史表与告警按钮渲染；无 console/page error。

门禁命令：`pnpm test`、`pnpm typecheck`、`pnpm build`、`pnpm exec tsx scripts/smoke-ops-api.ts`、`pnpm exec tsx scripts/ui-check.ts` 全绿。

## 11. 实施拆分（每步应用可运行）

1. **ops 模块骨架 + schema + store**：`lib/modules/ops/{schema,store}.ts`、`db.ts migrate()` 接线、`OpsStore` 端口与 `SqliteOpsStore`；无 UI，`pnpm test` 的表迁移用例先行。
2. **检查器**：`ServerChecker` 端口 + `HttpServerChecker`（URL 归一/超时/分类）；纯函数可独立测试。
3. **调度器 + 告警求值**：`scheduler.ts`（globalThis 单例、抖动、不重叠、reschedule、stop）+ service 的 alert evaluator + 保留清理。
4. **API**：§6 的 11 个路由 + 审计写入 + team 过滤（P2 未就绪时恒 `local`）。
5. **UI 列表**：`/ops` 页 + 摘要卡 + 添加/编辑弹层 + 删除；`AppShell` 导航。
6. **UI 详情**：`/ops/[serverId]` 历史表分页 + 告警 ack/resolve。
7. **测试/冒烟**：§10 全量 + 修复 typecheck/build，跑三套门禁。

## 12. 验收标准

1. `/ops` 显示服务器清单（up/down/unknown、延迟、最后检查、立即检查），可增删改；`/ops/[id]` 可看历史与告警。
2. 定时与手动检查均只 GET http(s)，超时/状态码不符/DNS/TLS 分类正确并落库。
3. 连续 3 次失败开 `down` 告警，10 次升 critical，恢复自动 resolved；延迟阈值告警开/解正确；ack/resolve 生效且非法转移被 409。
4. 调度器进程内单例、热更新存活、间隔 ≥15s、不重叠；保留最近 500 条检查；告警 30 天回收。
5. 服务器按 team 隔离（P2 开时），本地模式恒 `local`；与需求/仓库无关联。
6. server 增删改、手动检查、告警 ack/resolve 留审计。
7. `pnpm test`、`pnpm typecheck`、`pnpm build`、API/UI 冒烟全绿。

## 风险 / 限制

- **进程内调度器随进程死**：应用停则不再探活；重启后从历史推导连续失败计数，继续工作。不提供宕机期间的离线检测（需外部 cron/worker，后续切片）。
- **不是完整监控系统**：无指标/图表、无通知、无 HA、无分布式调度；仅面向本地/小规模自托管。
- **SSRF 局部信任**：允许探活内网/本机是有意设计；防护弱（协议+凭据+可选端口），不适用于多租户公网场景。
- **fetch 重定向默认跟随**：不做重定向目标二次校验；受信环境下可接受。
- **告警无通知**：当前仅页面可见，Webhook/邮件留后续；`warning→critical` 升级阈值写死常量，后续可配置化。
