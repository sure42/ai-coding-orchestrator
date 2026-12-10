// lib/devflow/stages.ts
// 九阶段定义（来源：材料包 02-流程原文 / 03-阶段口令）与硬规则。

import { StageDef, StageStatus, DevflowError } from "./types";

export const STAGES: StageDef[] = [
  {
    stage: 0,
    id: "understanding",
    name: "需求理解",
    description: "业务场景 / 需求理解 / 口径缺口；不碰代码，等人确认理解。",
    artifacts: ["requirement_understanding"],
    checkpoint: "confirm_understanding",
    defaultRole: "product",
    promptKey: "stage0_understanding",
  },
  {
    stage: 1,
    id: "clarify-ac",
    name: "澄清 + AC 初稿",
    description: "产品角色逐轮澄清（≤3 问/轮），产出功能点描述 + AC 初稿。",
    artifacts: ["ac"],
    defaultRole: "product",
    promptKey: "stage1_clarify",
  },
  {
    stage: 2,
    id: "impact",
    name: "现状分析 + 影响面",
    description: "读现有实现与调用方，产出影响面清单，把回归范围并入 AC。",
    artifacts: ["impact_analysis", "ac"],
    requiredAtCheckpoint: ["ac", "impact_analysis"],
    checkpoint: "confirm_ac",
    defaultRole: "product",
    promptKey: "stage2_impact",
  },
  {
    stage: 3,
    id: "implement",
    name: "实现 + 自测",
    description: "按 AC 拆 intent 循环实现，采集变更集，输出自测报告。",
    artifacts: ["task_breakdown", "self_test_report"],
    requiredAtCheckpoint: ["self_test_report"],
    checkpoint: "confirm_self_test",
    defaultRole: "implementer",
    promptKey: "stage3_implement",
  },
  {
    stage: 4,
    id: "review",
    name: "对抗验证",
    description: "验收 / Review / DBA 独立并行审查；中高危自动修复。",
    artifacts: ["defect_list", "review_list"],
    requiredAtCheckpoint: ["defect_list"],
    checkpoint: "judge_defects",
    defaultRole: "verifier",
    reviewRoles: ["verifier", "reviewer", "dba"],
    promptKey: "stage4_review",
  },
  {
    stage: 5,
    id: "gate",
    name: "门禁",
    description: "AC 全绿 + 冒烟通过 + 回归范围全绿，且需用最终代码复核。",
    artifacts: ["gate_results"],
    checkpoint: "approve_gate",
    defaultRole: "verifier",
    promptKey: "stage5_gate",
  },
  {
    stage: 6,
    id: "manual-test",
    name: "人工验证",
    description: "产出人工验证清单；勾选栏只能由人填，全勾且无未处置项才通过。",
    artifacts: ["manual_test_checklist"],
    checkpoint: "confirm_manual_test",
    defaultRole: "verifier",
    promptKey: "stage6_manual",
  },
  {
    stage: 7,
    id: "release",
    name: "提测与准出",
    description: "备齐提测材料；等待测试明确准出，开发侧不主导节奏。",
    artifacts: ["release_material", "release_conclusion"],
    requiredAtCheckpoint: ["release_conclusion"],
    checkpoint: "confirm_release",
    defaultRole: "verifier",
    promptKey: "stage7_release",
  },
  {
    stage: 8,
    id: "merge",
    name: "上车",
    description: "核对代码已合并 + SQL 合规；完成后需求归档。",
    artifacts: ["merge_check", "sql_compliance", "deploy_change_list"],
    requiredAtCheckpoint: ["merge_check", "sql_compliance"],
    checkpoint: "confirm_merge",
    defaultRole: "implementer",
    promptKey: "stage8_merge",
  },
];

export function getStageDef(stage: number): StageDef {
  const def = STAGES.find((s) => s.stage === stage);
  if (!def) throw new DevflowError(`阶段号非法: ${stage}`, 400, "INVALID_STAGE");
  return def;
}

export function assertStageNumber(stage: number): void {
  if (!Number.isInteger(stage) || stage < 0 || stage > 8) {
    throw new DevflowError(`阶段号必须是 0-8 的整数`, 400, "INVALID_STAGE");
  }
}

/** 上一阶段必须 approved 或 skipped（带理由），否则不能进入下一阶段 */
export function assertCanEnter(
  stage: number,
  previous: { stage: number; status: StageStatus; reason?: string } | null,
): void {
  assertStageNumber(stage);
  if (stage === 0) return;
  if (!previous) {
    throw new DevflowError(`阶段 ${stage - 1} 不存在`, 409, "STAGE_MISSING");
  }
  if (previous.status !== "approved" && previous.status !== "skipped") {
    throw new DevflowError(
      `不能跳阶段：阶段 ${stage - 1} 当前为 ${previous.status}，需先通过或填写理由跳过`,
      409,
      "STAGE_NOT_APPROVED",
    );
  }
  if (previous.status === "skipped" && !previous.reason?.trim()) {
    throw new DevflowError(
      `阶段 ${stage - 1} 标记跳过但缺少理由`,
      409,
      "SKIP_REASON_MISSING",
    );
  }
}

/** 卡点通过所需的前置产物/门禁校验 */
export function validateCheckpoint(
  stage: number,
  artifactTypes: string[],
  gate?: Record<string, boolean | undefined>,
): void {
  const def = getStageDef(stage);
  const required = def.requiredAtCheckpoint ?? def.artifacts;
  const missing = required.filter((t) => !artifactTypes.includes(t));
  if (missing.length) {
    throw new DevflowError(
      `阶段 ${stage} 卡点缺少产物: ${missing.join(", ")}`,
      409,
      "ARTIFACT_MISSING",
    );
  }
  if (stage === 5) {
    const keys = ["ac", "smoke", "regression", "regressionFinalCode"] as const;
    const bad = keys.filter((k) => gate?.[k] !== true);
    if (bad.length) {
      throw new DevflowError(
        `门禁未全绿: ${bad.join(", ")} 必须为 true`,
        409,
        "GATE_NOT_GREEN",
      );
    }
  }
  if (stage === 6) {
    if (gate?.manualTestAllChecked !== true || gate?.noUnhandledItems !== true) {
      throw new DevflowError(
        `人工验证未完成：需清单全勾且无未处置项`,
        409,
        "MANUAL_TEST_INCOMPLETE",
      );
    }
  }
  if (stage === 7 && gate?.releaseApproved !== true) {
    throw new DevflowError(
      `未收到测试明确准出，不能推进`,
      409,
      "RELEASE_NOT_APPROVED",
    );
  }
  if (stage === 8) {
    if (gate?.codeMerged !== true || gate?.sqlCompliant !== true) {
      throw new DevflowError(
        `上车校验未通过：代码已合并 / SQL 合规 必须为 true`,
        409,
        "MERGE_NOT_READY",
      );
    }
  }
}
