// lib/modules/ops/service.ts
// OpsService：参数校验 → store/checker → 触发调度器 reschedule → 审计；
// 手动与定时检查共用 runCheckServer（in-flight 由 scheduler 的 tryAcquire/release 共享）。
import { resolveDbPath, resolveWorkspaceRoot } from "../../devflow/config";
import { getDevflowConfig, getRepository } from "../../devflow/runtime";
import { DevflowError } from "../../devflow/types";
import {
  AlertStatus,
  Clock,
  CreateServerInput,
  CreateWebhookInput,
  OpsStore,
  OpsSummary,
  OpsWebhookEvent,
  OpsWebhookView,
  PatchServerInput,
  PatchWebhookInput,
  Server,
  ServerAlert,
  ServerCheck,
  ServerChecker,
  ServerStats,
  SystemClock,
} from "../../core/ports";
import { evaluateAlerts } from "./alerts";
import { HttpServerChecker, resolveHealthUrl } from "./checker";
import {
  ALERT_TTL_DAYS,
  DEFAULT_STATS_WINDOW,
  DEFAULT_WEBHOOK_EVENTS,
  KEEP_CHECKS,
  MIN_INTERVAL_SEC,
  STATS_WINDOW_MS,
  WEBHOOK_EVENTS,
} from "./constants";
import { getOpsScheduler, noopScheduler, SchedulerPort } from "./scheduler";
import { SqliteOpsStore } from "./store";
import { dispatchWebhooks, maskWebhook, sanitizeWebhookUrl, validateWebhookUrl, webhookEventType } from "./webhooks";

export interface OpsServiceDeps {
  store: OpsStore;
  checker: ServerChecker;
  clock: Clock;
  scheduler?: SchedulerPort;
}

/** P2 开时记用户名，否则（auth-off 合成身份 username='local'）记 'me'。 */
export function actorName(user: { username: string }): string {
  return user.username === "local" ? "me" : user.username;
}

export class OpsService {
  constructor(private readonly deps: OpsServiceDeps) {}

  private get scheduler(): SchedulerPort {
    return this.deps.scheduler ?? noopScheduler;
  }

  listServers(teamId: string): Server[] {
    return this.deps.store.listServers(teamId);
  }

  getServerDetail(teamId: string, id: string): { server: Server; latestCheck: ServerCheck | null; openAlerts: ServerAlert[] } {
    const server = this.deps.store.getServer(teamId, id);
    if (!server) throw new DevflowError("服务器不存在", 404, "SERVER_NOT_FOUND");
    const page = this.deps.store.listChecks(id, 0, 1);
    const openAlerts = this.deps.store.listAlerts(teamId, { serverId: id }).filter((a) => a.status !== "resolved");
    return { server, latestCheck: page.checks[0] ?? null, openAlerts };
  }

  createServer(input: CreateServerInput): Server {
    const name = String(input.name ?? "").trim();
    if (!name) throw new DevflowError("服务器名称不能为空", 400, "NAME_REQUIRED");
    resolveHealthUrl(input.baseUrl, input.healthPath); // 400 INVALID_URL / INVALID_HEALTH_PATH
    this.validateInterval(input.intervalSec);
    this.validateTimeout(input.timeoutMs);
    this.validateStatus(input.expectedStatus);
    this.validateLatencyWarn(input.latencyWarnMs);
    if (this.deps.store.listServers(input.teamId).some((s) => s.name === name)) {
      throw new DevflowError("同团队下已存在同名服务器", 409, "SERVER_NAME_EXISTS");
    }
    const server = this.deps.store.createServer({ ...input, name });
    this.deps.store.audit(input.teamId, input.createdBy ?? "me", "server.create", "server", server.id, name);
    this.scheduler.reschedule(server);
    return server;
  }

