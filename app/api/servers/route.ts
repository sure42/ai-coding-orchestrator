// GET /api/servers — 当前团队服务器清单
// POST /api/servers — 创建服务器（admin/owner）
import { errorResponse, readJson } from "@/lib/devflow/http";
import { requireRole, requireUser } from "@/lib/modules/identity/auth";
import { actorName, getOpsService } from "@/lib/modules/ops/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await requireUser();
    const service = await getOpsService();
    return Response.json({ servers: service.listServers(user.teamId) });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: Request) {
  try {
    const user = await requireRole("admin", "owner");
    const body = await readJson<any>(req);
    const service = await getOpsService();
    const server = service.createServer({
      teamId: user.teamId,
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
      createdBy: actorName(user),
    });
    return Response.json({ server }, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
