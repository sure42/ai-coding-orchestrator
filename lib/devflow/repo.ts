// lib/devflow/repo.ts
// 领域仓储：需求 / 九阶段 / 产物 / 卡点 / AgentRun / 图 / 模板 / 审计。
// SQLite 为源；每次写操作同步渲染 Markdown 镜像到 workspace。

import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { fallbackAcNodes, nodeDedupKey } from "./contract";
import { openDatabase } from "./db";
import { artifactTypeLabel } from "./labels";
import { assertCanEnter, assertStageNumber, getStageDef, STAGES, validateCheckpoint } from "./stages";
import { BUILTIN_TEMPLATES, toPromptTemplate } from "./templates";
import {
  AgentAdapterKind,
  AgentRole,
  AgentRun,
  AgentRunStatus,
  Artifact,
  ArtifactStatus,
  AuditEntry,
  Checkpoint,
  CheckpointDecision,
  CheckpointKind,
  ContractNode,
  DevflowError,
  Evidence,
  GateResult,
  GraphEdge,
  GraphNode,
  GraphNodeType,
  PromptTemplate,
  Requirement,
  RequirementGraph,
  StageState,
  StageStatus,
} from "./types";

export interface CreateRepositoryOptions {
  dbPath: string;
  workspaceRoot: string;
}

export function createRepository(opts: CreateRepositoryOptions): Repository {
  mkdirSync(opts.workspaceRoot, { recursive: true });
  return new Repository(openDatabase(opts.dbPath), opts.workspaceRoot);
}

export class Repository {
  constructor(
    private readonly db: DatabaseSync,
    private readonly workspaceRoot: string,
  ) {
    this.seedTemplates();
  }

  /** 仅服务启动时调用：把上次进程留下的 running 运行标为失败，避免 UI 永远转圈 */
  recoverStaleRuns(): void {
    this.db
      .prepare(
        `UPDATE agent_runs
         SET status='failed', ended_at=?, error=COALESCE(error, '进程重启，运行中断')
         WHERE status='running'`,
      )
      .run(nowIso());
  }

  close(): void {
    this.db.close();
  }

  /** verification 模块复用同一 SQLite 连接（只管理自己的 verification_* 表，不触碰 flow 表）。 */
  get database(): DatabaseSync {
    return this.db;
  }

  // ===== 需求 =====

