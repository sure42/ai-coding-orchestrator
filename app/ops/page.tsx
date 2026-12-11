"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AppShell, PageHeader } from "@/app/components/AppShell";
import { EmptyState, formatTime } from "@/app/components/ui";

type OpsServer = {
  id: string;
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
  lastStatus: string | null;
  lastLatencyMs: number | null;
  lastCheckedAt: string | null;
};

type Summary = {
  total: number;
  up: number;
  down: number;
  unknown: number;
  openAlerts: number;
  criticalAlerts: number;
  lastCheckedAt: string | null;
};

type WebhookView = {
  id: string;
  teamId: string;
  name: string;
  url: string;
  enabled: boolean;
  events: string[];
  hasSecret: boolean;
  createdAt: string;
  updatedAt: string;
};

const DEFAULT_FORM = {
  name: "",
  baseUrl: "",
  healthPath: "/",
  environment: "",
  tags: "",
  intervalSec: 60,
  timeoutMs: 5000,
  expectedStatus: 200,
  latencyWarnMs: "",
};

const WEBHOOK_EVENT_LABEL: Record<string, string> = {
  "alert.opened": "新开告警",
  "alert.escalated": "告警升级",
  "alert.resolved": "告警恢复",
};

const DEFAULT_WEBHOOK_FORM = {
  name: "",
  url: "",
  secret: "",
  events: ["alert.opened", "alert.escalated", "alert.resolved"],
};

function ServerStatusBadge({ status }: { status: string | null }) {
  const tone = status === "up" ? "ok" : status === "down" || status === "timeout" ? "alert" : "muted";
  const label = status === "up" ? "正常" : status === "down" ? "异常" : status === "timeout" ? "超时" : "未知";
  return (
    <span className={`status-badge tone-${tone}`}>
      <span className="status-dot" aria-hidden="true" />
      {label}
    </span>
  );
}

