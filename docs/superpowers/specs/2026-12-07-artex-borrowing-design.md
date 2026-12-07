# 编排台借鉴 ARTEX 的改造设计

- 日期：2026-12-07
- 仓库：`ai-coding-orchestrator`
- 状态：待评审（本文只定方案，不含实现）
- 结论先行：借鉴 ARTEX 的三条底层规矩——**图/事实板作为唯一共享状态、程序管结构而 agent 只交观察、worker 一次只干一件事**；不搬双图、全自主 planner、Docker 沙箱。按 A → B 两阶段落地。

---

## 1. 背景

编排台已跑通「一句话需求 → 澄清 → AC → 实现 → 对抗审查 → 卡点」的固定流水线。当前实现把流程状态压缩为 `stageIndex`，把角色产出压缩为 `record.json` 里的纯文本字段（`lib/manager/docBuilder.ts:12-22`）。

ARTEX 用「资产图 + 探索图」承载多 agent 的共享状态：agent 不直接对话，只向图里提交观察；程序负责节点 ID、去重与结构一致性；planner 依据图的变化决定下一步。这套组织方式与编排台「角色隔离、桩为唯一媒介」的思路同构，但比现有实现更严谨。

本设计回答两个问题：

1. 哪些 ARTEX 的做法值得借鉴？
2. 在不推翻现有流程的前提下，编排台应该怎么改？

## 2. 目标与非目标

### 目标

- 审查角色能拿到**真实的本次改动（changeset）**，不再靠猜。
- 角色产出从「自由文本」升级为「结构化契约」，程序可校验、可查询、可回溯。
- 每条 AC 有明确覆盖状态；每条结论能追到证据（文件、行号、命令、结果）。
- 保持 `config/orchestrator.json` 的 stage 配置与 `需求记录.md` 的对外格式兼容。

### 非目标

- 不做脑图 UI（数据模型立起来后再评估）。
- 不用全自主 planner 替代 stage 外壳。
- 不做 Docker 沙箱、流量录制代理。
- 不做多用户并发；只保证单需求内请求串行。

## 3. 现状问题

| # | 问题 | 位置 | 后果 |
|---|------|------|------|
| P1 | 审查角色看不到本次改动 | `lib/ai/claudeCodeClient.ts:49-57` 只读角色仅授 `Read Glob Grep`，无 Bash，跑不了 `git diff`；review 模板却要求审「本次改动」 | 审查质量取决于模型自己找，容易审偏或审全库 |
| P2 | 结构化信息靠正则猜 | AC：`lib/roles/productRole.ts:5`；自测：`lib/manager/stateMachine.ts:286`；中高危：`stateMachine.ts:390` | 模型换措辞就卡流程、漏自动修复；`lib/roles/verifierRole.ts:5-11` 还会从第一个表格处粗暴截断 |
| P3 | 实现阶段一口吃太大 | `stateMachine.ts:188` + `implement_start` 模板：一次调用完成「拆解 + 全部实现 + 自测」 | 10 分钟超时（`claudeCodeClient.ts:75`）一刀切，中途失败整段重来 |
| P4 | 结论无证据、无血缘 | `RecordModel`（`docBuilder.ts:12-22`）只有纯文本；findings 按角色整段覆盖（`stateMachine.ts:382`） | 无法追到「哪条 AC、哪个文件、哪次验证」；重跑一次旧结论消失 |
| P5 | 会话状态先写后发 | `stateMachine.ts:454-464` 先落 `session.created=true` 再调 CC | 超时或崩溃后下次 `--resume` 可能指向不存在的会话；并发请求互相覆盖 `state.json` |
| P6 | 部署清单是死模板 | `docBuilder.ts:83-116` 永远输出「无需变更」 | DBA 意见不回流，清单只能人工补 |
| P7 | 只读审查串行跑 | `stateMachine.ts:372-385` 三个只读角色排队 | 白白多等约 2 倍时间 |

## 4. 借鉴原则

### 4.1 值得借鉴

