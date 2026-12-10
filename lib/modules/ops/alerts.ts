// lib/modules/ops/alerts.ts
// 告警状态机：连续失败计数、开 down 告警、升 critical、恢复自动 resolved、延迟阈值。
// 纯函数式（只依赖 OpsStore 端口），每次检查入库后由 service 调用。
import { OpsStore, Server, ServerAlert, ServerCheck } from "../../core/ports";
import { FAILS_TO_CRITICAL, FAILS_TO_OPEN } from "./constants";

/** 从库推导：最近若干条检查里「从最新往前连续非 up」的条数（重启安全）。 */
export function countConsecutiveFails(store: OpsStore, serverId: string): number {
  const recent = store.lastNChecks(serverId, FAILS_TO_CRITICAL);
  let n = 0;
  for (const c of recent) {
    if (c.status === "up") break;
    n += 1;
  }
  return n;
}

/** 每次检查入库后求值；返回「本次新开 / 升级 / 自动恢复」的告警（供 API 响应）。 */
export function evaluateAlerts(
  store: OpsStore,
  server: Server,
  check: ServerCheck,
  now: string,
): ServerAlert[] {
  const changed: ServerAlert[] = [];

  if (check.status === "up") {
    const downAlert = store.getOpenAlert(server.id, "down");
    if (downAlert) {
      store.resolveAlert(downAlert.id, now);
      changed.push({ ...downAlert, status: "resolved", resolvedAt: now });
    }
    if (server.latencyWarnMs != null && check.latencyMs != null) {
      const lat = store.getOpenAlert(server.id, "latency");
      if (check.latencyMs > server.latencyWarnMs) {
        if (!lat) {
          const opened = store.openAlert(
            server.id,
            "latency",
            "warning",
            `延迟 ${check.latencyMs}ms > ${server.latencyWarnMs}ms`,
            now,
          );
          changed.push(opened);
        } else {
          store.updateAlertMessage(lat.id, `延迟 ${check.latencyMs}ms > ${server.latencyWarnMs}ms`);
        }
      } else if (lat) {
        store.resolveAlert(lat.id, now);
        changed.push({ ...lat, status: "resolved", resolvedAt: now });
      }
    }
    return changed;
  }

  // down / timeout
  const fails = countConsecutiveFails(store, server.id);
  const downAlert = store.getOpenAlert(server.id, "down");
  if (!downAlert) {
    if (fails >= FAILS_TO_OPEN) {
      const opened = store.openAlert(
        server.id,
        "down",
        "warning",
        `连续 ${FAILS_TO_OPEN} 次失败（最近：${check.error ?? "检查失败"}）`,
        now,
      );
      changed.push(opened);
    }
  } else if (fails >= FAILS_TO_CRITICAL && downAlert.severity !== "critical") {
    store.escalateAlert(downAlert.id, "critical");
    changed.push({ ...downAlert, severity: "critical" });
  }
  return changed;
}
