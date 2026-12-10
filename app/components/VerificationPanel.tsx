"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StatusBadge, formatTime } from "./ui";

type Command = {
  key: string;
  label: string;
  argv: string[];
  cwd: string | null;
  timeoutMs: number;
  expectedExitCode: number;
  gateKey: string | null;
  enabled: boolean;
};

type Job = {
  id: string;
  stage: number;
  commandKey: string;
  commandLabel: string;
  status: string;
  exitCode: number | null;
  expectedExitCode: number;
  startedAt?: string;
  endedAt?: string;
  triggeredBy: string;
  gateKey: string | null;
};

type LogLine = { stream: string; text: string };

const GATE_LABEL: Record<string, string> = {
  ac: "AC",
  smoke: "冒烟",
  regression: "回归",
  regressionFinalCode: "回归复核",
  manualTest: "人工验证",
};

const VERIFY_STATUS_LABEL: Record<string, string> = {
  queued: "排队中",
  running: "运行中",
  succeeded: "成功",
  failed: "失败",
  cancelled: "已取消",
  timed_out: "超时",
};

const LOG_PAGE = 500;

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms)) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function jobDuration(job: Job): string {
  if (!job.startedAt || !job.endedAt) return "";
  const ms = new Date(job.endedAt).getTime() - new Date(job.startedAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "";
  return formatDuration(ms);
}

export function VerificationPanel({
  requirementId,
  stage,
  stageState,
}: {
  requirementId: string;
  stage: number;
  stageState: { status: string };
}) {
  const [commands, setCommands] = useState<Command[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [selected, setSelected] = useState("");
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [running, setRunning] = useState(false);
  const [currentJobId, setCurrentJobId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [finalStatus, setFinalStatus] = useState<string | null>(null);
  const [finalExitCode, setFinalExitCode] = useState<number | null>(null);
  const [finalDuration, setFinalDuration] = useState<number | null>(null);
  const [viewingJobId, setViewingJobId] = useState<string | null>(null);
  const [logTotal, setLogTotal] = useState(0);
  const [logTruncated, setLogTruncated] = useState(false);
  const [liveTruncated, setLiveTruncated] = useState(false);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const consoleRef = useRef<HTMLDivElement>(null);
  const scrollMode = useRef<"live" | "view">("view");

  const load = useCallback(async () => {
    try {
      const [cr, jr] = await Promise.all([
        fetch(`/api/requirements/${requirementId}/verifications/commands`),
        fetch(`/api/requirements/${requirementId}/verifications?stage=${stage}`),
      ]);
      const cd = await cr.json();
      const jd = await jr.json();
      if (cr.ok && Array.isArray(cd.commands)) {
        setCommands(cd.commands);
        setSelected((s) => s || cd.commands[0]?.key || "");
      }
      if (jr.ok && Array.isArray(jd.jobs)) setJobs(jd.jobs);
    } catch {
      /* 面板独立加载，失败不打断页面 */
    }
  }, [requirementId, stage]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const el = consoleRef.current;
    if (!el) return;
    if (scrollMode.current === "live") el.scrollTop = el.scrollHeight;
  }, [logs]);

  const actionable = ["in_progress", "awaiting_checkpoint", "blocked"].includes(
    stageState.status,
  );

  async function run() {
    if (!selected || running) return;
    setRunning(true);
    setError("");
    setFinalStatus(null);
    setFinalExitCode(null);
    setFinalDuration(null);
    setLogs([]);
    setCurrentJobId(null);
    setViewingJobId(null);
    setLogTotal(0);
    setLogTruncated(false);
    setLiveTruncated(false);
    scrollMode.current = "live";
    try {
      const res = await fetch(`/api/requirements/${requirementId}/verifications`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage, commandKey: selected }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? "启动验证失败");
      }
      if (!res.body) throw new Error("没有事件流");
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
          const line = chunk.split("\n").find((l) => l.startsWith("data:"))?.slice(5).trim();
          if (line) {
            try {
              handleEvent(JSON.parse(line));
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
      setCurrentJobId(null);
      load();
    }
  }

  function handleEvent(ev: any) {
    if (ev.type === "job_started") {
      setCurrentJobId(ev.jobId);
      setLogs((l) => [...l, { stream: "system", text: `启动 ${ev.commandKey}…` }]);
    } else if (ev.type === "log") {
      const text = String(ev.text ?? "");
      if (ev.stream === "system" && text.includes("日志已截断")) {
        setLiveTruncated(true);
      }
      setLogs((l) => [...l, { stream: String(ev.stream ?? "stdout"), text }]);
    } else if (ev.type === "job_done") {
      setFinalStatus(ev.status);
      setFinalExitCode(ev.exitCode);
      setFinalDuration(ev.durationMs);
      setLogs((l) => [
        ...l,
        { stream: "system", text: `作业结束：${ev.status}（exit ${ev.exitCode ?? "—"}）` },
      ]);
    } else if (ev.type === "error") {
      setError(String(ev.message ?? ""));
      setLogs((l) => [...l, { stream: "system", text: `错误：${ev.message}` }]);
    }
  }

  async function cancel() {
    if (!currentJobId) return;
    try {
      const res = await fetch(
        `/api/requirements/${requirementId}/verifications/${currentJobId}/cancel`,
        { method: "POST" },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "取消失败");
      setLogs((l) => [...l, { stream: "system", text: "已请求取消" }]);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function fetchLogs(jobId: string, offset: number) {
    setLoadingLogs(true);
    try {
      const res = await fetch(
        `/api/requirements/${requirementId}/verifications/${jobId}/logs?offset=${offset}&limit=${LOG_PAGE}`,
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "读取日志失败");
      const lines: LogLine[] = (Array.isArray(data.lines) ? data.lines : []).map(
        (l: any) => ({
          stream: String(l.stream ?? "system"),
          text: String(l.text ?? l.raw ?? ""),
        }),
      );
      setLogs((prev) => (offset === 0 ? lines : [...prev, ...lines]));
      setLogTotal(Number(data.total ?? 0));
      setLogTruncated(!!data.truncated);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoadingLogs(false);
    }
  }

  async function openJobLog(job: Job) {
    if (running) return;
    setViewingJobId(job.id);
    setLogs([]);
    setLogTotal(0);
    setLogTruncated(false);
    setLiveTruncated(false);
    setError("");
    scrollMode.current = "view";
    await fetchLogs(job.id, 0);
    consoleRef.current?.scrollTo(0, 0);
  }

  async function loadMoreLogs() {
    if (!viewingJobId || loadingLogs) return;
    await fetchLogs(viewingJobId, logs.length);
  }

  const recent = useMemo(() => jobs.filter((j) => j.stage === stage), [jobs, stage]);
  const truncated = liveTruncated || logTruncated;
  const hasMoreLogs = viewingJobId != null && logs.length < logTotal;

  return (
    <div className="verification-panel">
      <div className="verification-head">
        <p className="panel-title">验证</p>
        <span className="panel-note">白名单命令，结果作为证据，不自动通过卡点</span>
      </div>

      {commands.length === 0 ? (
        <p className="panel-note">没有启用的验证命令（可在「设置」页配置）。</p>
      ) : (
        <div className="verification-controls">
          <select
            value={selected}
            onChange={(e) => setSelected(e.target.value)}
            disabled={running}
            aria-label="验证命令"
          >
            {commands.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
                {c.gateKey ? ` · ${GATE_LABEL[c.gateKey] ?? c.gateKey}` : ""}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={running || !actionable}
            onClick={run}
          >
            {running ? "运行中…" : "去验证"}
          </button>
          {running && currentJobId ? (
            <button type="button" className="btn btn-ghost btn-sm" onClick={cancel}>
              取消
            </button>
          ) : null}
        </div>
      )}

      {!actionable ? (
        <p className="panel-note">当前阶段状态为 {stageState.status}，进入阶段后才能验证。</p>
      ) : null}
      {error ? <p className="form-error">{error}</p> : null}
      {finalStatus ? (
        <div className="verification-result">
          <StatusBadge status={finalStatus} label={VERIFY_STATUS_LABEL[finalStatus] ?? finalStatus} />
          <span className="verification-result-meta">
            exit {finalExitCode ?? "—"}
            {typeof finalDuration === "number" ? ` · ${formatDuration(finalDuration)}` : ""}
          </span>
        </div>
      ) : null}

      {truncated ? (
        <p className="verification-truncated">日志已截断（超过大小上限），仅保留尾部内容。</p>
      ) : null}

      {logs.length > 0 || running ? (
        <div className="verification-console-wrap">
          <div className="log-console verification-console" ref={consoleRef} aria-live="polite">
            {logs.length === 0 ? (
              <p className="log-empty">等待输出…</p>
            ) : (
              logs.map((l, i) => (
                <div
                  key={i}
                  className={`log-line${
                    l.stream === "stderr" ? " error" : l.stream === "system" ? " warn" : ""
                  }`}
                >
                  {l.text}
                </div>
              ))
            )}
          </div>
          {hasMoreLogs ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm verification-load-more"
              disabled={loadingLogs}
              onClick={loadMoreLogs}
            >
              {loadingLogs ? "加载中…" : `加载更多（${logs.length}/${logTotal}）`}
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="verification-jobs">
        <p className="mini-heading">最近作业</p>
        {recent.length === 0 ? (
          <p className="panel-note">该阶段还没有验证作业。</p>
        ) : (
          recent.slice(0, 6).map((j) => (
            <button
              key={j.id}
              type="button"
              className="verification-job-row"
              disabled={running}
              onClick={() => openJobLog(j)}
              title={viewingJobId === j.id ? "正在查看该作业日志" : "查看该作业日志"}
            >
              <StatusBadge status={j.status} label={VERIFY_STATUS_LABEL[j.status] ?? j.status} />
              <span className="verification-job-name">{j.commandLabel}</span>
              <span className="verification-job-meta">
                exit {j.exitCode ?? "—"} / {j.expectedExitCode}
                {jobDuration(j) ? ` · ${jobDuration(j)}` : ""} · {formatTime(j.startedAt)}
              </span>
              <span className="verification-job-view">查看日志</span>
            </button>
          ))
        )}
      </div>
    </div>
  );
}
