// lib/manager/stateMachine.ts
// 管理者：中枢状态机。调度（谁在什么时候说话）、监督（桩落盘）、
// 输入规整（用户自然语言 → 标准格式）、插话路由（各卡点确认/修改）。
//
// 流程由 config/orchestrator.json 的 flow.stages 驱动（阶段序列可任意编排）：
//   role       拉起单角色对话；until(ac/selfTest) 满足或用户确认时推进
//   review     串行拉起多个角色对抗；可配 autofix 自动修复循环
//   checkpoint 人工确认节点：停住等确认；给修改意见时原地转给 editRole 改
//   done       流程结束
// 分支语义（"够了出AC"/需求调整/中高危检测）保留在代码，不配置化。

import { AIClient } from "../ai/AIClient";
import { Storage } from "../storage/Storage";
import { isAcDraft, extractAc, extractRoleOutput } from "../roles/productRole";
import { extractSelfTestReport } from "../roles/implementerRole";
import { extractFindings } from "../roles/verifierRole";
import {
  loadOrchestratorConfig,
  getSystemPrompt,
  renderTemplate,
  rolePermission,
  Stage,
} from "../config/orchestrator";
import { RecordModel, renderRequirementRecord, renderDeployList } from "./docBuilder";

const ROLE_LABEL: Record<string, string> = {
  product: "产品角色",
  implementer: "实现角色",
  verifier: "验收角色",
  reviewer: "Review",
  dba: "DBA",
};

interface SessionInfo {
  id: string; // 角色会话 UUID
  created: boolean; // 是否已用 --session-id 建过
}

interface StateJson {
  stageIndex: number; // 当前 flow.stages 下标
  reviewIndex?: number; // review 阶段内已拉起的角色数
  fixRound?: number; // 自动修复轮次（上限 flow.fixRounds）
  sessions: Record<string, SessionInfo>;
}

export type ManagerEvent =
  | { type: "requirement"; id: string; title: string }
  | { type: "manager"; content: string }
  | { type: "role"; role: string; content: string }
  | { type: "user"; content: string }
  | { type: "checkpoint"; content: string }
  | { type: "error"; message: string };

/** 角色会话参数：write=可改码+跑验证；read=只读；none=纯对话不绑代码库 */
async function roleSendOpts(role: string, repoDir?: string) {
  const perm = await rolePermission(role);
  if (perm === "write") {
    return { addDir: repoDir, permission: "write" as const };
  }
  if (perm === "read") {
    return { addDir: repoDir, permission: "read" as const };
  }
  return {};
}

export class Manager {
  constructor(
    private ai: AIClient,
    private storage: Storage,
  ) {}

  /** 新需求：建需求 → 初始化桩 → 进入第一个 stage（澄清）。repoDir 可选 */
  async *start(title: string, repoDir?: string): AsyncGenerator<ManagerEvent> {
    const meta = await this.storage.createRequirement(title);
    if (repoDir) {
      await this.storage.updateRequirement(meta.id, { repoDir });
    }
    const record: RecordModel = {
      title: meta.title,
      requirement: title.trim(),
      ac: "",
      selfTest: "",
      findings: {},
      communication: [],
      changes: [],
      progress: ["流程：澄清中"],
      timeline: [`${now()} 需求创建，进入流程`],
    };
    const state: StateJson = { stageIndex: 0, sessions: {} };
    await this.saveRecord(meta.id, record);
    await this.saveState(meta.id, state);
    await this.storage.writeDoc(meta.id, "部署变更清单.md", renderDeployList());
    await this.storage.appendMessage(meta.id, {
      role: "manager",
      content: `收到需求，拉起产品角色：${meta.title}`,
      createdAt: now(),
    });

    yield { type: "requirement", id: meta.id, title: meta.title };
    yield { type: "manager", content: "收到需求，拉起产品角色" };

    // 进入 stage0（clarify，enter=new_requirement → 自动拉起产品角色）
    yield* this.enterStage(meta.id, state);
  }

