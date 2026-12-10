// GET /api/activity — 跨需求最近审计事件（Dashboard 活动流）
import { errorResponse } from "@/lib/devflow/http";
import { getRepository } from "@/lib/devflow/runtime";
import { requireUser } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    await requireUser();
    const raw = Number(new URL(req.url).searchParams.get("limit") ?? 80);
    const limit = Number.isFinite(raw)
      ? Math.min(500, Math.max(1, Math.trunc(raw)))
      : 80;
    const repo = await getRepository();
    return Response.json(repo.listRecentAudit(limit));
  } catch (e) {
    return errorResponse(e);
  }
}
