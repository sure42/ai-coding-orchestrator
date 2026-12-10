// lib/core/ports.ts
// 领域端口与共享类型：模块只依赖这些契约，不依赖具体实现。
// 本文件只依赖 node 内置（SystemClock 用 Date）。

export interface Clock {
  nowIso(): string;
}

export const SystemClock: Clock = {
  nowIso: () => new Date().toISOString(),
};

export type DevflowEvent = {
  type: string;
  requirementId?: string;
  [key: string]: unknown;
};

export interface EventBusPort {
  subscribe(requirementId: string | "global", fn: (e: DevflowEvent) => void): () => void;
  publish(e: DevflowEvent): void;
}

export type RunnerStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "timed_out";

export type RunnerLogEvent =
  | { type: "job_started"; jobId: string; commandKey: string; argv: string[]; cwd: string }
  | { type: "log"; stream: "stdout" | "stderr"; text: string }
  | { type: "truncated"; reason: "size_limit"; limitBytes: number }
  | { type: "job_done"; jobId: string; status: RunnerStatus; exitCode: number | null; durationMs: number };

export interface RunCommand {
  commandKey: string;
  argv: string[];          // argv[0] 必须命中白名单；shell=false
  cwd: string;             // 已校验包含在 repoDir 内（绝对路径）
  envAllowlist: string[];  // 额外透传的环境变量名
  timeoutMs: number;
  expectedExitCode: number;
  signal: AbortSignal;
}

export interface RunnerResult {
  status: RunnerStatus;    // succeeded | failed | cancelled | timed_out
  exitCode: number | null;
  durationMs: number;
}

export interface RunnerPort {
  run(input: RunCommand): AsyncGenerator<RunnerLogEvent, RunnerResult>;
}

export type GateKey =
  | "ac"
  | "smoke"
  | "regression"
  | "regressionFinalCode"
  | "manualTest"
  | null;

export interface VerificationCommand {
  key: string;
  projectKey: string;      // 本次恒为 "default"
  label: string;
  argv: string[];
  cwd?: string;            // 相对 repoDir；缺省=repoDir 根
  timeoutMs: number;
  envAllowlist: string[];
  expectedExitCode: number;
  gateKey: GateKey;
  enabled: boolean;
}

export interface CreateVerificationJob {
  requirementId: string;
  projectKey: string;
  stage: number;
  commandKey: string;
  commandLabel: string;
  commandArgv: string[];
  cwd: string;
  expectedExitCode: number;
  timeoutMs: number;
  gateKey: GateKey;
  triggeredBy: "human" | "system";
}

export interface JobStatusPatch {
  status: RunnerStatus;
  startedAt?: string;
  endedAt?: string;
  exitCode?: number | null;
  error?: string;
  logPath?: string;
}

export interface JobEvidence {
  commandKey: string;
  status: RunnerStatus;
  exitCode: number | null;
  expectedExitCode: number;
  durationMs: number | null;
  gateKey: GateKey;
  logPath: string;
  passed: boolean;
}

export interface VerificationJob {
  id: string;
  requirementId: string;
  projectKey: string;
  stage: number;
  commandKey: string;
  commandLabel: string;
  commandArgv: string[];
  cwd: string;
  status: RunnerStatus;
  exitCode: number | null;
  expectedExitCode: number;
  timeoutMs: number;
  startedAt?: string;
  endedAt?: string;
  triggeredBy: "human" | "system";
  logPath?: string;
  evidence: JobEvidence;
  error?: string;
  createdAt: string;
  gateKey: GateKey;        // 由 commandKey 联表注入
}

export interface VerificationStore {
  listCommands(projectKey?: string): VerificationCommand[];
  getCommand(projectKey: string, key: string): VerificationCommand | null;
  upsertCommands(projectKey: string, cmds: VerificationCommand[]): void;
  replaceCommands(projectKey: string, cmds: VerificationCommand[]): void;
  createJob(input: CreateVerificationJob): VerificationJob;
  getJob(requirementId: string, jobId: string): VerificationJob;
  listJobs(requirementId: string, stage?: number): VerificationJob[];
  setJobStatus(requirementId: string, jobId: string, patch: JobStatusPatch): VerificationJob;
  setJobEvidence(requirementId: string, jobId: string, evidence: JobEvidence): VerificationJob;
}