  createRequirement(input: {
    title: string;
    rawInput: string;
    repoDir?: string;
    teamId?: string;
    ownerUserId?: string;
  }): Requirement {
    const title = input.title?.trim();
    const rawInput = input.rawInput?.trim();
    if (!title) throw new DevflowError("需求标题不能为空", 400, "TITLE_REQUIRED");
    if (!rawInput) throw new DevflowError("需求原文不能为空", 400, "RAW_INPUT_REQUIRED");

    const id = randomUUID();
    const now = nowIso();
    const workspaceDir = this.uniqueWorkspaceDir(title);
    mkdirSync(path.join(workspaceDir, "artifacts"), { recursive: true });

    return this.tx(() => {
      this.db
        .prepare(
          `INSERT INTO requirements
           (id,title,raw_input,status,current_stage,owner,workspace_dir,repo_dir,team_id,owner_user_id,created_at,updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          id,
          title,
          rawInput,
          "active",
          0,
          input.ownerUserId ?? "me",
          workspaceDir,
          input.repoDir?.trim() || null,
          input.teamId ?? null,
          input.ownerUserId ?? null,
          now,
          now,
        );
      for (const def of STAGES) {
        this.db
          .prepare(
            `INSERT INTO stages
             (requirement_id,stage,status,updated_at) VALUES (?,?,?,?)`,
          )
          .run(id, def.stage, "not_started", now);
      }
      this.audit(id, "system", "requirement.create", "requirement", id, title);
      this.mirrorRequirement(id);
      return this.getRequirement(id);
    });
  }

  listRequirements(teamId?: string): Requirement[] {
    const rows = (teamId
      ? this.db
          .prepare(`SELECT * FROM requirements WHERE team_id = ? ORDER BY updated_at DESC`)
          .all(teamId)
      : this.db.prepare(`SELECT * FROM requirements ORDER BY updated_at DESC`).all()) as any[];
    return rows.map(mapRequirement);
  }

  getRequirement(id: string, teamId?: string): Requirement {
    const row = this.db
      .prepare(`SELECT * FROM requirements WHERE id = ?`)
      .get(id) as any;
    if (!row) throw new DevflowError("需求不存在", 404, "REQUIREMENT_NOT_FOUND");
    if (teamId && row.team_id != null && String(row.team_id) !== teamId) {
      throw new DevflowError("需求不存在", 404, "REQUIREMENT_NOT_FOUND");
    }
    return mapRequirement(row);
  }

  updateRequirement(
    id: string,
    patch: {
      title?: string;
      repoDir?: string | null;
      status?: string;
      currentStage?: number;
    },
  ): Requirement {
    this.getRequirement(id);
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (patch.title != null) {
      const t = patch.title.trim();
      if (!t) throw new DevflowError("需求标题不能为空", 400, "TITLE_REQUIRED");
      sets.push("title = ?");
      vals.push(t);
    }
    if (patch.repoDir !== undefined) {
      sets.push("repo_dir = ?");
      vals.push(patch.repoDir ? patch.repoDir.trim() : null);
    }
    if (patch.status != null) {
      sets.push("status = ?");
      vals.push(patch.status);
    }
    if (patch.currentStage != null) {
      assertStageNumber(patch.currentStage);
      sets.push("current_stage = ?");
      vals.push(patch.currentStage);
    }
    if (!sets.length) return this.getRequirement(id);
    sets.push("updated_at = ?");
    vals.push(nowIso(), id);
    this.db
      .prepare(`UPDATE requirements SET ${sets.join(", ")} WHERE id = ?`)
      .run(...vals);
    this.audit(id, "human", "requirement.update", "requirement", id, JSON.stringify(patch));
    this.mirrorRequirement(id);
    return this.getRequirement(id);
  }

  // ===== 阶段 =====

  getStages(requirementId: string): StageState[] {
    this.getRequirement(requirementId);
    const rows = this.db
      .prepare(`SELECT * FROM stages WHERE requirement_id = ? ORDER BY stage ASC`)
      .all(requirementId) as any[];
    return rows.map(mapStage);
  }

  getStage(requirementId: string, stage: number): StageState {
    assertStageNumber(stage);
    const row = this.db
      .prepare(`SELECT * FROM stages WHERE requirement_id = ? AND stage = ?`)
      .get(requirementId, stage) as any;
    if (!row) throw new DevflowError(`阶段 ${stage} 不存在`, 404, "STAGE_NOT_FOUND");
    return mapStage(row);
  }

  enterStage(requirementId: string, stage: number): StageState {
    const req = this.getRequirement(requirementId);
    assertStageNumber(stage);
    const previous = stage > 0 ? this.getStage(requirementId, stage - 1) : null;
    assertCanEnter(stage, previous);

    const target = this.getStage(requirementId, stage);
    if (target.status === "approved" || target.status === "skipped") {
      throw new DevflowError(
        `阶段 ${stage} 已${target.status === "approved" ? "通过" : "跳过"}，不能重复进入`,
        409,
        "STAGE_ALREADY_DONE",
      );
    }
    if (target.status === "in_progress" || target.status === "awaiting_checkpoint") {
      return target;
    }

    const now = nowIso();
    return this.tx(() => {
      this.db
        .prepare(
          `UPDATE stages SET status='in_progress', entered_at=?, approved_at=NULL, reason=NULL, updated_at=?
           WHERE requirement_id=? AND stage=?`,
        )
        .run(now, now, requirementId, stage);
      this.db
        .prepare(
          `UPDATE requirements SET current_stage=?, updated_at=? WHERE id=?`,
        )
        .run(stage, now, requirementId);
      this.audit(requirementId, "human", "stage.enter", "stage", String(stage));
      this.mirrorRequirement(requirementId);
      return this.getStage(requirementId, stage);
    });
  }

  skipStage(requirementId: string, stage: number, reason: string): StageState {
    const req = this.getRequirement(requirementId);
    assertStageNumber(stage);
    if (stage !== req.currentStage) {
      throw new DevflowError(
        `只能跳过当前阶段（当前为 ${req.currentStage}）`,
        409,
        "SKIP_NOT_CURRENT_STAGE",
      );
    }
    const target = this.getStage(requirementId, stage);
    const why = reason?.trim();
    if (!why) {
      throw new DevflowError("跳过阶段必须填写理由", 400, "SKIP_REASON_REQUIRED");
    }
    if (target.status === "approved") {
      throw new DevflowError("已通过的阶段不能标记跳过", 409, "STAGE_ALREADY_APPROVED");
    }
    const now = nowIso();
    return this.tx(() => {
      this.db
        .prepare(
          `UPDATE stages SET status='skipped', reason=?, updated_at=?
           WHERE requirement_id=? AND stage=?`,
        )
        .run(why, now, requirementId, stage);
      const next = stage < 8 ? stage + 1 : 8;
      const status = stage === 8 ? "completed" : req.status;
      this.db
        .prepare(
          `UPDATE requirements SET current_stage=?, status=?, updated_at=? WHERE id=?`,
        )
        .run(next, status, now, requirementId);
      this.audit(requirementId, "human", "stage.skip", "stage", String(stage), why);
      this.mirrorRequirement(requirementId);
      return this.getStage(requirementId, stage);
    });
  }

  /** 仅用于旧数据导入/后台修复：直接设置阶段状态并留审计 */
  setStageStatus(
    requirementId: string,
    stage: number,
    status: StageStatus,
    reason?: string,
  ): StageState {
    this.getRequirement(requirementId);
    this.getStage(requirementId, stage);
    const now = nowIso();
    const approvedAt = status === "approved" ? now : null;
    this.db
      .prepare(
        `UPDATE stages SET status=?, reason=?, approved_at=COALESCE(?, approved_at), updated_at=?
         WHERE requirement_id=? AND stage=?`,
      )
      .run(status, reason ?? null, approvedAt, now, requirementId, stage);
    this.audit(requirementId, "system", `stage.set.${status}`, "stage", String(stage), reason);
    this.mirrorRequirement(requirementId);
    return this.getStage(requirementId, stage);
  }

  // ===== 卡点 =====

  checkpoint(
    requirementId: string,
    stage: number,
    input: {
      decision: CheckpointDecision;
      note?: string;
      gate?: GateResult;
      decidedBy?: "human" | "system";
    },
  ): Checkpoint {
    const req = this.getRequirement(requirementId);
    const def = getStageDef(stage);
    if (!def.checkpoint) {
      throw new DevflowError(`阶段 ${stage} 没有人工卡点`, 409, "NO_CHECKPOINT");
    }
    const state = this.getStage(requirementId, stage);
    if (stage !== req.currentStage) {
      throw new DevflowError(
        `卡点只能操作当前阶段（当前为 ${req.currentStage}）`,
        409,
        "CHECKPOINT_NOT_CURRENT_STAGE",
      );
    }
    if (state.status === "not_started") {
      throw new DevflowError("阶段尚未进入，不能签字", 409, "STAGE_NOT_ENTERED");
    }
    if (state.status === "approved") {
      throw new DevflowError("该阶段卡点已通过", 409, "ALREADY_APPROVED");
    }
    const now = nowIso();
    const decision = input.decision;
    if (!["pending", "approved", "changes_requested"].includes(decision)) {
      throw new DevflowError("卡点 decision 非法", 400, "INVALID_DECISION");
    }

    return this.tx(() => {
      let artifactId: string | undefined;
      if (decision === "approved") {
        const required = def.requiredAtCheckpoint ?? def.artifacts;
        const present = required
          .map((t) => this.getLatestArtifact(requirementId, t))
          .filter((a): a is Artifact => !!a);
        if (stage === 6 && input.gate?.manualTestAllChecked === true) {
          const checklist = this.getLatestArtifact(
            requirementId,
            "manual_test_checklist",
          );
          if (checklist && /\[\s*\]/.test(checklist.content)) {
            throw new DevflowError(
              "人工验证清单仍有未勾选项，请人工勾选后再通过",
              409,
              "MANUAL_TEST_UNCHECKED",
            );
          }
        }
        validateCheckpoint(
          stage,
          present.map((a) => a.type),
          input.gate as Record<string, boolean | undefined> | undefined,
        );
        // 卡点通过即确认本阶段要求的最新产物
        for (const a of present) {
          artifactId = a.id;
          if (a.status === "draft") {
            this.db
              .prepare(
                `UPDATE artifacts SET status='confirmed', updated_at=? WHERE id=?`,
              )
              .run(now, a.id);
          }
        }
        this.db
          .prepare(
            `UPDATE stages SET status='approved', approved_at=?, updated_at=?
             WHERE requirement_id=? AND stage=?`,
          )
          .run(now, now, requirementId, stage);
        const next = stage < 8 ? stage + 1 : 8;
        const status = stage === 8 ? "completed" : req.status;
        this.db
          .prepare(
            `UPDATE requirements SET current_stage=?, status=?, updated_at=? WHERE id=?`,
          )
          .run(next, status, now, requirementId);
      } else if (decision === "changes_requested") {
        this.db
          .prepare(
            `UPDATE stages SET status='in_progress', updated_at=?
             WHERE requirement_id=? AND stage=?`,
          )
          .run(now, requirementId, stage);
        this.db
          .prepare(
            `UPDATE requirements SET current_stage=?, updated_at=? WHERE id=?`,
          )
          .run(stage, now, requirementId);
      } else {
        this.db
          .prepare(
            `UPDATE stages SET status='awaiting_checkpoint', updated_at=?
             WHERE requirement_id=? AND stage=?`,
          )
          .run(now, requirementId, stage);
      }

      const id = randomUUID();
      this.db
        .prepare(
          `INSERT INTO checkpoints
           (id,requirement_id,stage,kind,decision,note,artifact_id,gate,decided_by,decided_at,created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          id,
          requirementId,
          stage,
          def.checkpoint as CheckpointKind,
          decision,
          input.note?.trim() || null,
          artifactId ?? null,
          input.gate ? JSON.stringify(input.gate) : null,
          input.decidedBy ?? "human",
          decision === "pending" ? null : now,
          now,
        );
      // 卡点打回意见落为 hint 节点，供下一次编辑角色运行读取
      if (decision === "changes_requested" && input.note?.trim()) {
        this.addGraphNode({
          requirementId,
          type: "hint",
          title: `卡点意见：阶段 ${stage}`,
          body: input.note.trim(),
          status: "open",
          stage,
          dedupKey: `hint::checkpoint::${id}`,
        });
      }
      this.audit(
        requirementId,
        input.decidedBy ?? "human",
        `checkpoint.${decision}`,
        "checkpoint",
        id,
        input.note,
      );
      this.mirrorRequirement(requirementId);
      return this.getCheckpoint(requirementId, id);
    });
  }

  getCheckpoint(requirementId: string, id: string): Checkpoint {
    const row = this.db
      .prepare(`SELECT * FROM checkpoints WHERE requirement_id=? AND id=?`)
      .get(requirementId, id) as any;
    if (!row) throw new DevflowError("卡点不存在", 404, "CHECKPOINT_NOT_FOUND");
    return mapCheckpoint(row);
  }

  listCheckpoints(requirementId: string, stage?: number): Checkpoint[] {
    const rows = (
      stage == null
        ? this.db
            .prepare(
              `SELECT * FROM checkpoints WHERE requirement_id=? ORDER BY created_at ASC`,
            )
            .all(requirementId)
        : this.db
            .prepare(
              `SELECT * FROM checkpoints WHERE requirement_id=? AND stage=? ORDER BY created_at ASC`,
            )
            .all(requirementId, stage)
    ) as any[];
    return rows.map(mapCheckpoint);
  }

  // ===== 产物 =====

  createArtifact(input: {
    requirementId: string;
    stage: number;
    type: string;
    content: string;
    producedBy?: "agent" | "human";
    status?: ArtifactStatus;
    sourceArtifactIds?: string[];
  }): Artifact {
    const req = this.getRequirement(input.requirementId);
    assertStageNumber(input.stage);
    const type = input.type?.trim();
    if (!type) throw new DevflowError("产物类型不能为空", 400, "ARTIFACT_TYPE_REQUIRED");
    if (typeof input.content !== "string") {
      throw new DevflowError("产物内容必须是字符串", 400, "ARTIFACT_CONTENT_REQUIRED");
    }
    const def = getStageDef(input.stage);
    if (!def.artifacts.includes(type)) {
      throw new DevflowError(
        `产物类型 ${type} 不属于阶段 ${input.stage}（允许：${def.artifacts.join(", ")}）`,
        409,
        "ARTIFACT_TYPE_NOT_IN_STAGE",
      );
    }
    if (input.stage > req.currentStage) {
      throw new DevflowError(
        `不能为未来阶段 ${input.stage} 创建产物（当前 ${req.currentStage}）`,
        409,
        "ARTIFACT_FUTURE_STAGE",
      );
    }
    const stageState = this.getStage(input.requirementId, input.stage);
    if (stageState.status === "approved" || stageState.status === "skipped") {
      throw new DevflowError(
        `阶段 ${input.stage} 已结束，不能再写产物；请提交到当前阶段`,
        409,
        "STAGE_ALREADY_DONE",
      );
    }
    const status = input.status ?? "draft";
    const producedBy = input.producedBy ?? "agent";
    const sources = input.sourceArtifactIds ?? [];
    const now = nowIso();

    return this.tx(() => {
      const maxRow = this.db
        .prepare(
          `SELECT MAX(version) AS v FROM artifacts WHERE requirement_id=? AND type=?`,
        )
        .get(input.requirementId, type) as any;
      const version = Number(maxRow?.v ?? 0) + 1;
      this.db
        .prepare(
          `UPDATE artifacts SET status='superseded', updated_at=?
           WHERE requirement_id=? AND type=? AND status != 'superseded'`,
        )
        .run(now, input.requirementId, type);
      const id = randomUUID();
      const safeType =
        type
          .replace(/[^a-zA-Z0-9_-]+/g, "_")
          .replace(/_+/g, "_")
          .replace(/^_|_$/g, "")
          .slice(0, 80) || "artifact";
      const filePath = path.join(
        req.workspaceDir,
        "artifacts",
        `${input.stage}-${safeType}-v${version}.md`,
      );
      mkdirSync(path.dirname(filePath), { recursive: true });
      const tmpPath = `${filePath}.tmp-${randomUUID()}`;
      writeFileSync(tmpPath, input.content, "utf8");
      try {
        this.db
          .prepare(
            `INSERT INTO artifacts
             (id,requirement_id,stage,type,version,status,content,file_path,produced_by,source_artifact_ids,created_at,updated_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            id,
            input.requirementId,
            input.stage,
            type,
            version,
            status,
            input.content,
            filePath,
            producedBy,
            JSON.stringify(sources),
            now,
            now,
          );
        renameSync(tmpPath, filePath);
      } catch (e) {
        try {
          unlinkSync(tmpPath);
        } catch {
          /* ignore */
        }
        throw e;
      }
      // 手工导入 AC 时没有契约节点：从 Markdown 回退拆出 AC 覆盖节点
      if (
        type === "ac" &&
        this.listGraphNodes(input.requirementId, "ac").length === 0
      ) {
        for (const n of fallbackAcNodes(input.content)) {
          this.addGraphNode({
            requirementId: input.requirementId,
            type: n.type,
            title: n.title,
            body: n.body,
            status: n.status ?? "todo",
            stage: input.stage,
            evidence: n.evidence ?? [],
            dedupKey: nodeDedupKey(n),
          });
        }
      }
      this.refreshStageAfterArtifact(input.requirementId, input.stage);
      this.audit(
        input.requirementId,
        producedBy === "human" ? "human" : "agent",
        "artifact.create",
        "artifact",
        id,
        `${type} v${version}`,
      );
      this.mirrorRequirement(input.requirementId);
      return this.getArtifact(input.requirementId, id);
    });
  }

  getArtifact(requirementId: string, artifactId: string): Artifact {
    const row = this.db
      .prepare(`SELECT * FROM artifacts WHERE requirement_id=? AND id=?`)
      .get(requirementId, artifactId) as any;
    if (!row) throw new DevflowError("产物不存在", 404, "ARTIFACT_NOT_FOUND");
    return mapArtifact(row);
  }

  getLatestArtifact(requirementId: string, type: string): Artifact | null {
    const row = this.db
      .prepare(
        `SELECT * FROM artifacts
         WHERE requirement_id=? AND type=? AND status != 'superseded'
         ORDER BY version DESC LIMIT 1`,
      )
      .get(requirementId, type) as any;
    return row ? mapArtifact(row) : null;
  }

  listArtifacts(requirementId: string, stage?: number): Artifact[] {
    const rows = (
      stage == null
        ? this.db
            .prepare(
              `SELECT * FROM artifacts WHERE requirement_id=? ORDER BY stage ASC, type ASC, version DESC`,
            )
            .all(requirementId)
        : this.db
            .prepare(
              `SELECT * FROM artifacts WHERE requirement_id=? AND stage=? ORDER BY type ASC, version DESC`,
            )
            .all(requirementId, stage)
    ) as any[];
    return rows.map(mapArtifact);
  }

  updateArtifactContent(
    requirementId: string,
    artifactId: string,
    content: string,
  ): Artifact {
    const a = this.getArtifact(requirementId, artifactId);
    if (a.status !== "draft") {
      throw new DevflowError(
        "已确认/已替代的产物不可修改，请提交新版本",
        409,
        "ARTIFACT_IMMUTABLE",
      );
    }
    const now = nowIso();
    const tmpPath = `${a.filePath!}.tmp-${randomUUID()}`;
    writeFileSync(tmpPath, content, "utf8");
    renameSync(tmpPath, a.filePath!);
    this.db
      .prepare(`UPDATE artifacts SET content=?, updated_at=? WHERE id=?`)
      .run(content, now, artifactId);
    this.audit(requirementId, "human", "artifact.update", "artifact", artifactId);
    this.mirrorRequirement(requirementId);
    return this.getArtifact(requirementId, artifactId);
  }

  confirmArtifact(requirementId: string, artifactId: string): Artifact {
    const a = this.getArtifact(requirementId, artifactId);
    if (a.status === "superseded") {
      throw new DevflowError("已被新版本替代，不能确认", 409, "ARTIFACT_SUPERSEDED");
    }
    if (a.status === "confirmed") return a;
    if (a.type === "manual_test_checklist" && /\[\s*\]/.test(a.content)) {
      throw new DevflowError(
        "人工验证清单仍有未勾选项，请先编辑勾选再确认",
        409,
        "MANUAL_TEST_UNCHECKED",
      );
    }
    const now = nowIso();
    this.db
      .prepare(`UPDATE artifacts SET status='confirmed', updated_at=? WHERE id=?`)
      .run(now, artifactId);
    this.audit(requirementId, "human", "artifact.confirm", "artifact", artifactId);
    this.mirrorRequirement(requirementId);
    return this.getArtifact(requirementId, artifactId);
  }

  private refreshStageAfterArtifact(requirementId: string, stage: number): void {
    const def = getStageDef(stage);
    const required = def.requiredAtCheckpoint ?? def.artifacts;
    const hasAll = required.every((t) => !!this.getLatestArtifact(requirementId, t));
    if (!hasAll) return;
    const current = this.getStage(requirementId, stage);
    if (current.status === "approved" || current.status === "skipped") return;
    const now = nowIso();
    if (def.checkpoint) {
      this.db
        .prepare(
          `UPDATE stages SET status='awaiting_checkpoint', updated_at=?
           WHERE requirement_id=? AND stage=?`,
        )
        .run(now, requirementId, stage);
      return;
    }
    this.db
      .prepare(
        `UPDATE stages SET status='approved', approved_at=?, updated_at=?
         WHERE requirement_id=? AND stage=?`,
      )
      .run(now, now, requirementId, stage);
    this.db
      .prepare(`UPDATE requirements SET current_stage=?, updated_at=? WHERE id=?`)
      .run(stage < 8 ? stage + 1 : 8, now, requirementId);
  }

  // ===== AgentRun =====

  createAgentRun(input: {
    requirementId: string;
    stage: number;
    role: AgentRole;
    adapter: AgentAdapterKind;
    inputSummary?: string;
    sessionId?: string;
  }): AgentRun {
    this.getRequirement(input.requirementId);
    assertStageNumber(input.stage);
    const id = randomUUID();
    const now = nowIso();
    return this.tx(() => {
      this.db
        .prepare(
          `INSERT INTO agent_runs
           (id,requirement_id,stage,role,adapter,status,started_at,input_summary,session_id,session_created)
           VALUES (?,?,?,?,?,?,?,?,?,0)`,
        )
        .run(
          id,
          input.requirementId,
          input.stage,
          input.role,
          input.adapter,
          "running",
          now,
          truncate(input.inputSummary ?? "", 500),
          input.sessionId ?? null,
        );
      this.audit(
        input.requirementId,
        "system",
        "agent_run.start",
        "agent_run",
        id,
        `${input.role}@${input.stage} (${input.adapter})`,
      );
      return this.getAgentRun(input.requirementId, id);
    });
  }

  getAgentRun(requirementId: string, runId: string): AgentRun {
    const row = this.db
      .prepare(`SELECT * FROM agent_runs WHERE requirement_id=? AND id=?`)
      .get(requirementId, runId) as any;
    if (!row) throw new DevflowError("AgentRun 不存在", 404, "RUN_NOT_FOUND");
    return mapAgentRun(row);
  }

  listAgentRuns(requirementId: string): AgentRun[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM agent_runs WHERE requirement_id=? ORDER BY started_at ASC`,
      )
      .all(requirementId) as any[];
    return rows.map(mapAgentRun);
  }

  finishAgentRun(
    requirementId: string,
    runId: string,
    patch: {
      status: AgentRunStatus;
      outputArtifactIds?: string[];
      error?: string;
      sessionId?: string;
      sessionCreated?: boolean;
    },
  ): AgentRun {
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE agent_runs
         SET status=?, ended_at=?, output_artifact_ids=?, error=?,
             session_id=COALESCE(?, session_id),
             session_created=COALESCE(?, session_created)
         WHERE requirement_id=? AND id=?`,
      )
      .run(
        patch.status,
        now,
        JSON.stringify(patch.outputArtifactIds ?? []),
        patch.error ?? null,
        patch.sessionId ?? null,
        patch.sessionCreated == null ? null : patch.sessionCreated ? 1 : 0,
        requirementId,
        runId,
      );
    this.audit(
      requirementId,
      "system",
      `agent_run.${patch.status}`,
      "agent_run",
      runId,
      patch.error,
    );
    return this.getAgentRun(requirementId, runId);
  }

  setAgentRunPaths(
    requirementId: string,
    runId: string,
    patch: { inputPath?: string; eventsPath?: string; outputPath?: string },
  ): void {
    const sets: string[] = [];
    const values: unknown[] = [];
    if (patch.inputPath !== undefined) {
      sets.push("input_path=?");
      values.push(patch.inputPath);
    }
    if (patch.eventsPath !== undefined) {
      sets.push("events_path=?");
      values.push(patch.eventsPath);
    }
    if (patch.outputPath !== undefined) {
      sets.push("output_path=?");
      values.push(patch.outputPath);
    }
    if (!sets.length) return;
    values.push(requirementId, runId);
    this.db
      .prepare(`UPDATE agent_runs SET ${sets.join(", ")} WHERE requirement_id=? AND id=?`)
      .run(...(values as any[]));
  }

  // ===== 图节点 / 边 =====

  addGraphNode(input: {
    requirementId: string;
    type: GraphNodeType;
    title: string;
    body?: string;
    status?: string;
    severity?: string;
    stage?: number;
    evidence?: Evidence[];
    supersedes?: string;
    dedupKey?: string;
    legacy?: boolean;
  }): GraphNode {
    const dedupKey = input.dedupKey ?? deriveDedupKey(input);
    const existing = this.db
      .prepare(
        `SELECT * FROM graph_nodes WHERE requirement_id=? AND dedup_key=?`,
      )
      .get(input.requirementId, dedupKey) as any;
    if (existing) {
      if ((input.type === "ac" || input.type === "intent") && input.status) {
        this.db
          .prepare(
            `UPDATE graph_nodes SET status=?, body=COALESCE(?,body), updated_at=? WHERE id=?`,
          )
          .run(input.status, input.body ?? null, nowIso(), existing.id);
        return this.getGraphNode(input.requirementId, existing.id);
      }
      // 修复后同一条 finding 再次被报出 ⇒ 重新打开，避免自动修复循环误判已解决
      if (input.type === "finding" && input.status && existing.status !== input.status) {
        this.db
          .prepare(`UPDATE graph_nodes SET status=?, updated_at=? WHERE id=?`)
          .run(input.status, nowIso(), existing.id);
        return this.getGraphNode(input.requirementId, existing.id);
      }
      return mapGraphNode(existing);
    }
    const id = this.nextGraphNodeId(input.requirementId, input.type);
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO graph_nodes
         (id,requirement_id,type,title,body,status,severity,stage,evidence,supersedes,dedup_key,legacy,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        input.requirementId,
        input.type,
        input.title,
        input.body ?? null,
        input.status ?? null,
        input.severity ?? null,
        input.stage ?? null,
        JSON.stringify(input.evidence ?? []),
        input.supersedes ?? null,
        dedupKey,
        input.legacy ? 1 : 0,
        now,
        now,
      );
    if (input.supersedes) {
      this.addGraphEdge(input.requirementId, id, input.supersedes, "supersedes");
      this.db
        .prepare(
          `UPDATE graph_nodes SET status='superseded', updated_at=? WHERE requirement_id=? AND id=?`,
        )
        .run(now, input.requirementId, input.supersedes);
    }
    this.audit(input.requirementId, "system", "graph.node", "graph_node", id, input.type);
    return this.getGraphNode(input.requirementId, id);
  }

  setGraphNodeStatus(
    requirementId: string,
    id: string,
    status: string,
    body?: string,
  ): GraphNode {
    this.getGraphNode(requirementId, id);
    this.db
      .prepare(
        `UPDATE graph_nodes SET status=?, body=COALESCE(?, body), updated_at=? WHERE requirement_id=? AND id=?`,
      )
      .run(status, body ?? null, nowIso(), requirementId, id);
    return this.getGraphNode(requirementId, id);
  }

  getGraphNode(requirementId: string, id: string): GraphNode {
    const row = this.db
      .prepare(`SELECT * FROM graph_nodes WHERE requirement_id=? AND id=?`)
      .get(requirementId, id) as any;
    if (!row) throw new DevflowError("图节点不存在", 404, "NODE_NOT_FOUND");
    return mapGraphNode(row);
  }

  listGraphNodes(requirementId: string, type?: GraphNodeType): GraphNode[] {
    const rows = (
      type
        ? this.db
            .prepare(
              `SELECT * FROM graph_nodes WHERE requirement_id=? AND type=? ORDER BY created_at ASC`,
            )
            .all(requirementId, type)
        : this.db
            .prepare(
              `SELECT * FROM graph_nodes WHERE requirement_id=? ORDER BY created_at ASC`,
            )
            .all(requirementId)
    ) as any[];
    return rows.map(mapGraphNode);
  }

  addGraphEdge(
    requirementId: string,
    from: string,
    to: string,
    type: string,
  ): GraphEdge {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO graph_edges
         (id,requirement_id,from_id,to_id,type,created_at) VALUES (?,?,?,?,?,?)`,
      )
      .run(id, requirementId, from, to, type, nowIso());
    return { id, from, to, type, createdAt: nowIso() };
  }

  getGraph(requirementId: string): RequirementGraph {
    const req = this.getRequirement(requirementId);
    const stages = this.getStages(requirementId);
    const artifacts = this.listArtifacts(requirementId);
    const checkpoints = this.listCheckpoints(requirementId);
    const runs = this.listAgentRuns(requirementId);
    const extraNodes = this.listGraphNodes(requirementId);
    const extraEdges = (
      this.db
        .prepare(
          `SELECT * FROM graph_edges WHERE requirement_id=? ORDER BY created_at ASC`,
        )
        .all(requirementId) as any[]
    ).map(
      (r): GraphEdge => ({
        id: r.id,
        from: r.from_id,
        to: r.to_id,
        type: r.type,
        createdAt: r.created_at,
      }),
    );

    const nodes: GraphNode[] = [];
    const edges: GraphEdge[] = [];
    const reqNodeId = `req:${req.id}`;
    nodes.push({
      id: reqNodeId,
      type: "requirement",
      title: req.title,
      body: req.rawInput,
      status: req.status,
      evidence: [],
      createdAt: req.createdAt,
      updatedAt: req.updatedAt,
    });
    for (const s of stages) {
      const def = STAGES[s.stage];
      const stageId = `stage:${s.stage}`;
      nodes.push({
        id: stageId,
        type: "stage",
        title: `${s.stage} ${def.name}`,
        body: def.description,
        status: s.status,
        stage: s.stage,
        evidence: [],
        createdAt: s.updatedAt,
        updatedAt: s.updatedAt,
      });
      pushEdge(edges, requirementId, reqNodeId, stageId, "CONTAINS");
    }
    for (const a of artifacts) {
      const id = `artifact:${a.id}`;
      nodes.push({
        id,
        type: "artifact",
        title: `${artifactTypeLabel(a.type)} v${a.version}`,
        body: a.content.slice(0, 4000),
        status: a.status,
        stage: a.stage,
        evidence: [{ artifactId: a.id, file: a.filePath }],
        createdAt: a.createdAt,
        updatedAt: a.updatedAt,
      });
      pushEdge(edges, requirementId, `stage:${a.stage}`, id, "PRODUCES");
      for (const src of a.sourceArtifactIds) {
        pushEdge(edges, requirementId, id, `artifact:${src}`, "DERIVED_FROM");
      }
    }
    for (const cp of checkpoints) {
      const id = `checkpoint:${cp.id}`;
      nodes.push({
        id,
        type: "checkpoint",
        title: `${cp.kind} · ${cp.decision}`,
        body: cp.note,
        status: cp.decision,
        stage: cp.stage,
        evidence: cp.artifactId ? [{ artifactId: cp.artifactId }] : [],
        createdAt: cp.createdAt,
        updatedAt: cp.decidedAt ?? cp.createdAt,
      });
      if (cp.decision === "approved") {
        pushEdge(edges, requirementId, id, `stage:${cp.stage}`, "APPROVES");
      }
      if (cp.decision === "changes_requested") {
        pushEdge(edges, requirementId, id, `stage:${cp.stage}`, "BLOCKS");
      }
      if (cp.artifactId) {
        pushEdge(edges, requirementId, id, `artifact:${cp.artifactId}`, "APPROVES");
      }
    }
    for (const r of runs) {
      const id = `run:${r.id}`;
      nodes.push({
        id,
        type: "agent_run",
        title: `${r.role} @ ${r.stage}`,
        body: r.inputSummary,
        status: r.status,
        stage: r.stage,
        evidence: r.outputArtifactIds.map((a) => ({ artifactId: a, runId: r.id })),
        createdAt: r.startedAt,
        updatedAt: r.endedAt ?? r.startedAt,
      });
      pushEdge(edges, requirementId, reqNodeId, id, "RUNS");
      for (const out of r.outputArtifactIds) {
        pushEdge(edges, requirementId, id, `artifact:${out}`, "PRODUCES");
      }
    }
    for (const n of extraNodes) nodes.push(n);
    for (const e of extraEdges) edges.push(e);

    return {
      version: 1,
      requirementId,
      nodes,
      edges: dedupeEdges(edges),
    };
  }

  /** 图数据损坏/人工要求时：备份现有扩展节点，再从产物重建 AC/自测事实 */
  rebuildGraph(requirementId: string): RequirementGraph {
    const req = this.getRequirement(requirementId);
    const backup = {
      rebuiltAt: nowIso(),
      nodes: this.listGraphNodes(requirementId),
      edges: (
        this.db
          .prepare(`SELECT * FROM graph_edges WHERE requirement_id=?`)
          .all(requirementId) as any[]
      ).map((r) => ({ from: r.from_id, to: r.to_id, type: r.type })),
    };
    const backupPath = path.join(
      req.workspaceDir,
      `graph.backup-${Date.now()}.json`,
    );
    try {
      mkdirSync(req.workspaceDir, { recursive: true });
      writeFileSync(backupPath, JSON.stringify(backup, null, 2), "utf8");
    } catch {
      /* 备份失败不阻断重建 */
    }
    const graph = this.tx(() => {
      this.db
        .prepare(`DELETE FROM graph_edges WHERE requirement_id=?`)
        .run(requirementId);
      this.db
        .prepare(`DELETE FROM graph_nodes WHERE requirement_id=?`)
        .run(requirementId);

      const ac = this.getLatestArtifact(requirementId, "ac");
      if (ac) {
        for (const n of fallbackAcNodes(ac.content)) {
          this.addGraphNode({
            requirementId,
            type: n.type,
            title: n.title,
            body: n.body,
            status: n.status ?? "todo",
            stage: 1,
            evidence: [{ artifactId: ac.id }],
            dedupKey: nodeDedupKey(n),
          });
        }
      }
      const selfTest = this.getLatestArtifact(requirementId, "self_test_report");
      if (selfTest) {
        this.addGraphNode({
          requirementId,
          type: "fact",
          title: "自测报告（图重建）",
          body: selfTest.content.slice(0, 1000),
          stage: 3,
          evidence: [{ artifactId: selfTest.id }],
          dedupKey: `fact::rebuild::selftest::${selfTest.id}`,
        });
      }
      this.audit(requirementId, "human", "graph.rebuild", "graph", undefined, backupPath);
      return this.getGraph(requirementId);
    });
    this.mirrorRequirement(requirementId);
    return graph;
  }

  private nextGraphNodeId(_requirementId: string, type: string): string {
    // id 是全局主键；跨需求也要唯一，因此按全局序列生成 <type>-<seq>
    let n = 1;
    while (
      this.db
        .prepare(`SELECT 1 FROM graph_nodes WHERE id=?`)
        .get(`${type}-${n}`)
    ) {
      n++;
    }
    return `${type}-${n}`;
  }

  // ===== 模板 =====

  private seedTemplates(): void {
    const count = this.db.prepare(`SELECT COUNT(*) AS c FROM templates`).get() as any;
    if (Number(count?.c ?? 0) > 0) return;
    const now = nowIso();
    for (const t of BUILTIN_TEMPLATES) {
      const p = toPromptTemplate(t, now);
      this.db
        .prepare(
          `INSERT OR IGNORE INTO templates (id,key,stage,name,body,version,updated_at)
           VALUES (?,?,?,?,?,?,?)`,
        )
        .run(p.id, p.key, p.stage ?? null, p.name, p.body, p.version, p.updatedAt);
    }
  }

  listTemplates(): PromptTemplate[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM templates ORDER BY stage IS NULL, stage ASC, key ASC`,
      )
      .all() as any[];
    return rows.map(mapTemplate);
  }

  getTemplate(key: string): PromptTemplate | null {
    const row = this.db
      .prepare(`SELECT * FROM templates WHERE key=?`)
      .get(key) as any;
    return row ? mapTemplate(row) : null;
  }

  resetTemplates(): PromptTemplate[] {
    return this.tx(() => {
      this.db.exec(`DELETE FROM templates`);
      this.seedTemplates();
      return this.listTemplates();
    });
  }

  saveTemplate(key: string, body: string, name?: string): PromptTemplate {
    const k = key?.trim();
    if (!k) throw new DevflowError("模板 key 不能为空", 400, "TEMPLATE_KEY_REQUIRED");
    if (typeof body !== "string" || !body.trim()) {
      throw new DevflowError("模板内容不能为空", 400, "TEMPLATE_BODY_REQUIRED");
    }
    const now = nowIso();
    const existing = this.getTemplate(k);
    if (!existing) {
      const id = randomUUID();
      this.db
        .prepare(
          `INSERT INTO templates (id,key,stage,name,body,version,updated_at)
           VALUES (?,?,?,?,?,?,?)`,
        )
        .run(id, k, null, name ?? k, body, 1, now);
    } else {
      this.db
        .prepare(
          `UPDATE templates SET body=?, name=COALESCE(?,name), version=version+1, updated_at=? WHERE key=?`,
        )
        .run(body, name?.trim() || null, now, k);
    }
    return this.getTemplate(k)!;
  }

  // ===== 设置 =====

  getSetting(key: string): string | null {
    const row = this.db
      .prepare(`SELECT value FROM settings WHERE key=?`)
      .get(key) as any;
    return row ? String(row.value) : null;
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO settings (key,value,updated_at) VALUES (?,?,?)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
      )
      .run(key, value, nowIso());
  }

  // ===== 审计 =====

  audit(
    requirementId: string,
    actor: "human" | "agent" | "system",
    action: string,
    targetType?: string,
    targetId?: string,
    detail?: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO audit_log
         (id,requirement_id,actor,action,target_type,target_id,detail,created_at)
         VALUES (?,?,?,?,?,?,?,?)`,
      )
      .run(
        randomUUID(),
        requirementId,
        actor,
        action,
        targetType ?? null,
        targetId ?? null,
        detail ?? null,
        nowIso(),
      );
  }

  listAudit(requirementId: string, limit = 200): AuditEntry[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM audit_log WHERE requirement_id=? ORDER BY created_at DESC LIMIT ?`,
      )
      .all(requirementId, limit) as any[];
    return rows.map(
      (r): AuditEntry => ({
        id: r.id,
        requirementId: r.requirement_id,
        actor: r.actor,
        action: r.action,
        targetType: r.target_type ?? undefined,
        targetId: r.target_id ?? undefined,
        detail: r.detail ?? undefined,
        createdAt: r.created_at,
      }),
    );
  }

  listRecentAudit(limit = 100): (AuditEntry & { requirementTitle: string })[] {
    const rows = this.db
      .prepare(
        `SELECT a.*, r.title AS requirement_title
         FROM audit_log a JOIN requirements r ON r.id = a.requirement_id
         ORDER BY a.created_at DESC LIMIT ?`,
      )
      .all(limit) as any[];
    return rows.map((r) => ({
      id: r.id,
      requirementId: r.requirement_id,
      actor: r.actor,
      action: r.action,
      targetType: r.target_type ?? undefined,
      targetId: r.target_id ?? undefined,
      detail: r.detail ?? undefined,
      createdAt: r.created_at,
      requirementTitle: r.requirement_title,
    }));
  }

  // ===== Markdown 镜像 =====

  mirrorRequirement(requirementId: string): void {
    const req = this.getRequirement(requirementId);
    const stages = this.getStages(requirementId);
    const checkpoints = this.listCheckpoints(requirementId);
    const audits = this.listAudit(requirementId, 50);
    const acNodes = this.listGraphNodes(requirementId, "ac");
    const findings = this.listGraphNodes(requirementId, "finding");

    const latest = (type: string) => this.getLatestArtifact(requirementId, type);
    const section = (type: string, title: string, empty: string) => {
      const a = latest(type);
      return [`## ${title}`, "", a?.content.trim() || empty, ""];
    };

    const lines: string[] = [
      `# ${req.title}`,
      "",
      `> 状态：${req.status} · 当前阶段：${req.currentStage} ${STAGES[req.currentStage].name}`,
      "",
      "## 需求原文",
      "",
      req.rawInput,
      "",
      ...section("requirement_understanding", "需求理解", "（待生成）"),
      ...section("ac", "验收标准（AC）", "（待生成）"),
      ...section("impact_analysis", "影响面", "（待生成）"),
      ...section("self_test_report", "实现自测报告", "（待生成）"),
      ...section("defect_list", "缺陷清单", "（待生成）"),
      ...section("review_list", "Review 意见", "（待生成）"),
      ...section("gate_results", "门禁结果", "（待生成）"),
      ...section("manual_test_checklist", "人工验证清单", "（待生成）"),
      ...section("release_conclusion", "测试准出", "（待生成）"),
      "## AC 覆盖",
      "",
      acNodes.length
        ? acNodes
            .map((n) => `- ${n.title} — ${n.status ?? "todo"}`)
            .join("\n")
        : "（暂无结构化 AC 节点）",
      "",
      "## 证据链",
      "",
      findings.length
        ? findings
            .map((n) => {
              const ev = n.evidence.length
                ? n.evidence
                    .map(
                      (e) =>
                        `${e.file ?? e.artifactId ?? "?"}${e.line ? `:${e.line}` : ""}${e.command ? ` \`${e.command}\`` : ""}${e.result ? ` → ${e.result}` : ""}`,
                    )
                    .join("；")
                : "无证据";
              return `- ${n.title}（${n.severity ?? "未知"}）— ${ev}`;
            })
            .join("\n")
        : "（暂无 finding 节点）",
      "",
      "## 阶段状态",
      "",
      ...stages.map(
        (s) =>
          `- [${s.stage}] ${STAGES[s.stage].name}：${s.status}${s.reason ? `（${s.reason}）` : ""}`,
      ),
      "",
      "## 卡点记录",
      "",
      checkpoints.length
        ? checkpoints
            .map(
              (c) =>
                `- [${c.createdAt}] 阶段 ${c.stage} ${c.kind}：${c.decision}${c.note ? ` — ${c.note}` : ""}`,
            )
            .join("\n")
        : "（暂无）",
      "",
      "## 沟通记录",
      "",
      "（由控制台审计日志维护）",
      "",
      "## 需求变更",
      "",
      "（由控制台审计日志维护）",
      "",
      "## 进度",
      "",
      `- 流程：${STAGES[req.currentStage].name} / ${stages[req.currentStage]?.status ?? "未开始"}`,
      "",
      "## 时间线",
      "",
      audits.length
        ? audits
            .map(
              (a) =>
                `- [${a.createdAt}] ${a.action}${a.detail ? ` — ${a.detail}` : ""}`,
            )
            .join("\n")
        : "（暂无）",
      "",
    ];

    this.writeMirror(req, "需求记录.md", lines.join("\n"));

    const deploy = latest("deploy_change_list");
    this.writeMirror(req, "部署变更清单.md", deploy?.content ?? deployListTemplate());

    const manual = latest("manual_test_checklist");
    if (manual) this.writeMirror(req, "人工验证清单.md", manual.content);
  }

  private writeMirror(req: Requirement, name: string, content: string): void {
    try {
      mkdirSync(req.workspaceDir, { recursive: true });
      const file = path.join(req.workspaceDir, name);
      const tmp = `${file}.tmp-${randomUUID()}`;
      writeFileSync(tmp, content, "utf8");
      renameSync(tmp, file);
    } catch (e) {
      throw new DevflowError(
        `Markdown 镜像写入失败（${name}）: ${(e as Error).message}`,
        500,
        "MIRROR_WRITE_FAILED",
      );
    }
  }

  private uniqueWorkspaceDir(title: string): string {
    const month = monthDir();
    const base = sanitizeName(title);
    let dir = path.join(this.workspaceRoot, month, base);
    let n = 2;
    while (existsSync(dir)) {
      dir = path.join(this.workspaceRoot, month, `${base}-${n++}`);
    }
    return dir;
  }

  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        /* ignore */
      }
      throw e;
    }
  }
}

// ===== 映射与工具 =====

function mapRequirement(r: any): Requirement {
  return {
    id: r.id,
    title: r.title,
    rawInput: r.raw_input,
    status: r.status,
    currentStage: Number(r.current_stage),
    owner: r.owner,
    workspaceDir: r.workspace_dir,
    repoDir: r.repo_dir ?? undefined,
    teamId: r.team_id ?? undefined,
    ownerUserId: r.owner_user_id ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapStage(r: any): StageState {
  return {
    requirementId: r.requirement_id,
    stage: Number(r.stage),
    status: r.status,
    enteredAt: r.entered_at ?? undefined,
    approvedAt: r.approved_at ?? undefined,
    reason: r.reason ?? undefined,
    updatedAt: r.updated_at,
  };
}

function mapArtifact(r: any): Artifact {
  return {
    id: r.id,
    requirementId: r.requirement_id,
    stage: Number(r.stage),
    type: r.type,
    version: Number(r.version),
    status: r.status,
    content: r.content,
    filePath: r.file_path ?? undefined,
    producedBy: r.produced_by,
    sourceArtifactIds: parseJsonArray(r.source_artifact_ids),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapCheckpoint(r: any): Checkpoint {
  return {
    id: r.id,
    requirementId: r.requirement_id,
    stage: Number(r.stage),
    kind: r.kind,
    decision: r.decision,
    note: r.note ?? undefined,
    artifactId: r.artifact_id ?? undefined,
    gate: r.gate ? parseJson<GateResult>(r.gate) ?? undefined : undefined,
    decidedBy: r.decided_by,
    decidedAt: r.decided_at ?? undefined,
    createdAt: r.created_at,
  };
}

function mapAgentRun(r: any): AgentRun {
  return {
    id: r.id,
    requirementId: r.requirement_id,
    stage: Number(r.stage),
    role: r.role,
    adapter: r.adapter,
    status: r.status,
    startedAt: r.started_at,
    endedAt: r.ended_at ?? undefined,
    inputSummary: r.input_summary,
    outputArtifactIds: parseJsonArray(r.output_artifact_ids),
    sessionId: r.session_id ?? undefined,
    sessionCreated: !!r.session_created,
    error: r.error ?? undefined,
    inputPath: r.input_path ?? undefined,
    eventsPath: r.events_path ?? undefined,
    outputPath: r.output_path ?? undefined,
  };
}

function mapTemplate(r: any): PromptTemplate {
  return {
    id: r.id,
    key: r.key,
    stage: r.stage == null ? undefined : Number(r.stage),
    name: r.name,
    body: r.body,
    version: Number(r.version),
    updatedAt: r.updated_at,
  };
}

function mapGraphNode(r: any): GraphNode {
  return {
    id: r.id,
    type: r.type,
    title: r.title,
    body: r.body ?? undefined,
    status: r.status ?? undefined,
    severity: r.severity ?? undefined,
    stage: r.stage == null ? undefined : Number(r.stage),
    evidence: parseJsonArray<Evidence>(r.evidence),
    supersedes: r.supersedes ?? undefined,
    legacy: !!r.legacy,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function deriveDedupKey(input: {
  type: string;
  title: string;
  evidence?: Evidence[];
  supersedes?: string;
}): string {
  const ev = (input.evidence ?? [])
    .map((e) => `${e.file ?? ""}:${e.line ?? ""}:${e.command ?? ""}:${e.result ?? ""}`)
    .join("|");
  return `${input.type}::${normalize(input.title)}::${ev}`;
}

function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[^\w一-龥:./ -]/g, "")
    .trim();
}

function pushEdge(
  edges: GraphEdge[],
  requirementId: string,
  from: string,
  to: string,
  type: string,
): void {
  edges.push({
    id: `${from}->${to}:${type}`,
    from,
    to,
    type,
    createdAt: nowIso(),
  });
}

function dedupeEdges(edges: GraphEdge[]): GraphEdge[] {
  const map = new Map<string, GraphEdge>();
  for (const e of edges) map.set(`${e.from}->${e.to}:${e.type}`, e);
  return [...map.values()];
}

function parseJson<T>(s: string): T | null {
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
}

function parseJsonArray<T = string>(s: string | null | undefined): T[] {
  if (!s) return [];
  const v = parseJson<T[]>(s);
  return Array.isArray(v) ? v : [];
}

function nowIso(): string {
  return new Date().toISOString();
}

function monthDir(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function sanitizeName(name: string): string {
  let cleaned = name
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    // 防止 "." / ".." / 前导点导致 path.join 逃逸月份目录
    .replace(/^\.+/, "")
    .trim();
  if (!cleaned) cleaned = "未命名需求";
  // Windows 保留名
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(cleaned)) {
    cleaned += "_";
  }
  return cleaned.slice(0, 40);
}

function truncate(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n) + "…";
}

function deployListTemplate(): string {
  return `# 部署变更清单

## 数据库变更

无需变更

## Nacos 配置变更

无需变更

## 菜单/权限变更

无需变更

## 定时任务变更

无需变更

## 字典变更

无需变更

## 用户/角色变更

无需变更

## 代码变更摘要

| 模块 | 变更文件 | 变更说明 |
|------|---------|---------|
| 待补充 | 待补充 | 待补充 |
`;
}
