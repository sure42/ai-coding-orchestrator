"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Markdown } from "@/app/components/Markdown";
import { StatusBadge, formatTime } from "@/app/components/ui";

export type DrawerNode = {
  id: string;
  type: string;
  title: string;
  body?: string;
  status?: string;
  severity?: string;
  stage?: number;
  evidence?: { file?: string; line?: number; command?: string; result?: string }[];
};
export type DrawerEdge = { id: string; from: string; to: string; type: string };
export type DrawerRun = {
  id: string;
  stage: number;
  role: string;
  adapter: string;
  status: string;
  startedAt: string;
  endedAt?: string;
  inputSummary: string;
  outputArtifactIds: string[];
  error?: string;
};

type RunDetail = {
  run: DrawerRun & {
    inputPath?: string;
    eventsPath?: string;
    outputPath?: string;
  };
  input: string | null;
  output: string | null;
  ioStatus: "recorded" | "legacy" | "missing";
  artifacts: { id: string; type: string; version: number; status: string; title: string }[];
  missingArtifactIds?: string[];
};

type EventRow = { index: number; event?: unknown; raw?: string };

export function NodeDrawer({
  node,
  graph,
  requirementId,
  runs,
  onClose,
  onSelectNode,
  onOpenArtifact,
}: {
  node: DrawerNode;
  graph: { edges: DrawerEdge[] };
  requirementId: string;
  runs: DrawerRun[];
  onClose: () => void;
  onSelectNode: (id: string) => void;
  onOpenArtifact: (artifactId: string) => void;
}) {
  const candidates = runsForNode(node, graph.edges, runs);
  const [runId, setRunId] = useState<string | null>(candidates[0]?.id ?? null);
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [events, setEvents] = useState<EventRow[]>([]);
  const [total, setTotal] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [moreLoading, setMoreLoading] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const activeIdRef = useRef<string | null>(null);

  useEffect(() => {
    const next = runsForNode(node, graph.edges, runs)[0]?.id ?? null;
    setRunId(next);
    if (!next) {
      activeIdRef.current = null;
      setLoading(false);
      setDetail(null);
      setEvents([]);
      setTotal(0);
      setTruncated(false);
      setError("");
    }
  }, [node.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadRun = useCallback(
    async (rid: string) => {
      activeIdRef.current = rid;
      setLoading(true);
      setError("");
      setDetail(null);
      setEvents([]);
      setTotal(0);
      setTruncated(false);
      try {
        const res = await fetch(
          `/api/requirements/${requirementId}/agent-runs/${rid}`,
        );
        const data = await res.json();
        if (activeIdRef.current !== rid) return;
        if (!res.ok) throw new Error(data.error ?? "加载运行详情失败");
        setDetail(data as RunDetail);
        const evRes = await fetch(
          `/api/requirements/${requirementId}/agent-runs/${rid}/events?offset=0&limit=500`,
        );
        if (activeIdRef.current !== rid) return;
        if (evRes.ok) {
          const page = await evRes.json();
          if (activeIdRef.current !== rid) return;
          setEvents(Array.isArray(page.events) ? page.events : []);
          setTotal(Number(page.total ?? 0));
          setTruncated(!!page.truncated);
        }
      } catch (e) {
        if (activeIdRef.current === rid) setError((e as Error).message);
      } finally {
        if (activeIdRef.current === rid) setLoading(false);
      }
    },
    [requirementId],
  );

  useEffect(() => {
    if (runId) loadRun(runId);
  }, [runId, loadRun]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function loadMore() {
    if (!runId || moreLoading) return;
    const requested = runId;
    setMoreLoading(true);
    try {
      const res = await fetch(
        `/api/requirements/${requirementId}/agent-runs/${requested}/events?offset=${events.length}&limit=500`,
      );
      if (activeIdRef.current !== requested) return;
      if (res.ok) {
        const page = await res.json();
        if (activeIdRef.current !== requested) return;
        setEvents((prev) => [...prev, ...(page.events ?? [])]);
        setTotal(Number(page.total ?? total));
        setTruncated(!!page.truncated);
      }
    } finally {
      if (activeIdRef.current === requested) setMoreLoading(false);
    }
  }

  async function copyInput() {
    if (!detail?.input) return;
    try {
      await navigator.clipboard.writeText(detail.input);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  const incoming = graph.edges.filter((e) => e.to === node.id);
  const outgoing = graph.edges.filter((e) => e.from === node.id);

  return (
    <div className="node-drawer-overlay" onClick={onClose}>
      <aside
        className="node-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="节点详情"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="node-drawer-head">
          <div>
            <span className="rf-kind">{node.type}</span>
            <p className="node-drawer-title">{node.title}</p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-label="关闭节点详情"
            onClick={onClose}
          >
            关闭
          </button>
        </header>

        <section className="drawer-section">
          <div className="node-detail-head">
            {node.status ? (
              <StatusBadge status={node.status} label={node.status} />
            ) : null}
            {node.severity ? (
              <span className="node-meta">严重度：{node.severity}</span>
            ) : null}
            {node.stage != null ? (
              <span className="node-meta">阶段 {node.stage}</span>
            ) : null}
          </div>
          {node.body ? <Markdown>{node.body}</Markdown> : null}
          {node.evidence?.length ? (
            <div className="node-evidence">
              <p className="mini-heading">证据</p>
              {node.evidence.map((e, i) => (
                <p key={i} className="evidence-row">
                  {e.file ?? e.result ?? "证据"}
                  {e.line ? `:${e.line}` : ""}
                  {e.command ? ` · ${e.command}` : ""}
                  {e.result ? ` → ${e.result}` : ""}
                </p>
              ))}
            </div>
          ) : null}
        </section>

        {candidates.length > 1 ? (
          <section className="drawer-section">
            <p className="mini-heading">产出运行</p>
            <div className="run-switch">
              {candidates.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className={`run-switch-row${r.id === runId ? " active" : ""}`}
                  onClick={() => setRunId(r.id)}
                >
                  <span>
                    {r.role} @ 阶段 {r.stage}
                  </span>
                  <span>
                    {formatTime(r.startedAt)} · {r.status}
                  </span>
                </button>
              ))}
            </div>
          </section>
        ) : candidates.length === 0 ? (
          <p className="panel-note">未找到产出运行。</p>
        ) : null}

        {error ? <p className="form-error banner">{error}</p> : null}
        {loading ? <p className="panel-note">正在读取运行记录…</p> : null}

        {detail ? (
          <>
            <section className="drawer-section">
              <div className="drawer-section-head">
                <p className="mini-heading">输入</p>
                {detail.input ? (
                  <button type="button" className="link-button" onClick={copyInput}>
                    {copied ? "已复制" : "复制"}
                  </button>
                ) : null}
              </div>
              {detail.ioStatus === "legacy" ? (
                <p className="panel-note">
                  该运行未记录输入/输出（功能上线前的运行）。
                </p>
              ) : detail.input ? (
                <pre className="io-pre">{detail.input}</pre>
              ) : (
                <p className="panel-note">输入记录缺失，可能已被清理。</p>
              )}
            </section>

            <section className="drawer-section">
              <div className="drawer-section-head">
                <p className="mini-heading">输出事件流</p>
                <span className="panel-note">
                  {events.length}/{total}
                </span>
              </div>
              {events.length === 0 ? (
                <p className="panel-note">没有事件记录。</p>
              ) : (
                <div className="event-list">
                  {events.map((row) => (
                    <EventItem key={row.index} row={row} />
                  ))}
                </div>
              )}
              {events.length < total ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={loadMore}
                  disabled={moreLoading}
                >
                  {moreLoading ? "加载中…" : "加载更多"}
                </button>
              ) : null}
              {truncated ? (
                <p className="panel-note">事件流超过 20MB，已截断。</p>
              ) : null}
              {detail.output ? (
                <details className="io-output">
                  <summary>最终输出文本</summary>
                  <pre className="io-pre">{detail.output}</pre>
                </details>
              ) : null}
            </section>

            <section className="drawer-section">
              <p className="mini-heading">产出产物</p>
              {detail.artifacts.length === 0 ? (
                <p className="panel-note">该运行没有产出产物。</p>
              ) : (
                <div className="drawer-artifacts">
                  {detail.artifacts.map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      className="edge-chip"
                      onClick={() => onOpenArtifact(a.id)}
                    >
                      {a.title} v{a.version} · {a.status}
                    </button>
                  ))}
                </div>
              )}
              {detail.missingArtifactIds?.length ? (
                <p className="panel-note">
                  有 {detail.missingArtifactIds.length} 份产物记录缺失。
                </p>
              ) : null}
            </section>
          </>
        ) : null}

        <section className="drawer-section">
          <p className="mini-heading">关联边</p>
          <div className="edge-list">
            {incoming.map((e) => (
              <button
                key={e.id}
                type="button"
                className="edge-chip"
                onClick={() => onSelectNode(e.from)}
              >
                ← {e.type} {e.from}
              </button>
            ))}
            {outgoing.map((e) => (
              <button
                key={e.id}
                type="button"
                className="edge-chip"
                onClick={() => onSelectNode(e.to)}
              >
                {e.type} → {e.to}
              </button>
            ))}
            {!incoming.length && !outgoing.length ? (
              <span className="panel-note">暂无关联边</span>
            ) : null}
          </div>
        </section>
      </aside>
    </div>
  );
}

