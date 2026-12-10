// GET /api/requirements/[id]/verifications/[jobId]/logs?offset=0&limit=500
import { errorResponse } from "@/lib/devflow/http";
import { requireRequirementAccess } from "@/lib/modules/identity/auth";
import { getVerificationService } from "@/lib/modules/verification/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string; jobId: string }> },
) {
  try {
    const { id, jobId } = await params;
    await requireRequirementAccess(id);
    const url = new URL(req.url);
    const offset = clampInt(url.searchParams.get("offset"), 0);
    const limit = clampInt(url.searchParams.get("limit"), 500, 1, 1000);
    const service = await getVerificationService();
    return Response.json(service.readLog(id, jobId, offset, limit));
  } catch (e) {
    return errorResponse(e);
  }
}

function clampInt(raw: string | null, fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}
