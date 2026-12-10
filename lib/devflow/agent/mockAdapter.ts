// lib/devflow/agent/mockAdapter.ts
// Mock 适配器：不消耗额度，确定性产出各阶段草稿，用于演示与自测。

import { AgentAdapter, AgentEvent, AgentInput, AgentResult } from "./AgentAdapter";
import { ContractNode, ResultContract } from "../types";

type MockOutput = { content: string; contract: ResultContract };

export class MockAdapter implements AgentAdapter {
  kind = "mock" as const;

  async *run(input: AgentInput): AsyncGenerator<AgentEvent, AgentResult> {
    yield { type: "started", role: input.role, stage: input.stage };
    yield { type: "log", content: `[mock] ${input.role}@阶段${input.stage} 开始执行` };
    await delay(10);
    const { content, contract } = buildMockOutput(input);
    yield { type: "artifact_proposed", artifactType: contract.artifact?.type ?? input.role };
    yield { type: "log", content: `[mock] 已生成草稿，等待人工确认` };
    return {
      content,
      contract,
      sessionId: `mock-${input.requirementId}-${input.stage}-${input.role}`,
      sessionCreated: true,
    };
  }
}

function buildMockOutput(input: AgentInput): MockOutput {
  const raw = extractRawInput(input.prompt) || "（未提供需求原文）";
  const ac = extractSection(input.prompt, "AC") || "（未提供 AC）";
  switch (input.stage) {
    case 0:
      return stage0(raw);
    case 1:
      return stage1(raw);
    case 2:
      return stage2(raw, ac);
    case 3:
      return stage3(ac, input);
    case 4:
      return stage4(input);
    case 5:
      return stage5();
    case 6:
      return stage6();
    case 7:
      return stage7();
    case 8:
      return stage8();
    default:
      return {
        content: `阶段 ${input.stage} 的 mock 输出。`,
        contract: {
          type: input.role,
          overview: "mock",
          artifacts: [
            {
              type: `stage${input.stage}_output`,
              content: `阶段 ${input.stage} 的 mock 输出。`,
            },
          ],
          nodes: [],
        },
      };
  }
}

function stage0(raw: string): MockOutput {
  const content = `## 业务场景

用户提出：${raw}

- 谁：需求提出者本人（单机工作台）。
- 什么情况下：需要一个可查询、可回放的研发流程，避免跳阶段和状态散落。
- 为什么：把流程状态外置，用系统卡点替代人工自觉。

## 需求理解

- 要做什么：按九阶段状态机驱动需求推进，关键产物落盘，卡点强制人工确认。
- 不做什么：不做多人协作、通用 BPM、云端多租户。
- 验收看什么：阶段不可跳、产物可追溯、卡点不可绕过。

## 口径缺口

| 缺口 | 我的判断 | 需要谁定 |
|------|---------|---------|
| 使用范围 | 单机个人工作台 | 用户 |
| Agent 程度 | Mock 先跑通，再接真实 CLI | 用户 |
`;
  return {
    content,
    contract: {
      type: "product",
      overview: "需求理解草稿已生成",
      artifacts: [{ type: "requirement_understanding", content }],
      nodes: [
        {
          type: "hint",
          title: "口径缺口：使用范围与 Agent 程度",
          body: "使用范围 / Agent 程度需用户拍板",
        },
      ],
    },
  };
}

function stage1(raw: string): MockOutput {
  const content = `## 功能点描述

### 触发
- 入口：控制台新建需求
- 权限：本机用户
- 前置状态：无

### 输入
- 一句话需求：${raw}

### 处理流程
1. 管理者创建流程实例
2. 产品角色澄清并产出 AC
3. 用户确认 AC 后进入实现

### 输出
- 成功：AC 草案落盘
- 失败：保留已填写内容并提示

### 数据变更
| 表 | 操作 | 字段 | 规则 |
|----|------|------|------|
| requirements | INSERT | title/raw_input | 非空 |

## 正常流程
- AC1: 用户输入一句话需求 → 系统创建需求实例并进入阶段 0
- AC2: 用户确认 AC → 系统允许进入实现阶段
- AC3: 用户确认卡点 → 系统推进到下一阶段

## 边界
- B1: 空需求原文 → 系统拒绝创建
- B2: 用户跳过阶段 → 系统要求填写理由

## 异常
- E1: Agent 超时 → 系统保留阶段状态并允许重试
- E2: 产物已确认 → 系统拒绝原地修改

## 待确认项
- 无
`;
  return {
    content,
    contract: {
      type: "product",
      overview: "AC 初稿已生成",
      artifacts: [{ type: "ac", content }],
      nodes: acNodesFrom(content, "todo"),
    },
  };
}

