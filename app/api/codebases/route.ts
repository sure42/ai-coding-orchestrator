// app/api/codebases/route.ts
// 全局代码库管理（侧边栏独立区）
import { FileStorage } from "@/lib/storage/fileStorage";

export async function GET() {
  return Response.json(await new FileStorage().listCodebases());
}

export async function POST(req: Request) {
  const { path } = await req.json();
  const list = await new FileStorage().addCodebase(String(path ?? ""));
  return Response.json(list);
}

export async function DELETE(req: Request) {
  const { path } = await req.json();
  const list = await new FileStorage().removeCodebase(String(path ?? ""));
  return Response.json(list);
}
