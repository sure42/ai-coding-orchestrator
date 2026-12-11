// 核心自测（TDD）：九阶段状态机 / 产物版本 / 契约 / 图 / 变更集 / 双写。
// 运行：pnpm exec tsx --test scripts/test-devflow.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  readdirSync,
  truncateSync,
  writeFileSync,
  mkdirSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";

import { STAGES } from "../lib/devflow/stages";
import { createRepository } from "../lib/devflow/repo";
import { parseContract } from "../lib/devflow/contract";
import { collectChangeset } from "../lib/devflow/changeset";
import { withRequirementLock } from "../lib/devflow/lock";
import { DevflowEngine } from "../lib/devflow/engine";
import { DevflowConfig } from "../lib/devflow/config";
import {
  abortRun,
  registerRun,
  unregisterRun,
} from "../lib/devflow/runRegistry";
import { RunIO, readRunIO, readRunEvents, RUN_EVENT_MAX_BYTES } from "../lib/devflow/runIO";
import { eventBus } from "../lib/adapters/sse/eventBus";
import { migrateVerification, recoverStaleVerificationJobs, VERIFICATION_SCHEMA_SQL } from "../lib/modules/verification/schema";
import { SqliteVerificationStore } from "../lib/modules/verification/store";
import type { JobEvidence } from "../lib/core/ports";
import { SystemClock } from "../lib/core/ports";
import { getAuthMode, resetAuthMode, LOCAL_USER, TeamRole, AuthUser } from "../lib/modules/identity/config";
import { IDENTITY_SCHEMA_SQL, migrateIdentity, bootstrapIdentity } from "../lib/modules/identity/schema";
import { hashPassword, verifyPassword } from "../lib/modules/identity/crypto";
import { createSession, hashToken, serializeCookie, clearCookie, isSessionExpired, shouldSlideSession, generateApiToken, hashApiToken } from "../lib/modules/identity/session";
import { SqliteIdentityStore } from "../lib/modules/identity/store";
import type { MemberRecord } from "../lib/modules/identity/store";
import {
  getAuthUser, assertRole, assertRequirementAccess, assertMemberRoleChange, assertMemberRemoval,
  resolveUserFromToken, register, login, resolveUserFromApiToken,
  createApiToken, listApiTokens, revokeApiToken, resetMemberPassword, removeMemberAs,
} from "../lib/modules/identity/auth";
import type { Requirement } from "../lib/devflow/types";
import { LocalRunner, assertAllowedBin, resolveCommandCwd } from "../lib/modules/execution/localRunner";
import { VerificationLog, readVerificationLog } from "../lib/modules/execution/verificationLog";
import { VerificationService, getVerificationService } from "../lib/modules/verification/service";
import { resetRuntime } from "../lib/devflow/runtime";
import { migrateOps, OPS_SCHEMA_SQL } from "../lib/modules/ops/schema";
import { HttpServerChecker, parseBaseUrl, resolveHealthUrl } from "../lib/modules/ops/checker";
import { SqliteOpsStore } from "../lib/modules/ops/store";
import { countConsecutiveFails, evaluateAlerts } from "../lib/modules/ops/alerts";
import { createServer as createHttpServer } from "node:http";
import type { CheckResult, Server, ServerChecker } from "../lib/core/ports";
import { OpsScheduler, getOpsScheduler, resetOpsScheduler, SchedulerPort } from "../lib/modules/ops/scheduler";
import { OpsService, getOpsService, resetOpsService, actorName, parseStatsWindow } from "../lib/modules/ops/service";
import { hmacSha256, validateWebhookUrl } from "../lib/modules/ops/webhooks";

function tempEnv() {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-test-"));
  const dbPath = path.join(root, "devflow.db");
  const workspaceRoot = path.join(root, "workspace");
  const repo = createRepository({ dbPath, workspaceRoot });
  return {
    root,
    repo,
    close() {
      repo.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

class FakeChecker implements ServerChecker {
  calls = 0;
  pending: { resolve: (r: CheckResult) => void }[] = [];
  check(): Promise<CheckResult> {
    this.calls += 1;
    const d = deferred<CheckResult>();
    this.pending.push(d);
    return d.promise;
  }
}

/** 按顺序返回预设结果；耗尽后回退 up。 */
class ScriptedChecker implements ServerChecker {
  constructor(private readonly results: CheckResult[]) {}
  async check(_s: Server): Promise<CheckResult> {
    return this.results.shift() ?? { status: "up", httpStatus: 200, latencyMs: 1 };
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor 超时");
    await new Promise((r) => setTimeout(r, 20));
  }
}

function startWebhookReceiver() {
  const received: { body: string; headers: Record<string, string | string[] | undefined>; payload: any }[] = [];
  const http = createHttpServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      try {
        received.push({ body, headers: { ...req.headers }, payload: JSON.parse(body) });
      } catch {
        received.push({ body, headers: { ...req.headers }, payload: null });
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
    });
  });
  return {
    received,
    listen: () => new Promise<void>((r) => http.listen(0, "127.0.0.1", r)),
    port: () => (http.address() as { port: number }).port,
    close: () => new Promise<void>((r) => http.close(() => r())),
  };
}

/** 测试辅助：按顺序跳过到目标阶段并进入 */
function advanceTo(repo: any, id: string, stage: number) {
  for (let s = 0; s < stage; s++) {
    repo.enterStage(id, s);
    repo.skipStage(id, s, `测试跳过阶段${s}`);
  }
  repo.enterStage(id, stage);
}

test("九阶段定义完整：0-8，名称与产物齐备", () => {
  assert.equal(STAGES.length, 9);
  assert.deepEqual(
    STAGES.map((s) => s.stage),
    [0, 1, 2, 3, 4, 5, 6, 7, 8],
  );
  for (const s of STAGES) {
    assert.ok(s.name.length > 0);
    assert.ok(s.artifacts.length > 0);
  }
});

test("新建需求：初始化 9 个阶段并建立 workspace", () => {
  const env = tempEnv();
  try {
    const req = env.repo.createRequirement({
      title: "登录失败锁定",
      rawInput: "登录失败 3 次锁定 5 分钟",
    });
    assert.ok(req.id);
    assert.equal(req.currentStage, 0);
    const stages = env.repo.getStages(req.id);
    assert.equal(stages.length, 9);
    assert.equal(stages[0].status, "not_started");
    assert.ok(req.workspaceDir.startsWith(env.root));
    const md = readFileSync(path.join(req.workspaceDir, "需求记录.md"), "utf8");
    assert.match(md, /需求理解/);
  } finally {
    env.close();
  }
});

test("不能跳阶段：上一阶段未通过时进入下一阶段返回 409", () => {
  const env = tempEnv();
  try {
    const req = env.repo.createRequirement({ title: "跳阶段", rawInput: "x" });
    assert.throws(
      () => env.repo.enterStage(req.id, 1),
      (e: any) => e.status === 409,
    );
  } finally {
    env.close();
  }
});

test("卡点确认：阶段 0 有需求理解产物才能通过，通过后可进入阶段 1", () => {
  const env = tempEnv();
  try {
    const req = env.repo.createRequirement({ title: "卡点", rawInput: "x" });
    env.repo.enterStage(req.id, 0);
    assert.throws(
      () => env.repo.checkpoint(req.id, 0, { decision: "approved" }),
      (e: any) => e.status === 409,
    );
    env.repo.createArtifact({
      requirementId: req.id,
      stage: 0,
      type: "requirement_understanding",
      content: "## 业务场景\n...",
    });
    const cp = env.repo.checkpoint(req.id, 0, {
      decision: "approved",
      note: "理解正确",
    });
    assert.equal(cp.decision, "approved");
    assert.equal(env.repo.getStage(req.id, 0).status, "approved");
    const s1 = env.repo.enterStage(req.id, 1);
    assert.equal(s1.status, "in_progress");
  } finally {
    env.close();
  }
});

test("跳过阶段必须写理由，写理由后留审计", () => {
  const env = tempEnv();
  try {
    const req = env.repo.createRequirement({ title: "跳过", rawInput: "x" });
    assert.throws(
      () => env.repo.skipStage(req.id, 0, ""),
      (e: any) => e.status === 400,
    );
    env.repo.skipStage(req.id, 0, "无遗留系统，不需要");
    const s0 = env.repo.getStage(req.id, 0);
    assert.equal(s0.status, "skipped");
    assert.equal(s0.reason, "无遗留系统，不需要");
    const audit = env.repo.listAudit(req.id).find((a) => a.action === "stage.skip");
    assert.ok(audit);
  } finally {
    env.close();
  }
});

test("产物版本：确认后不可改，新版本自动 supersede 旧版", () => {
  const env = tempEnv();
  try {
    const req = env.repo.createRequirement({ title: "版本", rawInput: "x" });
    advanceTo(env.repo, req.id, 1);
    const v1 = env.repo.createArtifact({
      requirementId: req.id,
      stage: 1,
      type: "ac",
      content: "AC v1",
    });
    assert.equal(v1.version, 1);
    env.repo.confirmArtifact(req.id, v1.id);
    assert.throws(
      () => env.repo.updateArtifactContent(req.id, v1.id, "改已确认"),
      (e: any) => e.status === 409,
    );
    env.repo.enterStage(req.id, 2);
    const v2 = env.repo.createArtifact({
      requirementId: req.id,
      stage: 2,
      type: "ac",
      content: "AC v2",
    });
    assert.equal(v2.version, 2);
    assert.equal(env.repo.getArtifact(req.id, v1.id)!.status, "superseded");
    const latest = env.repo.getLatestArtifact(req.id, "ac");
    assert.equal(latest!.id, v2.id);
  } finally {
    env.close();
  }
});

test("门禁卡点：三项未全绿不能通过", () => {
  const env = tempEnv();
  try {
    const req = env.repo.createRequirement({ title: "门禁", rawInput: "x" });
    // 先把 0-4 走完（跳过，留理由），进入 5
    for (let s = 0; s <= 4; s++) {
      env.repo.enterStage(req.id, s);
      env.repo.skipStage(req.id, s, `阶段${s}测试跳过`);
    }
    env.repo.enterStage(req.id, 5);
    env.repo.createArtifact({
      requirementId: req.id,
      stage: 5,
      type: "gate_results",
      content: "AC 绿 / 冒烟绿 / 回归红",
    });
    assert.throws(
      () =>
        env.repo.checkpoint(req.id, 5, {
          decision: "approved",
          gate: { ac: true, smoke: true, regression: false },
        }),
      (e: any) => e.status === 409,
    );
    const cp = env.repo.checkpoint(req.id, 5, {
      decision: "approved",
      gate: { ac: true, smoke: true, regression: true, regressionFinalCode: true },
    });
    assert.equal(cp.decision, "approved");
  } finally {
    env.close();
  }
});

test("阶段 2 卡点必须同时有 AC 与影响面清单", () => {
  const env = tempEnv();
  try {
    const req = env.repo.createRequirement({ title: "阶段2", rawInput: "x" });
    env.repo.enterStage(req.id, 0);
    env.repo.skipStage(req.id, 0, "测试跳过");
    env.repo.enterStage(req.id, 1);
    env.repo.skipStage(req.id, 1, "测试跳过");
    env.repo.enterStage(req.id, 2);
    env.repo.createArtifact({
      requirementId: req.id,
      stage: 2,
      type: "ac",
      content: "AC",
    });
    assert.throws(
      () => env.repo.checkpoint(req.id, 2, { decision: "approved" }),
      (e: any) => e.status === 409,
    );
    env.repo.createArtifact({
      requirementId: req.id,
      stage: 2,
      type: "impact_analysis",
      content: "影响面",
    });
    const cp = env.repo.checkpoint(req.id, 2, { decision: "approved" });
    assert.equal(cp.decision, "approved");
  } finally {
    env.close();
  }
});

test("卡点打回意见落为 hint 节点并进入下一次 prompt", () => {
  const env = tempEnv();
  const config: DevflowConfig = {
    adapter: "mock",
    implementMode: "single",
    intentMaxAttempts: 1,
    reviewConcurrency: 3,
    fixRounds: 0,
    changesetMaxBytes: 200 * 1024,
    ccBin: "claude",
    dbPath: "unused",
    workspaceRoot: "unused",
  };
  try {
    const req = env.repo.createRequirement({ title: "打回意见", rawInput: "x" });
    env.repo.enterStage(req.id, 0);
    env.repo.createArtifact({
      requirementId: req.id,
      stage: 0,
      type: "requirement_understanding",
      content: "理解",
    });
    env.repo.checkpoint(req.id, 0, {
      decision: "changes_requested",
      note: "场景漏了省分管理员",
    });
    const hints = env.repo.listGraphNodes(req.id, "hint");
    assert.ok(hints.some((h) => h.body?.includes("省分管理员")));
    const engine = new DevflowEngine(env.repo, config);
    assert.match(engine.previewPrompt(req.id, 0), /省分管理员/);
  } finally {
    env.close();
  }
});

test("阶段 6/7/8 卡点门禁字段缺一不可", () => {
  const env = tempEnv();
  try {
    const req = env.repo.createRequirement({ title: "后段门禁", rawInput: "x" });
    for (let s = 0; s <= 4; s++) {
      env.repo.enterStage(req.id, s);
      env.repo.skipStage(req.id, s, `阶段${s}测试跳过`);
    }
    env.repo.enterStage(req.id, 5);
    env.repo.createArtifact({
      requirementId: req.id,
      stage: 5,
      type: "gate_results",
      content: "全绿",
    });
    env.repo.checkpoint(req.id, 5, {
      decision: "approved",
      gate: { ac: true, smoke: true, regression: true, regressionFinalCode: true },
    });

    env.repo.enterStage(req.id, 6);
    const checklist = env.repo.createArtifact({
      requirementId: req.id,
      stage: 6,
      type: "manual_test_checklist",
      content: "[ ] 步骤",
    });
    assert.throws(
      () => env.repo.checkpoint(req.id, 6, { decision: "approved" }),
      (e: any) => e.status === 409,
    );
    assert.throws(
      () =>
        env.repo.checkpoint(req.id, 6, {
          decision: "approved",
          gate: { manualTestAllChecked: true, noUnhandledItems: true },
        }),
      (e: any) => e.status === 409,
    );
    env.repo.updateArtifactContent(req.id, checklist.id, "[x] 步骤");
    env.repo.checkpoint(req.id, 6, {
      decision: "approved",
      gate: { manualTestAllChecked: true, noUnhandledItems: true },
    });

    env.repo.enterStage(req.id, 7);
    env.repo.createArtifact({
      requirementId: req.id,
      stage: 7,
      type: "release_conclusion",
      content: "准出",
    });
    assert.throws(
      () => env.repo.checkpoint(req.id, 7, { decision: "approved" }),
      (e: any) => e.status === 409,
    );
    env.repo.checkpoint(req.id, 7, {
      decision: "approved",
      gate: { releaseApproved: true },
    });

    env.repo.enterStage(req.id, 8);
    env.repo.createArtifact({
      requirementId: req.id,
      stage: 8,
      type: "merge_check",
      content: "已合并",
    });
    env.repo.createArtifact({
      requirementId: req.id,
      stage: 8,
      type: "sql_compliance",
      content: "无 SQL",
    });
    assert.throws(
      () =>
        env.repo.checkpoint(req.id, 8, {
          decision: "approved",
          gate: { codeMerged: true, sqlCompliant: false },
        }),
      (e: any) => e.status === 409,
    );
    const cp = env.repo.checkpoint(req.id, 8, {
      decision: "approved",
      gate: { codeMerged: true, sqlCompliant: true },
    });
    assert.equal(cp.decision, "approved");
    assert.equal(env.repo.getRequirement(req.id).status, "completed");
  } finally {
    env.close();
  }
});

