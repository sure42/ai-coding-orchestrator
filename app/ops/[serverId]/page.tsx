"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { AppShell, PageHeader } from "@/app/components/AppShell";
import { EmptyState, formatDateTime } from "@/app/components/ui";

type ServerDetail = {
  server: {
    id: string; name: string; baseUrl: string; healthPath: string;
    environment?: string; tags: string[]; enabled: boolean;
    intervalSec: number; timeoutMs: number; expectedStatus: number; latencyWarnMs: number | null;
    lastStatus: string | null; lastLatencyMs: number | null; lastCheckedAt: string | null;
  };
  latestCheck: { status: string; httpStatus: number | null; latencyMs: number | null; error?: string; checkedAt: string } | null;
  openAlerts: AlertRow[];
};

type CheckRow = {
  id: string; status: string; httpStatus: number | null; latencyMs: number | null; error?: string; checkedAt: string;
};

type AlertRow = {
  id: string; serverId: string; serverName: string; type: string; severity: string;
  status: string; message: string; openedAt: string; ackedAt?: string; resolvedAt?: string; ackBy?: string;
};

type Stats = {
  total: number;
  up: number;
  down: number;
  timeout: number;
  uptimePct: number;
  avgLatencyMs: number | null;
  p95LatencyMs: number | null;
  since: string;
};

const WINDOWS = ["24h", "7d", "30d"] as const;

const PAGE = 50;
const CHECK_LABEL: Record<string, string> = { up: "正常", down: "异常", timeout: "超时" };
const ALERT_TYPE_LABEL: Record<string, string> = { down: "宕机", latency: "延迟" };
const ALERT_STATUS_LABEL: Record<string, string> = { open: "未处理", ack: "已确认", resolved: "已恢复" };

function tone(status: string | null): string {
  return status === "up" ? "ok" : status === "down" || status === "timeout" ? "alert" : "muted";
}

