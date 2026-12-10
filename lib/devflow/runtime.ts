// lib/devflow/runtime.ts
// 进程内单例：配置 → SQLite 仓储 → 编排引擎。

import {
  DevflowConfig,
  loadDevflowConfig,
  resolveDbPath,
  resolveWorkspaceRoot,
} from "./config";
import { DevflowEngine } from "./engine";
import { createRepository, Repository } from "./repo";
import { recoverStaleVerificationJobs } from "../modules/verification/schema";
import { resetVerificationService } from "../modules/verification/service";
import { bootstrapIdentity } from "../modules/identity/schema";
import { getAuthMode } from "../modules/identity/config";
import { resetIdentityService } from "../modules/identity/auth";
import { resetOpsService } from "../modules/ops/service";
import { resetOpsScheduler } from "../modules/ops/scheduler";

let repo: Repository | null = null;
let engine: DevflowEngine | null = null;
let config: DevflowConfig | null = null;
let currentKey = "";

export async function getDevflowConfig(): Promise<DevflowConfig> {
  if (!config) config = await loadDevflowConfig();
  return config;
}

export async function getRepository(): Promise<Repository> {
  const cfg = await getDevflowConfig();
  const key = `${resolveDbPath(cfg)}|${resolveWorkspaceRoot(cfg)}`;
  if (!repo || key !== currentKey) {
    repo?.close();
    repo = createRepository({
      dbPath: resolveDbPath(cfg),
      workspaceRoot: resolveWorkspaceRoot(cfg),
    });
    // 只有服务启动/重建 runtime 时清理遗留 running；导入脚本不会误杀服务中的运行
    repo.recoverStaleRuns();
    recoverStaleVerificationJobs(repo.database);
    bootstrapIdentity(repo.database, getAuthMode() === "on");
    currentKey = key;
    engine = null;
  }
  return repo;
}

export async function getEngine(): Promise<DevflowEngine> {
  const repository = await getRepository();
  const cfg = await getDevflowConfig();
  if (!engine) engine = new DevflowEngine(repository, cfg);
  return engine;
}

/** 设置变更后清空缓存，下次请求重新加载 */
export function resetRuntime(): void {
  // 先清掉验证服务单例：它包装了下面要关闭的同一个 DatabaseSync，避免残留已关闭连接
  resetVerificationService();
  // 身份服务单例同样包装了将要关闭的 DatabaseSync，须在关闭 repo 前清空
  resetIdentityService();
  // 先停调度器（其回调闭包引用旧 service/store），再清 service 单例，最后关数据库
  resetOpsScheduler();
  resetOpsService();
  repo?.close();
  repo = null;
  engine = null;
  config = null;
  currentKey = "";
}