1. **变更集作为事实。** 实现完成后由管理者采集 `git status --porcelain` + `git diff`（含未跟踪文件清单），落为 fact；审查 prompt 注入该事实。直接解决 P1。
2. **结构化契约 + 程序校验。** 角色输出末尾附固定 JSON 块，程序解析失败才回退现有 markdown 提取。解决 P2、P4。
3. **单图 + 追加式事实板。** 节点类型 `goal / ac / intent / fact / finding / hint / decision`；事实与发现只增不改，推翻用 `supersedes` 新增一条。程序管 ID、去重、状态迁移。解决 P4，并为后续扩展打底。
4. **Planner/Worker 窄边界。** 一条 AC（或一个模块）一个 intent，一次调用只做一个，完成即停并写回事实。解决 P3。
5. **覆盖矩阵。** 每条 AC 有 `todo / doing / implemented / verified / finding_open` 状态，管理者据此决定下一步。
6. **单写者。** 每个需求一把内存锁，请求串行；session 拿到结果后才标记已创建。解决 P5。
7. **只读审查并行。** verifier / reviewer / dba 各自独立会话并发执行，结果统一写回图。解决 P7。
8. **危险命令人工门。** 写角色当前 `acceptEdits + Bash` 全放行（`claudeCodeClient.ts:51-57`），增加命令 denylist（`rm -rf`、`git push`、`DROP/TRUNCATE`、`curl | sh` 等）拦截待确认。

### 4.2 明确不借鉴

| ARTEX 做法 | 不搬的理由 |
|---|---|
| 资产图 + 探索图双图 | 代码场景没有「目标资产」这一搜索空间，单图足够 |
| 全自主 planner 替代固定流程 | 编码流程 SOP 明确，全自主收益低、失控风险高；保留 stage 外壳 |
| Docker 沙箱 + 录制代理 | 本地开发工具，无此必要 |
| 大规模并行 worker | 写操作会互相踩；只并行只读审查 |
| 脑图 UI | 优先级低；先用 `需求记录.md` 新章节承接可视化 |

## 5. 目标模型

### 5.1 文件布局

```text
docs/<YYYY-MM>/<需求名>/
├── meta.json          # 不变
├── state.json         # 不变（stageIndex / sessions / fixRound）
├── chat.jsonl         # 不变（追加式）
├── record.json        # 保留：兼容旧数据与现有渲染
├── graph.json         # 新增：工作图（nodes + edges）
├── changeset.diff     # 新增：本次改动全文（可截断，节点存摘要与路径）
└── 需求记录.md         # 保留现有章节，追加「AC 覆盖」「证据链」两节
```

### 5.2 节点与边

```json
{
  "version": 1,
  "requirementId": "<uuid>",
  "nodes": [
    {
      "id": "ac-1",
      "type": "ac",
      "status": "todo",
      "title": "AC1：登录失败 3 次锁定 5 分钟",
      "body": "……",
      "evidence": [],
      "supersedes": null,
      "createdAt": "2026-12-07T10:00:00.000Z",
      "updatedAt": "2026-12-07T10:00:00.000Z"
    }
  ],
  "edges": [
    { "from": "intent-1", "to": "ac-1", "type": "addresses" },
    { "from": "fact-1", "to": "intent-1", "type": "produced_by" },
    { "from": "finding-1", "to": "fact-1", "type": "derived_from" }
  ]
}
```

| 节点 | 回答的问题 | 关键字段 |
|---|---|---|
| `goal` | 这次要做什么 | title、body（一句话需求） |
| `ac` | 验收什么 | status、title、body |
| `intent` | 下一步做哪件事 | status（todo/doing/done/failed）、attempts、title |
| `fact` | 已经观察到什么 | body、evidence[]、supersedes |
| `finding` | 发现了什么问题 | severity、status（open/fixing/fixed/accepted）、evidence[] |
| `hint` | 人给了什么提示 | body、source |
| `decision` | 采用了什么假设 | body、reason |
| `parse_error` | 哪次输出没按契约来 | body（原始片段）、role |

| 边 | 含义 |
|---|---|
| `addresses` | intent → ac：这条任务服务于哪条验收 |
| `produced_by` | fact → intent：事实由哪次执行产出 |
| `derived_from` | finding → fact：问题从哪条证据推出 |
| `fixes` | intent → finding：这次修复针对哪条问题 |
| `supersedes` | fact → fact：新事实取代旧事实 |
| `depends_on` | intent → intent：任务依赖 |

### 5.3 写入规则

- **程序独占写权**：ID 分配（`<type>-<seq>`）、状态迁移、去重键计算、边关系落库都由 `Manager` 完成；角色不直接写 `graph.json`。
- **角色只交观察**：角色在输出 JSON 的 `nodes` 数组里提交候选节点（不带 id，或带 `clientId`），管理者校验后追加。
- **追加式**：`fact` 与 `finding` 一旦写入不改不删；状态变化写新节点并标 `supersedes`。`intent` 与 `ac` 允许状态迁移（todo → doing → done）。
- **去重键**：
  - `fact`：`intentId + 主证据指纹（文件:行 + 命令 + 结果摘要）` 的哈希。
  - `finding`：`acId + file:line + 归一化后的 issue 文本` 的哈希。

