"use client";

import type { ReactNode } from "react";

export const STAGE_STATUS_LABEL: Record<string, string> = {
  not_started: "未开始",
  in_progress: "进行中",
  awaiting_checkpoint: "待签字",
  approved: "已通过",
  blocked: "被打回",
  skipped: "已跳过",
};

export const REQUIREMENT_STATUS_LABEL: Record<string, string> = {
  active: "进行中",
  completed: "已完成",
  archived: "已归档",
};

export const ARTIFACT_STATUS_LABEL: Record<string, string> = {
  draft: "草稿",
  confirmed: "已确认",
  superseded: "已被替代",
};

export const CHECKPOINT_LABEL: Record<string, string> = {
  confirm_understanding: "确认需求理解",
  confirm_ac: "确认 AC（含回归范围）",
  confirm_self_test: "确认自测报告",
  judge_defects: "判缺陷真伪",
  approve_gate: "门禁放行",
  confirm_manual_test: "人工验证清单",
  confirm_release: "测试准出",
  confirm_merge: "上车核对",
};

export function stageStatusLabel(status: string | undefined): string {
  return STAGE_STATUS_LABEL[status ?? "not_started"] ?? status ?? "未开始";
}

export function requirementStatusLabel(status: string | undefined): string {
  return REQUIREMENT_STATUS_LABEL[status ?? "active"] ?? status ?? "";
}

export function artifactStatusLabel(status: string | undefined): string {
  return ARTIFACT_STATUS_LABEL[status ?? "draft"] ?? status ?? "";
}

export function checkpointLabel(kind: string | undefined): string {
  return CHECKPOINT_LABEL[kind ?? ""] ?? kind ?? "卡点";
}

export function StatusBadge({
  status,
  label,
}: {
  status: string | undefined;
  label?: string;
}) {
  const tone = toneOf(status);
  return (
    <span className={`status-badge tone-${tone}`} data-status={status}>
      <span className="status-dot" aria-hidden="true" />
      {label ?? stageStatusLabel(status)}
    </span>
  );
}

export function StatusDot({
  status,
  title,
}: {
  status: string | undefined;
  title?: string;
}) {
  return (
    <span
      className={`status-dot tone-${toneOf(status)}`}
      data-status={status}
      title={title ?? stageStatusLabel(status)}
      aria-label={title ?? stageStatusLabel(status)}
    />
  );
}

export function toneOf(status: string | undefined): string {
  switch (status) {
    case "approved":
    case "confirmed":
    case "completed":
    case "succeeded":
      return "ok";
    case "awaiting_checkpoint":
    case "pending":
      return "wait";
    case "in_progress":
    case "running":
      return "live";
    case "blocked":
    case "changes_requested":
    case "failed":
    case "timed_out":
    case "open":
      return "alert";
    case "skipped":
    case "superseded":
    case "archived":
    case "cancelled":
      return "muted";
    default:
      return "idle";
  }
}

export function Spinner({ label = "加载中" }: { label?: string }) {
  return (
    <span className="spinner" role="status">
      <span className="spinner-ring" aria-hidden="true" />
      {label}
    </span>
  );
}

export function EmptyState({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <p className="empty-title">{title}</p>
      {children ? <div className="empty-body">{children}</div> : null}
    </div>
  );
}

export function formatTime(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

export function formatDateTime(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

export function shortId(id: string): string {
  return id.slice(0, 8);
}

const REFRESH_EVENT_TYPES = new Set([
  "requirement.created",
  "stage.entered",
  "stage.skipped",
  "stage_done",
  "checkpoint.decided",
  "artifact.created",
  "artifact.confirmed",
  "artifact",
  "run_done",
  "error",
]);

/** SSE 活动流里只对状态变化触发 reload，stream log 不触发 */
export function isRefreshEvent(ev: { type?: string } | null | undefined): boolean {
  return !!ev?.type && REFRESH_EVENT_TYPES.has(ev.type);
}

export const ROLE_LABEL: Record<string, string> = {
  owner: "所有者",
  admin: "管理员",
  member: "成员",
  viewer: "观察者",
};

export function RoleBadge({ role }: { role?: string }) {
  const r = role ?? "viewer";
  return (
    <span className={`role-badge role-${r}`} data-role={r}>
      {ROLE_LABEL[r] ?? r}
    </span>
  );
}

export function actionLabel(action: string): string {
  const map: Record<string, string> = {
    "requirement.create": "创建需求",
    "requirement.update": "更新需求",
    "stage.enter": "进入阶段",
    "stage.skip": "跳过阶段",
    "stage.set.approved": "阶段置为通过",
    "stage.set.skipped": "阶段置为跳过",
    "stage.set.in_progress": "阶段置为进行中",
    "stage.set.awaiting_checkpoint": "阶段置为待签字",
    "stage.set.blocked": "阶段置为阻塞",
    "artifact.create": "产物落盘",
    "artifact.update": "修改产物",
    "artifact.confirm": "确认产物",
    "agent_run.start": "开始运行",
    "agent_run.succeeded": "运行完成",
    "agent_run.failed": "运行失败",
    "graph.node": "写入图节点",
    "checkpoint.approved": "卡点通过",
    "checkpoint.changes_requested": "卡点打回",
    "checkpoint.pending": "打开卡点",
  };
  return map[action] ?? action;
}