export default function OpsServerPage() {
  const { serverId } = useParams<{ serverId: string }>();
  const [detail, setDetail] = useState<ServerDetail | null>(null);
  const [checks, setChecks] = useState<CheckRow[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState("");
  const [stats, setStats] = useState<Stats | null>(null);
  const [window, setWindow] = useState<string>("24h");

  const load = useCallback(async () => {
    if (!serverId) return;
    try {
      const [d, c, a] = await Promise.all([
        fetch(`/api/servers/${serverId}`),
        fetch(`/api/servers/${serverId}/checks?offset=0&limit=${PAGE}`),
        fetch(`/api/alerts?serverId=${serverId}`),
      ]);
      const dd = await d.json();
      const cd = await c.json();
      const ad = await a.json();
      if (!d.ok) throw new Error(dd.error ?? "加载失败");
      setDetail({ server: dd.server, latestCheck: dd.latestCheck, openAlerts: ad.alerts ?? [] });
      setChecks(cd.checks ?? []);
      setTotal(cd.total ?? 0);
      setOffset(0);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [serverId]);

  const loadStats = useCallback(async () => {
    if (!serverId) return;
    try {
      const res = await fetch(`/api/servers/${serverId}/stats?window=${window}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "统计加载失败");
      setStats(data);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [serverId, window]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    loadStats();
  }, [loadStats]);

  async function loadMore() {
    const next = offset + PAGE;
    try {
      const res = await fetch(`/api/servers/${serverId}/checks?offset=${next}&limit=${PAGE}`);
      const data = await res.json();
      setChecks((prev) => [...prev, ...(data.checks ?? [])]);
      setOffset(next);
      setTotal(data.total ?? total);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function alertAction(id: string, action: "ack" | "resolve") {
    try {
      const res = await fetch(`/api/alerts/${id}/${action}`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "操作失败");
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  if (!detail) {
    return (
      <AppShell>
        <PageHeader kicker="运维" title={error || "加载中…"} />
        <p className="panel-note view-loading">{error ? "" : "加载中…"}</p>
      </AppShell>
    );
  }

  const s = detail.server;

  return (
    <AppShell>
      <PageHeader
        kicker="运维"
        title={s.name}
        description={s.baseUrl + s.healthPath}
        actions={<Link href="/ops" className="btn btn-ghost">返回清单</Link>}
      />

      {error ? <p className="form-error banner">{error}</p> : null}

      <section className="panel">
        <div className="panel-head">
          <div>
            <p className="panel-title">可用性概览</p>
            <p className="panel-note">按窗口内检查记录统计</p>
          </div>
          <div className="ops-row-actions">
            {WINDOWS.map((w) => (
              <button
                key={w}
                type="button"
                className={`btn btn-sm ${window === w ? "btn-primary" : "btn-ghost"}`}
                onClick={() => setWindow(w)}
              >
                {w}
              </button>
            ))}
          </div>
        </div>
        {stats ? (
          <div className="stat-ledger">
            <div>
              <span className="stat-number">{stats.uptimePct}%</span>
              <span className="stat-label">可用性（up / 总检查）</span>
            </div>
            <div>
              <span className="stat-number">{stats.avgLatencyMs != null ? `${stats.avgLatencyMs}ms` : "—"}</span>
              <span className="stat-label">平均延迟</span>
            </div>
            <div>
              <span className="stat-number">{stats.p95LatencyMs != null ? `${stats.p95LatencyMs}ms` : "—"}</span>
              <span className="stat-label">P95 延迟</span>
            </div>
            <div>
              <span className="stat-number">{stats.total}</span>
              <span className="stat-label">检查次数（up {stats.up} / down {stats.down} / 超时 {stats.timeout}）</span>
            </div>
          </div>
        ) : (
          <p className="panel-note view-loading">加载中…</p>
        )}
      </section>

      <div className="ops-grid">
        <section className="panel">
          <div className="panel-head">
            <div>
              <p className="panel-title">当前状态</p>
              <p className="panel-note">最近一次检查</p>
            </div>
            <span className={`status-badge tone-${tone(s.lastStatus)}`}>
              <span className="status-dot" aria-hidden="true" />
              {CHECK_LABEL[s.lastStatus ?? ""] ?? "未知"}
            </span>
          </div>
          <div className="kv-row"><span>地址</span><code>{s.baseUrl}{s.healthPath}</code></div>
          <div className="kv-row"><span>环境</span><span>{s.environment ?? "—"}</span></div>
          <div className="kv-row"><span>标签</span><span>{s.tags.length ? s.tags.join(", ") : "—"}</span></div>
          <div className="kv-row"><span>检查间隔</span><span>{s.intervalSec}s · 超时 {s.timeoutMs}ms</span></div>
          <div className="kv-row"><span>预期状态码</span><span>{s.expectedStatus}</span></div>
          <div className="kv-row"><span>延迟阈值</span><span>{s.latencyWarnMs != null ? `${s.latencyWarnMs}ms` : "不启用"}</span></div>
          <div className="kv-row">
            <span>最近检查</span>
            <span>
              {s.lastCheckedAt ? formatDateTime(s.lastCheckedAt) : "从未检查"}
              {s.lastLatencyMs != null ? ` · ${s.lastLatencyMs}ms` : ""}
            </span>
          </div>
          {detail.latestCheck?.error ? (
            <div className="kv-row"><span>错误</span><code>{detail.latestCheck.error}</code></div>
          ) : null}
        </section>

        <section className="panel">
          <div className="panel-head">
            <div>
              <p className="panel-title">告警</p>
              <p className="panel-note">未处理 / 已恢复</p>
            </div>
          </div>
          {detail.openAlerts.length === 0 ? (
            <EmptyState title="没有告警" />
          ) : (
            <div className="activity-list">
              {detail.openAlerts.map((a) => (
                <div key={a.id} className="activity-row">
                  <span className="activity-time">{formatDateTime(a.openedAt)}</span>
                  <span className="activity-main">
                    <span className={`status-badge tone-${a.severity === "critical" ? "alert" : "wait"}`}>
                      <span className="status-dot" aria-hidden="true" />
                      {ALERT_TYPE_LABEL[a.type] ?? a.type} · {a.severity === "critical" ? "严重" : "警告"}
                    </span>
                    <span className="activity-action">{a.message}</span>
                  </span>
                  <span className="ops-row-actions">
                    <span className="activity-action">{ALERT_STATUS_LABEL[a.status] ?? a.status}</span>
                    {a.status === "open" ? (
                      <button type="button" className="btn btn-sm" onClick={() => alertAction(a.id, "ack")}>ack</button>
                    ) : null}
                    {a.status === "open" || a.status === "ack" ? (
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => alertAction(a.id, "resolve")}>resolve</button>
                    ) : null}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <section className="panel">
        <div className="panel-head">
          <div>
            <p className="panel-title">检查历史</p>
            <p className="panel-note">共 {total} 条，按时间倒序</p>
          </div>
        </div>
        {checks.length === 0 ? (
          <EmptyState title="还没有检查记录">
            <p>点清单页「立即检查」或在配置里启用周期性检查。</p>
          </EmptyState>
        ) : (
          <>
            <div className="run-table">
              <div className="ops-history-row ops-history-head">
                <span>时间</span>
                <span>状态</span>
                <span>HTTP</span>
                <span>延迟</span>
                <span>错误</span>
              </div>
              {checks.map((c) => (
                <div key={c.id} className="ops-history-row">
                  <span className="ops-cell">{formatDateTime(c.checkedAt)}</span>
                  <span className={`status-badge tone-${tone(c.status)}`}>
                    <span className="status-dot" aria-hidden="true" />
                    {CHECK_LABEL[c.status] ?? c.status}
                  </span>
                  <span className="ops-cell">{c.httpStatus ?? "—"}</span>
                  <span className="ops-cell">{c.latencyMs != null ? `${c.latencyMs}ms` : "—"}</span>
                  <span className="ops-cell">{c.error ?? ""}</span>
                </div>
              ))}
            </div>
            {offset + checks.length < total ? (
              <div className="ops-form-actions">
                <button type="button" className="btn btn-ghost btn-sm" onClick={loadMore}>加载更多</button>
              </div>
            ) : null}
          </>
        )}
      </section>
    </AppShell>
  );
}