### 5.4 角色输出契约

角色提示词要求末尾输出一个 fenced 块：

````text
```result
{
  "type": "implementer",
  "overview": "完成了 AC1/AC2 的实现与自测",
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

- 解析：取输出中**最后一个** ` ```result ` 块；`JSON.parse` 后按角色校验必填字段。
- 失败：回退现有 markdown 提取，并追加一条 `parse_error` 节点（body 存原始片段），**不阻断流程**。
- 审查角色的 `nodes` 只允许 `finding`；实现角色允许 `fact / decision`；产品角色允许 `ac / decision / hint`。

### 5.5 变更集

实现阶段（含自动修复）结束后，管理者执行：

```bash
git -C <repoDir> status --porcelain
git -C <repoDir> diff
git -C <repoDir> diff --stat
```

- 全文写入 `changeset.diff`，超过 200 KB 时截断并标注。
- 追加一条 `fact`：`title=本次变更集`，`body=--stat 摘要 + 文件清单`，`evidence[].file=changeset.diff`。
- 审查 prompt 注入：`--stat` 摘要 + 文件清单 + 前 200 KB diff。只读角色因此不再需要 Bash。

## 6. 分阶段方案与选型

| 方案 | 内容 | 改动面 | 工期 | 风险 |
|---|---|---|---|---|
| A. 数据层 | 结构化契约 + 变更集事实 + AC 覆盖 + 证据字段 + 单写者/会话修复 | `stateMachine / docBuilder / roles / 模板` | 1–2 天 | 低 |
| B. A + 循环与并行 | 实现改 intent 循环 + 只读审查并行 + 相关子图注入 | 同上 + `Manager` 调度逻辑 | 3–5 天 | 中 |
| C. 全图驱动 | 图变化触发、动态派发、脑图 UI | 重写状态机 | 1–2 周 | 高，超出 MVP |

**选 B，分两步落地：先 A，后 B。** 理由：

1. **避免重复造轮子**：复用现有 `record.json → 需求记录.md` 渲染、`MockAIClient` 自测脚本、stage 配置体系；图是增量索引，不替代现有桩。
2. **少影响原有功能**：stage 配置、卡点语义、文档格式均不变；新字段全部可选，旧数据懒生成。
3. **便于扩展**：契约与图稳定后，intent 循环、并行审查、UI 都只是消费者，不需要再改数据层。

## 7. 流程变化

### 7.1 保留 stage 外壳

`config/orchestrator.json` 的 `flow.stages` 与现有语义不变。新增行为只在阶段内部生效：

- `role` 阶段：输出解析优先走契约，失败回退 markdown。
- `review` 阶段：注入变更集事实；B 阶段起并行执行。
- `checkpoint` 阶段：用户意见落为 `hint` 节点，再转给 `editRole`。

### 7.2 实现阶段 intent 循环（B）

```text
进入 implement
  → 从 ac 节点生成 intent（一条 AC 一个；必要时按模块拆分）
  → while 存在 todo intent：
      取一个 intent → 调实现角色（只带该 intent + 相关事实/决策）
      → 解析输出 → 追加 fact/evidence → intent 置 done
      → 更新对应 ac 状态
  → 采集 changeset → 进入 confirm-selftest 卡点
```

- 配置开关：`flow.implementMode: "single" | "intent-loop"`，默认 `intent-loop`；设为 `single` 时保持现有一次调用行为。
- 单次 intent 调用失败：`attempts + 1`，回到 todo；超过 `flow.intentMaxAttempts`（默认 2）则转人工卡点。
- 写操作严格串行，不并行。

### 7.3 审查并行（B）

- verifier / reviewer / dba 各自独立会话，`Promise.all` 并发。
- 每个角色收到同一份变更集事实 + 与其职责相关的子图切片（如 DBA 只看含 SQL 的 fact）。
- 任一角色失败：该角色 finding 标记 `role_error`，其余照常写回；流程不整体失败。
- 自动修复判断改为读取 `finding.severity` 字段，不再正则匹配表格。

### 7.4 卡点与人工意见

- 用户修改意见统一落为 `hint` 节点（保留原文与时间）。
- `editRole` 收到的 prompt 只注入相关子图 + 该 hint，不注入全量记录。
- 卡点确认不产生节点；推进仍由 `state.stageIndex` 控制。

## 8. 兼容与迁移