test("结构化契约：取最后一个 result 块；缺失/非法回退 parse_error", () => {
  const ok = parseContract(
    "前言\n```result\n{\"type\":\"implementer\",\"nodes\":[{\"type\":\"fact\",\"title\":\"AC1 已实现\",\"body\":\"x\",\"evidence\":[{\"file\":\"a.ts\",\"line\":2}]}]}\n```\n",
  );
  assert.equal(ok.contract?.type, "implementer");
  assert.equal(ok.contract?.nodes?.[0].type, "fact");

  const missing = parseContract("没有契约块");
  assert.equal(missing.contract, null);
  assert.ok(missing.error);

  const bad = parseContract("```result\n{broken\n```");
  assert.equal(bad.contract, null);
  assert.ok(bad.error);

  const missingFields = parseContract('```result\n{"type":"x"}\n```');
  assert.ok(missingFields.contract);
  assert.ok(missingFields.error);

  const invalidNode = parseContract(
    '```result\n{"type":"x","nodes":[{"type":"finding"}]}\n```',
  );
  assert.ok(invalidNode.error);
  assert.equal(invalidNode.contract?.nodes?.length, 0);
});

test("图谱：派生需求/阶段/产物/卡点/运行节点与边", () => {
  const env = tempEnv();
  try {
    const req = env.repo.createRequirement({ title: "图", rawInput: "x" });
    env.repo.enterStage(req.id, 0);
    env.repo.createArtifact({
      requirementId: req.id,
      stage: 0,
      type: "requirement_understanding",
      content: "理解",
    });
    const run = env.repo.createAgentRun({
      requirementId: req.id,
      stage: 0,
      role: "product",
      adapter: "mock",
    });
    env.repo.finishAgentRun(req.id, run.id, {
      status: "succeeded",
      outputArtifactIds: [],
    });
    const g = env.repo.getGraph(req.id);
    assert.ok(g.nodes.some((n) => n.type === "requirement"));
    assert.ok(g.nodes.some((n) => n.type === "stage" && n.stage === 0));
    assert.ok(g.nodes.some((n) => n.type === "artifact"));
    assert.ok(g.nodes.some((n) => n.type === "agent_run"));
    assert.ok(g.edges.some((e) => e.type === "CONTAINS"));
    assert.ok(g.edges.some((e) => e.type === "RUNS"));
  } finally {
    env.close();
  }
});

