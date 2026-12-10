// lib/modules/verification/store.ts
// SqliteVerificationStore：验证命令与作业的 SQLite 实现。
// 只读写 verification_commands / verification_jobs 两张表，永不 SELECT flow 表。
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { DevflowError } from "../../devflow/types";
import {
  CreateVerificationJob,
  GateKey,
  JobEvidence,
  JobStatusPatch,
  RunnerStatus,
  SystemClock,
  VerificationCommand,
  VerificationJob,
  VerificationStore,
} from "../../core/ports";

export class SqliteVerificationStore implements VerificationStore {
  constructor(private readonly db: DatabaseSync) {}

  listCommands(projectKey = "default"): VerificationCommand[] {
    const rows = this.db
      .prepare(`SELECT * FROM verification_commands WHERE project_key = ? ORDER BY key ASC`)
      .all(projectKey) as any[];
    return rows.map(mapCommand);
  }

  getCommand(projectKey: string, key: string): VerificationCommand | null {
    const row = this.db
      .prepare(`SELECT * FROM verification_commands WHERE project_key = ? AND key = ?`)
      .get(projectKey, key) as any;
    return row ? mapCommand(row) : null;
  }

  upsertCommands(projectKey: string, cmds: VerificationCommand[]): void {
    const now = SystemClock.nowIso();
    const upsert = this.db.prepare(`
      INSERT INTO verification_commands
        (key, project_key, label, argv, cwd, timeout_ms, env_allowlist, expected_exit_code, gate_key, enabled, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(project_key, key) DO UPDATE SET
        label=excluded.label, argv=excluded.argv, cwd=excluded.cwd, timeout_ms=excluded.timeout_ms,
        env_allowlist=excluded.env_allowlist, expected_exit_code=excluded.expected_exit_code,
        gate_key=excluded.gate_key, enabled=excluded.enabled, updated_at=excluded.updated_at
    `);
    for (const c of cmds) {
      upsert.run(
        c.key, projectKey, c.label, JSON.stringify(c.argv), c.cwd ?? null, c.timeoutMs,
        JSON.stringify(c.envAllowlist), c.expectedExitCode, c.gateKey, c.enabled ? 1 : 0, now,
      );
    }
  }

