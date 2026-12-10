// lib/devflow/contract.ts
// 角色输出契约：取输出中最后一个 ```result JSON 块。
// 解析失败不阻断流程，由调用方追加 parse_error 节点并回退 markdown 提取。

import { ResultContract, ContractNode } from "./types";

const CONTRACT_RE = /```result[^\n]*\r?\n([\s\S]*?)```/g;

export interface ContractParseResult {
  contract: ResultContract | null;
  error?: string;
  raw?: string;
}

export function parseContract(output: string): ContractParseResult {
  const matches = [...output.matchAll(CONTRACT_RE)];
  if (!matches.length) {
    return { contract: null, error: "缺少 ```result 契约块" };
  }
  const raw = matches[matches.length - 1][1].trim();
  let parsed: any;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return {
      contract: null,
      error: `契约 JSON 非法: ${(e as Error).message}`,
      raw,
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { contract: null, error: "契约必须是 JSON 对象", raw };
  }
  if (typeof parsed.type !== "string" || !parsed.type.trim()) {
    return { contract: null, error: "契约缺少 type 字段", raw };
  }

  const problems: string[] = [];
  let nodes: ContractNode[] | undefined;
  if (Array.isArray(parsed.nodes)) {
    nodes = [];
    for (const n of parsed.nodes) {
      if (isContractNode(n)) nodes.push(n);
      else problems.push(`无效/缺字段节点：${JSON.stringify(n).slice(0, 80)}`);
    }
  }
  let artifact: { type?: string; content: string } | undefined;
  if (parsed.artifact != null) {
    if (
      typeof parsed.artifact === "object" &&
      typeof parsed.artifact.content === "string"
    ) {
      artifact = {
        type:
          typeof parsed.artifact.type === "string"
            ? parsed.artifact.type
            : undefined,
        content: parsed.artifact.content,
      };
    } else {
      problems.push("artifact 缺 content");
    }
  }
  let artifacts: { type: string; content: string }[] | undefined;
  if (Array.isArray(parsed.artifacts)) {
    artifacts = [];
    for (const a of parsed.artifacts) {
      if (a && typeof a.type === "string" && typeof a.content === "string") {
        artifacts.push({ type: a.type, content: a.content });
      } else {
        problems.push(`artifacts 条目缺 type/content：${JSON.stringify(a).slice(0, 80)}`);
      }
    }
  }
  if (!artifact && !artifacts?.length && !nodes?.length) {
    problems.push("契约缺少 artifact / artifacts / nodes");
  }
  return {
    contract: {
      type: parsed.type,
      overview: typeof parsed.overview === "string" ? parsed.overview : undefined,
      artifact,
      artifacts,
      nodes,
    },
    error: problems.length ? problems.join("；") : undefined,
    raw,
  };
}

export function isContractNode(n: any): n is ContractNode {
  if (!n || typeof n !== "object") return false;
  if (typeof n.type !== "string" || typeof n.title !== "string") return false;
  return [
    "ac",
    "intent",
    "fact",
    "finding",
    "hint",
    "decision",
    "parse_error",
  ].includes(n.type);
}

/** 契约节点去重键：finding = acId + file:line + 归一化 issue；其他按类型+标题+证据 */
export function nodeDedupKey(n: ContractNode): string {
  const norm = (s?: string) =>
    (s ?? "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .replace(/[^\w一-龥:./ -]/g, "")
      .trim();
  const ev = (n.evidence ?? [])
    .map((e) => `${e.file ?? ""}:${e.line ?? ""}:${norm(e.command)}:${norm(e.result)}`)
    .join("|");
  if (n.type === "finding") {
    return ["finding", n.acId ?? "", ev, norm(n.title)].join("::");
  }
  return [n.type, n.acId ?? "", norm(n.title), ev].join("::");
}

/** 从无契约的 markdown 输出中回退提取 AC 条目（用于旧数据/模型不听话） */
export function fallbackAcNodes(markdown: string): ContractNode[] {
  const out: ContractNode[] = [];
  const sections = ["正常流程", "边界", "异常", "待确认项", "回归范围"];
  let current = "";
  for (const line of markdown.split(/\r?\n/)) {
    const h = line.match(/^#{2,4}\s*(.+?)\s*$/);
    if (h) {
      current = sections.find((s) => h[1].includes(s)) ?? "";
      continue;
    }
    if (!current) continue;
    const item = line.match(/^\s*[-*]\s+(?:AC|B|E|R)?\d*[:：]?\s*(.+)$/);
    if (item) {
      out.push({
        type: "ac",
        title: item[1].trim().slice(0, 120),
        body: item[1].trim(),
        status: "todo",
        evidence: [],
      });
    }
  }
  return out;
}
