// GET /api/requirements/[id]/agent-runs/[runId]/events?offset=0&limit=500
import { errorResponse } from "@/lib/devflow/http";
import { getRepository } from "@/lib/devflow/runtime";
import { readRunEvents } from "@/lib/devflow/runIO";
import { requireRequirementAccess } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string; runId: string }> },
) {
  try {
    const { id, runId } = await params;
    await requireRequirementAccess(id);
    const repo = await getRepository();
    const run = repo.getAgentRun(id, runId);
    const requirement = repo.getRequirement(id);

    const url = new URL(req.url);
    const rawOffset = Number(url.searchParams.get("offset") ?? 0);
    const rawLimit = Number(url.searchParams.get("limit") ?? 500);
    const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
    const limit = Number.isFinite(rawLimit)
      ? Math.min(1000, Math.max(1, Math.floor(rawLimit)))
      : 500;

    const page = readRunEvents(requirement.workspaceDir, run, offset, limit);
    return Response.json(page);
  } catch (e) {
    return errorResponse(e);
  }
}
