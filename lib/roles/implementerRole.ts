// lib/roles/implementerRole.ts
// 实现角色输出解析。系统提示词在 config/orchestrator.json（roles.implementer）。

/** 从输出里提取自测报告正文（## 自测报告 之后） */
export function extractSelfTestReport(output: string): string {
  const idx = output.indexOf("## 自测报告");
  if (idx < 0) return output.trim();
  return output.slice(idx).trim();
}