function stage2(raw: string, ac: string): MockOutput {
  const impact = `## 影响面清单

| 受影响功能 | 影响方式 | 验证方式 | 是否回归 |
|-----------|---------|---------|---------|
| 旧编排台首页 | 被新 Dashboard 替换 | 打开首页/详情 | 是 |
| 旧 /api/chat | 由 agent-runs SSE 替代 | Mock 全流程 | 是 |
| 需求记录 Markdown | 新增 AC 覆盖/证据链章节 | 渲染文档核对 | 是 |
`;
  const acWithRegression = `${ac}

#### 回归范围（来自《影响面清单》）
- R1 旧编排台首页 → 打开首页/详情不报错 → 正常渲染
- R2 旧 /api/chat → Mock 全流程 → 阶段可推进
- R3 需求记录 Markdown → 核对章节 → 含 AC 覆盖/证据链
`;
  return {
    content: `${impact}\n${acWithRegression}`,
    contract: {
      type: "product",
      overview: "影响面清单与回归范围已生成",
      artifacts: [
        { type: "impact_analysis", content: impact },
        { type: "ac", content: acWithRegression },
      ],
      nodes: acNodesFrom(acWithRegression, "todo"),
    },
  };
}

function stage3(ac: string, input: AgentInput): MockOutput {
  const intent = extractLine(input.prompt, "本次工作单元") || "实现全部 AC";
  const content = `## 任务拆解

- ${intent}

## 自测报告

| AC | 验证方式 | 结果 |
|----|----------|------|
| AC1 | 单元测试 | ✅ |
| AC2 | 冒烟 | ✅ |
| B1 | 边界断言 | ✅ |
| E1 | 异常注入 | ✅ |

自测通过。本次只改与需求相关文件。
`;
  return {
    content,
    contract: {
      type: "implementer",
      overview: `已完成：${intent}`,
      artifacts: [{ type: "self_test_report", content }],
      nodes: [
        {
          type: "fact",
          title: `已实现：${intent.slice(0, 80)}`,
          body: `基于 AC 完成实现与自测。AC 摘要：${ac.slice(0, 200)}`,
          evidence: [
            {
              file: "src/mock-change.ts",
              line: 1,
              command: "pnpm test",
              result: "all passed",
            },
          ],
        },
        {
          type: "decision",
          title: "实现方式：最小改动",
          body: "只改与本次需求相关的文件，不重构旧代码。",
        },
      ],
    },
  };
}

function stage4(input: AgentInput): MockOutput {
  if (input.role === "reviewer") {
    const content = `| 位置 | 问题 | 严重程度 |
|------|------|----------|
| 无 | 未发现质量问题 | 无 |
`;
    return {
      content,
      contract: {
        type: "reviewer",
        overview: "代码质量审查完成，无问题",
        artifacts: [{ type: "review_list", content }],
        nodes: [],
      },
    };
  }
  if (input.role === "dba") {
    const content = `| 位置 | 问题 | 严重程度 |
|------|------|----------|
| 无 | 无数据库变更 | 无 |
`;
    return {
      content,
      contract: {
        type: "dba",
        overview: "DBA 审查完成，无问题",
        artifacts: [{ type: "review_list", content }],
        nodes: [],
      },
    };
  }
  const content = `| AC 编号 | 问题 | 严重程度 |
|--------|------|----------|
| 无 | 全部满足 | 无 |
`;
  return {
    content,
    contract: {
      type: "verifier",
      overview: "验收完成，未发现缺陷",
      artifacts: [{ type: "defect_list", content }],
      nodes: [],
    },
  };
}

function stage5(): MockOutput {
  const content = `## 门禁结果

| 项 | 结果 | 判据 |
|----|------|------|
| AC 全绿 | ✅ | AC1/AC2/AC3 + B/E 全部通过 |
| 冒烟通过 | ✅ | 首页/详情/Mock 流程可打开 |
| 回归范围全绿 | ✅ | R1–R3 全部通过 |
| 回归是否用最终代码复核 | 是 | 对抗后未再改动 |

结论：门禁全绿，可以进入人工验证。
`;
  return {
    content,
    contract: {
      type: "verifier",
      overview: "门禁三项全绿",
      artifacts: [{ type: "gate_results", content }],
      nodes: [
        {
          type: "fact",
          title: "门禁全绿",
          body: "AC / 冒烟 / 回归均通过，且回归用最终代码复核",
          evidence: [{ command: "pnpm test", result: "all passed" }],
        },
      ],
    },
  };
}

