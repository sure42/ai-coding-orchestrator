// lib/manager/docBuilder.ts
// 按 requirement-tracker 体系生成/更新桩文档（需求记录.md + 部署变更清单.md）。
// record.json 是结构化模型，需求记录.md 是渲染给人/其他 agent 看的桩。

/** 内置对抗角色：有固定章节名；其他角色输出并入"其他角色审查"动态段 */
const FINDING_LABEL: Record<string, string> = {
  verifier: "验收缺陷清单",
  reviewer: "Review 问题清单",
  dba: "DBA 审查意见",
};

export interface RecordModel {
  title: string; // 需求标题
  requirement: string; // 需求理解
  ac: string; // AC 正文
  selfTest: string; // 实现角色自测报告
  findings: Record<string, string>; // 对抗角色审查结果（key=角色，含自定义角色）
  communication: string[]; // 沟通记录
  changes: string[]; // 需求变更
  progress: string[]; // 进度（按角色）
  timeline: string[]; // 时间线
}

export function renderRequirementRecord(m: RecordModel): string {
  const list = (items: string[], empty: string) =>
    items.length ? items.map((x) => `- ${x}`).join("\n") : empty;

  // 内置对抗角色固定章节 + 其他角色动态段
  const fixedFindings = Object.keys(FINDING_LABEL)
    .map(
      (r) =>
        `## ${FINDING_LABEL[r]}\n\n${(m.findings[r] ?? "").trim() || "（待生成）"}`,
    )
    .join("\n\n");
  const extraRoles = Object.keys(m.findings).filter((r) => !FINDING_LABEL[r]);
  const extraFindings = extraRoles.length
    ? "\n\n" +
      extraRoles
        .map(
          (r) =>
            `## ${r} 审查结果\n\n${(m.findings[r] ?? "").trim() || "（待生成）"}`,
        )
        .join("\n\n")
    : "";

  return [
    `# ${m.title}`,
    "",
    "## 需求理解",
    "",
    m.requirement.trim() || "（待澄清）",
    "",
    "## 验收标准（AC）",
    "",
    m.ac.trim() || "（待生成）",
    "",
    "## 实现自测报告",
    "",
    m.selfTest.trim() || "（待生成）",
    "",
    fixedFindings + extraFindings,
    "",
    "## 沟通记录",
    "",
    list(m.communication, "（暂无）"),
    "",
    "## 需求变更",
    "",
    list(m.changes, "暂无"),
    "",
    "## 进度",
    "",
    list(m.progress, "（未开始）"),
    "",
    "## 时间线",
    "",
    list(m.timeline, "（暂无）"),
    "",
  ].join("\n");
}

/** 部署变更清单：MVP 阶段固定模板（上线操作章节，无变更则标无需变更） */
export function renderDeployList(): string {
  return `# 部署变更清单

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
| 待开发 | 待开发 | 开发完成后更新 |
`;
}
