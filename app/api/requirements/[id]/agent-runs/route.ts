// GET  /api/requirements/[id]/agent-runs — 运行记录
// POST /api/requirements/[id]/agent-runs — 运行阶段 Agent，SSE 流式返回事件
// body: { stage: number, role?: string, adapter?: "mock" | "claude-cli" }
import { errorResponse, parseStage, readJson } from "@/lib/devflow/http";
import { getEngine, getRepository } from "@/lib/devflow/runtime";
import { publish } from "@/lib/devflow/events";
import { abortRun } from "@/lib/devflow/runRegistry";
import { withRequirementLock } from "@/lib/devflow/lock";
import { AgentAdapterKind, AgentRole, DevflowError } from "@/lib/devflow/types";
import { requireRequirementAccess, requireRole } from "@/lib/modules/identity/auth";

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
    return Response.json(repo.listAgentRuns(id));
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
    const body = await readJson<{
      stage?: number | string;
      role?: AgentRole;
      adapter?: AgentAdapterKind;
    }>(req);
    if (body.stage == null) throw new DevflowError("缺少 stage", 400, "STAGE_REQUIRED");
    const stage = parseStage(String(body.stage));
    const adapter =
      body.adapter === "claude-cli" || body.adapter === "mock"
        ? body.adapter
        : undefined;

    const repo = await getRepository();
    await withRequirementLock(id, async () => {
      const state = repo.getStage(id, stage);
      if (state.status === "approved" || state.status === "skipped") {
        throw new DevflowError(
          `阶段 ${stage} 已${state.status === "approved" ? "通过" : "跳过"}，不能再运行`,
          409,
          "STAGE_DONE",
        );
      }
      if (state.status === "not_started") {
        repo.enterStage(id, stage);
      }
    });

    const engine = await getEngine();
    const stream = new ReadableStream({
      async start(controller) {
        const encoder = new TextEncoder();
        let currentRunId: string | null = null;
        const send = (data: any) => {
          if (data?.type === "run_started") currentRunId = data.runId;
          if (data?.type === "run_done") currentRunId = null;
          try {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify(data)}\n\n`),
            );
          } catch {
            /* 客户端已断开 */
          }
        };
        // 客户端断开时中止当前子运行，避免无人观看的 CC 继续消耗额度
        req.signal.addEventListener("abort", () => {
          if (currentRunId) abortRun(currentRunId);
        });
        try {
          send({ type: "stream_ready", requirementId: id, stage });
          for await (const ev of engine.runStage(id, {
            stage,
            role: body.role,
            adapter,
          })) {
            const data = { ...ev, requirementId: id };
            send(data);
            publish(data);
          }
          send({ type: "end", requirementId: id, stage });
        } catch (e) {
          send({
            type: "error",
            requirementId: id,
            message: (e as Error).message,
          });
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
