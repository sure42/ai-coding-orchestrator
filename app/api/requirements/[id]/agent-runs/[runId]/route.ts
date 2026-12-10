// GET /api/requirements/[id]/agent-runs/[runId] — 运行详情（输入/输出/产物）
import { errorResponse } from "@/lib/devflow/http";
import { getRepository } from "@/lib/devflow/runtime";
import { readRunIO } from "@/lib/devflow/runIO";
import { artifactTypeLabel } from "@/lib/devflow/labels";
import { DevflowError } from "@/lib/devflow/types";
import { requireRequirementAccess } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string; runId: string }> },
) {
  try {
    const { id, runId } = await params;
    await requireRequirementAccess(id);
    const repo = await getRepository();
    const run = repo.getAgentRun(id, runId);
    const requirement = repo.getRequirement(id);
    const io = readRunIO(requirement.workspaceDir, run);
    const artifacts: {
      id: string;
      type: string;
      version: number;
      status: string;
      title: string;
    }[] = [];
    const missingArtifactIds: string[] = [];
    for (const artifactId of run.outputArtifactIds) {
      try {
        const a = repo.getArtifact(id, artifactId);
        artifacts.push({
          id: a.id,
          type: a.type,
          version: a.version,
          status: a.status,
          title: artifactTypeLabel(a.type),
        });
      } catch (e) {
        if (e instanceof DevflowError && e.code === "ARTIFACT_NOT_FOUND") {
          missingArtifactIds.push(artifactId);
          continue;
        }
        throw e;
      }
    }
    return Response.json({
      run,
      input: io.input,
      output: io.output,
      ioStatus: io.status,
      artifacts,
      missingArtifactIds,
    });
  } catch (e) {
    return errorResponse(e);
  }
}
