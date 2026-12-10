// PATCH /api/teams/[teamId]/members/[userId] — 改角色（member/viewer/admin）
// DELETE /api/teams/[teamId]/members/[userId] — 移除成员
import { errorResponse, readJson } from "@/lib/devflow/http";
import { memberView, removeMember, updateMemberRole } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ teamId: string; userId: string }> },
) {
  try {
    const { teamId, userId } = await params;
    const body = await readJson<{ role?: string }>(req);
    const { member } = await updateMemberRole(teamId, userId, body);
    return Response.json({ member: memberView(member) });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ teamId: string; userId: string }> },
) {
  try {
    const { teamId, userId } = await params;
    return Response.json(await removeMember(teamId, userId));
  } catch (e) {
    return errorResponse(e);
  }
}
