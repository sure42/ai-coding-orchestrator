// lib/devflow/types.ts
// 九阶段研发流程控制台的领域类型。所有状态以 SQLite 为源，Markdown 为镜像。

export type StageStatus =
  | "not_started"
  | "in_progress"
  | "awaiting_checkpoint"
  | "approved"
  | "blocked"
  | "skipped";

export type RequirementStatus = "active" | "completed" | "archived";

export type ArtifactStatus = "draft" | "confirmed" | "superseded";

export type CheckpointKind =
  | "confirm_understanding"
  | "confirm_ac"
  | "confirm_self_test"
  | "judge_defects"
  | "approve_gate"
  | "confirm_manual_test"
  | "confirm_release"
  | "confirm_merge";

export type CheckpointDecision = "pending" | "approved" | "changes_requested";

export type AgentRole =
  | "product"
  | "implementer"
  | "verifier"
  | "reviewer"
  | "dba"
  | string;

export type AgentRunStatus = "running" | "succeeded" | "failed" | "aborted";

export type AgentAdapterKind = "mock" | "claude-cli" | "api";

export type GraphNodeType =
  | "requirement"
  | "stage"
  | "artifact"
  | "checkpoint"
  | "agent_run"
  | "ac"
  | "intent"
  | "fact"
  | "finding"
  | "hint"
  | "decision"
  | "parse_error";

export interface Evidence {
  file?: string;
  line?: number;
  command?: string;
  result?: string;
  artifactId?: string;
  runId?: string;
}

export interface StageDef {
  stage: number;
  id: string;
  name: string;
  description: string;
  artifacts: string[];
  /** 卡点通过时必须已有最新产物的类型（缺省等于 artifacts） */
  requiredAtCheckpoint?: string[];
  checkpoint?: CheckpointKind;
  defaultRole: AgentRole;
  reviewRoles?: AgentRole[];
  promptKey: string;
}

export interface Requirement {
  id: string;
  title: string;
  rawInput: string;
  status: RequirementStatus;
  currentStage: number;
  owner: string;
  workspaceDir: string;
  repoDir?: string;
  teamId?: string;
  ownerUserId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface StageState {
  requirementId: string;
  stage: number;
  status: StageStatus;
  enteredAt?: string;
  approvedAt?: string;
  reason?: string;
  updatedAt: string;
}

export interface Artifact {
  id: string;
  requirementId: string;
  stage: number;
  type: string;
  version: number;
  status: ArtifactStatus;
  content: string;
  filePath?: string;
  producedBy: "agent" | "human";
  sourceArtifactIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface Checkpoint {
  id: string;
  requirementId: string;
  stage: number;
  kind: CheckpointKind;
  decision: CheckpointDecision;
  note?: string;
  artifactId?: string;
  gate?: GateResult;
  decidedBy: "human" | "system";
  decidedAt?: string;
  createdAt: string;
}

export interface GateResult {
  ac?: boolean;
  smoke?: boolean;
  regression?: boolean;
  regressionFinalCode?: boolean;
  manualTestAllChecked?: boolean;
  noUnhandledItems?: boolean;
  releaseApproved?: boolean;
  codeMerged?: boolean;
  sqlCompliant?: boolean;
  note?: string;
}

export interface AgentRun {
  id: string;
  requirementId: string;
  stage: number;
  role: AgentRole;
  adapter: AgentAdapterKind;
  status: AgentRunStatus;
  startedAt: string;
  endedAt?: string;
  inputSummary: string;
  outputArtifactIds: string[];
  sessionId?: string;
  sessionCreated: boolean;
  error?: string;
  /** 运行输入/输出文件（相对需求 workspaceDir） */
  inputPath?: string;
  eventsPath?: string;
  outputPath?: string;
}

export interface PromptTemplate {
  id: string;
  key: string;
  stage?: number;
  name: string;
  body: string;
  version: number;
  updatedAt: string;
}

export interface AuditEntry {
  id: string;
  requirementId: string;
  actor: "human" | "agent" | "system";
  action: string;
  targetType?: string;
  targetId?: string;
  detail?: string;
  createdAt: string;
}

export interface GraphNode {
  id: string;
  type: GraphNodeType;
  title: string;
  body?: string;
  status?: string;
  severity?: string;
  stage?: number;
  evidence: Evidence[];
  supersedes?: string;
  legacy?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  type: string;
  createdAt: string;
}

export interface RequirementGraph {
  version: 1;
  requirementId: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** 结构化契约：角色输出末尾的 ```result JSON 块 */
export interface ContractNode {
  type: Exclude<
    GraphNodeType,
    "requirement" | "stage" | "artifact" | "checkpoint" | "agent_run"
  >;
  title: string;
  body?: string;
  status?: string;
  severity?: string;
  evidence?: Evidence[];
  acId?: string;
  clientId?: string;
  supersedes?: string;
}

export interface ResultContract {
  type: string;
  overview?: string;
  artifact?: {
    type?: string;
    content: string;
  };
  /** 一次运行可提交多份产物（如阶段 2 同时更新影响面与 AC） */
  artifacts?: { type: string; content: string }[];
  nodes?: ContractNode[];
}

export interface Changeset {
  status: string;
  stat: string;
  diff: string;
  truncated: boolean;
  files: string[];
}

export class DevflowError extends Error {
  constructor(
    message: string,
    public status: number = 400,
    public code: string = "DEVFLOW_ERROR",
  ) {
    super(message);
    this.name = "DevflowError";
  }
}
