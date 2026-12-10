// GET /api/templates — 模板库
// PUT /api/templates — 保存模板（版本递增，立即生效）
import { errorResponse, readJson } from "@/lib/devflow/http";
import { getRepository } from "@/lib/devflow/runtime";
import { DevflowError } from "@/lib/devflow/types";
import { requireRole, requireUser } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requireUser();
    const repo = await getRepository();
    return Response.json(repo.listTemplates());
  } catch (e) {
    return errorResponse(e);
  }
}

export async function PUT(req: Request) {
  try {
    await requireRole("admin", "owner");
    const body = await readJson<{ key?: string; body?: string; name?: string }>(req);
    if (!body.key?.trim()) throw new DevflowError("缺少模板 key", 400, "KEY_REQUIRED");
    if (!body.body?.trim()) throw new DevflowError("模板内容不能为空", 400, "BODY_REQUIRED");
    const repo = await getRepository();
    return Response.json(repo.saveTemplate(body.key.trim(), body.body, body.name));
  } catch (e) {
    return errorResponse(e);
  }
}
