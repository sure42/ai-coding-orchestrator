// lib/roles/verifierRole.ts
// 验收角色输出解析。系统提示词在 config/orchestrator.json（roles.verifier）。

/** 从输出里提取缺陷清单（表格部分） */
export function extractFindings(output: string): string {
  const idx = output.indexOf("| AC");
  const idx2 = output.indexOf("| 位置");
  const start = Math.max(idx, idx2);
  if (start < 0) return output.trim();
  return output.slice(start).trim();
}