- **旧需求**：无 `graph.json` 时，首次加载从 `record.json` 懒生成：
  - `goal` 一条；
  - `ac` 按 `## 正常流程 / 边界 / 异常 / 待确认项` 下的列表项拆分；
  - `selfTest` 整段作为一个 `fact`（`evidence` 为空，标 `legacy=true`）；
  - `findings` 每个角色一段 `finding`（严重程度未知，标 `legacy=true`）。
- **旧客户端**：不读取 `graph.json` 也不受影响；`record.json` 继续正常写入。
- **文档**：`需求记录.md` 现有章节顺序不变，新章节追加在「进度」之前。
- **回滚**：删除 `graph.json` 即回退到纯 record 模式；契约解析失败自动回退，无需改配置。

## 9. 错误处理与重试

| 场景 | 处理 |
|---|---|
| 契约块缺失 / JSON 非法 | 回退 markdown 提取 + `parse_error` 节点；流程继续 |
| 契约字段缺失 | 该字段按空处理，`parse_error` 记录缺失项 |
| CC 超时 / 无 result | 若本会话首次调用且未拿到 result，不改 `session.created`；intent 回 todo 并计 attempts |
| 单角色审查失败 | 写 `role_error` finding，其余角色继续 |
| 自动修复达上限 | 现有行为不变：卡点提示人工确认 |
| 并发请求 | 每需求内存锁串行；拿不到锁的请求排队，不读旧状态 |
| 图文件损坏 | 备份为 `graph.json.bad-<时间戳>`，从 record 重建 |

## 10. 配置变更

`config/orchestrator.json` 新增可选字段（缺省即默认值）：

```json
{
  "flow": {
    "implementMode": "intent-loop",
    "intentMaxAttempts": 2,
    "reviewConcurrency": 3,
    "changesetMaxBytes": 204800
  }
}
```

- 旧配置可直接使用，不需要迁移。
- 配置校验失败时回退 `BUILTIN`，并在 UI 提示具体字段。

## 11. 测试计划

扩展现有 `scripts/verify-orchestrator.ts`（`MockAIClient`，不消耗额度）：

1. **契约解析**：合法 JSON / 缺字段 / 非法 JSON / 无契约块，四种输入分别断言解析结果与 `parse_error` 节点。
2. **图操作**：追加、去重（同指纹只留一条）、`supersedes`、状态迁移合法性。
3. **AC 覆盖**：从 AC 文本拆项、intent 完成后状态推进、覆盖矩阵输出。
4. **变更集**：临时 git 仓库造改动，断言 `changeset.diff`、fact 摘要、审查 prompt 注入内容。
5. **失败重试**：intent 连续失败达上限后转人工卡点；超时后 session 不被误标已创建。
6. **并发**：同一需求并发两次 `process()`，断言串行且状态不丢。
7. **回归**：现有 15 项断言全部保持通过。

手工验证：

- 用真实小需求跑一遍完整流程，确认 verifier 收到的 prompt 含变更集；
- 在 UI 上确认 `需求记录.md` 新增两节内容正确、旧需求打开不报错。

## 12. 验收标准

- [ ] 审查角色的 prompt 中包含本次变更集（文件清单 + diff）。
- [ ] 角色按契约输出时，`record.json` 与 `graph.json` 的 AC、自测、findings 可双向对应，无正则误判。
- [ ] 任一条 finding 可沿边追溯到 AC 与证据。
- [ ] 旧需求（无 `graph.json`）打开、继续对话、渲染文档均正常。
- [ ] 契约解析失败不阻断流程，且留下 `parse_error` 记录。
- [ ] 现有 `verify-orchestrator.ts` 与新用例全部通过。

## 13. 风险与取舍

| 风险 | 应对 |
|---|---|
| diff 过大挤占上下文 | 200 KB 截断；prompt 只放文件清单与摘要，全文落文件 |
| 契约要求降低模型灵活性 | 提供示例 + 失败回退；`parse_error` 率可在 UI 观察 |
| intent 循环增加调用次数与耗时 | 配置开关；限制单条 AC 拆分出的 intent 数（默认 1） |
| 并行会话增加复杂度 | 仅只读角色并行；写操作与状态写回仍由单线程管理者执行 |
| 图与 record 双写不一致 | 图写入后立即重渲染 `需求记录.md`；图损坏可从 record 重建 |

## 14. 术语

- **事实板（board）**：以工作图形式承载的共享状态，角色只读、只提交观察。
- **intent**：一次可独立完成、可独立失败重试的最小工作单元。
- **契约（contract）**：角色输出末尾的固定 JSON 块，供程序解析。
- **变更集（changeset）**：本次需求产生的全部改动，含已跟踪改动与未跟踪文件清单。
- **覆盖矩阵**：AC 状态汇总，用于判断流程能否推进。
