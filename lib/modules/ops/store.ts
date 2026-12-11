// lib/modules/ops/store.ts
// SqliteOpsStore：运维四张表的 SQLite 实现，只读写 servers/server_checks/alerts/ops_audit，
// 永不 SELECT flow / verification 表。
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { DevflowError } from "../../devflow/types";
import {
  AlertStatus,
  AlertType,
  AlertSeverity,
  CheckResult,
  CheckStatus,
  CreateServerInput,
  CreateWebhookInput,
  OpsStore,
  OpsSummary,
  OpsWebhook,
  PatchServerInput,
  PatchWebhookInput,
  Server,
  ServerAlert,
  ServerAlertWithName,
  ServerCheck,
  ServerStats,
  SystemClock,
} from "../../core/ports";
import { DEFAULT_TIMEOUT_MS, DEFAULT_WEBHOOK_EVENTS } from "./constants";

const SERVER_SELECT = `
  SELECT s.*,
    (SELECT c.status FROM server_checks c WHERE c.server_id = s.id ORDER BY c.checked_at DESC LIMIT 1) AS last_status,
    (SELECT c.latency_ms FROM server_checks c WHERE c.server_id = s.id ORDER BY c.checked_at DESC LIMIT 1) AS last_latency_ms,
    (SELECT c.checked_at FROM server_checks c WHERE c.server_id = s.id ORDER BY c.checked_at DESC LIMIT 1) AS last_checked_at
  FROM servers s
`;

export class SqliteOpsStore implements OpsStore {
  constructor(private readonly db: DatabaseSync) {}

  listServers(teamId: string): Server[] {
    const rows = this.db
      .prepare(`${SERVER_SELECT} WHERE s.team_id = ? ORDER BY s.created_at ASC`)
      .all(teamId) as any[];
    return rows.map(mapServer);
  }

  /** 仅供调度器启动时使用：列出全部服务器（不按团队过滤）。 */
  listAllServers(): Server[] {
    const rows = this.db.prepare(`${SERVER_SELECT} ORDER BY s.created_at ASC`).all() as any[];
    return rows.map(mapServer);
  }

  getServer(teamId: string, id: string): Server | null {
    const row = this.db
      .prepare(`${SERVER_SELECT} WHERE s.team_id = ? AND s.id = ?`)
      .get(teamId, id) as any;
    return row ? mapServer(row) : null;
  }

