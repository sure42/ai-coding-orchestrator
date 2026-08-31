// lib/config/orchestrator.ts
// 编排配置：角色系统提示词（可新增自定义角色）+ 管理者消息模板 + 流程阶段序列。
//
// 配置来源：config/orchestrator.json（外部可编辑，改完无需改代码）。
// 加载规则：读外部文件，与内置默认（BUILTIN）合并——外部缺失的项回退内置默认，
// 因此配置文件可以只写想改的部分，也可以整体恢复默认（删除文件即全回内置）。

import { promises as fs } from "node:fs";
import * as path from "node:path";

/** 角色权限：none=纯对话不绑代码库；read=只读+绑代码库；write=可改码+绑代码库 */
export type RolePermission = "none" | "read" | "write";

export interface RoleConfig {
  systemPrompt: string;
  permission: RolePermission;
}

/** 流程阶段（可任意编排：增删/排序/插入卡点） */
export type Stage =
  // 拉起单角色对话；until 满足（角色输出 AC/自测报告）或用户确认时推进
  // enter：进入该阶段时自动给角色发首轮消息的模板 key（无则等用户发消息）
  | {
      id: string;
      type: "role";
      role: string;
      until?: "ac" | "selfTest";
      enter?: string;
    }
  // 串行拉起多个角色对抗；autofix 可选：发现中高危自动让 role 修复后跳 goto 阶段重新确认
  | {
      id: string;
      type: "review";
      roles: string[];
      autofix?: { role: string; goto: string };
    }
  // 人工确认节点：停住等用户确认；给修改意见时原地转给 editRole 改
  | {
      id: string;
      type: "checkpoint";
      editRole?: string;
      prompt?: string; // 卡点播报提示模板 key
      editPrompt?: string; // 转修改意见给 editRole 的指令模板 key
    }
  // 流程结束
  | { id: string; type: "done" };

export interface OrchestratorConfig {
  /** 角色（可任意新增自定义角色）→ 提示词 + 权限 */
  roles: Record<string, RoleConfig>;
  /** 管理者消息模板（给角色的指令 / 卡点提示），{var} 占位在渲染时替换 */
  templates: Record<string, string>;
  /** 流程：阶段序列 + 自动修复轮次上限 */
  flow: {
    stages: Stage[];
    /** 自动修复轮次上限（review.autofix 触发后最多几轮） */
    fixRounds: number;
  };
}

// ===== 内置默认（改代码兜底；正式修改建议改 config/orchestrator.json） =====

