// lib/devflow/db.ts
// SQLite 连接与 schema。使用 Node 内置 node:sqlite，避免原生依赖。

import { mkdirSync } from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrateVerification } from "../modules/verification/schema";
import { migrateIdentity } from "../modules/identity/schema";
import { migrateOps } from "../modules/ops/schema";

export function openDatabase(dbPath: string): DatabaseSync {
  mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  migrate(db);
  return db;
}

export function migrate(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS requirements (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      raw_input TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      current_stage INTEGER NOT NULL DEFAULT 0,
      owner TEXT NOT NULL DEFAULT 'me',
      workspace_dir TEXT NOT NULL,
      repo_dir TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stages (
      requirement_id TEXT NOT NULL,
      stage INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'not_started',
      entered_at TEXT,
      approved_at TEXT,
      reason TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (requirement_id, stage),
      FOREIGN KEY (requirement_id) REFERENCES requirements(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS artifacts (
      id TEXT PRIMARY KEY,
      requirement_id TEXT NOT NULL,
      stage INTEGER NOT NULL,
      type TEXT NOT NULL,
      version INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      content TEXT NOT NULL,
      file_path TEXT,
      produced_by TEXT NOT NULL DEFAULT 'agent',
      source_artifact_ids TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (requirement_id, type, version),
      FOREIGN KEY (requirement_id) REFERENCES requirements(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS checkpoints (
      id TEXT PRIMARY KEY,
      requirement_id TEXT NOT NULL,
      stage INTEGER NOT NULL,
      kind TEXT NOT NULL,
      decision TEXT NOT NULL,
      note TEXT,
      artifact_id TEXT,
      gate TEXT,
      decided_by TEXT NOT NULL DEFAULT 'human',
      decided_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (requirement_id) REFERENCES requirements(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS agent_runs (
      id TEXT PRIMARY KEY,
      requirement_id TEXT NOT NULL,
      stage INTEGER NOT NULL,
      role TEXT NOT NULL,
      adapter TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running',
      started_at TEXT NOT NULL,
      ended_at TEXT,
      input_summary TEXT NOT NULL DEFAULT '',
      output_artifact_ids TEXT NOT NULL DEFAULT '[]',
      session_id TEXT,
      session_created INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      input_path TEXT,
      events_path TEXT,
      output_path TEXT,
      FOREIGN KEY (requirement_id) REFERENCES requirements(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS templates (
      id TEXT PRIMARY KEY,
      key TEXT NOT NULL UNIQUE,
      stage INTEGER,
      name TEXT NOT NULL,
      body TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id TEXT PRIMARY KEY,
      requirement_id TEXT NOT NULL,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT,
      target_id TEXT,
      detail TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (requirement_id) REFERENCES requirements(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS graph_nodes (
      id TEXT PRIMARY KEY,
      requirement_id TEXT NOT NULL,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT,
      status TEXT,
      severity TEXT,
      stage INTEGER,
      evidence TEXT NOT NULL DEFAULT '[]',
      supersedes TEXT,
      dedup_key TEXT,
      legacy INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (requirement_id) REFERENCES requirements(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS graph_edges (
      id TEXT PRIMARY KEY,
      requirement_id TEXT NOT NULL,
      from_id TEXT NOT NULL,
      to_id TEXT NOT NULL,
      type TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (requirement_id) REFERENCES requirements(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_graph_nodes_dedup
      ON graph_nodes(requirement_id, dedup_key);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_graph_edges_unique
      ON graph_edges(requirement_id, from_id, to_id, type);

    CREATE INDEX IF NOT EXISTS idx_artifacts_req_type
      ON artifacts(requirement_id, type, version);

    CREATE INDEX IF NOT EXISTS idx_audit_req_time
      ON audit_log(requirement_id, created_at);

    CREATE INDEX IF NOT EXISTS idx_runs_req_time
      ON agent_runs(requirement_id, started_at);
  `);

  ensureColumns(db, "agent_runs", [
    ["input_path", "TEXT"],
    ["events_path", "TEXT"],
    ["output_path", "TEXT"],
  ]);

  migrateVerification(db);
  migrateIdentity(db);
  migrateOps(db);
}

function ensureColumns(
  db: DatabaseSync,
  table: string,
  columns: [name: string, type: string][],
): void {
  const existing = new Set(
    (db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as any[]).map(
      (r) => String(r.name),
    ),
  );
  for (const [name, type] of columns) {
    if (!existing.has(name)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    }
  }
}
