# AI 研发流程控制台（工作名 ai-devflow）设计文档

> 状态：**Draft v0.1** · 2026-12-06 · 待评审
> 资料来源：材料包-通用（九阶段流程）＋ ARTEX（双图/Planner-Worker/Web 控制台/审批门）
> 本文是讨论稿，不是最终方案；第 15 节的开放问题需要先拍板。

---

## 0. 摘要

一句话：**把材料包的九阶段研发流程，做成一个「状态外置 + 图谱可视化 + 人在卡点签字」的本地系统**，架构思想参考 ARTEX，但执行对象从"渗透测试工具"换成"编码/验证/交付"。

核心变化：流程状态不再散落在聊天记录和多份 Markdown 里，而是集中成一张可查询、可回放的"需求脑图"；AI 负责按阶段执行，系统负责卡点、留痕和判据。

---

## 1. 背景

- 材料包给了一套成熟的**九阶段流程**：需求理解 → 澄清/AC → 现状分析/影响面 → 实现自测 → 对抗验证 → 门禁 → 人工验证 → 提测 → 上车，每个阶段有产物、卡点和判据。
- 但目前落地方式是 **Claude Code + 一堆 Markdown + 人工自觉**：
  - 流程靠人记，容易跳过阶段、忘记确认；
  - 状态分散（需求记录、部署清单、看板各一份），没有全局视图；
  - "这个需求到哪了、依据是什么、谁签的字"要翻聊天记录；
  - 判据（Tests run、回归是否用最终代码）靠人盯。
- ARTEX 提供了一个工程样板：**状态外置到图/库、Planner 与 Worker 分离、Web 控制台、审批门、证据链、SSE 实时更新**。
- 机会：用同样的架构思想，做一个"研发流程运行时"，而不是再造一份文档模板。

---

## 2. 目标与非目标

### 目标

1. 一个需求 = 一个流程实例；九阶段状态机，**卡点未通过不能进入下一阶段**。
2. 阶段产物结构化落盘（Markdown + 数据库双写），每份产物可追溯来源（谁产出、依据哪份产物、哪次 Agent 运行）。
3. 一张活的**需求脑图**：阶段、产物、决策、Agent 运行之间的血缘关系可视化。
4. **人在卡点审批，AI 只执行**；所有结论必须关联判据/证据。
5. 本地优先、单机可跑：当前环境已有 Node 26 + npm + Git，**不依赖 Docker/Go**。
6. 与材料包/Claude Code 的 skill 体系兼容：系统管"状态与证据"，skill 管"执行规范"。

### 非目标（MVP 明确不做）

- 多人协作、账号体系、细粒度权限。
- 通用工作流/BPM 引擎（只服务这套九阶段）。
- 完整 CI/CD、代码托管平台集成。
- 替代 Claude Code；系统是驱动它、记录它，不是内置另一个编码模型。
- 云端部署与多租户。

---

## 3. 参考资料与概念映射

