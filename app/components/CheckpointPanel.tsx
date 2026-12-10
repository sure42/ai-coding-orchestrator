"use client";

import { useEffect, useState } from "react";
import { checkpointLabel, formatTime, StatusBadge } from "./ui";

export interface CheckpointPanelProps {
  requirementId: string;
  stageDef: { stage: number; name: string; checkpoint?: string };
  stageState: { status: string };
  checkpoints: {
    id: string;
    stage: number;
    kind: string;
    decision: string;
    note?: string;
    gate?: Record<string, boolean | string | undefined>;
    createdAt: string;
  }[];
  onDone: () => void;
}

type GateKey =
  | "ac"
  | "smoke"
  | "regression"
  | "regressionFinalCode"
  | "manualTestAllChecked"
  | "noUnhandledItems"
  | "releaseApproved"
  | "codeMerged"
  | "sqlCompliant";

const GATE_FIELDS: Record<number, { key: GateKey; label: string; hint?: string }[]> = {
  5: [
    { key: "ac", label: "AC 全绿", hint: "正常 / 边界 / 异常" },
    { key: "smoke", label: "冒烟通过" },
    { key: "regression", label: "回归范围全绿" },
    { key: "regressionFinalCode", label: "回归用最终代码复核" },
  ],
  6: [
    { key: "manualTestAllChecked", label: "人工验证清单全部勾选" },
    { key: "noUnhandledItems", label: "没有未处置项" },
  ],
  7: [{ key: "releaseApproved", label: "已收到测试明确准出" }],
  8: [
    { key: "codeMerged", label: "代码已合并到目标分支" },
    { key: "sqlCompliant", label: "SQL 合规（或明确无变更）" },
  ],
};

export function CheckpointPanel({
  requirementId,
  stageDef,
  stageState,
  checkpoints,
  onDone,
}: CheckpointPanelProps) {
  const [note, setNote] = useState("");
  const [gate, setGate] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const latestApproved = [...checkpoints]
    .filter((c) => c.stage === stageDef.stage && c.decision === "approved")
    .pop();

  useEffect(() => {
    if (!latestApproved?.gate) return;
    const next: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(latestApproved.gate)) {
      if (typeof v === "boolean") next[k] = v;
    }
    setGate(next);
  }, [latestApproved?.id]);

  if (!stageDef.checkpoint) {
    return (
      <div className="checkpoint-panel quiet">
        <p className="panel-title">无人工卡点</p>
        <p className="panel-note">该阶段产出后自动推进，无需签字。</p>
      </div>
    );
  }

  const fields = GATE_FIELDS[stageDef.stage] ?? [];
  const actionable = ["in_progress", "awaiting_checkpoint", "blocked"].includes(
    stageState.status,
  );
  const history = checkpoints.filter((c) => c.stage === stageDef.stage);

  async function decide(decision: "approved" | "changes_requested") {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(
        `/api/requirements/${requirementId}/stages/${stageDef.stage}/checkpoint`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            decision,
            note: note.trim() || undefined,
            gate: fields.length ? { ...gate, note: note.trim() || undefined } : undefined,
          }),
        },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "卡点操作失败");
      setNote("");
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="checkpoint-panel">
      <div className="checkpoint-head">
        <div>
          <p className="panel-title">{checkpointLabel(stageDef.checkpoint)}</p>
          <p className="panel-note">
            阶段 {stageDef.stage} · {stageDef.name}
          </p>
        </div>
        <StatusBadge status={stageState.status} />
      </div>

      {fields.length ? (
        <div className="gate-list">
          {fields.map((f) => (
            <label key={f.key} className="gate-row">
              <input
                type="checkbox"
                checked={!!gate[f.key]}
                onChange={(e) =>
                  setGate((g) => ({ ...g, [f.key]: e.target.checked }))
                }
              />
              <span>
                {f.label}
                {f.hint ? <small>{f.hint}</small> : null}
              </span>
            </label>
          ))}
        </div>
      ) : (
        <p className="panel-note">
          确认前请核对本阶段产物；通过后阶段产物将被锁定。
        </p>
      )}
      {stageDef.stage === 6 ? (
        <p className="panel-note">
          人工验证清单的勾选栏只能在「产物」页由人编辑；仍有 `[ ]` 时接口会拒绝通过。
        </p>
      ) : null}

      <label className="field">
        <span>签字备注 / 打回意见</span>
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={3}
          placeholder="通过可留空；打回请写清要改什么"
          disabled={!actionable || busy}
        />
      </label>

      {error ? <p className="form-error">{error}</p> : null}

      <div className="button-row">
        <button
          type="button"
          className="btn btn-primary"
          disabled={!actionable || busy}
          onClick={() => decide("approved")}
        >
          {busy ? "提交中…" : "通过卡点"}
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={!actionable || busy}
          onClick={() => decide("changes_requested")}
        >
          打回修改
        </button>
      </div>
      {!actionable ? (
        <p className="panel-note">
          当前阶段状态为 {stageState.status}，进入阶段后才能签字。
        </p>
      ) : null}

      {history.length ? (
        <div className="checkpoint-history">
          <p className="mini-heading">卡点记录</p>
          {history.map((c) => (
            <div key={c.id} className="history-row">
              <StatusBadge status={c.decision} />
              <span>{formatTime(c.createdAt)}</span>
              {c.note ? <span className="history-note">{c.note}</span> : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
