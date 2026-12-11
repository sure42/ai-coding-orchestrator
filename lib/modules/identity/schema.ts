// lib/modules/identity/schema.ts
// identity 模块的表 DDL 与迁移/引导。由 lib/devflow/db.ts 的 migrate() 调用；
// requirements.team_id/owner_user_id 是 flow 表的加列，本模块只负责加列与迁移赋值，不读 flow 数据。
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { SystemClock } from "../../core/ports";

export const DEFAULT_TEAM_SLUG = "default";

export const IDENTITY_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

  CREATE TABLE IF NOT EXISTS teams (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS team_members (
    team_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    created_at TEXT NOT NULL,
    PRIMARY KEY (team_id, user_id),
    FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_team_members_user ON team_members(user_id);

  CREATE TABLE IF NOT EXISTS api_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    team_id TEXT NOT NULL,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    prefix TEXT NOT NULL,
    last_used_at TEXT,
    expires_at TEXT,
    revoked_at TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens(user_id, revoked_at);

  CREATE TABLE IF NOT EXISTS identity_audit (
    id TEXT PRIMARY KEY,
    actor_user_id TEXT,
    actor_username TEXT,
    action TEXT NOT NULL,
    target_type TEXT,
    target_id TEXT,
    detail TEXT,
    ip TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_identity_audit_time ON identity_audit(created_at);
`;

/** 建表 + requirements 加列 + 默认团队引导（幂等）。 */
export function migrateIdentity(db: DatabaseSync): void {
  db.exec(IDENTITY_SCHEMA_SQL);
  ensureColumns(db, "requirements", [
    ["team_id", "TEXT"],
    ["owner_user_id", "TEXT"],
  ]);
  ensureDefaultTeam(db);
}

/** 启动兜底：清理过期会话；authOn 且有用户时把旧需求（team_id NULL）迁移到 default 团队（仅一次，幂等）。 */
export function bootstrapIdentity(db: DatabaseSync, authOn: boolean): void {
  const now = SystemClock.nowIso();
  db.prepare(`DELETE FROM sessions WHERE expires_at < ?`).run(now);
  if (!authOn) return;
  const users = Number((db.prepare(`SELECT COUNT(*) AS n FROM users`).get() as any).n);
  if (users === 0) return;
  const team = db.prepare(`SELECT id FROM teams WHERE slug = ?`).get(DEFAULT_TEAM_SLUG) as any;
  if (!team) return;
  const res = db.prepare(`UPDATE requirements SET team_id = ? WHERE team_id IS NULL`).run(String(team.id));
  if (Number(res.changes) > 0) {
    db.prepare(
      `INSERT INTO identity_audit (id, actor_user_id, actor_username, action, target_type, target_id, detail, ip, created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    ).run(randomUUID(), null, null, "requirements.migrate_team", "requirements", String(res.changes), null, null, now);
  }
}

function ensureDefaultTeam(db: DatabaseSync): void {
  const now = SystemClock.nowIso();
  // auth-off 本地团队：LOCAL_USER.teamId 恒为 'local'，供 ops_webhooks 等 FK 引用 teams(id)。
  // INSERT OR IGNORE 幂等；不影响 auth=on 时按 slug='default' 注册的首个团队。
  db.prepare(`INSERT OR IGNORE INTO teams (id, name, slug, created_at, updated_at) VALUES (?,?,?,?,?)`)
    .run("local", "本地团队", "local", now, now);
  const existing = db.prepare(`SELECT id FROM teams WHERE slug = ?`).get(DEFAULT_TEAM_SLUG) as any;
  if (existing) return;
  const id = randomUUID();
  db.prepare(`INSERT INTO teams (id, name, slug, created_at, updated_at) VALUES (?,?,?,?,?)`)
    .run(id, "默认团队", DEFAULT_TEAM_SLUG, now, now);
  db.prepare(
    `INSERT INTO identity_audit (id, actor_user_id, actor_username, action, target_type, target_id, detail, ip, created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  ).run(randomUUID(), null, null, "team.created", "team", id, null, null, now);
}

function ensureColumns(db: DatabaseSync, table: string, columns: [name: string, type: string][]): void {
  const existing = new Set(
    (db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as any[]).map((r) => String(r.name)),
  );
  for (const [name, type] of columns) {
    if (!existing.has(name)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    }
  }
}
