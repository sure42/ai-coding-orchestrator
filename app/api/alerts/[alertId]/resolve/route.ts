// POST /api/alerts/[alertId]/resolve — 仅 open|ack 可 resolve（admin/owner）；否则 409 ALERT_NOT_OPEN
import { errorResponse } from "@/lib/devflow/http";
import { requireRole } from "@/lib/modules/identity/auth";
import { actorName, getOpsService } from "@/lib/modules/ops/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ alertId: string }> },
) {
  try {
    const { alertId } = await params;
    const user = await requireRole("admin", "owner");
    const service = await getOpsService();
    const alert = service.resolveAlert(user.teamId, alertId, actorName(user));
    return Response.json({ alert });
  } catch (e) {
    return errorResponse(e);
  }
}
