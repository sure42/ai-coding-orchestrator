// lib/roles/productRole.ts
// 产品角色输出解析。系统提示词在 config/orchestrator.json（roles.product）。

/** 判断一次输出是否为完整 AC 草案（含"正常流程"节） */
export function isAcDraft(output: string): boolean {
  return /##\s*正常流程/.test(output);
}

/** 从输出里提取 AC 正文（截掉提问等无关前缀） */
export function extractAc(output: string): string {
  const idx = output.indexOf("## 正常流程");
  if (idx < 0) return output.trim();
  return output.slice(idx).trim();
}

/**
 * 拆产品角色输出为 { content: 完整版, overview: 提炼版 }。
 * overview 取【总览】行（各角色自带）；没有时回退为完整内容（不截断）。
 * 提炼职责也可由管理者统一做，MVP 先角色自带。
 */
export function extractProductOutput(
  output: string,
): { content: string; overview: string } {
  const m = output.match(/【总览】\s*([\s\S]+)/);
  if (m) {
    const overview = stripMarkdown(m[1]);
    const content = output.replace(/【总览】\s*[\s\S]*$/, "").trim();
    return { content, overview };
  }
  const t = output.trim();
  // fallback：没有【总览】行时不硬截断（截断像内容丢失），直接给完整内容兜底
  return { content: t, overview: stripMarkdown(t) };
}

/** 通用：拆任意角色输出为 { content: 完整版, overview: 提炼版 }（各角色提示词均要求末尾带【总览】行） */
export const extractRoleOutput = extractProductOutput;

/** 去掉常见 markdown 符号，得到干净纯文本（总览对话流展示用） */
export function stripMarkdown(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, "") // 代码块
    .replace(/`([^`]*)`/g, "$1") // 行内代码
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1") // 图片
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1") // 链接
    .replace(/\*\*([^*]+)\*\*/g, "$1") // 加粗
    .replace(/\*([^*]+)\*/g, "$1") // 斜体
    .replace(/^#{1,6}\s+/gm, "") // 标题
    .replace(/^\s*[-*+]\s+/gm, "") // 无序列表
    .replace(/^\s*>\s?/gm, "") // 引用
    .replace(/~~([^~]+)~~/g, "$1") // 删除线
    .replace(/\s+/g, " ")
    .trim();
}
