// GET /api/teams — 当前用户所在团队 + 成员（off 返回 authMode:"off"）
import { errorResponse } from "@/lib/devflow/http";
import { getTeam, memberView } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const data = await getTeam();
    if (data.authMode === "off") {
      return Response.json({ authMode: "off", team: null, role: "owner", members: [] });
    }
    return Response.json({
      authMode: "on",
      team: { id: data.team!.id, name: data.team!.name, slug: data.team!.slug },
      role: data.role,
      members: data.members.map(memberView),
    });
  } catch (e) {
    return errorResponse(e);
  }
}
