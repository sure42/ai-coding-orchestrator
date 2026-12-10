"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckpointPanel } from "@/app/components/CheckpointPanel";
import { VerificationPanel } from "@/app/components/VerificationPanel";
import {
  artifactTypeLabel,
  roleLabel,
  runStatusLabel,
} from "@/lib/devflow/labels";
import { GraphView } from "@/app/components/GraphView";
import { NodeDrawer } from "@/app/components/NodeDrawer";
import { Markdown } from "@/app/components/Markdown";
import { StageRail } from "@/app/components/StageRail";
import {
  EmptyState,
  Spinner,
  StatusBadge,
  actionLabel,
  artifactStatusLabel,
  formatDateTime,
  formatTime,
  isRefreshEvent,
  requirementStatusLabel,
  shortId,
} from "@/app/components/ui";

type StageDef = {
  stage: number;
  id: string;
  name: string;
  description: string;
  artifacts: string[];
  requiredAtCheckpoint?: string[];
  checkpoint?: string;
  defaultRole: string;
  reviewRoles?: string[];
};

type StageState = {
  stage: number;
  status: string;
  reason?: string;
  enteredAt?: string;
  approvedAt?: string;
  updatedAt: string;
};

type Artifact = {
  id: string;
  stage: number;
  type: string;
  version: number;
  status: string;
  content: string;
  filePath?: string;
  producedBy: string;
  createdAt: string;
  updatedAt: string;
};

type Checkpoint = {
  id: string;
  stage: number;
  kind: string;
  decision: string;
  note?: string;
  gate?: Record<string, boolean | string | undefined>;
  decidedAt?: string;
  createdAt: string;
};

