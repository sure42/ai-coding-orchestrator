// GET  /api/tokens — 列出本人 API Token（永不返回 hash/raw）
// POST /api/tokens — 创建 API Token，body {name}；raw token 仅此一次返回
import { errorResponse, readJson } from "@/lib/devflow/http";
import { createApiToken, listApiTokens, requireUser } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await requireUser();
    return Response.json({ tokens: await listApiTokens(user) });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: Request) {
  try {
    const user = await requireUser();
    const body = await readJson<{ name?: string; expiresInDays?: number }>(req);
    const { rawToken, tokenInfo } = await createApiToken(user, body);
    return Response.json({ token: rawToken, tokenInfo }, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
