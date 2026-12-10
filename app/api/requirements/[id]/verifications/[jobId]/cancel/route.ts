// POST /api/requirements/[id]/verifications/[jobId]/cancel — 取消运行中的作业
import { errorResponse } from "@/lib/devflow/http";
import { getVerificationService } from "@/lib/modules/verification/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string; jobId: string }> },
) {
  try {
    const { id, jobId } = await params;
    const service = await getVerificationService();
    return Response.json(service.cancel(id, jobId));
  } catch (e) {
    return errorResponse(e);
  }
}
