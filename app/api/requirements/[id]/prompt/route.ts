// GET /api/requirements/[id]/prompt?stage=0&role=product — 阶段口令预览/复制
import { errorResponse, parseStage } from "@/lib/devflow/http";
import { getEngine, getRepository } from "@/lib/devflow/runtime";
import { requireRequirementAccess } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    await requireRequirementAccess(id);
    const url = new URL(req.url);
    const stageParam = url.searchParams.get("stage");
    if (stageParam == null) {
      return Response.json({ error: "缺少 stage" }, { status: 400 });
    }
    const stage = parseStage(stageParam);
    const role = url.searchParams.get("role") ?? undefined;
    await getRepository();
    const engine = await getEngine();
    return Response.json({
      stage,
      role,
      prompt: engine.previewPrompt(id, stage, role),
    });
  } catch (e) {
    return errorResponse(e);
  }
}
