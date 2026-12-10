// lib/adapters/sse/eventBus.ts
// EventBusPort 适配器：薄封装 lib/devflow/events（进程内 SSE 事件总线），不产生行为差异。
import type { DevflowEvent, EventBusPort } from "../../core/ports";
import { publish as devflowPublish, subscribe as devflowSubscribe } from "../../devflow/events";

export const eventBus: EventBusPort = {
  subscribe(requirementId: string | "global", fn: (e: DevflowEvent) => void) {
    return devflowSubscribe(requirementId, fn);
  },
  publish(e: DevflowEvent) {
    devflowPublish(e);
  },
};
