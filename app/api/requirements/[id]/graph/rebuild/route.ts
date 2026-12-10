// POST /api/requirements/[id]/graph/rebuild — 备份现有图并从产物重建
import { errorResponse } from "@/lib/devflow/http";
import { getRepository } from "@/lib/devflow/runtime";
import { withRequirementLock } from "@/lib/devflow/lock";
import { requireRequirementAccess, requireRole } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    await requireRole("member", "admin", "owner");
    await requireRequirementAccess(id);
    const repo = await getRepository();
    const graph = await withRequirementLock(id, async () =>
      repo.rebuildGraph(id),
    );
    return Response.json(graph);
  } catch (e) {
    return errorResponse(e);
  }
}
