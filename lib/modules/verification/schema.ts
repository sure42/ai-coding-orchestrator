// lib/modules/verification/schema.ts
// 验证命令 / 验证作业两张表的 DDL、默认种子、迁移与遗留作业恢复。
// 该 DDL 由 lib/devflow/db.ts 的 migrate() 调用；本模块只拥有 verification_* 表。
import type { DatabaseSync } from "node:sqlite";
import { SystemClock, VerificationCommand } from "../../core/ports";

export const VERIFICATION_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS verification_commands (
    key TEXT NOT NULL,
    project_key TEXT NOT NULL DEFAULT 'default',
    label TEXT NOT NULL,
    argv TEXT NOT NULL,
    cwd TEXT,
    timeout_ms INTEGER NOT NULL DEFAULT 600000,
    env_allowlist TEXT NOT NULL DEFAULT '[]',
    expected_exit_code INTEGER NOT NULL DEFAULT 0,
    gate_key TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (project_key, key)
  );
  CREATE INDEX IF NOT EXISTS idx_vcommands_project ON verification_commands(project_key, enabled);

  CREATE TABLE IF NOT EXISTS verification_jobs (
    id TEXT PRIMARY KEY,
    requirement_id TEXT NOT NULL,
    project_key TEXT NOT NULL DEFAULT 'default',
    stage INTEGER NOT NULL,
    command_key TEXT NOT NULL,
    command_label TEXT NOT NULL,
    command_argv TEXT NOT NULL,
    cwd TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    exit_code INTEGER,
    expected_exit_code INTEGER NOT NULL DEFAULT 0,
    timeout_ms INTEGER NOT NULL,
    started_at TEXT,
    ended_at TEXT,
    triggered_by TEXT NOT NULL DEFAULT 'human',
    log_path TEXT,
    evidence_json TEXT NOT NULL DEFAULT '{}',
    error TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (requirement_id) REFERENCES requirements(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_vjobs_req_stage ON verification_jobs(requirement_id, stage, created_at);
  CREATE INDEX IF NOT EXISTS idx_vjobs_status ON verification_jobs(status, started_at);
`;

export const DEFAULT_COMMANDS: VerificationCommand[] = [
  { key: "test", projectKey: "default", label: "运行测试", argv: ["pnpm", "test"], cwd: undefined, timeoutMs: 600000, envAllowlist: [], expectedExitCode: 0, gateKey: "ac", enabled: true },
  { key: "typecheck", projectKey: "default", label: "类型检查", argv: ["pnpm", "typecheck"], cwd: undefined, timeoutMs: 300000, envAllowlist: [], expectedExitCode: 0, gateKey: "ac", enabled: true },
  { key: "build", projectKey: "default", label: "构建", argv: ["pnpm", "build"], cwd: undefined, timeoutMs: 600000, envAllowlist: [], expectedExitCode: 0, gateKey: "regression", enabled: true },
  { key: "health", projectKey: "default", label: "健康检查", argv: ["curl", "-fsS", "http://localhost:3000/api/health"], cwd: undefined, timeoutMs: 30000, envAllowlist: [], expectedExitCode: 0, gateKey: "smoke", enabled: true },
];

/** 建表（幂等）+ 仅当表为空时导入默认种子。 */
export function migrateVerification(db: DatabaseSync): void {
  db.exec(VERIFICATION_SCHEMA_SQL);
  seedDefaultCommands(db);
}

/** 启动时兜底：把上次进程遗留的 running/queued 作业标为 failed（与 recoverStaleRuns 同源）。 */
export function recoverStaleVerificationJobs(db: DatabaseSync): void {
  db.prepare(
    `UPDATE verification_jobs
     SET status='failed', ended_at=?, error=COALESCE(error, '进程重启，作业中断')
     WHERE status IN ('running','queued')`,
  ).run(SystemClock.nowIso());
}

function seedDefaultCommands(db: DatabaseSync): void {
  const n = (db.prepare(`SELECT COUNT(*) AS n FROM verification_commands`).get() as any).n;
  if (n > 0) return;
  const now = SystemClock.nowIso();
  const insert = db.prepare(`
    INSERT INTO verification_commands
      (key, project_key, label, argv, cwd, timeout_ms, env_allowlist, expected_exit_code, gate_key, enabled, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  for (const c of DEFAULT_COMMANDS) {
    insert.run(
      c.key, c.projectKey, c.label, JSON.stringify(c.argv), c.cwd ?? null, c.timeoutMs,
      JSON.stringify(c.envAllowlist), c.expectedExitCode, c.gateKey, c.enabled ? 1 : 0, now,
    );
  }
}