  updateServer(teamId: string, id: string, patch: PatchServerInput, actor: string): Server {
    const existing = this.deps.store.getServer(teamId, id);
    if (!existing) throw new DevflowError("服务器不存在", 404, "SERVER_NOT_FOUND");
    if (patch.name != null && !String(patch.name).trim()) throw new DevflowError("服务器名称不能为空", 400, "NAME_REQUIRED");
    if (patch.baseUrl != null || patch.healthPath != null) {
      resolveHealthUrl(patch.baseUrl ?? existing.baseUrl, patch.healthPath ?? existing.healthPath);
    }
    if (patch.intervalSec != null) this.validateInterval(patch.intervalSec);
    if (patch.timeoutMs != null) this.validateTimeout(patch.timeoutMs);
    if (patch.expectedStatus != null) this.validateStatus(patch.expectedStatus);
    if (patch.latencyWarnMs !== undefined) this.validateLatencyWarn(patch.latencyWarnMs);
    if (patch.name != null) {
      const name = String(patch.name).trim();
      if (this.deps.store.listServers(teamId).some((s) => s.name === name && s.id !== id)) {
        throw new DevflowError("同团队下已存在同名服务器", 409, "SERVER_NAME_EXISTS");
      }
    }
    const server = this.deps.store.updateServer(teamId, id, patch);
    this.deps.store.audit(teamId, actor, "server.update", "server", id, JSON.stringify(patch));
    this.scheduler.reschedule(server);
    return server;
  }

  deleteServer(teamId: string, id: string, actor: string): void {
    const existing = this.deps.store.getServer(teamId, id);
    if (!existing) throw new DevflowError("服务器不存在", 404, "SERVER_NOT_FOUND");
    this.scheduler.stopServer(id);
    this.deps.store.deleteServer(teamId, id);
    this.deps.store.audit(teamId, actor, "server.delete", "server", id, existing.name);
  }

  async checkNow(teamId: string, id: string, actor: string): Promise<{ check: ServerCheck; alerts: ServerAlert[] }> {
    const server = this.deps.store.getServer(teamId, id);
    if (!server) throw new DevflowError("服务器不存在", 404, "SERVER_NOT_FOUND");
    if (!server.enabled) throw new DevflowError("服务器已停用", 409, "SERVER_DISABLED");
    const result = await this.runCheckServer(server, { manual: true, actor });
    if (!result) throw new DevflowError("服务器已被删除", 404, "SERVER_NOT_FOUND");
    return result;
  }

  /** 定时与手动共用：同一服务器不重叠；定时在途时跳过（null），手动在途时 409。 */
  async runCheckServer(
    server: Server,
    opts?: { manual?: boolean; actor?: string },
  ): Promise<{ check: ServerCheck; alerts: ServerAlert[] } | null> {
    if (!this.scheduler.tryAcquire(server.id)) {
      if (opts?.manual) throw new DevflowError("该服务器正在检查中", 409, "CHECK_IN_FLIGHT");
      return null;
    }
    try {
      const result = await this.deps.checker.check(server);
      // 在途删除：服务器已被删除则跳过，避免 insertCheck 触发外键约束
      if (!this.deps.store.getServer(server.teamId, server.id)) return null;
      const now = this.deps.clock.nowIso();
      const check = this.deps.store.insertCheck(server.id, result, now);
      const alerts = evaluateAlerts(this.deps.store, server, check, now);
      // 通知 best-effort：fire-and-forget，永不阻塞/破坏检查响应
      const webhookEvents = alerts
        .map((a) => ({ type: webhookEventType(a), alert: a, server }))
        .filter((e): e is { type: OpsWebhookEvent; alert: ServerAlert; server: Server } => e.type !== null);
      if (webhookEvents.length) void dispatchWebhooks(this.deps.store, server.teamId, webhookEvents);
      if (opts?.manual) {
        this.deps.store.audit(
          server.teamId,
          opts.actor ?? "me",
          "server.check",
          "server",
          server.id,
          `${check.status}${check.latencyMs != null ? ` ${check.latencyMs}ms` : ""}`,
        );
      }
      return { check, alerts };
    } finally {
      this.scheduler.release(server.id);
    }
  }

  listChecks(teamId: string, serverId: string, offset: number, limit: number): { checks: ServerCheck[]; total: number } {
    if (!this.deps.store.getServer(teamId, serverId)) throw new DevflowError("服务器不存在", 404, "SERVER_NOT_FOUND");
    return this.deps.store.listChecks(serverId, offset, limit);
  }

