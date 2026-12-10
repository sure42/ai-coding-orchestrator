"use client";

import { stageStatusLabel } from "./ui";

export interface StageDefLite {
  stage: number;
  name: string;
  description: string;
  checkpoint?: string;
}

export interface StageStateLite {
  stage: number;
  status: string;
  reason?: string;
}

export function StageRail({
  defs,
  stages,
  currentStage,
  selectedStage,
  onSelect,
}: {
  defs: StageDefLite[];
  stages: StageStateLite[];
  currentStage: number;
  selectedStage: number;
  onSelect: (stage: number) => void;
}) {
  return (
    <ol className="stage-rail" aria-label="九阶段流程">
      {defs.map((def) => {
        const state = stages.find((s) => s.stage === def.stage);
        const status = state?.status ?? "not_started";
        const isCurrent = def.stage === currentStage;
        const isSelected = def.stage === selectedStage;
        return (
          <li
            key={def.stage}
            className={`stage-step-wrap${isSelected ? " selected" : ""}${isCurrent ? " current" : ""}`}
            data-status={status}
          >
            <button
              type="button"
              className="stage-step"
              onClick={() => onSelect(def.stage)}
              aria-current={isSelected ? "step" : undefined}
            >
              <span className="stage-num">
                {String(def.stage).padStart(2, "0")}
              </span>
              <span className="stage-copy">
                <span className="stage-name">{def.name}</span>
                <span className="stage-state">
                  {stageStatusLabel(status)}
                  {isCurrent ? " · 当前" : ""}
                </span>
              </span>
              <span className={`stage-lamp tone-${toneOfStatus(status)}`} />
            </button>
            {state?.reason ? (
              <p className="stage-reason">{state.reason}</p>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

function toneOfStatus(status: string): string {
  switch (status) {
    case "approved":
      return "ok";
    case "awaiting_checkpoint":
      return "wait";
    case "in_progress":
      return "live";
    case "blocked":
      return "alert";
    case "skipped":
      return "muted";
    default:
      return "idle";
  }
}
