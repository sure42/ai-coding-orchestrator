// GET /api/requirements/[id]/verifications/[jobId] — 作业详情 + 证据
import { errorResponse } from "@/lib/devflow/http";
import { requireRequirementAccess } from "@/lib/modules/identity/auth";
import { getVerificationService } from "@/lib/modules/verification/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string; jobId: string }> },
) {
  try {
    const { id, jobId } = await params;
    await requireRequirementAccess(id);
    const service = await getVerificationService();
    const job = service.getJob(id, jobId);
    const { evidence, ...jobFields } = job;
    return Response.json({ job: jobFields, evidence });
  } catch (e) {
    return errorResponse(e);
  }
}
