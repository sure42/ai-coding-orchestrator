// app/api/orchestrator/route.ts
// 编排配置读写：UI 编辑器用。
// GET  → 当前生效配置 + 内置默认 + 是否有外部文件（custom）
// PUT  → 保存完整配置写回 config/orchestrator.json

import {
  loadOrchestratorConfig,
  saveOrchestratorConfig,
  hasCustomConfig,
  BUILTIN,
  OrchestratorConfig,
} from "@/lib/config/orchestrator";

export async function GET() {
  const config = await loadOrchestratorConfig();
  const custom = await hasCustomConfig();
  return Response.json({ config, builtin: BUILTIN, custom });
}

export async function PUT(req: Request) {
  try {
    const body = (await req.json()) as Partial<OrchestratorConfig>;
    if (!body.roles || !body.templates || !body.flow) {
      return Response.json(
        { error: "配置不完整（需 roles/templates/flow）" },
        { status: 400 },
      );
    }
    const next: OrchestratorConfig = {
      roles: body.roles,
      templates: body.templates,
      flow: {
        stages: body.flow.stages ?? BUILTIN.flow.stages,
        fixRounds: body.flow.fixRounds ?? BUILTIN.flow.fixRounds,
      },
    };
    await saveOrchestratorConfig(next);
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json(
      { error: `保存配置失败: ${(e as Error).message}` },
      { status: 500 },
    );
  }
}