  createServer(input: CreateServerInput): Server {
    const id = randomUUID();
    const now = SystemClock.nowIso();
    this.db
      .prepare(`
        INSERT INTO servers
          (id, team_id, name, base_url, health_path, environment, tags, enabled,
           interval_sec, timeout_ms, expected_status, latency_warn_ms, created_by, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(
        id,
        input.teamId,
        input.name,
        input.baseUrl,
        input.healthPath ?? "/",
        input.environment ?? null,
        JSON.stringify(input.tags ?? []),
        (input.enabled ?? true) ? 1 : 0,
        Math.trunc(input.intervalSec ?? 60),
        Math.trunc(input.timeoutMs ?? DEFAULT_TIMEOUT_MS),
        Math.trunc(input.expectedStatus ?? 200),
        input.latencyWarnMs ?? null,
        input.createdBy ?? "me",
        now,
        now,
      );
    return this.getServer(input.teamId, id)!;
  }

  updateServer(teamId: string, id: string, patch: PatchServerInput): Server {
    if (!this.getServer(teamId, id)) throw new DevflowError("服务器不存在", 404, "SERVER_NOT_FOUND");
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (patch.name !== undefined) { sets.push("name = ?"); vals.push(patch.name); }
    if (patch.baseUrl !== undefined) { sets.push("base_url = ?"); vals.push(patch.baseUrl); }
    if (patch.healthPath !== undefined) { sets.push("health_path = ?"); vals.push(patch.healthPath); }
    if (patch.environment !== undefined) { sets.push("environment = ?"); vals.push(patch.environment ?? null); }
    if (patch.tags !== undefined) { sets.push("tags = ?"); vals.push(JSON.stringify(patch.tags)); }
    if (patch.enabled !== undefined) { sets.push("enabled = ?"); vals.push(patch.enabled ? 1 : 0); }
    if (patch.intervalSec !== undefined) { sets.push("interval_sec = ?"); vals.push(Math.trunc(patch.intervalSec)); }
    if (patch.timeoutMs !== undefined) { sets.push("timeout_ms = ?"); vals.push(Math.trunc(patch.timeoutMs)); }
    if (patch.expectedStatus !== undefined) { sets.push("expected_status = ?"); vals.push(Math.trunc(patch.expectedStatus)); }
    if (patch.latencyWarnMs !== undefined) { sets.push("latency_warn_ms = ?"); vals.push(patch.latencyWarnMs); }
    if (!sets.length) return this.getServer(teamId, id)!;
    sets.push("updated_at = ?");
    vals.push(SystemClock.nowIso(), teamId, id);
    this.db
      .prepare(`UPDATE servers SET ${sets.join(", ")} WHERE team_id = ? AND id = ?`)
      .run(...vals);
    return this.getServer(teamId, id)!;
  }

  deleteServer(teamId: string, id: string): void {
    this.db.prepare(`DELETE FROM servers WHERE team_id = ? AND id = ?`).run(teamId, id);
  }

  insertCheck(serverId: string, r: CheckResult, checkedAt: string): ServerCheck {
    const id = randomUUID();
    this.db
      .prepare(`
        INSERT INTO server_checks (id, server_id, status, http_status, latency_ms, error, checked_at)
        VALUES (?,?,?,?,?,?,?)`)
      .run(id, serverId, r.status, r.httpStatus, r.latencyMs, r.error ?? null, checkedAt);
    return { id, serverId, status: r.status, httpStatus: r.httpStatus, latencyMs: r.latencyMs, error: r.error, checkedAt };
  }

  listChecks(serverId: string, offset: number, limit: number): { checks: ServerCheck[]; total: number } {
    const total = Number(
      (this.db.prepare(`SELECT COUNT(*) AS n FROM server_checks WHERE server_id = ?`).get(serverId) as any).n,
    );
    const rows = this.db
      .prepare(`SELECT * FROM server_checks WHERE server_id = ? ORDER BY checked_at DESC LIMIT ? OFFSET ?`)
      .all(serverId, limit, offset) as any[];
    return { checks: rows.map(mapCheck), total };
  }

  lastNChecks(serverId: string, n: number): ServerCheck[] {
    const rows = this.db
      .prepare(`SELECT * FROM server_checks WHERE server_id = ? ORDER BY checked_at DESC LIMIT ?`)
      .all(serverId, n) as any[];
    return rows.map(mapCheck);
  }

  getOpenAlert(serverId: string, type: AlertType): ServerAlert | null {
    const row = this.db
      .prepare(`SELECT * FROM alerts WHERE server_id = ? AND type = ? AND status IN ('open','ack') ORDER BY opened_at DESC LIMIT 1`)
      .get(serverId, type) as any;
    return row ? mapAlert(row) : null;
  }

  openAlert(serverId: string, type: AlertType, severity: AlertSeverity, message: string, now: string): ServerAlert {
    const id = randomUUID();
    this.db
      .prepare(`INSERT INTO alerts (id, server_id, type, severity, status, message, opened_at) VALUES (?,?,?,?,?,?,?)`)
      .run(id, serverId, type, severity, "open", message, now);
    return this.getAlertById(id)!;
  }

  escalateAlert(id: string, severity: AlertSeverity): void {
    this.db.prepare(`UPDATE alerts SET severity = ? WHERE id = ?`).run(severity, id);
  }

  updateAlertMessage(id: string, message: string): void {
    this.db.prepare(`UPDATE alerts SET message = ? WHERE id = ?`).run(message, id);
  }

  resolveAlert(id: string, now: string): void {
    this.db.prepare(`UPDATE alerts SET status = 'resolved', resolved_at = ? WHERE id = ?`).run(now, id);
  }

  ackAlert(id: string, by: string, now: string): ServerAlert | null {
    const res = this.db
      .prepare(`UPDATE alerts SET status = 'ack', acked_at = ?, ack_by = ? WHERE id = ? AND status = 'open'`)
      .run(now, by, id);
    if (Number(res.changes) === 0) return null;
    return this.getAlertById(id);
  }

  listAlerts(teamId: string, filter?: { status?: AlertStatus; serverId?: string }): ServerAlertWithName[] {
    let sql = `SELECT a.*, s.name AS server_name FROM alerts a JOIN servers s ON s.id = a.server_id WHERE s.team_id = ?`;
    const args: unknown[] = [teamId];
    if (filter?.status) { sql += ` AND a.status = ?`; args.push(filter.status); }
    if (filter?.serverId) { sql += ` AND a.server_id = ?`; args.push(filter.serverId); }
    sql += ` ORDER BY a.opened_at DESC`;
    const rows = this.db.prepare(sql).all(...args) as any[];
    return rows.map((r) => ({ ...mapAlert(r), serverName: String(r.server_name) }));
  }

  getAlert(teamId: string, id: string): ServerAlert | null {
    const row = this.db
      .prepare(`SELECT a.* FROM alerts a JOIN servers s ON s.id = a.server_id WHERE a.id = ? AND s.team_id = ?`)
      .get(id, teamId) as any;
    return row ? mapAlert(row) : null;
  }

  audit(teamId: string, actor: string, action: string, targetType: string | null, targetId: string | null, detail?: string): void {
    this.db
      .prepare(`
        INSERT INTO ops_audit (id, team_id, actor, action, target_type, target_id, detail, created_at)
        VALUES (?,?,?,?,?,?,?,?)`)
      .run(randomUUID(), teamId, actor, action, targetType, targetId, detail ?? null, SystemClock.nowIso());
  }

  runRetention(keepChecks: number, alertTtlDays: number): void {
    const serverIds = (this.db.prepare(`SELECT DISTINCT server_id FROM server_checks`).all() as any[])
      .map((r) => String(r.server_id));
    const del = this.db.prepare(`
      DELETE FROM server_checks
      WHERE server_id = ? AND id NOT IN (
        SELECT id FROM server_checks WHERE server_id = ? ORDER BY checked_at DESC LIMIT ?
      )`);
    for (const sid of serverIds) del.run(sid, sid, keepChecks);
    const cutoff = new Date(Date.now() - alertTtlDays * 86400000).toISOString();
    this.db.prepare(`DELETE FROM alerts WHERE status = 'resolved' AND resolved_at < ?`).run(cutoff);
  }

  summary(teamId: string): OpsSummary {
    const servers = this.listServers(teamId);
    let up = 0;
    let down = 0;
    let unknown = 0;
    for (const s of servers) {
      if (s.lastStatus === "up") up++;
      else if (s.lastStatus === "down" || s.lastStatus === "timeout") down++;
      else unknown++;
    }
    const openAlerts = Number(
      (this.db.prepare(`
        SELECT COUNT(*) AS n FROM alerts a JOIN servers s ON s.id = a.server_id
        WHERE s.team_id = ? AND a.status IN ('open','ack')`).get(teamId) as any).n,
    );
    const criticalAlerts = Number(
      (this.db.prepare(`
        SELECT COUNT(*) AS n FROM alerts a JOIN servers s ON s.id = a.server_id
        WHERE s.team_id = ? AND a.severity = 'critical' AND a.status IN ('open','ack')`).get(teamId) as any).n,
    );
    const lastCheckedAt =
      (this.db.prepare(`
        SELECT MAX(c.checked_at) AS m FROM server_checks c JOIN servers s ON s.id = c.server_id
        WHERE s.team_id = ?`).get(teamId) as any).m ?? null;
    return { total: servers.length, up, down, unknown, openAlerts, criticalAlerts, lastCheckedAt };
  }

  // ===== Webhooks =====

  listWebhooks(teamId: string): OpsWebhook[] {
    const rows = this.db
      .prepare(`SELECT * FROM ops_webhooks WHERE team_id = ? ORDER BY created_at ASC`)
      .all(teamId) as any[];
    return rows.map(mapWebhook);
  }

  getWebhook(teamId: string, id: string): OpsWebhook | null {
    const row = this.db
      .prepare(`SELECT * FROM ops_webhooks WHERE team_id = ? AND id = ?`)
      .get(teamId, id) as any;
    return row ? mapWebhook(row) : null;
  }

  createWebhook(input: CreateWebhookInput): OpsWebhook {
    const id = randomUUID();
    const now = SystemClock.nowIso();
    this.db
      .prepare(`
        INSERT INTO ops_webhooks (id, team_id, name, url, secret, enabled, events, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(
        id,
        input.teamId,
        input.name,
        input.url,
        input.secret ?? null,
        (input.enabled ?? true) ? 1 : 0,
        JSON.stringify(input.events ?? DEFAULT_WEBHOOK_EVENTS),
        now,
        now,
      );
    return this.getWebhook(input.teamId, id)!;
  }

  updateWebhook(teamId: string, id: string, patch: PatchWebhookInput): OpsWebhook {
    if (!this.getWebhook(teamId, id)) throw new DevflowError("Webhook 不存在", 404, "WEBHOOK_NOT_FOUND");
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (patch.name !== undefined) { sets.push("name = ?"); vals.push(patch.name); }
    if (patch.url !== undefined) { sets.push("url = ?"); vals.push(patch.url); }
    if (patch.secret !== undefined) { sets.push("secret = ?"); vals.push(patch.secret ?? null); }
    if (patch.enabled !== undefined) { sets.push("enabled = ?"); vals.push(patch.enabled ? 1 : 0); }
    if (patch.events !== undefined) { sets.push("events = ?"); vals.push(JSON.stringify(patch.events)); }
    if (!sets.length) return this.getWebhook(teamId, id)!;
    sets.push("updated_at = ?");
    vals.push(SystemClock.nowIso(), teamId, id);
    this.db
      .prepare(`UPDATE ops_webhooks SET ${sets.join(", ")} WHERE team_id = ? AND id = ?`)
      .run(...vals);
    return this.getWebhook(teamId, id)!;
  }

  deleteWebhook(teamId: string, id: string): void {
    this.db.prepare(`DELETE FROM ops_webhooks WHERE team_id = ? AND id = ?`).run(teamId, id);
  }

  listEnabledWebhooks(teamId: string): OpsWebhook[] {
    const rows = this.db
      .prepare(`SELECT * FROM ops_webhooks WHERE team_id = ? AND enabled = 1 ORDER BY created_at ASC`)
      .all(teamId) as any[];
    return rows.map(mapWebhook);
  }

  // ===== Stats =====

  serverStats(serverId: string, sinceIso: string): ServerStats {
    const rows = this.db
      .prepare(`SELECT status, latency_ms FROM server_checks WHERE server_id = ? AND checked_at >= ? ORDER BY checked_at ASC`)
      .all(serverId, sinceIso) as any[];
    const total = rows.length;
    let up = 0;
    let down = 0;
    let timeout = 0;
    const latencies: number[] = [];
    for (const r of rows) {
      const status = String(r.status);
      if (status === "up") up++;
      else if (status === "down") down++;
      else if (status === "timeout") timeout++;
      if (r.latency_ms != null) latencies.push(Number(r.latency_ms));
    }
    const uptimePct = total === 0 ? 0 : Math.round((up / total) * 10000) / 100;
    const avgLatencyMs = latencies.length
      ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
      : null;
    const p95LatencyMs = latencies.length ? percentile(latencies, 95) : null;
    return { total, up, down, timeout, uptimePct, avgLatencyMs, p95LatencyMs, since: sinceIso };
  }

  private getAlertById(id: string): ServerAlert | null {
    const row = this.db.prepare(`SELECT * FROM alerts WHERE id = ?`).get(id) as any;
    return row ? mapAlert(row) : null;
  }
}

function percentile(values: number[], p: number): number {
  const arr = [...values].sort((a, b) => a - b);
  const idx = Math.ceil((p / 100) * arr.length) - 1;
  return Math.round(arr[Math.max(0, idx)]);
}

function mapServer(r: any): Server {
  return {
    id: String(r.id),
    teamId: String(r.team_id),
    name: String(r.name),
    baseUrl: String(r.base_url),
    healthPath: String(r.health_path),
    environment: r.environment ?? undefined,
    tags: parseJsonArray(r.tags),
    enabled: !!r.enabled,
    intervalSec: Number(r.interval_sec),
    timeoutMs: Number(r.timeout_ms),
    expectedStatus: Number(r.expected_status),
    latencyWarnMs: r.latency_warn_ms == null ? null : Number(r.latency_warn_ms),
    createdBy: String(r.created_by),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    lastStatus: (r.last_status ?? null) as CheckStatus | null,
    lastLatencyMs: r.last_latency_ms == null ? null : Number(r.last_latency_ms),
    lastCheckedAt: r.last_checked_at ?? null,
  };
}

function mapCheck(r: any): ServerCheck {
  return {
    id: String(r.id),
    serverId: String(r.server_id),
    status: String(r.status) as CheckStatus,
    httpStatus: r.http_status == null ? null : Number(r.http_status),
    latencyMs: r.latency_ms == null ? null : Number(r.latency_ms),
    error: r.error ?? undefined,
    checkedAt: String(r.checked_at),
  };
}

function mapAlert(r: any): ServerAlert {
  return {
    id: String(r.id),
    serverId: String(r.server_id),
    type: String(r.type) as AlertType,
    severity: String(r.severity) as AlertSeverity,
    status: String(r.status) as AlertStatus,
    message: String(r.message),
    openedAt: String(r.opened_at),
    ackedAt: r.acked_at ?? undefined,
    resolvedAt: r.resolved_at ?? undefined,
    ackBy: r.ack_by ?? undefined,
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

function mapWebhook(r: any): OpsWebhook {
  return {
    id: String(r.id),
    teamId: String(r.team_id),
    name: String(r.name),
    url: String(r.url),
    secret: r.secret ?? undefined,
    enabled: !!r.enabled,
    events: parseJsonArray(r.events) as OpsWebhook["events"],
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}