  /** 已有需求上的用户消息：按当前阶段路由 */
  async *process(
    requirementId: string,
    userText: string,
  ): AsyncGenerator<ManagerEvent> {
    const meta = await this.storage.getRequirement(requirementId);
    if (!meta) {
      yield { type: "error", message: "需求不存在" };
      return;
    }
    const state = await this.loadState(requirementId);
    const record = await this.loadRecord(requirementId);
    const trimmed = userText.trim();
    if (!trimmed) {
      yield { type: "error", message: "消息为空" };
      return;
    }

    yield { type: "user", content: trimmed };
    await this.storage.appendMessage(meta.id, {
      role: "user",
      content: trimmed,
      createdAt: now(),
    });

    const cfg = await loadOrchestratorConfig();
    const stage = cfg.flow.stages[state.stageIndex];
    if (!stage) {
      yield { type: "error", message: "流程配置异常（阶段越界）" };
      return;
    }

    switch (stage.type) {
      case "role":
        yield* this.processRoleStage(requirementId, state, record, stage, trimmed);
        break;
      case "checkpoint":
        yield* this.processCheckpoint(requirementId, state, record, stage, trimmed);
        break;
      case "review":
        yield { type: "manager", content: "对抗验证进行中，请等待三份清单完成。" };
        break;
      case "done":
        yield { type: "manager", content: "流程已完成。" };
        break;
    }
  }

  // ===== 阶段处理 =====

  /** role 阶段：澄清路由/实现补充/自定义角色对话 */
  private async *processRoleStage(
    reqId: string,
    state: StateJson,
    record: RecordModel,
    stage: Extract<Stage, { type: "role" }>,
    trimmed: string,
  ): AsyncGenerator<ManagerEvent> {
    const role = stage.role;

    // 澄清阶段：保留"够了/需求调整/回答"三路由
    if (stage.until === "ac") {
      if (isForceAc(trimmed)) {
        record.timeline.push(`${now()} 用户要求现在输出 AC`);
        await this.saveRecord(reqId, record);
        yield* this.talkAndHandle(
          reqId, state, record, role, await renderTemplate("force_ac", {}), stage,
        );
        return;
      }
      if (isScopeChange(trimmed)) {
        record.communication.push(`${now()} 需求调整：${trimmed}`);
        record.changes.push(`${now()} 范围调整：${trimmed}`);
        await this.saveRecord(reqId, record);
        yield* this.talkAndHandle(
          reqId, state, record, role,
          await renderTemplate("scope_change", { message: trimmed }), stage,
        );
        return;
      }
      record.communication.push(`${now()} 回答：${trimmed}`);
      await this.saveRecord(reqId, record);
      yield* this.talkAndHandle(
        reqId, state, record, role,
        await renderTemplate("clarify_answer", { message: trimmed }), stage,
      );
      return;
    }

    // 实现阶段：用户补充
    if (stage.until === "selfTest") {
      yield* this.talkAndHandle(
        reqId, state, record, role,
        await renderTemplate("implement_extra", { message: trimmed }), stage,
      );
      return;
    }

    // 无 until 的自定义角色：用户确认 → 推进；否则继续对话
    if (isConfirm(trimmed)) {
      record.timeline.push(`${now()} 用户确认，阶段推进`);
      await this.saveRecord(reqId, record);
      yield { type: "manager", content: "确认通过，继续" };
      yield* this.advance(reqId, state);
      return;
    }
    yield* this.talkAndHandle(
      reqId, state, record, role,
      await renderTemplate("user_message", { message: trimmed }), stage,
    );
  }

  /** checkpoint 阶段：确认 → 推进；修改意见 → 原地转 editRole */
  private async *processCheckpoint(
    reqId: string,
    state: StateJson,
    record: RecordModel,
    stage: Extract<Stage, { type: "checkpoint" }>,
    trimmed: string,
  ): AsyncGenerator<ManagerEvent> {
    if (isConfirm(trimmed)) {
      record.timeline.push(`${now()} 用户确认，进入下一阶段`);
      await this.saveRecord(reqId, record);
      yield { type: "manager", content: "确认通过，继续" };
      yield* this.advance(reqId, state);
      return;
    }
    if (!stage.editRole) {
      yield {
        type: "manager",
        content: "请回复「确认」通过，或给修改意见。",
      };
      return;
    }
    // 原地转意见给 editRole 改
    record.changes.push(`${now()} 修改意见：${trimmed}`);
    await this.saveRecord(reqId, record);
    yield { type: "manager", content: "收到修改意见，转给角色修改" };
    const findings = this.buildFindings(record);
    const result = yield* this.talkToRole(
      reqId,
      stage.editRole,
      await renderTemplate(stage.editPrompt ?? "edit_role", {
        message: trimmed,
        findings,
      }),
    );
    if (!result) return;
    // 按内容提取（改 AC / 自测报告），重新落盘
    await this.extractFromEditOutput(reqId, state, record, result.content);
    // 回到卡点：重新播报确认提示
    const cfg = await loadOrchestratorConfig();
    const tpl = stage.prompt ?? "prompt_checkpoint";
    const hint = this.fixHint(state, cfg.flow.fixRounds);
    const msg = await renderTemplate(tpl, { hint });
    await this.storage.appendMessage(reqId, {
      role: "manager",
      content: msg,
      createdAt: now(),
    });
    yield { type: "manager", content: msg };
    yield { type: "checkpoint", content: stage.id };
  }

