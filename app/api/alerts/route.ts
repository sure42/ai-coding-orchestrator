// GET /api/alerts?status=&serverId= — 当前团队告警（status 缺省不过滤）
import { errorResponse } from "@/lib/devflow/http";
import { DevflowError } from "@/lib/devflow/types";
import { requireUser } from "@/lib/modules/identity/auth";
import { getOpsService } from "@/lib/modules/ops/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const user = await requireUser();
    const url = new URL(req.url);
    const status = url.searchParams.get("status") ?? undefined;
    const serverId = url.searchParams.get("serverId") ?? undefined;
    const service = await getOpsService();
    const filter: { status?: "open" | "ack" | "resolved"; serverId?: string } = {};
    if (status) {
      if (status !== "open" && status !== "ack" && status !== "resolved") {
        throw new DevflowError("告警状态不合法", 400, "INVALID_STATUS");
      }
      filter.status = status as "open" | "ack" | "resolved";
    }
    if (serverId) filter.serverId = serverId;
    return Response.json({ alerts: service.listAlerts(user.teamId, filter) });
  } catch (e) {
    return errorResponse(e);
  }
}
