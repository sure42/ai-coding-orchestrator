// GET  /api/requirements/[id]/verifications?stage=5 — 作业列表
// POST /api/requirements/[id]/verifications — 启动验证，SSE 流式返回事件
// body: { stage: 5|6, commandKey: string }
import { errorResponse, parseStage, readJson } from "@/lib/devflow/http";
import { getVerificationService, jobSummary } from "@/lib/modules/verification/service";
import { abortRun } from "@/lib/devflow/runRegistry";
import { DevflowError } from "@/lib/devflow/types";
import { requireRequirementAccess, requireRole } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    await requireRequirementAccess(id);
    const service = await getVerificationService();
    const url = new URL(req.url);
    const stageParam = url.searchParams.get("stage");
    const stage = stageParam == null ? undefined : parseStage(stageParam);
    return Response.json({ jobs: service.listJobs(id, stage).map(jobSummary) });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    await requireRole("member", "admin", "owner");
    await requireRequirementAccess(id);
    const body = await readJson<{ stage?: number | string; commandKey?: string }>(req);
    if (body == null) {
      throw new DevflowError("请求体不能为空", 400, "BAD_JSON");
    }
    if (body.commandKey == null || String(body.commandKey).trim() === "") {
      throw new DevflowError("缺少 commandKey", 400, "COMMAND_KEY_REQUIRED");
    }
    if (body.stage == null) throw new DevflowError("缺少 stage", 400, "STAGE_REQUIRED");
    const stage = parseStage(String(body.stage));
    const commandKey = String(body.commandKey).trim();
    const service = await getVerificationService();

    // 预触发生成器：校验 + 建作业在打开流之前完成，错误走 HTTP 状态码
    const gen = service.start(id, stage, commandKey);
    const first = await gen.next();

    const stream = new ReadableStream({
      async start(controller) {
        const encoder = new TextEncoder();
        let currentJobId: string | null = null;
        const send = (data: any) => {
          if (data?.type === "job_started") currentJobId = data.jobId;
          if (data?.type === "job_done") currentJobId = null;
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
          } catch {
            /* 客户端已断开 */
          }
        };
        req.signal.addEventListener("abort", () => {
          if (currentJobId) abortRun(currentJobId);
        });
        try {
          send({ type: "stream_ready", requirementId: id, stage });
          if (!first.done) send({ ...first.value, requirementId: id });
          for await (const ev of gen) send({ ...ev, requirementId: id });
          send({ type: "end", requirementId: id, stage });
        } catch (e) {
          send({ type: "error", requirementId: id, message: (e as Error).message });
        } finally {
          try {
            controller.close();
          } catch {
            /* ignore */
          }
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (e) {
    return errorResponse(e);
  }
}
