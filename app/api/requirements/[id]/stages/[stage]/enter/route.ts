// POST /api/requirements/[id]/stages/[stage]/enter — 进入阶段（校验不可跳阶段）
import { errorResponse, parseStage } from "@/lib/devflow/http";
import { getRepository } from "@/lib/devflow/runtime";
import { publish } from "@/lib/devflow/events";
import { withRequirementLock } from "@/lib/devflow/lock";
import { requireRequirementAccess, requireRole } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string; stage: string }> },
) {
  try {
    const { id, stage } = await params;
    await requireRole("member", "admin", "owner");
    await requireRequirementAccess(id);
    const n = parseStage(stage);
    const repo = await getRepository();
    const state = await withRequirementLock(id, async () => repo.enterStage(id, n));
    publish({
      type: "stage.entered",
      requirementId: id,
      stage: n,
      status: state.status,
    });
    return Response.json(state);
  } catch (e) {
    return errorResponse(e);
  }
}