  /** 角色输出后的语义处理：按当前 stage 决定推进或停留 */
  private async *handleRoleOutput(
    reqId: string,
    state: StateJson,
    record: RecordModel,
    stage: Stage,
    role: string,
    content: string,
  ): AsyncGenerator<ManagerEvent> {
    if (stage.type === "role") {
      if (stage.until === "ac" && isAcDraft(content)) {
        record.ac = extractAc(content);
        record.progress = ["产品角色：AC 草案已生成"];
        record.timeline.push(`${now()} 产品角色输出 AC 草案`);
        await this.saveRecord(reqId, record);
        yield* this.advance(reqId, state);
      } else if (stage.until === "selfTest" && content.includes("## 自测报告")) {
        record.selfTest = extractSelfTestReport(content);
        record.progress = ["实现角色：自测报告已生成"];
        record.timeline.push(`${now()} 实现角色输出自测报告`);
        await this.saveRecord(reqId, record);
        yield* this.advance(reqId, state);
      } else if (!stage.until) {
        // 无 until 的自定义角色：提取审查结果存 findings（输出含审查表格时）
        const f = extractFindings(content);
        if (f.trim()) {
          record.findings[role] = f;
          record.timeline.push(`${now()} ${ROLE_LABEL[role] ?? role} 输出审查结果`);
          await this.saveRecord(reqId, record);
        }
        // 停留，等用户确认推进或继续对话
      }
    }
  }

  // ===== 阶段推进 =====

  /** stageIndex+1 并进入新阶段 */
  private async *advance(reqId: string, state: StateJson): AsyncGenerator<ManagerEvent> {
    state.stageIndex += 1;
    await this.saveState(reqId, state);
    yield* this.enterStage(reqId, state);
  }

  /** 进入新阶段：checkpoint 播报 / review 启动 / done 完成 */
  private async *enterStage(reqId: string, state: StateJson): AsyncGenerator<ManagerEvent> {
    const cfg = await loadOrchestratorConfig();
    const stage = cfg.flow.stages[state.stageIndex];
    if (!stage) return;
    switch (stage.type) {
      case "checkpoint": {
        const tpl = stage.prompt ?? "prompt_checkpoint";
        const msg = await renderTemplate(tpl, { hint: this.fixHint(state, cfg.flow.fixRounds) });
        await this.storage.appendMessage(reqId, {
          role: "manager",
          content: msg,
          createdAt: now(),
        });
        yield { type: "manager", content: msg };
        yield { type: "checkpoint", content: stage.id };
        break;
      }
      case "review":
        yield { type: "manager", content: "进入对抗验证" };
        yield* this.startReview(reqId, state);
        break;
      case "done":
        yield { type: "manager", content: "流程完成。" };
        yield { type: "checkpoint", content: "done" };
        break;
      case "role": {
        // 配置了 enter 模板：进入阶段自动给角色发首轮消息（如澄清/实现）；无 enter 则等用户发消息
        if (stage.enter) {
          const meta = await this.storage.getRequirement(reqId);
          const record = await this.loadRecord(reqId);
          const msg = await renderTemplate(stage.enter, {
            title: record.title,
            ac: record.ac,
            repoDir: meta?.repoDir ?? "",
          });
          yield* this.talkAndHandle(reqId, state, record, stage.role, msg, stage);
        }
        break;
      }
    }
  }

