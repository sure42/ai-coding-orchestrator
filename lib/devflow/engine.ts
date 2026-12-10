// lib/devflow/engine.ts
// 九阶段编排引擎：阶段执行、intent 循环、并行对抗、自动修复、契约落图、变更集采集。
// 写操作由单写者锁串行；角色之间不直接通信，全部经管理者（本引擎）中转。

import { readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";

import { ClaudeCliAdapter } from "./agent/claudeCliAdapter";
import { MockAdapter } from "./agent/mockAdapter";
import { AgentAdapter, AgentResult } from "./agent/AgentAdapter";
import { collectChangeset } from "./changeset";
import { fallbackAcNodes, nodeDedupKey } from "./contract";
import { DevflowConfig } from "./config";
import { acquireRequirementLock } from "./lock";
import { Repository } from "./repo";
import { registerRun, unregisterRun } from "./runRegistry";
import { RunIO } from "./runIO";
import { getStageDef, STAGES } from "./stages";
import {
  AgentAdapterKind,
  AgentRole,
  ContractNode,
  DevflowError,
  GraphNode,
  Requirement,
  ResultContract,
} from "./types";

export type EngineEvent =
  | { type: "run_started"; runId: string; stage: number; role: string; adapter: string }
  | { type: "log"; runId: string; role: string; content: string }
  | { type: "artifact"; artifactId: string; artifactType: string; version: number }
  | { type: "node"; node: GraphNode }
  | { type: "needs_approval"; message: string }
  | { type: "run_done"; runId: string; status: string; outputArtifactIds: string[] }
  | { type: "stage_done"; stage: number; summary: string }
  | { type: "error"; message: string; runId?: string };

interface RunOutcome {
  ok: boolean;
  runId: string;
  content: string;
  contract?: ResultContract | null;
  artifactIds: string[];
  aborted?: boolean;
}

interface PromptExtra {
  intent?: string;
  ac?: string;
  changeset?: string;
  findings?: string;
  /** 强制指定模板 key（如阶段 4 自动修复用 stage4_fix） */
  promptKey?: string;
}

export class DevflowEngine {
  constructor(
    private readonly repo: Repository,
    private readonly config: DevflowConfig,
  ) {}

  async *runStage(
    requirementId: string,
    opts: { stage: number; role?: AgentRole; adapter?: AgentAdapterKind },
  ): AsyncGenerator<EngineEvent, void> {
    const release = await acquireRequirementLock(requirementId);
    try {
      const adapterKind = opts.adapter ?? this.config.adapter;
      if (opts.role) {
        yield* this.runAgentInternal(requirementId, opts.stage, opts.role, adapterKind, {
          createArtifacts: true,
        });
        return;
      }
      if (opts.stage === 3) {
        yield* this.runImplementStage(requirementId, adapterKind);
        return;
      }
      if (opts.stage === 4) {
        yield* this.runReviewStage(requirementId, adapterKind);
        return;
      }
      const def = getStageDef(opts.stage);
      yield* this.runAgentInternal(
        requirementId,
        opts.stage,
        def.defaultRole,
        adapterKind,
        { createArtifacts: true },
      );
    } finally {
      release();
    }
  }

  /** 预览某阶段/角色的完整口令（含当前 AC/上下文/变更集），供 UI 一键复制 */
  previewPrompt(requirementId: string, stage: number, role?: AgentRole): string {
    const req = this.repo.getRequirement(requirementId);
    const def = getStageDef(stage);
    return this.buildPrompt(req, stage, role ?? def.defaultRole, {});
  }

  // ===== 单角色运行 =====

  private async *runAgentInternal(
    requirementId: string,
    stage: number,
    role: AgentRole,
    adapterKind: AgentAdapterKind,
    opts: { createArtifacts?: boolean; extra?: PromptExtra },
  ): AsyncGenerator<EngineEvent, RunOutcome> {
    const req = this.repo.getRequirement(requirementId);
    const def = getStageDef(stage);
    const adapter = this.makeAdapter(adapterKind);
    const prompt = this.buildPrompt(req, stage, role, opts.extra ?? {});
    const systemPrompt =
      this.repo.getTemplate(`role.${role}`)?.body ||
      `你是 ${role} 角色。严格按阶段口令执行，输出末尾附 result 契约块。`;
    const run = this.repo.createAgentRun({
      requirementId,
      stage,
      role,
      adapter: adapterKind,
      inputSummary: prompt.slice(0, 500),
    });
    const io = this.openRunIO(
      requirementId,
      req.workspaceDir,
      run.id,
      systemPrompt,
      prompt,
    );
    this.appendRunEvent(io, requirementId, run.id, "engine", {
      type: "run_started",
      runId: run.id,
      stage,
      role,
      adapter: adapterKind,
    });

    yield {
      type: "run_started",
      runId: run.id,
      stage,
      role,
      adapter: adapterKind,
    };

    const controller = registerRun(run.id);
    let hadError = false;
    let result: AgentResult | null = null;
    try {
      const gen = adapter.run({
        requirementId,
        stage,
        role,
        prompt,
        systemPrompt,
        workspace: req.workspaceDir,
        repoDir: req.repoDir,
        signal: controller.signal,
      });
      let step = await gen.next();
      while (!step.done) {
        const ev = step.value;
        if (ev.type === "raw") {
          this.appendRunEvent(io, requirementId, run.id, "adapter", ev.payload);
        } else if (!(adapterKind === "claude-cli" && ev.type === "log")) {
          this.appendRunEvent(io, requirementId, run.id, "adapter", ev);
        }
        if (ev.type === "log") {
          yield { type: "log", runId: run.id, role, content: ev.content };
        } else if (ev.type === "needs_approval") {
          yield { type: "needs_approval", message: ev.message };
        } else if (ev.type === "error") {
          hadError = true;
          yield { type: "error", message: ev.message, runId: run.id };
        }
        step = await gen.next();
      }
      result = step.value;
    } catch (e) {
      const aborted = controller.signal.aborted;
      const message = aborted ? "运行已中止" : (e as Error).message;
      this.appendRunEvent(io, requirementId, run.id, "engine", {
        type: "error",
        message,
      });
      this.finishRunIO(
        io,
        requirementId,
        run.id,
        aborted ? "aborted" : "failed",
        "",
      );
      this.repo.finishAgentRun(requirementId, run.id, {
        status: aborted ? "aborted" : "failed",
        error: message,
      });
      yield { type: "error", message, runId: run.id };
      yield {
        type: "run_done",
        runId: run.id,
        status: aborted ? "aborted" : "failed",
        outputArtifactIds: [],
      };
      return { ok: false, runId: run.id, content: "", artifactIds: [], aborted };
    } finally {
      unregisterRun(run.id);
    }

    if (hadError || !result || controller.signal.aborted) {
      const aborted = controller.signal.aborted;
      const message = aborted
        ? "运行已中止"
        : hadError
          ? "Agent 执行失败"
          : "Agent 未返回结果";
      this.finishRunIO(
        io,
        requirementId,
        run.id,
        aborted ? "aborted" : "failed",
        result?.content ?? "",
      );
      this.repo.finishAgentRun(requirementId, run.id, {
        status: aborted ? "aborted" : "failed",
        error: result?.contractError ?? message,
      });
      yield {
        type: "run_done",
        runId: run.id,
        status: aborted ? "aborted" : "failed",
        outputArtifactIds: [],
      };
      return {
        ok: false,
        runId: run.id,
        content: result?.content ?? "",
        artifactIds: [],
        aborted,
      };
    }

    // 契约解析有缺字段/非法节点时，仍应用能解析的部分，但必须留 parse_error 追溯
    if (result.contractError) {
      const err = this.repo.addGraphNode({
        requirementId,
        type: "parse_error",
        title: `契约解析问题：${role}@${stage}`,
        body:
          result.contractError +
          "\n\n" +
          (result.contractRaw?.slice(0, 1600) ?? result.content.slice(0, 1600)),
        status: "open",
        stage,
        dedupKey: `parse_error::${role}::${stage}::${result.contractError.slice(0, 80)}`,
      });
      yield { type: "node", node: err };
    }

    // 契约节点 → 图
    if (result.contract) {
      const nodes = this.applyContractNodes(
        requirementId,
        stage,
        role,
        run.id,
        result.contract,
      );
      for (const n of nodes) yield { type: "node", node: n };
    } else if (role === "product") {
      for (const n of fallbackAcNodes(result.content)) {
        const saved = this.repo.addGraphNode({
          requirementId,
          type: n.type,
          title: n.title,
          body: n.body,
          status: n.status ?? "todo",
          stage,
          evidence: n.evidence ?? [],
          dedupKey: nodeDedupKey(n),
        });
        yield { type: "node", node: saved };
      }
    }

    // 产物（intent 循环/并行审查由外层统一落盘）
    const artifactIds: string[] = [];
    if (opts.createArtifacts !== false) {
      const list = this.artifactsFromResult(def, result);
      for (const item of list) {
        const a = this.repo.createArtifact({
          requirementId,
          stage,
          type: item.type,
          content: item.content,
          producedBy: "agent",
        });
        artifactIds.push(a.id);
        this.appendRunEvent(io, requirementId, run.id, "engine", {
          type: "artifact",
          artifactId: a.id,
          artifactType: a.type,
          version: a.version,
        });
        yield {
          type: "artifact",
          artifactId: a.id,
          artifactType: a.type,
          version: a.version,
        };
      }
    }

    this.repo.finishAgentRun(requirementId, run.id, {
      status: "succeeded",
      outputArtifactIds: artifactIds,
      sessionId: result.sessionCreated ? result.sessionId : undefined,
      sessionCreated: !!result.sessionCreated,
    });
    this.finishRunIO(io, requirementId, run.id, "succeeded", result.content);
    yield {
      type: "run_done",
      runId: run.id,
      status: "succeeded",
      outputArtifactIds: artifactIds,
    };
    return {
      ok: true,
      runId: run.id,
      content: result.content,
      contract: result.contract,
      artifactIds,
      aborted: false,
    };
  }

  private openRunIO(
    requirementId: string,
    workspaceDir: string,
    runId: string,
    systemPrompt: string,
    prompt: string,
  ): RunIO | null {
    try {
      const io = new RunIO(workspaceDir, runId);
      const inputPath = io.writeInput(systemPrompt, prompt);
      this.repo.setAgentRunPaths(requirementId, runId, {
        inputPath,
        eventsPath: io.eventsPath,
      });
      return io;
    } catch (e) {
      this.repo.audit(
        requirementId,
        "system",
        "agent_run.io_error",
        "agent_run",
        runId,
        (e as Error).message,
      );
      return null;
    }
  }

  private appendRunEvent(
    io: RunIO | null,
    requirementId: string,
    runId: string,
    source: "adapter" | "engine",
    event: unknown,
  ): void {
    if (!io) return;
    try {
      io.appendEvent(source, event);
    } catch (e) {
      this.repo.audit(
        requirementId,
        "system",
        "agent_run.io_error",
        "agent_run",
        runId,
        (e as Error).message,
      );
    }
  }

  private finishRunIO(
    io: RunIO | null,
    requirementId: string,
    runId: string,
    status: "succeeded" | "failed" | "aborted",
    content: string,
  ): void {
    if (!io) return;
    try {
      const outputPath = io.writeOutput(status, content);
      this.repo.setAgentRunPaths(requirementId, runId, { outputPath });
    } catch (e) {
      this.repo.audit(
        requirementId,
        "system",
        "agent_run.io_error",
        "agent_run",
        runId,
        (e as Error).message,
      );
    }
    this.appendRunEvent(io, requirementId, runId, "engine", {
      type: "run_done",
      runId,
      status,
    });
  }

  // ===== 阶段 3：实现 + 自测（intent 循环） =====

  private async *runImplementStage(
    requirementId: string,
    adapterKind: AgentAdapterKind,
  ): AsyncGenerator<EngineEvent, void> {
    const req = this.repo.getRequirement(requirementId);
    const latestAc = this.repo.getLatestArtifact(requirementId, "ac")?.content ?? "";

    let acNodes = this.repo.listGraphNodes(requirementId, "ac");
    if (!acNodes.length && latestAc) {
      for (const n of fallbackAcNodes(latestAc)) {
        acNodes.push(
          this.repo.addGraphNode({
            requirementId,
            type: n.type,
            title: n.title,
            body: n.body,
            status: n.status ?? "todo",
            stage: 1,
            evidence: n.evidence ?? [],
            dedupKey: nodeDedupKey(n),
          }),
        );
      }
    }

    if (this.config.implementMode === "single" || !acNodes.length) {
      const outcome = yield* this.runAgentInternal(
        requirementId,
        3,
        "implementer",
        adapterKind,
        { createArtifacts: true, extra: { ac: latestAc } },
      );
      if (outcome.aborted) {
        yield { type: "stage_done", stage: 3, summary: "实现已中止" };
        return;
      }
      yield* this.collectChangesetEvents(requirementId);
      yield {
        type: "stage_done",
        stage: 3,
        summary: outcome.ok ? "实现与自测完成（single）" : "实现失败，需人工处理",
      };
      return;
    }

    const intents: GraphNode[] = [];
    let index = 0;
    for (const ac of acNodes) {
      if (index++ >= 20) break;
      const intent = this.repo.addGraphNode({
        requirementId,
        type: "intent",
        title: `实现：${ac.title}`.slice(0, 120),
        body: ac.body,
        status: "todo",
        stage: 3,
        dedupKey: `intent::${ac.id}`,
      });
      this.repo.addGraphEdge(requirementId, intent.id, ac.id, "addresses");
      intents.push(intent);
    }

    let combined = "";
    let stageAborted = false;
    for (const intent of intents) {
      this.repo.setGraphNodeStatus(requirementId, intent.id, "doing");
      let done = false;
      for (let attempt = 1; attempt <= this.config.intentMaxAttempts; attempt++) {
        const outcome = yield* this.runAgentInternal(
          requirementId,
          3,
          "implementer",
          adapterKind,
          {
            createArtifacts: false,
            extra: { ac: latestAc, intent: intent.title },
          },
        );
        if (outcome.aborted) {
          stageAborted = true;
          break;
        }
        if (outcome.ok) {
          this.repo.setGraphNodeStatus(requirementId, intent.id, "done");
          const acId = this.repo
            .getGraph(requirementId)
            .edges.find((e) => e.from === intent.id && e.type === "addresses")?.to;
          if (acId) this.repo.setGraphNodeStatus(requirementId, acId, "implemented");
          combined += `\n\n---\n\n### ${intent.title}\n\n${outcome.content}`;
          done = true;
          break;
        }
        yield {
          type: "needs_approval",
          message: `intent 失败（第 ${attempt}/${this.config.intentMaxAttempts} 次）：${intent.title}`,
        };
      }
      if (stageAborted) break;
      if (!done) this.repo.setGraphNodeStatus(requirementId, intent.id, "failed");
    }

    if (stageAborted) {
      yield { type: "stage_done", stage: 3, summary: "intent 循环已中止" };
      return;
    }

    yield* this.collectChangesetEvents(requirementId);

    const finalIntents = this.repo.listGraphNodes(requirementId, "intent");
    const breakdown = [
      "# 任务拆解",
      "",
      ...finalIntents.map(
        (i) => `- [${i.status === "done" ? "x" : " "}] ${i.title}（${i.status}）`,
      ),
      "",
    ].join("\n");
    this.repo.createArtifact({
      requirementId,
      stage: 3,
      type: "task_breakdown",
      content: breakdown,
      producedBy: "agent",
    });

    const selfTest = combined.includes("## 自测报告")
      ? combined
      : `## 自测报告\n\n${combined || "（没有成功的 intent，需人工处理）"}`;
    this.repo.createArtifact({
      requirementId,
      stage: 3,
      type: "self_test_report",
      content: selfTest,
      producedBy: "agent",
    });

    yield {
      type: "stage_done",
      stage: 3,
      summary: `intent 循环完成：${finalIntents.filter((i) => i.status === "done").length}/${finalIntents.length} 已完成；变更集已采集`,
    };
  }

  // ===== 阶段 4：并行对抗 + 自动修复 =====

  private async *runReviewStage(
    requirementId: string,
    adapterKind: AgentAdapterKind,
  ): AsyncGenerator<EngineEvent, void> {
    const req = this.repo.getRequirement(requirementId);
    const def = getStageDef(4);
    const roles = def.reviewRoles ?? ["verifier", "reviewer", "dba"];
    let changeset = this.readChangesetText(requirementId);
    if (!changeset && req.repoDir) {
      const cs = yield* this.collectChangesetEvents(requirementId);
      changeset = cs ?? "";
    }
    const ac = this.repo.getLatestArtifact(requirementId, "ac")?.content ?? "";

    for (let round = 0; round <= this.config.fixRounds; round++) {
      const outcomes = yield* this.runParallel(
        requirementId,
        4,
        roles,
        adapterKind,
        { ac, changeset },
      );

      // 任一审查角色失败：写 role_error finding，其余角色照常
      for (const role of roles) {
        const o = outcomes.get(role);
        if (!o || !o.ok) {
          this.repo.addGraphNode({
            requirementId,
            type: "finding",
            title: `角色运行失败：${role}`,
            body: o?.content?.slice(0, 500) || "角色未返回结果",
            status: "role_error",
            severity: "中",
            stage: 4,
            dedupKey: `role_error::${role}::${round}`,
          });
        }
      }

      const findings = this.repo
        .listGraphNodes(requirementId, "finding")
        .filter((n) => !["fixed", "superseded", "accepted"].includes(n.status ?? ""));
      const highMid = findings.filter(
        (n) =>
          (n.severity === "高" || n.severity === "中") &&
          n.status !== "role_error",
      );

      const defectMd =
        findings.length === 0
          ? "| AC 编号 | 问题 | 严重程度 |\n|--------|------|----------|\n| 无 | 全部满足 | 无 |\n"
          : [
              "| AC 编号 | 问题 | 严重程度 | 证据 |",
              "|--------|------|----------|------|",
              ...findings.map((f) => {
                const ev = f.evidence
                  .map((e) => `${e.file ?? ""}${e.line ? `:${e.line}` : ""}`)
                  .join("<br>");
                return `| ${f.body?.slice(0, 40) ?? "-"} | ${f.title} | ${f.severity ?? "-"} | ${ev || "-"} |`;
              }),
            ].join("\n");
      this.repo.createArtifact({
        requirementId,
        stage: 4,
        type: "defect_list",
        content: defectMd,
        producedBy: "agent",
      });

      const reviewContent = ["verifier", "reviewer", "dba"]
        .map((r) => {
          const o = outcomes.get(r);
          return o ? `## ${r}\n\n${o.content}` : "";
        })
        .filter(Boolean)
        .join("\n\n");
      this.repo.createArtifact({
        requirementId,
        stage: 4,
        type: "review_list",
        content: reviewContent || "无",
        producedBy: "agent",
      });

      if (highMid.length && round < this.config.fixRounds) {
        yield {
          type: "needs_approval",
          message: `发现 ${highMid.length} 条中/高危问题，自动让实现角色修复（第 ${round + 1}/${this.config.fixRounds} 轮）`,
        };
        const fixText = highMid
          .map(
            (f) =>
              `- [${f.severity}] ${f.title}${f.evidence.length ? ` @ ${f.evidence.map((e) => e.file).join(", ")}` : ""}`,
          )
          .join("\n");
        const fix = yield* this.runAgentInternal(
          requirementId,
          4,
          "implementer",
          adapterKind,
          {
            createArtifacts: false,
            extra: { findings: fixText, promptKey: "stage4_fix" },
          },
        );
        if (!fix.ok) break;
        for (const f of highMid) {
          this.repo.setGraphNodeStatus(requirementId, f.id, "fixed");
        }
        const after = yield* this.collectChangesetEvents(requirementId);
        if (after) changeset = after;
        continue;
      }

      if (highMid.length) {
        yield {
          type: "needs_approval",
          message: `已达到自动修复上限，仍有 ${highMid.length} 条中/高危问题，请人工裁决`,
        };
      }
      break;
    }

    yield {
      type: "stage_done",
      stage: 4,
      summary: "对抗验证完成：缺陷与 Review 清单已落盘",
    };
  }

  // ===== 并行执行（只读审查） =====

  private async *runParallel(
    requirementId: string,
    stage: number,
    roles: AgentRole[],
    adapterKind: AgentAdapterKind,
    extra: PromptExtra,
  ): AsyncGenerator<EngineEvent, Map<string, RunOutcome>> {
    const queue: EngineEvent[] = [];
    const outcomes = new Map<string, RunOutcome>();
    const pendingRoles = [...roles];
    let pending = roles.length;
    let wake: (() => void) | null = null;

    const notify = () => {
      const w = wake;
      wake = null;
      w?.();
    };

    const runOne = async (role: AgentRole) => {
      try {
        const gen = this.runAgentInternal(requirementId, stage, role, adapterKind, {
          createArtifacts: false,
          extra,
        });
        let step = await gen.next();
        while (!step.done) {
          queue.push(step.value);
          notify();
          step = await gen.next();
        }
        outcomes.set(role, step.value);
      } finally {
        pending--;
        notify();
      }
    };

    const concurrency = Math.max(
      1,
      Math.min(this.config.reviewConcurrency || roles.length, roles.length),
    );
    const failRemaining = () => {
      while (pendingRoles.length) {
        const role = pendingRoles.shift()!;
        outcomes.set(role, {
          ok: false,
          runId: "",
          content: "worker failed",
          artifactIds: [],
          aborted: false,
        });
        pending--;
      }
      notify();
    };
    const tasks = Array.from({ length: concurrency }, async () => {
      try {
        while (pendingRoles.length) {
          const role = pendingRoles.shift()!;
          await runOne(role);
        }
      } catch {
        // 任一 worker 抛错：把未启动角色结算为失败，避免等待循环永久挂起
        failRemaining();
      }
    });

    while (pending > 0 || queue.length) {
      if (queue.length) {
        yield queue.shift()!;
      } else {
        await new Promise<void>((r) => {
          wake = r;
        });
      }
    }
    await Promise.all(tasks);
    return outcomes;
  }

  // ===== 契约 → 图 =====

  private applyContractNodes(
    requirementId: string,
    stage: number,
    role: AgentRole,
    runId: string,
    contract: ResultContract,
  ): GraphNode[] {
    const allowed = allowedNodeTypes(role);
    const saved: GraphNode[] = [];
    for (const n of contract.nodes ?? []) {
      if (!allowed.includes(n.type)) {
        const err = this.repo.addGraphNode({
          requirementId,
          type: "parse_error",
          title: `角色 ${role} 提交了不允许的节点类型：${n.type}`,
          body: n.title,
          status: "open",
          stage,
          dedupKey: `parse_error::${role}::${n.type}::${n.title}`,
        });
        saved.push(err);
        continue;
      }
      const node = this.repo.addGraphNode({
        requirementId,
        type: n.type,
        title: n.title,
        body: n.body,
        status: n.status ?? defaultStatus(n.type),
        severity: normalizeSeverity(n.severity),
        stage,
        evidence: n.evidence ?? [],
        dedupKey: nodeDedupKey(n),
      });
      this.repo.addGraphEdge(requirementId, node.id, `run:${runId}`, "produced_by");
      if (n.type === "finding" && n.acId) {
        const acId = this.resolveAcId(requirementId, n.acId);
        if (acId) this.repo.addGraphEdge(requirementId, node.id, acId, "derived_from");
      }
      saved.push(node);
    }
    return saved;
  }

  private resolveAcId(requirementId: string, acId: string): string | null {
    const graph = this.repo.getGraph(requirementId);
    if (graph.nodes.some((n) => n.id === acId)) return acId;
    const needle = acId.toLowerCase();
    const found = graph.nodes.find(
      (n) => n.type === "ac" && n.title.toLowerCase().includes(needle),
    );
    return found?.id ?? null;
  }

  private artifactsFromResult(
    def: { artifacts: string[]; requiredAtCheckpoint?: string[] },
    result: AgentResult,
  ): { type: string; content: string }[] {
    const c = result.contract;
    if (c?.artifacts?.length) {
      const allowed = new Set(def.artifacts);
      const kept = c.artifacts.filter((a) => allowed.has(a.type));
      if (kept.length) return kept;
    }
    if (c?.artifact) {
      const fallbackType =
        def.requiredAtCheckpoint?.[0] ?? def.artifacts[0];
      const type =
        c.artifact.type && def.artifacts.includes(c.artifact.type)
          ? c.artifact.type
          : fallbackType;
      return [{ type, content: c.artifact.content }];
    }
    // 契约解析失败/无 contract：至少补齐卡点 required 产物，避免阶段永远卡在缺产物
    const required = def.requiredAtCheckpoint ?? [def.artifacts[0]];
    return required.map((type, i) => ({
      type,
      content:
        i === 0
          ? result.content
          : `（契约解析失败，未能自动提供 ${type}，请人工补充后确认）`,
    }));
  }

  // ===== 变更集 =====

  private async *collectChangesetEvents(
    requirementId: string,
  ): AsyncGenerator<EngineEvent, string | null> {
    const req = this.repo.getRequirement(requirementId);
    if (!req.repoDir) {
      this.repo.addGraphNode({
        requirementId,
        type: "fact",
        title: "未采集变更集",
        body: "未绑定代码库目录，跳过变更集采集。",
        stage: 3,
        dedupKey: "fact::changeset::none",
      });
      yield { type: "log", runId: "", role: "manager", content: "未绑定代码库，跳过变更集采集" };
      return null;
    }
    try {
      const cs = await collectChangeset(req.repoDir, this.config.changesetMaxBytes);
      const file = path.join(req.workspaceDir, "changeset.diff");
      writeFileSync(file, cs.diff, "utf8");
      const prev = this.repo
        .listGraphNodes(requirementId)
        .filter((n) => n.title === "本次变更集" && n.status !== "superseded")
        .pop();
      this.repo.addGraphNode({
        requirementId,
        type: "fact",
        title: "本次变更集",
        body: `${cs.stat}\n\n文件：\n${cs.files.map((f) => `- ${f}`).join("\n")}`,
        stage: 3,
        evidence: [{ file: "changeset.diff" }],
        supersedes: prev?.id,
        dedupKey: `fact::changeset::${Date.now()}`,
      });
      yield {
        type: "log",
        runId: "",
        role: "manager",
        content: `变更集已采集：${cs.files.length} 个文件，diff ${cs.truncated ? "已截断" : "完整"}`,
      };
      return `${cs.stat}\n\n${cs.diff}`;
    } catch (e) {
      this.repo.addGraphNode({
        requirementId,
        type: "fact",
        title: "变更集采集失败",
        body: (e as Error).message,
        stage: 3,
        dedupKey: `fact::changeset::error::${(e as Error).message}`,
      });
      yield { type: "error", message: `变更集采集失败：${(e as Error).message}` };
      return null;
    }
  }

  private readChangesetText(requirementId: string): string {
    const node = this.repo
      .listGraphNodes(requirementId)
      .filter((n) => n.title === "本次变更集" && n.status !== "superseded")
      .pop();
    const req = this.repo.getRequirement(requirementId);
    const file = path.join(req.workspaceDir, "changeset.diff");
    try {
      const diff = readFileSync(file, "utf8");
      return `${node?.body ?? ""}\n\n${diff}`.trim();
    } catch {
      return node?.body ?? "";
    }
  }

  // ===== Prompt =====

  private buildPrompt(
    req: Requirement,
    stage: number,
    role: AgentRole,
    extra: PromptExtra,
  ): string {
    const def = getStageDef(stage);
    const roleKey = `stage4_${role}`;
    const key =
      extra.promptKey ??
      (stage === 4 && this.repo.getTemplate(roleKey) ? roleKey : def.promptKey);
    const tpl =
      this.repo.getTemplate(key)?.body ??
      `阶段 ${stage}（${def.name}）· 角色 ${role}\n需求原文：{rawInput}\nAC：{ac}\n上下文：{context}\n变更集：{changeset}\n工作单元：{intent}`;

    const latest = (type: string) =>
      this.repo.getLatestArtifact(req.id, type)?.content ?? "";
    const isReviewRole = stage === 4 && role !== "implementer";
    const contextParts = [
      ["需求理解", latest("requirement_understanding")],
      ["影响面", latest("impact_analysis")],
      // 独立验收/Review/DBA 不看实现过程（自测报告），只看 AC + 变更集
      ...(isReviewRole
        ? []
        : ([["自测报告", latest("self_test_report")]] as [string, string][])),
    ].filter(([, v]) => v) as [string, string][];
    const hints = this.repo
      .listGraphNodes(req.id, "hint")
      .filter((n) => n.status !== "superseded")
      .slice(-5);
    if (hints.length) {
      contextParts.push([
        "用户提示 / 卡点意见",
        hints
          .map((h) => `- ${h.title}${h.body ? `：${h.body}` : ""}`)
          .join("\n"),
      ]);
    }
    const context = contextParts
      .map(([k, v]) => `## ${k}\n\n${truncate(v, 8000)}`)
      .join("\n\n");

    const vars: Record<string, string> = {
      rawInput: req.rawInput,
      context,
      ac: extra.ac ?? latest("ac"),
      changeset: truncate(
        extra.changeset ?? this.readChangesetText(req.id),
        200 * 1024,
      ),
      repoDir: req.repoDir ?? "",
      intent: extra.intent ?? "",
      findings: extra.findings ?? "",
    };
    let rendered = tpl.replace(
      /\{(\w+)\}/g,
      (_, k: string) => vars[k] ?? `{${k}}`,
    );
    // 模板没有显式占位时，补上上下文/AC/变更集，保证卡点意见与证据能到达角色
    const appended: string[] = [];
    if (!tpl.includes("{context}") && context) {
      appended.push(`## 上下文\n\n${context}`);
    }
    if (!tpl.includes("{ac}") && vars.ac) {
      appended.push(`## 当前 AC\n\n${vars.ac}`);
    }
    if (!tpl.includes("{changeset}") && vars.changeset) {
      appended.push(`## 本次变更集\n\n${vars.changeset}`);
    }
    if (appended.length) rendered += `\n\n${appended.join("\n\n")}`;
    return `【阶段 ${stage} · ${def.name} · 角色 ${role}】\n\n${rendered}`;
  }

  // ===== 适配器 =====

  private makeAdapter(kind: AgentAdapterKind): AgentAdapter {
    if (kind === "claude-cli") {
      return new ClaudeCliAdapter(this.config.ccBin);
    }
    if (kind === "api") {
      throw new DevflowError("API 适配器尚未实现", 400, "ADAPTER_NOT_IMPLEMENTED");
    }
    return new MockAdapter();
  }
}

// ===== 工具 =====

function allowedNodeTypes(role: AgentRole): string[] {
  if (role === "product") return ["ac", "decision", "hint"];
  if (role === "implementer") return ["fact", "decision", "intent"];
  if (role === "verifier" || role === "reviewer" || role === "dba")
    return ["finding"];
  return ["fact", "decision", "hint"];
}

function defaultStatus(type: string): string {
  if (type === "finding") return "open";
  if (type === "intent") return "todo";
  if (type === "ac") return "todo";
  return "open";
}

function normalizeSeverity(s?: string): string | undefined {
  if (!s) return undefined;
  const v = s.toLowerCase();
  if (["高", "high", "critical"].includes(v)) return "高";
  if (["中", "medium", "major"].includes(v)) return "中";
  if (["低", "low", "minor"].includes(v)) return "低";
  return s;
}

function truncate(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n) + "\n\n[已截断]";
}
