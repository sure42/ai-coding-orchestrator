"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AppShell, PageHeader, type RequirementSummary } from "@/app/components/AppShell";
import {
  EmptyState,
  StatusBadge,
  StatusDot,
  actionLabel,
  formatDateTime,
  formatTime,
  isRefreshEvent,
  requirementStatusLabel,
} from "@/app/components/ui";

type Activity = {
  id: string;
  requirementId: string;
  requirementTitle: string;
  actor: string;
  action: string;
  detail?: string;
  createdAt: string;
};

export default function DashboardPage() {
  const router = useRouter();
  const [requirements, setRequirements] = useState<RequirementSummary[]>([]);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [title, setTitle] = useState("");
  const [repoDir, setRepoDir] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  async function load() {
    try {
      const [r1, r2] = await Promise.all([
        fetch("/api/requirements"),
        fetch("/api/activity?limit=60"),
      ]);
      const list = await r1.json();
      setRequirements(Array.isArray(list) ? (list as RequirementSummary[]) : []);
      const acts = await r2.json();
      // 活动流只保留高信号事件；导入/图节点的批量写入留给需求详情审计
      setActivity(
        Array.isArray(acts)
          ? (acts as Activity[]).filter(
              (a) =>
                !a.action.startsWith("stage.set.") && a.action !== "graph.node",
            )
          : [],
      );
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    load();
    if (new URLSearchParams(window.location.search).get("new") === "1") {
      setTimeout(() => inputRef.current?.focus(), 50);
    }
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
    return () => {
      es.close();
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
    };
  }, []);

  async function createRequirement(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return setError("先写一句话需求");
    setCreating(true);
    setError("");
    try {
      const res = await fetch("/api/requirements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          rawInput: title.trim(),
          repoDir: repoDir.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "新建失败");
      router.push(`/requirements/${data.requirement.id}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setCreating(false);
    }
  }

  const awaiting = requirements.filter(
    (r) =>
      r.currentStageStatus === "awaiting_checkpoint" || r.pendingCheckpoints > 0,
  );
  const active = requirements.filter((r) => r.status === "active");
  const completed = requirements.filter((r) => r.status === "completed");
  const recent = requirements.slice(0, 12);

  return (
    <AppShell>
      <PageHeader
        kicker="本地研发流程运行时"
        title="把流程变成一张可回看的图"
        description="一个需求一条流程。卡点没签字，流程不会往下走；产物落盘之后，旧版本只读。"
      />

      <form className="docket" onSubmit={createRequirement}>
        <div className="docket-mark" aria-hidden="true">
          <span>新</span>
        </div>
        <div className="docket-fields">
          <label className="docket-main">
            <span>一句话需求</span>
            <input
              ref={inputRef}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：登录失败 3 次锁定 5 分钟"
              aria-label="一句话需求"
            />
          </label>
          <label className="docket-repo">
            <span>代码库（可选）</span>
            <input
              value={repoDir}
              onChange={(e) => setRepoDir(e.target.value)}
              placeholder="D:\\code\\your-repo"
              aria-label="代码库绝对路径"
            />
          </label>
        </div>
        <button type="submit" className="btn btn-primary" disabled={creating}>
          {creating ? "创建中…" : "新建需求"}
        </button>
      </form>
      {error ? <p className="form-error banner">{error}</p> : null}

      <section className="stat-ledger">
        <div>
          <span className="stat-number">{active.length}</span>
          <span className="stat-label">进行中的需求</span>
        </div>
        <div>
          <span className="stat-number">{awaiting.length}</span>
          <span className="stat-label">等你签字</span>
        </div>
        <div>
          <span className="stat-number">{completed.length}</span>
          <span className="stat-label">已完成</span>
        </div>
        <div>
          <span className="stat-number">{requirements.length}</span>
          <span className="stat-label">全部实例</span>
        </div>
      </section>

      <div className="dashboard-grid">
        <section className="panel">
          <div className="panel-head">
            <div>
              <p className="panel-title">待你签字</p>
              <p className="panel-note">卡点未通过，阶段不会推进</p>
            </div>
            <span className="panel-note">{awaiting.length} 项</span>
          </div>
          {awaiting.length === 0 ? (
            <EmptyState title="没有待签字项">
              <p>当前没有卡点停住。新建需求或运行当前阶段，让流程往前走。</p>
            </EmptyState>
          ) : (
            <div className="queue-list">
              {awaiting.map((r) => (
                <Link key={r.id} href={`/requirements/${r.id}`} className="queue-row">
                  <span className="queue-stage">{r.currentStage}</span>
                  <span className="queue-main">
                    <span className="queue-title">{r.title}</span>
                    <span className="queue-meta">
                      {r.currentStageName} · 更新于 {formatTime(r.updatedAt)}
                    </span>
                  </span>
                  <StatusBadge status={r.currentStageStatus} />
                  <span className="queue-go">去签字</span>
                </Link>
              ))}
            </div>
          )}
        </section>

        <section className="panel">
          <div className="panel-head">
            <div>
              <p className="panel-title">最近活动</p>
              <p className="panel-note">来自审计日志与实时事件</p>
            </div>
            <button type="button" className="link-button" onClick={load}>
              刷新
            </button>
          </div>
          {activity.length === 0 ? (
            <EmptyState title="还没有活动" />
          ) : (
            <div className="activity-list">
              {activity.slice(0, 14).map((a) => (
                <div key={a.id} className="activity-row">
                  <span className="activity-time">{formatTime(a.createdAt)}</span>
                  <span className="activity-main">
                    <Link href={`/requirements/${a.requirementId}`} className="activity-req">
                      {a.requirementTitle}
                    </Link>
                    <span className="activity-action">{actionLabel(a.action)}</span>
                  </span>
                  <span className={`audit-actor actor-${a.actor}`}>{a.actor}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <section className="panel">
        <div className="panel-head">
          <div>
            <p className="panel-title">全部需求</p>
            <p className="panel-note">按更新时间倒序</p>
          </div>
          <Link href="/board" className="text-link">
            看板视图
          </Link>
        </div>
        {recent.length === 0 ? (
          <EmptyState title="还没有需求">
            <p>把一句话需求放进上面的输入框，流程从阶段 0 开始。</p>
          </EmptyState>
        ) : (
          <div className="ledger">
            <div className="ledger-row ledger-head">
              <span>需求</span>
              <span>当前阶段</span>
              <span>状态</span>
              <span>更新时间</span>
              <span />
            </div>
            {requirements.map((r) => (
              <Link key={r.id} href={`/requirements/${r.id}`} className="ledger-row">
                <span className="ledger-title">
                  <StatusDot status={r.currentStageStatus} />
                  {r.title}
                </span>
                <span>
                  {String(r.currentStage).padStart(2, "0")} {r.currentStageName}
                </span>
                <span>
                  <StatusBadge
                    status={r.status}
                    label={requirementStatusLabel(r.status)}
                  />
                </span>
                <span>{formatDateTime(r.updatedAt)}</span>
                <span className="ledger-go">打开</span>
              </Link>
            ))}
          </div>
        )}
      </section>
    </AppShell>
  );
}
