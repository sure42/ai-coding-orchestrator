// GET /api/events?requirementId=... — SSE 活动流（不传则为全局）
import { subscribe } from "@/lib/devflow/events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const requirementId = url.searchParams.get("requirementId") || "global";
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
