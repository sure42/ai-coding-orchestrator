// GET /api/teams/audit?limit=30 — 最近身份审计（admin/owner）
import { errorResponse } from "@/lib/devflow/http";
import { listRecentAudit } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const raw = Number(new URL(req.url).searchParams.get("limit") ?? 30);
    const limit = Number.isFinite(raw) ? Math.min(200, Math.max(1, Math.trunc(raw))) : 30;
    return Response.json(await listRecentAudit(limit));
  } catch (e) {
    return errorResponse(e);
  }
}
