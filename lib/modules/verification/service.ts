// lib/modules/verification/service.ts
// 验证作业编排：校验 → 建作业 → 注册中止 → LocalRunner 流式执行 → 落盘日志 → 更新状态/证据 → 发布事件。
import { eventBus } from "../../adapters/sse/eventBus";
import { resolveDbPath, resolveWorkspaceRoot } from "../../devflow/config";
import { Repository } from "../../devflow/repo";
import { abortRun, registerRun, unregisterRun } from "../../devflow/runRegistry";
import { getDevflowConfig, getRepository } from "../../devflow/runtime";
import { RUN_EVENT_MAX_BYTES } from "../../devflow/runIO";
import { DevflowError } from "../../devflow/types";
import {
  Clock,
  EventBusPort,
  JobEvidence,
  RunnerPort,
  RunnerResult,
  RunnerStatus,
  SystemClock,
  VerificationCommand,
  VerificationJob,
  VerificationStore,
} from "../../core/ports";
import { LocalRunner, assertAllowedBin, resolveCommandCwd } from "../execution/localRunner";
import { VerificationLog, readVerificationLog } from "../execution/verificationLog";
import { SqliteVerificationStore } from "./store";

export type VerificationStreamEvent =
  | { type: "job_started"; jobId: string; commandKey: string; commandLabel: string; stage: number }
  | { type: "log"; stream: "stdout" | "stderr" | "system"; text: string }
  | { type: "job_done"; jobId: string; status: RunnerStatus; exitCode: number | null; durationMs: number; passed: boolean }
  | { type: "error"; message: string };

export function jobSummary(j: VerificationJob) {
  return {
    id: j.id,
    stage: j.stage,
    commandKey: j.commandKey,
    commandLabel: j.commandLabel,
    status: j.status,
    exitCode: j.exitCode,
    expectedExitCode: j.expectedExitCode,
    startedAt: j.startedAt,
    endedAt: j.endedAt,
    triggeredBy: j.triggeredBy,
    gateKey: j.gateKey,
  };
}

export interface VerificationServiceDeps {
  repo: Repository;
  store: VerificationStore;
  runner: RunnerPort;
  bus: EventBusPort;
  clock: Clock;
}

export class VerificationService {
  constructor(private readonly deps: VerificationServiceDeps) {}

  listCommands(): VerificationCommand[] {
    return this.deps.store.listCommands("default").filter((c) => c.enabled);
  }

  listCommandsAll(): VerificationCommand[] {
    return this.deps.store.listCommands("default");
  }

  upsertCommands(cmds: VerificationCommand[]): void {
    this.deps.store.upsertCommands("default", cmds);
  }

  replaceCommands(cmds: VerificationCommand[]): void {
    this.deps.store.replaceCommands("default", cmds);
  }

  listJobs(requirementId: string, stage?: number): VerificationJob[] {
    this.deps.repo.getRequirement(requirementId);
    return this.deps.store.listJobs(requirementId, stage);
  }

  getJob(requirementId: string, jobId: string): VerificationJob {
    this.deps.repo.getRequirement(requirementId);
    return this.deps.store.getJob(requirementId, jobId);
  }

  readLog(requirementId: string, jobId: string, offset = 0, limit = 500) {
    const req = this.deps.repo.getRequirement(requirementId);
    const job = this.deps.store.getJob(requirementId, jobId);
    return readVerificationLog(req.workspaceDir, job.logPath, offset, limit);
  }

  cancel(requirementId: string, jobId: string): { cancelled: true; jobId: string } {
    this.deps.repo.getRequirement(requirementId);
    const job = this.deps.store.getJob(requirementId, jobId);
    if (job.status !== "running" && job.status !== "queued") {
      throw new DevflowError("作业不在运行中", 409, "JOB_NOT_RUNNING");
    }
    const aborted = abortRun(jobId);
    if (job.status === "queued" || !aborted) {
      this.deps.store.setJobStatus(requirementId, jobId, {
        status: "cancelled",
        endedAt: this.deps.clock.nowIso(),
        error: "已取消",
      });
    }
    return { cancelled: true, jobId };
  }

