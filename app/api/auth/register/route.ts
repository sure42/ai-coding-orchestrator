// POST /api/auth/register — 首注册（仅用户数为 0 时开放），成功自动登录（Set-Cookie）
import { errorResponse, readJson } from "@/lib/devflow/http";
import { clientIp, register, serializeCookie } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await readJson<{ username?: string; password?: string; displayName?: string }>(req);
    const { rawToken, user } = await register(body, clientIp(req));
    const secure = new URL(req.url).protocol === "https:";
    return Response.json(
      { user: { id: user.id, username: user.username, displayName: user.displayName } },
      { status: 201, headers: { "Set-Cookie": serializeCookie(rawToken, secure) } },
    );
  } catch (e) {
    return errorResponse(e);
  }
}
