// POST /api/auth/login — 登录（Set-Cookie 7 天会话）
import { errorResponse, readJson } from "@/lib/devflow/http";
import { clientIp, login, serializeCookie } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await readJson<{ username?: string; password?: string }>(req);
    const { rawToken, user, team } = await login(body, clientIp(req));
    const secure = new URL(req.url).protocol === "https:";
    return Response.json(
      {
        user: { id: user.id, username: user.username, displayName: user.displayName },
        team: { id: team.id, name: team.name, slug: team.slug },
        role: user.role,
      },
      { headers: { "Set-Cookie": serializeCookie(rawToken, secure) } },
    );
  } catch (e) {
    return errorResponse(e);
  }
}
