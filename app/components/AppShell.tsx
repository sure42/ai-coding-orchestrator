"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { RoleBadge, StatusDot, formatTime, isRefreshEvent } from "./ui";

export interface RequirementSummary {
  id: string;
  title: string;
  status: string;
  currentStage: number;
  currentStageName: string;
  currentStageStatus: string;
  pendingCheckpoints: number;
  updatedAt: string;
}

const NAV = [
  { href: "/", label: "总览" },
  { href: "/board", label: "看板" },
  { href: "/templates", label: "模板库" },
  { href: "/team", label: "团队" },
  { href: "/ops", label: "运维" },
  { href: "/settings", label: "设置" },
];

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [requirements, setRequirements] = useState<RequirementSummary[]>([]);
  const [health, setHealth] = useState<{
    adapter?: string;
    requirements?: number;
    ok?: boolean;
  } | null>(null);
  const [me, setMe] = useState<{
    authMode: string;
    user: { displayName: string; role: string };
  } | null>(null);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  async function load() {
    try {
      const [r1, r2, r3] = await Promise.all([
        fetch("/api/requirements"),
        fetch("/api/health"),
        fetch("/api/auth/me"),
      ]);
      const list = await r1.json();
      setRequirements(Array.isArray(list) ? (list as RequirementSummary[]) : []);
      setHealth(r2.ok ? await r2.json() : { ok: false });
      if (r3.status === 401) {
        window.location.href = "/login";
        return;
      }
      if (r3.ok) setMe(await r3.json());
    } catch {
      /* 本地服务未就绪 */
    }
  }

  async function logout() {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      /* ignore */
    }
    window.location.href = "/login";
  }

  useEffect(() => {
    load();
    const es = new EventSource("/api/events");
    es.onmessage = (msg) => {
      try {
        const ev = JSON.parse(msg.data);
        if (!isRefreshEvent(ev)) return;
        if (refreshTimer.current) clearTimeout(refreshTimer.current);
        refreshTimer.current = setTimeout(load, 250);
      } catch {
        /* ignore */
      }
    };
    const onRefresh = () => load();
    window.addEventListener("devflow:refresh", onRefresh);
    return () => {
      es.close();
      window.removeEventListener("devflow:refresh", onRefresh);
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
    };
  }, []);

  const activeId = pathname.startsWith("/requirements/")
    ? pathname.split("/")[2]
    : null;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            {Array.from({ length: 9 }).map((_, i) => (
              <i key={i} className={i === 4 ? "lit" : undefined} />
            ))}
          </span>
          <span className="brand-word">
            devflow
            <small>研发流程控制台</small>
          </span>
        </div>

        <nav className="nav" aria-label="主导航">
          {NAV.map((n) => {
            const active =
              n.href === "/"
                ? pathname === "/"
                : pathname.startsWith(n.href);
            return (
              <Link
                key={n.href}
                href={n.href}
                className={`nav-item${active ? " active" : ""}`}
              >
                {n.label}
              </Link>
            );
          })}
        </nav>

        <div className="sidebar-section">
          <div className="sidebar-heading">
            <span>需求</span>
            <Link href="/?new=1" className="text-link">
              新建
            </Link>
          </div>
          <div className="req-list">
            {requirements.length === 0 ? (
              <p className="sidebar-empty">还没有需求。从一句话需求开始。</p>
            ) : (
              requirements.map((r) => (
                <Link
                  key={r.id}
                  href={`/requirements/${r.id}`}
                  className={`req-item${activeId === r.id ? " active" : ""}`}
                >
                  <span className="req-stage">{r.currentStage}</span>
                  <span className="req-main">
                    <span className="req-title">{r.title}</span>
                    <span className="req-meta">
                      {r.currentStageName}
                      {r.pendingCheckpoints > 0 ? " · 待签字" : ""}
                    </span>
                  </span>
                  <StatusDot status={r.currentStageStatus} />
                </Link>
              ))
            )}
          </div>
        </div>

        <div className="sidebar-user">
          {!me || me.authMode === "off" ? (
            <span className="user-line">
              <span className="user-avatar" aria-hidden="true" />
              <span className="user-main">
                <span className="user-name">本地用户</span>
              </span>
            </span>
          ) : (
            <details className="user-menu">
              <summary className="user-line">
                <span className="user-avatar" aria-hidden="true" />
                <span className="user-main">
                  <span className="user-name">{me.user.displayName}</span>
                  <RoleBadge role={me.user.role} />
                </span>
              </summary>
              <div className="user-dropdown">
                <Link href="/team" className="user-dropdown-item">
                  团队成员
                </Link>
                <button type="button" className="user-dropdown-item" onClick={logout}>
                  退出登录
                </button>
              </div>
            </details>
          )}
        </div>

        <div className="sidebar-foot">
          <span className={`status-dot tone-${health?.ok ? "ok" : "muted"}`} />
          <span>
            {health?.adapter === "claude-cli"
              ? "Claude Code CLI"
              : health?.adapter === "mock"
                ? "Mock 适配器"
                : "本地服务"}
          </span>
          <span className="sidebar-time">
            {health?.requirements != null
              ? `${health.requirements} 个需求`
              : ""}
          </span>
        </div>
      </aside>

      <main className="main">{children}</main>
    </div>
  );
}

export function PageHeader({
  kicker,
  title,
  description,
  actions,
}: {
  kicker?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div>
        {kicker ? <p className="page-kicker">{kicker}</p> : null}
        <h1 className="page-title">{title}</h1>
        {description ? <p className="page-desc">{description}</p> : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </header>
  );
}

export function LastUpdated({ iso }: { iso?: string }) {
  if (!iso) return null;
  return <span className="last-updated">更新于 {formatTime(iso)}</span>;
}
