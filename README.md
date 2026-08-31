# AI Coding Orchestrator

多角色 AI 协作工具。把「AI Coding 标准化流程」产品化：用户以一句话需求为起点，管理者调度多个 AI 角色协作完成研发流程，关键产出（桩）强制落盘，每个阶段有明确卡点。

核心命题：**聊天框是表象，桩（stakes）和卡点（checkpoints）才是实质。**

## 定位

- **管理者是唯一中枢**：调度角色、监督桩落盘、把用户自然语言输入规整为标准格式、路由插话
- **角色 = 独立 Claude Code 会话**：每个角色一个 `--session-id`，上下文天然隔离，角色间不直接通信，桩是唯一持久媒介
- **桩 = requirement-tracker 体系**：`需求记录.md` + `部署变更清单.md` 按角色分章节落盘
- **总览总结**：所有角色输出由 AI 生成【总览】可理解总结，角色窗口显示完整版
- **自动修复**：对抗验证发现中/高危问题 → 自动让实现角色修复（默认 3 轮，`fixRounds` 可配置），3 轮后仍有问题交用户确认

## 角色

内置角色（**可在编排配置中自定义/新增角色及权限**）：

| 角色 | 权限 | 职责 |
|------|------|------|
| 产品角色 | none（纯对话） | 需求澄清（≤3 问/轮）、出 AC 草案、停等确认 |
| 实现角色 | write（可改代码 + 跑验证） | 读 AC 在绑定代码库写代码 + 自测 |
| 验收角色 | read | 逐条核对 AC，出验收清单 |
| Review | read | 代码质量审查，出问题清单 |
| DBA | read | 数据库变更评估 |

