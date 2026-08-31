// app/api/requirements/route.ts
// GET：需求列表（侧边栏）
import { FileStorage } from "@/lib/storage/fileStorage";

export async function GET() {
  const storage = new FileStorage();
  const list = await storage.listRequirements();
  return Response.json(
    list.map(({ id, title, createdAt, updatedAt }) => ({
      id,
      title,
      createdAt,
      updatedAt,
    })),
  );
}
