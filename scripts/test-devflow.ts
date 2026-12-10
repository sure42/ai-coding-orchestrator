// 核心自测（TDD）：九阶段状态机 / 产物版本 / 契约 / 图 / 变更集 / 双写。
// 运行：pnpm exec tsx --test scripts/test-devflow.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  readdirSync,
  truncateSync,
  writeFileSync,
  mkdirSync,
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
