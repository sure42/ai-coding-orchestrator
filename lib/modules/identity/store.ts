// lib/modules/identity/store.ts
// SqliteIdentityStore：只读写 identity 的五张表，永不 SELECT flow 表。
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { SystemClock } from "../../core/ports";
import type { TeamRole } from "./config";
import type { SessionRecord } from "./session";

export interface UserRecord {
  id: string;
  username: string;
  displayName: string;
  passwordHash: string;
  status: "active" | "disabled";
  createdAt: string;
  updatedAt: string;
}

export interface TeamRecord {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
  updatedAt: string;
}

export interface MemberRecord {
  teamId: string;
  userId: string;
  username: string;
  displayName: string;
  role: TeamRole;
  createdAt: string;
}

export interface AuditRecord {
  id: string;
  actorUserId?: string;
  actorUsername?: string;
  action: string;
  targetType?: string;
  targetId?: string;
  detail?: string;
  ip?: string;
  createdAt: string;
}

export interface AuditInput {
  actorUserId?: string;
  actorUsername?: string;
  action: string;
  targetType?: string;
  targetId?: string;
  detail?: string;
  ip?: string;
}

export interface ApiTokenRecord {
  id: string;
  userId: string;
  teamId: string;
  name: string;
  tokenHash: string;
  prefix: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export class SqliteIdentityStore {
  constructor(private readonly db: DatabaseSync) {}

  countUsers(): number {
    return Number((this.db.prepare(`SELECT COUNT(*) AS n FROM users`).get() as any).n);
  }

  getUserByUsername(username: string): UserRecord | null {
    const row = this.db.prepare(`SELECT * FROM users WHERE username = ?`).get(username) as any;
    return row ? mapUser(row) : null;
  }

  getUserById(id: string): UserRecord | null {
    const row = this.db.prepare(`SELECT * FROM users WHERE id = ?`).get(id) as any;
    return row ? mapUser(row) : null;
  }

  createUser(input: { username: string; displayName: string; passwordHash: string }): UserRecord {
    const now = SystemClock.nowIso();
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO users (id, username, display_name, password_hash, status, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?)`,
      )
      .run(id, input.username, input.displayName, input.passwordHash, "active", now, now);
    return this.getUserById(id)!;
  }

  createSession(record: SessionRecord): void {
    this.db
      .prepare(
        `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at, last_seen_at)
         VALUES (?,?,?,?,?,?)`,
      )
      .run(record.id, record.userId, record.tokenHash, record.expiresAt, record.createdAt, record.lastSeenAt);
  }

  getSessionByTokenHash(tokenHash: string): SessionRecord | null {
    const row = this.db.prepare(`SELECT * FROM sessions WHERE token_hash = ?`).get(tokenHash) as any;
    return row ? mapSession(row) : null;
  }

  deleteSessionByTokenHash(tokenHash: string): void {
    this.db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(tokenHash);
  }

  deleteExpiredSessionsForUser(userId: string, nowIso: string): void {
    this.db.prepare(`DELETE FROM sessions WHERE user_id = ? AND expires_at < ?`).run(userId, nowIso);
  }

  touchSession(id: string, lastSeenAt: string, expiresAt: string): void {
    this.db.prepare(`UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?`).run(lastSeenAt, expiresAt, id);
  }

  updateUserPassword(userId: string, passwordHash: string): void {
    const now = SystemClock.nowIso();
    this.db.prepare(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`).run(passwordHash, now, userId);
  }

  deleteSessionsForUser(userId: string): void {
    this.db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(userId);
  }

  // ===== API Token =====

  createToken(input: {
    userId: string;
    teamId: string;
    name: string;
    tokenHash: string;
    prefix: string;
    expiresAt?: string | null;
  }): ApiTokenRecord {
    const now = SystemClock.nowIso();
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO api_tokens (id, user_id, team_id, name, token_hash, prefix, last_used_at, expires_at, revoked_at, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(id, input.userId, input.teamId, input.name, input.tokenHash, input.prefix, null, input.expiresAt ?? null, null, now);
    const row = this.db.prepare(`SELECT * FROM api_tokens WHERE id = ?`).get(id) as any;
    return mapApiToken(row);
  }

  listTokens(userId: string): ApiTokenRecord[] {
    const rows = this.db.prepare(`SELECT * FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC`).all(userId) as any[];
    return rows.map(mapApiToken);
  }

  findActiveTokenByHash(tokenHash: string): ApiTokenRecord | null {
    const now = SystemClock.nowIso();
    const row = this.db
      .prepare(
        `SELECT * FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`,
      )
      .get(tokenHash, now) as any;
    return row ? mapApiToken(row) : null;
  }

  revokeToken(userId: string, tokenId: string): boolean {
    const res = this.db
      .prepare(`UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL`)
      .run(SystemClock.nowIso(), tokenId, userId);
    return Number(res.changes) > 0;
  }

  revokeAllTokensForUser(userId: string): void {
    this.db.prepare(`UPDATE api_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`).run(SystemClock.nowIso(), userId);
  }

  touchToken(id: string): void {
    this.db.prepare(`UPDATE api_tokens SET last_used_at = ? WHERE id = ?`).run(SystemClock.nowIso(), id);
  }

  getDefaultTeam(): TeamRecord | null {
    const row = this.db.prepare(`SELECT * FROM teams WHERE slug = 'default'`).get() as any;
    return row ? mapTeam(row) : null;
  }

  getTeamById(teamId: string): TeamRecord | null {
    const row = this.db.prepare(`SELECT * FROM teams WHERE id = ?`).get(teamId) as any;
    return row ? mapTeam(row) : null;
  }

  listMembers(teamId: string): MemberRecord[] {
    const rows = this.db
      .prepare(
        `SELECT m.team_id, m.user_id, m.role, m.created_at, u.username, u.display_name
         FROM team_members m JOIN users u ON u.id = m.user_id
         WHERE m.team_id = ? ORDER BY m.created_at ASC`,
      )
      .all(teamId) as any[];
    return rows.map(mapMember);
  }

  getMembership(teamId: string, userId: string): MemberRecord | null {
    const row = this.db
      .prepare(
        `SELECT m.team_id, m.user_id, m.role, m.created_at, u.username, u.display_name
         FROM team_members m JOIN users u ON u.id = m.user_id
         WHERE m.team_id = ? AND m.user_id = ?`,
      )
      .get(teamId, userId) as any;
    return row ? mapMember(row) : null;
  }

  /** 单团队假设：取用户第一条成员行（default 团队）。 */
  getUserMembership(userId: string): MemberRecord | null {
    const row = this.db
      .prepare(
        `SELECT m.team_id, m.user_id, m.role, m.created_at, u.username, u.display_name
         FROM team_members m JOIN users u ON u.id = m.user_id
         WHERE m.user_id = ? ORDER BY m.created_at ASC LIMIT 1`,
      )
      .get(userId) as any;
    return row ? mapMember(row) : null;
  }

  addMember(teamId: string, userId: string, role: TeamRole): void {
    this.db
      .prepare(`INSERT INTO team_members (team_id, user_id, role, created_at) VALUES (?,?,?,?)`)
      .run(teamId, userId, role, SystemClock.nowIso());
  }

  updateMemberRole(teamId: string, userId: string, role: TeamRole): void {
    this.db.prepare(`UPDATE team_members SET role = ? WHERE team_id = ? AND user_id = ?`).run(role, teamId, userId);
  }

  removeMember(teamId: string, userId: string): void {
    this.db.prepare(`DELETE FROM team_members WHERE team_id = ? AND user_id = ?`).run(teamId, userId);
  }

  countAdmins(teamId: string): number {
    return Number(
      (this.db
        .prepare(`SELECT COUNT(*) AS n FROM team_members WHERE team_id = ? AND role IN ('admin','owner')`)
        .get(teamId) as any).n,
    );
  }

  audit(input: AuditInput): void {
    this.db
      .prepare(
        `INSERT INTO identity_audit (id, actor_user_id, actor_username, action, target_type, target_id, detail, ip, created_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        randomUUID(),
        input.actorUserId ?? null,
        input.actorUsername ?? null,
        input.action,
        input.targetType ?? null,
        input.targetId ?? null,
        input.detail ?? null,
        input.ip ?? null,
        SystemClock.nowIso(),
      );
  }

  listAudit(limit = 50): AuditRecord[] {
    const rows = this.db.prepare(`SELECT * FROM identity_audit ORDER BY created_at DESC LIMIT ?`).all(limit) as any[];
    return rows.map(mapAudit);
  }
}

function mapUser(r: any): UserRecord {
  return {
    id: String(r.id),
    username: String(r.username),
    displayName: String(r.display_name),
    passwordHash: String(r.password_hash),
    status: r.status === "disabled" ? "disabled" : "active",
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function mapSession(r: any): SessionRecord {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    tokenHash: String(r.token_hash),
    expiresAt: String(r.expires_at),
    createdAt: String(r.created_at),
    lastSeenAt: String(r.last_seen_at),
  };
}

function mapTeam(r: any): TeamRecord {
  return {
    id: String(r.id),
    name: String(r.name),
    slug: String(r.slug),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function mapMember(r: any): MemberRecord {
  return {
    teamId: String(r.team_id),
    userId: String(r.user_id),
    username: String(r.username),
    displayName: String(r.display_name),
    role: String(r.role) as TeamRole,
    createdAt: String(r.created_at),
  };
}

function mapAudit(r: any): AuditRecord {
  return {
    id: String(r.id),
    actorUserId: r.actor_user_id ?? undefined,
    actorUsername: r.actor_username ?? undefined,
    action: String(r.action),
    targetType: r.target_type ?? undefined,
    targetId: r.target_id ?? undefined,
    detail: r.detail ?? undefined,
    ip: r.ip ?? undefined,
    createdAt: String(r.created_at),
  };
}

function mapApiToken(r: any): ApiTokenRecord {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    teamId: String(r.team_id),
    name: String(r.name),
    tokenHash: String(r.token_hash),
    prefix: String(r.prefix),
    lastUsedAt: r.last_used_at ?? null,
    expiresAt: r.expires_at ?? null,
    revokedAt: r.revoked_at ?? null,
    createdAt: String(r.created_at),
  };
}
