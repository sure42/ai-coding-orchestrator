// POST /api/teams/[teamId]/members/[userId]/password — 管理员重置成员密码 {password}
import { errorResponse, readJson } from "@/lib/devflow/http";
import { requireRole, resetMemberPassword } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ teamId: string; userId: string }> },
) {
  try {
    const { teamId, userId } = await params;
    const actor = await requireRole("admin", "owner");
    const body = await readJson<{ password?: string }>(req);
    return Response.json(await resetMemberPassword(actor, teamId, userId, body));
  } catch (e) {
    return errorResponse(e);
  }
}
