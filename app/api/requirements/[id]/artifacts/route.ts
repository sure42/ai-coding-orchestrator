// GET  /api/requirements/[id]/artifacts — 产物列表
// POST /api/requirements/[id]/artifacts — 手工导入/粘贴产物（默认 draft）
import { errorResponse, parseStage, readJson } from "@/lib/devflow/http";
import { getRepository } from "@/lib/devflow/runtime";
import { publish } from "@/lib/devflow/events";
import { withRequirementLock } from "@/lib/devflow/lock";
import { ArtifactStatus, DevflowError } from "@/lib/devflow/types";
import { requireRequirementAccess, requireRole } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    await requireRequirementAccess(id);
    const stageParam = new URL(req.url).searchParams.get("stage");
    const stage = stageParam == null ? undefined : parseStage(stageParam);
    const repo = await getRepository();
    return Response.json(repo.listArtifacts(id, stage));
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    await requireRole("member", "admin", "owner");
    await requireRequirementAccess(id);
    const body = await readJson<{
      stage?: number | string;
      type?: string;
      content?: string;
      status?: ArtifactStatus;
      sourceArtifactIds?: string[];
      confirm?: boolean;
    }>(req);
    if (body.stage == null) throw new DevflowError("缺少 stage", 400, "STAGE_REQUIRED");
    if (!body.content?.trim()) {
      throw new DevflowError("产物内容不能为空", 400, "ARTIFACT_CONTENT_REQUIRED");
    }
    if (!body.type?.trim()) {
      throw new DevflowError("产物类型不能为空", 400, "ARTIFACT_TYPE_REQUIRED");
    }
    const type = body.type.trim();
    const content = body.content;
    const repo = await getRepository();
    const artifact = await withRequirementLock(id, async () => {
      let a = repo.createArtifact({
        requirementId: id,
        stage: parseStage(String(body.stage)),
        type,
        content,
        producedBy: "human",
        status: "draft",
        sourceArtifactIds: body.sourceArtifactIds,
      });
      if (body.confirm || body.status === "confirmed") {
        a = repo.confirmArtifact(id, a.id);
      }
      return a;
    });
    publish({
      type: "artifact.created",
      requirementId: id,
      artifactId: artifact.id,
      artifactType: artifact.type,
      version: artifact.version,
    });
    return Response.json(artifact);
  } catch (e) {
    return errorResponse(e);
  }
}