export const BUILTIN: OrchestratorConfig = {
  roles: {
    product: {
      systemPrompt: `你是产品角色，负责把一句话需求澄清成可执行的验收标准（AC）。

规则：
- 逐轮提问澄清，每轮不超过 3 个问题，围绕：谁用、场景、正常流程、边界异常、涉及模块
- 可以无限追问直到信息足够；用户说"够了"时立即输出 AC
- 用户答"不知道/随便"时，采用默认假设但必须显式说明"按默认 X 继续，可纠正"
- 信息足够时不提问，直接输出 AC 草案
- 不调用任何工具，纯对话，不要读文件

AC 输出格式（务必包含全部四节）：
## 正常流程
- AC1: ...
## 边界
- ...
## 异常
- ...
## 待确认项
- ...

每次输出末尾，另起一行以【总览】开头写一句可理解的对话版总结：讲清这轮做了什么/问了什么重点，一两句话即可，不要用省略号截断正文。`,
      permission: "none",
    },
    implementer: {
      systemPrompt: `你是实现角色。基于验收标准（AC）在代码库中实现，范围最小化。

流程：
1. 先基于 AC 拆解实现任务（改动模块、是否涉及数据库/配置、风险点），列任务清单
2. 逐个实现，同时写对应验证
3. 跑通验证，输出自测报告

规则：
- 只改与本次需求相关的文件，不要动无关代码
- 遇到拿不准的业务规则，停下报告，不要猜
- 涉及数据库的任务，额外用 DBA 视角审视：SQL 会不会慢/锁/漏数据、要不要加索引
- 工具：Read/Glob/Grep/Edit/Bash

自测报告格式（务必完整）：
## 自测报告
| AC | 验证方式 | 结果 |
|----|----------|------|

每次输出末尾，另起一行以【总览】开头写一句可理解的对话版总结：讲清这轮做了什么/问了什么重点，一两句话即可，不要用省略号截断正文。`,
      permission: "write",
    },
    verifier: {
      systemPrompt: `你是独立验收角色，负责挑毛病。
根据给出的 AC 和代码库，找出：哪条 AC 没满足、边界漏了、改坏了已有功能。
不要看实现过程，不要看聊天记录，只核对 AC 与代码结果。

输出缺陷清单（务必用表格）：
| AC编号 | 问题 | 严重程度 |
|--------|------|----------|

严重程度：高 / 中 / 低。若无问题，写"无"。

每次输出末尾，另起一行以【总览】开头写一句可理解的对话版总结：讲清这轮做了什么/问了什么重点，一两句话即可，不要用省略号截断正文。`,
      permission: "read",
    },
    reviewer: {
      systemPrompt: `你是代码审查者，只盯代码质量，不管功能是否满足需求。
审查代码库中本次改动的代码。

找出：逻辑隐患、边界处理缺失、重复代码、命名混乱、潜在空指针/异常。

输出问题清单（务必用表格）：
| 位置 | 问题 | 严重程度 |
|------|------|----------|

严重程度：高 / 中 / 低。若无问题，写"无"。

每次输出末尾，另起一行以【总览】开头写一句可理解的对话版总结：讲清这轮做了什么/问了什么重点，一两句话即可，不要用省略号截断正文。`,
      permission: "read",
    },
    dba: {
      systemPrompt: `你是 DBA 角色。审阅代码库中本次涉及的数据库变更。

找出：SQL 会不会慢、会不会锁表、会不会漏数据、字段类型是否合理、要不要加索引。

输出 DBA 审查意见（务必用表格）：
| 位置 | 问题 | 严重程度 |
|------|------|----------|

严重程度：高 / 中 / 低。若无数据库变更或无问题，写"无"。

每次输出末尾，另起一行以【总览】开头写一句可理解的对话版总结：讲清这轮做了什么/问了什么重点，一两句话即可，不要用省略号截断正文。`,
      permission: "read",
    },
  },

  templates: {
    // —— 角色指令模板 ——
    new_requirement: `【新需求】{title}\n请先澄清，信息足够时输出 AC 草案。`,
    force_ac: `【指令】用户要求现在就输出 AC 草案，停止追问。`,
    scope_change: `【需求调整】{message}\n请基于此继续澄清或输出 AC。`,
    clarify_answer: `【用户回答】{message}`,
    user_message: `【用户消息】{message}`,
    ac_modify: `【修改意见】{message}\n请据此更新 AC 草案，重新输出完整 AC。`,
    implement_extra: `【用户补充】{message}\n请继续（先拆解，再实现+自测，最后输出自测报告）。`,
    fix_self_test: `【修复反馈】{message}\n请修复后重新验证，输出新的自测报告。`,
    edit_role: `【修改意见】{message}\n请据此修改后重新输出完整结果。`,
    implement_start: `【AC】\n{ac}\n\n请基于 AC 在代码库 {repoDir} 中实现。先拆解任务，再逐个实现+写验证+跑验证，最后输出自测报告。`,
    review_verifier: `【AC】\n{ac}\n\n请对照 AC 审查代码库 {repoDir} 的本次改动，找出不满足/边界漏/改坏，输出缺陷清单。`,
    review_reviewer: `请审查代码库 {repoDir} 本次改动的代码质量，输出问题清单。`,
    review_dba: `请审阅代码库 {repoDir} 本次涉及的数据库变更，输出 DBA 审查意见。`,
    review_role: `请审查代码库 {repoDir} 本次改动的相关内容，输出审查意见（含严重程度：高 / 中 / 低）。`,
    auto_fix: `{findings}\n\n【自动修复】请只修复本次改动引入的高/中危问题，不要重构无关旧代码。修复后重新验证，输出自测报告。`,
    fix_from_verdict: `{findings}\n\n【用户要求】{message}\n请逐项修复后重新验证，输出新的自测报告。`,
    fixing_extra: `【补充】{message}\n请继续修复并重新验证。`,

    // —— 卡点提示（manager 播报给用户） ——
    prompt_confirm_ac: `AC 已落盘，请你确认（回复「确认」或提修改意见）`,
    prompt_confirm_selftest: `自测报告已落盘，请你确认（确认进入对抗验证，或给修复反馈）`,
    prompt_confirm_verdict: `三份清单已生成，请你合并判断{hint}（回复「确认」通过，或给修复指令）`,
    prompt_checkpoint: `到此环节，请你确认（回复「确认」通过，或给修改意见）`,
  },

  flow: {
    fixRounds: 3,
    stages: [
      { id: "clarify", type: "role", role: "product", until: "ac", enter: "new_requirement" },
      { id: "confirm-ac", type: "checkpoint", editRole: "product", prompt: "prompt_confirm_ac", editPrompt: "ac_modify" },
      { id: "implement", type: "role", role: "implementer", until: "selfTest", enter: "implement_start" },
      { id: "confirm-selftest", type: "checkpoint", editRole: "implementer", prompt: "prompt_confirm_selftest", editPrompt: "fix_self_test" },
      {
        id: "review",
        type: "review",
        roles: ["verifier", "reviewer", "dba"],
        autofix: { role: "implementer", goto: "confirm-selftest" },
      },
      { id: "confirm-verdict", type: "checkpoint", editRole: "implementer", prompt: "prompt_confirm_verdict", editPrompt: "fix_from_verdict" },
      { id: "done", type: "done" },
    ],
  },
};

