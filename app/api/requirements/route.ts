// GET /api/requirements — 需求列表（Dashboard / 侧边栏）
// POST /api/requirements — 新建需求（默认自动进入阶段 0）
import { errorResponse, readJson } from "@/lib/devflow/http";
import { getRepository } from "@/lib/devflow/runtime";
import { STAGES } from "@/lib/devflow/stages";
import { DevflowError } from "@/lib/devflow/types";
import { publish } from "@/lib/devflow/events";
import { requireRole, requireUser } from "@/lib/modules/identity/auth";
import { getAuthMode } from "@/lib/modules/identity/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const repo = await getRepository();
    const teamId = getAuthMode() === "on" ? (await requireUser()).teamId : undefined;
    const list = repo.listRequirements(teamId).map((r) => {
      const stages = repo.getStages(r.id);
      const current = stages[r.currentStage];
      const pending = repo
        .listCheckpoints(r.id)
        .filter((c) => c.decision === "pending");
      return {
        id: r.id,
        title: r.title,
        rawInput: r.rawInput,
        status: r.status,
        currentStage: r.currentStage,
        currentStageName: STAGES[r.currentStage]?.name ?? "",
        currentStageStatus: current?.status ?? "not_started",
        workspaceDir: r.workspaceDir,
        repoDir: r.repoDir ?? null,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        pendingCheckpoints: pending.length,
        stages: stages.map((s) => ({ stage: s.stage, status: s.status })),
      };
    });
    return Response.json(list);
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJson<{
      title?: string;
      rawInput?: string;
      message?: string;
      repoDir?: string;
      autoStart?: boolean;
    }>(req);
    const rawInput = (body.rawInput ?? body.message ?? "").trim();
    const authOn = getAuthMode() === "on";
    const user = await requireRole("member", "admin", "owner");
    const title = (body.title ?? rawInput).trim();
    if (!rawInput) throw new DevflowError("需求原文不能为空", 400, "RAW_INPUT_REQUIRED");

    const repo = await getRepository();
    const requirement = repo.createRequirement({
      title: title.slice(0, 80),
      rawInput,
      repoDir: body.repoDir?.trim() || undefined,
      teamId: authOn ? user.teamId : undefined,
      ownerUserId: authOn ? user.id : undefined,
    });

    if (body.autoStart !== false) {
      repo.enterStage(requirement.id, 0);
    }
    publish({
      type: "requirement.created",
      requirementId: requirement.id,
      title: requirement.title,
    });
    return Response.json({
      requirement: repo.getRequirement(requirement.id),
      stages: repo.getStages(requirement.id),
    });
  } catch (e) {
    return errorResponse(e);
  }
}
