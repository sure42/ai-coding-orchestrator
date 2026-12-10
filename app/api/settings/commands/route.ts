// GET /api/settings/commands — 全部验证命令（含停用）
// PUT /api/settings/commands — 批量 upsert（body: { commands: VerificationCommand[] }）
import { errorResponse, readJson } from "@/lib/devflow/http";
import { getVerificationService } from "@/lib/modules/verification/service";
import { assertAllowedBin } from "@/lib/modules/execution/localRunner";
import { DevflowError } from "@/lib/devflow/types";
import { GateKey, VerificationCommand } from "@/lib/core/ports";
import { requireRole, requireUser } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GATE_KEYS = new Set(["ac", "smoke", "regression", "regressionFinalCode", "manualTest", null]);

export async function GET() {
  try {
    await requireUser();
    const service = await getVerificationService();
    return Response.json({ commands: service.listCommandsAll() });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function PUT(req: Request) {
  try {
    await requireRole("admin", "owner");
    const body = await readJson<{ commands?: any[] }>(req);
    if (!Array.isArray(body.commands)) {
      throw new DevflowError("commands 必须是数组", 400, "BAD_COMMANDS");
    }
    const service = await getVerificationService();
    const commands: VerificationCommand[] = body.commands.map((c) => normalizeCommand(c));
    // 全量替换：删掉的命令不会残留。空数组合法——但下次启动时 migrate() 会在表为空时重新播种默认命令。
    service.replaceCommands(commands);
    return Response.json({ commands: service.listCommandsAll() });
  } catch (e) {
    return errorResponse(e);
  }
}

function normalizeCommand(c: any): VerificationCommand {
  const key = String(c.key ?? "").trim();
  const label = String(c.label ?? "").trim();
  if (!key) throw new DevflowError("命令 key 不能为空", 400, "BAD_COMMANDS");
  if (!label) throw new DevflowError("命令 label 不能为空", 400, "BAD_COMMANDS");
  if (!Array.isArray(c.argv) || c.argv.length === 0 || c.argv.some((x: any) => typeof x !== "string")) {
    throw new DevflowError("argv 必须是非空字符串数组", 400, "BAD_COMMANDS");
  }
  const argv = c.argv.map((x: any) => String(x));
  assertAllowedBin(argv[0]); // 400 BIN_NOT_ALLOWED
  const gateKey = GATE_KEYS.has(c.gateKey ?? null) ? (c.gateKey ?? null) : null;
  const timeoutMs = clampInt(c.timeoutMs, 600000, 1000, 3600000);
  const expectedExitCode = Number.isInteger(Number(c.expectedExitCode)) ? Number(c.expectedExitCode) : 0;
  const envAllowlist = Array.isArray(c.envAllowlist)
    ? c.envAllowlist.map((x: any) => String(x))
    : [];
  return {
    key,
    projectKey: "default",
    label,
    argv,
    cwd: typeof c.cwd === "string" && c.cwd.trim() ? c.cwd.trim() : undefined,
    timeoutMs,
    envAllowlist,
    expectedExitCode,
    gateKey: gateKey as GateKey,
    enabled: c.enabled !== false,
  };
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}
