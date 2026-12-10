// lib/devflow/lock.ts
// 单写者：同一需求的写操作串行执行。进程内锁，MVP 单实例假设。

const chains = new Map<string, Promise<unknown>>();

export function withRequirementLock<T>(
  requirementId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = chains.get(requirementId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  // 防止 rejection 卡住后续任务
  chains.set(
    requirementId,
    next.then(
      () => undefined,
      () => undefined,
    ),
  );
  return next;
}

/**
 * 流式场景用的可释放锁：拿到锁后执行 generator，结束后必须调用 release。
 * 与 withRequirementLock 共用同一条队列，保证同一需求的写操作串行。
 */
export async function acquireRequirementLock(
  requirementId: string,
): Promise<() => void> {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const prev = chains.get(requirementId) ?? Promise.resolve();
  chains.set(
    requirementId,
    prev.then(() => gate),
  );
  await prev;
  return () => release();
}