- **材料包（通用版）**：`D:\document\4. 自主内容\材料包-通用\`
  - `02-流程原文.md`：九阶段定义与全套模板
  - `03-阶段口令.md`：每个阶段对 AI 说什么
  - `06-做需求的要求.md`、`08-纪律与红线.md`：人的职责与硬约束
  - `skills/`：`ai-coding-workflow`、`requirement-tracker`、`requirement-board`
- **ARTEX**：双图（资产图/探索图）、Planner + Worker、guard 审批、SSE 活动流、Web 控制台。

| 材料包概念 | 本系统概念 | ARTEX 对应 |
|---|---|---|
| 九阶段 | Stage 状态机 | goal → intent 分解 |
| 需求记录 / AC | Artifact | 探索图节点 |
| "桩"（落盘文档） | SQLite + Markdown 双写 | PostgreSQL |
| 卡点确认 | Checkpoint（审批） | guard + 人工审批 |
| 需求看板 | Board / Dashboard | Tasks / Dashboard |
| 换角色对抗 | AgentRun.role = verifier/reviewer | Reporter / Retester |
| 部署变更清单 | Artifact | Findings / Report |
| 人的 7 次出现 | 卡点上的 decide 动作 + 审计日志 | HITL chat / approvals |

---

## 4. 用户与场景

- **主要用户**：先是你自己（单机个人工作台）；未来可能扩展到小团队。
- **典型场景**：
  1. 接一个需求 → 新建实例 → 按阶段产出 → 在卡点签字 → 交付。
  2. 中途被打断，几天后回来，打开脑图立刻知道"到哪了、下一步做什么、哪些待确认"。
  3. 复盘时按图回放：某条 AC 是从哪份影响面清单推导的、哪次 Agent 运行产出的。
- **成功标准**：
  - 不翻聊天记录、不找散落文档，就能回答「当前阶段、产物清单、待确认项、签字记录」。
  - 违规操作（跳阶段、产物未确认就进下一阶段、卡点未通过）**系统层面无法完成**。
  - 每个需求结束后，产物目录可以直接交给下一个人或归档。

---

## 5. 领域模型

| 实体 | 关键字段 | 说明 |
|---|---|---|
| `Requirement` | id, title, rawInput(需求原文), status, currentStage, owner, createdAt, updatedAt | 一个流程实例 |
| `StageState` | requirementId, stage(0-8), status, enteredAt, approvedAt, reason(跳过/阻塞理由) | 九阶段状态 |
| `Artifact` | id, requirementId, stage, type, version, status(draft/confirmed/superseded), contentRef, producedBy(agent/human), sourceArtifactIds | 阶段产物；confirmed 后只读，只能出 vN+1 |
| `Checkpoint` | id, requirementId, stage, kind(confirm_understanding/confirm_ac/confirm_self_test/confirm_manual_test/approve_release…), decision(approved/changes_requested), note, decidedBy, decidedAt | 卡点审批 |
| `AgentRun` | id, requirementId, stage, role(planner/implementer/verifier/reviewer/reporter), adapter(mock/claude-cli/api), status, startedAt, endedAt, inputSummary, outputArtifactIds | 一次 AI 执行 |
| `PromptTemplate` | id, stage, name, body, version | 阶段口令/模板库（内置材料包内容） |
| 图节点/边 | 由上述实体**派生**，MVP 不单独存表；Phase 2 可加 `graph_anchors` 关联代码路径/commit | 脑图数据来源 |

> 关系：`Requirement 1—N StageState`；`StageState 1—N Artifact`；`Artifact 1—N Artifact`（派生关系）；`Checkpoint 关联 Stage/Artifact`；`AgentRun 产出 Artifact`。

---

## 6. 九阶段状态机

| 阶段 | 名称 | 主要产物 | 卡点（必须人工确认） |
|---|---|---|---|
| 0 | 需求理解 | 需求理解（场景/做什么/不做什么/口径缺口） | 确认"理解正确" |
| 1 | 澄清 + AC 初稿 | AC（正常/边界/异常/待确认项） | — |
| 2 | 现状分析 + 影响面 | 影响面清单 + 回归范围并入 AC | **确认 AC（含回归范围）** |
| 3 | 实现 + 自测 | 任务拆解、自测报告 | **确认自测报告** |
| 4 | 对抗验证 | 验收缺陷清单、Review 清单 | 判缺陷真伪 |
| 5 | 门禁 | 三项结果（AC/冒烟/回归） | **全绿才放行** |
| 6 | 人工验证 | 人工验证清单（含勾选） | **清单全勾、无未处置项** |
| 7 | 提测与准出 | 提测材料、准出结论 | **收到准出** |
| 8 | 上车 | 合并核对、SQL 合规、部署变更清单 | 核对 + 建 MR |

**状态取值**：`not_started / in_progress / awaiting_checkpoint / approved / blocked / skipped`。

**硬规则（系统强制）**：

1. 不能跳阶段：`stageN+1` 只能在本阶段 `approved` 后进入。
2. 卡点未通过，阶段不能 approved；`changes_requested` 退回 `in_progress`。
3. `Artifact.status = confirmed` 后不可修改，只能新增版本并标记旧版 `superseded`。
4. 允许 `skipped`，但必须填写理由并留下审计记录（对应材料包"标不回归必须写理由"）。
5. 阶段 5 门禁必须记录三项结果及"回归是否用最终代码复核"的判据（可从材料包规则演化）。

---

## 7. 图谱（脑图）设计

**节点**：

- `Requirement`（根）
- `Stage`（阶段 0–8）
- `Artifact`（各类产物）
- `Checkpoint`（审批记录）
- `AgentRun`（AI 执行）
- `Decision`（可并入 Checkpoint，也可独立标记关键决策）
- Phase 2：`CodeAnchor`（文件/模块/commit/分支，承接"影响面"与"部署变更"）

**边**：

| 边 | 含义 |
|---|---|
| `CONTAINS` | Requirement → Stage |
| `PRODUCES` | Stage / AgentRun → Artifact |
| `DERIVED_FROM` | Artifact → Artifact（如 AC 回归范围源自影响面清单） |
| `APPROVES` | Checkpoint → Stage / Artifact |
| `RUNS` | Requirement → AgentRun（Stage 归属） |
| `BLOCKS` | Checkpoint(changes_requested) → Stage |

**视图**：

1. **单需求脑图**（React Flow）：默认主视图，节点可折叠，点节点看详情/产物/历史。
2. **全局总览**：所有需求 + 当前阶段 + 风险标记（阻塞/超期/待审批）。
3. **看板**：按阶段或状态分列。
4. **时间线**：按操作与 Agent 运行回放。

**与 ARTEX 的差异**：ARTEX 是"资产图 + 探索图"；本系统 MVP 是"需求流程图表"（派生视图），资产/代码图留到 Phase 2 用 `CodeAnchor` 接入。

---

## 8. 系统架构

### 方案对比

| | A. 本地单机 Web（推荐） | B. Tauri 桌面 | C. Go + Postgres + Next.js（ARTEX 同款） |
|---|---|---|---|
| 形态 | `npm run dev` 起本地服务 + 浏览器控制台 | 桌面应用，可打包分发 | 独立平台，需 Docker/Go |
| 环境要求 | 现成（Node 26 + Git） | Rust + Tauri（已有经验） | 需装 Go、Docker、Postgres |
| 迭代速度 | 快 | 中（前后端都要动） | 慢 |
| 与 Claude Code 集成 | 子进程调用 CLI，简单 | Rust 侧或 sidecar | Go 侧调用 |
| 适合 | **MVP / 个人工作台** | 以后想分发时 | 团队/多租户阶段 |

**推荐 A**：环境零额外依赖、开发最快、本地优先；架构上把存储和 Agent 适配器做成接口，未来要迁 Tauri/Go 只换壳。

### 推荐架构（方案 A）

```
浏览器 (React + Vite + Tailwind + React Flow)
        │  REST + SSE
        ▼
