// POST /api/requirements/[id]/artifacts/[artifactId]/confirm — 确认产物（确认后只读）
import { errorResponse } from "@/lib/devflow/http";
import { getRepository } from "@/lib/devflow/runtime";
import { publish } from "@/lib/devflow/events";
import { withRequirementLock } from "@/lib/devflow/lock";
import { requireRequirementAccess, requireRole } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string; artifactId: string }> },
) {
  try {
    const { id, artifactId } = await params;
    await requireRole("member", "admin", "owner");
    await requireRequirementAccess(id);
    const repo = await getRepository();
    const artifact = await withRequirementLock(id, async () =>
      repo.confirmArtifact(id, artifactId),
    );
    publish({
      type: "artifact.confirmed",
      requirementId: id,
      artifactId,
      artifactType: artifact.type,
    });
    return Response.json(artifact);
  } catch (e) {
    return errorResponse(e);
  }
}
