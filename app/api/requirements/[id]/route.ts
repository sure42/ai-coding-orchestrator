// GET /api/requirements/[id] — 需求详情（阶段/产物/卡点/运行/审计）
// PUT /api/requirements/[id] — 改绑代码库 / 标题 / 状态
import { errorResponse, readJson } from "@/lib/devflow/http";
import { getRepository } from "@/lib/devflow/runtime";
import { withRequirementLock } from "@/lib/devflow/lock";
import { STAGES } from "@/lib/devflow/stages";
import { requireRequirementAccess, requireRole } from "@/lib/modules/identity/auth";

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
    const requirement = repo.getRequirement(id);
    return Response.json({
      requirement,
      stageDefs: STAGES,
      stages: repo.getStages(id),
      artifacts: repo.listArtifacts(id),
      checkpoints: repo.listCheckpoints(id),
      agentRuns: repo.listAgentRuns(id),
      audit: repo.listAudit(id, 100),
    });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    await requireRole("member", "admin", "owner");
    await requireRequirementAccess(id);
    const body = await readJson<{
      title?: string;
      repoDir?: string | null;
      status?: string;
    }>(req);
    const repo = await getRepository();
    const requirement = await withRequirementLock(id, async () =>
      repo.updateRequirement(id, {
        title: body.title,
        repoDir: body.repoDir,
        status: body.status,
      }),
    );
    return Response.json(requirement);
  } catch (e) {
    return errorResponse(e);
  }
}
