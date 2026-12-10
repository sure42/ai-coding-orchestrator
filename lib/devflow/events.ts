// lib/devflow/events.ts
// 进程内 SSE 事件总线：按需求订阅；global 订阅接收全部事件。

export type DevflowEvent = {
  type: string;
  requirementId?: string;
  [key: string]: unknown;
};

type Subscriber = (event: DevflowEvent) => void;

const subscribers = new Map<string, Set<Subscriber>>();

export function subscribe(
  requirementId: string | "global",
  fn: Subscriber,
): () => void {
  let set = subscribers.get(requirementId);
  if (!set) {
    set = new Set();
    subscribers.set(requirementId, set);
  }
  set.add(fn);
  return () => {
    set!.delete(fn);
    if (!set!.size) subscribers.delete(requirementId);
  };
}

export function publish(event: DevflowEvent): void {
  if (event.requirementId) {
    for (const fn of subscribers.get(event.requirementId) ?? []) fn(event);
  }
  for (const fn of subscribers.get("global") ?? []) fn(event);
}
