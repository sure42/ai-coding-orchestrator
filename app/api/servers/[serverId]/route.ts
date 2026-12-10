// GET    /api/servers/[serverId] — 详情 + 最近检查 + 未恢复告警
// PATCH  /api/servers/[serverId] — 部分更新（admin/owner）
// DELETE /api/servers/[serverId] — 删除（级联删检查/告警，admin/owner）
import { errorResponse, readJson } from "@/lib/devflow/http";
import { requireRole, requireUser } from "@/lib/modules/identity/auth";
import { actorName, getOpsService } from "@/lib/modules/ops/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ serverId: string }> },
) {
  try {
    const { serverId } = await params;
    const user = await requireUser();
    const service = await getOpsService();
    return Response.json(service.getServerDetail(user.teamId, serverId));
  } catch (e) {
    return errorResponse(e);
  }
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ serverId: string }> },
) {
  try {
    const { serverId } = await params;
    const user = await requireRole("admin", "owner");
    const body = await readJson<any>(req);
    const service = await getOpsService();
    const server = service.updateServer(user.teamId, serverId, {
      name: body.name,
      baseUrl: body.baseUrl,
      healthPath: body.healthPath,
      environment: body.environment,
      tags: body.tags,
      enabled: body.enabled,
      intervalSec: body.intervalSec,
      timeoutMs: body.timeoutMs,
      expectedStatus: body.expectedStatus,
      latencyWarnMs: body.latencyWarnMs,
    }, actorName(user));
    return Response.json({ server });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ serverId: string }> },
) {
  try {
    const { serverId } = await params;
    const user = await requireRole("admin", "owner");
    const service = await getOpsService();
    service.deleteServer(user.teamId, serverId, actorName(user));
    return Response.json({ deleted: true });
  } catch (e) {
    return errorResponse(e);
  }
}
