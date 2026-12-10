# P1 模块化骨架 + 单机验证 Runner — 设计

> 日期：2026-12-10 ｜ 状态：已实现（2026-12-10）
> 所属需求：[AI 研发流程控制台 产品化](../../2026-12/AI%20研发流程控制台%20产品化/需求记录.md)
> 上一稿（功能风格参考）：[节点级输入/输出回放](./2026-12-10-node-io-replay-design.md)

## 1. 目标 / 非目标

**目标**：用户在阶段 5（门禁）/ 阶段 6（人工验证）点「去验证」，运行一条白名单内的验证命令（测试 / 类型检查 / 构建 / 健康检查 / 开发服务），流式看到日志，作业与证据持久化；结果以证据形式挂到对应阶段，但**不自动勾选门禁、不自动通过卡点**，仍由人签字。

**非目标**：远程 Runner、多用户/账号、容器/沙箱、计费、任意 shell、命令编排流水线、自动通过卡点、团队/运维版能力。

## 2. 模块化单体边界

不拆微服务。目标目录（状态：**目标态**，本次只做「最小首次提取」，见 2.3）：

| 模块 | 职责 | 允许依赖 |
|---|---|---|
| `lib/core` | 领域类型、九阶段定义、契约、图派生、`DevflowError`、**端口接口**（2.2） | 仅 node 内置 |
| `lib/modules/flow` | 编排引擎、intent 循环、并行审查、prompt 构建 | core |
| `lib/modules/execution` | `RunnerPort` 的本地实现 `LocalRunner`、run 注册表 | core |
| `lib/modules/verification` | 验证作业领域、`SqliteVerificationStore`（StoragePort 实现）、证据、日志落盘、作业编排 | core、execution、platform（Clock/EventBus） |
| `lib/modules/templates` | 提示词模板与重置 | core |
| `lib/adapters/storage-sqlite` | `db.ts`/`repo.ts`/迁移（flow 的存储实现） | core、modules/verification（仅 schema SQL） |
| `lib/adapters/sse` | 进程内事件总线 `EventBusPort` 实现 | core |
| `lib/platform` | runtime 单例、config 装载、http 助手、锁、`SystemClock` | core |
| `lib/ai` | Claude Code 子进程客户端（保持不动） | 无 |

规则：

1. **模块不读对方的表**：`flow` 拥有 `requirements/stages/artifacts/checkpoints/agent_runs/templates/graph_*/audit_log`；`verification` 拥有 `verification_commands/verification_jobs`。verification 需要需求的 `repoDir/workspaceDir` 时，只经 `flow` 的公开方法（`getRequirement`）读取，**不直接 SELECT** flow 的表；flow 永不 SELECT verification 的表。
2. **API/UI 是薄层**：Route Handler 只做参数解析、调用模块公开函数、错误转 `errorResponse`；组件只发请求与渲染。
3. 模块只依赖端口，不依赖具体适配器；组装发生在 `lib/platform`（composition root）与 `db.ts` 的 `migrate()`（依次调用各模块的建表 SQL）。

### 2.2 端口（`lib/core/ports.ts`，本次新建）

