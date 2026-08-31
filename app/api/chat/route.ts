// app/api/chat/route.ts
// POST：SSE 流式。管理者编排：新需求（无 requirementId）或已有需求发消息。
// 事件：ManagerEvent 原样转发，末尾补 {type:"end"}。
import { FileStorage } from "@/lib/storage/fileStorage";
import { ClaudeCodeClient } from "@/lib/ai/claudeCodeClient";
import { Manager } from "@/lib/manager/stateMachine";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const { requirementId, message, repoDir } = await req.json();
  const storage = new FileStorage();
  const manager = new Manager(new ClaudeCodeClient(), storage);

  const stream = new ReadableStream({
    async start(controller) {
      const send = (data: unknown) => {
        controller.enqueue(`data: ${JSON.stringify(data)}\n\n`);
      };
      try {
        const events = requirementId
          ? manager.process(requirementId, String(message))
          : manager.start(
              String(message),
              repoDir ? String(repoDir) : undefined,
            );
        for await (const ev of events) {
          send(ev);
        }
        send({ type: "end" });
      } catch (err) {
        send({ type: "error", message: (err as Error).message });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
