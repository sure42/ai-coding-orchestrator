"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { AppShell, PageHeader, type RequirementSummary } from "@/app/components/AppShell";
import { EmptyState, StatusBadge, formatTime, isRefreshEvent } from "@/app/components/ui";

const STAGES = [
  "需求理解",
  "澄清 + AC",
  "影响面",
  "实现 + 自测",
  "对抗验证",
  "门禁",
  "人工验证",
  "提测与准出",
  "上车",
];

export default function BoardPage() {
  const [requirements, setRequirements] = useState<RequirementSummary[]>([]);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/api/requirements");
        const data = await res.json();
        setRequirements(Array.isArray(data) ? (data as RequirementSummary[]) : []);
      } catch {
        /* ignore */
      }
    })();
    const es = new EventSource("/api/events");
    es.onmessage = (msg) => {
      try {
        const ev = JSON.parse(msg.data);
        if (!isRefreshEvent(ev)) return;
        if (refreshTimer.current) clearTimeout(refreshTimer.current);
        refreshTimer.current = setTimeout(() => {
          fetch("/api/requirements")
            .then((r) => r.json())
            .then((data) =>
              setRequirements(Array.isArray(data) ? data : []),
            )
            .catch(() => undefined);
        }, 250);
      } catch {
        /* ignore */
      }
    };
    return () => {
      es.close();
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
    };
  }, []);

  const active = requirements.filter((r) => r.status === "active");
  const completed = requirements.filter((r) => r.status === "completed");
  const archived = requirements.filter((r) => r.status === "archived");

  return (
    <AppShell>
      <PageHeader
        kicker="按阶段分列"
        title="看板"
        description="只用于查看，不改变状态机。需求停在哪个阶段，就落在哪一列；已完成的需求在下方单独归档。"
      />
      {requirements.length === 0 ? (
        <EmptyState title="还没有需求">
          <Link href="/?new=1" className="btn btn-primary">
            新建需求
          </Link>
        </EmptyState>
      ) : (
        <>
          {active.length === 0 ? (
            <p className="board-note">
              当前没有进行中的需求。已完成的 {completed.length} 个需求在下方。
            </p>
          ) : null}
          <div className="board-scroll">
            <div className="board">
              {STAGES.map((name, stage) => {
                const items = active.filter((r) => r.currentStage === stage);
                return (
                  <section key={stage} className="board-column">
                    <header className="board-column-head">
                      <span className="board-stage">
                        {String(stage).padStart(2, "0")}
                      </span>
                      <span className="board-name">{name}</span>
                      <span className="board-count">{items.length}</span>
                    </header>
                    <div className="board-cards">
                      {items.length === 0 ? (
                        <p className="board-empty">空</p>
                      ) : (
                        items.map((r) => (
                          <Link
                            key={r.id}
                            href={`/requirements/${r.id}`}
                            className="board-card"
                          >
                            <div className="board-card-head">
                              <StatusBadge status={r.currentStageStatus} />
                              {r.currentStageStatus === "awaiting_checkpoint" ||
                              r.pendingCheckpoints > 0 ? (
                                <span className="board-flag">待签字</span>
                              ) : null}
                            </div>
                            <p className="board-card-title">{r.title}</p>
                            <p className="board-card-meta">
                              {r.currentStageName} · {formatTime(r.updatedAt)}
                            </p>
                          </Link>
                        ))
                      )}
                    </div>
                  </section>
                );
              })}
            </div>
          </div>

          <section className="panel board-completed">
            <div className="panel-head">
              <div>
                <p className="panel-title">已完成</p>
                <p className="panel-note">归档只读；需要继续时从需求详情进入</p>
              </div>
              <span className="panel-note">
                {completed.length + archived.length} 项
              </span>
            </div>
            {completed.length + archived.length === 0 ? (
              <EmptyState title="还没有已完成的需求" />
            ) : (
              <div className="completed-list">
                {[...completed, ...archived].map((r) => (
                  <Link
                    key={r.id}
                    href={`/requirements/${r.id}`}
                    className="completed-row"
                  >
                    <span className="completed-stage">
                      {String(r.currentStage).padStart(2, "0")}
                    </span>
                    <span className="completed-title">{r.title}</span>
                    <span className="completed-meta">
                      {r.currentStageName} · {formatTime(r.updatedAt)}
                    </span>
                    <span className="completed-open">打开</span>
                  </Link>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </AppShell>
  );
}
