// GET /api/servers/[serverId]/stats?window=24h|7d|30d — 可用性/延迟统计（默认 24h，非法回退 24h）
import { errorResponse } from "@/lib/devflow/http";
import { requireUser } from "@/lib/modules/identity/auth";
import { getOpsService, parseStatsWindow } from "@/lib/modules/ops/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ serverId: string }> },
) {
  try {
    const { serverId } = await params;
    const user = await requireUser();
    const url = new URL(req.url);
    const { window, sinceIso } = parseStatsWindow(url.searchParams.get("window"));
    const service = await getOpsService();
    const stats = service.getServerStats(user.teamId, serverId, sinceIso);
    return Response.json({ ...stats, window });
  } catch (e) {
    return errorResponse(e);
  }
}
