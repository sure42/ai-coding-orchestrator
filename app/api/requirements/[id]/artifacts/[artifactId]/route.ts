// GET   /api/requirements/[id]/artifacts/[artifactId]
// PATCH /api/requirements/[id]/artifacts/[artifactId] — 仅 draft 可改
import { errorResponse, readJson } from "@/lib/devflow/http";
import { getRepository } from "@/lib/devflow/runtime";
import { withRequirementLock } from "@/lib/devflow/lock";
import { DevflowError } from "@/lib/devflow/types";
import { requireRequirementAccess, requireRole } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string; artifactId: string }> },
) {
  try {
    const { id, artifactId } = await params;
    await requireRequirementAccess(id);
    const repo = await getRepository();
    return Response.json(repo.getArtifact(id, artifactId));
  } catch (e) {
    return errorResponse(e);
  }
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string; artifactId: string }> },
) {
  try {
    const { id, artifactId } = await params;
    await requireRole("member", "admin", "owner");
    await requireRequirementAccess(id);
    const body = await readJson<{ content?: string }>(req);
    if (typeof body.content !== "string") {
      throw new DevflowError("缺少 content", 400, "CONTENT_REQUIRED");
    }
    const content = body.content;
    const repo = await getRepository();
    const artifact = await withRequirementLock(id, async () =>
      repo.updateArtifactContent(id, artifactId, content),
    );
    return Response.json(artifact);
  } catch (e) {
    return errorResponse(e);
  }
}