// ===== Ops（运维：服务器纳管 / HTTP 健康检查 / 告警）=====

export type CheckStatus = "up" | "down" | "timeout";

export interface CheckResult {
  status: CheckStatus;
  httpStatus: number | null;
  latencyMs: number | null;
  error?: string;
}

export interface ServerChecker {
  check(s: Server): Promise<CheckResult>;
}

export interface Server {
  id: string;
  teamId: string;
  name: string;
  baseUrl: string;
  healthPath: string;
  environment?: string;
  tags: string[];
  enabled: boolean;
  intervalSec: number;
  timeoutMs: number;
  expectedStatus: number;
  latencyWarnMs: number | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  /** 联表注入（最新一次检查），无检查时为 null */
  lastStatus: CheckStatus | null;
  lastLatencyMs: number | null;
  lastCheckedAt: string | null;
}

export interface ServerCheck {
  id: string;
  serverId: string;
  status: CheckStatus;
  httpStatus: number | null;
  latencyMs: number | null;
  error?: string;
  checkedAt: string;
}

export type AlertType = "down" | "latency";
export type AlertSeverity = "warning" | "critical";
export type AlertStatus = "open" | "ack" | "resolved";

export interface ServerAlert {
  id: string;
  serverId: string;
  type: AlertType;
  severity: AlertSeverity;
  status: AlertStatus;
  message: string;
  openedAt: string;
  ackedAt?: string;
  resolvedAt?: string;
  ackBy?: string;
}

export type ServerAlertWithName = ServerAlert & { serverName: string };

export interface CreateServerInput {
  teamId: string;
  name: string;
  baseUrl: string;
  healthPath?: string;
  environment?: string;
  tags?: string[];
  enabled?: boolean;
  intervalSec?: number;
  timeoutMs?: number;
  expectedStatus?: number;
  latencyWarnMs?: number | null;
  createdBy?: string;
}

export interface PatchServerInput {
  name?: string;
  baseUrl?: string;
  healthPath?: string;
  environment?: string;
  tags?: string[];
  enabled?: boolean;
  intervalSec?: number;
  timeoutMs?: number;
  expectedStatus?: number;
  latencyWarnMs?: number | null;
}

export interface OpsSummary {
  total: number;
  up: number;
  down: number;
  unknown: number;
  openAlerts: number;
  criticalAlerts: number;
  lastCheckedAt: string | null;
}

export interface OpsStore {
  listServers(teamId: string): Server[];
  getServer(teamId: string, id: string): Server | null;
  createServer(input: CreateServerInput): Server;
  updateServer(teamId: string, id: string, patch: PatchServerInput): Server;
  deleteServer(teamId: string, id: string): void;
  insertCheck(serverId: string, r: CheckResult, checkedAt: string): ServerCheck;
  listChecks(serverId: string, offset: number, limit: number): { checks: ServerCheck[]; total: number };
  /** 最近 n 条检查，按 checked_at 倒序（最新在前），供告警求值 */
  lastNChecks(serverId: string, n: number): ServerCheck[];
  getOpenAlert(serverId: string, type: AlertType): ServerAlert | null;
  openAlert(serverId: string, type: AlertType, severity: AlertSeverity, message: string, now: string): ServerAlert;
  escalateAlert(id: string, severity: AlertSeverity): void;
  updateAlertMessage(id: string, message: string): void;
  resolveAlert(id: string, now: string): void;
  ackAlert(id: string, by: string, now: string): ServerAlert | null;
  listAlerts(teamId: string, filter?: { status?: AlertStatus; serverId?: string }): ServerAlertWithName[];
  getAlert(teamId: string, id: string): ServerAlert | null;
  audit(teamId: string, actor: string, action: string, targetType: string | null, targetId: string | null, detail?: string): void;
  runRetention(keepChecks: number, alertTtlDays: number): void;
  summary(teamId: string): OpsSummary;
}
