// GET  /api/teams/[teamId]/members — 成员列表（owner/admin）
// POST /api/teams/[teamId]/members — 添加成员（目标不存在时带 password 一并建号）
import { errorResponse, readJson } from "@/lib/devflow/http";
import { addMember, clientIp, listMembers, memberView } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ teamId: string }> },
) {
  try {
    const { teamId } = await params;
    const { members } = await listMembers(teamId);
    return Response.json({ members: members.map(memberView) });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ teamId: string }> },
) {
  try {
    const { teamId } = await params;
    const body = await readJson<{ username?: string; role?: string; password?: string }>(req);
    const { member } = await addMember(teamId, body, clientIp(req));
    return Response.json({ member: memberView(member) }, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