```ts
export interface Clock { nowIso(): string }
export const SystemClock: Clock = { nowIso: () => new Date().toISOString() };

export type DevflowEvent = { type: string; requirementId?: string; [k: string]: unknown };
export interface EventBusPort {
  subscribe(requirementId: string | "global", fn: (e: DevflowEvent) => void): () => void;
  publish(e: DevflowEvent): void;
}

export type RunnerStatus =
  | "queued" | "running" | "succeeded" | "failed" | "cancelled" | "timed_out";

export type RunnerLogEvent =
  | { type: "job_started"; jobId: string; commandKey: string; argv: string[]; cwd: string }
  | { type: "log"; stream: "stdout" | "stderr"; text: string }
  | { type: "truncated"; reason: "size_limit"; limitBytes: number }
  | { type: "job_done"; jobId: string; status: RunnerStatus; exitCode: number | null; durationMs: number };

export interface RunCommand {
  commandKey: string;
  argv: string[];          // argv[0] 必须命中白名单；shell=false
  cwd: string;             // 已校验包含在 repoDir 内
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

// StoragePort：本次只覆盖 verification 的三张表，不抽象整个 Repository。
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

### 2.3 最小首次提取（行为不变）

本次只新建 `lib/core/ports.ts`、`lib/modules/execution/localRunner.ts`、`lib/modules/verification/*`；**不搬动**现有 `lib/devflow/*`。现有 `runRegistry.ts`、`events.ts`、`repo.ts`、`db.ts` 保持原位，通过以下方式作为端口适配器被复用，不产生行为差异：

- `EventBusPort` 的实现在 `lib/adapters/sse` 里薄封装现有 `events.ts`（`subscribe/publish` 原样透传）。
- `RunnerPort` 的中止复用现有 `runRegistry.ts`（`registerRun(jobId)/abortRun(jobId)/unregisterRun`，其键是任意字符串，天然与 AgentRun 解耦）。
- 日志与 20MB 截断复用 `runIO.ts` 的 `RUN_EVENT_MAX_BYTES` 与「截断标记只写一次」语义，但新写一个 `VerificationLog`，不改 `runIO.ts`。

## 3. 数据模型

沿用回放稿 D4：大文本日志落 workspace 文件，SQLite 只存 `log_path`。因此**不设** `verification_job_events` 表，日志行即 `verifications/<jobId>/log.txt`，逐行追加，每行：

```json
{"at":"2026-12-10T11:15:00.000Z","stream":"stdout|stderr|system","text":"..."}
```

超 20MB 停止写入并追加一行 `{"at":"...","stream":"system","text":"[日志已截断: 20971520 bytes]"}`（只写一次）。

### 3.1 建表 SQL（`lib/modules/verification/schema.ts` 导出，由 `db.ts` 的 `migrate()` 调用）

```sql
CREATE TABLE IF NOT EXISTS verification_commands (
  key TEXT NOT NULL,
  project_key TEXT NOT NULL DEFAULT 'default',
  label TEXT NOT NULL,
  argv TEXT NOT NULL,                -- JSON 数组，如 ["pnpm","test"]
  cwd TEXT,                          -- 相对 repoDir；NULL=repoDir 根
  timeout_ms INTEGER NOT NULL DEFAULT 600000,
  env_allowlist TEXT NOT NULL DEFAULT '[]',
  expected_exit_code INTEGER NOT NULL DEFAULT 0,
  gate_key TEXT,                     -- ac|smoke|regression|regressionFinalCode|manualTest|null
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_key, key)
);
CREATE INDEX IF NOT EXISTS idx_vcommands_project ON verification_commands(project_key, enabled);

CREATE TABLE IF NOT EXISTS verification_jobs (
  id TEXT PRIMARY KEY,
  requirement_id TEXT NOT NULL,
  project_key TEXT NOT NULL DEFAULT 'default',
  stage INTEGER NOT NULL,            -- 5 或 6
  command_key TEXT NOT NULL,
  command_label TEXT NOT NULL,
  command_argv TEXT NOT NULL,        -- 运行时快照
  cwd TEXT NOT NULL,                 -- 运行时快照（绝对路径）
  status TEXT NOT NULL DEFAULT 'queued', -- queued|running|succeeded|failed|cancelled|timed_out
  exit_code INTEGER,
  expected_exit_code INTEGER NOT NULL DEFAULT 0,
  timeout_ms INTEGER NOT NULL,
  started_at TEXT,
  ended_at TEXT,
  triggered_by TEXT NOT NULL DEFAULT 'human', -- human|system
  log_path TEXT,                     -- 相对 workspaceDir
  evidence_json TEXT NOT NULL DEFAULT '{}',
  error TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (requirement_id) REFERENCES requirements(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_vjobs_req_stage ON verification_jobs(requirement_id, stage, created_at);
CREATE INDEX IF NOT EXISTS idx_vjobs_status ON verification_jobs(status, started_at);
```

### 3.2 证据

`evidence_json`（运行时写，结束更新）：

```json
{
  "commandKey": "test", "status": "succeeded", "exitCode": 0,
  "expectedExitCode": 0, "durationMs": 1234, "gateKey": "ac",
  "logPath": "verifications/<jobId>/log.txt", "passed": true
}
```

证据「挂到阶段 5/6」= 作业行带有 `stage` 与 `gate_key`，UI 按阶段/门禁项聚合展示；**不写入 `gate_results` 产物、不修改卡点、不自动通过**。人仍须在 CheckpointPanel 勾选门禁并点「通过卡点」。

## 4. Runner 设计

`LocalRunner implements RunnerPort`（`lib/modules/execution/localRunner.ts`）。`run()` 是 async generator，逐事件 `yield`，`return` 结束结果。

```ts
const ALLOWED_BINS = new Set([
  "pnpm", "pnpm.cmd", "npm", "npm.cmd", "npx", "npx.cmd",
  "node", "node.exe", "curl", "curl.exe", "git", "git.exe",
]);
// 始终透传：PATH PATHEXT SystemRoot TEMP TMP HOME USERPROFILE ComSpec
const BASE_ENV = ["PATH", "PATHEXT", "SystemRoot", "TEMP", "TMP", "HOME", "USERPROFILE", "ComSpec"];
```

行为：

1. **白名单**：两层——(a) `commandKey` 必须存在于 `verification_commands` 且 `enabled=1`；(b) `argv[0]`（取 basename，大小写不敏感）必须 ∈ `ALLOWED_BINS`，否则 `DevflowError(400, "BIN_NOT_ALLOWED")`。
2. **shell=false**：`cross-spawn` 的 `spawn(bin, argv.slice(1), { shell: false })`，argv 数组，绝不拼接 shell 字符串。
3. **cwd 收容**：`root = path.resolve(requirement.repoDir)`；`resolved = path.resolve(command.cwd ?? root)`；必须 `resolved === root || resolved.startsWith(root + path.sep)`，否则 `409 CWD_OUTSIDE_REPO`。未绑定 repoDir → `409 REPO_NOT_BOUND`。
4. **env 白名单**：只传 `BASE_ENV ∪ command.envAllowlist`，从 `process.env` 取值；其余全部剥离（防泄漏 token/密钥）。
5. **超时**：`setTimeout(timeoutMs, kill)`，到时 `child.kill()`，`status='timed_out'`，`exit_code=null`。
6. **输出上限**：stdout+stderr 合计 20MB（复用 `RUN_EVENT_MAX_BYTES`），超限停止写文件、写截断标记、继续 drain 直到退出（保证拿到退出码）。
7. **取消**：`signal` 触发时 `child.kill()`，`status='cancelled'`；job 服务启动时 `registerRun(jobId)`，结束后 `unregisterRun(jobId)`，取消 API 用现有 `abortRun(jobId)`。
8. **退出码**：`child.on("close", (code, signal) => ...)`；`code === expectedExitCode` → `succeeded`，否则 `failed`（保留 `exit_code=code`）；`signal` 且被 abort → `cancelled`；超时 → `timed_out`。
9. **流式事件**：`job_started` / 每行 `log(stdout|stderr)` / `truncated` / `job_done`。

**复用而不耦合 Agent run**：中止用现有 `runRegistry`（按 `jobId` 注册）；SSE 刷新用现有 `events.ts` 发布 `verification.*`（带 `requirementId`）；日志文件与截断语义仿 `runIO`。作业不进入 `agent_runs` 表、不产生 AgentRun。

**安全边界（明确声明）**：best-effort 本地信任边界，**不是沙箱**；无容器、无 OS 级隔离；无任意用户输入 shell——命令只能来自项目配置 + 硬编码可执行文件白名单；env 剥离、cwd 收容、超时/上限约束资源。受信本机用户仍可通过被白名单的可执行文件（如 `node`）做任意事，此为可接受边界。

## 5. API

全部挂在需求下，本地单机、无鉴权。错误码：`400 BAD_JSON / INVALID_STAGE / COMMAND_KEY_REQUIRED / BIN_NOT_ALLOWED`；`404 REQUIREMENT_NOT_FOUND / JOB_NOT_FOUND / COMMAND_NOT_FOUND`；`409 REPO_NOT_BOUND / CWD_OUTSIDE_REPO / JOB_ALREADY_RUNNING / STAGE_DONE / JOB_NOT_RUNNING`；`500 INTERNAL`。

1. `GET /api/requirements/[id]/verifications/commands`
   → `{ "commands": [{ "key","label","argv","cwd","timeoutMs","expectedExitCode","gateKey","enabled" }] }`

2. `GET /api/requirements/[id]/verifications?stage=5`
   → `{ "jobs": [{ "id","stage","commandKey","commandLabel","status","exitCode","expectedExitCode","startedAt","endedAt","triggeredBy","gateKey" }] }`（gateKey 由 commandKey 联表注入）

3. `POST /api/requirements/[id]/verifications` — body `{ stage: 5|6, commandKey: string }`
   - 校验：stage ∈ {5,6} 且当前阶段状态 ∈ {in_progress, awaiting_checkpoint, blocked}；需求已绑定 repoDir；commandKey 存在且 enabled；同需求无 running/queued 作业（`409 JOB_ALREADY_RUNNING`）。
   - 创建作业（status=queued）→ 立即返回 SSE 流（同 agent-runs POST 模式），事件：`{type:"job_started", jobId}`、`{type:"log", stream, text}`、`{type:"job_done", jobId, status, exitCode}`、`{type:"error", message}`。客户端断开 → `abortRun(jobId)`。

4. `GET /api/requirements/[id]/verifications/[jobId]`
   → `{ "job": { ...全部字段, "gateKey" }, "evidence": { ...evidence_json } }`；不存在/不属于该需求 → 404。

5. `GET /api/requirements/[id]/verifications/[jobId]/logs?offset=0&limit=500`
   → `{ "lines": [{ "index": 0, "stream": "stdout", "text": "..." }], "total": 123, "truncated": false }`；坏行原样返回 `{ index, raw }`（仿 `readRunEvents`）。

6. `POST /api/requirements/[id]/verifications/[jobId]/cancel`
   - 校验 job 属于该需求且 status ∈ {queued,running}（否则 `409 JOB_NOT_RUNNING`）；调 `abortRun(jobId)`；→ `{ "cancelled": true, "jobId" }`。

## 6. UI

- **按钮位置**：阶段 5 与阶段 6 的 `CheckpointPanel`（overview 侧栏）内，新增 `VerificationPanel` 区块——命令下拉（来自 commands 接口）+「去验证」按钮 + 取消按钮 + 内联日志查看器 + 最近作业状态。仅当 `stage ∈ {5,6}` 且阶段可操作时渲染。
- **日志查看器**：复用 runs 页 `executeRun` 的 `fetch POST + ReadableStream` SSE 解析与 `log-console` 样式；「加载更多」复用 `NodeDrawer` 的 `offset/limit` 分页模式；截断时显示「日志超过 20MB，已截断」。
- **结果展示**：状态徽标（succeeded/failed/cancelled/timed_out）、`exit_code` vs `expected_exit_code`、耗时；失败时显示 `error`。
- **映射到门禁字段**：命令的 `gate_key` 决定它属于 `ac / smoke / regression / regressionFinalCode / manualTest`；`VerificationPanel` 在每个门禁复选框旁显示「该命令最近一次：通过/失败」作为**非强制提示**。规则：**Runner 结果绝不自动勾选门禁、绝不自动通过卡点**；门禁勾选与「通过卡点」仍由人完成（阶段 6 的清单勾选仍只能在产物页由人编辑）。
- **证据展示**：复用现有证据行样式（`evidence-row`）展示 `commandKey + 退出码 + 日志路径`。

## 7. 配置

`VerificationCommand`（TypeScript）：

```ts
interface VerificationCommand {
  key: string;
  projectKey: string;   // 本次恒为 "default"
  label: string;
  argv: string[];
  cwd?: string;         // 相对 repoDir
  timeoutMs: number;
  envAllowlist: string[];
  expectedExitCode: number;
  gateKey: "ac" | "smoke" | "regression" | "regressionFinalCode" | "manualTest" | null;
  enabled: boolean;
}
```

- **存储**：SQLite `verification_commands` 为源；`config/devflow.json` 可选 `commands` 数组，仅当表为空时在首次迁移导入（种子），之后以 SQLite 为准，经 API 编辑（P1 提供一个 `PUT /api/settings/commands` 或复用 settings 面板均可，仅改 `verification_commands`）。本次 UI 编辑路径：设置页新增「验证命令」列表（增删改 argv/timeout/gateKey/enabled）。
- **默认种子**（`project_key='default'`）：

| key | label | argv | cwd | timeoutMs | gateKey |
|---|---|---|---|---|---|
| `test` | 运行测试 | `["pnpm","test"]` | null | 600000 | ac |
| `typecheck` | 类型检查 | `["pnpm","typecheck"]` | null | 300000 | ac |
| `build` | 构建 | `["pnpm","build"]` | null | 600000 | regression |
| `health` | 健康检查 | `["curl","-fsS","http://localhost:3000/api/health"]` | null | 30000 | smoke |

- **需求绑定**：沿用 `requirements.repo_dir`（现有列）；命令 `cwd` 相对 `repoDir` 解析；未绑定 repoDir 时「去验证」返回 `409 REPO_NOT_BOUND`（UI 提示先绑定）。

## 8. 迁移与兼容

- 全新增量：`CREATE TABLE IF NOT EXISTS` + 现有 `migrate()`/`ensureColumns`（`PRAGMA table_info`）模式；不引入版本框架、不改动任何现有表结构。
- `recoverStaleRuns()` 同源新增：启动时 `UPDATE verification_jobs SET status='failed', ended_at=?, error='进程重启，作业中断' WHERE status IN ('running','queued')`。
- 旧需求/旧运行不受影响；旧需求在阶段 5/6 显示命令列表（全局默认），但**没有任何历史作业**，直到用户首次「去验证」。阶段 5/6 的门禁与清单规则完全不变。

## 9. 测试

**单元/集成（`pnpm test`，扩展 `scripts/test-devflow.ts`）**：
- `验证命令：非白名单可执行文件被拒绝`（argv[0]="sh" → BIN_NOT_ALLOWED）
- `本地 Runner：cwd 越界被拒绝`（CWD_OUTSIDE_REPO）
- `本地 Runner：超时标记 timed_out 并杀掉进程`（argv `["node","-e","setTimeout(()=>{},10000)"]`，timeoutMs=200）
- `本地 Runner：cancel 后状态 cancelled`（abortRun(jobId) 触发）
- `本地 Runner：退出码与 expected 不符 → failed`
- `本地 Runner：输出超 20MB 写截断标记且只写一次`
- `验证作业：成功落盘 log_path 与 evidence，门禁不自动变 true`
- `验证存储：旧库自动建 verification 表（PRAGMA table_info 模式）`
- `Mock 全链路：阶段 5 去验证 → 作业 succeeded → 卡点仍需人工全绿`

**API 冒烟（`scripts/smoke-api.ts`）**：临时 repo 跑完阶段 0 后 `GET commands` 非空；`POST verifications`（`commandKey="typecheck"`，用临时 `package.json` 定义 `typecheck: node -e "console.log(1)"`）流式收到 log 与 `job_done:succeeded`；`GET logs` 分页正确。

**UI 冒烟（`scripts/ui-check.ts`）**：阶段 5 卡点面板出现「去验证」；点按钮后日志查看器出现行；结果徽标正确；门禁复选框仍为手动（未被自动勾选）。

**验证门禁**：`pnpm test`、`pnpm typecheck`、`pnpm build` 全绿。

## 10. 实施拆分（每步应用可运行）

1. **骨架提取**：新建 `lib/core/ports.ts`、`lib/adapters/sse`（薄封装 events）、`lib/platform` 的 `SystemClock`；无行为变化。
2. **作业存储**：`verification` schema + `migrate()` 接线 + 默认种子 + `recoverStale` + `SqliteVerificationStore`。
3. **Runner**：`LocalRunner`（白名单/argv/cwd/env/超时/上限/取消/退出码）+ `VerificationLog`。
4. **作业编排**：`VerificationService`（create → store + registerRun → runner 事件 → 落盘 + 状态更新 + EventBus 发布）。
5. **API**：commands/list/start(SSE)/detail/logs/cancel 六个路由。
6. **UI**：`VerificationPanel` 接入 `CheckpointPanel`（阶段 5/6）+ 日志查看器 + 门禁提示 + 设置页命令编辑。
7. **测试**：补齐单元/API/UI 冒烟与 Mock 全链路，跑 `pnpm test / typecheck / build`。

## 11. 验收标准

1. 阶段 5/6 显示「去验证」与白名单命令；点击后流式显示日志，作业与证据落库落盘；刷新可回看。
2. 只允许白名单命令执行；`shell=false`；cwd 限制在 repoDir 内；env 剥离；超时/20MB 截断/取消均生效；退出码与 expected 不符记为 failed。
3. Runner 结果只产生证据与提示，**不自动勾选门禁、不自动通过卡点**；阶段 5/6 签字流程不变。
4. 命令可配置（SQLite + `config/devflow.json` 种子），`default` 项目含 `test/typecheck/build/health` 默认。
5. 迁移纯增量，现有需求/运行/卡点无回归；旧需求阶段 5/6 无历史作业直至首次运行。
6. `pnpm test`、`pnpm typecheck`、`pnpm build` 全绿；`scripts/smoke-api.ts`、`scripts/ui-check.ts` 通过。

## 风险 / 限制

- 非沙箱：受信本机用户可借白名单可执行文件（`node`/`npx`）越权，属可接受的本地信任边界；不给任意 shell 与远程执行。
- Windows `.cmd` shim：pnpm/npm 经 cmd 解析，需保留 `PATHEXT/ComSpec`，否则 spawn 失败；`curl` 命令在旧版 Win 上可能为 PowerShell 别名，须用 `curl.exe` 白名单。
- `pnpm dev` 是长驻进程：靠超时或人工取消；健康检查假设目标服务已在本机启动，P1 不做「先起服务再探活」的编排。
- 进程内 `runRegistry` 随服务重启丢失：由 `recoverStale` 把遗留作业标为 failed 兜底。
- 20MB 截断会丢失标记之后的日志尾部，仅保留退出码。
- 单机无鉴权：本地单用户，不暴露公网即默认安全边界。
