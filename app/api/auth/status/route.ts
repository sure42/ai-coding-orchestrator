// GET /api/auth/status — 公开：authMode + 是否开放注册（登录/注册页 UX 用，无敏感数据）
import { authStatus } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(await authStatus());
}
