// PATCH  /api/ops/webhooks/[webhookId] — 部分更新（admin/owner）
// DELETE /api/ops/webhooks/[webhookId] — 删除（admin/owner）
import { errorResponse, readJson } from "@/lib/devflow/http";
import { requireRole } from "@/lib/modules/identity/auth";
import { actorName, getOpsService } from "@/lib/modules/ops/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ webhookId: string }> },
) {
  try {
    const { webhookId } = await params;
    const user = await requireRole("admin", "owner");
    const body = await readJson<any>(req);
    const service = await getOpsService();
    const webhook = service.updateWebhook(
      user.teamId,
      webhookId,
      {
        name: body.name,
        url: body.url,
        secret: body.secret,
        enabled: body.enabled,
        events: body.events,
      },
      actorName(user),
    );
    return Response.json({ webhook });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ webhookId: string }> },
) {
  try {
    const { webhookId } = await params;
    const user = await requireRole("admin", "owner");
    const service = await getOpsService();
    service.deleteWebhook(user.teamId, webhookId, actorName(user));
    return Response.json({ deleted: true });
  } catch (e) {
    return errorResponse(e);
  }
}
