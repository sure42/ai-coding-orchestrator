# 研发流程控制台（devflow）

把材料包的九阶段研发流程，做成一个**状态外置 + 图谱可视化 + 人在卡点签字**的本地系统。

一个需求 = 一个流程实例。阶段产物结构化落盘，卡点未通过不能进入下一阶段；AI 负责按阶段执行，系统负责卡点、留痕和判据。聊天框是表象，桩和卡点才是实质。

设计依据：

- `docs/superpowers/specs/2026-12-06-ai-devflow-design.md` — 九阶段控制台
- `docs/superpowers/specs/2026-12-07-artex-borrowing-design.md` — 借鉴 ARTEX 的契约 / 变更集 / 图 / intent 循环 / 并行审查

## 九阶段

| 阶段 | 名称 | 主要产物 | 人工卡点 |
|---|---|---|---|
| 0 | 需求理解 | 需求理解（场景 / 做什么 / 不做什么 / 口径缺口） | 确认理解 |
| 1 | 澄清 + AC 初稿 | 功能点描述 + AC 四类 | —（产出后自动推进） |
| 2 | 现状分析 + 影响面 | 影响面清单 + 回归范围并入 AC | **确认 AC** |
| 3 | 实现 + 自测 | 任务拆解、自测报告、changeset | **确认自测** |
| 4 | 对抗验证 | 缺陷清单、Review 清单 | 判缺陷真伪 |
| 5 | 门禁 | AC / 冒烟 / 回归三项结果 | **全绿才放行** |
| 6 | 人工验证 | 人工验证清单（勾选栏只能人填） | **全勾且无未处置项** |
| 7 | 提测与准出 | 提测材料、准出结论 | **收到测试准出** |
| 8 | 上车 | 合并核对、SQL 合规、部署变更清单 | **代码已合并 + SQL 合规** |

硬规则（系统强制）：

- 不能跳阶段：`stageN+1` 只能在本阶段 `approved / skipped` 后进入。
- 卡点未通过，阶段不能 approved；`changes_requested` 退回 `in_progress`。
- `Artifact.status = confirmed` 后不可修改，只能生成 vN+1，旧版自动 `superseded`。
- 跳过阶段必须填写理由，写审计。
- 阶段 5 必须记录 AC / 冒烟 / 回归三项 + 「回归是否用最终代码复核」。
- 阶段 6 清单未全勾 / 有未处置项 → 不能推进；系统不代填勾选。清单正文仍有 `[ ]` 时，勾选「全部勾选」也会被接口拒绝。
- 阶段 7 必须有明确准出结论；阶段 8 必须代码已合并 + SQL 合规。

## 架构

```
浏览器（Next.js App Router / React 19 / React Flow）
        │ REST + SSE
        ▼
Next.js Route Handlers（Node runtime）
        ├── DevflowEngine：阶段执行 / intent 循环 / 并行审查 / 自动修复
        ├── Repository：Requirement / Stage / Artifact / Checkpoint / AgentRun / Graph / Audit
        ├── SQLite（node:sqlite）+ Markdown 镜像
        └── AgentAdapter
              ├── MockAdapter（演示 / 自测，不耗额度）
              └── ClaudeCliAdapter（Claude Code headless，stream-json）
```

- **SQLite 为源**：查询、状态机、图谱、审计都以数据库为准。
- **Markdown 为镜像**：每个需求在 `workspace/<YYYY-MM>/<需求名>/` 下同步 `需求记录.md`、`部署变更清单.md`、`人工验证清单.md`、`artifacts/`、`changeset.diff`。
- **角色隔离**：每次 Agent 运行独立上下文；阶段口令 + 产物上下文 + 相关子图 + 变更集由管理者注入。
- **程序独占写权**：节点 ID、状态迁移、去重、边关系由 Repository 完成；角色只提交 ` ```result ` JSON 契约。
- **单写者**：同一需求的写操作进程内串行。
- **变更集作为事实**：实现完成后采集 `git status --porcelain` + `git diff HEAD` + `--stat`，写 `changeset.diff` 并注入审查 prompt。

## 运行

### 前置条件

- Node.js 22+（实测 24.15，`node:sqlite` 内置）
- pnpm 11+
- 可选：本机 Claude Code（`CC_BIN` 指定可执行文件，`ANTHROPIC_API_KEY` 已配置）

### 安装与启动

```bash
pnpm install
cp .env.example .env.local   # 按需修改
pnpm dev                     # http://localhost:3000
```

生产：

```bash
pnpm build
pnpm start
```

### 配置

环境变量（优先级高于 `config/devflow.json`）：

| 变量 | 说明 | 默认 |
|------|------|------|
| `DEVFLOW_DB` | SQLite 路径 | `./data/devflow.db` |
| `WORKSPACE_ROOT` | Markdown 镜像 / 变更集根目录 | `./workspace` |
| `AGENT_ADAPTER` | `mock` / `claude-cli` | `mock` |
| `CC_BIN` | Claude Code 可执行文件 | `claude` |
| `CC_TIMEOUT_MS` | CC 子进程超时 | `600000` |
| `PORT` | 服务端口 | `3000` |

`config/devflow.json` 可调（设置页可视化编辑；`config/devflow.example.json` 为样例）：

```json
{
  "adapter": "mock",
  "implementMode": "intent-loop",
  "intentMaxAttempts": 2,
  "reviewConcurrency": 3,
  "fixRounds": 3,
  "changesetMaxBytes": 204800,
  "ccBin": "claude",
  "dbPath": "./data/devflow.db",
  "workspaceRoot": "./workspace"
}
```

- `implementMode: "intent-loop"`：一条 AC 一个 intent，一次调用只做一个；`"single"` 为一次调用完成实现+自测。
- `fixRounds`：阶段 4 发现中/高危问题后自动让实现角色修复的轮次上限。
- `changesetMaxBytes`：变更集写入 prompt / `changeset.diff` 的截断上限。

## 界面

- `/` 总览：新建需求、待签字队列、活动流、全部需求账本。
- `/requirements/[id]` 需求详情：九阶段轨道、概览/产物/脑图/运行四个标签页；卡点签字、手工导入产物、复制阶段口令、绑定代码库、导出 JSON。
- `/board` 看板：按阶段分列，只读。
- `/templates` 模板库：九阶段口令 + 角色 system prompt，编辑后版本递增、立即生效。
- `/settings` 设置：适配器、CC_BIN、路径、intent/修复/并发参数。

## API

```
GET    /api/requirements
POST   /api/requirements
GET    /api/requirements/:id
PUT    /api/requirements/:id
POST   /api/requirements/:id/stages/:stage/enter
POST   /api/requirements/:id/stages/:stage/skip
POST   /api/requirements/:id/stages/:stage/checkpoint
GET    /api/requirements/:id/artifacts
POST   /api/requirements/:id/artifacts
GET    /api/requirements/:id/artifacts/:artifactId
PATCH  /api/requirements/:id/artifacts/:artifactId
POST   /api/requirements/:id/artifacts/:artifactId/confirm
POST   /api/requirements/:id/agent-runs        (SSE)
GET    /api/requirements/:id/agent-runs
POST   /api/requirements/:id/agent-runs/:runId/abort
GET    /api/requirements/:id/graph
POST   /api/requirements/:id/graph/rebuild
GET    /api/requirements/:id/prompt
GET    /api/requirements/:id/changeset
GET    /api/requirements/:id/export
GET    /api/templates
PUT    /api/templates
POST   /api/templates/reset
GET    /api/settings
PUT    /api/settings
GET    /api/events                               (SSE)
GET    /api/activity
GET    /api/health
```

## 契约与图

角色输出末尾附一个 ` ```result ` JSON 块：

