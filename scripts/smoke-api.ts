// API 冒烟：对已启动的服务跑一遍 0→8（Mock 适配器）。
// 用法：BASE_URL=http://127.0.0.1:3100 pnpm exec tsx scripts/smoke-api.ts
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { execFileSync } from "node:child_process";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3100";

async function api<T = any>(
  pathname: string,
  init?: RequestInit,
): Promise<T> {
  const res = await fetch(`${BASE}${pathname}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    throw new Error(`${init?.method ?? "GET"} ${pathname} → ${res.status}: ${text}`);
  }
  return data as T;
}

async function streamAgent(requirementId: string, stage: number) {
  const res = await fetch(`${BASE}/api/requirements/${requirementId}/agent-runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ stage, adapter: "mock" }),
  });
  if (!res.ok || !res.body) {
    throw new Error(`agent-runs stage ${stage} → ${res.status}: ${await res.text()}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events: any[] = [];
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
        const ev = JSON.parse(line);
        events.push(ev);
        if (ev.type === "error") throw new Error(`stage ${stage} error: ${ev.message}`);
      }
      idx = buffer.indexOf("\n\n");
    }
  }
  return events;
}

async function streamVerification(requirementId: string, stage: number, commandKey: string) {
  const res = await fetch(`${BASE}/api/requirements/${requirementId}/verifications`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ stage, commandKey }),
  });
  if (!res.ok || !res.body) {
    throw new Error(`verifications stage ${stage} → ${res.status}: ${await res.text()}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events: any[] = [];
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
        const ev = JSON.parse(line);
        events.push(ev);
        if (ev.type === "error") throw new Error(`verification error: ${ev.message}`);
      }
      idx = buffer.indexOf("\n\n");
    }
  }
  return events;
}

async function verifySmoke(requirementId: string) {
  const cmds = await api<any>(`/api/requirements/${requirementId}/verifications/commands`);
  if (!Array.isArray(cmds.commands) || cmds.commands.length === 0) throw new Error("验证命令列表为空");
  const events = await streamVerification(requirementId, 5, "typecheck");
  const done = events.find((e) => e.type === "job_done");
  if (!done || done.status !== "succeeded") {
    throw new Error(`验证作业未成功: ${JSON.stringify(done)}`);
  }
  const jobs = await api<any>(`/api/requirements/${requirementId}/verifications?stage=5`);
  const jobId = jobs.jobs[0].id;
  const logs = await api<any>(`/api/requirements/${requirementId}/verifications/${jobId}/logs?offset=0&limit=50`);
  if (!Array.isArray(logs.lines) || logs.lines.length === 0) throw new Error("验证日志为空");
  console.log(`  验证作业：${done.status} · 日志 ${logs.total} 行`);
}

async function checkManualChecklist(requirementId: string) {
  const detail = await api(`/api/requirements/${requirementId}`);
  const checklist = (detail.artifacts as any[])
    .filter((a) => a.type === "manual_test_checklist")
    .sort((a, b) => b.version - a.version)[0];
  if (!checklist) return;
  const content = String(checklist.content).replace(/\[\s*\]/g, "[x]");
  if (content === checklist.content) return;
  await api(`/api/requirements/${requirementId}/artifacts/${checklist.id}`, {
    method: "PATCH",
    body: JSON.stringify({ content }),
  });
  console.log("  人工验证清单已模拟人工勾选");
}

async function checkpoint(requirementId: string, stage: number, body: any) {
  return api(`/api/requirements/${requirementId}/stages/${stage}/checkpoint`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

async function main() {
  const title = `API 冒烟 ${new Date().toISOString().slice(11, 19)}`;
  // 临时 repoDir：让验证作业 typecheck 能跑 pnpm typecheck（脚本里换成 node -e）
  const repoDir = mkdtempSync(path.join(tmpdir(), "devflow-smoke-repo-"));
  writeFileSync(
    path.join(repoDir, "package.json"),
    JSON.stringify({
      name: "smoke",
      version: "0.0.0",
      scripts: { typecheck: "node -e \"console.log('smoke-ok')\"" },
    }),
    "utf8",
  );
  // Mock 全链路在阶段 3 采集变更集需要 git 仓库，把临时目录初始化为 git 仓库
  execFileSync("git", ["init", "-q"], { cwd: repoDir, windowsHide: true });
  const created = await api("/api/requirements", {
    method: "POST",
    body: JSON.stringify({
      title,
      rawInput: "验证九阶段控制台 API 全链路：Mock 适配器从阶段 0 走到阶段 8",
      repoDir,
    }),
  });
  const id = created.requirement.id as string;
  console.log(`创建需求：${id} ${title}`);

  const gates: Record<number, any> = {
    0: {},
    2: {},
    3: {},
    4: {},
    5: { ac: true, smoke: true, regression: true, regressionFinalCode: true },
    6: { manualTestAllChecked: true, noUnhandledItems: true },
    7: { releaseApproved: true },
    8: { codeMerged: true, sqlCompliant: true },
  };

  for (let stage = 0; stage <= 8; stage++) {
    const events = await streamAgent(id, stage);
    if (stage === 5) {
      await verifySmoke(id);
    }
    if (stage === 0) {
      const runs = await api<any[]>(`/api/requirements/${id}/agent-runs`);
      const run0 = runs.filter((r) => r.stage === 0).at(-1);
      if (!run0) throw new Error("阶段 0 没有运行记录");
      const runDetail = await api<any>(
        `/api/requirements/${id}/agent-runs/${run0.id}`,
      );
      if (!runDetail.input || !runDetail.output) {
        throw new Error("运行输入/输出未落盘");
      }
      const page = await api<any>(
        `/api/requirements/${id}/agent-runs/${run0.id}/events?limit=100`,
      );
      if (!Array.isArray(page.events) || page.events.length === 0) {
        throw new Error("运行事件流为空");
      }
      console.log(
        `  运行回放：输入 ${runDetail.input.length} 字 / 事件 ${page.total} 条 / 产物 ${runDetail.artifacts.length} 份`,
      );
    }
    const artifacts = events.filter((e) => e.type === "artifact").length;
    console.log(
      `阶段 ${stage} 运行完成：${events.length} 个事件 / ${artifacts} 份产物`,
    );
    if (gates[stage]) {
      if (stage === 6) await checkManualChecklist(id);
      const cp = await checkpoint(id, stage, {
        decision: "approved",
        note: "API 冒烟自动签字",
        gate: Object.keys(gates[stage]).length ? gates[stage] : undefined,
      });
      console.log(`  卡点通过：${cp.stage.status} → 需求阶段 ${cp.requirement.currentStage}`);
    } else {
      console.log("  无卡点，阶段自动推进");
    }
  }

  const detail = await api(`/api/requirements/${id}`);
  const graph = await api(`/api/requirements/${id}/graph`);
  console.log(`\n最终状态：${detail.requirement.status} / 阶段 ${detail.requirement.currentStage}`);
  console.log(
    `产物 ${detail.artifacts.length} 份 / 卡点 ${detail.checkpoints.length} 次 / 运行 ${detail.agentRuns.length} 次 / 图 ${graph.nodes.length} 节点 ${graph.edges.length} 边`,
  );
  console.log(`工作区：${detail.requirement.workspaceDir}`);
  if (detail.requirement.status !== "completed") {
    throw new Error("需求未完成");
  }
  rmSync(repoDir, { recursive: true, force: true });
  console.log("\nAPI 冒烟通过 ✅");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