export default function OpsPage() {
  const [servers, setServers] = useState<OpsServer[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [webhooks, setWebhooks] = useState<WebhookView[]>([]);
  const [editing, setEditing] = useState<OpsServer | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [form, setForm] = useState(DEFAULT_FORM);
  const [webhookForm, setWebhookForm] = useState(DEFAULT_WEBHOOK_FORM);
  const [editingWebhook, setEditingWebhook] = useState<WebhookView | null>(null);
  const [showWebhookForm, setShowWebhookForm] = useState(false);
  const [webhookBusy, setWebhookBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [s, m, w] = await Promise.all([
        fetch("/api/servers"),
        fetch("/api/ops/summary"),
        fetch("/api/ops/webhooks"),
      ]);
      const sd = await s.json();
      const md = await m.json();
      const wd = await w.json();
      if (s.ok) setServers(Array.isArray(sd.servers) ? sd.servers : []);
      if (m.ok) setSummary(md);
      if (w.ok) setWebhooks(Array.isArray(wd.webhooks) ? wd.webhooks : []);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [load]);

  function openCreate() {
    setEditing(null);
    setForm(DEFAULT_FORM);
    setShowForm(true);
    setError("");
  }

  function openEdit(s: OpsServer) {
    setEditing(s);
    setForm({
      name: s.name,
      baseUrl: s.baseUrl,
      healthPath: s.healthPath,
      environment: s.environment ?? "",
      tags: s.tags.join(","),
      intervalSec: s.intervalSec,
      timeoutMs: s.timeoutMs,
      expectedStatus: s.expectedStatus,
      latencyWarnMs: s.latencyWarnMs == null ? "" : String(s.latencyWarnMs),
    });
    setShowForm(true);
    setError("");
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const payload = {
      name: form.name.trim(),
      baseUrl: form.baseUrl.trim(),
      healthPath: form.healthPath.trim() || "/",
      environment: form.environment.trim() || undefined,
      tags: form.tags.split(",").map((t) => t.trim()).filter(Boolean),
      intervalSec: Number(form.intervalSec),
      timeoutMs: Number(form.timeoutMs),
      expectedStatus: Number(form.expectedStatus),
      latencyWarnMs: form.latencyWarnMs.trim() === "" ? null : Number(form.latencyWarnMs),
    };
    try {
      const res = await fetch(editing ? `/api/servers/${editing.id}` : "/api/servers", {
        method: editing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "保存失败");
      setShowForm(false);
      load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function checkNow(id: string) {
    try {
      const res = await fetch(`/api/servers/${id}/check`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "检查失败");
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function remove(id: string) {
    if (!confirm("确认删除该服务器？其检查历史与告警将一并删除。")) return;
    try {
      const res = await fetch(`/api/servers/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const d = await res.json();
        throw new Error(d.error ?? "删除失败");
      }
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  function openWebhookCreate() {
    setEditingWebhook(null);
    setWebhookForm(DEFAULT_WEBHOOK_FORM);
    setShowWebhookForm(true);
    setError("");
  }

  function openWebhookEdit(w: WebhookView) {
    setEditingWebhook(w);
    setWebhookForm({
      name: w.name,
      url: w.url,
      secret: "",
      events: w.events,
    });
    setShowWebhookForm(true);
    setError("");
  }

  async function submitWebhook(e: React.FormEvent) {
    e.preventDefault();
    setWebhookBusy(true);
    setError("");
    const payload: Record<string, unknown> = {
      name: webhookForm.name.trim(),
      url: webhookForm.url.trim(),
      events: webhookForm.events,
    };
    if (webhookForm.secret.trim() !== "") payload.secret = webhookForm.secret;
    try {
      const res = await fetch(
        editingWebhook ? `/api/ops/webhooks/${editingWebhook.id}` : "/api/ops/webhooks",
        {
          method: editingWebhook ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "保存失败");
      setShowWebhookForm(false);
      load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setWebhookBusy(false);
    }
  }

  async function toggleWebhook(w: WebhookView) {
    try {
      const res = await fetch(`/api/ops/webhooks/${w.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !w.enabled }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "操作失败");
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function removeWebhook(w: WebhookView) {
    if (!confirm(`确认删除 webhook「${w.name}」？`)) return;
    try {
      const res = await fetch(`/api/ops/webhooks/${w.id}`, { method: "DELETE" });
      if (!res.ok) {
        const d = await res.json();
        throw new Error(d.error ?? "删除失败");
      }
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  function toggleWebhookEvent(ev: string) {
    setWebhookForm((f) => ({
      ...f,
      events: f.events.includes(ev) ? f.events.filter((x) => x !== ev) : [...f.events, ev],
    }));
  }

  return (
    <AppShell>
      <PageHeader
        kicker="运维"
        title="服务器健康"
        description="纳管 HTTP(S) 服务器，周期性探活，按规则开/解告警。"
        actions={
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            添加服务器
          </button>
        }
      />

      {summary ? (
        <section className="stat-ledger">
          <div>
            <span className="stat-number">{summary.total}</span>
            <span className="stat-label">纳管服务器</span>
          </div>
          <div>
            <span className="stat-number">{summary.up}</span>
            <span className="stat-label">正常</span>
          </div>
          <div>
            <span className="stat-number">{summary.down}</span>
            <span className="stat-label">异常</span>
          </div>
          <div>
            <span className="stat-number">{summary.openAlerts}</span>
            <span className="stat-label">未处理告警</span>
          </div>
        </section>
      ) : null}

      {error ? <p className="form-error banner">{error}</p> : null}

      {showForm ? (
        <section className="panel ops-form">
          <div className="panel-head">
            <div>
              <p className="panel-title">{editing ? "编辑服务器" : "添加服务器"}</p>
              <p className="panel-note">地址仅支持 http/https，不带凭据</p>
            </div>
          </div>
          <form onSubmit={submit}>
            <div className="form-grid">
              <label className="field">
                <span>名称</span>
                <input aria-label="服务器名称" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
              </label>
              <label className="field">
                <span>地址（http/https）</span>
                <input aria-label="服务器地址" value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} placeholder="http://127.0.0.1:8080" required />
              </label>
              <label className="field">
                <span>健康路径</span>
                <input aria-label="健康路径" value={form.healthPath} onChange={(e) => setForm({ ...form, healthPath: e.target.value })} />
              </label>
              <label className="field">
                <span>环境</span>
                <input aria-label="环境" value={form.environment} onChange={(e) => setForm({ ...form, environment: e.target.value })} placeholder="dev|staging|prod" />
              </label>
              <label className="field">
                <span>标签（逗号分隔）</span>
                <input aria-label="标签" value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} />
              </label>
              <label className="field">
                <span>检查间隔（秒，≥15）</span>
                <input aria-label="检查间隔" type="number" min={15} value={form.intervalSec} onChange={(e) => setForm({ ...form, intervalSec: Number(e.target.value) })} />
              </label>
              <label className="field">
                <span>超时（毫秒）</span>
                <input aria-label="超时" type="number" value={form.timeoutMs} onChange={(e) => setForm({ ...form, timeoutMs: Number(e.target.value) })} />
              </label>
              <label className="field">
                <span>预期状态码</span>
                <input aria-label="预期状态码" type="number" value={form.expectedStatus} onChange={(e) => setForm({ ...form, expectedStatus: Number(e.target.value) })} />
              </label>
              <label className="field">
                <span>延迟告警阈值（毫秒，可空）</span>
                <input aria-label="延迟告警阈值" type="number" value={form.latencyWarnMs} onChange={(e) => setForm({ ...form, latencyWarnMs: e.target.value })} />
              </label>
            </div>
            <div className="ops-form-actions">
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
                {busy ? "保存中…" : "保存"}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowForm(false)}>
                取消
              </button>
            </div>
          </form>
        </section>
      ) : null}

      {showWebhookForm ? (
        <section className="panel ops-form">
          <div className="panel-head">
            <div>
              <p className="panel-title">{editingWebhook ? "编辑告警通知" : "添加告警通知"}</p>
              <p className="panel-note">地址仅支持 http/https，不带凭据；secret 用于 HMAC-SHA256 签名</p>
            </div>
          </div>
          <form onSubmit={submitWebhook}>
            <div className="form-grid">
              <label className="field">
                <span>名称</span>
                <input aria-label="Webhook 名称" value={webhookForm.name} onChange={(e) => setWebhookForm({ ...webhookForm, name: e.target.value })} required />
              </label>
              <label className="field">
                <span>回调地址（http/https）</span>
                <input aria-label="Webhook 地址" value={webhookForm.url} onChange={(e) => setWebhookForm({ ...webhookForm, url: e.target.value })} placeholder="http://127.0.0.1:8080/hook" required />
              </label>
              <label className="field">
                <span>签名 secret{editingWebhook?.hasSecret ? "（留空保持不变）" : ""}</span>
                <input aria-label="签名 secret" type="password" value={webhookForm.secret} onChange={(e) => setWebhookForm({ ...webhookForm, secret: e.target.value })} autoComplete="new-password" />
              </label>
            </div>
            <div className="button-row">
              {Object.keys(WEBHOOK_EVENT_LABEL).map((ev) => (
                <label key={ev} className="btn btn-ghost btn-sm">
                  <input
                    type="checkbox"
                    checked={webhookForm.events.includes(ev)}
                    onChange={() => toggleWebhookEvent(ev)}
                    style={{ marginRight: 6 }}
                  />
                  {WEBHOOK_EVENT_LABEL[ev]}
                </label>
              ))}
            </div>
            <div className="ops-form-actions">
              <button type="submit" className="btn btn-primary btn-sm" disabled={webhookBusy}>
                {webhookBusy ? "保存中…" : "保存"}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowWebhookForm(false)}>
                取消
              </button>
            </div>
          </form>
        </section>
      ) : null}

      <section className="panel">
        <div className="panel-head">
          <div>
            <p className="panel-title">服务器清单</p>
            <p className="panel-note">状态来自最近一次检查</p>
          </div>
        </div>
        {servers.length === 0 ? (
          <EmptyState title="还没有纳管服务器">
            <p>点右上角「添加服务器」，把需要探活的 HTTP 服务纳管进来。</p>
          </EmptyState>
        ) : (
          <div className="ledger">
            <div className="ops-row ops-head">
              <span>服务器</span>
              <span>地址</span>
              <span>环境</span>
              <span>状态</span>
              <span>延迟 / 检查</span>
              <span />
            </div>
            {servers.map((s) => (
              <div key={s.id} className="ops-row">
                <Link href={`/ops/${s.id}`} className="ledger-title">
                  {s.name}
                  {s.tags.length ? <span className="queue-meta"> {s.tags.join(" ")}</span> : null}
                </Link>
                <span className="ops-cell">{s.baseUrl}{s.healthPath}</span>
                <span className="ops-cell">{s.environment ?? "—"}</span>
                <ServerStatusBadge status={s.lastStatus} />
                <span className="ops-cell">
                  {s.lastLatencyMs != null ? `${s.lastLatencyMs}ms` : "—"}
                  {s.lastCheckedAt ? ` · ${formatTime(s.lastCheckedAt)}` : ""}
                </span>
                <span className="ops-row-actions">
                  <button type="button" className="btn btn-sm" onClick={() => checkNow(s.id)}>立即检查</button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => openEdit(s)}>编辑</button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => remove(s.id)}>删除</button>
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <p className="panel-title">告警通知</p>
            <p className="panel-note">告警新开/升级/恢复时向 webhook 推送；失败仅记录审计，不影响检查</p>
          </div>
          <button type="button" className="btn btn-sm" onClick={openWebhookCreate}>
            添加 Webhook
          </button>
        </div>
        {webhooks.length === 0 ? (
          <EmptyState title="还没有 webhook">
            <p>点「添加 Webhook」，把告警事件推送到你的聊天/告警平台。</p>
          </EmptyState>
        ) : (
          <div className="ledger">
            <div className="ops-row ops-head">
              <span>名称</span>
              <span>地址</span>
              <span>状态</span>
              <span>订阅事件</span>
              <span>签名</span>
              <span />
            </div>
            {webhooks.map((w) => (
              <div key={w.id} className="ops-row">
                <span className="ledger-title">{w.name}</span>
                <span className="ops-cell">{w.url}</span>
                <span className={`status-badge tone-${w.enabled ? "ok" : "muted"}`}>
                  <span className="status-dot" aria-hidden="true" />
                  {w.enabled ? "启用" : "停用"}
                </span>
                <span className="ops-cell">
                  {w.events.map((ev) => WEBHOOK_EVENT_LABEL[ev] ?? ev).join(" · ")}
                </span>
                <span className="ops-cell">{w.hasSecret ? "已设置" : "无"}</span>
                <span className="ops-row-actions">
                  <button type="button" className="btn btn-sm" onClick={() => toggleWebhook(w)}>
                    {w.enabled ? "停用" : "启用"}
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => openWebhookEdit(w)}>编辑</button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => removeWebhook(w)}>删除</button>
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </AppShell>
  );
}