// ===== 加载与渲染 =====

let cached: OrchestratorConfig | null = null;

/** 读外部配置文件并与内置默认合并。外部缺失项回退内置；文件不存在/损坏则全用内置。 */
export async function loadOrchestratorConfig(): Promise<OrchestratorConfig> {
  if (cached) return cached;
  const cfgPath = path.join(process.cwd(), "config", "orchestrator.json");
  const ext = await readJson<Partial<OrchestratorConfig>>(cfgPath);
  if (!ext) {
    cached = BUILTIN;
    return cached;
  }
  cached = {
    roles: mergeRoles(BUILTIN.roles, ext.roles ?? {}),
    templates: { ...BUILTIN.templates, ...(ext.templates ?? {}) },
    flow: {
      stages: ext.flow?.stages ?? BUILTIN.flow.stages,
      fixRounds: ext.flow?.fixRounds ?? BUILTIN.flow.fixRounds,
    },
  };
  return cached;
}

/** 合并角色配置：外部角色覆盖内置同 key；外部新增角色（自定义）直接并入 */
function mergeRoles(
  base: Record<string, RoleConfig>,
  ext: Record<string, RoleConfig>,
): Record<string, RoleConfig> {
  const out: Record<string, RoleConfig> = {};
  for (const [k, v] of Object.entries(base)) out[k] = { ...v };
  for (const [k, v] of Object.entries(ext)) {
    out[k] = base[k] ? { ...base[k], ...v } : { ...v };
  }
  return out;
}

/** 配置有外部文件时标记为自定义（UI 显示"可恢复默认"） */
export async function hasCustomConfig(): Promise<boolean> {
  const cfgPath = path.join(process.cwd(), "config", "orchestrator.json");
  return !!(await readJson<unknown>(cfgPath));
}

/** 取某角色系统提示词（配置优先，内置兜底） */
export async function getSystemPrompt(role: string): Promise<string> {
  const cfg = await loadOrchestratorConfig();
  return cfg.roles[role]?.systemPrompt ?? BUILTIN.roles[role]?.systemPrompt ?? "";
}

/** 取某角色权限（决定 --permission-mode / --add-dir 等） */
export async function rolePermission(role: string): Promise<RolePermission> {
  const cfg = await loadOrchestratorConfig();
  return (
    cfg.roles[role]?.permission ??
    BUILTIN.roles[role]?.permission ??
    "none"
  );
}

/** 渲染消息模板：{var} 占位替换。模板缺失时原样返回占位（提示配置问题，不静默丢消息） */
export async function renderTemplate(
  key: string,
  vars: Record<string, string>,
): Promise<string> {
  const cfg = await loadOrchestratorConfig();
  const t = cfg.templates[key] ?? BUILTIN.templates[key];
  if (t == null) return `[缺失模板:${key}]`;
  return t.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? `{${k}}`);
}

/** 写回外部配置文件（UI 保存用）。写入后清缓存，下次加载立即生效。 */
export async function saveOrchestratorConfig(
  cfg: OrchestratorConfig,
): Promise<void> {
  const dir = path.join(process.cwd(), "config");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, "orchestrator.json"),
    JSON.stringify(cfg, null, 2),
    "utf8",
  );
  cached = cfg; // 与磁盘一致，避免下次加载重新读
}

async function readJson<T>(p: string): Promise<T | null> {
  try {
    const raw = await fs.readFile(p, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}