  /** 对抗验证：按 stage.roles 串行拉起；完成后 autofix 检测 */
  private async *startReview(
    reqId: string,
    state: StateJson,
  ): AsyncGenerator<ManagerEvent> {
    const cfg = await loadOrchestratorConfig();
    const stage = cfg.flow.stages[state.stageIndex];
    if (!stage || stage.type !== "review") return;
    const roles = stage.roles;
    const meta = await this.storage.getRequirement(reqId);
    const repoDir = meta?.repoDir ?? "";
    const record = await this.loadRecord(reqId);

    state.reviewIndex = 0;
    await this.saveState(reqId, state);
    for (let i = 0; i < roles.length; i++) {
      state.reviewIndex = i;
      await this.saveState(reqId, state);
      const role = roles[i];
      yield { type: "manager", content: `拉起 ${ROLE_LABEL[role] ?? role}，${reviewTaskDesc(role)}` };
      const tplKey = cfg.templates[`review_${role}`] ? `review_${role}` : "review_role";
      const msg = await renderTemplate(tplKey, { ac: record.ac, repoDir });
      const result = yield* this.talkToRole(reqId, role, msg);
      if (!result) return;
      const fMap = record.findings;
      fMap[role] = extractFindings(result.content);
      record.timeline.push(`${now()} ${ROLE_LABEL[role] ?? role} 输出审查结果`);
      await this.saveRecord(reqId, record);
    }

    // 全部完成 → 判断中高危 + 自动修复
    const fMap = record.findings;
    const all = roles.map((r) => fMap[r] ?? "").join("\n");
    const hasMidHigh = /[|｜]\s*(高|中)\s*[|｜]/.test(all);
    const fixRound = state.fixRound ?? 0;

    if (hasMidHigh && fixRound < cfg.flow.fixRounds && stage.autofix) {
      state.fixRound = fixRound + 1;
      state.reviewIndex = undefined;
      await this.saveState(reqId, state);
      yield {
        type: "manager",
        content: `检测到高/中危问题，自动让 ${ROLE_LABEL[stage.autofix.role] ?? stage.autofix.role} 修复（第 ${fixRound + 1}/${cfg.flow.fixRounds} 轮）`,
      };
      const findings = roles
        .map((r) => `【${ROLE_LABEL[r] ?? r}】\n${fMap[r] || "无"}`)
        .join("\n\n");
      const result = yield* this.talkToRole(
        reqId,
        stage.autofix.role,
        await renderTemplate("auto_fix", { findings }),
      );
      if (result) {
        record.selfTest = extractSelfTestReport(result.content);
        await this.saveRecord(reqId, record);
        // 跳到 autofix.goto 阶段（如 confirm-selftest 重新确认）
        const gotoIdx = cfg.flow.stages.findIndex((s) => s.id === stage.autofix?.goto);
        if (gotoIdx >= 0) {
          state.stageIndex = gotoIdx;
          state.reviewIndex = undefined;
          await this.saveState(reqId, state);
          yield* this.enterStage(reqId, state);
        }
      }
      return;
    }
    state.reviewIndex = undefined;
    await this.saveState(reqId, state);
    yield* this.advance(reqId, state);
  }

  // ===== 内部：与角色对话 =====

  /** 发消息给角色 → 收集输出 → 按当前 stage 处理（推进/停留） */
  private async *talkAndHandle(
    reqId: string,
    state: StateJson,
    record: RecordModel,
    role: string,
    message: string,
    stage: Stage,
  ): AsyncGenerator<ManagerEvent> {
    const result = yield* this.talkToRole(reqId, role, message);
    if (!result) return;
    yield* this.handleRoleOutput(reqId, state, record, stage, role, result.content);
  }

  /** 发消息给角色并收集完整输出，返回 { content, overview }；失败返回 null */
  private async *talkToRole(
    reqId: string,
    role: string,
    message: string,
  ): AsyncGenerator<ManagerEvent, { content: string; overview: string } | null, unknown> {
    const state = await this.loadState(reqId);
    const meta = await this.storage.getRequirement(reqId);

    // 会话：首次 --session-id 建，之后 --resume
    const session: SessionInfo = state.sessions[role] ?? {
      id: crypto.randomUUID(),
      created: false,
    };
    const opts = {
      resume: session.created,
      ...(await roleSendOpts(role, meta?.repoDir)),
    };
    session.created = true;
    state.sessions[role] = session;
    await this.saveState(reqId, state);

    let buffer = "";
    let failed = false;
    const systemPrompt = await getSystemPrompt(role);
    for await (const ev of this.ai.send(
      session.id,
      systemPrompt,
      [{ role: "user", content: message }],
      opts,
    )) {
      if (ev.type === "assistant") {
        buffer += ev.content;
        yield { type: "role", role, content: ev.content };
      } else if (ev.type === "result") {
        buffer = ev.content || buffer;
      } else if (ev.type === "error") {
        failed = true;
        yield { type: "error", message: ev.message };
      }
    }
    if (failed) return null;

    // 拆完整版 + 提炼版（各角色提示词要求末尾带【总览】行；fallback 不截断）
    const { content, overview } = extractRoleOutput(buffer);
    await this.storage.appendMessage(reqId, {
      role,
      content,
      overview,
      createdAt: now(),
    });
    return { content, overview };
  }

