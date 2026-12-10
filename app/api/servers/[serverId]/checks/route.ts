// GET /api/servers/[serverId]/checks?offset=0&limit=50 — 检查历史（按 checked_at 倒序，limit<=200）
import { errorResponse } from "@/lib/devflow/http";
import { requireUser } from "@/lib/modules/identity/auth";
import { getOpsService } from "@/lib/modules/ops/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ serverId: string }> },
) {
  try {
    const { serverId } = await params;
    const user = await requireUser();
    const url = new URL(req.url);
    const offset = clampInt(url.searchParams.get("offset"), 0);
    const limit = clampInt(url.searchParams.get("limit"), 50, 1, 200);
    const service = await getOpsService();
    const page = service.listChecks(user.teamId, serverId, offset, limit);
    return Response.json({ checks: page.checks, total: page.total, offset, limit });
  } catch (e) {
    return errorResponse(e);
  }
}

function clampInt(raw: string | null, fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}
