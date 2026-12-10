// GET /api/requirements/[id]/export — 导出单个需求的完整数据包
import { errorResponse } from "@/lib/devflow/http";
import { getRepository } from "@/lib/devflow/runtime";
import { requireRequirementAccess } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    await requireRequirementAccess(id);
    const repo = await getRepository();
    const bundle = {
      exportedAt: new Date().toISOString(),
      requirement: repo.getRequirement(id),
      stages: repo.getStages(id),
      artifacts: repo.listArtifacts(id),
      checkpoints: repo.listCheckpoints(id),
      agentRuns: repo.listAgentRuns(id),
      graph: repo.getGraph(id),
      audit: repo.listAudit(id, 1000),
    };
    return new Response(JSON.stringify(bundle, null, 2), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="devflow-${id}.json"`,
      },
    });
  } catch (e) {
    return errorResponse(e);
  }
}
