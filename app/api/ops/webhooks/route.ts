// GET  /api/ops/webhooks — 当前团队 webhook 清单（admin/owner，secret 永不透出）
// POST /api/ops/webhooks — 创建（admin/owner）{name,url,secret?,enabled?,events?}
import { errorResponse, readJson } from "@/lib/devflow/http";
import { requireRole } from "@/lib/modules/identity/auth";
import { actorName, getOpsService } from "@/lib/modules/ops/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await requireRole("admin", "owner");
    const service = await getOpsService();
    return Response.json({ webhooks: service.listWebhooks(user.teamId) });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: Request) {
  try {
    const user = await requireRole("admin", "owner");
    const body = await readJson<any>(req);
    const service = await getOpsService();
    const webhook = service.createWebhook(
      user.teamId,
      {
        teamId: user.teamId,
        name: body.name,
        url: body.url,
        secret: body.secret,
        enabled: body.enabled,
        events: body.events,
      },
      actorName(user),
    );
    return Response.json({ webhook }, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