  listAlerts(teamId: string, filter?: { status?: AlertStatus; serverId?: string }) {
    return this.deps.store.listAlerts(teamId, filter);
  }

  ackAlert(teamId: string, id: string, by: string): ServerAlert {
    const alert = this.deps.store.getAlert(teamId, id);
    if (!alert) throw new DevflowError("告警不存在", 404, "ALERT_NOT_FOUND");
    const updated = this.deps.store.ackAlert(id, by, this.deps.clock.nowIso());
    if (!updated) throw new DevflowError("仅未确认的告警可确认", 409, "ALERT_NOT_OPEN");
    this.deps.store.audit(teamId, by, "alert.ack", "alert", id);
    return updated;
  }

  resolveAlert(teamId: string, id: string, by: string): ServerAlert {
    const alert = this.deps.store.getAlert(teamId, id);
    if (!alert) throw new DevflowError("告警不存在", 404, "ALERT_NOT_FOUND");
    if (alert.status === "resolved") throw new DevflowError("告警已恢复", 409, "ALERT_NOT_OPEN");
    this.deps.store.resolveAlert(id, this.deps.clock.nowIso());
    this.deps.store.audit(teamId, by, "alert.resolve", "alert", id);
    return this.deps.store.getAlert(teamId, id)!;
  }

  summary(teamId: string): OpsSummary {
    return this.deps.store.summary(teamId);
  }

  // ===== Webhooks =====

  listWebhooks(teamId: string): OpsWebhookView[] {
    return this.deps.store.listWebhooks(teamId).map(maskWebhook);
  }

  createWebhook(teamId: string, input: CreateWebhookInput, actor: string): OpsWebhookView {
    const name = String(input.name ?? "").trim();
    if (!name) throw new DevflowError("Webhook 名称不能为空", 400, "NAME_REQUIRED");
    const url = validateWebhookUrl(input.url ?? "");
    const events = normalizeWebhookEvents(input.events);
    const created = this.deps.store.createWebhook({ teamId, name, url, secret: input.secret, enabled: input.enabled, events });
    this.deps.store.audit(teamId, actor, "webhook.create", "webhook", created.id, name);
    return maskWebhook(created);
  }

  updateWebhook(teamId: string, id: string, patch: PatchWebhookInput, actor: string): OpsWebhookView {
    const existing = this.deps.store.getWebhook(teamId, id);
    if (!existing) throw new DevflowError("Webhook 不存在", 404, "WEBHOOK_NOT_FOUND");
    const p: PatchWebhookInput = {};
    if (patch.name !== undefined) {
      const name = String(patch.name ?? "").trim();
      if (!name) throw new DevflowError("Webhook 名称不能为空", 400, "NAME_REQUIRED");
      p.name = name;
    }
    if (patch.url !== undefined) p.url = validateWebhookUrl(patch.url);
    if (patch.secret !== undefined) {
      const s = typeof patch.secret === "string" ? patch.secret.trim() : patch.secret;
      p.secret = s ? s : null; // 空串清除 secret
    }
    if (patch.enabled !== undefined) p.enabled = !!patch.enabled;
    if (patch.events !== undefined) p.events = normalizeWebhookEvents(patch.events);
    const updated = this.deps.store.updateWebhook(teamId, id, p);
    this.deps.store.audit(
      teamId,
      actor,
      "webhook.update",
      "webhook",
      id,
      JSON.stringify({
        name: p.name,
        url: p.url !== undefined ? sanitizeWebhookUrl(p.url) : undefined,
        enabled: p.enabled,
        events: p.events,
        secret: p.secret !== undefined ? (p.secret ? "set" : "cleared") : undefined,
      }),
    );
    return maskWebhook(updated);
  }

  deleteWebhook(teamId: string, id: string, actor: string): void {
    const existing = this.deps.store.getWebhook(teamId, id);
    if (!existing) throw new DevflowError("Webhook 不存在", 404, "WEBHOOK_NOT_FOUND");
    this.deps.store.deleteWebhook(teamId, id);
    this.deps.store.audit(teamId, actor, "webhook.delete", "webhook", id, existing.name);
  }

  // ===== Stats =====