权限：`none`=纯对话不绑代码库 / `read`=只读+绑代码库 / `write`=可改码+跑验证。对抗角色顺序、自动修复轮次、卡点位置均可配置（见[编排配置](#编排配置configorchestratorjson)）。

## 架构

```
┌─────────────────────────────────────────────────┐
│  UI（Next.js App Router + SSE 流式）            │
│   侧边栏（代码库区 + 需求列表） / 总览 / 角色窗口 │
└──────────────────────┬──────────────────────────┘
                       │ 统一输入（永远发给管理者）
┌──────────────────────▼──────────────────────────┐
│  Manager（stage 驱动状态机：澄清→…→卡点→对抗→完成）│
└───────┬────────────────────────────┬────────────┘
        │ talkToRole                  │ 桩读写
┌───────▼───────┐            ┌────────▼──────────┐
│ AIClient      │            │ Storage           │
│ ClaudeCodeClient│          │ FileStorage       │
│ (fs.exe 子进程)│            │ (docs 落盘)       │
└───────┬───────┘            └────────┬──────────┘
        │ --session-id / --resume     │ docs/<月>/<需求>/
        │ --add-dir 绑定代码库         │   需求记录.md
        │ --permission-mode           │   部署变更清单.md
        ▼                             ▼
   Claude Code headless            本地文件系统
```

- **AI 调用层**：不是 API SDK，而是直接拉起 Claude Code headless 子进程（本机 `fs.exe`），给输入、监听 stream-json 输出。每个角色一个独立会话
- **存储层**：桩文档 + 消息落盘到 `docs/<月份>/<需求名>/`，团队可复制流程

## 运行

### 前置条件

- Node.js 18.18+（实测 22）
- pnpm 11+
- 本机已安装 Claude Code（可执行文件名可能是 `claude` 或 `fs`，用 `CC_BIN` 指定）

### 安装

```bash
pnpm install
```

### 配置

复制 `.env.example` 为 `.env.local` 并按需修改：

| 变量 | 说明 | 默认 |
|------|------|------|
| `CC_BIN` | Claude Code 可执行文件路径 | 本机 fs.exe |
| `CC_TIMEOUT_MS` | CC 子进程超时（毫秒） | 600000（10 分钟） |
| `STORAGE_ROOT` | 桩文档根目录 | `./docs` |
| `PORT` | 服务端口 | 3000 |

### 启动

```bash
pnpm dev        # 开发（http://localhost:3000）
pnpm build      # 构建
pnpm start      # 生产运行
```

### 编排配置（config/orchestrator.json）

角色、提示词、消息模板、流程全部可配置，改完**无需改代码**（侧边栏「⚙ 编排配置」可视化编辑，或直接改文件）：

```json
{
  "roles": {
    "product":  { "systemPrompt": "…", "permission": "none" },
    "implementer": { "systemPrompt": "…", "permission": "write" },
    "security_review": { "systemPrompt": "…", "permission": "read" }
  },
  "templates": { "new_requirement": "…", "review_verifier": "…", "auto_fix": "…" },
  "flow": {
    "fixRounds": 3,
    "stages": [
      { "id": "clarify", "type": "role", "role": "product", "until": "ac", "enter": "new_requirement" },
      { "id": "confirm-ac", "type": "checkpoint", "editRole": "product", "prompt": "prompt_confirm_ac", "editPrompt": "ac_modify" },
      { "id": "implement", "type": "role", "role": "implementer", "until": "selfTest", "enter": "implement_start" },
      { "id": "confirm-selftest", "type": "checkpoint", "editRole": "implementer", "prompt": "prompt_confirm_selftest", "editPrompt": "fix_self_test" },
      { "id": "review", "type": "review", "roles": ["verifier", "reviewer", "dba", "security_review"], "autofix": { "role": "implementer", "goto": "confirm-selftest" } },
      { "id": "confirm-verdict", "type": "checkpoint", "editRole": "implementer", "prompt": "prompt_confirm_verdict", "editPrompt": "fix_from_verdict" },
      { "id": "done", "type": "done" }
    ]
  }
}
```

**角色（可新增自定义）**：

| 项 | 说明 |
|----|------|
| `roles.<name>.systemPrompt` | 角色 system prompt（传给 CC 的 `--system-prompt`） |
| `roles.<name>.permission` | `none`=纯对话不绑代码库 / `read`=只读+绑代码库 / `write`=可改码+跑验证 |

**流程阶段（`flow.stages`，顺序执行，可任意增删/排序）**：

| type | 语义 |
|------|------|
| `role` | 拉起单角色对话；`until: ac`（出 AC 推进）/ `until: selfTest`（出自测推进）/ 无 until（用户确认推进）；`enter` 可选：进入该阶段自动给角色发首轮消息的模板 key（无则等用户发消息） |
| `review` | 串行拉起 `roles` 数组对抗；`autofix` 可选：发现中高危自动让 role 修复后跳 `goto` 阶段重新确认 |
| `checkpoint` | **人工确认节点**：可插在任何位置，停住强制等人工确认；给修改意见时原地转 `editRole` 角色改 |
| `done` | 流程结束 |

`templates.*` 为管理者拼给角色的指令 / 卡点提示，`{var}` 占位在发送时替换。删掉 `config/orchestrator.json` 即回退内置默认。

### 使用流程

1. **添加代码库**（可选）：侧边栏「代码库」区添加业务代码库绝对路径
2. **新建需求**：输入一句话需求（会自动绑定选中的代码库），发送
3. **澄清**：产品角色反问澄清，回答后继续，直到出 AC 草案 → 卡点确认
4. **实现**：确认 AC 后，实现角色读 AC 改代码 + 自测
5. **对抗**：验收/Review/DBA 逐项审查，发现中/高危自动进入修复循环（限 3 轮）
6. **完成**：所有卡点通过，需求记录与部署变更清单落盘

## 目录结构

```
app/
  page.tsx              # 三层界面（侧边栏/总览/角色窗口）+ SSE + 编排配置弹窗
  api/
    chat/route.ts       # 对话入口（SSE 流式）
    requirements/       # 需求列表/详情/改绑
    codebases/          # 全局代码库管理
    orchestrator/       # 编排配置读写（编辑器用）
lib/
  ai/
    AIClient.ts         # AI 调用抽象
    claudeCodeClient.ts # Claude Code 子进程实现
  storage/
    Storage.ts          # 桩存储抽象
    fileStorage.ts      # 本地文件实现
  manager/
    stateMachine.ts     # 管理者状态机（核心，配置驱动）
    docBuilder.ts       # 需求记录.md 渲染
  config/
    orchestrator.ts     # 编排配置：内置默认/加载合并/模板渲染/保存
  roles/                # 各角色输出解析（提示词在 config/orchestrator.json）
config/
  orchestrator.json     # 编排配置（角色提示词/消息模板/流程，可编辑）
docs/                   # 桩文档（需求记录/部署变更清单）
```

## 技术栈

Next.js 16（App Router）· React 19 · TypeScript 7 · pnpm 11 · react-markdown 10 · remark-gfm 4

## 相关

- 「AI Coding 标准化流程」文档见 mss-server 仓库：`AI Coding 标准化流程.md`
