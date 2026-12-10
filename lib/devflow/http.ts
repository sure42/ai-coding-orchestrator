// lib/devflow/http.ts
// Route Handler 共用：JSON 解析与统一错误响应。

import { DevflowError } from "./types";

export async function readJson<T = any>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new DevflowError("请求体不是合法 JSON", 400, "BAD_JSON");
  }
}

export function errorResponse(e: unknown): Response {
  if (e instanceof DevflowError) {
    return Response.json(
      { error: e.message, code: e.code },
      { status: e.status },
    );
  }
  console.error("[devflow]", e);
  return Response.json(
    { error: (e as Error)?.message ?? "服务器错误", code: "INTERNAL" },
    { status: 500 },
  );
}

export function parseStage(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 8) {
    throw new DevflowError("阶段号必须是 0-8 的整数", 400, "INVALID_STAGE");
  }
  return n;
}
