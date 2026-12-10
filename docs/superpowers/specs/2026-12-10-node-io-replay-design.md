# 节点级输入/输出回放 — 设计

> 日期：2026-12-10 ｜ 状态：已实现（2026-12-10）
> 所属需求：[AI 研发流程控制台](../../2026-12/AI%20研发流程控制台/需求记录.md)

## 1. 背景与目标

现在点开脑图节点，只能看到标题、状态、body、证据和前 500 字 prompt 摘要。完整 prompt、模型原始输出、运行日志都没有落库，刷新后无法回放。

目标：**点开图中任意节点，从右侧抽屉看到该节点本次运行的输入与输出**，包括：

- 模型调用层的完整输入（system prompt + user prompt）与完整输出（stream-json 事件流，含 tool_use / tool_result / 中间消息）；
- 流程血缘层的输入输出：该节点读了哪些上游产物、产出了哪些下游产物、关联哪些卡点与证据。

## 2. 关键决策（已与用户确认）

| # | 决策 | 结论 |
|---|---|---|
| D1 | I/O 口径 | 两层都要：模型调用级 + 流程血缘级 |
| D2 | 原始输出粒度 | 完整事件流（stream-json 全量，含工具调用），按 run 落盘 |
| D3 | 展示位置 | **右侧详情抽屉**，移除图下方的「节点详情」面板 |
| D4 | 存储介质 | 大文本落 workspace 文件；SQLite 只存路径 |

## 3. 非目标

- 不回填功能上线前历史运行的真实 prompt / 原始输出（数据不存在）。
- 不支持在回放里编辑 prompt 后重跑。
- 不做跨运行 diff、事件全文搜索、导出为独立报告。
- 不改变现有九阶段状态机、卡点规则和契约解析语义。

## 4. 存储设计

### 4.1 文件布局

每个 AgentRun 一个目录：

```
<requirement.workspaceDir>/runs/<runId>/
  input.md      完整 prompt：system prompt 分段 + user prompt
  events.jsonl  一行一个原始事件（stream-json 对象或适配器事件）
  output.md     模型最终文本（result 原文；中止时为已收到的最后文本）
```

`events.jsonl` 每行追加写入，不整体重写。每行结构固定为：

```json
{ "at": "2026-12-10T11:15:00.000Z", "source": "adapter|engine", "event": { } }
```

单次运行上限 **20MB**；超限后停止写入，末尾追加一行：

```json
{"type":"truncated","reason":"size_limit","limitBytes":20971520}
```

文件写入失败不得影响 run 本身：记录 `io_error` 到审计日志，run 继续执行。

### 4.2 数据库变更

`agent_runs` 新增三列（均可空）：

```sql
ALTER TABLE agent_runs ADD COLUMN input_path TEXT;
ALTER TABLE agent_runs ADD COLUMN events_path TEXT;
ALTER TABLE agent_runs ADD COLUMN output_path TEXT;
```

迁移方式：在 `migrate()` 里用 `PRAGMA table_info(agent_runs)` 检查列是否存在，缺列才执行 `ALTER TABLE`；不引入版本号框架。

路径存**相对需求 workspaceDir 的相对路径**（如 `runs/<runId>/input.md`），需求目录整体迁移后仍可用。

### 4.3 历史数据

三列为 `NULL` 的运行视为「未记录」，界面显示「该运行未记录输入/输出（功能上线前的运行）」，不报错、不阻断。

## 5. 采集链路

### 5.1 原始事件透传

- `ClaudeCodeClient.send()` 当前解析 stream-json 后只向上抛 `assistant` / `result` / `error`，原始事件被丢弃。新增一种事件：

  ```ts
  { type: "raw"; payload: unknown }
  ```

  每条成功解析的 stream-json 行都产出一次 `raw`，`payload` 为解析后的原始事件对象。

- `AgentEvent` 增加对应变体：

  ```ts
  | { type: "raw"; payload: unknown }
  ```

  适配器把 client 的 `raw` 透传给 engine。

### 5.2 Engine 写入时机

| 时机 | 动作 |
|---|---|
| run 创建后、调用适配器前 | 写 `input.md`，更新 `input_path` |
| 每收到一个适配器事件（含 `raw`） | 追加一行到 `events.jsonl`，首次写入时更新 `events_path` |
| 适配器正常/异常/中止结束 | 写 `output.md`（最终文本或已收到文本），更新 `output_path` |
| run 结束 | 关闭文件句柄；任何 I/O 异常写审计 `io_error`，不影响 run 状态 |

- Mock 适配器同样走这条链路，`events.jsonl` 记录 mock 事件序列，保证不耗额度也能演示和测试。
- **去重规则**：`claude-cli` 适配器的 `raw` 行是事实来源，由 `raw` 派生出的 `log` 事件不再重复写入（否则 assistant 文本会出现两次）；Mock 没有 `raw` 行，记录其适配器事件。Engine 自身的 `artifact` / `error` / `run_done` 事件始终记录，`source=engine`。
- 阶段 3 的 intent 子运行、阶段 4 的并行审查 run 各自一个目录，互不覆盖。

### 5.3 并发与中止

- 每个 run 独立文件句柄，追加写入；同一需求仍由单写者锁串行。
- 中止信号触发后，已写事件保留；`output.md` 首行写 `[status: aborted]`，其后为已收到的文本；失败时同理写 `[status: failed]`。
- 进程崩溃时可能残留未关闭文件；不自动修复，run 状态由现有 `recoverStaleRuns` 处理。

## 6. API

### 6.1 运行详情

```
GET /api/requirements/[id]/agent-runs/[runId]
```

返回：

