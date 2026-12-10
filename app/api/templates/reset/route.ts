// POST /api/templates/reset — 恢复内置模板（会覆盖已保存的自定义模板）
import { errorResponse } from "@/lib/devflow/http";
import { getRepository } from "@/lib/devflow/runtime";
import { requireRole } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  try {
    await requireRole("admin", "owner");
    const repo = await getRepository();
    return Response.json(repo.resetTemplates());
  } catch (e) {
    return errorResponse(e);
  }
}
