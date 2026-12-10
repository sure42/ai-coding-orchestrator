// lib/modules/ops/scheduler.ts
// 进程内调度器：每服务器一个 timer（interval 钳制 >=15s，首次触发加抖动），
// 不重叠（in-flight 集合），globalThis 单例规避 Next dev 热更新重复实例。
import { Server } from "../../core/ports";
import { MIN_INTERVAL_SEC, RETENTION_EVERY_MS } from "./constants";

/** service 依赖的调度器端口（便于测试注入）。 */
export interface SchedulerPort {
  start(servers: Server[]): void;
  stop(): void;
  reschedule(server: Server): void;
  stopServer(serverId: string): void;
  /** 尝试占用某服务器检查权；已被占用返回 false。 */
  tryAcquire(serverId: string): boolean;
  release(serverId: string): void;
}

export const noopScheduler: SchedulerPort = {
  start() {}, stop() {}, reschedule() {}, stopServer() {},
  tryAcquire() { return true; }, release() {},
};

export class OpsScheduler implements SchedulerPort {
  /** 由组装层注入：执行一次检查（内部自行处理 in-flight 跳过/409）。 */
  runCheck: (server: Server) => Promise<void> = async () => {};
  /** 由组装层注入：保留清理。 */
  runRetention: () => void = () => {};

  private timers = new Map<string, ReturnType<typeof setInterval>>();
  private retentionTimer: ReturnType<typeof setInterval> | null = null;
  private inFlight = new Set<string>();

  get pendingCount(): number {
    return this.timers.size;
  }

  /** 启动：为所有已启用服务器起定时器 + 起保留清理定时器；重复 start 先 stop。 */
  start(servers: Server[]): void {
    this.stop();
    for (const s of servers) this.reschedule(s);
    this.retentionTimer = setInterval(() => this.runRetention(), RETENTION_EVERY_MS);
    this.retentionTimer.unref?.();
  }

  stop(): void {
    for (const t of this.timers.values()) clearInterval(t);
    this.timers.clear();
    if (this.retentionTimer) {
      clearInterval(this.retentionTimer);
      this.retentionTimer = null;
    }
  }

  /** 每服务器一个 timer：先清旧；enabled=false 时移除；首次触发加抖动。 */
  reschedule(server: Server): void {
    this.stopServer(server.id);
    if (!server.enabled) return;
    const intervalSec = Math.max(MIN_INTERVAL_SEC, Math.trunc(server.intervalSec) || MIN_INTERVAL_SEC);
    const intervalMs = intervalSec * 1000;
    const jitterMs = Math.floor(Math.random() * intervalMs);
    const first = setTimeout(() => {
      this.timers.delete(server.id);
      void this.tick(server);
      const iv = setInterval(() => void this.tick(server), intervalMs);
      iv.unref?.();
      this.timers.set(server.id, iv);
    }, jitterMs);
    first.unref?.();
    this.timers.set(server.id, first);
  }

  stopServer(serverId: string): void {
    const t = this.timers.get(serverId);
    if (t) {
      clearInterval(t);
      clearTimeout(t);
      this.timers.delete(serverId);
    }
  }

  tryAcquire(serverId: string): boolean {
    if (this.inFlight.has(serverId)) return false;
    this.inFlight.add(serverId);
    return true;
  }

  release(serverId: string): void {
    this.inFlight.delete(serverId);
  }

  private async tick(server: Server): Promise<void> {
    await this.runCheck(server); // 跳过/409 逻辑在 service.runCheckServer 内统一处理
  }
}

declare global {
  // eslint-disable-next-line no-var
  var __devflowOpsScheduler: OpsScheduler | undefined;
}

/** 幂等返回进程内单例（规避 Next dev 热更新重复实例）。 */
export function getOpsScheduler(): OpsScheduler {
  if (!globalThis.__devflowOpsScheduler) {
    globalThis.__devflowOpsScheduler = new OpsScheduler();
  }
  return globalThis.__devflowOpsScheduler;
}

export function resetOpsScheduler(): void {
  globalThis.__devflowOpsScheduler?.stop();
  globalThis.__devflowOpsScheduler = undefined;
}
