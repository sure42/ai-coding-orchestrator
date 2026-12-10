// POST /api/requirements/[id]/stages/[stage]/checkpoint — 人工卡点
// body: { decision: "approved" | "changes_requested" | "pending", note?, gate? }
import { errorResponse, parseStage, readJson } from "@/lib/devflow/http";
import { getRepository } from "@/lib/devflow/runtime";
import { publish } from "@/lib/devflow/events";
import { withRequirementLock } from "@/lib/devflow/lock";
import { CheckpointDecision, DevflowError, GateResult } from "@/lib/devflow/types";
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
    const body = await readJson<{
      decision?: CheckpointDecision;
      note?: string;
      gate?: GateResult;
    }>(req);
    if (!body.decision) {
      throw new DevflowError("缺少 decision", 400, "DECISION_REQUIRED");
    }
    const decision = body.decision;
    const repo = await getRepository();
    const result = await withRequirementLock(id, async () => {
      const checkpoint = repo.checkpoint(id, n, {
        decision,
        note: body.note,
        gate: body.gate,
        decidedBy: "human",
      });
      return {
        checkpoint,
        stage: repo.getStage(id, n),
        requirement: repo.getRequirement(id),
      };
    });
    publish({
      type: "checkpoint.decided",
      requirementId: id,
      stage: n,
      decision: result.checkpoint.decision,
      note: result.checkpoint.note,
    });
    return Response.json(result);
  } catch (e) {
    return errorResponse(e);
  }
}
