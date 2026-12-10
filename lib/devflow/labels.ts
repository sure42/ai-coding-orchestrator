// lib/devflow/labels.ts
// 纯展示标签：后端生成图节点、前端表格共用，避免中英文/类型名散落。

export const ARTIFACT_TYPE_LABEL: Record<string, string> = {
  requirement_understanding: "需求理解",
  ac: "验收标准（AC）",
  impact_analysis: "影响面清单",
  task_breakdown: "任务拆解",
  self_test_report: "自测报告",
  defect_list: "缺陷清单",
  review_list: "Review 意见",
  gate_results: "门禁结果",
  manual_test_checklist: "人工验证清单",
  release_material: "提测材料",
  release_conclusion: "测试准出",
  merge_check: "合并核对",
  sql_compliance: "SQL 合规",
  deploy_change_list: "部署变更清单",
};

export function artifactTypeLabel(type: string): string {
  return ARTIFACT_TYPE_LABEL[type] ?? type;
}

export const ROLE_LABEL: Record<string, string> = {
  product: "产品角色",
  implementer: "实现角色",
  verifier: "验收角色",
  reviewer: "Review",
  dba: "DBA",
};

export function roleLabel(role: string): string {
  return ROLE_LABEL[role] ?? role;
}

export const RUN_STATUS_LABEL: Record<string, string> = {
  running: "运行中",
  succeeded: "成功",
  failed: "失败",
  aborted: "已中止",
};

export function runStatusLabel(status: string): string {
  return RUN_STATUS_LABEL[status] ?? status;
}
