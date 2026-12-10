// POST /api/auth/logout — 删除会话 + 清 Cookie
import { errorResponse } from "@/lib/devflow/http";
import { clearCookie, logout } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  try {
    await logout();
    return Response.json({ ok: true }, { headers: { "Set-Cookie": clearCookie() } });
  } catch (e) {
    return errorResponse(e);
  }
}
