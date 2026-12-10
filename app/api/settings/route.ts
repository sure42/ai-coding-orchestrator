// GET /api/settings — 当前运行配置
// PUT /api/settings — 保存配置（adapter / paths / 循环参数）
import { errorResponse, readJson } from "@/lib/devflow/http";
import { DEFAULTS, DevflowConfig, saveDevflowConfig } from "@/lib/devflow/config";
import { getDevflowConfig, resetRuntime } from "@/lib/devflow/runtime";
import { hasActiveRuns } from "@/lib/devflow/runRegistry";
import { DevflowError } from "@/lib/devflow/types";
import { requireRole, requireUser } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requireUser();
    const config = await getDevflowConfig();
    return Response.json({ config, defaults: DEFAULTS });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function PUT(req: Request) {
  try {
    await requireRole("admin", "owner");
    if (hasActiveRuns()) {
      throw new DevflowError(
        "有运行中的 Agent，保存设置会关闭数据库；请先中止或等待运行结束",
        409,
        "RUNS_ACTIVE",
      );
    }
    const body = await readJson<Partial<DevflowConfig>>(req);
    if (body.adapter && !["mock", "claude-cli"].includes(body.adapter)) {
      throw new DevflowError("adapter 只能是 mock / claude-cli", 400, "BAD_ADAPTER");
    }
    const config = await saveDevflowConfig(body);
    resetRuntime();
    return Response.json({ config });
  } catch (e) {
    return errorResponse(e);
  }
}