````text
```result
{
  "type": "implementer",
  "overview": "完成了 AC1 的实现与自测",
  "artifacts": [{ "type": "self_test_report", "content": "..." }],
  "nodes": [
    {
      "type": "fact",
      "title": "AC1 已实现",
      "body": "新增登录失败计数与锁定逻辑",
      "evidence": [
        { "file": "src/auth/login.ts", "line": 42, "command": "pnpm test auth", "result": "6 passed" }
      ]
    }
  ]
}
```
````

- 解析最后一个 ` ```result ` 块；失败回退 Markdown 并追加 `parse_error` 节点，**不阻断流程**。
- 节点类型：`ac / intent / fact / finding / hint / decision / parse_error`；角色允许的节点类型由程序校验。
- 事实与发现追加式写入；推翻用 `supersedes` 新增一条。intent / ac 允许状态迁移。
- 图节点由核心实体（需求/阶段/产物/卡点/运行）派生，加上契约节点；边包括 `CONTAINS / PRODUCES / APPROVES / BLOCKS / RUNS / addresses / produced_by / derived_from / supersedes`。

## 旧数据导入

旧编排台的需求记录（`docs/<YYYY-MM>/<需求>/meta.json + record.json`）可通过：

```bash
pnpm import-legacy           # 写入新控制台
pnpm import-legacy -- --dry-run
```

已导入目录会写 `.devflow-imported.json`，重复执行不会重复导入；原目录保留只读。

## 自测

```bash
pnpm test        # 状态机 / 产物版本 / 契约 / 图 / 变更集 / 双写 / Mock 0→8 全链路
pnpm typecheck
pnpm build
```

`scripts/test-devflow.ts` 使用临时 SQLite + 临时工作区，不消耗 Claude Code 额度，不污染 `data/` 与 `workspace/`。

可选冒烟（需要先启动服务）：

```bash
BASE_URL=http://127.0.0.1:3000 pnpm exec tsx scripts/smoke-api.ts   # API 0→8
BASE_URL=http://127.0.0.1:3000 REQ_ID=<id> pnpm exec tsx scripts/ui-check.ts  # 本机 Edge headless 截图 + console 错误
pnpm exec tsx scripts/probe-claude.ts   # 真实 CC 最小探针（消耗少量额度）
```

`ui-check.ts` 默认使用 Windows Edge 路径，可用 `EDGE_BIN` 覆盖，截图输出到 `%TEMP%\devflow-ui`。

## 安全与限制

- 仅本地使用：建议只监听 `127.0.0.1`，MVP 无账号体系、无 CSRF 防护。不要把 dev/server 绑定到 `0.0.0.0` 或公网——任何能访问端口的人都能以写角色对绑定仓库执行 Edit/Bash。
- Mock 适配器不调用外部模型；Claude CLI 适配器按角色权限传 `--allowedTools`（只读角色无 Bash）与 `--add-dir`。
- 写角色额外传 best-effort `--disallowedTools` denylist（`rm -rf` / `git push` / `curl | sh` 等）。这不是沙箱，不能替代人工复核。
- 角色权限显式传 `--permission-mode` / `--tools`：产品角色禁用工具，只读角色只能 Read/Glob/Grep，写角色才允许 Edit/Write/Bash，避免继承本机 `bypassPermissions`。
- 运行中可在「运行」页中止；服务重启时遗留的 running 运行会标为 failed。
- API key 只走环境变量，不入库、不进前端。
- MVP 假设单进程、单用户；进程内锁不跨实例。
- 阶段 5/7/8 的外部系统（测试准出、GitLab MR、SQL bundle）只做记录与校验字段，不自动对接。
- 门禁的冒烟/回归结果由 Agent 产出 + 人工确认；不内置任意脚本执行器。