  async *start(
    requirementId: string,
    stage: number,
    commandKey: string,
  ): AsyncGenerator<VerificationStreamEvent, void> {
    const { repo, store, runner, bus, clock } = this.deps;

    const req = repo.getRequirement(requirementId); // 404 REQUIREMENT_NOT_FOUND
    if (stage !== 5 && stage !== 6) {
      throw new DevflowError("验证只支持阶段 5（门禁）与阶段 6（人工验证）", 400, "INVALID_STAGE");
    }
    const state = repo.getStage(requirementId, stage);
    if (!["in_progress", "awaiting_checkpoint", "blocked"].includes(state.status)) {
      throw new DevflowError(`阶段 ${stage} 当前状态 ${state.status}，不能验证`, 409, "STAGE_DONE");
    }
    if (!req.repoDir) {
      throw new DevflowError("请先在需求详情绑定代码库目录", 409, "REPO_NOT_BOUND");
    }
    const cmd = store.getCommand("default", commandKey);
    if (!cmd || !cmd.enabled) {
      throw new DevflowError("验证命令不存在或已停用", 404, "COMMAND_NOT_FOUND");
    }
    assertAllowedBin(cmd.argv[0]); // 400 BIN_NOT_ALLOWED
    const cwd = resolveCommandCwd(req.repoDir, cmd.cwd); // 409 REPO_NOT_BOUND / CWD_OUTSIDE_REPO

    const active = store.listJobs(requirementId).filter(
      (j) => j.status === "running" || j.status === "queued",
    );
    if (active.length) {
      throw new DevflowError("该需求已有验证作业运行中", 409, "JOB_ALREADY_RUNNING");
    }

    const job = store.createJob({
      requirementId,
      projectKey: "default",
      stage,
      commandKey: cmd.key,
      commandLabel: cmd.label,
      commandArgv: cmd.argv,
      cwd,
      expectedExitCode: cmd.expectedExitCode,
      timeoutMs: cmd.timeoutMs,
      gateKey: cmd.gateKey,
      triggeredBy: "human",
    });

    yield { type: "job_started", jobId: job.id, commandKey: cmd.key, commandLabel: cmd.label, stage };
    bus.publish({ type: "verification.job_started", requirementId, jobId: job.id, commandKey: cmd.key, stage });

    const startMs = Date.now();
    let result: RunnerResult;
    let errorMessage: string | undefined;
    let truncatedReported = false;
    let log: VerificationLog | undefined;
    let registered = false;
    try {
      const controller = registerRun(job.id);
      registered = true;
      const startedAt = clock.nowIso();
      log = new VerificationLog(req.workspaceDir, job.id);
      store.setJobStatus(requirementId, job.id, { status: "running", startedAt, logPath: log.relPath });

      const gen = runner.run({
        commandKey: cmd.key,
        argv: cmd.argv,
        cwd,
        envAllowlist: cmd.envAllowlist,
        timeoutMs: cmd.timeoutMs,
        expectedExitCode: cmd.expectedExitCode,
        signal: controller.signal,
      });
      let step = await gen.next();
      while (!step.done) {
        const ev = step.value;
        if (ev.type === "log") {
          const wrote = log.append(ev.stream, ev.text);
          if (wrote === "truncated" && !truncatedReported) {
            truncatedReported = true;
            yield { type: "log", stream: "system", text: `[日志已截断: ${RUN_EVENT_MAX_BYTES} bytes]` };
            bus.publish({ type: "verification.log", requirementId, jobId: job.id, stream: "system", text: `[日志已截断: ${RUN_EVENT_MAX_BYTES} bytes]` });
          }
          yield { type: "log", stream: ev.stream, text: ev.text };
          bus.publish({ type: "verification.log", requirementId, jobId: job.id, stream: ev.stream, text: ev.text });
        } else if (ev.type === "truncated" && !truncatedReported) {
          truncatedReported = true;
          yield { type: "log", stream: "system", text: `[日志已截断: ${RUN_EVENT_MAX_BYTES} bytes]` };
        }
        step = await gen.next();
      }
      result = step.value;
    } catch (e) {
      result = { status: "failed", exitCode: null, durationMs: Date.now() - startMs };
      errorMessage = (e as Error).message;
      yield { type: "error", message: errorMessage };
      bus.publish({ type: "verification.error", requirementId, jobId: job.id, message: errorMessage });
    } finally {
      if (registered) unregisterRun(job.id);
    }

    const endedAt = clock.nowIso();
    const evidence: JobEvidence = {
      commandKey: cmd.key,
      status: result.status,
      exitCode: result.exitCode,
      expectedExitCode: cmd.expectedExitCode,
      durationMs: result.durationMs,
      gateKey: cmd.gateKey,
      logPath: log?.relPath ?? `verifications/${job.id}/log.txt`,
      passed: result.status === "succeeded",
    };
    const finalError =
      errorMessage ??
      (result.status === "failed"
        ? `退出码 ${result.exitCode} 与预期 ${cmd.expectedExitCode} 不符`
        : result.status === "timed_out"
          ? `超时（${cmd.timeoutMs}ms）`
          : result.status === "cancelled"
            ? "已取消"
            : undefined);
    store.setJobStatus(requirementId, job.id, {
      status: result.status,
      endedAt,
      exitCode: result.exitCode,
      error: finalError,
    });
    store.setJobEvidence(requirementId, job.id, evidence);

    yield {
      type: "job_done",
      jobId: job.id,
      status: result.status,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      passed: evidence.passed,
    };
    bus.publish({
      type: "verification.job_done",
      requirementId,
      jobId: job.id,
      status: result.status,
      exitCode: result.exitCode,
      passed: evidence.passed,
    });
  }
}

// ===== 组装（composition root）：进程内单例，随数据库/工作区路径失效重建 =====

let svc: VerificationService | null = null;
let svcKey = "";

/** 清空进程内单例缓存；由 runtime.resetRuntime() 在关闭数据库前调用，避免拿到已关闭连接的陈旧服务。 */
export function resetVerificationService(): void {
  svc = null;
  svcKey = "";
}

export async function getVerificationService(): Promise<VerificationService> {
  const cfg = await getDevflowConfig();
  const key = `${resolveDbPath(cfg)}|${resolveWorkspaceRoot(cfg)}`;
  if (!svc || key !== svcKey) {
    const repo = await getRepository();
    svc = new VerificationService({
      repo,
      store: new SqliteVerificationStore(repo.database),
      runner: new LocalRunner(),
      bus: eventBus,
      clock: SystemClock,
    });
    svcKey = key;
  }
  return svc;
}
