// lib/modules/ops/checker.ts
// ServerChecker 的 HTTP 实现：只 fetch + AbortController 探活。
// 防护止于「拒非 http(s)、拒 URL 凭据、可选端口白名单」；不做 IP 黑名单、不做重定向后二次校验。
// 面向受信本机用户，探活内网/本机地址是预期用途。
import { performance } from "node:perf_hooks";
import { DevflowError } from "../../devflow/types";
import { CheckResult, Server, ServerChecker } from "../../core/ports";
import { DEFAULT_TIMEOUT_MS } from "./constants";

export class HttpServerChecker implements ServerChecker {
  async check(s: Server): Promise<CheckResult> {
    const target = resolveHealthUrl(s.baseUrl, s.healthPath);
    const timeoutMs =
      Number.isFinite(s.timeoutMs) && s.timeoutMs > 0 ? s.timeoutMs : DEFAULT_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const start = performance.now();
    try {
      const res = await fetch(target, {
        method: "GET",
        redirect: "follow",
        signal: controller.signal,
      });
      const status = res.status;
      const latencyMs = Math.round(performance.now() - start);
      void res.body?.cancel();
      if (status === s.expectedStatus) {
        return { status: "up", httpStatus: status, latencyMs };
      }
      return {
        status: "down",
        httpStatus: status,
        latencyMs,
        error: `期望 ${s.expectedStatus} 实得 ${status}`,
      };
    } catch (e) {
      const err = e as Error & { code?: string; cause?: { code?: string; name?: string } };
      if (err.name === "AbortError" || err.cause?.name === "AbortError") {
        return { status: "timeout", httpStatus: null, latencyMs: null, error: "超时" };
      }
      const code = err.code ?? err.cause?.code ?? "";
      if (/^(ENOTFOUND|EAI_AGAIN)$/.test(code)) {
        return { status: "down", httpStatus: null, latencyMs: null, error: "DNS 解析失败" };
      }
      if (/^(CERT_|UNABLE_TO_VERIFY_LEAF_SIGNATURE|DEPTH_ZERO_SELF_SIGNED_CERT|ERR_TLS)/.test(code)) {
        return { status: "down", httpStatus: null, latencyMs: null, error: "TLS 错误" };
      }
      if (code === "ECONNREFUSED") {
        return { status: "down", httpStatus: null, latencyMs: null, error: "连接拒绝" };
      }
      return { status: "down", httpStatus: null, latencyMs: null, error: err.message };
    } finally {
      clearTimeout(timer);
    }
  }
}

/** 解析并归一化服务器地址：仅 http(s)、拒绝 URL 内嵌凭据；非法抛 400 INVALID_URL。 */
export function parseBaseUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(String(raw ?? ""));
  } catch {
    throw new DevflowError("服务器地址不合法", 400, "INVALID_URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new DevflowError("仅支持 http/https 地址", 400, "INVALID_URL");
  }
  if (url.username || url.password) {
    throw new DevflowError("地址不能携带凭据", 400, "INVALID_URL");
  }
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  assertAllowedPort(port);
  return url;
}

/** 归一化 healthPath 并绑定到 base 的 origin：拒绝改主机/端口、拒绝内嵌凭据。 */
export function resolveHealthUrl(baseUrl: string, healthPath?: string | null): URL {
  const base = parseBaseUrl(baseUrl); // 校验协议 / 凭据 / 端口白名单
  const target = new URL(healthPath || "/", base);
  if (target.origin !== base.origin) {
    throw new DevflowError("healthPath 不能改变主机或端口", 400, "INVALID_HEALTH_PATH");
  }
  if (target.username || target.password) {
    throw new DevflowError("healthPath 不能携带凭据", 400, "INVALID_HEALTH_PATH");
  }
  assertAllowedPort(target);
  return target;
}

/** 可选端口白名单：OPS_ALLOWED_PORTS（逗号分隔，如 80,443,8080）；为空则不限。 */
export function assertAllowedPort(port: string | URL): void {
  const raw = process.env.OPS_ALLOWED_PORTS?.trim();
  if (!raw) return;
  const p = typeof port === "string" ? port : port.port || (port.protocol === "https:" ? "443" : "80");
  const allowed = raw.split(",").map((p) => p.trim()).filter(Boolean);
  if (!allowed.includes(p)) {
    throw new DevflowError(`端口 ${p} 不在 OPS_ALLOWED_PORTS 白名单内`, 400, "INVALID_URL");
  }
}