  /** 全量替换某 projectKey 的命令集合（先清空再插入，承载设置页 PUT 的删减语义）。 */
  replaceCommands(projectKey: string, cmds: VerificationCommand[]): void {
    this.db.exec("BEGIN");
    try {
      this.db.prepare(`DELETE FROM verification_commands WHERE project_key = ?`).run(projectKey);
      for (const c of cmds) this.insertCommand(projectKey, c);
      this.db.exec("COMMIT");
    } catch (e) {
      try { this.db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw e;
    }
  }

  private insertCommand(projectKey: string, c: VerificationCommand): void {
    const now = SystemClock.nowIso();
    this.db
      .prepare(`
        INSERT INTO verification_commands
          (key, project_key, label, argv, cwd, timeout_ms, env_allowlist, expected_exit_code, gate_key, enabled, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run(
        c.key, projectKey, c.label, JSON.stringify(c.argv), c.cwd ?? null, c.timeoutMs,
        JSON.stringify(c.envAllowlist), c.expectedExitCode, c.gateKey, c.enabled ? 1 : 0, now,
      );
  }

  createJob(input: CreateVerificationJob): VerificationJob {
    const id = randomUUID();
    const now = SystemClock.nowIso();
    this.db
      .prepare(`
        INSERT INTO verification_jobs
          (id, requirement_id, project_key, stage, command_key, command_label, command_argv, cwd,
           status, expected_exit_code, timeout_ms, triggered_by, log_path, evidence_json, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(
        id, input.requirementId, input.projectKey, input.stage, input.commandKey,
        input.commandLabel, JSON.stringify(input.commandArgv), input.cwd, "queued",
        input.expectedExitCode, input.timeoutMs, input.triggeredBy, null, "{}", now,
      );
    return this.getJob(input.requirementId, id);
  }

  getJob(requirementId: string, jobId: string): VerificationJob {
    const row = this.db
      .prepare(`
        SELECT j.*, c.gate_key AS gate_key
        FROM verification_jobs j
        LEFT JOIN verification_commands c ON c.project_key = j.project_key AND c.key = j.command_key
        WHERE j.requirement_id = ? AND j.id = ?`)
      .get(requirementId, jobId) as any;
    if (!row) throw new DevflowError("验证作业不存在", 404, "JOB_NOT_FOUND");
    return mapJob(row);
  }

  listJobs(requirementId: string, stage?: number): VerificationJob[] {
    const base = `
      SELECT j.*, c.gate_key AS gate_key
      FROM verification_jobs j
      LEFT JOIN verification_commands c ON c.project_key = j.project_key AND c.key = j.command_key
      WHERE j.requirement_id = ?`;
    const rows = (stage == null
      ? this.db.prepare(`${base} ORDER BY j.created_at DESC`).all(requirementId)
      : this.db.prepare(`${base} AND j.stage = ? ORDER BY j.created_at DESC`).all(requirementId, stage)) as any[];
    return rows.map(mapJob);
  }

  setJobStatus(requirementId: string, jobId: string, patch: JobStatusPatch): VerificationJob {
    this.getJob(requirementId, jobId);
    const sets: string[] = ["status = ?"];
    const vals: unknown[] = [patch.status];
    if (patch.startedAt !== undefined) { sets.push("started_at = ?"); vals.push(patch.startedAt); }
    if (patch.endedAt !== undefined) { sets.push("ended_at = ?"); vals.push(patch.endedAt); }
    if (patch.exitCode !== undefined) { sets.push("exit_code = ?"); vals.push(patch.exitCode); }
    if (patch.error !== undefined) { sets.push("error = ?"); vals.push(patch.error); }
    if (patch.logPath !== undefined) { sets.push("log_path = ?"); vals.push(patch.logPath); }
    vals.push(requirementId, jobId);
    this.db
      .prepare(`UPDATE verification_jobs SET ${sets.join(", ")} WHERE requirement_id = ? AND id = ?`)
      .run(...vals);
    return this.getJob(requirementId, jobId);
  }

  setJobEvidence(requirementId: string, jobId: string, evidence: JobEvidence): VerificationJob {
    this.getJob(requirementId, jobId);
    this.db
      .prepare(`UPDATE verification_jobs SET evidence_json = ? WHERE requirement_id = ? AND id = ?`)
      .run(JSON.stringify(evidence), requirementId, jobId);
    return this.getJob(requirementId, jobId);
  }
}

function mapCommand(r: any): VerificationCommand {
  return {
    key: String(r.key),
    projectKey: String(r.project_key),
    label: String(r.label),
    argv: parseJsonArray(r.argv),
    cwd: r.cwd ?? undefined,
    timeoutMs: Number(r.timeout_ms),
    envAllowlist: parseJsonArray(r.env_allowlist),
    expectedExitCode: Number(r.expected_exit_code),
    gateKey: (r.gate_key ?? null) as GateKey,
    enabled: !!r.enabled,
  };
}

function mapJob(r: any): VerificationJob {
  return {
    id: String(r.id),
    requirementId: String(r.requirement_id),
    projectKey: String(r.project_key),
    stage: Number(r.stage),
    commandKey: String(r.command_key),
    commandLabel: String(r.command_label),
    commandArgv: parseJsonArray(r.command_argv),
    cwd: String(r.cwd),
    status: String(r.status) as RunnerStatus,
    exitCode: r.exit_code == null ? null : Number(r.exit_code),
    expectedExitCode: Number(r.expected_exit_code),
    timeoutMs: Number(r.timeout_ms),
    startedAt: r.started_at ?? undefined,
    endedAt: r.ended_at ?? undefined,
    triggeredBy: String(r.triggered_by) as "human" | "system",
    logPath: r.log_path ?? undefined,
    evidence: parseJsonObject(r.evidence_json) as JobEvidence,
    error: r.error ?? undefined,
    createdAt: String(r.created_at),
    gateKey: (r.gate_key ?? null) as GateKey,
  };
}

function parseJsonArray(s: unknown): string[] {
  if (typeof s !== "string") return [];
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v.map((x) => String(x)) : [];
  } catch {
    return [];
  }
}

function parseJsonObject(s: unknown): unknown {
  if (typeof s !== "string") return {};
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}