type AgentRun = {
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

type Audit = {
  id: string;
  actor: string;
  action: string;
  detail?: string;
  createdAt: string;
};

type Detail = {
  requirement: {
    id: string;
    title: string;
    rawInput: string;
    status: string;
    currentStage: number;
    workspaceDir: string;
    repoDir?: string;
    createdAt: string;
    updatedAt: string;
  };
  stageDefs: StageDef[];
  stages: StageState[];
  artifacts: Artifact[];
  checkpoints: Checkpoint[];
  agentRuns: AgentRun[];
  audit: Audit[];
};

type GNode = {
  id: string;
  type: string;
  title: string;
  body?: string;
  status?: string;
  severity?: string;
  stage?: number;
  evidence?: { file?: string; line?: number; command?: string; result?: string }[];
};
type GEdge = { id: string; from: string; to: string; type: string };

const ROLE_OPTIONS = [
  { value: "", label: "按阶段默认编排" },
  { value: "product", label: "产品角色" },
  { value: "implementer", label: "实现角色" },
  { value: "verifier", label: "验收角色" },
  { value: "reviewer", label: "Review" },
  { value: "dba", label: "DBA" },
];

const ARTIFACT_TYPES = [
  "requirement_understanding",
  "ac",
  "impact_analysis",
  "task_breakdown",
  "self_test_report",
  "defect_list",
  "review_list",
  "gate_results",
  "manual_test_checklist",
  "release_material",
  "release_conclusion",
  "merge_check",
  "sql_compliance",
  "deploy_change_list",
];

export function RequirementView({ id }: { id: string }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [graph, setGraph] = useState<{ nodes: GNode[]; edges: GEdge[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState<"overview" | "artifacts" | "graph" | "runs">("overview");
  const [selectedStage, setSelectedStage] = useState(0);
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(null);
  const [editingArtifactId, setEditingArtifactId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState("");
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [adapter, setAdapter] = useState("mock");
  const [runRole, setRunRole] = useState("");
  const [runStage, setRunStage] = useState(0);
  const [running, setRunning] = useState(false);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [logs, setLogs] = useState<{ kind: string; text: string }[]>([]);
  const [prompt, setPrompt] = useState("");
  const [changeset, setChangeset] = useState("");
  const [showChangeset, setShowChangeset] = useState(false);
  const [importStage, setImportStage] = useState(0);
  const [importType, setImportType] = useState("ac");
  const [importContent, setImportContent] = useState("");
  const [importConfirm, setImportConfirm] = useState(false);
  const [skipReason, setSkipReason] = useState("");
  const [showSkip, setShowSkip] = useState(false);
  const [editingRepo, setEditingRepo] = useState(false);
  const [repoInput, setRepoInput] = useState("");
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingArtifactRef = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [r1, r2, r3] = await Promise.all([
        fetch(`/api/requirements/${id}`),
        fetch(`/api/requirements/${id}/graph`),
        fetch(`/api/settings`),
      ]);
      const d = await r1.json();
      if (!r1.ok) throw new Error(d.error ?? "加载需求失败");
      setDetail(d as Detail);
      if (r2.ok) setGraph(await r2.json());
      if (r3.ok) {
        const s = await r3.json();
        setAdapter(s.config?.adapter ?? "mock");
      }
      setError("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    setLoading(true);
    load();
  }, [load]);

  useEffect(() => {
    if (!detail) return;
    setSelectedStage((s) => (s === 0 ? detail.requirement.currentStage : s));
    setRunStage((s) => (s === 0 ? detail.requirement.currentStage : s));
  }, [detail?.requirement.currentStage, detail?.requirement.id]);

  useEffect(() => {
    const es = new EventSource(`/api/events?requirementId=${id}`);
    es.onmessage = (msg) => {
      try {
        const ev = JSON.parse(msg.data);
        if (!isRefreshEvent(ev)) return;
        if (refreshTimer.current) clearTimeout(refreshTimer.current);
        refreshTimer.current = setTimeout(load, 260);
      } catch {
        /* ignore */
      }
    };
    return () => {
      es.close();
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
    };
  }, [id, load]);

  useEffect(() => {
    setEditingArtifactId(null);
    setSelectedNodeId(null);
    setPrompt("");
    if (pendingArtifactRef.current) {
      setSelectedArtifactId(pendingArtifactRef.current);
      pendingArtifactRef.current = null;
    } else {
      setSelectedArtifactId(null);
    }
  }, [selectedStage, tab]);

  function startEditArtifact(artifactId: string, content: string) {
    setEditingArtifactId(artifactId);
    setEditContent(content);
  }

  async function saveArtifactEdit() {
    if (!editingArtifactId) return;
    setError("");
    const res = await fetch(
      `/api/requirements/${id}/artifacts/${editingArtifactId}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: editContent }),
      },
    );
    const data = await res.json();
    if (!res.ok) return setError(data.error ?? "保存产物失败");
    setEditingArtifactId(null);
    setNotice("产物草稿已保存");
    window.dispatchEvent(new Event("devflow:refresh"));
    load();
  }

  const stageDef = detail?.stageDefs.find((d) => d.stage === selectedStage);
  const stageState = detail?.stages.find((s) => s.stage === selectedStage);
  const stageArtifacts = useMemo(
    () =>
      (detail?.artifacts ?? [])
        .filter((a) => a.stage === selectedStage)
        .sort((a, b) => b.version - a.version),
    [detail, selectedStage],
  );
  const selectedArtifact =
    detail?.artifacts.find((a) => a.id === selectedArtifactId) ??
    stageArtifacts[0] ??
    null;
  const selectedNode = graph?.nodes.find((n) => n.id === selectedNodeId) ?? null;
  const runStageState = detail?.stages.find((s) => s.stage === runStage);
  const canRunSelected =
    !!runStageState && !["approved", "skipped"].includes(runStageState.status);

  async function enterStage(stage: number) {
    setError("");
    const res = await fetch(`/api/requirements/${id}/stages/${stage}/enter`, {
      method: "POST",
    });
    const data = await res.json();
    if (!res.ok) return setError(data.error ?? "进入阶段失败");
    setNotice(`已进入阶段 ${stage}`);
    window.dispatchEvent(new Event("devflow:refresh"));
    load();
  }

  async function skipStage(stage: number) {
    setError("");
    const res = await fetch(`/api/requirements/${id}/stages/${stage}/skip`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: skipReason }),
    });
    const data = await res.json();
    if (!res.ok) return setError(data.error ?? "跳过失败");
    setShowSkip(false);
    setSkipReason("");
    setNotice(`阶段 ${stage} 已跳过`);
    window.dispatchEvent(new Event("devflow:refresh"));
    load();
  }

  async function copyPrompt() {
    setError("");
    try {
      const role = runRole || "";
      const res = await fetch(
        `/api/requirements/${id}/prompt?stage=${runStage}${role ? `&role=${encodeURIComponent(role)}` : ""}`,
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "获取口令失败");
      setPrompt(data.prompt);
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(data.prompt);
        setNotice("阶段口令已复制");
      } else {
        setNotice("口令已显示，请手动复制");
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function executeRun() {
    setRunning(true);
    setActiveRunId(null);
    setError("");
    setLogs([]);
    try {
      const res = await fetch(`/api/requirements/${id}/agent-runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stage: runStage,
          role: runRole || undefined,
          adapter,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? "运行失败");
      }
      if (!res.body) throw new Error("运行失败：没有事件流");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx = buffer.indexOf("\n\n");
        while (idx >= 0) {
          const chunk = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const line = chunk
            .split("\n")
            .find((l) => l.startsWith("data:"))
            ?.slice(5)
            .trim();
          if (line) {
            try {
              handleRunEvent(JSON.parse(line));
            } catch {
              /* ignore non-json */
            }
          }
          idx = buffer.indexOf("\n\n");
        }
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRunning(false);
      setActiveRunId(null);
      window.dispatchEvent(new Event("devflow:refresh"));
      await load();
    }
  }

  async function abortActiveRun() {
    if (!activeRunId) return;
    setError("");
    try {
      const res = await fetch(
        `/api/requirements/${id}/agent-runs/${activeRunId}/abort`,
        { method: "POST" },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "中止失败");
      setLogs((l) => [...l, { kind: "warn", text: "已请求中止当前运行" }]);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function handleRunEvent(ev: any) {
    if (ev.type === "log") {
      setLogs((l) => [...l, { kind: `log-${ev.role ?? ""}`, text: String(ev.content ?? "") }]);
    } else if (ev.type === "run_started") {
      setActiveRunId(ev.runId);
      setLogs((l) => [
        ...l,
        { kind: "run", text: `▶ ${ev.role}@阶段${ev.stage} · ${ev.adapter} · ${shortId(ev.runId)}` },
      ]);
    } else if (ev.type === "run_done") {
      setActiveRunId(null);
      setLogs((l) => [
        ...l,
        { kind: ev.status === "succeeded" ? "done" : "warn", text: `■ 运行结束：${ev.status}` },
      ]);
    } else if (ev.type === "artifact") {
      setLogs((l) => [
        ...l,
        { kind: "artifact", text: `▣ 产物落盘：${ev.artifactType} v${ev.version}` },
      ]);
    } else if (ev.type === "node") {
      setLogs((l) => [
        ...l,
        { kind: "node", text: `· 图节点：${ev.node?.type} ${ev.node?.title ?? ""}` },
      ]);
    } else if (ev.type === "needs_approval") {
      setLogs((l) => [...l, { kind: "warn", text: `! ${ev.message}` }]);
    } else if (ev.type === "stage_done") {
      setLogs((l) => [...l, { kind: "done", text: `✓ 阶段 ${ev.stage} 完成：${ev.summary}` }]);
    } else if (ev.type === "error") {
      setLogs((l) => [...l, { kind: "error", text: `✕ ${ev.message}` }]);
    }
  }

  async function saveImport() {
    setError("");
    if (!importContent.trim()) return setError("产物内容不能为空");
    const res = await fetch(`/api/requirements/${id}/artifacts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        stage: importStage,
        type: importType,
        content: importContent,
        confirm: importConfirm,
      }),
    });
    const data = await res.json();
    if (!res.ok) return setError(data.error ?? "保存产物失败");
    setImportContent("");
    setImportConfirm(false);
    setNotice("产物已落盘");
    window.dispatchEvent(new Event("devflow:refresh"));
    load();
  }

  async function confirmArtifact(artifactId: string) {
    setError("");
    const res = await fetch(
      `/api/requirements/${id}/artifacts/${artifactId}/confirm`,
      { method: "POST" },
    );
    const data = await res.json();
    if (!res.ok) return setError(data.error ?? "确认失败");
    setNotice("产物已确认，旧版本保留但不可再改");
    window.dispatchEvent(new Event("devflow:refresh"));
    load();
  }

  async function saveRepo() {
    setError("");
    const res = await fetch(`/api/requirements/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repoDir: repoInput.trim() || null }),
    });
    const data = await res.json();
    if (!res.ok) return setError(data.error ?? "保存代码库失败");
    setEditingRepo(false);
    setNotice("代码库绑定已更新");
    load();
  }

  async function rebuildGraph() {
    if (
      !window.confirm(
        "重建图会先备份现有扩展节点，再从产物重新生成 AC/事实节点。继续？",
      )
    ) {
      return;
    }
    setError("");
    try {
      const res = await fetch(`/api/requirements/${id}/graph/rebuild`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "重建失败");
      setNotice("图已重建（备份已写入工作区）");
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function loadChangeset() {
    setShowChangeset(true);
    try {
      const res = await fetch(`/api/requirements/${id}/changeset`);
      setChangeset(await res.text());
    } catch (e) {
      setChangeset(`读取失败：${(e as Error).message}`);
    }
  }

  if (loading) {
    return (
      <div className="view-loading">
        <Spinner label="正在读取需求…" />
      </div>
    );
  }
  if (!detail) {
    return (
      <div className="view-loading">
        <EmptyState title="需求不存在或加载失败">
          <p>{error || "请返回总览重新选择需求。"}</p>
          <Link href="/" className="btn btn-ghost">
            返回总览
          </Link>
        </EmptyState>
      </div>
    );
  }

  const req = detail.requirement;
  const canRunStage =
    stageState && !["approved", "skipped"].includes(stageState.status);

  return (
    <div className="requirement-view">
      <header className="req-header">
        <div className="req-heading">
          <p className="page-kicker">
            需求 {shortId(req.id)} · {formatDateTime(req.createdAt)}
          </p>
          <h1 className="page-title">{req.title}</h1>
          <p className="req-raw">{req.rawInput}</p>
        </div>
        <div className="req-header-actions">
          <StatusBadge
            status={req.status}
            label={requirementStatusLabel(req.status)}
          />
          <Link href={`/api/requirements/${id}/export`} className="btn btn-ghost" target="_blank">
            导出 JSON
          </Link>
          <button type="button" className="btn btn-ghost" onClick={load}>
            刷新
          </button>
        </div>
      </header>

      {error ? <p className="form-error banner">{error}</p> : null}
      {notice ? (
        <p className="form-notice banner" onAnimationEnd={() => setNotice("")}>
          {notice}
        </p>
      ) : null}

      <div className="req-layout">
        <aside className="stage-column">
          <div className="stage-column-head">
            <p className="mini-heading">流程</p>
            <span className="stage-current-label">
              当前 {req.currentStage} · {req.status === "completed" ? "已完成" : "进行中"}
            </span>
          </div>
          <StageRail
            defs={detail.stageDefs}
            stages={detail.stages}
            currentStage={req.currentStage}
            selectedStage={selectedStage}
            onSelect={setSelectedStage}
          />

          {stageDef ? (
            <div className="stage-actions">
              <p className="panel-title">
                {String(stageDef.stage).padStart(2, "0")} {stageDef.name}
              </p>
              <p className="panel-note">{stageDef.description}</p>
              <div className="stage-action-buttons">
                {stageState?.status === "not_started" ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => enterStage(stageDef.stage)}
                  >
                    进入阶段
                  </button>
                ) : null}
                {canRunStage ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => {
                      setRunStage(stageDef.stage);
                      setTab("runs");
                    }}
                  >
                    去运行
                  </button>
                ) : null}
                <button type="button" className="btn btn-ghost btn-sm" onClick={copyPrompt}>
                  复制口令
                </button>
                {canRunStage ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setImportStage(stageDef.stage);
                      setImportType(stageDef.artifacts[0] ?? "ac");
                      setTab("artifacts");
                    }}
                  >
                    手工导入产物
                  </button>
                ) : null}
              </div>
              {canRunStage && selectedStage === req.currentStage ? (
                <button
                  type="button"
                  className="link-button danger"
                  onClick={() => setShowSkip((v) => !v)}
                >
                  跳过本阶段
                </button>
              ) : null}
              {showSkip ? (
                <div className="inline-form">
                  <textarea
                    rows={2}
                    value={skipReason}
                    onChange={(e) => setSkipReason(e.target.value)}
                    placeholder="必须填写跳过理由（会写入审计）"
                  />
                  <div className="button-row">
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => skipStage(selectedStage)}
                    >
                      确认跳过
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setShowSkip(false)}
                    >
                      取消
                    </button>
                  </div>
                </div>
              ) : null}
              <div className="repo-row">
                <span className="mini-heading">代码库</span>
                {editingRepo ? (
                  <div className="inline-form">
                    <input
                      value={repoInput}
                      onChange={(e) => setRepoInput(e.target.value)}
                      placeholder="业务代码库绝对路径"
                    />
                    <div className="button-row">
                      <button type="button" className="btn btn-primary btn-sm" onClick={saveRepo}>
                        保存
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setEditingRepo(false)}
                      >
                        取消
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => {
                      setRepoInput(req.repoDir ?? "");
                      setEditingRepo(true);
                    }}
                  >
                    {req.repoDir ? req.repoDir : "未绑定 · 点击绑定"}
                  </button>
                )}
              </div>
            </div>
          ) : null}
        </aside>

        <section className="req-content">
          <div className="tabs" role="tablist">
            {(
              [
                ["overview", "概览"],
                ["artifacts", `产物 ${detail.artifacts.length}`],
                ["graph", "脑图"],
                ["runs", "运行"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                className={`tab${tab === key ? " active" : ""}`}
                onClick={() => setTab(key)}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === "overview" ? (
            <div className="tab-body overview-grid">
              <div className="overview-main">
                <section className="panel">
                  <div className="panel-head">
                    <div>
                      <p className="panel-title">当前阶段</p>
                      <p className="panel-note">
                        {String(req.currentStage).padStart(2, "0")} ·{" "}
                        {detail.stageDefs[req.currentStage]?.name}
                      </p>
                    </div>
                    <StatusBadge
                      status={detail.stages[req.currentStage]?.status}
                    />
                  </div>
                  <p className="panel-muted">
                    {detail.stageDefs[req.currentStage]?.description}
                  </p>
                  <div className="kv-row">
                    <span>工作区</span>
                    <code>{req.workspaceDir}</code>
                  </div>
                </section>

                <section className="panel">
                  <div className="panel-head">
                    <p className="panel-title">本阶段产物</p>
                    <span className="panel-note">{stageArtifacts.length} 份</span>
                  </div>
                  {stageArtifacts.length === 0 ? (
                    <EmptyState title="本阶段还没有产物">
                      <p>运行 Agent 或手工导入一份产物，卡点才有可确认的对象。</p>
                    </EmptyState>
                  ) : (
                    <div className="artifact-list compact">
                      {stageArtifacts.map((a) => (
                        <button
                          key={a.id}
                          type="button"
                          className={`artifact-row${selectedArtifact?.id === a.id ? " active" : ""}`}
                          onClick={() => {
                            pendingArtifactRef.current = a.id;
                            setTab("artifacts");
                          }}
                        >
                          <span className="artifact-type">{artifactTypeLabel(a.type)}</span>
                          <span className="artifact-meta">
                            v{a.version} · {artifactStatusLabel(a.status)}
                          </span>
                          <span className="artifact-time">{formatTime(a.createdAt)}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </section>

                {selectedArtifact ? (
                  <section className="panel">
                    <div className="panel-head">
                      <div>
                        <p className="panel-title">{artifactTypeLabel(selectedArtifact.type)}</p>
                        <p className="panel-note">
                          阶段 {selectedArtifact.stage} · v{selectedArtifact.version} ·{" "}
                          {artifactStatusLabel(selectedArtifact.status)}
                        </p>
                      </div>
                      {selectedArtifact.status === "draft" ? (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => confirmArtifact(selectedArtifact.id)}
                        >
                          确认产物
                        </button>
                      ) : null}
                    </div>
                    <Markdown>{selectedArtifact.content}</Markdown>
                  </section>
                ) : null}

                <section className="panel">
                  <div className="panel-head">
                    <p className="panel-title">最近活动</p>
                    <button type="button" className="link-button" onClick={load}>
                      刷新
                    </button>
                  </div>
                  <div className="audit-list">
                    {detail.audit.slice(0, 12).map((a) => (
                      <div key={a.id} className="audit-row">
                        <span className="audit-time">{formatTime(a.createdAt)}</span>
                        <span className={`audit-actor actor-${a.actor}`}>{a.actor}</span>
                        <span>{actionLabel(a.action)}</span>
                        {a.detail ? <span className="audit-detail">{a.detail}</span> : null}
                      </div>
                    ))}
                  </div>
                </section>
              </div>

              <div className="overview-side">
                <CheckpointPanel
                  requirementId={id}
                  stageDef={stageDef!}
                  stageState={stageState!}
                  checkpoints={detail.checkpoints}
                  onDone={load}
                />
                {stageDef && (stageDef.stage === 5 || stageDef.stage === 6) ? (
                  <VerificationPanel
                    requirementId={id}
                    stage={stageDef.stage}
                    stageState={stageState!}
                  />
                ) : null}
              </div>
            </div>
          ) : null}

          {tab === "artifacts" ? (
            <div className="tab-body artifacts-grid">
              <section className="panel">
                <div className="panel-head">
                  <p className="panel-title">全部产物</p>
                  <span className="panel-note">{detail.artifacts.length} 份</span>
                </div>
                <div className="artifact-list">
                  {detail.artifacts.length === 0 ? (
                    <EmptyState title="还没有产物">
                      <p>运行阶段 Agent，或在右侧手工导入。</p>
                    </EmptyState>
                  ) : (
                    detail.artifacts.map((a) => (
                      <button
                        key={a.id}
                        type="button"
                        className={`artifact-row${selectedArtifact?.id === a.id ? " active" : ""}`}
                        onClick={() => setSelectedArtifactId(a.id)}
                      >
                        <span className="artifact-stage">{a.stage}</span>
                        <span className="artifact-type">{artifactTypeLabel(a.type)}</span>
                        <span className="artifact-meta">
                          v{a.version} · {artifactStatusLabel(a.status)}
                        </span>
                        <span className="artifact-time">{formatTime(a.createdAt)}</span>
                      </button>
                    ))
                  )}
                </div>
              </section>

              <section className="panel">
                <div className="panel-head">
                  <div>
                    <p className="panel-title">预览</p>
                    <p className="panel-note">
                      {selectedArtifact
                        ? `阶段 ${selectedArtifact.stage} · ${artifactTypeLabel(selectedArtifact.type)} v${selectedArtifact.version}`
                        : "选择左侧产物"}
                    </p>
                  </div>
                  {selectedArtifact?.status === "draft" ? (
                    <div className="button-row">
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() =>
                          startEditArtifact(
                            selectedArtifact.id,
                            selectedArtifact.content,
                          )
                        }
                      >
                        编辑草稿
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => confirmArtifact(selectedArtifact.id)}
                      >
                        确认产物
                      </button>
                    </div>
                  ) : null}
                </div>
                {selectedArtifact ? (
                  <>
                    <p className="file-path">{selectedArtifact.filePath}</p>
                    {editingArtifactId === selectedArtifact.id ? (
                      <div className="inline-form">
                        <textarea
                          className="template-textarea"
                          rows={16}
                          value={editContent}
                          onChange={(e) => setEditContent(e.target.value)}
                        />
                        <div className="button-row">
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={saveArtifactEdit}
                          >
                            保存草稿
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => setEditingArtifactId(null)}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <Markdown>{selectedArtifact.content}</Markdown>
                    )}
                  </>
                ) : (
                  <EmptyState title="选择一份产物查看内容" />
                )}
              </section>

              <section className="panel import-panel">
                <div className="panel-head">
                  <p className="panel-title">手工导入 / 粘贴产物</p>
                </div>
                <div className="form-grid">
                  <label className="field">
                    <span>阶段</span>
                    <select
                      value={importStage}
                      onChange={(e) => setImportStage(Number(e.target.value))}
                    >
                      {detail.stageDefs.map((d) => (
                        <option key={d.stage} value={d.stage}>
                          {d.stage} {d.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>产物类型</span>
                    <input
                      list="artifact-types"
                      value={importType}
                      onChange={(e) => setImportType(e.target.value)}
                    />
                    <datalist id="artifact-types">
                      {ARTIFACT_TYPES.map((t) => (
                        <option key={t} value={t} />
                      ))}
                    </datalist>
                  </label>
                </div>
                <label className="field">
                  <span>内容（Markdown）</span>
                  <textarea
                    rows={8}
                    value={importContent}
                    onChange={(e) => setImportContent(e.target.value)}
                    placeholder="粘贴阶段产物；系统会按版本落盘并同步 Markdown 镜像"
                  />
                </label>
                <label className="gate-row">
                  <input
                    type="checkbox"
                    checked={importConfirm}
                    onChange={(e) => setImportConfirm(e.target.checked)}
                  />
                  <span>保存后立即确认（确认后不可改）</span>
                </label>
                <button type="button" className="btn btn-primary" onClick={saveImport}>
                  保存产物
                </button>
              </section>
            </div>
          ) : null}

          {tab === "graph" ? (
            <div className="tab-body graph-grid">
              <section className="panel graph-panel">
                <div className="panel-head">
                  <div>
                    <p className="panel-title">需求脑图</p>
                    <p className="panel-note">
                      节点由需求/阶段/产物/卡点/运行与结构化契约派生
                    </p>
                  </div>
                  <div className="button-row">
                    {graph ? (
                      <span className="panel-note">
                        {graph.nodes.length} 节点 · {graph.edges.length} 边
                      </span>
                    ) : null}
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={rebuildGraph}
                    >
                      重建图
                    </button>
                  </div>
                </div>
                {graph && graph.nodes.length ? (
                  <GraphView
                    nodes={graph.nodes}
                    edges={graph.edges}
                    onSelectNode={setSelectedNodeId}
                  />
                ) : (
                  <EmptyState title="还没有图数据">
                    <p>运行一次 Agent 或导入产物后，图谱会自动出现。</p>
                  </EmptyState>
                )}
              </section>
              {selectedNode && graph ? (
                <NodeDrawer
                  node={selectedNode}
                  graph={graph}
                  requirementId={id}
                  runs={detail.agentRuns}
                  onClose={() => setSelectedNodeId(null)}
                  onSelectNode={setSelectedNodeId}
                  onOpenArtifact={(artifactId) => {
                    pendingArtifactRef.current = artifactId;
                    setTab("artifacts");
                  }}
                />
              ) : null}
            </div>
          ) : null}

          {tab === "runs" ? (
            <div className="tab-body runs-grid">
              <section className="panel">
                <div className="panel-head">
                  <div>
                    <p className="panel-title">运行阶段 Agent</p>
                    <p className="panel-note">
                      单写者串行；阶段 3 走 intent 循环，阶段 4 并行只读审查
                    </p>
                  </div>
                </div>
                <div className="form-grid">
                  <label className="field">
                    <span>阶段</span>
                    <select value={runStage} onChange={(e) => setRunStage(Number(e.target.value))}>
                      {detail.stageDefs.map((d) => (
                        <option key={d.stage} value={d.stage}>
                          {d.stage} {d.name}
                        </option>
                      ))}
                    </select>
                    {!canRunSelected ? (
                      <small>该阶段已通过/跳过，不能再次运行</small>
                    ) : null}
                  </label>
                  <label className="field">
                    <span>角色</span>
                    <select value={runRole} onChange={(e) => setRunRole(e.target.value)}>
                      {ROLE_OPTIONS.map((r) => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>适配器</span>
                    <select value={adapter} onChange={(e) => setAdapter(e.target.value)}>
                      <option value="mock">Mock（不耗额度）</option>
                      <option value="claude-cli">Claude Code CLI</option>
                    </select>
                  </label>
                </div>
                <div className="button-row">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={running || !canRunSelected}
                    onClick={executeRun}
                  >
                    {running ? "运行中…" : "运行 Agent"}
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={copyPrompt}>
                    复制阶段口令
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={loadChangeset}>
                    查看变更集
                  </button>
                  {running && activeRunId ? (
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={abortActiveRun}
                    >
                      中止运行
                    </button>
                  ) : null}
                </div>
                {prompt ? (
                  <details className="prompt-preview" open>
                    <summary>阶段口令预览</summary>
                    <pre>{prompt}</pre>
                  </details>
                ) : null}
                {showChangeset ? (
                  <details className="prompt-preview" open>
                    <summary>changeset.diff</summary>
                    <pre>{changeset}</pre>
                  </details>
                ) : null}
              </section>

              <section className="panel">
                <div className="panel-head">
                  <p className="panel-title">实时日志</p>
                  {running ? <span className="live-pill">运行中</span> : null}
                </div>
                <div className="log-console" aria-live="polite">
                  {logs.length === 0 ? (
                    <p className="log-empty">运行后这里会显示流式事件。</p>
                  ) : (
                    logs.map((l, i) => (
                      <p key={i} className={`log-line ${l.kind}`}>
                        {l.text}
                      </p>
                    ))
                  )}
                </div>
              </section>

              <section className="panel">
                <div className="panel-head">
                  <p className="panel-title">运行历史</p>
                  <span className="panel-note">{detail.agentRuns.length} 次</span>
                </div>
                <div className="run-table">
                  <div className="run-row run-head">
                    <span>阶段</span>
                    <span>角色</span>
                    <span>适配器</span>
                    <span>状态</span>
                    <span>开始</span>
                  </div>
                  {detail.agentRuns
                    .slice()
                    .reverse()
                    .map((r) => (
                      <div key={r.id} className="run-row">
                        <span>{r.stage}</span>
                        <span>{roleLabel(r.role)}</span>
                        <span>{r.adapter}</span>
                        <span>
                          <StatusBadge status={r.status} label={runStatusLabel(r.status)} />
                        </span>
                        <span>{formatTime(r.startedAt)}</span>
                      </div>
                    ))}
                </div>
              </section>
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}