```json
{
  "run": { "...AgentRun", "inputPath": "...", "eventsPath": "...", "outputPath": "..." },
  "input": "完整 prompt 文本 | null",
  "output": "最终输出文本 | null",
  "ioStatus": "recorded | legacy | missing",
  "artifacts": [{ "id": "...", "type": "ac", "version": 2, "status": "confirmed", "title": "..." }]
}
```

- `missing`：DB 有路径但文件不存在（被手工清理），前端提示「记录缺失」。
- 不存在的 run 返回 404；run 不属于该需求返回 404。

### 6.2 事件流分页

```
GET /api/requirements/[id]/agent-runs/[runId]/events?offset=0&limit=500
```

```json
{ "events": [{ "index": 0, "event": { } }], "total": 1234, "truncated": false }
```

- 服务端按行读取 JSONL，跳过 `offset`，最多返回 `limit` 条；`limit` clamp 1..1000，默认 500。
- 无法解析的行原样返回 `{ "index": n, "raw": "..." }`，不使整个请求失败。
- 图接口 `/graph` 保持不变，不携带大文本。

## 7. 节点 → 输入/输出映射

| 节点类型 | 抽屉内容 | 运行定位方式 |
|---|---|---|
| requirement | 汇总该需求所有运行，按阶段分组 | `agent_runs.requirement_id` |
| stage | 该阶段全部 run 列表 + 当前阶段状态 | `stage` 过滤 |
| artifact | 产物全文、版本状态；产出它的 run 的 I/O | `getGraph` 已派生 `run → artifact` 的 `PRODUCES` 边，反查即可 |
| checkpoint | 决策、备注、门禁结果、关联产物 | 沿 `APPROVES` 边找关联产物 → 产出 run；找不到退回该阶段所有 run |
| agent_run | 完整 input / output / 事件流 / 产出产物 | run 自身 |
| ac / intent / fact / finding / hint / decision / parse_error | 节点 body、状态、证据；产出它的 run 的 I/O | 已有 `produced_by` 边指向 `run:<runId>` |

补充：产物到 run 的映射复用 `getGraph` 已有的 `PRODUCES` 边，**无需新增边或回填**。

一个节点关联多个 run（重试、并行审查）时，抽屉顶部显示运行切换列表，默认选最新一次。

## 8. 抽屉 UI

### 8.1 位置与交互

- 点击图中节点，从**右侧**滑出抽屉，宽 520px，半透明遮罩；ESC、遮罩点击、关闭按钮均可关闭。
- 宽度 < 1100px 时改为底部全宽抽屉（高度 70vh），保证可读。
- 原来图下方的 `node-panel` 删除；`graph-grid` 改为单列占满。
- 抽屉打开不重置图的缩放与位置。

### 8.2 分区

1. **节点内容**：类型、标题、状态/严重度、stage、body、证据。
2. **运行切换**：多个 run 时显示列表（角色、适配器、状态、开始时间），默认最新。
3. **输入**：`input.md` 全文，代码块，复制/下载按钮；legacy 显示占位说明。
4. **输出**：事件流时间线（`assistant` / `tool_use` / `tool_result` / `error` / 其他着色，工具调用可展开），底部「加载更多」；末尾折叠显示 `output.md` 全文。
5. **产出产物**：列表，点击切到「产物」标签并选中对应产物。
6. **关联边**：入边/出边，点击另一端在抽屉内切换节点。

### 8.3 加载策略

- 抽屉打开先请求 run 详情（input/output/artifacts），再请求前 500 条事件。
- 事件「加载更多」按页追加；切换节点时清空并重新加载。
- 请求失败显示内联错误与重试按钮，不关闭抽屉。

## 9. 错误处理

| 场景 | 行为 |
|---|---|
| 历史 run 无路径 | 抽屉显示「未记录」，其余分区正常 |
| 路径存在但文件被删 | `ioStatus=missing`，提示「记录缺失，可能已被清理」 |
| events.jsonl 有坏行 | 该行原样展示，不影响其他事件 |
| 文件超过 20MB | 已写部分可回放，尾部显示「事件流已截断」 |
| 写入 I/O 失败 | 审计 `io_error`，run 状态不变，界面提示「输入/输出未完整记录」 |
| run 已中止/失败 | 仍可打开；输出区显示状态与已写入内容 |
| 旧图数据找不到产出 run | 显示「未找到产出运行」，不阻塞其他分区 |

## 10. 测试

- **单元/集成（`pnpm test`）**
  - Mock run 后三份文件存在，`input.md` 含 prompt 全文，`output.md` 含最终文本，`events.jsonl` 行数 > 0。
  - 中止 run 后已写事件保留，`output.md` 带 aborted 标记。
  - legacy run（三列 NULL）返回 `ioStatus=legacy`。
  - 文件删除后返回 `ioStatus=missing`。
  - `/graph` 响应不包含 input/output 大文本，节点/边数量不变。
  - 事件分页 offset/limit 正确，坏行不导致 500。
  - 产物节点能通过 `PRODUCES` 边反查到产出 run。
- **API 冒烟（`scripts/smoke-api.ts`）**
  - 跑完阶段 0 后 GET run 详情与 events，断言内容非空。
- **UI 冒烟（`scripts/ui-check.ts`）**
  - 点产物节点、运行节点、AC 节点各打开一次抽屉，断言分区可见、无 console error。
  - 确认图下方不再渲染 `node-panel`。

## 11. 实施拆分（高层）

1. DB 迁移 + 存储层（run I/O 路径、写入器、20MB 上限）。
2. 适配器 raw 事件透传 + engine 写文件。
3. 运行详情/事件分页 API（产物 → run 复用现有 `PRODUCES` 边）。
4. 抽屉组件与图交互改造，移除下方 node-panel。
5. 测试、API/UI 冒烟、文档回写。