  /** 修改意见后角色输出的提取：按内容更新 AC / 自测报告 */
  private async extractFromEditOutput(
    reqId: string,
    state: StateJson,
    record: RecordModel,
    content: string,
  ): Promise<void> {
    let changed = false;
    if (isAcDraft(content)) {
      record.ac = extractAc(content);
      record.timeline.push(`${now()} AC 已更新（修改意见后）`);
      changed = true;
    }
    if (content.includes("## 自测报告")) {
      record.selfTest = extractSelfTestReport(content);
      record.timeline.push(`${now()} 自测报告已更新（修改意见后）`);
      changed = true;
    }
    if (changed) await this.saveRecord(reqId, record);
  }

  /** 拼接各角色审查结果（修复指令用） */
  private buildFindings(record: RecordModel): string {
    return Object.entries(record.findings)
      .map(([r, c]) => `【${ROLE_LABEL[r] ?? r}】\n${c || "无"}`)
      .join("\n\n");
  }

  /** 卡点提示里"已尝试多轮修复"的提示（仅当 fixRound 达上限） */
  private fixHint(state: StateJson, fixRounds: number): string {
    return state.fixRound != null && state.fixRound >= fixRounds
      ? "（已尝试多轮自动修复，仍有高/中危问题，需你确认）"
      : "";
  }

  // ===== 内部：状态与记录读写 =====

  private async loadState(reqId: string): Promise<StateJson> {
    const raw = await this.storage.readDoc(reqId, "state.json");
    if (!raw) return { stageIndex: 0, sessions: {} };
    return JSON.parse(raw) as StateJson;
  }

  private async saveState(reqId: string, state: StateJson): Promise<void> {
    await this.storage.writeDoc(reqId, "state.json", JSON.stringify(state, null, 2));
  }

  private async loadRecord(reqId: string): Promise<RecordModel> {
    const raw = await this.storage.readDoc(reqId, "record.json");
    if (!raw) {
      const meta = await this.storage.getRequirement(reqId);
      return {
        title: meta?.title ?? "",
        requirement: "",
        ac: "",
        selfTest: "",
        findings: {},
        communication: [],
        changes: [],
        progress: [],
        timeline: [],
      };
    }
    const rec = JSON.parse(raw) as RecordModel;
    if (!rec.findings) rec.findings = {};
    return rec;
  }

  private async saveRecord(reqId: string, record: RecordModel): Promise<void> {
    await this.storage.writeDoc(reqId, "record.json", JSON.stringify(record, null, 2));
    await this.storage.writeDoc(reqId, "需求记录.md", renderRequirementRecord(record));
  }
}

// ===== 工具 =====

function now(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function reviewTaskDesc(role: string): string {
  switch (role) {
    case "verifier":
      return "对照 AC 审查代码";
    case "reviewer":
      return "审查代码质量";
    case "dba":
      return "审阅数据库变更";
    default:
      return "输出审查意见";
  }
}

/** 澄清中：用户要求直接出 AC */
function isForceAc(t: string): boolean {
  return /够了|出\s*ac|生成\s*ac|写\s*ac|出草案|列出\s*ac|别再问|别问了|可以了/i.test(t);
}

/** 澄清中：用户调整需求范围 */
function isScopeChange(t: string): boolean {
  return /需求.?改|改一下|调整|其实|不要|去掉|换成|新增|取消|另外|加一个|范围改/i.test(t);
}

/** 卡点：用户确认 */
function isConfirm(t: string): boolean {
  if (/^(确认|同意|可以|没问题|好的|行|ok|yes|通过|就这样)$/i.test(t)) return true;
  return (/确认|同意|没问题/.test(t) && t.length <= 12) || t === "确认";
}

/** 卡点B：用户认为自测有问题，需要修复 */
function isNeedFix(t: string): boolean {
  return /有问题|不对|修复|错了|失败|要改|缺/i.test(t);
}