test("变更集：采集 git status/diff/stat 并截断", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-git-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["config", "user.email", "t@t"], { cwd: root });
    execFileSync("git", ["config", "user.name", "t"], { cwd: root });
    writeFileSync(path.join(root, "a.txt"), "hello\n");
    execFileSync("git", ["add", "."], { cwd: root });
    execFileSync("git", ["commit", "-qm", "init"], { cwd: root });
    writeFileSync(path.join(root, "a.txt"), "hello\nworld\n");
    writeFileSync(path.join(root, "new.txt"), "new\n");
    const cs = await collectChangeset(root, 1024 * 1024);
    assert.match(cs.status, /a\.txt/);
    assert.match(cs.status, /new\.txt/);
    assert.match(cs.diff, /world/);
    assert.match(cs.stat, /a\.txt/);
    assert.equal(cs.truncated, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("需求标题不能逃逸月份目录", () => {
  const env = tempEnv();
  try {
    for (const title of [".", "..", "../../outside"]) {
      const req = env.repo.createRequirement({ title, rawInput: "x" });
      const workspaceRoot = path.join(env.root, "workspace");
      assert.ok(
        req.workspaceDir.startsWith(workspaceRoot + path.sep),
        `${title} → ${req.workspaceDir}`,
      );
      assert.notEqual(path.dirname(req.workspaceDir), workspaceRoot);
    }
  } finally {
    env.close();
  }
});

test("产物类型白名单与路径安全", () => {
  const env = tempEnv();
  try {
    const req = env.repo.createRequirement({ title: "路径安全", rawInput: "x" });
    advanceTo(env.repo, req.id, 1);
    assert.throws(
      () =>
        env.repo.createArtifact({
          requirementId: req.id,
          stage: 1,
          type: "../../../evil",
          content: "x",
        }),
      (e: any) => e.status === 409,
    );
    const a = env.repo.createArtifact({
      requirementId: req.id,
      stage: 1,
      type: "ac",
      content: "x",
    });
    assert.ok(a.filePath);
    const artifactsDir = path.join(req.workspaceDir, "artifacts");
    assert.ok(a.filePath!.startsWith(artifactsDir + path.sep));
    assert.ok(!a.filePath!.includes(".."));
  } finally {
    env.close();
  }
});

test("变更集：空仓库（无 commit）不报错", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-git-empty-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: root });
    writeFileSync(path.join(root, "new.txt"), "new\n");
    const cs = await collectChangeset(root, 1024 * 1024);
    assert.match(cs.status, /new\.txt/);
    assert.equal(cs.truncated, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("双写：产物内容镜像到 artifacts 目录", () => {
  const env = tempEnv();
  try {
    const req = env.repo.createRequirement({ title: "双写", rawInput: "x" });
    advanceTo(env.repo, req.id, 1);
    const a = env.repo.createArtifact({
      requirementId: req.id,
      stage: 1,
      type: "ac",
      content: "AC 双写内容",
    });
    assert.ok(a.filePath);
    assert.equal(readFileSync(a.filePath!, "utf8"), "AC 双写内容");
    const md = readFileSync(path.join(req.workspaceDir, "需求记录.md"), "utf8");
    assert.match(md, /AC 双写内容/);
  } finally {
    env.close();
  }
});

test("Mock 全链路：0→8 阶段逐个推进并完成", async () => {
  const env = tempEnv();
  const config: DevflowConfig = {
    adapter: "mock",
    implementMode: "intent-loop",
    intentMaxAttempts: 2,
    reviewConcurrency: 3,
    fixRounds: 3,
    changesetMaxBytes: 200 * 1024,
    ccBin: "claude",
    dbPath: "unused",
    workspaceRoot: "unused",
  };
  try {
    const engine = new DevflowEngine(env.repo, config);
    const req = env.repo.createRequirement({
      title: "Mock 全链路",
      rawInput: "登录失败 3 次锁定 5 分钟",
    });
    const run = async (stage: number) => {
      for await (const _ev of engine.runStage(req.id, { stage })) {
        /* drain */
      }
    };

    env.repo.enterStage(req.id, 0);
    await run(0);
    assert.ok(env.repo.getLatestArtifact(req.id, "requirement_understanding"));
    assert.equal(env.repo.getStage(req.id, 0).status, "awaiting_checkpoint");
    env.repo.checkpoint(req.id, 0, { decision: "approved" });

    env.repo.enterStage(req.id, 1);
    await run(1);
    assert.ok(env.repo.getLatestArtifact(req.id, "ac"));
    assert.equal(env.repo.getStage(req.id, 1).status, "approved");

    env.repo.enterStage(req.id, 2);
    await run(2);
    assert.ok(env.repo.getLatestArtifact(req.id, "impact_analysis"));
    assert.ok(env.repo.getLatestArtifact(req.id, "ac"));
    env.repo.checkpoint(req.id, 2, { decision: "approved" });

    env.repo.enterStage(req.id, 3);
    await run(3);
    assert.ok(env.repo.getLatestArtifact(req.id, "self_test_report"));
    const breakdown = env.repo.getLatestArtifact(req.id, "task_breakdown");
    assert.ok(breakdown);
    assert.match(breakdown!.content, /\[x\]/);
    env.repo.checkpoint(req.id, 3, { decision: "approved" });

    env.repo.enterStage(req.id, 4);
    await run(4);
    assert.ok(env.repo.getLatestArtifact(req.id, "defect_list"));
    env.repo.checkpoint(req.id, 4, { decision: "approved" });

    env.repo.enterStage(req.id, 5);
    await run(5);
    env.repo.checkpoint(req.id, 5, {
      decision: "approved",
      gate: { ac: true, smoke: true, regression: true, regressionFinalCode: true },
    });

    env.repo.enterStage(req.id, 6);
    await run(6);
    const checklist = env.repo.getLatestArtifact(req.id, "manual_test_checklist")!;
    env.repo.updateArtifactContent(
      req.id,
      checklist.id,
      checklist.content.replace(/\[\s*\]/g, "[x]"),
    );
    env.repo.checkpoint(req.id, 6, {
      decision: "approved",
      gate: { manualTestAllChecked: true, noUnhandledItems: true },
    });

    env.repo.enterStage(req.id, 7);
    await run(7);
    env.repo.checkpoint(req.id, 7, {
      decision: "approved",
      gate: { releaseApproved: true },
    });

    env.repo.enterStage(req.id, 8);
    await run(8);
    env.repo.checkpoint(req.id, 8, {
      decision: "approved",
      gate: { codeMerged: true, sqlCompliant: true },
    });

    const done = env.repo.getRequirement(req.id);
    assert.equal(done.status, "completed");
    const graph = env.repo.getGraph(req.id);
    assert.ok(graph.nodes.some((n) => n.type === "ac"));
    assert.ok(graph.nodes.some((n) => n.type === "intent"));
    assert.ok(graph.nodes.some((n) => n.type === "fact"));
  } finally {
    env.close();
  }
});

test("运行中止注册表：abort 后 signal 触发，unregister 后不可再中止", () => {
  const controller = registerRun("run-test-1");
  assert.equal(controller.signal.aborted, false);
  assert.equal(abortRun("run-test-1"), true);
  assert.equal(controller.signal.aborted, true);
  unregisterRun("run-test-1");
  assert.equal(abortRun("run-test-1"), false);
});

test(
  "并行审查：worker 抛错不会永久挂起（并发 1）",
  { timeout: 5000 },
  async () => {
    const env = tempEnv();
    const config: DevflowConfig = {
      adapter: "mock",
      implementMode: "single",
      intentMaxAttempts: 1,
      reviewConcurrency: 1,
      fixRounds: 0,
      changesetMaxBytes: 200 * 1024,
      ccBin: "claude",
      dbPath: "unused",
      workspaceRoot: "unused",
    };
    try {
      const req = env.repo.createRequirement({ title: "并行失败", rawInput: "x" });
      for (let s = 0; s <= 3; s++) {
        env.repo.enterStage(req.id, s);
        env.repo.skipStage(req.id, s, `阶段${s}测试跳过`);
      }
      env.repo.enterStage(req.id, 4);

      const repo = env.repo as any;
      const orig = repo.createAgentRun.bind(repo);
      let calls = 0;
      repo.createAgentRun = (...args: any[]) => {
        if (calls++ === 0) throw new Error("boom");
        return orig(...args);
      };

      const engine = new DevflowEngine(env.repo, config);
      let events = 0;
      for await (const _ev of engine.runStage(req.id, { stage: 4 })) {
        events++;
      }
      assert.ok(events > 0);
      assert.equal(env.repo.getStage(req.id, 4).status, "awaiting_checkpoint");
      const roleErrors = env.repo
        .listGraphNodes(req.id, "finding")
        .filter((n) => n.status === "role_error");
      assert.ok(roleErrors.length >= 1);
    } finally {
      env.close();
    }
  },
);

test("图重建：备份扩展节点并从 AC 产物恢复 AC 节点", () => {
  const env = tempEnv();
  try {
    const req = env.repo.createRequirement({ title: "重建图", rawInput: "x" });
    advanceTo(env.repo, req.id, 1);
    env.repo.createArtifact({
      requirementId: req.id,
      stage: 1,
      type: "ac",
      content: "## 正常流程\n- AC1: 登录失败锁定\n## 边界\n- B1: 0 次\n",
    });
    env.repo.addGraphNode({
      requirementId: req.id,
      type: "hint",
      title: "临时提示",
      status: "open",
      stage: 0,
    });
    const graph = env.repo.rebuildGraph(req.id);
    assert.ok(graph.nodes.some((n) => n.type === "ac"));
    assert.ok(!graph.nodes.some((n) => n.title === "临时提示"));
    const files = readdirSync(req.workspaceDir);
    assert.ok(files.some((f) => f.startsWith("graph.backup-")));
  } finally {
    env.close();
  }
});

test("模板恢复默认：版本回到 v1", () => {
  const env = tempEnv();
  try {
    const t = env.repo.getTemplate("stage0_understanding")!;
    const v2 = env.repo.saveTemplate(t.key, t.body + "\n改过", t.name);
    assert.equal(v2.version, 2);
    const list = env.repo.resetTemplates();
    const reset = list.find((x) => x.key === t.key)!;
    assert.equal(reset.version, 1);
  } finally {
    env.close();
  }
});

test("单写者：同一需求并发任务串行执行", async () => {
  const order: string[] = [];
  const p1 = withRequirementLock("r1", async () => {
    order.push("a-start");
    await new Promise((r) => setTimeout(r, 20));
    order.push("a-end");
  });
  const p2 = withRequirementLock("r1", async () => {
    order.push("b-start");
    order.push("b-end");
  });
  await Promise.all([p1, p2]);
  assert.deepEqual(order, ["a-start", "a-end", "b-start", "b-end"]);
});

test("AgentRun I/O 路径列：旧库自动迁移且可读写", () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-runio-"));
  const dbPath = path.join(root, "old.db");
  const workspaceRoot = path.join(root, "workspace");

  // 先造一个没有 I/O 列的旧库
  const old = new DatabaseSync(dbPath);
  old.exec(`
    CREATE TABLE agent_runs (
      id TEXT PRIMARY KEY,
      requirement_id TEXT NOT NULL,
      stage INTEGER NOT NULL,
      role TEXT NOT NULL,
      adapter TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running',
      started_at TEXT NOT NULL,
      ended_at TEXT,
      input_summary TEXT NOT NULL DEFAULT '',
      output_artifact_ids TEXT NOT NULL DEFAULT '[]',
      session_id TEXT,
      session_created INTEGER NOT NULL DEFAULT 0,
      error TEXT
    );
  `);
  old.close();

  const repo = createRepository({ dbPath, workspaceRoot });
  try {
    const req = repo.createRequirement({ title: "运行回放", rawInput: "x" });
    const run = repo.createAgentRun({
      requirementId: req.id,
      stage: 0,
      role: "product",
      adapter: "mock",
      inputSummary: "prompt",
    });
    repo.setAgentRunPaths(req.id, run.id, {
      inputPath: "runs/r1/input.md",
      eventsPath: "runs/r1/events.jsonl",
      outputPath: "runs/r1/output.md",
    });
    const got = repo.getAgentRun(req.id, run.id);
    assert.equal(got.inputPath, "runs/r1/input.md");
    assert.equal(got.eventsPath, "runs/r1/events.jsonl");
    assert.equal(got.outputPath, "runs/r1/output.md");
  } finally {
    repo.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("RunIO：写入输入/事件/输出，读取区分 recorded/legacy/missing", () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-io-"));
  try {
    const io = new RunIO(root, "run-1");
    const inputPath = io.writeInput("系统提示", "用户 prompt");
    io.appendEvent("adapter", { type: "log", content: "第一行" });
    io.appendEvent("engine", { type: "run_done", status: "succeeded" });
    const outputPath = io.writeOutput("succeeded", "最终输出");

    const run = {
      id: "run-1",
      requirementId: "req-1",
      stage: 0,
      role: "product",
      adapter: "mock",
      status: "succeeded",
      startedAt: "",
      inputSummary: "",
      outputArtifactIds: [],
      sessionCreated: false,
      inputPath,
      eventsPath: io.eventsPath,
      outputPath,
    };

    const read = readRunIO(root, run as any);
    assert.equal(read.status, "recorded");
    assert.match(read.input!, /系统提示/);
    assert.match(read.input!, /用户 prompt/);
    assert.match(read.output!, /最终输出/);

    const page = readRunEvents(root, run as any, 0, 10);
    assert.equal(page.total, 2);
    assert.equal(page.events.length, 2);
    assert.equal(page.truncated, false);

    const legacy = readRunIO(root, { ...run, inputPath: undefined, eventsPath: undefined, outputPath: undefined } as any);
    assert.equal(legacy.status, "legacy");

    const missing = readRunIO(root, {
      ...run,
      inputPath: "runs/none/input.md",
      eventsPath: undefined,
      outputPath: undefined,
    } as any);
    assert.equal(missing.status, "missing");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("RunIO：坏行不阻断事件分页", () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-io2-"));
  try {
    const io = new RunIO(root, "run-2");
    io.appendEvent("adapter", { type: "log", content: "ok" });
    appendFileSync(path.join(root, "runs", "run-2", "events.jsonl"), "not-json\n");
    const run = {
      id: "run-2",
      inputPath: undefined,
      eventsPath: io.eventsPath,
      outputPath: undefined,
    };
    const page = readRunEvents(root, run as any, 0, 10);
    assert.equal(page.total, 2);
    assert.ok(page.events.some((e) => e.raw === "not-json"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("RunIO：超过 20MB 写入截断标记且只写一次", () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-cap-"));
  try {
    const file = path.join(root, "runs", "run-cap", "events.jsonl");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "");
    truncateSync(file, RUN_EVENT_MAX_BYTES);
    // 真实日志总以换行结尾；补上换行，保证截断标记独占一行
    appendFileSync(file, "\n");
    const io = new RunIO(root, "run-cap");
    io.appendEvent("adapter", { type: "log", content: "should-skip" });
    io.appendEvent("adapter", { type: "log", content: "still-skip" });
    const text = readFileSync(file, "utf8");
    const markerCount = (text.match(/"type":"truncated"/g) ?? []).length;
    assert.equal(markerCount, 1);
    assert.ok(!text.includes("should-skip"));
    assert.equal(readRunEvents(root, { eventsPath: io.eventsPath } as any, 0, 10).truncated, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Engine：Mock 运行落盘完整输入、事件流与输出", async () => {
  const env = tempEnv();
  const config: DevflowConfig = {
    adapter: "mock",
    implementMode: "single",
    intentMaxAttempts: 1,
    reviewConcurrency: 1,
    fixRounds: 0,
    changesetMaxBytes: 200 * 1024,
    ccBin: "claude",
    dbPath: "unused",
    workspaceRoot: "unused",
  };
  try {
    const engine = new DevflowEngine(env.repo, config);
    const req = env.repo.createRequirement({
      title: "运行回放落盘",
      rawInput: "登录失败 3 次锁定 5 分钟",
    });
    env.repo.enterStage(req.id, 0);
    for await (const _ev of engine.runStage(req.id, { stage: 0 })) {
      /* drain */
    }
    const run = env.repo.listAgentRuns(req.id)[0];
    assert.ok(run.inputPath);
    assert.ok(run.eventsPath);
    assert.ok(run.outputPath);

    const input = readFileSync(path.join(req.workspaceDir, run.inputPath!), "utf8");
    assert.match(input, /登录失败 3 次锁定 5 分钟/);
    assert.match(input, /# System prompt/);

    const rows = readFileSync(path.join(req.workspaceDir, run.eventsPath!), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.ok(rows.length >= 4);
    assert.equal(rows[0].event.type, "run_started");
    assert.equal(rows.at(-1)!.event.type, "run_done");
    assert.equal(rows.at(-1)!.event.status, "succeeded");
    assert.ok(rows.some((r) => r.source === "adapter"));
    assert.ok(rows.some((r) => r.event?.type === "artifact"));
    assert.ok(rows.every((r) => r.source === "adapter" || r.source === "engine"));

    const output = readFileSync(path.join(req.workspaceDir, run.outputPath!), "utf8");
    assert.ok(output.length > 0);
  } finally {
    env.close();
  }
});

test("EventBus 适配器：subscribe/publish 透传 devflow/events", () => {
  const received: any[] = [];
  const off = eventBus.subscribe("req-a", (e) => received.push(e));
  eventBus.publish({ type: "x", requirementId: "req-a", n: 1 });
  eventBus.publish({ type: "y", requirementId: "req-b" });
  off();
  eventBus.publish({ type: "z", requirementId: "req-a" });
  assert.equal(received.length, 1);
  assert.equal(received[0].n, 1);
});

test("验证 schema：迁移建表 + 默认种子 + 幂等 + 遗留作业恢复", () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-vschema-"));
  try {
    const dbPath = path.join(root, "v.db");
    const db = new DatabaseSync(dbPath);
    // 该测试只建 verification_* 表（不建 requirements），node:sqlite 默认开启外键，
    // 关闭外键避免插入遗留作业时校验不存在的 requirements 表。
    db.exec("PRAGMA foreign_keys = OFF;");
    migrateVerification(db);
    const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as any[])
      .map((r) => String(r.name));
    assert.ok(tables.includes("verification_commands"));
    assert.ok(tables.includes("verification_jobs"));
    const keys = (db.prepare(`SELECT key, gate_key FROM verification_commands ORDER BY key`).all() as any[])
      .map((r) => `${r.key}:${r.gate_key}`);
    assert.deepEqual(keys, ["build:regression", "health:smoke", "test:ac", "typecheck:ac"]);
    // 幂等：再迁移不报错、种子不重复
    migrateVerification(db);
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM verification_commands`).get() as any).n, 4);
    // 遗留作业恢复
    const now = new Date().toISOString();
    const ins = db.prepare(`
      INSERT INTO verification_jobs
        (id, requirement_id, project_key, stage, command_key, command_label, command_argv, cwd,
         status, expected_exit_code, timeout_ms, triggered_by, evidence_json, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    ins.run("j1", "r1", "default", 5, "test", "运行测试", "[]", ".", "running", 0, 60000, "human", "{}", now);
    ins.run("j2", "r1", "default", 5, "test", "运行测试", "[]", ".", "queued", 0, 60000, "human", "{}", now);
    recoverStaleVerificationJobs(db);
    const rows = db.prepare(`SELECT id, status FROM verification_jobs ORDER BY id`).all() as any[];
    assert.deepEqual(rows.map((r) => `${r.id}:${r.status}`), ["j1:failed", "j2:failed"]);
    db.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("验证存储：命令 CRUD 与作业生命周期", () => {
  const db = new DatabaseSync(":memory:");
  try {
    // 只建 verification_* 表（不建 requirements），node:sqlite 默认开启外键，
    // 关闭外键避免插入作业时校验不存在的 requirements 表。
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(VERIFICATION_SCHEMA_SQL); // 只建表，不种默认命令，隔离测试 CRUD
    const store = new SqliteVerificationStore(db);
    store.upsertCommands("default", [
      { key: "test", projectKey: "default", label: "运行测试", argv: ["pnpm", "test"], cwd: undefined, timeoutMs: 600000, envAllowlist: [], expectedExitCode: 0, gateKey: "ac", enabled: true },
      { key: "build", projectKey: "default", label: "构建", argv: ["pnpm", "build"], cwd: undefined, timeoutMs: 600000, envAllowlist: [], expectedExitCode: 0, gateKey: "regression", enabled: false },
    ]);
    assert.equal(store.getCommand("default", "test")?.label, "运行测试");
    assert.equal(store.listCommands("default").length, 2);

    const job = store.createJob({
      requirementId: "r1", projectKey: "default", stage: 5, commandKey: "test",
      commandLabel: "运行测试", commandArgv: ["pnpm", "test"], cwd: "/x",
      expectedExitCode: 0, timeoutMs: 600000, gateKey: "ac", triggeredBy: "human",
    });
    assert.equal(job.status, "queued");
    assert.equal(job.gateKey, "ac"); // 联表注入

    store.setJobStatus("r1", job.id, { status: "running", startedAt: "t", logPath: "verifications/x/log.txt" });
    const ev: JobEvidence = { commandKey: "test", status: "succeeded", exitCode: 0, expectedExitCode: 0, durationMs: 12, gateKey: "ac", logPath: "verifications/x/log.txt", passed: true };
    const done = store.setJobEvidence("r1", job.id, ev);
    assert.equal(done.evidence.passed, true);
    assert.equal(done.logPath, "verifications/x/log.txt");

    assert.equal(store.listJobs("r1", 5).length, 1);
    assert.equal(store.listJobs("r1", 6).length, 0);
    assert.throws(() => store.getJob("r1", "nope"), (e: any) => e.code === "JOB_NOT_FOUND");
  } finally {
    db.close();
  }
});

async function drainRunner<T, R>(gen: AsyncGenerator<T, R>): Promise<{ events: T[]; result: R }> {
  const events: T[] = [];
  let step = await gen.next();
  while (!step.done) {
    events.push(step.value);
    step = await gen.next();
  }
  return { events, result: step.value };
}

test("本地 Runner：非白名单可执行文件被拒绝", async () => {
  const runner = new LocalRunner();
  await assert.rejects(
    async () => {
      await drainRunner(runner.run({
        commandKey: "x", argv: ["sh", "-c", "echo hi"], cwd: process.cwd(),
        envAllowlist: [], timeoutMs: 1000, expectedExitCode: 0,
        signal: new AbortController().signal,
      }));
    },
    (e: any) => e.code === "BIN_NOT_ALLOWED",
  );
  assert.throws(() => assertAllowedBin("rm"), (e: any) => e.code === "BIN_NOT_ALLOWED");
  assert.doesNotThrow(() => assertAllowedBin("pnpm.cmd"));
});

test("本地 Runner：cwd 越界被拒绝", () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-cwd-"));
  try {
    assert.throws(() => resolveCommandCwd(root, "../outside"), (e: any) => e.code === "CWD_OUTSIDE_REPO");
    assert.throws(() => resolveCommandCwd(undefined, undefined), (e: any) => e.code === "REPO_NOT_BOUND");
    assert.equal(resolveCommandCwd(root, undefined), path.resolve(root));
    mkdirSync(path.join(root, "sub"));
    assert.equal(resolveCommandCwd(root, "sub"), path.resolve(root, "sub"));
    // 不存在的 cwd 现在直接 409，而非延后到 spawn 失败
    assert.throws(() => resolveCommandCwd(root, "missing"), (e: any) => e.code === "CWD_OUTSIDE_REPO");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("本地 Runner：cwd 经 junction 越界被拒绝", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-junc-"));
  const outside = mkdtempSync(path.join(tmpdir(), "devflow-outside-"));
  try {
    const link = path.join(root, "link");
    try {
      symlinkSync(outside, link, "junction");
    } catch (e: any) {
      if (e.code === "EPERM" || e.code === "EACCES") {
        t.skip("无创建 junction 权限");
        return;
      }
      throw e;
    }
    assert.throws(() => resolveCommandCwd(root, "link"), (e: any) => e.code === "CWD_OUTSIDE_REPO");
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("本地 Runner：超时标记 timed_out 并杀掉进程", { timeout: 15000 }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-timeout-"));
  try {
    const runner = new LocalRunner();
    const { result } = await drainRunner(runner.run({
      commandKey: "x", argv: ["node", "-e", "setTimeout(()=>{},10000)"], cwd: root,
      envAllowlist: [], timeoutMs: 300, expectedExitCode: 0,
      signal: new AbortController().signal,
    }));
    assert.equal(result.status, "timed_out");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("本地 Runner：cancel 后状态 cancelled", { timeout: 15000 }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-cancel-"));
  try {
    const controller = registerRun("vjob-cancel");
    const runner = new LocalRunner();
    const p = drainRunner(runner.run({
      commandKey: "x", argv: ["node", "-e", "setTimeout(()=>{},10000)"], cwd: root,
      envAllowlist: [], timeoutMs: 10000, expectedExitCode: 0,
      signal: controller.signal,
    }));
    await new Promise((r) => setTimeout(r, 200));
    abortRun("vjob-cancel");
    const { result } = await p;
    assert.equal(result.status, "cancelled");
    unregisterRun("vjob-cancel");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("本地 Runner：退出码与 expected 不符 → failed", { timeout: 15000 }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-exit-"));
  try {
    const runner = new LocalRunner();
    const { result, events } = await drainRunner(runner.run({
      commandKey: "x", argv: ["node", "-e", "console.log('bye'); process.exit(3)"], cwd: root,
      envAllowlist: [], timeoutMs: 10000, expectedExitCode: 0,
      signal: new AbortController().signal,
    }));
    assert.equal(result.status, "failed");
    assert.equal(result.exitCode, 3);
    assert.ok(events.some((e) => e.type === "log"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("本地 Runner：env 白名单只透传白名单变量", { timeout: 15000 }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-env-"));
  const prev = process.env.DEVFLOW_TEST_LEAK;
  process.env.DEVFLOW_TEST_LEAK = "secret";
  try {
    const runner = new LocalRunner();
    const logText = (evs: { type: string; text?: string }[]) =>
      evs.filter((e) => e.type === "log").map((e) => e.text ?? "").join("");
    const stripped = await drainRunner(runner.run({
      commandKey: "x", argv: ["node", "-e", "console.log(process.env.DEVFLOW_TEST_LEAK ?? 'none')"], cwd: root,
      envAllowlist: [], timeoutMs: 10000, expectedExitCode: 0,
      signal: new AbortController().signal,
    }));
    const leaked = await drainRunner(runner.run({
      commandKey: "x", argv: ["node", "-e", "console.log(process.env.DEVFLOW_TEST_LEAK ?? 'none')"], cwd: root,
      envAllowlist: ["DEVFLOW_TEST_LEAK"], timeoutMs: 10000, expectedExitCode: 0,
      signal: new AbortController().signal,
    }));
    assert.match(logText(stripped.events as any), /none/);
    assert.match(logText(leaked.events as any), /secret/);
  } finally {
    if (prev === undefined) delete process.env.DEVFLOW_TEST_LEAK;
    else process.env.DEVFLOW_TEST_LEAK = prev;
    rmSync(root, { recursive: true, force: true });
  }
});

test("验证日志：超 20MB 写截断标记且只写一次", () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-vlog-"));
  try {
    const file = path.join(root, "verifications", "vj", "log.txt");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "");
    truncateSync(file, RUN_EVENT_MAX_BYTES);
    appendFileSync(file, "\n");
    const log = new VerificationLog(root, "vj");
    log.append("stdout", "should-drop");
    log.append("stdout", "still-drop");
    const text = readFileSync(file, "utf8");
    assert.equal((text.match(/日志已截断/g) ?? []).length, 1);
    assert.ok(!text.includes("should-drop"));
    const page = readVerificationLog(root, log.relPath, 0, 10);
    assert.equal(page.truncated, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function makeVerificationService(env: ReturnType<typeof tempEnv>) {
  const store = new SqliteVerificationStore(env.repo.database);
  return {
    store,
    svc: new VerificationService({
      repo: env.repo,
      store,
      runner: new LocalRunner(),
      bus: eventBus,
      clock: SystemClock,
    }),
  };
}

function advanceToStage(repo: any, id: string, stage: number) {
  for (let s = 0; s < stage; s++) {
    repo.enterStage(id, s);
    repo.skipStage(id, s, `跳过${s}`);
  }
  repo.enterStage(id, stage);
}

test("验证服务：阶段 5 去验证 → succeeded → 卡点不自动通过", { timeout: 15000 }, async () => {
  const env = tempEnv();
  const repoDir = mkdtempSync(path.join(tmpdir(), "devflow-vrepo-"));
  try {
    const req = env.repo.createRequirement({ title: "验证服务", rawInput: "x", repoDir });
    advanceToStage(env.repo, req.id, 5);

    const { store, svc } = makeVerificationService(env);
    store.upsertCommands("default", [
      { key: "mock-run", projectKey: "default", label: "Mock 运行", argv: ["node", "-e", "console.log('ok')"], cwd: undefined, timeoutMs: 30000, envAllowlist: [], expectedExitCode: 0, gateKey: "ac", enabled: true },
    ]);

    const events: any[] = [];
    for await (const ev of svc.start(req.id, 5, "mock-run")) events.push(ev);

    const done = events.find((e) => e.type === "job_done");
    assert.equal(done.status, "succeeded");
    assert.equal(done.passed, true);

    const job = store.listJobs(req.id, 5)[0];
    assert.equal(job.status, "succeeded");
    assert.equal(job.evidence.passed, true);
    assert.ok(job.logPath);
    assert.ok(existsSync(path.join(req.workspaceDir, job.logPath!)));

    // 结果只产生证据，不自动通过卡点、不自动勾选门禁（阶段状态仍停在可签字态，绝非 approved）
    assert.notEqual(env.repo.getStage(req.id, 5).status, "approved");
    const approved = env.repo.listCheckpoints(req.id, 5).filter((c) => c.decision === "approved");
    assert.equal(approved.length, 0);
  } finally {
    env.close();
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test("验证服务：start 校验（非 5/6 阶段 / 命令不存在 / 未绑定 repoDir）", async () => {
  const env = tempEnv();
  const repoDir = mkdtempSync(path.join(tmpdir(), "devflow-vrepo-"));
  try {
    const req = env.repo.createRequirement({ title: "验证校验", rawInput: "x", repoDir });
    advanceToStage(env.repo, req.id, 5);
    const { svc } = makeVerificationService(env);

    await assert.rejects(
      async () => { await svc.start(req.id, 3, "test").next(); },
      (e: any) => e.code === "INVALID_STAGE",
    );
    await assert.rejects(
      async () => { await svc.start(req.id, 5, "nope").next(); },
      (e: any) => e.code === "COMMAND_NOT_FOUND",
    );

    const req2 = env.repo.createRequirement({ title: "验证无仓库", rawInput: "x" });
    advanceToStage(env.repo, req2.id, 5);
    await assert.rejects(
      async () => { await svc.start(req2.id, 5, "test").next(); },
      (e: any) => e.code === "REPO_NOT_BOUND",
    );
  } finally {
    env.close();
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test("验证服务：并发作业守卫（同需求已有运行中作业 → JOB_ALREADY_RUNNING）", { timeout: 15000 }, async () => {
  const env = tempEnv();
  const repoDir = mkdtempSync(path.join(tmpdir(), "devflow-vrepo-"));
  try {
    const req = env.repo.createRequirement({ title: "验证并发", rawInput: "x", repoDir });
    advanceToStage(env.repo, req.id, 5);
    const { store, svc } = makeVerificationService(env);
    store.upsertCommands("default", [
      { key: "slow", projectKey: "default", label: "慢任务", argv: ["node", "-e", "setTimeout(()=>{},3000)"], cwd: undefined, timeoutMs: 30000, envAllowlist: [], expectedExitCode: 0, gateKey: "ac", enabled: true },
    ]);

    const gen = svc.start(req.id, 5, "slow");
    const first = await gen.next(); // 建作业并 yield job_started（作业 status=queued）
    assert.equal((first.value as any).type, "job_started");

    await assert.rejects(
      async () => { await svc.start(req.id, 5, "slow").next(); },
      (e: any) => e.code === "JOB_ALREADY_RUNNING",
    );

    await gen.return(undefined); // 清理生成器（尚未 spawn 子进程）
  } finally {
    env.close();
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test("验证服务：cancel 映射 abortRun → 作业 cancelled 且证据不通过", { timeout: 15000 }, async () => {
  const env = tempEnv();
  const repoDir = mkdtempSync(path.join(tmpdir(), "devflow-vrepo-"));
  try {
    const req = env.repo.createRequirement({ title: "验证取消", rawInput: "x", repoDir });
    advanceToStage(env.repo, req.id, 5);
    const { store, svc } = makeVerificationService(env);
    store.upsertCommands("default", [
      { key: "slow", projectKey: "default", label: "慢任务", argv: ["node", "-e", "setTimeout(()=>{},10000)"], cwd: undefined, timeoutMs: 60000, envAllowlist: [], expectedExitCode: 0, gateKey: "ac", enabled: true },
    ]);

    const gen = svc.start(req.id, 5, "slow");
    const first = await gen.next();
    const jobId = (first.value as any).jobId;
    assert.equal((first.value as any).type, "job_started");

    // 第二个 next 会让作业进入 running 并注册中止控制器；不 await，等待其运行中
    const running = gen.next();
    await new Promise((r) => setTimeout(r, 300));
    const res = svc.cancel(req.id, jobId);
    assert.equal(res.cancelled, true);
    assert.equal(res.jobId, jobId);

    const second = await running;
    assert.equal((second.value as any).type, "job_done");
    assert.equal((second.value as any).status, "cancelled");

    const job = store.getJob(req.id, jobId);
    assert.equal(job.status, "cancelled");
    assert.equal(job.evidence.status, "cancelled");
    assert.equal(job.evidence.passed, false);
  } finally {
    env.close();
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test("验证服务：resetRuntime 清空单例缓存，重建后可继续使用", { timeout: 15000 }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-vreset-"));
  const prevDb = process.env.DEVFLOW_DB;
  const prevWs = process.env.WORKSPACE_ROOT;
  process.env.DEVFLOW_DB = path.join(root, "devflow.db");
  process.env.WORKSPACE_ROOT = path.join(root, "workspace");
  try {
    const svc1 = await getVerificationService();
    const svc2 = await getVerificationService();
    assert.equal(svc1, svc2); // 单例缓存命中

    resetRuntime(); // 关闭 db 并清空验证服务单例缓存
    const svc3 = await getVerificationService();
    assert.notEqual(svc3, svc1); // 缓存被清空，重建新实例（新数据库连接）

    const cmds = svc3.listCommands(); // 新连接可用：默认种子命令
    assert.ok(Array.isArray(cmds));
    assert.ok(cmds.length > 0);
  } finally {
    resetRuntime();
    if (prevDb === undefined) delete process.env.DEVFLOW_DB;
    else process.env.DEVFLOW_DB = prevDb;
    if (prevWs === undefined) delete process.env.WORKSPACE_ROOT;
    else process.env.WORKSPACE_ROOT = prevWs;
    rmSync(root, { recursive: true, force: true });
  }
});

test("身份 schema：建五表 + requirements 加列 + 默认团队 + 幂等", () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-ischema-"));
  try {
    const db = new DatabaseSync(path.join(root, "i.db"));
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(`CREATE TABLE requirements (id TEXT PRIMARY KEY);`); // 最小旧库
    migrateIdentity(db);
    const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as any[])
      .map((r) => String(r.name));
    for (const t of ["users", "sessions", "teams", "team_members", "identity_audit"]) {
      assert.ok(tables.includes(t));
    }
    const cols = (db.prepare(`SELECT name FROM pragma_table_info('requirements')`).all() as any[])
      .map((r) => String(r.name));
    assert.ok(cols.includes("team_id"));
    assert.ok(cols.includes("owner_user_id"));
    assert.ok(db.prepare(`SELECT id FROM teams WHERE slug='default'`).get());
    assert.ok(db.prepare(`SELECT id FROM teams WHERE id='local' AND slug='local'`).get()); // auth-off 本地团队
    migrateIdentity(db); // 幂等
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM teams`).get() as any).n, 2);
    db.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("引导：auth=on 且已有用户时旧需求迁移到 default 团队", () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-boot-"));
  try {
    const db = new DatabaseSync(path.join(root, "b.db"));
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(`CREATE TABLE requirements (id TEXT PRIMARY KEY, title TEXT, team_id TEXT, owner_user_id TEXT);`);
    migrateIdentity(db);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO requirements (id, title) VALUES ('r1','旧需求')`).run();
    db.prepare(
      `INSERT INTO users (id, username, display_name, password_hash, status, created_at, updated_at)
       VALUES ('u1','alice','Alice','x','active',?,?)`,
    ).run(now, now);
    bootstrapIdentity(db, true);
    const team = db.prepare(`SELECT id FROM teams WHERE slug='default'`).get() as any;
    assert.equal((db.prepare(`SELECT team_id FROM requirements WHERE id='r1'`).get() as any).team_id, team.id);
    // 无用户时不迁移
    db.prepare(`UPDATE requirements SET team_id=NULL WHERE id='r1'`).run();
    db.prepare(`DELETE FROM users`).run();
    bootstrapIdentity(db, true);
    assert.equal((db.prepare(`SELECT team_id FROM requirements WHERE id='r1'`).get() as any).team_id, null);
    db.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("身份：scrypt 哈希可验证且同口令两次盐不同", () => {
  const h1 = hashPassword("correct horse");
  const h2 = hashPassword("correct horse");
  assert.notEqual(h1, h2);
  assert.ok(h1.startsWith("scrypt$16384$8$1$"));
  assert.equal(verifyPassword("correct horse", h1), true);
  assert.equal(verifyPassword("wrong", h1), false);
  assert.equal(verifyPassword("correct horse", "not-a-phc"), false);
});

test("身份：verifyPassword 拒绝越界 PHC 参数", () => {
  const salt = Buffer.alloc(16, 1).toString("base64");
  const key = Buffer.alloc(64, 2).toString("base64");
  // N 非 2 的幂
  assert.equal(verifyPassword("x", `scrypt$20000$8$1$${salt}$${key}`), false);
  // N 超上界（2^18）
  assert.equal(verifyPassword("x", `scrypt$262144$8$1$${salt}$${key}`), false);
  // N 低于下界（2^13）
  assert.equal(verifyPassword("x", `scrypt$8192$8$1$${salt}$${key}`), false);
  // r 越界
  assert.equal(verifyPassword("x", `scrypt$16384$32$1$${salt}$${key}`), false);
  // p 越界
  assert.equal(verifyPassword("x", `scrypt$16384$8$8$${salt}$${key}`), false);
  // salt 过短
  assert.equal(verifyPassword("x", `scrypt$16384$8$1$AA$${key}`), false);
});

test("会话：token 只存哈希、Cookie 序列化、过期/滑动判定", () => {
  const { rawToken, record } = createSession("u1", new Date().toISOString());
  assert.notEqual(record.tokenHash, rawToken);
  assert.equal(record.tokenHash, hashToken(rawToken));
  assert.equal(record.tokenHash.length, 64);
  const cookie = serializeCookie(rawToken, false);
  assert.match(cookie, /devflow_session=/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.doesNotMatch(cookie, /Secure/);
  assert.match(serializeCookie(rawToken, true), /Secure/);
  assert.match(clearCookie(), /Max-Age=0/);
  assert.equal(isSessionExpired(new Date(Date.now() - 1000).toISOString(), new Date().toISOString()), true);
  assert.equal(isSessionExpired(record.expiresAt, new Date().toISOString()), false);
  assert.equal(shouldSlideSession(new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(), new Date().toISOString()), true);
  assert.equal(shouldSlideSession(record.lastSeenAt, new Date().toISOString()), false);
});

test("身份存储：用户/会话/成员 CRUD + 审计", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(IDENTITY_SCHEMA_SQL);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO teams (id,name,slug,created_at,updated_at) VALUES ('t1','默认团队','default',?,?)`).run(now, now);
    const store = new SqliteIdentityStore(db);
    assert.equal(store.countUsers(), 0);
    const alice = store.createUser({ username: "alice", displayName: "Alice", passwordHash: "phc" });
    assert.equal(store.getUserByUsername("alice")?.id, alice.id);
    assert.equal(store.getUserByUsername("Alice"), null); // 大小写区分（服务层转小写）
    store.addMember("t1", alice.id, "owner");
    assert.equal(store.getUserMembership(alice.id)?.role, "owner");
    assert.equal(store.countAdmins("t1"), 1);

    const { record } = createSession(alice.id, now);
    store.createSession(record);
    assert.equal(store.getSessionByTokenHash(record.tokenHash)?.id, record.id);
    store.touchSession(record.id, now, now);
    store.deleteExpiredSessionsForUser(alice.id, new Date(Date.now() + 1000).toISOString());
    assert.equal(store.getSessionByTokenHash(record.tokenHash), null);

    store.audit({ actorUserId: alice.id, actorUsername: alice.username, action: "user.register", targetType: "user", targetId: alice.id });
    assert.equal(store.listAudit().length, 1);
    assert.equal(store.listAudit()[0].action, "user.register");
  } finally {
    db.close();
  }
});

test("auth-off：getAuthUser 返回合成身份，权限断言放行", async () => {
  assert.equal(getAuthMode(), "off");
  const user = await getAuthUser();
  assert.equal(user?.id, "local");
  assert.equal(user?.role, "owner");
  assert.doesNotThrow(() => assertRole(user!, ["owner"]));
  assert.doesNotThrow(() => assertRole(user!, ["member", "admin", "owner"]));
});

test("RBAC：assertRole 允许/拒绝矩阵", () => {
  const base = { id: "v", username: "v", displayName: "v", teamId: "t" };
  const viewer = { ...base, role: "viewer" as TeamRole };
  assert.doesNotThrow(() => assertRole(viewer, ["viewer", "member", "admin", "owner"]));
  assert.throws(() => assertRole(viewer, ["member", "admin", "owner"]), (e: any) => e.code === "FORBIDDEN");
  const member = { ...base, role: "member" as TeamRole };
  assert.throws(() => assertRole(member, ["admin", "owner"]), (e: any) => e.code === "FORBIDDEN");
  assert.doesNotThrow(() => assertRole(member, ["member", "admin", "owner"]));
  const admin = { ...base, role: "admin" as TeamRole };
  assert.doesNotThrow(() => assertRole(admin, ["admin", "owner"]));
  assert.throws(() => assertRole(admin, ["owner"]), (e: any) => e.code === "FORBIDDEN");
});

test("RBAC：跨团队需求访问 404（assertRequirementAccess）", () => {
  const userA = { id: "a", username: "a", displayName: "a", teamId: "team-a", role: "owner" as TeamRole };
  const base = { id: "r1", title: "x", rawInput: "", status: "active", currentStage: 0, owner: "me", workspaceDir: "w", createdAt: "", updatedAt: "" };
  const reqB = { ...base, teamId: "team-b" } as unknown as Requirement;
  assert.throws(() => assertRequirementAccess(userA, reqB), (e: any) => e.code === "REQUIREMENT_NOT_FOUND");
  assert.doesNotThrow(() => assertRequirementAccess(userA, { ...base, teamId: "team-a" } as unknown as Requirement));
  assert.doesNotThrow(() => assertRequirementAccess(userA, { ...base, teamId: undefined } as unknown as Requirement)); // off/legacy 不过滤
});

test("RBAC：admin 不能改 owner / 不能移除最后一个 admin（409）", () => {
  const admin = { id: "a", username: "a", displayName: "a", teamId: "t", role: "admin" as TeamRole };
  const owner = { teamId: "t", userId: "o", username: "o", displayName: "o", role: "owner" as TeamRole, createdAt: "x" } as MemberRecord;
  const admin2 = { teamId: "t", userId: "a2", username: "a2", displayName: "a2", role: "admin" as TeamRole, createdAt: "x" } as MemberRecord;
  assert.throws(() => assertMemberRoleChange(admin, owner, "member", 2), (e: any) => e.code === "OWNER_IMMUTABLE");
  assert.throws(() => assertMemberRemoval(admin, owner, 2), (e: any) => e.code === "OWNER_IMMUTABLE");
  assert.throws(() => assertMemberRoleChange(admin, admin2, "member", 1), (e: any) => e.code === "LAST_ADMIN");
  assert.throws(() => assertMemberRemoval(admin, admin2, 1), (e: any) => e.code === "LAST_ADMIN");
  assert.doesNotThrow(() => assertMemberRoleChange(admin, admin2, "member", 2));
});

test("会话：过期被拒绝 + token 不可逆 + 滑动刷新", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-sess-"));
  try {
    const db = new DatabaseSync(path.join(root, "s.db"));
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(IDENTITY_SCHEMA_SQL);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO teams (id,name,slug,created_at,updated_at) VALUES ('t1','默认团队','default',?,?)`).run(now, now);
    const store = new SqliteIdentityStore(db);
    const user = store.createUser({ username: "alice", displayName: "Alice", passwordHash: "phc" });
    store.addMember("t1", user.id, "owner");

    const { rawToken, record } = createSession(user.id, now);
    store.createSession(record);
    const resolved = await resolveUserFromToken(store, rawToken);
    assert.equal(resolved?.role, "owner");
    assert.equal(store.getSessionByTokenHash(rawToken), null); // raw 不落库
    assert.ok(store.getSessionByTokenHash(record.tokenHash));

    const r2 = createSession(user.id, now);
    store.createSession(r2.record);
    store.touchSession(r2.record.id, now, new Date(Date.now() - 1000).toISOString()); // 过期
    assert.equal(await resolveUserFromToken(store, r2.rawToken), null);

    const r3 = createSession(user.id, now);
    store.createSession(r3.record);
    store.touchSession(r3.record.id, new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(), r3.record.expiresAt);
    await resolveUserFromToken(store, r3.rawToken); // 触发滑动
    const updated = store.getSessionByTokenHash(r3.record.tokenHash)!;
    assert.ok(new Date(updated.lastSeenAt).getTime() > Date.now() - 60 * 1000);
    db.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("注册/登录：首位注册者为 owner；REGISTRATION_CLOSED / INVALID_CREDENTIALS", async () => {
  const prev = process.env.DEVFLOW_AUTH;
  process.env.DEVFLOW_AUTH = "on";
  resetAuthMode();
  const root = mkdtempSync(path.join(tmpdir(), "devflow-reg-"));
  try {
    const db = new DatabaseSync(path.join(root, "r.db"));
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(IDENTITY_SCHEMA_SQL);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO teams (id,name,slug,created_at,updated_at) VALUES ('t1','默认团队','default',?,?)`).run(now, now);
    const store = new SqliteIdentityStore(db);
    const { user } = await register({ username: "Alice", password: "password123", displayName: "Alice" }, "", store);
    assert.equal(user.role, "owner");
    assert.equal(user.teamId, "t1");
    assert.equal(store.getUserByUsername("alice")?.id, user.id);
    await assert.rejects(() => register({ username: "bob", password: "password123" }, "", store), (e: any) => e.code === "REGISTRATION_CLOSED");
    await assert.rejects(() => register({ username: "carol", password: "short" }, "", store), (e: any) => e.code === "PASSWORD_TOO_SHORT");
    await assert.rejects(() => login({ username: "alice", password: "wrong-pass" }, "", store), (e: any) => e.code === "INVALID_CREDENTIALS");
    const ok = await login({ username: "Alice", password: "password123" }, "", store);
    assert.equal(ok.user.username, "alice");
    assert.equal(ok.team.slug, "default");
    db.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
    if (prev === undefined) delete process.env.DEVFLOW_AUTH;
    else process.env.DEVFLOW_AUTH = prev;
    resetAuthMode();
  }
});

test("需求归属：createRequirement 写 team/owner，listRequirements 按团队过滤，跨团队 404", () => {
  const env = tempEnv();
  try {
    const a = env.repo.createRequirement({ title: "A", rawInput: "x", teamId: "team-a", ownerUserId: "u-a" });
    assert.equal(a.teamId, "team-a");
    assert.equal(a.ownerUserId, "u-a");
    assert.equal(a.owner, "u-a"); // owner 列透出 ownerUserId
    env.repo.createRequirement({ title: "B", rawInput: "x" });
    assert.equal(env.repo.listRequirements().length, 2);
    assert.equal(env.repo.listRequirements("team-a").length, 1);
    assert.throws(() => env.repo.getRequirement(a.id, "team-b"), (e: any) => e.code === "REQUIREMENT_NOT_FOUND");
    assert.equal(env.repo.getRequirement(a.id, "team-a").id, a.id);
  } finally {
    env.close();
  }
});

test("登录：成员被移除后 403 NOT_IN_TEAM（不 500）", async () => {
  const prev = process.env.DEVFLOW_AUTH;
  process.env.DEVFLOW_AUTH = "on";
  resetAuthMode();
  const root = mkdtempSync(path.join(tmpdir(), "devflow-login-mem-"));
  try {
    const db = new DatabaseSync(path.join(root, "m.db"));
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(IDENTITY_SCHEMA_SQL);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO teams (id,name,slug,created_at,updated_at) VALUES ('t1','默认团队','default',?,?)`).run(now, now);
    const store = new SqliteIdentityStore(db);
    const { user } = await register({ username: "alice", password: "password123", displayName: "Alice" }, "", store);
    store.removeMember("t1", user.id); // 成员被移除，但 user 行仍在
    await assert.rejects(
      () => login({ username: "alice", password: "password123" }, "", store),
      (e: any) => e.code === "NOT_IN_TEAM",
    );
    db.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
    if (prev === undefined) delete process.env.DEVFLOW_AUTH;
    else process.env.DEVFLOW_AUTH = prev;
    resetAuthMode();
  }
});

test("API Token：生成格式、仅存哈希、CRUD 与 active 过滤", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(IDENTITY_SCHEMA_SQL);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO teams (id,name,slug,created_at,updated_at) VALUES ('t1','默认团队','default',?,?)`).run(now, now);
    const store = new SqliteIdentityStore(db);
    const user = store.createUser({ username: "alice", displayName: "Alice", passwordHash: "phc" });
    store.addMember("t1", user.id, "owner");

    const { rawToken, tokenHash, prefix } = generateApiToken();
    assert.match(rawToken, /^dvf_[A-Za-z0-9_-]{43}$/);
    assert.equal(tokenHash, hashApiToken(rawToken));
    assert.notEqual(tokenHash, rawToken);
    assert.equal(prefix, rawToken.slice(0, 12));

    const created = store.createToken({ userId: user.id, teamId: "t1", name: "ci", tokenHash, prefix });
    assert.equal(created.name, "ci");
    assert.equal(created.revokedAt, null);
    assert.equal(created.lastUsedAt, null);
    assert.equal(store.findActiveTokenByHash(tokenHash)?.id, created.id);
    assert.equal(store.listTokens(user.id).length, 1);

    store.touchToken(created.id);
    assert.ok(store.listTokens(user.id)[0].lastUsedAt);

    assert.equal(store.revokeToken(user.id, created.id), true);
    assert.equal(store.findActiveTokenByHash(tokenHash), null);
    assert.equal(store.revokeToken(user.id, created.id), false); // 已撤销不可再撤销
    assert.ok(store.listTokens(user.id)[0].revokedAt);
  } finally {
    db.close();
  }
});

test("API Token：过期 token 被 findActiveTokenByHash 过滤", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(IDENTITY_SCHEMA_SQL);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO teams (id,name,slug,created_at,updated_at) VALUES ('t1','默认团队','default',?,?)`).run(now, now);
    const store = new SqliteIdentityStore(db);
    const user = store.createUser({ username: "alice", displayName: "Alice", passwordHash: "phc" });
    store.addMember("t1", user.id, "owner");
    const { tokenHash, prefix } = generateApiToken();
    store.createToken({ userId: user.id, teamId: "t1", name: "exp", tokenHash, prefix, expiresAt: new Date(Date.now() - 1000).toISOString() });
    assert.equal(store.findActiveTokenByHash(tokenHash), null);
  } finally {
    db.close();
  }
});

test("API Token：Bearer 解析身份 + 撤销/过期/非法 null + 移除成员 NOT_IN_TEAM", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-apitoken-"));
  try {
    const db = new DatabaseSync(path.join(root, "a.db"));
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(IDENTITY_SCHEMA_SQL);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO teams (id,name,slug,created_at,updated_at) VALUES ('t1','默认团队','default',?,?)`).run(now, now);
    const store = new SqliteIdentityStore(db);
    const user = store.createUser({ username: "alice", displayName: "Alice", passwordHash: "phc" });
    store.addMember("t1", user.id, "owner");

    const { rawToken, tokenHash, prefix } = generateApiToken();
    const created = store.createToken({ userId: user.id, teamId: "t1", name: "n", tokenHash, prefix });
    const resolved = await resolveUserFromApiToken(store, rawToken);
    assert.equal(resolved?.id, user.id);
    assert.equal(resolved?.role, "owner");
    assert.ok(store.listTokens(user.id)[0].lastUsedAt); // last_used_at 已回写

    assert.equal(await resolveUserFromApiToken(store, "dvf_bogus"), null); // 非法

    store.revokeToken(user.id, created.id);
    assert.equal(await resolveUserFromApiToken(store, rawToken), null); // 已撤销

    const e = generateApiToken();
    store.createToken({ userId: user.id, teamId: "t1", name: "e", tokenHash: e.tokenHash, prefix: e.prefix, expiresAt: new Date(Date.now() - 1000).toISOString() });
    assert.equal(await resolveUserFromApiToken(store, e.rawToken), null); // 已过期

    const m = generateApiToken();
    store.createToken({ userId: user.id, teamId: "t1", name: "m", tokenHash: m.tokenHash, prefix: m.prefix });
    store.removeMember("t1", user.id);
    await assert.rejects(() => resolveUserFromApiToken(store, m.rawToken), (e: any) => e.code === "NOT_IN_TEAM");
    db.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("API Token 服务：auth-off 409", async () => {
  assert.equal(getAuthMode(), "off");
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(IDENTITY_SCHEMA_SQL);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO teams (id,name,slug,created_at,updated_at) VALUES ('t1','默认团队','default',?,?)`).run(now, now);
    const store = new SqliteIdentityStore(db);
    const user = store.createUser({ username: "alice", displayName: "Alice", passwordHash: "phc" });
    store.addMember("t1", user.id, "owner");
    const authUser = { id: user.id, username: user.username, displayName: user.displayName, teamId: "t1", role: "owner" as TeamRole };
    await assert.rejects(() => createApiToken(authUser, { name: "ci" }, store), (e: any) => e.code === "AUTH_DISABLED");
  } finally {
    db.close();
  }
});

test("API Token 服务：创建/列表/撤销 + 名称校验", async () => {
  const prev = process.env.DEVFLOW_AUTH;
  process.env.DEVFLOW_AUTH = "on";
  resetAuthMode();
  const root = mkdtempSync(path.join(tmpdir(), "devflow-tokensvc-"));
  try {
    const db = new DatabaseSync(path.join(root, "t.db"));
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(IDENTITY_SCHEMA_SQL);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO teams (id,name,slug,created_at,updated_at) VALUES ('t1','默认团队','default',?,?)`).run(now, now);
    const store = new SqliteIdentityStore(db);
    const user = store.createUser({ username: "alice", displayName: "Alice", passwordHash: "phc" });
    store.addMember("t1", user.id, "owner");
    const authUser = { id: user.id, username: user.username, displayName: user.displayName, teamId: "t1", role: "owner" as TeamRole };

    await assert.rejects(() => createApiToken(authUser, { name: "" }, store), (e: any) => e.code === "INVALID_TOKEN_NAME");
    await assert.rejects(() => createApiToken(authUser, { name: "x".repeat(81) }, store), (e: any) => e.code === "INVALID_TOKEN_NAME");

    const { rawToken, tokenInfo } = await createApiToken(authUser, { name: "ci" }, store);
    assert.match(rawToken, /^dvf_/);
    assert.equal(tokenInfo.name, "ci");
    assert.equal(tokenInfo.revokedAt, null);
    assert.ok(!("tokenHash" in tokenInfo));
    assert.ok(!("hash" in tokenInfo));

    const list = await listApiTokens(authUser, store);
    assert.equal(list.length, 1);
    assert.equal(list[0].prefix, tokenInfo.prefix);

    await revokeApiToken(authUser, tokenInfo.id, store);
    assert.ok((await listApiTokens(authUser, store))[0].revokedAt);
    await assert.rejects(() => revokeApiToken(authUser, "nope", store), (e: any) => e.code === "TOKEN_NOT_FOUND");
    db.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
    if (prev === undefined) delete process.env.DEVFLOW_AUTH;
    else process.env.DEVFLOW_AUTH = prev;
    resetAuthMode();
  }
});

test("管理员重置密码：角色矩阵（admin 不可重置 owner/admin，owner 可）", async () => {
  const prev = process.env.DEVFLOW_AUTH;
  process.env.DEVFLOW_AUTH = "on";
  resetAuthMode();
  const root = mkdtempSync(path.join(tmpdir(), "devflow-reset-"));
  try {
    const db = new DatabaseSync(path.join(root, "r.db"));
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(IDENTITY_SCHEMA_SQL);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO teams (id,name,slug,created_at,updated_at) VALUES ('t1','默认团队','default',?,?)`).run(now, now);
    const store = new SqliteIdentityStore(db);
    const owner = store.createUser({ username: "owner", displayName: "O", passwordHash: hashPassword("password123") });
    const admin = store.createUser({ username: "admin", displayName: "A", passwordHash: hashPassword("password123") });
    const member = store.createUser({ username: "member", displayName: "M", passwordHash: hashPassword("password123") });
    store.addMember("t1", owner.id, "owner");
    store.addMember("t1", admin.id, "admin");
    store.addMember("t1", member.id, "member");

    const ownerAuth = { id: owner.id, username: owner.username, displayName: owner.displayName, teamId: "t1", role: "owner" as TeamRole };
    const adminAuth = { id: admin.id, username: admin.username, displayName: admin.displayName, teamId: "t1", role: "admin" as TeamRole };

    // admin 不能重置 owner
    await assert.rejects(() => resetMemberPassword(adminAuth, "t1", owner.id, { password: "newpassword1" }, store), (e: any) => e.code === "OWNER_IMMUTABLE");
    // admin 不能重置 admin（含自己）
    await assert.rejects(() => resetMemberPassword(adminAuth, "t1", admin.id, { password: "newpassword1" }, store), (e: any) => e.code === "ADMIN_IMMUTABLE");
    // admin 可重置 member
    await resetMemberPassword(adminAuth, "t1", member.id, { password: "newpassword1" }, store);
    assert.equal(verifyPassword("newpassword1", store.getUserById(member.id)!.passwordHash), true);
    // owner 不能重置自己
    await assert.rejects(() => resetMemberPassword(ownerAuth, "t1", owner.id, { password: "newpassword2" }, store), (e: any) => e.code === "OWNER_IMMUTABLE");
    // owner 可重置 admin
    await resetMemberPassword(ownerAuth, "t1", admin.id, { password: "newpassword2" }, store);
    assert.equal(verifyPassword("newpassword2", store.getUserById(admin.id)!.passwordHash), true);
    db.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
    if (prev === undefined) delete process.env.DEVFLOW_AUTH;
    else process.env.DEVFLOW_AUTH = prev;
    resetAuthMode();
  }
});

test("管理员重置密码：弱口令 400、成功后旧会话/API Token 失效并写审计", async () => {
  const prev = process.env.DEVFLOW_AUTH;
  process.env.DEVFLOW_AUTH = "on";
  resetAuthMode();
  const root = mkdtempSync(path.join(tmpdir(), "devflow-reset2-"));
  try {
    const db = new DatabaseSync(path.join(root, "r2.db"));
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(IDENTITY_SCHEMA_SQL);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO teams (id,name,slug,created_at,updated_at) VALUES ('t1','默认团队','default',?,?)`).run(now, now);
    const store = new SqliteIdentityStore(db);
    const owner = store.createUser({ username: "owner", displayName: "O", passwordHash: hashPassword("password123") });
    const member = store.createUser({ username: "member", displayName: "M", passwordHash: hashPassword("password123") });
    store.addMember("t1", owner.id, "owner");
    store.addMember("t1", member.id, "member");
    const ownerAuth = { id: owner.id, username: owner.username, displayName: owner.displayName, teamId: "t1", role: "owner" as TeamRole };

    await assert.rejects(() => resetMemberPassword(ownerAuth, "t1", member.id, { password: "short" }, store), (e: any) => e.code === "PASSWORD_TOO_SHORT");

    const { rawToken, record } = createSession(member.id, new Date().toISOString());
    store.createSession(record);
    const api = generateApiToken();
    store.createToken({ userId: member.id, teamId: "t1", name: "x", tokenHash: api.tokenHash, prefix: api.prefix });

    await resetMemberPassword(ownerAuth, "t1", member.id, { password: "newpassword9" }, store);

    assert.equal(verifyPassword("newpassword9", store.getUserById(member.id)!.passwordHash), true);
    assert.equal(await resolveUserFromToken(store, rawToken), null); // 旧会话失效
    assert.equal(await resolveUserFromApiToken(store, api.rawToken), null); // 旧 API Token 失效
    const audit = store.listAudit().find((a) => a.action === "member.password_reset" && a.targetId === member.id);
    assert.ok(audit);
    db.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
    if (prev === undefined) delete process.env.DEVFLOW_AUTH;
    else process.env.DEVFLOW_AUTH = prev;
    resetAuthMode();
  }
});

test("移除成员：撤销其 API Token 与会话，重加后旧凭据仍无效", async () => {
  const prev = process.env.DEVFLOW_AUTH;
  process.env.DEVFLOW_AUTH = "on";
  resetAuthMode();
  const root = mkdtempSync(path.join(tmpdir(), "devflow-remove-"));
  try {
    const db = new DatabaseSync(path.join(root, "r.db"));
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(IDENTITY_SCHEMA_SQL);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO teams (id,name,slug,created_at,updated_at) VALUES ('t1','默认团队','default',?,?)`).run(now, now);
    const store = new SqliteIdentityStore(db);
    const owner = store.createUser({ username: "owner", displayName: "O", passwordHash: hashPassword("password123") });
    const member = store.createUser({ username: "member", displayName: "M", passwordHash: hashPassword("password123") });
    store.addMember("t1", owner.id, "owner");
    store.addMember("t1", member.id, "member");
    const ownerAuth = { id: owner.id, username: owner.username, displayName: owner.displayName, teamId: "t1", role: "owner" as TeamRole };

    const api = generateApiToken();
    store.createToken({ userId: member.id, teamId: "t1", name: "x", tokenHash: api.tokenHash, prefix: api.prefix });
    const { rawToken, record } = createSession(member.id, now);
    store.createSession(record);
    assert.ok(await resolveUserFromApiToken(store, api.rawToken)); // 移除前有效

    await removeMemberAs(ownerAuth, "t1", member.id, store);

    assert.equal(store.findActiveTokenByHash(api.tokenHash), null); // 已撤销
    assert.equal(await resolveUserFromToken(store, rawToken), null); // 会话已删除
    store.addMember("t1", member.id, "member"); // 重新加入
    assert.equal(await resolveUserFromApiToken(store, api.rawToken), null); // 旧 Token 死不复生
    db.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
    if (prev === undefined) delete process.env.DEVFLOW_AUTH;
    else process.env.DEVFLOW_AUTH = prev;
    resetAuthMode();
  }
});

test("API Token：last_used_at 60 秒内节流回写", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-throttle-"));
  try {
    const db = new DatabaseSync(path.join(root, "t.db"));
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(IDENTITY_SCHEMA_SQL);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO teams (id,name,slug,created_at,updated_at) VALUES ('t1','默认团队','default',?,?)`).run(now, now);
    const store = new SqliteIdentityStore(db);
    const user = store.createUser({ username: "alice", displayName: "Alice", passwordHash: "phc" });
    store.addMember("t1", user.id, "owner");

    const api = generateApiToken();
    store.createToken({ userId: user.id, teamId: "t1", name: "n", tokenHash: api.tokenHash, prefix: api.prefix });
    await resolveUserFromApiToken(store, api.rawToken);
    const first = store.listTokens(user.id)[0].lastUsedAt;
    assert.ok(first);
    await new Promise((r) => setTimeout(r, 5));
    await resolveUserFromApiToken(store, api.rawToken);
    assert.equal(store.listTokens(user.id)[0].lastUsedAt, first); // 60 秒内不回写

    // 手动拨回 61 秒前 → 再次解析应回写
    const oldIso = new Date(Date.now() - 61_000).toISOString();
    db.prepare(`UPDATE api_tokens SET last_used_at = ? WHERE id = ?`).run(oldIso, store.listTokens(user.id)[0].id);
    await resolveUserFromApiToken(store, api.rawToken);
    const refreshed = store.listTokens(user.id)[0].lastUsedAt;
    assert.ok(refreshed);
    assert.notEqual(refreshed, oldIso);
    db.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("API Token：expiresInDays 校验与过期拒绝", async () => {
  const prev = process.env.DEVFLOW_AUTH;
  process.env.DEVFLOW_AUTH = "on";
  resetAuthMode();
  const root = mkdtempSync(path.join(tmpdir(), "devflow-expiry-"));
  try {
    const db = new DatabaseSync(path.join(root, "e.db"));
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(IDENTITY_SCHEMA_SQL);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO teams (id,name,slug,created_at,updated_at) VALUES ('t1','默认团队','default',?,?)`).run(now, now);
    const store = new SqliteIdentityStore(db);
    const user = store.createUser({ username: "alice", displayName: "Alice", passwordHash: "phc" });
    store.addMember("t1", user.id, "owner");
    const authUser = { id: user.id, username: user.username, displayName: user.displayName, teamId: "t1", role: "owner" as TeamRole };

    await assert.rejects(() => createApiToken(authUser, { name: "x", expiresInDays: 0 }, store), (e: any) => e.code === "INVALID_TOKEN_EXPIRES");
    await assert.rejects(() => createApiToken(authUser, { name: "x", expiresInDays: 366 }, store), (e: any) => e.code === "INVALID_TOKEN_EXPIRES");
    await assert.rejects(() => createApiToken(authUser, { name: "x", expiresInDays: 1.5 }, store), (e: any) => e.code === "INVALID_TOKEN_EXPIRES");

    const { rawToken, tokenInfo } = await createApiToken(authUser, { name: "x", expiresInDays: 30 }, store);
    assert.ok(tokenInfo.expiresAt);
    assert.ok(await resolveUserFromApiToken(store, rawToken)); // 未过期可用

    db.prepare(`UPDATE api_tokens SET expires_at = ? WHERE id = ?`).run(
      new Date(Date.now() - 1000).toISOString(),
      tokenInfo.id,
    );
    assert.equal(await resolveUserFromApiToken(store, rawToken), null); // 过期拒绝
    db.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
    if (prev === undefined) delete process.env.DEVFLOW_AUTH;
    else process.env.DEVFLOW_AUTH = prev;
    resetAuthMode();
  }
});

test("运维 schema：迁移建表 + 幂等 + team 索引", () => {
  const db = new DatabaseSync(":memory:");
  try {
    migrateOps(db);
    migrateOps(db); // 幂等：再迁移不报错
    const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as any[])
      .map((r) => String(r.name));
    for (const t of ["servers", "server_checks", "alerts", "ops_audit", "ops_webhooks"]) {
      assert.ok(tables.includes(t), `缺表 ${t}`);
    }
    const indexes = (db.prepare(`SELECT name FROM sqlite_master WHERE type='index'`).all() as any[])
      .map((r) => String(r.name));
    for (const i of [
      "idx_servers_team_name",
      "idx_servers_team",
      "idx_checks_server_time",
      "idx_alerts_server",
      "idx_alerts_status",
      "idx_ops_audit_time",
      "idx_ops_webhooks_team",
    ]) {
      assert.ok(indexes.includes(i), `缺索引 ${i}`);
    }
  } finally {
    db.close();
  }
});

function makeServer(over: Partial<Server> = {}): Server {
  return {
    id: "s1",
    teamId: "local",
    name: "t",
    baseUrl: "http://127.0.0.1:1",
    healthPath: "/",
    tags: [],
    enabled: true,
    intervalSec: 60,
    timeoutMs: 5000,
    expectedStatus: 200,
    latencyWarnMs: null,
    createdBy: "me",
    createdAt: "t",
    updatedAt: "t",
    lastStatus: null,
    lastLatencyMs: null,
    lastCheckedAt: null,
    ...over,
  };
}

test("运维：HTTP 检查 up（200 与 latency 记录）", async () => {
  const http = createHttpServer((_req, res) => { res.writeHead(200); res.end("ok"); });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  try {
    const port = (http.address() as { port: number }).port;
    const checker = new HttpServerChecker();
    const r = await checker.check(makeServer({ baseUrl: `http://127.0.0.1:${port}` }));
    assert.equal(r.status, "up");
    assert.equal(r.httpStatus, 200);
    assert.ok(typeof r.latencyMs === "number");
  } finally {
    await new Promise<void>((r) => http.close(() => r()));
  }
});

test("运维：HTTP 检查 down（期望 200 实得 500，记录 http_status）", async () => {
  const http = createHttpServer((_req, res) => { res.writeHead(500); res.end("boom"); });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  try {
    const port = (http.address() as { port: number }).port;
    const checker = new HttpServerChecker();
    const r = await checker.check(makeServer({ baseUrl: `http://127.0.0.1:${port}` }));
    assert.equal(r.status, "down");
    assert.equal(r.httpStatus, 500);
    assert.match(r.error ?? "", /期望 200 实得 500/);
  } finally {
    await new Promise<void>((r) => http.close(() => r()));
  }
});

test("运维：HTTP 检查超时（timeout_ms=150）→ timeout", async () => {
  const http = createHttpServer(() => { /* 永不响应 */ });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  try {
    const port = (http.address() as { port: number }).port;
    const checker = new HttpServerChecker();
    const r = await checker.check(makeServer({ baseUrl: `http://127.0.0.1:${port}`, timeoutMs: 150 }));
    assert.equal(r.status, "timeout");
    assert.equal(r.httpStatus, null);
  } finally {
    await new Promise<void>((r) => http.close(() => r()));
  }
});

test("运维：非 http(s) 或带凭据 URL 被拒绝（INVALID_URL）", () => {
  assert.throws(() => parseBaseUrl("ftp://x/y"), (e: any) => e.code === "INVALID_URL");
  assert.throws(() => parseBaseUrl("not-a-url"), (e: any) => e.code === "INVALID_URL");
  assert.throws(() => parseBaseUrl("http://user:pw@127.0.0.1/"), (e: any) => e.code === "INVALID_URL");
  assert.doesNotThrow(() => parseBaseUrl("https://example.com/base"));
});

test("运维：OPS_ALLOWED_PORTS 白名单（命中放行，未命中拒绝）", () => {
  const prev = process.env.OPS_ALLOWED_PORTS;
  process.env.OPS_ALLOWED_PORTS = "80,443";
  try {
    assert.throws(() => parseBaseUrl("http://127.0.0.1:8080/"), (e: any) => e.code === "INVALID_URL");
    assert.doesNotThrow(() => parseBaseUrl("http://127.0.0.1:80/"));
  } finally {
    if (prev === undefined) delete process.env.OPS_ALLOWED_PORTS;
    else process.env.OPS_ALLOWED_PORTS = prev;
  }
});

test("运维：healthPath 越权被拒（改主机/端口、绝对 URL、内嵌凭据）", () => {
  // 协议相对 URL 覆盖主机/端口 → 拒绝
  assert.throws(
    () => resolveHealthUrl("http://127.0.0.1:8080", "//evil.example:9999/x"),
    (e: any) => e.code === "INVALID_HEALTH_PATH",
  );
  // 绝对 URL 指向别的 origin → 拒绝
  assert.throws(
    () => resolveHealthUrl("http://127.0.0.1:8080", "http://evil.example/x"),
    (e: any) => e.code === "INVALID_HEALTH_PATH",
  );
  // 同 origin 的绝对 URL 但内嵌凭据 → 拒绝
  assert.throws(
    () => resolveHealthUrl("http://127.0.0.1:8080", "http://user:pw@127.0.0.1:8080/x"),
    (e: any) => e.code === "INVALID_HEALTH_PATH",
  );
  // 正常相对路径仍可用
  const ok = resolveHealthUrl("http://127.0.0.1:8080", "/health");
  assert.equal(ok.href, "http://127.0.0.1:8080/health");
  // 空 healthPath 回退到 "/"
  assert.equal(resolveHealthUrl("http://127.0.0.1:8080", null).href, "http://127.0.0.1:8080/");
});

test("运维存储：服务器 CRUD + 最新检查联表注入 + 团队隔离", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const s = store.createServer({ teamId: "local", name: "api", baseUrl: "http://127.0.0.1:8080" });
    assert.equal(s.intervalSec, 60);
    assert.equal(s.timeoutMs, 5000);
    assert.equal(s.expectedStatus, 200);
    assert.equal(s.lastStatus, null);

    store.insertCheck(s.id, { status: "up", httpStatus: 200, latencyMs: 12 }, "2026-12-10T00:00:00.000Z");
    store.insertCheck(s.id, { status: "down", httpStatus: null, latencyMs: null, error: "连接拒绝" }, "2026-12-10T00:01:00.000Z");
    const withLast = store.getServer("local", s.id)!;
    assert.equal(withLast.lastStatus, "down");
    assert.equal(withLast.lastCheckedAt, "2026-12-10T00:01:00.000Z");

    // 团队隔离：另一团队不可见
    assert.equal(store.getServer("team-b", s.id), null);
    assert.equal(store.listServers("team-b").length, 0);
    assert.equal(store.listServers("local").length, 1);

    const updated = store.updateServer("local", s.id, { name: "api-2", intervalSec: 30 });
    assert.equal(updated.name, "api-2");
    assert.equal(updated.intervalSec, 30);
    store.deleteServer("local", s.id);
    assert.equal(store.getServer("local", s.id), null);
  } finally {
    db.close();
  }
});

test("运维存储：检查分页 + 保留最近 500 条", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const s = store.createServer({ teamId: "local", name: "x", baseUrl: "http://127.0.0.1:1" });
    for (let i = 0; i < 505; i++) {
      store.insertCheck(s.id, { status: "up", httpStatus: 200, latencyMs: i }, new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString());
    }
    assert.equal(store.listChecks(s.id, 0, 10).total, 505);
    assert.equal(store.listChecks(s.id, 0, 10).checks.length, 10);
    // 倒序：最新在前
    assert.equal(store.listChecks(s.id, 0, 1).checks[0].latencyMs, 504);

    store.runRetention(500, 30);
    assert.equal(store.listChecks(s.id, 0, 1000).total, 500);
    // 保留的是最新的 500 条（latency 5..504）
    assert.equal(store.listChecks(s.id, 0, 1).checks[0].latencyMs, 504);
  } finally {
    db.close();
  }
});

test("运维存储：告警生命周期 + 列表联表 serverName + 30 天回收", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const s = store.createServer({ teamId: "local", name: "srv", baseUrl: "http://127.0.0.1:1" });

    const opened = store.openAlert(s.id, "down", "warning", "连续 3 次失败", "2026-12-10T00:00:00.000Z");
    assert.equal(opened.status, "open");
    store.escalateAlert(opened.id, "critical");
    assert.equal(store.getOpenAlert(s.id, "down")!.severity, "critical");

    const acked = store.ackAlert(opened.id, "me", "2026-12-10T00:01:00.000Z");
    assert.equal(acked!.status, "ack");
    assert.equal(acked!.ackBy, "me");
    // 非 open 不可再 ack
    assert.equal(store.ackAlert(opened.id, "me", "2026-12-10T00:02:00.000Z"), null);

    store.resolveAlert(opened.id, new Date().toISOString());
    assert.equal(store.getOpenAlert(s.id, "down"), null);

    const list = store.listAlerts("local", {});
    assert.equal(list.length, 1);
    assert.equal(list[0].serverName, "srv");

    // 30 天回收：40 天前 resolved 的告警被删
    const old = store.openAlert(s.id, "down", "warning", "old", "2026-01-01T00:00:00.000Z");
    store.resolveAlert(old.id, new Date(Date.now() - 40 * 86400000).toISOString());
    store.runRetention(500, 30);
    assert.equal(store.listAlerts("local", {}).length, 1); // 只剩刚 resolve 的那条
  } finally {
    db.close();
  }
});

test("运维存储：summary 统计与 audit 写入", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    store.createServer({ teamId: "local", name: "a", baseUrl: "http://127.0.0.1:1" });
    const b = store.createServer({ teamId: "local", name: "b", baseUrl: "http://127.0.0.1:2" });
    store.insertCheck(b.id, { status: "down", httpStatus: null, latencyMs: null }, "2026-12-10T00:00:00.000Z");
    store.openAlert(b.id, "down", "critical", "x", "2026-12-10T00:00:00.000Z");
    store.audit("local", "me", "server.create", "server", b.id, "b");

    const sum = store.summary("local");
    assert.equal(sum.total, 2);
    assert.equal(sum.up, 0);
    assert.equal(sum.down, 1);
    assert.equal(sum.unknown, 1);
    assert.equal(sum.openAlerts, 1);
    assert.equal(sum.criticalAlerts, 1);
    assert.equal(sum.lastCheckedAt, "2026-12-10T00:00:00.000Z");

    const audits = (db.prepare(`SELECT * FROM ops_audit WHERE team_id='local'`).all() as any[]);
    assert.equal(audits.length, 1);
    assert.equal(audits[0].action, "server.create");
  } finally {
    db.close();
  }
});

test("运维告警：连续 3 次失败开启 down 告警，恢复后自动 resolved", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const s = store.createServer({ teamId: "local", name: "x", baseUrl: "http://127.0.0.1:1" });
    const now = "2026-12-10T00:00:00.000Z";
    const fail = { status: "down" as const, httpStatus: null, latencyMs: null, error: "连接拒绝" };

    store.insertCheck(s.id, fail, now);
    assert.deepEqual(evaluateAlerts(store, s, store.listChecks(s.id, 0, 1).checks[0], now), []);
    store.insertCheck(s.id, fail, now);
    assert.deepEqual(evaluateAlerts(store, s, store.listChecks(s.id, 0, 1).checks[0], now), []);
    store.insertCheck(s.id, fail, now);
    const opened = evaluateAlerts(store, s, store.listChecks(s.id, 0, 1).checks[0], now);
    assert.equal(opened.length, 1);
    assert.equal(opened[0].type, "down");
    assert.equal(opened[0].severity, "warning");
    assert.equal(store.getOpenAlert(s.id, "down")!.status, "open");

    // 恢复：一次 up 自动 resolved
    store.insertCheck(s.id, { status: "up", httpStatus: 200, latencyMs: 5 }, now);
    const resolved = evaluateAlerts(store, s, store.listChecks(s.id, 0, 1).checks[0], now);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].status, "resolved");
    assert.equal(store.getOpenAlert(s.id, "down"), null);
  } finally {
    db.close();
  }
});

test("运维告警：10 次失败升 critical（同一条告警原地升级）", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const s = store.createServer({ teamId: "local", name: "x", baseUrl: "http://127.0.0.1:1" });
    const now = "2026-12-10T00:00:00.000Z";
    const fail = { status: "down" as const, httpStatus: null, latencyMs: null, error: "x" };
    let last: any;
    for (let i = 0; i < 10; i++) {
      store.insertCheck(s.id, fail, now);
      last = store.listChecks(s.id, 0, 1).checks[0];
      evaluateAlerts(store, s, last, now);
    }
    assert.equal(countConsecutiveFails(store, s.id), 10);
    const alert = store.getOpenAlert(s.id, "down")!;
    assert.equal(alert.severity, "critical");
    // 同一条：未新开
    assert.equal(store.listAlerts("local", { serverId: s.id }).length, 1);
  } finally {
    db.close();
  }
});

test("运维告警：延迟阈值开启 latency 告警，回落自动 resolved", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const s = store.createServer({ teamId: "local", name: "x", baseUrl: "http://127.0.0.1:1", latencyWarnMs: 1000 });
    const now = "2026-12-10T00:00:00.000Z";

    store.insertCheck(s.id, { status: "up", httpStatus: 200, latencyMs: 1200 }, now);
    const opened = evaluateAlerts(store, s, store.listChecks(s.id, 0, 1).checks[0], now);
    assert.equal(opened.length, 1);
    assert.equal(opened[0].type, "latency");
    assert.equal(opened[0].severity, "warning");
    assert.equal(store.getOpenAlert(s.id, "latency")!.status, "open");

    // 延迟回落自动 resolved
    store.insertCheck(s.id, { status: "up", httpStatus: 200, latencyMs: 50 }, now);
    const resolved = evaluateAlerts(store, s, store.listChecks(s.id, 0, 1).checks[0], now);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].status, "resolved");
    assert.equal(store.getOpenAlert(s.id, "latency"), null);
  } finally {
    db.close();
  }
});

test("运维服务：创建校验（NAME/URL/INTERVAL/TIMEOUT/STATUS/重名）与审计", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const svc = new OpsService({ store, checker: new HttpServerChecker(), clock: SystemClock, scheduler: new OpsScheduler() });
    assert.throws(() => svc.createServer({ teamId: "local", name: "", baseUrl: "http://x" }), (e: any) => e.code === "NAME_REQUIRED");
    assert.throws(() => svc.createServer({ teamId: "local", name: "a", baseUrl: "ftp://x" }), (e: any) => e.code === "INVALID_URL");
    assert.throws(() => svc.createServer({ teamId: "local", name: "a", baseUrl: "http://x", intervalSec: 5 }), (e: any) => e.code === "INVALID_INTERVAL");
    assert.throws(() => svc.createServer({ teamId: "local", name: "a", baseUrl: "http://x", timeoutMs: 10 }), (e: any) => e.code === "INVALID_TIMEOUT");
    assert.throws(() => svc.createServer({ teamId: "local", name: "a", baseUrl: "http://x", expectedStatus: 99 }), (e: any) => e.code === "INVALID_STATUS");

    const created = svc.createServer({ teamId: "local", name: "a", baseUrl: "http://127.0.0.1:1" });
    assert.equal(created.name, "a");
    assert.throws(() => svc.createServer({ teamId: "local", name: "a", baseUrl: "http://127.0.0.1:2" }), (e: any) => e.code === "SERVER_NAME_EXISTS");
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM ops_audit`).get() as any).n, 1);
  } finally {
    db.close();
  }
});

test("运维服务：手动检查在途 409，定时检查在途跳过（不重叠）", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const sched = new OpsScheduler();
    const checker = new FakeChecker();
    const svc = new OpsService({ store, checker, clock: SystemClock, scheduler: sched });
    const server = store.createServer({ teamId: "local", name: "s1", baseUrl: "http://127.0.0.1:1" });

    const manual = svc.checkNow("local", server.id, "me"); // 不 await，让其在途
    await new Promise((r) => setTimeout(r, 10));
    // 定时路径：同服务器在途 → 跳过（返回 null）
    assert.equal(await svc.runCheckServer(server), null);
    // 手动路径：在途 → 409
    await assert.rejects(() => svc.checkNow("local", server.id, "me"), (e: any) => e.code === "CHECK_IN_FLIGHT");

    // 释放第一个检查
    checker.pending[0].resolve({ status: "up", httpStatus: 200, latencyMs: 1 });
    const done = await manual;
    assert.equal(done.check.status, "up");
    assert.equal(done.alerts.length, 0);
  } finally {
    db.close();
  }
});

test("运维调度器：reschedule/stopServer 生命周期、单例与重置", () => {
  resetOpsScheduler();
  const s1 = getOpsScheduler();
  assert.equal(getOpsScheduler(), s1); // globalThis 单例
  const server: Server = {
    id: "x", teamId: "local", name: "x", baseUrl: "http://127.0.0.1:1", healthPath: "/",
    tags: [], enabled: true, intervalSec: 15, timeoutMs: 5000, expectedStatus: 200,
    latencyWarnMs: null, createdBy: "me", createdAt: "t", updatedAt: "t",
    lastStatus: null, lastLatencyMs: null, lastCheckedAt: null,
  };
  s1.reschedule(server);
  assert.equal(s1.pendingCount, 1);
  s1.stopServer("x");
  assert.equal(s1.pendingCount, 0);
  s1.reschedule({ ...server, enabled: false });
  assert.equal(s1.pendingCount, 0); // disabled 不起定时器
  s1.reschedule({ ...server, intervalSec: 1 });
  assert.equal(s1.pendingCount, 1); // 1 秒被钳制到 15 秒，但仍起一个定时器
  resetOpsScheduler();
  assert.notEqual(getOpsScheduler(), s1);
  resetOpsScheduler();
});

test("运维服务：ack/resolve 状态机（非 open 不可 ack）", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const svc = new OpsService({ store, checker: new HttpServerChecker(), clock: SystemClock, scheduler: new OpsScheduler() });
    const s = store.createServer({ teamId: "local", name: "x", baseUrl: "http://127.0.0.1:1" });
    const a = store.openAlert(s.id, "down", "warning", "m", "2026-12-10T00:00:00.000Z");
    assert.equal(svc.ackAlert("local", a.id, "me").status, "ack");
    assert.throws(() => svc.ackAlert("local", a.id, "me"), (e: any) => e.code === "ALERT_NOT_OPEN");
    assert.equal(svc.resolveAlert("local", a.id, "me").status, "resolved");
    assert.throws(() => svc.resolveAlert("local", a.id, "me"), (e: any) => e.code === "ALERT_NOT_OPEN");
    assert.equal(actorName({ username: "local" }), "me");
    assert.equal(actorName({ username: "alice" }), "alice");
  } finally {
    db.close();
  }
});

test("运维服务：latencyWarnMs 校验（负值/非整数拒绝）", () => {
  const db = new DatabaseSync(":memory:");
  const sched = new OpsScheduler();
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const svc = new OpsService({ store, checker: new HttpServerChecker(), clock: SystemClock, scheduler: sched });
    assert.throws(() => svc.createServer({ teamId: "local", name: "a", baseUrl: "http://127.0.0.1:1", latencyWarnMs: -1 }), (e: any) => e.code === "INVALID_LATENCY_WARN");
    assert.throws(() => svc.createServer({ teamId: "local", name: "a", baseUrl: "http://127.0.0.1:1", latencyWarnMs: 1.5 }), (e: any) => e.code === "INVALID_LATENCY_WARN");
    const s = svc.createServer({ teamId: "local", name: "a", baseUrl: "http://127.0.0.1:1", latencyWarnMs: 1000 });
    assert.equal(s.latencyWarnMs, 1000);
    assert.throws(() => svc.updateServer("local", s.id, { latencyWarnMs: -5 }, "me"), (e: any) => e.code === "INVALID_LATENCY_WARN");
  } finally {
    sched.stop();
    db.close();
  }
});

test("运维服务：检查途中删除服务器不抛错且不落库", async () => {
  const db = new DatabaseSync(":memory:");
  const sched = new OpsScheduler();
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const checker = new FakeChecker();
    const svc = new OpsService({ store, checker, clock: SystemClock, scheduler: sched });
    const server = store.createServer({ teamId: "local", name: "s1", baseUrl: "http://127.0.0.1:1" });

    const pending = svc.runCheckServer(server); // 不 await，让其在途
    store.deleteServer("local", server.id);     // 检查途中删除
    checker.pending[0].resolve({ status: "up", httpStatus: 200, latencyMs: 1 });
    assert.equal(await pending, null);          // 不抛错，返回 null
    assert.equal(store.listChecks(server.id, 0, 10).total, 0); // 无检查行
  } finally {
    sched.stop();
    db.close();
  }
});

test("运维服务：update/delete 审计记录真实 actor", () => {
  const db = new DatabaseSync(":memory:");
  const sched = new OpsScheduler();
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const svc = new OpsService({ store, checker: new HttpServerChecker(), clock: SystemClock, scheduler: sched });
    const s = store.createServer({ teamId: "local", name: "x", baseUrl: "http://127.0.0.1:1" });
    svc.updateServer("local", s.id, { name: "y" }, "alice");
    svc.deleteServer("local", s.id, "alice");
    const rows = (db.prepare(`SELECT action, actor FROM ops_audit`).all() as any[]);
    assert.equal(rows.find((r) => r.action === "server.update").actor, "alice");
    assert.equal(rows.find((r) => r.action === "server.delete").actor, "alice");
  } finally {
    sched.stop();
    db.close();
  }
});

test("运维 webhook：URL 校验（http/https、无凭据、端口白名单）", () => {
  assert.doesNotThrow(() => validateWebhookUrl("http://127.0.0.1:8080/hook"));
  assert.doesNotThrow(() => validateWebhookUrl("https://example.com/hook"));
  assert.throws(() => validateWebhookUrl("ftp://x/hook"), (e: any) => e.code === "INVALID_URL");
  assert.throws(() => validateWebhookUrl("not-a-url"), (e: any) => e.code === "INVALID_URL");
  assert.throws(() => validateWebhookUrl("http://user:pw@127.0.0.1/hook"), (e: any) => e.code === "INVALID_URL");
  // 与 checker 相同的端口白名单
  const prev = process.env.OPS_ALLOWED_PORTS;
  process.env.OPS_ALLOWED_PORTS = "80,443";
  try {
    assert.throws(() => validateWebhookUrl("http://127.0.0.1:8080/hook"), (e: any) => e.code === "INVALID_URL");
    assert.doesNotThrow(() => validateWebhookUrl("http://127.0.0.1:80/hook"));
  } finally {
    if (prev === undefined) delete process.env.OPS_ALLOWED_PORTS;
    else process.env.OPS_ALLOWED_PORTS = prev;
  }
});

test("运维 webhook：CRUD、事件校验与 secret 不透出", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = OFF;"); // webhook 表 FK 引用 teams，测试库不建身份表
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const sched = new OpsScheduler();
    const svc = new OpsService({ store, checker: new HttpServerChecker(), clock: SystemClock, scheduler: sched });

    assert.throws(() => svc.createWebhook("local", { teamId: "local", name: "", url: "http://x" }, "me"), (e: any) => e.code === "NAME_REQUIRED");
    assert.throws(() => svc.createWebhook("local", { teamId: "local", name: "w", url: "ftp://x" }, "me"), (e: any) => e.code === "INVALID_URL");
    assert.throws(() => svc.createWebhook("local", { teamId: "local", name: "w", url: "http://x", events: ["bad"] as any }, "me"), (e: any) => e.code === "INVALID_EVENTS");

    const w = svc.createWebhook("local", { teamId: "local", name: "w", url: "http://127.0.0.1:1/hook", secret: "s3cret" }, "me");
    assert.equal(w.hasSecret, true);
    assert.ok(!("secret" in (w as any)));
    assert.deepEqual(w.events, ["alert.opened", "alert.escalated", "alert.resolved"]);

    // 落库保留明文 secret（仅供 dispatch），列表视图只透出 hasSecret
    assert.equal(store.getWebhook("local", w.id)!.secret, "s3cret");
    assert.equal(svc.listWebhooks("local")[0].hasSecret, true);

    const updated = svc.updateWebhook("local", w.id, { enabled: false, events: ["alert.opened"] }, "me");
    assert.equal(updated.enabled, false);
    assert.deepEqual(updated.events, ["alert.opened"]);
    assert.equal(store.listEnabledWebhooks("local").length, 0); // 停用后不再列出

    // 清除 secret
    const cleared = svc.updateWebhook("local", w.id, { secret: "" }, "me");
    assert.equal(cleared.hasSecret, false);
    assert.equal(store.getWebhook("local", w.id)!.secret, undefined);

    // 团队隔离
    assert.equal(store.getWebhook("team-b", w.id), null);

    svc.deleteWebhook("local", w.id, "me");
    assert.equal(store.getWebhook("local", w.id), null);
    assert.throws(() => svc.deleteWebhook("local", w.id, "me"), (e: any) => e.code === "WEBHOOK_NOT_FOUND");
  } finally {
    db.close();
  }
});

test("运维 webhook：新开告警推送本地接收器并带 HMAC 签名", async () => {
  const rx = startWebhookReceiver();
  await rx.listen();
  const db = new DatabaseSync(":memory:");
  const sched = new OpsScheduler();
  try {
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const down: CheckResult = { status: "down", httpStatus: null, latencyMs: null, error: "连接拒绝" };
    const svc = new OpsService({ store, checker: new ScriptedChecker([down, down, down]), clock: SystemClock, scheduler: sched });
    const server = store.createServer({ teamId: "local", name: "s1", baseUrl: "http://127.0.0.1:1" });
    svc.createWebhook("local", { teamId: "local", name: "w", url: `http://127.0.0.1:${rx.port()}/hook`, secret: "s3cret" }, "me");

    for (let i = 0; i < 3; i++) await svc.runCheckServer(server);
    await waitFor(() => rx.received.length >= 1);
    // 审计在 fetch 响应后写入；确保审计落库再断言
    await waitFor(() => Number((db.prepare(`SELECT COUNT(*) AS n FROM ops_audit WHERE action='webhook.sent'`).get() as any).n) >= 1);

    assert.equal(rx.received.length, 1);
    const { body, headers, payload } = rx.received[0];
    assert.equal(payload.event, "alert.opened");
    assert.equal(payload.serverName, "s1");
    assert.equal(payload.alertType, "down");
    assert.equal(headers["x-devflow-signature"], `sha256=${hmacSha256("s3cret", body)}`);
  } finally {
    sched.stop();
    await rx.close();
    db.close();
  }
});

test("运维 webhook：禁用 webhook 不推送", async () => {
  const rx = startWebhookReceiver();
  await rx.listen();
  const db = new DatabaseSync(":memory:");
  const sched = new OpsScheduler();
  try {
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const down: CheckResult = { status: "down", httpStatus: null, latencyMs: null, error: "x" };
    const svc = new OpsService({ store, checker: new ScriptedChecker([down, down, down]), clock: SystemClock, scheduler: sched });
    const server = store.createServer({ teamId: "local", name: "s1", baseUrl: "http://127.0.0.1:1" });
    svc.createWebhook("local", { teamId: "local", name: "w", url: `http://127.0.0.1:${rx.port()}/hook`, enabled: false }, "me");

    for (let i = 0; i < 3; i++) await svc.runCheckServer(server);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(rx.received.length, 0);
  } finally {
    sched.stop();
    await rx.close();
    db.close();
  }
});

test("运维 webhook：不可达 webhook 不破坏检查（审计 webhook.failed）", async () => {
  const db = new DatabaseSync(":memory:");
  const sched = new OpsScheduler();
  try {
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const down: CheckResult = { status: "down", httpStatus: null, latencyMs: null, error: "x" };
    const svc = new OpsService({ store, checker: new ScriptedChecker([down, down, down]), clock: SystemClock, scheduler: sched });
    const server = store.createServer({ teamId: "local", name: "s1", baseUrl: "http://127.0.0.1:1" });
    svc.createWebhook("local", { teamId: "local", name: "w", url: "http://127.0.0.1:1/hook" }, "me");

    for (let i = 0; i < 3; i++) {
      const r = await svc.runCheckServer(server);
      assert.ok(r && r.check.status === "down"); // 检查不受 webhook 失败影响
    }
    await waitFor(() => Number((db.prepare(`SELECT COUNT(*) AS n FROM ops_audit WHERE action='webhook.failed'`).get() as any).n) >= 1);
    assert.equal(store.getOpenAlert(server.id, "down")?.status, "open");
  } finally {
    sched.stop();
    db.close();
  }
});

test("运维 webhook：告警恢复推送 alert.resolved", async () => {
  const rx = startWebhookReceiver();
  await rx.listen();
  const db = new DatabaseSync(":memory:");
  const sched = new OpsScheduler();
  try {
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const down: CheckResult = { status: "down", httpStatus: null, latencyMs: null, error: "x" };
    const up: CheckResult = { status: "up", httpStatus: 200, latencyMs: 5 };
    const svc = new OpsService({ store, checker: new ScriptedChecker([down, down, down, up]), clock: SystemClock, scheduler: sched });
    const server = store.createServer({ teamId: "local", name: "s1", baseUrl: "http://127.0.0.1:1" });
    svc.createWebhook("local", { teamId: "local", name: "w", url: `http://127.0.0.1:${rx.port()}/hook` }, "me");

    for (let i = 0; i < 4; i++) await svc.runCheckServer(server);
    await waitFor(() => rx.received.length >= 2);

    const events = rx.received.map((r) => r.payload.event);
    assert.ok(events.includes("alert.opened"));
    assert.ok(events.includes("alert.resolved"));
  } finally {
    sched.stop();
    await rx.close();
    db.close();
  }
});

test("运维统计：up/down/timeout 计数与延迟平均/P95", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const s = store.createServer({ teamId: "local", name: "s", baseUrl: "http://127.0.0.1:1" });
    const since = "2026-12-10T00:00:00.000Z";
    const t = (sec: number) => new Date(Date.parse(since) + sec * 1000).toISOString();
    const latencies = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    latencies.forEach((l, i) => store.insertCheck(s.id, { status: "up", httpStatus: 200, latencyMs: l }, t(i)));
    store.insertCheck(s.id, { status: "down", httpStatus: 500, latencyMs: 5 }, t(11));
    store.insertCheck(s.id, { status: "down", httpStatus: null, latencyMs: null }, t(12));
    store.insertCheck(s.id, { status: "timeout", httpStatus: null, latencyMs: null }, t(13));

    const stats = store.serverStats(s.id, since);
    assert.equal(stats.total, 13);
    assert.equal(stats.up, 10);
    assert.equal(stats.down, 2);
    assert.equal(stats.timeout, 1);
    assert.equal(stats.uptimePct, Math.round((10 / 13) * 10000) / 100);
    assert.equal(stats.avgLatencyMs, Math.round((latencies.reduce((a, b) => a + b, 0) + 5) / 11));
    assert.equal(stats.p95LatencyMs, 100); // 排序后第 11/11 个
  } finally {
    db.close();
  }
});

test("运维统计：窗口过滤（since 之后才计入）与空窗口", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const s = store.createServer({ teamId: "local", name: "s", baseUrl: "http://127.0.0.1:1" });
    const base = Date.parse("2026-12-10T00:00:00.000Z");
    store.insertCheck(s.id, { status: "up", httpStatus: 200, latencyMs: 10 }, new Date(base - 1000).toISOString());
    store.insertCheck(s.id, { status: "down", httpStatus: null, latencyMs: null }, new Date(base + 1000).toISOString());
    const since = new Date(base).toISOString();

    const stats = store.serverStats(s.id, since);
    assert.equal(stats.total, 1);
    assert.equal(stats.down, 1);
    assert.equal(stats.uptimePct, 0);
    assert.equal(stats.avgLatencyMs, null);

    const empty = store.serverStats("nope", since);
    assert.equal(empty.total, 0);
    assert.equal(empty.uptimePct, 0);
    assert.equal(empty.avgLatencyMs, null);
    assert.equal(empty.p95LatencyMs, null);
  } finally {
    db.close();
  }
});

test("运维统计：跨团队 404、窗口解析与响应形状", () => {
  const db = new DatabaseSync(":memory:");
  const sched = new OpsScheduler();
  try {
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const svc = new OpsService({ store, checker: new HttpServerChecker(), clock: SystemClock, scheduler: sched });
    const s = store.createServer({ teamId: "local", name: "s", baseUrl: "http://127.0.0.1:1" });
    const since = new Date().toISOString();

    const stats = svc.getServerStats("local", s.id, since);
    assert.deepEqual(
      Object.keys(stats).sort(),
      ["avgLatencyMs", "down", "p95LatencyMs", "since", "timeout", "total", "up", "uptimePct"].sort(),
    );
    assert.equal(stats.since, since);
    assert.throws(() => svc.getServerStats("team-b", s.id, since), (e: any) => e.code === "SERVER_NOT_FOUND");

    assert.equal(parseStatsWindow("7d").window, "7d");
    assert.equal(parseStatsWindow("30d").window, "30d");
    assert.equal(parseStatsWindow("bogus").window, "24h");
    assert.equal(parseStatsWindow(null).window, "24h");
    assert.equal(parseStatsWindow("__proto__").window, "24h");
    assert.equal(parseStatsWindow("constructor").window, "24h");
    assert.ok(parseStatsWindow("7d").sinceIso < new Date().toISOString());
  } finally {
    sched.stop();
    db.close();
  }
});

test("运维 webhook：auth-off 本地团队满足 FK（foreign_keys=ON 可建 webhook）", () => {
  const db = new DatabaseSync(":memory:");
  try {
    // 默认 foreign_keys=ON；建最小 flow 表 + 身份表（含 local 团队）+ ops 表（ops_webhooks FK teams）
    db.exec(`CREATE TABLE requirements (id TEXT PRIMARY KEY, title TEXT, team_id TEXT, owner_user_id TEXT);`);
    migrateIdentity(db);
    migrateOps(db);
    const store = new SqliteOpsStore(db);
    const sched = new OpsScheduler();
    const svc = new OpsService({ store, checker: new HttpServerChecker(), clock: SystemClock, scheduler: sched });

    const w = svc.createWebhook("local", { teamId: "local", name: "w", url: "http://127.0.0.1:1/hook" }, "me");
    assert.equal(w.teamId, "local");
    assert.ok(store.getWebhook("local", w.id));
    assert.equal(store.getWebhook("other", w.id), null);
  } finally {
    db.close();
  }
});

test("运维 webhook：重定向（302）视为失败且不跟随", async () => {
  let requests = 0;
  const http = createHttpServer((_req, res) => {
    requests += 1;
    res.writeHead(302, { Location: "http://127.0.0.1:1/evil" });
    res.end();
  });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  const db = new DatabaseSync(":memory:");
  const sched = new OpsScheduler();
  try {
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(OPS_SCHEMA_SQL);
    const store = new SqliteOpsStore(db);
    const down: CheckResult = { status: "down", httpStatus: null, latencyMs: null, error: "x" };
    const svc = new OpsService({ store, checker: new ScriptedChecker([down, down, down]), clock: SystemClock, scheduler: sched });
    const server = store.createServer({ teamId: "local", name: "s1", baseUrl: "http://127.0.0.1:1" });
    const port = (http.address() as { port: number }).port;
    svc.createWebhook("local", { teamId: "local", name: "w", url: `http://127.0.0.1:${port}/hook` }, "me");

    for (let i = 0; i < 3; i++) await svc.runCheckServer(server);
    await waitFor(() => Number((db.prepare(`SELECT COUNT(*) AS n FROM ops_audit WHERE action='webhook.failed'`).get() as any).n) >= 1);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(requests, 1); // 不跟随重定向：只发了一次请求
    const failed = (db.prepare(`SELECT detail FROM ops_audit WHERE action='webhook.failed'`).get() as any) as { detail: string };
    assert.match(failed.detail, /HTTP 302/);
  } finally {
    sched.stop();
    await new Promise<void>((r) => http.close(() => r()));
    db.close();
  }
});