function runsForNode(
  node: DrawerNode,
  edges: DrawerEdge[],
  runs: DrawerRun[],
): DrawerRun[] {
  const byId = new Map(runs.map((r) => [r.id, r]));
  const fromRunEdge = (end: string) =>
    end.startsWith("run:") ? byId.get(end.slice(4)) : undefined;

  if (node.id.startsWith("run:")) {
    const run = byId.get(node.id.slice(4));
    return run ? [run] : [];
  }

  if (node.type === "artifact") {
    return edges
      .filter((e) => e.to === node.id && e.type === "PRODUCES")
      .map((e) => fromRunEdge(e.from))
      .filter((r): r is DrawerRun => !!r)
      .sort(byLatest);
  }

  const produced = edges
    .filter((e) => e.from === node.id && e.type === "produced_by")
    .map((e) => fromRunEdge(e.to))
    .filter((r): r is DrawerRun => !!r);
  if (produced.length) return produced.sort(byLatest);

  if (node.type === "requirement") return runs.slice().sort(byLatest);

  if (node.type === "checkpoint") {
    const artifactIds = edges
      .filter(
        (e) =>
          e.from === node.id &&
          e.type === "APPROVES" &&
          e.to.startsWith("artifact:"),
      )
      .map((e) => e.to.slice("artifact:".length));
    const viaArtifact = runs.filter((r) =>
      r.outputArtifactIds.some((a) => artifactIds.includes(a)),
    );
    if (viaArtifact.length) return viaArtifact.sort(byLatest);
  }

  return runs.filter((r) => r.stage === node.stage).sort(byLatest);
}

