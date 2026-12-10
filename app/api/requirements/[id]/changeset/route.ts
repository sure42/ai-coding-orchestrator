// GET /api/requirements/[id]/changeset — 本次变更集全文
import { readFile } from "node:fs/promises";
import * as path from "node:path";
import { errorResponse } from "@/lib/devflow/http";
import { getRepository } from "@/lib/devflow/runtime";
import { requireRequirementAccess } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    await requireRequirementAccess(id);
    const repo = await getRepository();
    const req = repo.getRequirement(id);
    try {
      const diff = await readFile(
        path.join(req.workspaceDir, "changeset.diff"),
        "utf8",
      );
      return new Response(diff, {
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    } catch {
      return new Response("（本次需求尚未采集变更集）", {
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
  } catch (e) {
    return errorResponse(e);
  }
}
