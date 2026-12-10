// GET /api/health — 本地健康检查
import { getDevflowConfig, getRepository } from "@/lib/devflow/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const cfg = await getDevflowConfig();
    const repo = await getRepository();
    return Response.json({
      ok: true,
      at: new Date().toISOString(),
      adapter: cfg.adapter,
      requirements: repo.listRequirements().length,
      dbPath: cfg.dbPath,
      workspaceRoot: cfg.workspaceRoot,
    });
  } catch (e) {
    return Response.json(
      { ok: false, error: (e as Error).message },
      { status: 500 },
    );
  }
}
