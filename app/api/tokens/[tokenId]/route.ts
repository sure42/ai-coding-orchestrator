// DELETE /api/tokens/[tokenId] — 撤销本人 Token；非本人 404
import { errorResponse } from "@/lib/devflow/http";
import { requireUser, revokeApiToken } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ tokenId: string }> },
) {
  try {
    const { tokenId } = await params;
    const user = await requireUser();
    return Response.json(await revokeApiToken(user, tokenId));
  } catch (e) {
    return errorResponse(e);
  }
}
