// lib/devflow/config.ts
// 控制台运行配置：适配器 / 实现模式 / 并发 / 修复轮次 / 路径。
// 配置来源：环境变量 > config/devflow.json > 内置默认。

import { promises as fs } from "node:fs";
import * as path from "node:path";
import { AgentAdapterKind } from "./types";

export interface DevflowConfig {
  adapter: AgentAdapterKind;
  implementMode: "single" | "intent-loop";
  intentMaxAttempts: number;
  reviewConcurrency: number;
  fixRounds: number;
  changesetMaxBytes: number;
  ccBin: string;
  dbPath: string;
  workspaceRoot: string;
}

export const DEFAULTS: DevflowConfig = {
  adapter: "mock",
  implementMode: "intent-loop",
  intentMaxAttempts: 2,
  reviewConcurrency: 3,
  fixRounds: 3,
  changesetMaxBytes: 200 * 1024,
  ccBin: "claude",
  dbPath: "./data/devflow.db",
  workspaceRoot: "./workspace",
};

export async function loadDevflowConfig(): Promise<DevflowConfig> {
  const ext = await readJson<Partial<DevflowConfig>>(configPath());
  const env = process.env;
  return {
    ...DEFAULTS,
    ...(ext ?? {}),
    adapter:
      (env.AGENT_ADAPTER as AgentAdapterKind | undefined) ??
      ext?.adapter ??
      DEFAULTS.adapter,
    ccBin: env.CC_BIN ?? ext?.ccBin ?? DEFAULTS.ccBin,
    dbPath: env.DEVFLOW_DB ?? ext?.dbPath ?? DEFAULTS.dbPath,
    workspaceRoot:
      env.WORKSPACE_ROOT ??
      // 旧编排台的 STORAGE_ROOT 作为兼容别名（新变量优先）
      env.STORAGE_ROOT ??
      ext?.workspaceRoot ??
      DEFAULTS.workspaceRoot,
  };
}

export async function saveDevflowConfig(
  patch: Partial<DevflowConfig>,
): Promise<DevflowConfig> {
  const current = await loadDevflowConfig();
  const next: DevflowConfig = { ...current };
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined && v !== null && v !== "") {
      (next as any)[k] = v;
    }
  }
  // 服务端 clamp，避免 API 直接写入让流程不可用的数值
  const num = (v: unknown, min: number, max: number, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n)
      ? Math.min(max, Math.max(min, Math.trunc(n)))
      : fallback;
  };
  next.intentMaxAttempts = num(next.intentMaxAttempts, 1, 5, DEFAULTS.intentMaxAttempts);
  next.reviewConcurrency = num(next.reviewConcurrency, 1, 3, DEFAULTS.reviewConcurrency);
  next.fixRounds = num(next.fixRounds, 0, 10, DEFAULTS.fixRounds);
  next.changesetMaxBytes = num(
    next.changesetMaxBytes,
    1024,
    10 * 1024 * 1024,
    DEFAULTS.changesetMaxBytes,
  );
  if (next.implementMode !== "single" && next.implementMode !== "intent-loop") {
    next.implementMode = DEFAULTS.implementMode;
  }
  if (next.adapter !== "mock" && next.adapter !== "claude-cli") {
    next.adapter = DEFAULTS.adapter;
  }
  await fs.mkdir(path.dirname(configPath()), { recursive: true });
  await fs.writeFile(
    configPath(),
    JSON.stringify(
      {
        adapter: next.adapter,
        implementMode: next.implementMode,
        intentMaxAttempts: next.intentMaxAttempts,
        reviewConcurrency: next.reviewConcurrency,
        fixRounds: next.fixRounds,
        changesetMaxBytes: next.changesetMaxBytes,
        ccBin: next.ccBin,
        dbPath: next.dbPath,
        workspaceRoot: next.workspaceRoot,
      },
      null,
      2,
    ),
    "utf8",
  );
  return next;
}

export function resolveDbPath(cfg: DevflowConfig): string {
  return path.isAbsolute(cfg.dbPath)
    ? cfg.dbPath
    : path.join(/*turbopackIgnore: true*/ process.cwd(), cfg.dbPath);
}

export function resolveWorkspaceRoot(cfg: DevflowConfig): string {
  return path.isAbsolute(cfg.workspaceRoot)
    ? cfg.workspaceRoot
    : path.join(/*turbopackIgnore: true*/ process.cwd(), cfg.workspaceRoot);
}

function configPath(): string {
  return path.join(/*turbopackIgnore: true*/ process.cwd(), "config", "devflow.json");
}

async function readJson<T>(p: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(p, "utf8")) as T;
  } catch {
    return null;
  }
}
