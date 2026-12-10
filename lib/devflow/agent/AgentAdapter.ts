// lib/devflow/agent/AgentAdapter.ts
// Agent 适配器接口：给阶段口令 + 上下文，流式返回事件与最终结构化结果。
// 迁移关键：换 Claude Code / API SDK / Mock 只改这一层。

import { AgentAdapterKind, AgentRole, ResultContract } from "../types";

export interface AgentInput {
  requirementId: string;
  stage: number;
  role: AgentRole;
  prompt: string;
  systemPrompt: string;
  workspace: string;
  repoDir?: string;
  signal?: AbortSignal;
}

export type AgentEvent =
  | { type: "started"; role: string; stage: number }
  | { type: "log"; content: string }
  | { type: "artifact_proposed"; artifactType: string }
  | { type: "needs_approval"; message: string }
  | { type: "error"; message: string }
  | { type: "raw"; payload: unknown };

export interface AgentResult {
  content: string;
  contract?: ResultContract | null;
  contractError?: string;
  contractRaw?: string;
  sessionId?: string;
  sessionCreated?: boolean;
}

export interface AgentAdapter {
  kind: AgentAdapterKind;
  run(input: AgentInput): AsyncGenerator<AgentEvent, AgentResult>;
}
