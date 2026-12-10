// POST /api/alerts/[alertId]/ack — 仅 status='open' 可 ack（admin/owner）；否则 409 ALERT_NOT_OPEN
import { errorResponse, readJson } from "@/lib/devflow/http";
import { requireRole } from "@/lib/modules/identity/auth";
import { actorName, getOpsService } from "@/lib/modules/ops/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ alertId: string }> },
) {
  try {
    const { alertId } = await params;
    const user = await requireRole("admin", "owner");
    const body = await readJson<{ by?: string }>(req);
    const service = await getOpsService();
    const alert = service.ackAlert(user.teamId, alertId, body.by ?? actorName(user));
    return Response.json({ alert });
  } catch (e) {
    return errorResponse(e);
  }
}
