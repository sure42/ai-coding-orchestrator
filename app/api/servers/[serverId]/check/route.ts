// POST /api/servers/[serverId]/check — 立即检查（admin/owner）；在途 409、停用 409
import { errorResponse } from "@/lib/devflow/http";
import { requireRole } from "@/lib/modules/identity/auth";
import { actorName, getOpsService } from "@/lib/modules/ops/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ serverId: string }> },
) {
  try {
    const { serverId } = await params;
    const user = await requireRole("admin", "owner");
    const service = await getOpsService();
    return Response.json(await service.checkNow(user.teamId, serverId, actorName(user)));
  } catch (e) {
    return errorResponse(e);
  }
}
