// lib/devflow/runRegistry.ts
// 进程内 AgentRun 中止注册表：runId → AbortController。
// 单进程假设；服务重启时 repo 会把 running 标为 failed。

const controllers = new Map<string, AbortController>();

export function registerRun(runId: string): AbortController {
  const controller = new AbortController();
  controllers.set(runId, controller);
  return controller;
}

export function abortRun(runId: string): boolean {
  const controller = controllers.get(runId);
  if (!controller) return false;
  controller.abort();
  return true;
}

export function unregisterRun(runId: string): void {
  controllers.delete(runId);
}

export function hasActiveRuns(): boolean {
  return controllers.size > 0;
}
