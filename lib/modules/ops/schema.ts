// lib/modules/ops/schema.ts
// 运维模块四张表的 DDL：servers / server_checks / alerts / ops_audit。
// 该 DDL 由 lib/devflow/db.ts 的 migrate() 调用；本模块只拥有 ops_* 相关表，
// 纯 CREATE TABLE IF NOT EXISTS + 索引，不改任何现有表。
import type { DatabaseSync } from "node:sqlite";

export const OPS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS servers (
    id TEXT PRIMARY KEY,
    team_id TEXT NOT NULL DEFAULT 'local',
    name TEXT NOT NULL,
    base_url TEXT NOT NULL,
    health_path TEXT NOT NULL DEFAULT '/',
    environment TEXT,
    tags TEXT NOT NULL DEFAULT '[]',
    enabled INTEGER NOT NULL DEFAULT 1,
    interval_sec INTEGER NOT NULL DEFAULT 60,
    timeout_ms INTEGER NOT NULL DEFAULT 5000,
    expected_status INTEGER NOT NULL DEFAULT 200,
    latency_warn_ms INTEGER,
    created_by TEXT NOT NULL DEFAULT 'me',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_servers_team_name ON servers(team_id, name);
  CREATE INDEX IF NOT EXISTS idx_servers_team ON servers(team_id, enabled);

  CREATE TABLE IF NOT EXISTS server_checks (
    id TEXT PRIMARY KEY,
    server_id TEXT NOT NULL,
    status TEXT NOT NULL,
    http_status INTEGER,
    latency_ms INTEGER,
    error TEXT,
    checked_at TEXT NOT NULL,
    FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_checks_server_time ON server_checks(server_id, checked_at);

  CREATE TABLE IF NOT EXISTS alerts (
    id TEXT PRIMARY KEY,
    server_id TEXT NOT NULL,
    type TEXT NOT NULL,
    severity TEXT NOT NULL DEFAULT 'warning',
    status TEXT NOT NULL DEFAULT 'open',
    message TEXT NOT NULL,
    opened_at TEXT NOT NULL,
    acked_at TEXT,
    resolved_at TEXT,
    ack_by TEXT,
    FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_alerts_server ON alerts(server_id, opened_at);
  CREATE INDEX IF NOT EXISTS idx_alerts_status ON alerts(status, server_id);

  CREATE TABLE IF NOT EXISTS ops_audit (
    id TEXT PRIMARY KEY,
    team_id TEXT NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT,
    target_id TEXT,
    detail TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ops_audit_time ON ops_audit(created_at);

  CREATE TABLE IF NOT EXISTS ops_webhooks (
    id TEXT PRIMARY KEY,
    team_id TEXT NOT NULL,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    secret TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    events TEXT NOT NULL DEFAULT '["alert.opened","alert.escalated","alert.resolved"]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_ops_webhooks_team ON ops_webhooks(team_id, enabled);
`;

/** 建表（幂等）。 */
export function migrateOps(db: DatabaseSync): void {
  db.exec(OPS_SCHEMA_SQL);
}
