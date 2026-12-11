"use client";

import { useCallback, useEffect, useState } from "react";
import { AppShell, PageHeader } from "@/app/components/AppShell";
import { EmptyState, RoleBadge, Spinner, formatDateTime } from "@/app/components/ui";

type Member = { userId: string; username: string; displayName: string; role: string; createdAt: string };
type TeamData = { authMode: string; team: { id: string; name: string; slug: string } | null; role: string; members: Member[] };
type AuditRow = { id: string; action: string; actorUsername?: string; targetId?: string; detail?: string; createdAt: string };

const ROLE_OPTIONS = ["member", "viewer", "admin"];

export default function TeamPage() {
  const [data, setData] = useState<TeamData | null>(null);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [username, setUsername] = useState("");
  const [role, setRole] = useState("member");
  const [password, setPassword] = useState("");
  const [adding, setAdding] = useState(false);
  const [meId, setMeId] = useState("");

  const load = useCallback(async () => {
    try {
      const [t, a, m] = await Promise.all([
        fetch("/api/teams"),
        fetch("/api/teams/audit"),
        fetch("/api/auth/me"),
      ]);
      const td = await t.json();
      if (!t.ok) throw new Error(td.error ?? "读取团队失败");
      setData(td);
      if (a.ok) setAudit((await a.json()).audit ?? []);
      else setAudit([]);
      if (m.ok) setMeId((await m.json()).user?.id ?? "");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const canManage = data?.role === "owner" || data?.role === "admin";

  async function add() {
    setAdding(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch(`/api/teams/${data!.team!.id}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, role, password: password || undefined }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "添加失败");
      setNotice(`已添加成员 ${d.member.username}`);
      setUsername("");
      setPassword("");
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAdding(false);
    }
  }

  async function changeRole(m: Member, next: string) {
    setError("");
    setNotice("");
    const res = await fetch(`/api/teams/${data!.team!.id}/members/${m.userId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: next }),
    });
    const d = await res.json();
    if (!res.ok) return setError(d.error ?? "改角色失败");
    setNotice(`已更新 ${m.username} 的角色`);
    load();
  }

  async function remove(m: Member) {
    if (!window.confirm(`确定移除成员 ${m.username}？`)) return;
    setError("");
    setNotice("");
    const res = await fetch(`/api/teams/${data!.team!.id}/members/${m.userId}`, { method: "DELETE" });
    const d = await res.json();
    if (!res.ok) return setError(d.error ?? "移除失败");
    setNotice(`已移除成员 ${m.username}`);
    load();
  }

  function canResetPassword(m: Member): boolean {
    if (!data || !meId) return false;
    if (data.role === "owner") return m.userId !== meId;
    if (data.role === "admin") return m.role === "member" || m.role === "viewer";
    return false;
  }

  async function resetPassword(m: Member) {
    const next = window.prompt(`为 ${m.username} 设置新密码（至少 8 位）：`);
    if (!next) return;
    setError("");
    setNotice("");
    const res = await fetch(`/api/teams/${data!.team!.id}/members/${m.userId}/password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: next }),
    });
    const d = await res.json();
    if (!res.ok) return setError(d.error ?? "重置失败");
    setNotice(`已重置 ${m.username} 的密码`);
  }

  return (
    <AppShell>
      <PageHeader kicker="团队与权限" title="团队" description="成员、角色与最近身份活动。权限仅服务端强制。" />

      {loading || !data ? (
        <Spinner label="读取团队…" />
      ) : data.authMode === "off" ? (
        <section className="panel">
          <EmptyState title="本地单机模式，未启用团队">
            <p>以 <code>DEVFLOW_AUTH=on</code> 启动可启用账号、团队与权限。</p>
          </EmptyState>
        </section>
      ) : (
        <div className="team-grid">
          <section className="panel">
            <div className="panel-head">
              <div>
                <p className="panel-title">{data.team!.name}</p>
                <p className="panel-note">slug: {data.team!.slug} · {data.members.length} 名成员</p>
              </div>
              {canManage ? (
                <div className="team-add">
                  <input
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="用户名"
                    aria-label="新成员用户名"
                  />
                  <select value={role} onChange={(e) => setRole(e.target.value)} aria-label="新成员角色">
                    {ROLE_OPTIONS.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="初始密码（新账号必填）"
                    aria-label="新成员初始密码"
                  />
                  <button type="button" className="btn btn-primary btn-sm" disabled={adding} onClick={add}>
                    {adding ? "添加中…" : "添加成员"}
                  </button>
                </div>
              ) : null}
            </div>
            {error ? <p className="form-error">{error}</p> : null}
            {notice ? <p className="form-notice">{notice}</p> : null}
            {data.members.length === 0 ? (
              <EmptyState title="暂无成员" />
            ) : (
              <div className="member-table">
                <div className="member-row member-head">
                  <span>用户名</span>
                  <span>显示名</span>
                  <span>角色</span>
                  <span>加入时间</span>
                  <span />
                </div>
                {data.members.map((m) => (
                  <div key={m.userId} className="member-row">
                    <span className="member-username">{m.username}</span>
                    <span>{m.displayName}</span>
                    <span>
                      <RoleBadge role={m.role} />
                    </span>
                    <span className="member-time">{formatDateTime(m.createdAt)}</span>
                    <span className="member-actions">
                      {canResetPassword(m) ? (
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => resetPassword(m)}>
                          重置密码
                        </button>
                      ) : null}
                      {canManage && m.role !== "owner" ? (
                        <>
                          <select
                            value={m.role}
                            onChange={(e) => changeRole(m, e.target.value)}
                            aria-label={`${m.username} 角色`}
                          >
                            {ROLE_OPTIONS.map((r) => (
                              <option key={r} value={r}>
                                {r}
                              </option>
                            ))}
                          </select>
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => remove(m)}>
                            移除
                          </button>
                        </>
                      ) : (
                        <span className="member-owner">owner</span>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="panel">
            <div className="panel-head">
              <div>
                <p className="panel-title">最近活动</p>
                <p className="panel-note">身份审计（登录/成员变更）</p>
              </div>
            </div>
            {audit.length === 0 ? (
              <EmptyState title="暂无身份活动" />
            ) : (
              <div className="activity-list">
                {audit.map((a) => (
                  <div key={a.id} className="activity-row">
                    <span className="activity-time">{formatDateTime(a.createdAt)}</span>
                    <span className="activity-main">
                      <span className="activity-action">{a.action}</span>
                    </span>
                    <span className="audit-actor">{a.actorUsername ?? "system"}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </AppShell>
  );
}
