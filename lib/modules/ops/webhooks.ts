// lib/modules/ops/webhooks.ts
// Webhook 通知：URL 校验、HMAC-SHA256 签名、best-effort 投递。
// 投递永不抛出（失败只审计 webhook.failed），服务端检查流程不因通知失败而中断。
import { createHmac } from "node:crypto";
import { DevflowError } from "../../devflow/types";
import {
  OpsStore,
  OpsWebhook,
  OpsWebhookEvent,
  OpsWebhookView,
  Server,
  ServerAlert,
} from "../../core/ports";
import { WEBHOOK_EVENTS, WEBHOOK_TIMEOUT_MS } from "./constants";
import { assertAllowedPort } from "./checker";

/** webhook 地址校验：仅 http/https、拒绝内嵌凭据、受 OPS_ALLOWED_PORTS 白名单约束。返回归一化 href。 */
export function validateWebhookUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(String(raw ?? "").trim());
  } catch {
    throw new DevflowError("Webhook 地址不合法", 400, "INVALID_URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new DevflowError("仅支持 http/https 地址", 400, "INVALID_URL");
  }
  if (url.username || url.password) {
    throw new DevflowError("地址不能携带凭据", 400, "INVALID_URL");
  }
  assertAllowedPort(url);
  return url.href;
}

/** 审计用脱敏 URL：只保留 origin + pathname，去掉 query/hash（query 可能含密钥）。 */
export function sanitizeWebhookUrl(raw: string): string {
  try {
    const u = new URL(raw);
    return `${u.origin}${u.pathname}`;
  } catch {
    return raw;
  }
}

/** HMAC-SHA256 over raw body，返回十六进制小写。 */
export function hmacSha256(secret: string, body: string): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}

/** 对外视图：secret 永不透出。 */
export function maskWebhook(w: OpsWebhook): OpsWebhookView {
  return {
    id: w.id,
    teamId: w.teamId,
    name: w.name,
    url: w.url,
    enabled: w.enabled,
    events: w.events,
    hasSecret: !!w.secret,
    createdAt: w.createdAt,
    updatedAt: w.updatedAt,
  };
}

/** 从告警变化映射到 webhook 事件类型；非新开/升级/恢复返回 null。 */
export function webhookEventType(a: ServerAlert): OpsWebhookEvent | null {
  if (a.status === "resolved") return "alert.resolved";
  if (a.severity === "critical") return "alert.escalated";
  if (a.status === "open") return "alert.opened";
  return null;
}

export interface WebhookEventInput {
  type: OpsWebhookEvent;
  alert: ServerAlert;
  server: Server;
}

export interface WebhookPayload {
  event: OpsWebhookEvent;
  teamId: string;
  serverId: string;
  serverName: string;
  alertId: string;
  alertType: string;
  severity: string;
  message: string;
  openedAt: string;
  resolvedAt: string | null;
  at: string;
}

/** best-effort：按事件分发到启用且订阅了该事件的团队 webhook；整体永不 reject。 */
export async function dispatchWebhooks(
  store: OpsStore,
  teamId: string,
  events: WebhookEventInput[],
): Promise<void> {
  try {
    if (!events.length) return;
    const webhooks = store.listEnabledWebhooks(teamId).filter((w) => w.events.length > 0);
    if (!webhooks.length) return;
    const at = new Date().toISOString();
    await Promise.all(webhooks.map((wh) => deliverMatching(store, teamId, wh, events, at)));
  } catch (e) {
    console.error("[ops] webhook dispatch failed", e);
  }
}

async function deliverMatching(
  store: OpsStore,
  teamId: string,
  wh: OpsWebhook,
  events: WebhookEventInput[],
  at: string,
): Promise<void> {
  for (const ev of events) {
    if (!wh.events.includes(ev.type)) continue;
    await deliver(store, teamId, wh, ev, at);
  }
}

async function deliver(
  store: OpsStore,
  teamId: string,
  wh: OpsWebhook,
  ev: WebhookEventInput,
  at: string,
): Promise<void> {
  const payload: WebhookPayload = {
    event: ev.type,
    teamId,
    serverId: ev.server.id,
    serverName: ev.server.name,
    alertId: ev.alert.id,
    alertType: ev.alert.type,
    severity: ev.alert.severity,
    message: ev.alert.message,
    openedAt: ev.alert.openedAt,
    resolvedAt: ev.alert.resolvedAt ?? null,
    at,
  };
  const body = JSON.stringify(payload);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (wh.secret) headers["X-Devflow-Signature"] = `sha256=${hmacSha256(wh.secret, body)}`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS);
    let res: Response;
    try {
      // redirect: manual —— 不跟随重定向，3xx 一律视为投递失败
      res = await fetch(wh.url, {
        method: "POST",
        headers,
        body,
        signal: controller.signal,
        redirect: "manual",
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    void res.body?.cancel();
    store.audit(teamId, "system", "webhook.sent", "webhook", wh.id, `${ev.type} → ${sanitizeWebhookUrl(wh.url)}`);
  } catch (e) {
    console.error("[ops] webhook delivery failed", sanitizeWebhookUrl(wh.url), e);
    try {
      store.audit(
        teamId,
        "system",
        "webhook.failed",
        "webhook",
        wh.id,
        `${ev.type} → ${sanitizeWebhookUrl(wh.url)}: ${(e as Error)?.message ?? String(e)}`,
      );
    } catch {
      /* audit 也 best-effort */
    }
  }
}

export { WEBHOOK_EVENTS };
