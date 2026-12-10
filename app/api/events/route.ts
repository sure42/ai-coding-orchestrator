// GET /api/events?requirementId=... — SSE 活动流（不传则为全局）
import { errorResponse } from "@/lib/devflow/http";
import { DevflowError } from "@/lib/devflow/types";
import { subscribe } from "@/lib/devflow/events";
import { requireRequirementAccess, requireUser } from "@/lib/modules/identity/auth";
import { getAuthMode } from "@/lib/modules/identity/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const requirementIdParam = url.searchParams.get("requirementId");
  try {
    await requireUser();
    if (getAuthMode() === "on") {
      if (!requirementIdParam) {
        throw new DevflowError("缺少 requirementId", 400, "REQUIREMENT_REQUIRED");
      }
      await requireRequirementAccess(requirementIdParam);
    }
  } catch (e) {
    return errorResponse(e);
  }

  const requirementId = requirementIdParam || "global";
  const encoder = new TextEncoder();
  let cleanup: (() => void) | null = null;

  const stream = new ReadableStream({
    start(controller) {
      const send = (data: unknown) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
        } catch {
          /* closed */
        }
      };
      send({ type: "connected", requirementId, at: Date.now() });
      const unsubscribe = subscribe(requirementId, send);
      const timer = setInterval(
        () => send({ type: "heartbeat", at: Date.now() }),
        15000,
      );
      cleanup = () => {
        clearInterval(timer);
        unsubscribe();
      };
      req.signal.addEventListener("abort", () => {
        cleanup?.();
        try {
          controller.close();
        } catch {
          /* ignore */
        }
      });
    },
    cancel() {
      cleanup?.();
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
}
