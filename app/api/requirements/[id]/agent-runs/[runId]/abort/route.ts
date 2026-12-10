// POST /api/requirements/[id]/agent-runs/[runId]/abort — 中止运行中的 Agent
import { errorResponse } from "@/lib/devflow/http";
import { getRepository } from "@/lib/devflow/runtime";
import { abortRun } from "@/lib/devflow/runRegistry";
import { publish } from "@/lib/devflow/events";
import { DevflowError } from "@/lib/devflow/types";
import { requireRequirementAccess, requireRole } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string; runId: string }> },
) {
  try {
    const { id, runId } = await params;
    await requireRole("member", "admin", "owner");
    await requireRequirementAccess(id);
    const repo = await getRepository();
    repo.getAgentRun(id, runId); // 校验 run 属于该需求
    const aborted = abortRun(runId);
    if (!aborted) {
      throw new DevflowError("运行已结束或不可中止", 409, "RUN_NOT_ABORTABLE");
    }
    publish({ type: "run.abort_requested", requirementId: id, runId });
    return Response.json({ aborted: true, runId });
  } catch (e) {
    return errorResponse(e);
  }
}