  getServerStats(teamId: string, serverId: string, sinceIso: string): ServerStats {
    if (!this.deps.store.getServer(teamId, serverId)) {
      throw new DevflowError("服务器不存在", 404, "SERVER_NOT_FOUND");
    }
    return this.deps.store.serverStats(serverId, sinceIso);
  }

  private validateInterval(v?: number): void {
    if (v == null) return;
    if (!Number.isInteger(v) || v < MIN_INTERVAL_SEC) {
      throw new DevflowError(`检查间隔不能小于 ${MIN_INTERVAL_SEC} 秒`, 400, "INVALID_INTERVAL");
    }
  }

  private validateTimeout(v?: number): void {
    if (v == null) return;
    if (!Number.isInteger(v) || v < 100 || v > 60000) {
      throw new DevflowError("超时必须在 100-60000 毫秒之间", 400, "INVALID_TIMEOUT");
    }
  }

  private validateStatus(v?: number): void {
    if (v == null) return;
    if (!Number.isInteger(v) || v < 100 || v > 599) {
      throw new DevflowError("预期状态码必须在 100-599 之间", 400, "INVALID_STATUS");
    }
  }

  private validateLatencyWarn(v?: number | null): void {
    if (v == null) return;
    if (!Number.isInteger(v) || v < 0 || v > 600000) {
      throw new DevflowError("延迟告警阈值必须在 0-600000 毫秒之间", 400, "INVALID_LATENCY_WARN");
    }
  }
}

/** 规范化事件订阅：缺省=全部；未知事件抛 400 INVALID_EVENTS；去重保序。 */
function normalizeWebhookEvents(raw: unknown): OpsWebhookEvent[] {
  if (raw === undefined) return [...DEFAULT_WEBHOOK_EVENTS] as OpsWebhookEvent[];
  if (!Array.isArray(raw)) throw new DevflowError("events 必须是数组", 400, "INVALID_EVENTS");
  const out: OpsWebhookEvent[] = [];
  for (const e of raw) {
    const s = String(e);
    if (!(WEBHOOK_EVENTS as readonly string[]).includes(s)) {
      throw new DevflowError(`未知事件 ${s}`, 400, "INVALID_EVENTS");
    }
    if (!out.includes(s as OpsWebhookEvent)) out.push(s as OpsWebhookEvent);
  }
  return out;
}

/** 解析统计窗口：24h|7d|30d，非法/缺省回退 24h（clamp）。 */
export function parseStatsWindow(raw: string | null): { window: string; sinceIso: string } {
  const w = raw ?? DEFAULT_STATS_WINDOW;
  // Object.hasOwn 防原型键（__proto__/constructor）落到对象而非数值
  const has = Object.hasOwn(STATS_WINDOW_MS, w);
  const ms = has ? STATS_WINDOW_MS[w] : STATS_WINDOW_MS[DEFAULT_STATS_WINDOW];
  return { window: has ? w : DEFAULT_STATS_WINDOW, sinceIso: new Date(Date.now() - ms).toISOString() };
}

// ===== 组装（composition root）：进程内单例，随数据库/工作区路径失效重建 =====

let svc: OpsService | null = null;
let svcKey = "";

/** 清空进程内单例缓存；由 runtime.resetRuntime() 在关闭数据库前调用。 */
export function resetOpsService(): void {
  svc = null;
  svcKey = "";
}

export async function getOpsService(): Promise<OpsService> {
  const cfg = await getDevflowConfig();
  const key = `${resolveDbPath(cfg)}|${resolveWorkspaceRoot(cfg)}`;
  if (!svc || key !== svcKey) {
    const repo = await getRepository();
    const store = new SqliteOpsStore(repo.database);
    const scheduler = getOpsScheduler();
    svc = new OpsService({ store, checker: new HttpServerChecker(), clock: SystemClock, scheduler });
    scheduler.runCheck = async (server) => {
      try {
        await svc!.runCheckServer(server);
      } catch (e) {
        console.error("[ops] scheduled check failed", e);
      }
    };
    scheduler.runRetention = () => store.runRetention(KEEP_CHECKS, ALERT_TTL_DAYS);
    scheduler.start(store.listAllServers());
    svcKey = key;
  }
  return svc;
}