function byLatest(a: DrawerRun, b: DrawerRun): number {
  return b.startedAt.localeCompare(a.startedAt);
}

function EventItem({ row }: { row: EventRow }) {
  if (row.raw != null) {
    return (
      <details className="ev-row">
        <summary>
          <span className="ev-kind">raw</span> 无法解析的事件行
        </summary>
        <pre>{row.raw}</pre>
      </details>
    );
  }
  const { kind, text } = eventMeta(row.event);
  return (
    <details className="ev-row">
      <summary>
        <span className={`ev-kind k-${kind.replace(/[^a-z_]/gi, "")}`}>
          {kind}
        </span>
        {text ? ` ${text}` : ""}
      </summary>
      <pre>{JSON.stringify(row.event, null, 2)}</pre>
    </details>
  );
}

function eventMeta(ev: unknown): { kind: string; text: string } {
  if (typeof ev !== "object" || ev === null) {
    return { kind: "raw", text: String(ev).slice(0, 160) };
  }
  const e = ev as any;
  const kind = String(e.type ?? "event");
  if (kind === "assistant") {
    const content = e.message?.content;
    const parts = Array.isArray(content) ? content : [];
    const text = parts
      .filter((p: any) => p?.type === "text")
      .map((p: any) => p.text ?? "")
      .join("");
    const tools = parts
      .filter((p: any) => p?.type === "tool_use")
      .map((p: any) => p.name ?? "tool");
    return {
      kind,
      text: `${text}${tools.length ? ` · 工具 ${tools.join(", ")}` : ""}`.slice(
        0,
        200,
      ),
    };
  }
  if (kind === "log") return { kind, text: String(e.content ?? "").slice(0, 200) };
  if (kind === "tool_use") return { kind, text: String(e.name ?? "") };
  if (kind === "result") {
    return { kind, text: String(e.result ?? e.content ?? "").slice(0, 200) };
  }
  if (kind === "run_started") {
    return {
      kind,
      text: `${e.role ?? ""} @ ${e.stage ?? ""} · ${e.adapter ?? ""}`,
    };
  }
  if (kind === "run_done") return { kind, text: String(e.status ?? "") };
  if (kind === "artifact") {
    return { kind, text: `${e.artifactType ?? ""} v${e.version ?? ""}` };
  }
  if (kind === "error") return { kind, text: String(e.message ?? "") };
  if (kind === "truncated") return { kind, text: "事件流已截断" };
  return { kind, text: "" };
}