Node 26 + TypeScript 服务 (Fastify 或 Hono)
        ├── 领域层：Requirement / Stage / Artifact / Checkpoint / AgentRun
        ├── 流程引擎：状态机 + 卡点校验 + 审计
        ├── 存储：SQLite（node:sqlite 或 better-sqlite3）+ Markdown 镜像
        ├── 图谱：从实体派生节点/边
        └── Agent 适配器（接口）:
              ├── MockAdapter（测试/演示）
              ├── ClaudeCodeCliAdapter（spawn `claude -p`，stream-json）
              └── AnthropicApiAdapter（可选）
```

- **前端**：React + TypeScript + Vite + Tailwind + React Flow（脑图）+ Zustand（状态）。
- **后端**：Node + TypeScript；REST + SSE（活动流/执行日志实时推送）。
- **存储**：SQLite 作为查询与图谱的源；Markdown 同步镜像到工作区（便于人读、Git 归档、导出）。
- **鉴权**：MVP 无账号，仅绑定 `127.0.0.1`。

---

## 9. Agent 集成

**接口**：

```ts
interface AgentAdapter {
  run(input: {
    requirementId: string;
    stage: number;
    role: AgentRole;
    prompt: string;          // 阶段口令 + 产物上下文
    workspace: string;       // 限定工作目录
    signal?: AbortSignal;
  }): AsyncIterable<AgentEvent>; // started/log/artifact_proposed/needs_approval/done/error
}
```

**分阶段落地**：

- **MVP-0（M2 前）**：不自动执行。系统内置"阶段口令 + 模板"，一键复制，产物手工粘贴/导入。先把流程、落盘、图谱跑通，风险最低。
- **MVP-1（M3）**：`ClaudeCodeCliAdapter` 调用 Claude Code headless（`claude -p --output-format stream-json`），按阶段喂口令与上下文，产出 **draft Artifact**，人工确认后才 `confirmed`。
- **MVP-2**：多角色对抗（verifier/reviewer 独立子进程）、门禁脚本自动执行、结果自动回填。

**安全规则**：

- 默认只读/草稿；任何写文件、执行命令的高风险动作要先过审批。
- 工作目录限定在需求工作区，命令白名单/黑名单可配置。
- API key 只走环境变量，不入库、不进前端。
- 所有 Agent 事件与产出留痕，可回放。

---

## 10. UI 页面

1. **Dashboard**：当前需求卡片、阶段分布、待审批项、活动流。
2. **需求详情**：阶段时间线 + 产物列表（Markdown 渲染）+ 卡点状态 + Agent 运行记录。
3. **脑图**：单需求图 / 全局总览（React Flow）。
4. **看板**：按阶段/状态分列，拖拽仅用于查看，不改变状态机。
5. **模板/口令库**：内置材料包 02/03 内容，可编辑、可版本化。
6. **设置**：Agent 适配器、模型、数据/工作区路径。

---

## 11. API 草图

```
GET    /api/requirements
POST   /api/requirements
GET    /api/requirements/:id
POST   /api/requirements/:id/stages/:stage/enter
POST   /api/requirements/:id/stages/:stage/checkpoint   { decision, note }
GET    /api/requirements/:id/artifacts
POST   /api/requirements/:id/artifacts                  { type, stage, content }
POST   /api/requirements/:id/agent-runs                 { stage, role, adapter }
GET    /api/requirements/:id/graph
GET    /api/templates
GET    /api/events                                      (SSE)
```

---

## 12. 存储与文件布局

```
ai-devflow/
├── data/devflow.db                 # SQLite：实体、状态、审计
├── workspace/
│   └── <YYYY-MM>/<需求名>/
│       ├── 需求记录.md              # 从 Artifact 镜像
│       ├── 部署变更清单.md
│       ├── artifacts/              # 各阶段产物
│       └── 测试归档/
└── docs/                           # 项目文档
```

- **双写**：DB 为源，Markdown 为镜像；写入失败要回滚并报错。
- **版本**：`Artifact.version` 递增；`confirmed` 后只读。
- **导入/导出**：支持从材料包模板初始化需求目录；支持整目录导出 zip。

---

## 13. 安全与权限

- 仅监听 `127.0.0.1`；不做公网暴露（MVP）。
- 无账号体系；若以后多人，再引入登录与角色。
- 审批是硬门槛：阶段推进、产物确认、Agent 写操作都要有 `Checkpoint` 或显式批准记录。
- 审计日志：所有状态变更记录操作者（human/agent）、时间、理由。
- 数据备份：提供导出/导入，避免单文件损坏。

---

## 14. MVP 范围与里程碑

| 里程碑 | 内容 | 预计 |
|---|---|---|
| M0 | 设计文档 + 评审 + 拍板开放问题 | 本轮 |
| M1 | 需求/阶段/产物/卡点 CRUD，SQLite + Markdown 落盘，最小 UI（列表 + 详情 + 时间线） | 2–3 天 |
| M2 | 脑图（React Flow）+ 看板 + 口令/模板库 + SSE 活动流 | +2–3 天 |
| M3 | Claude Code CLI 适配器：按阶段产出 draft 产物，人工确认入库 | +3–5 天 |
| M4 | 对抗/门禁自动化、统计、导出、代码锚点（Phase 2） | 后续 |

**MVP 验收**：用一个真实需求从阶段 0 走到 8，产物全部落盘、卡点不可绕过、脑图能回放每一步来源。

---

## 15. 开放问题（需拍板）

1. **使用范围**：只自己单机用（MVP 推荐），还是从一开始就考虑团队多人/权限？
2. **AI 程度**：先做"流程 + 文档 + 图谱"（M1/M2），还是一开始就把 Claude Code 自动执行接进来（直接做 M3）？
3. **技术栈**：本地 Web（推荐）/ Tauri 桌面 / Go + Docker 平台，选哪个？
4. **存储形态**：SQLite + Markdown 双写（推荐）还是纯 Markdown 文件？
5. **代码仓库感知**：MVP 是否需要看 git 分支/commit、把影响面挂到文件（code anchor）？建议 Phase 2 再做。
6. **项目名**：`ai-devflow` 文件夹名是否可接受，还是换一个？

---

## 16. 风险与对策

| 风险 | 对策 |
|---|---|
| 流程约束太重，用起来烦 | 允许 skipped，但强制填理由 + 审计可见；MVP 先做核心卡点 |
| 范围膨胀成通用 BPM | 只服务九阶段，不做自定义流程引擎 |
| Agent 失控/上下文漂移 | 阶段口令 + 产物落盘 + 审批门 + 工作目录限定 |
| 单机数据损坏 | 定期导出/备份；DB + Markdown 双份 |
| 材料包更新后系统过时 | 模板/口令作为可编辑数据，不硬编码 |

---

## 17. 与材料包 / skill 的关系

- 系统的内置模板与口令直接取自材料包 `02` / `03`；红线（`08`）转化为可校验规则或提示。
- Claude Code 侧的 3 个 skill 继续独立使用；系统**不替代**它们，而是把它们的产出（需求记录、看板）变成结构化状态与图谱。
- 两者可并行：先用 skill 跑起来，系统作为"状态与证据层"逐步接管。
