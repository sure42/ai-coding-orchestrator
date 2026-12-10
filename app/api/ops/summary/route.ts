// GET /api/ops/summary — 仪表摘要（总数/正常/异常/未知/未处理告警/严重告警/最近检查）
import { errorResponse } from "@/lib/devflow/http";
import { requireUser } from "@/lib/modules/identity/auth";
import { getOpsService } from "@/lib/modules/ops/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await requireUser();
    const service = await getOpsService();
    return Response.json(service.summary(user.teamId));
  } catch (e) {
    return errorResponse(e);
  }
}
