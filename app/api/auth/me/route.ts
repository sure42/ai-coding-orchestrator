// GET /api/auth/me — 当前身份（off 返回合成身份；on 无会话 401）
import { errorResponse } from "@/lib/devflow/http";
import { getMe } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const me = await getMe();
    return Response.json({
      authMode: me.authMode,
      user: me.user,
      team: me.team ? { id: me.team.id, name: me.team.name, slug: me.team.slug } : null,
      role: me.role,
    });
  } catch (e) {
    return errorResponse(e);
  }
}
