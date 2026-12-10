// GET /api/requirements/[id]/verifications/commands — 白名单验证命令（仅 enabled）
import { errorResponse } from "@/lib/devflow/http";
import { getRepository } from "@/lib/devflow/runtime";
import { getVerificationService } from "@/lib/modules/verification/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const repo = await getRepository();
    repo.getRequirement(id); // 404 REQUIREMENT_NOT_FOUND，与兄弟路由一致
    const service = await getVerificationService();
    const commands = service.listCommands().map((c) => ({
      key: c.key,
      label: c.label,
      argv: c.argv,
      cwd: c.cwd ?? null,
      timeoutMs: c.timeoutMs,
      expectedExitCode: c.expectedExitCode,
      gateKey: c.gateKey,
      enabled: c.enabled,
    }));
    return Response.json({ commands });
  } catch (e) {
    return errorResponse(e);
  }
}
