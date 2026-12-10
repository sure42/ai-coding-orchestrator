// POST /api/requirements/[id]/stages/[stage]/skip — 跳过阶段（必须写理由）
import { errorResponse, parseStage, readJson } from "@/lib/devflow/http";
import { getRepository } from "@/lib/devflow/runtime";
import { publish } from "@/lib/devflow/events";
import { withRequirementLock } from "@/lib/devflow/lock";
import { requireRequirementAccess, requireRole } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string; stage: string }> },
) {
  try {
    const { id, stage } = await params;
    await requireRole("member", "admin", "owner");
    await requireRequirementAccess(id);
    const n = parseStage(stage);
    const body = await readJson<{ reason?: string }>(req);
    const repo = await getRepository();
    const state = await withRequirementLock(id, async () =>
      repo.skipStage(id, n, body.reason ?? ""),
    );
    publish({
      type: "stage.skipped",
      requirementId: id,
      stage: n,
      reason: body.reason,
    });
    return Response.json(state);
  } catch (e) {
    return errorResponse(e);
  }
}
