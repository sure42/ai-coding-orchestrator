// 运维 API 冒烟：起临时 node:http 目标服务 → 建服务器 → 检查 up → 停服务 → 3 次失败开告警 → ack/resolve → 汇总 → 清理。
// 用法：BASE_URL=http://localhost:3100 pnpm exec tsx scripts/smoke-ops-api.ts
import { createServer, Server as HttpServer } from "node:http";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3100";

interface ApiResult<T> {
  status: number;
  data: T;
}

async function api<T = any>(pathname: string, init?: RequestInit): Promise<ApiResult<T>> {
  const res = await fetch(`${BASE}${pathname}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  let data: any = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`${init?.method ?? "GET"} ${pathname} → 非 JSON 响应：${text.slice(0, 200)}`);
    }
  }
  if (!res.ok) throw new Error(`${init?.method ?? "GET"} ${pathname} → ${res.status}: ${text}`);
  return { status: res.status, data: data as T };
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

async function main() {
  // 1) 临时目标服务（同机，127.0.0.1 临时端口）
  const target: HttpServer = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("ok");
  });
  await new Promise<void>((r) => target.listen(0, "127.0.0.1", r));
  const port = (target.address() as { port: number }).port;
  const targetUrl = `http://127.0.0.1:${port}`;
  console.log(`临时目标服务：${targetUrl}`);

  // 2) 建服务器 → 201
  const created = await api<any>("/api/servers", {
    method: "POST",
    body: JSON.stringify({
      name: `ops-smoke-${Date.now()}`,
      baseUrl: targetUrl,
      healthPath: "/",
      intervalSec: 60,
      timeoutMs: 2000,
      expectedStatus: 200,
    }),
  });
  assert(created.status === 201, `创建应返回 201，实得 ${created.status}`);
  const serverId: string = created.data.server?.id;
  assert(typeof serverId === "string" && serverId.length > 0, "创建响应缺少 server.id");
  assert(created.data.server.baseUrl === targetUrl, "创建响应 baseUrl 与入参不符");
  console.log(`创建服务器：${serverId}`);

  // 3) 检查 up → 200，status=up，latency 为数字
  const up = await api<any>(`/api/servers/${serverId}/check`, { method: "POST" });
  assert(up.status === 200, `检查应返回 200，实得 ${up.status}`);
  assert(up.data.check?.status === "up", `首次检查应为 up，实得 ${up.data.check?.status}`);
  assert(typeof up.data.check?.latencyMs === "number", "up 检查缺少 latencyMs");
  console.log(`检查 up：latency ${up.data.check.latencyMs}ms`);

  // 4) 停目标服务 → 3 次失败开 down 告警
  await new Promise<void>((r) => target.close(() => r()));
  for (let i = 0; i < 3; i++) {
    const c = await api<any>(`/api/servers/${serverId}/check`, { method: "POST" });
    assert(c.status === 200, `失败检查应返回 200，实得 ${c.status}`);
    console.log(`失败检查 ${i + 1}：${c.data.check?.status}（${c.data.check?.error ?? ""}）`);
  }
  const alerts = await api<any>(`/api/alerts?serverId=${serverId}`);
  assert(Array.isArray(alerts.data.alerts), "alerts 响应缺少 alerts 数组");
  const down = alerts.data.alerts.find((a: any) => a.type === "down");
  assert(down, "3 次失败后未开出 down 告警");
  assert(down.status === "open", `down 告警应为 open，实得 ${down.status}`);
  assert(down.severity === "warning", `down 告警应为 warning，实得 ${down.severity}`);
  console.log(`down 告警：${down.severity} ${down.status}`);

  // 5) ack → resolve
  const acked = await api<any>(`/api/alerts/${down.id}/ack`, { method: "POST", body: JSON.stringify({ by: "smoke" }) });
  assert(acked.status === 200, `ack 应返回 200，实得 ${acked.status}`);
  assert(acked.data.alert?.status === "ack", `ack 后应为 ack，实得 ${acked.data.alert?.status}`);
  const resolved = await api<any>(`/api/alerts/${down.id}/resolve`, { method: "POST" });
  assert(resolved.status === 200, `resolve 应返回 200，实得 ${resolved.status}`);
  assert(resolved.data.alert?.status === "resolved", `resolve 后应为 resolved，实得 ${resolved.data.alert?.status}`);
  console.log("ack/resolve 通过");

  // 6) checks 分页
  const page = await api<any>(`/api/servers/${serverId}/checks?offset=0&limit=2`);
  assert(Array.isArray(page.data.checks), "checks 响应缺少 checks 数组");
  assert(page.data.checks.length === 2, `limit=2 应返回 2 条，实得 ${page.data.checks.length}`);
  assert(page.data.total >= 4, `总检查数应 ≥4，实得 ${page.data.total}`);
  console.log(`checks 分页：${page.data.total} 条`);

  // 7) summary
  const sum = await api<any>("/api/ops/summary");
  assert(sum.status === 200, `summary 应返回 200，实得 ${sum.status}`);
  assert(typeof sum.data.total === "number" && typeof sum.data.down === "number", "summary 缺少 total/down 字段");
  assert(sum.data.total >= 1, "summary.total 应 ≥1（含本次创建的服务器）");
  console.log(`summary：${sum.data.total} 服务器 / ${sum.data.down} 异常 / ${sum.data.openAlerts} 未处理告警`);

  // 8) 清理/删除
  const del = await api<any>(`/api/servers/${serverId}`, { method: "DELETE" });
  assert(del.status === 200, `删除应返回 200，实得 ${del.status}`);
  assert(del.data.deleted === true, "删除响应应含 deleted:true");
  const after = await fetch(`${BASE}/api/servers/${serverId}`);
  assert(after.status === 404, `删除后 GET 详情应 404，实得 ${after.status}`);
  console.log("清理通过");

  console.log("\n运维 API 冒烟通过 ✅");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