function stage6(): MockOutput {
  const content = `# 人工验证清单

## 前置条件
- 本地已启动控制台
- 已准备测试需求

## 操作步骤与期望结果

| # | 操作步骤 | 期望结果 | 实际结果 | 勾选 |
|---|---------|---------|---------|------|
| 1 | 打开 Dashboard，进入需求详情 | 页面展示九阶段时间线 | | [ ] |
| 2 | 在阶段 0 点「运行 Agent」 | 流式输出出现，生成需求理解草稿 | | [ ] |
| 3 | 在卡点回复「确认」 | 阶段 0 变 approved，可进入阶段 1 | | [ ] |

## 已知不验项
- 无
`;
  return {
    content,
    contract: {
      type: "verifier",
      overview: "人工验证清单已生成，勾选栏留空",
      artifacts: [{ type: "manual_test_checklist", content }],
      nodes: [
        {
          type: "hint",
          title: "人工验证清单勾选栏只能由人填写",
          body: "系统不得代填",
        },
      ],
    },
  };
}

function stage7(): MockOutput {
  const material = `# 提测材料

- 人工验证清单：见 workspace/人工验证清单.md
- 已知限制：Mock 适配器仅用于演示
- 回归面：R1–R3
- 部署前置：无 SQL / 无配置变更
`;
  const conclusion = `# 测试准出结论

- 准出结论：测试已明确准出（mock 记录）
- 已知缺陷：全部关闭
- 遗留项：无
`;
  return {
    content: `${material}\n${conclusion}`,
    contract: {
      type: "verifier",
      overview: "提测材料与准出结论已生成",
      artifacts: [
        { type: "release_material", content: material },
        { type: "release_conclusion", content: conclusion },
      ],
      nodes: [
        {
          type: "decision",
          title: "测试已准出",
          body: "准出结论已落盘（mock）",
        },
      ],
    },
  };
}

function stage8(): MockOutput {
  const merge = `# 合并核对

- 代码已合入目标分支：是（mock）
- 复核最终版（含准出后修复）：是
`;
  const sql = `# SQL 合规

- 无 DDL / 无配置变更
- 幂等：N/A
- 顺序：N/A
- 目标库：N/A
- 已挂 bundle：N/A
`;
  const deploy = `# 部署变更清单

## 数据库变更
无需变更

## Nacos 配置变更
无需变更

## 菜单/权限变更
无需变更

## 定时任务变更
无需变更

## 字典变更
无需变更

## 用户/角色变更
无需变更

## 代码变更摘要
| 模块 | 变更文件 | 变更说明 |
|------|---------|---------|
| devflow | 新增九阶段控制台 | 本次需求 |
`;
  return {
    content: `${merge}\n${sql}\n${deploy}`,
    contract: {
      type: "implementer",
      overview: "上车核对完成",
      artifacts: [
        { type: "merge_check", content: merge },
        { type: "sql_compliance", content: sql },
        { type: "deploy_change_list", content: deploy },
      ],
      nodes: [
        {
          type: "decision",
          title: "上车核对通过",
          body: "代码已合并 + SQL 合规",
        },
      ],
    },
  };
}

// ===== 工具 =====

function acNodesFrom(content: string, status: string): ContractNode[] {
  const out: ContractNode[] = [];
  for (const line of content.split(/\r?\n/)) {
    const m = line.match(/^\s*[-*]\s*(AC|B|E|R)\d*[:：]\s*(.+)$/);
    if (m) {
      out.push({
        type: "ac",
        title: `${m[1]}${m[1] === "AC" ? "：" : ""}${m[2].slice(0, 100)}`,
        body: m[2],
        status,
        evidence: [],
      });
    }
  }
  return dedupe(out);
}

function dedupe(nodes: ContractNode[]): ContractNode[] {
  const seen = new Set<string>();
  return nodes.filter((n) => {
    const k = n.title;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function extractRawInput(prompt: string): string {
  const m = prompt.match(/需求原文[:：]\s*([\s\S]*?)(?:\n\n|$)/);
  return m?.[1]?.trim() ?? "";
}

function extractSection(prompt: string, label: string): string {
  const re = new RegExp(`${label}[:：]\\s*([\\s\\S]*?)(?:\\n\\n|$)`);
  return prompt.match(re)?.[1]?.trim() ?? "";
}

function extractLine(prompt: string, label: string): string {
  const m = prompt.match(new RegExp(`${label}[:：]\\s*(.+)`));
  return m?.[1]?.trim() ?? "";
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
