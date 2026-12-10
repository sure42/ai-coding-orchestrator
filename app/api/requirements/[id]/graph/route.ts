// GET /api/requirements/[id]/graph — 需求脑图（节点/边由实体派生）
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
    return Response.json(repo.getGraph(id));
  } catch (e) {
    return errorResponse(e);
  }
}
