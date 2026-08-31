// app/api/requirements/[id]/route.ts
// GET：单个需求详情（消息历史 + 需求记录 + 结构化模型）
import { FileStorage } from "@/lib/storage/fileStorage";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const storage = new FileStorage();
  const meta = await storage.getRequirement(id);
  if (!meta) {
    return Response.json({ error: "需求不存在" }, { status: 404 });
  }

  const [messages, recordMd, recordJsonRaw] = await Promise.all([
    storage.getMessages(id),
    storage.readDoc(id, "需求记录.md"),
    storage.readDoc(id, "record.json"),
  ]);

  let recordJson = null;
  if (recordJsonRaw) {
    try {
      recordJson = JSON.parse(recordJsonRaw);
    } catch {
      recordJson = null;
    }
  }

  return Response.json({
    id: meta.id,
    title: meta.title,
    dir: meta.dir,
    repoDir: meta.repoDir ?? null,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    messages,
    record: recordMd,
    recordJson,
  });
}

// PUT：更新需求元信息（绑定/改绑代码库目录 repoDir）
export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const body = await req.json();
  const storage = new FileStorage();
  const meta = await storage.updateRequirement(id, {
    repoDir: body.repoDir ? String(body.repoDir).trim() : undefined,
  });
  if (!meta) {
    return Response.json({ error: "需求不存在" }, { status: 404 });
  }
  return Response.json(meta);
}
