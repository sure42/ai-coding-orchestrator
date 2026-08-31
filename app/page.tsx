"use client";

// app/page.tsx
// AI Coding Orchestrator · 三层界面
//  - 侧边栏：需求列表/历史（AC8）
//  - 主区标签：总览（各角色输出按时间线聚合，AC1-7）/ 产品角色（只读窗口）
//  - 唯一输入框：插话永远发给管理者（AC11 输入规整由管理者完成）
import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

type ChatMessage = {
  role: string;
  content: string;
  createdAt: string;
  overview?: string;
};
type Requirement = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
};
type ManagerEvent = {
  type: string;
  content?: string;
  role?: string;
  message?: string;
  id?: string;
  title?: string;
};

const ROLE_LABEL: Record<string, string> = {
  user: "你",
  manager: "管理者",
  product: "产品角色",
  implementer: "实现角色",
  verifier: "验收角色",
  reviewer: "Review",
  dba: "DBA",
};

export default function Page() {
  const [requirements, setRequirements] = useState<Requirement[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeTitle, setActiveTitle] = useState("");
  const [activeDir, setActiveDir] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [recordJson, setRecordJson] = useState<any>(null);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [tab, setTab] = useState<string>("overview");
  const [activeRepoDir, setActiveRepoDir] = useState("");
  const [codebases, setCodebases] = useState<string[]>([]);
  const [selectedCodebase, setSelectedCodebase] = useState("");
  // 内联输入：添加代码库 / 绑定代码库（替代 window.prompt，R2）
  const [addingCodebase, setAddingCodebase] = useState(false);
  const [codebaseInput, setCodebaseInput] = useState("");
  const [bindingRepo, setBindingRepo] = useState(false);
  const [repoInput, setRepoInput] = useState("");
  // 编排配置编辑器（角色提示词 / 消息模板 / 流程）
  const [cfgOpen, setCfgOpen] = useState(false);
  const [cfgEdit, setCfgEdit] = useState<any>(null);
  const [cfgBuiltin, setCfgBuiltin] = useState<any>(null);
  const [cfgSaving, setCfgSaving] = useState(false);
  const [cfgMsg, setCfgMsg] = useState("");
  const [newRoleName, setNewRoleName] = useState("");

  // 流式输出累积（ref 存数据，state 用于渲染）
  const streamRef = useRef("");
  const [streamRole, setStreamRole] = useState<string | null>(null);
  const [streamContent, setStreamContent] = useState("");
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    loadList();
  }, []);

  // 加载全局代码库，默认选中第一个
  useEffect(() => {
    (async () => {
      try {
        const r = await fetch("/api/codebases");
        const list = (await r.json()) as string[];
        setCodebases(list);
        if (list.length) setSelectedCodebase(list[0]);
      } catch {
        /* 忽略 */
      }
    })();
  }, []);

  useEffect(() => {
    if (activeId) loadDetail(activeId);
    else {
      setMessages([]);
      setRecordJson(null);
      setActiveTitle("");
      setActiveDir("");
    }
  }, [activeId]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streamContent]);

  async function loadList() {
    try {
      const r = await fetch("/api/requirements");
      const data = (await r.json()) as Requirement[];
      setRequirements(data);
      if (data.length && !activeId) setActiveId(data[0].id);
    } catch {
      /* 忽略 */
    }
  }

  async function loadDetail(id: string) {
    try {
      const r = await fetch(`/api/requirements/${id}`);
      const data = await r.json();
      setMessages(data.messages ?? []);
      setRecordJson(data.recordJson ?? null);
      setActiveTitle(data.title ?? "");
      setActiveDir(data.dir ?? "");
      setActiveRepoDir(data.repoDir ?? "");
    } catch {
      /* 忽略 */
    }
  }

  // R2：绑定/改绑代码库 → 内联输入框（不再用 window.prompt）
  function startBindRepo() {
    if (!activeId) return;
    setRepoInput(activeRepoDir || "");
    setBindingRepo(true);
  }

  async function confirmBindRepo() {
    if (!activeId) return;
    const v = repoInput.trim();
    try {
      await fetch(`/api/requirements/${activeId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repoDir: v }),
      });
      if (activeId) loadDetail(activeId);
    } catch {
      /* 忽略 */
    }
    setBindingRepo(false);
  }

  // R2：添加代码库 → 内联输入框
  async function confirmAddCodebase() {
    const v = codebaseInput.trim();
    if (!v) return;
    try {
      const res = await fetch("/api/codebases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: v }),
      });
      const list = (await res.json()) as string[];
      setCodebases(list);
      if (list.length) setSelectedCodebase(list[list.length - 1]);
      setCodebaseInput("");
      setAddingCodebase(false);
    } catch {
      /* 忽略 */
    }
  }

  // ===== 编排配置编辑器 =====
  async function openCfg() {
    try {
      const r = await fetch("/api/orchestrator");
      const data = await r.json();
      setCfgEdit(JSON.parse(JSON.stringify(data.config)));
      setCfgBuiltin(data.builtin);
      setCfgMsg(data.custom ? "当前为自定义配置，改完点保存" : "当前为内置默认配置");
      setCfgOpen(true);
    } catch {
      setCfgMsg("加载配置失败");
    }
  }
  function setCfgRolePrompt(k: string, v: string) {
    setCfgEdit((c: any) => ({
      ...c,
      roles: { ...c.roles, [k]: { ...c.roles[k], systemPrompt: v } },
    }));
  }
  function setCfgRolePermission(k: string, v: string) {
    setCfgEdit((c: any) => ({
      ...c,
      roles: { ...c.roles, [k]: { ...c.roles[k], permission: v } },
    }));
  }
  function addRole() {
    const n = newRoleName.trim();
    if (!n || (cfgEdit && cfgEdit.roles[n])) return;
    setCfgEdit((c: any) => ({
      ...c,
      roles: {
        ...c.roles,
        [n]: {
          systemPrompt: `你是 ${n} 角色。\n\n每次输出末尾，另起一行以【总览】开头写一句可理解的对话版总结：讲清这轮做了什么/问了什么重点，一两句话即可，不要用省略号截断正文。`,
          permission: "read",
        },
      },
    }));
    setNewRoleName("");
  }
  function removeRole(k: string) {
    setCfgEdit((c: any) => {
      const roles = { ...c.roles };
      delete roles[k];
      const stages = c.flow.stages
        .map((s: any) => {
          if (s.type === "role" && s.role === k) return null;
          if (s.type === "review") {
            return {
              ...s,
              roles: s.roles.filter((r: string) => r !== k),
              autofix: s.autofix?.role === k ? undefined : s.autofix,
            };
          }
          if (s.type === "checkpoint" && s.editRole === k)
            return { ...s, editRole: undefined };
          return s;
        })
        .filter(Boolean);
      return { ...c, roles, flow: { ...c.flow, stages } };
    });
  }
  function setCfgTemplate(k: string, v: string) {
    setCfgEdit((c: any) => ({ ...c, templates: { ...c.templates, [k]: v } }));
  }
  function setCfgFlow(patch: any) {
    setCfgEdit((c: any) => ({ ...c, flow: { ...c.flow, ...patch } }));
  }
  // —— 阶段序列编辑 ——
  function updateStage(i: number, patch: any) {
    setCfgEdit((c: any) => {
      const stages = c.flow.stages.map((s: any, idx: number) =>
        idx === i ? { ...s, ...patch } : s,
      );
      return { ...c, flow: { ...c.flow, stages } };
    });
  }
  function addStage() {
    setCfgEdit((c: any) => ({
      ...c,
      flow: {
        ...c.flow,
        stages: [
          ...c.flow.stages,
          { id: `stage${c.flow.stages.length + 1}`, type: "checkpoint" },
        ],
      },
    }));
  }
  function removeStage(i: number) {
    setCfgEdit((c: any) => ({
      ...c,
      flow: {
        ...c.flow,
        stages: c.flow.stages.filter((_: any, idx: number) => idx !== i),
      },
    }));
  }
  function moveStage(i: number, dir: number) {
    setCfgEdit((c: any) => {
      const stages = [...c.flow.stages];
      const j = i + dir;
      if (j < 0 || j >= stages.length) return c;
      [stages[i], stages[j]] = [stages[j], stages[i]];
      return { ...c, flow: { ...c.flow, stages } };
    });
  }
  async function saveCfg() {
    setCfgSaving(true);
    try {
      const r = await fetch("/api/orchestrator", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cfgEdit),
      });
      const d = await r.json();
      setCfgMsg(d.ok ? "✅ 已保存（下次对话生效）" : `保存失败：${d.error}`);
    } catch {
      setCfgMsg("保存失败");
    }
    setCfgSaving(false);
  }
  function resetCfg() {
    if (cfgBuiltin) {
      setCfgEdit(JSON.parse(JSON.stringify(cfgBuiltin)));
      setCfgMsg("已恢复内置默认，点保存生效");
    }
  }

  function pushMsg(m: ChatMessage) {
    setMessages((prev) => [...prev, m]);
  }

  function handleEvent(ev: ManagerEvent) {
    switch (ev.type) {
      case "requirement": {
        setActiveId(ev.id ?? null);
        loadList();
        break;
      }
      case "user":
        pushMsg({ role: "user", content: ev.content ?? "", createdAt: isoNow() });
        break;
      case "manager":
        pushMsg({ role: "manager", content: ev.content ?? "", createdAt: isoNow() });
        break;
      case "role": {
        streamRef.current += ev.content ?? "";
        setStreamRole(ev.role ?? "product");
        setStreamContent(streamRef.current);
        break;
      }
      case "checkpoint":
        pushMsg({
          role: "manager",
          content: `🔒 ${ev.content ?? ""}`,
          createdAt: isoNow(),
        });
        break;
      case "error":
        pushMsg({ role: "manager", content: `⚠️ ${ev.message ?? ev.content}`, createdAt: isoNow() });
        break;
      case "end": {
        if (streamRole) {
          pushMsg({
            role: streamRole,
            content: streamRef.current,
            createdAt: isoNow(),
          });
        }
        streamRef.current = "";
        setStreamRole(null);
        setStreamContent("");
        break;
      }
    }
  }

  async function send() {
    const text = input.trim();
    if (!text || streaming) return;
    setInput("");
    setStreaming(true);
    streamRef.current = "";
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requirementId: activeId,
          message: text,
          repoDir: activeId ? undefined : selectedCodebase,
        }),
      });
      if (!res.body) return;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() ?? "";
        for (const part of parts) {
          const line = part.split("\n").find((l) => l.startsWith("data: "));
          if (!line) continue;
          try {
            handleEvent(JSON.parse(line.slice(6)));
          } catch {
            /* 忽略坏行 */
          }
        }
      }
    } finally {
      setStreaming(false);
      // 流结束：刷新详情（消息已落盘到 chat.jsonl / 需求记录已更新）
      if (activeId) loadDetail(activeId);
      else loadList();
    }
  }

  // 角色标签：总览 + 所有出现的非 user/manager 角色
  const roleTabs = Array.from(
    new Set(
      messages
        .map((m) => m.role)
        .filter((r) => r && r !== "user" && r !== "manager"),
    ),
  );
  const visible =
    tab === "overview" ? messages : messages.filter((m) => m.role === tab);

  return (
    <div style={styles.page}>
      {/* 侧边栏：需求列表/历史 */}
      <aside style={styles.sidebar}>
        {/* 代码库区（与对话无关，独立管理） */}
        <div style={styles.sidebarHeader}>
          <span>代码库</span>
          {!addingCodebase && (
            <button onClick={() => setAddingCodebase(true)} style={styles.newBtn}>
              + 添加
            </button>
          )}
        </div>
        {addingCodebase && (
          <div style={styles.inlineInputRow}>
            <input
              value={codebaseInput}
              onChange={(e) => setCodebaseInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && confirmAddCodebase()}
              placeholder="代码库绝对路径"
              style={styles.inlineInput}
              autoFocus
            />
            <button onClick={confirmAddCodebase} style={styles.inlineBtn}>
              确认
            </button>
            <button
              onClick={() => {
                setAddingCodebase(false);
                setCodebaseInput("");
              }}
              style={styles.inlineBtn}
            >
              取消
            </button>
          </div>
        )}
        <div style={styles.sidebarListCompact}>
          {codebases.length === 0 && (
            <div style={styles.empty}>先添加代码库（新建需求时自动绑定）</div>
          )}
          {codebases.map((cb) => (
            <button
              key={cb}
              onClick={() => setSelectedCodebase(cb)}
              style={{
                ...styles.sidebarItem,
                ...(cb === selectedCodebase ? styles.sidebarItemActive : {}),
              }}
            >
              <div style={styles.sidebarTitle} title={cb}>
                {shortName(cb)}
              </div>
              <div style={styles.sidebarTime}>{cb}</div>
            </button>
          ))}
        </div>
        {/* 需求列表区 */}
        <div style={styles.sidebarHeader}>
          <span>需求列表</span>
          <button onClick={() => setActiveId(null)} style={styles.newBtn}>
            + 新建
          </button>
        </div>
        <div style={styles.sidebarList}>
          {requirements.length === 0 && (
            <div style={styles.empty}>还没有需求，从输入框开始</div>
          )}
          {requirements.map((r) => (
            <button
              key={r.id}
              onClick={() => setActiveId(r.id)}
              style={{
                ...styles.sidebarItem,
                ...(r.id === activeId ? styles.sidebarItemActive : {}),
              }}
            >
              <div style={styles.sidebarTitle}>{r.title}</div>
              <div style={styles.sidebarTime}>{fmtTime(r.createdAt)}</div>
            </button>
          ))}
        </div>
        {/* 编排配置入口 */}
        <button onClick={openCfg} style={styles.cfgBtn}>
          ⚙ 编排配置
        </button>
      </aside>

      {/* 主区 */}
      <main style={styles.main}>
        {/* 顶部：标签 + 当前需求信息 */}
        <header style={styles.header}>
          <div style={styles.tabs}>
            <button
              style={tab === "overview" ? styles.tabActive : styles.tab}
              onClick={() => setTab("overview")}
            >
              总览
            </button>
            {roleTabs.map((r) => (
              <button
                key={r}
                style={tab === r ? styles.tabActive : styles.tab}
                onClick={() => setTab(r)}
              >
                {ROLE_LABEL[r] ?? r}
              </button>
            ))}
          </div>
          {activeTitle && (
            <div style={styles.headerInfo}>
              <span style={styles.headerTitle}>{activeTitle}</span>
              {activeDir && <span style={styles.headerDir}>{activeDir}</span>}
              {activeId && (
                bindingRepo ? (
                  <span style={styles.headerRepo}>
                    <input
                      value={repoInput}
                      onChange={(e) => setRepoInput(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && confirmBindRepo()}
                      placeholder="代码库绝对路径（留空解除）"
                      style={styles.headerRepoInput}
                      autoFocus
                    />
                    <button onClick={confirmBindRepo} style={styles.bindBtn}>
                      确认
                    </button>
                    <button
                      onClick={() => setBindingRepo(false)}
                      style={styles.bindBtn}
                    >
                      取消
                    </button>
                  </span>
                ) : (
                  <span style={styles.headerRepo}>
                    代码库：{activeRepoDir || "未绑定"}
                    <button onClick={startBindRepo} style={styles.bindBtn}>
                      {activeRepoDir ? "改绑" : "绑定"}
                    </button>
                  </span>
                )
              )}
            </div>
          )}
        </header>

        {/* 时间线（总览）或单角色只读 */}
        <div style={styles.timeline}>
          {visible.map((m, i) => (
            <div key={i} style={styles.msgRow}>
              <span style={{ ...styles.msgRole, ...roleColor(m.role) }}>
                {ROLE_LABEL[m.role] ?? m.role}
              </span>
              <div style={styles.msgBubble}>
                {/* 产品角色窗口显示完整版；总览显示提炼版（overview）；统一 markdown 渲染 */}
                <div className="md-body">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>
                    {tab === "overview" ? m.overview ?? m.content : m.content}
                  </ReactMarkdown>
                </div>
              </div>
            </div>
          ))}
          {streamRole && (
            <div style={styles.msgRow}>
              <span style={{ ...styles.msgRole, ...roleColor(streamRole) }}>
                {ROLE_LABEL[streamRole] ?? streamRole}
              </span>
              <div style={styles.msgBubble}>
                <div className="md-body">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>
                    {streamContent}
                  </ReactMarkdown>
                </div>
              </div>
            </div>
          )}
          <div ref={endRef} />
        </div>

        {/* 统一插话：永远发给管理者 */}
        <footer style={styles.footer}>
          <div style={styles.inputWrap}>
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && send()}
              placeholder={
                activeId
                  ? "插话给管理者（回答澄清 / 调整需求 / 确认）"
                  : "一句话描述需求，例如：给门户端加订单导出功能…"
              }
              style={styles.input}
              disabled={streaming}
            />
            <button onClick={send} style={styles.sendBtn} disabled={streaming}>
              {streaming ? "…" : "发送"}
            </button>
          </div>
          {activeId && (
            <div style={styles.stubNote}>
              桩已落盘于 <code>{activeDir || "docs/…"}</code>（需求记录.md）
            </div>
          )}
        </footer>
      </main>

      {/* 编排配置编辑器弹窗 */}
      {cfgOpen && cfgEdit && (
        <div style={styles.modalMask} onClick={() => setCfgOpen(false)}>
          <div style={styles.modalPanel} onClick={(e) => e.stopPropagation()}>
            <div style={styles.modalHeader}>
              <span style={{ fontWeight: 600, fontSize: 14 }}>编排配置</span>
              <div style={{ display: "flex", gap: 6 }}>
                <button onClick={resetCfg} style={styles.bindBtn}>
                  恢复默认
                </button>
                <button onClick={() => setCfgOpen(false)} style={styles.bindBtn}>
                  关闭
                </button>
              </div>
            </div>
            <div style={styles.modalBody}>
              <section>
                <h4 style={styles.cfgSectionTitle}>
                  角色（可新增自定义；permission 控制权限）
                </h4>
                {Object.keys(cfgEdit.roles).map((k) => (
                  <div key={k} style={styles.cfgField}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span style={{ ...styles.cfgLabel, margin: 0, fontWeight: 600 }}>
                        {k}
                      </span>
                      <select
                        value={cfgEdit.roles[k].permission}
                        onChange={(e) => setCfgRolePermission(k, e.target.value)}
                        style={styles.cfgSelect}
                      >
                        <option value="none">none 纯对话</option>
                        <option value="read">read 只读</option>
                        <option value="write">write 可改码</option>
                      </select>
                      <button onClick={() => removeRole(k)} style={styles.bindBtn}>
                        删
                      </button>
                    </div>
                    <textarea
                      value={cfgEdit.roles[k].systemPrompt}
                      onChange={(e) => setCfgRolePrompt(k, e.target.value)}
                      rows={6}
                      style={styles.cfgTextarea}
                    />
                  </div>
                ))}
                <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
                  <input
                    value={newRoleName}
                    onChange={(e) => setNewRoleName(e.target.value)}
                    placeholder="新角色名（如 security_review）"
                    style={styles.cfgInput}
                  />
                  <button onClick={addRole} style={styles.bindBtn}>
                    + 添加角色
                  </button>
                </div>
              </section>
              <section>
                <h4 style={styles.cfgSectionTitle}>
                  消息模板（{`{var}`} 占位在发送时替换）
                </h4>
                {Object.keys(cfgEdit.templates).map((k) => (
                  <label key={k} style={styles.cfgField}>
                    <span style={styles.cfgLabel}>{k}</span>
                    <textarea
                      value={cfgEdit.templates[k]}
                      onChange={(e) => setCfgTemplate(k, e.target.value)}
                      rows={3}
                      style={styles.cfgTextarea}
                    />
                  </label>
                ))}
              </section>
              <section>
                <h4 style={styles.cfgSectionTitle}>
                  流程阶段（顺序执行；checkpoint=任意位置插入人工确认）
                </h4>
                {cfgEdit.flow.stages.map((s: any, i: number) => (
                  <div key={i} style={styles.stageRow}>
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <span style={{ ...styles.cfgLabel, margin: 0, minWidth: 18 }}>
                        {i}
                      </span>
                      <select
                        value={s.type}
                        onChange={(e) => updateStage(i, { type: e.target.value })}
                        style={styles.cfgSelect}
                      >
                        <option value="role">role 角色对话</option>
                        <option value="review">review 对抗</option>
                        <option value="checkpoint">checkpoint 人工确认</option>
                        <option value="done">done 结束</option>
                      </select>
                      <input
                        value={s.id}
                        onChange={(e) => updateStage(i, { id: e.target.value })}
                        style={{ ...styles.cfgInput, width: 110, flex: "none" }}
                        placeholder="阶段id"
                      />
                      <button onClick={() => moveStage(i, -1)} style={styles.bindBtn}>
                        ↑
                      </button>
                      <button onClick={() => moveStage(i, 1)} style={styles.bindBtn}>
                        ↓
                      </button>
                      <button onClick={() => removeStage(i)} style={styles.bindBtn}>
                        删
                      </button>
                    </div>
                    {s.type === "role" && (
                      <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                        <select
                          value={s.role}
                          onChange={(e) => updateStage(i, { role: e.target.value })}
                          style={styles.cfgSelect}
                        >
                          {Object.keys(cfgEdit.roles).map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                        </select>
                        <select
                          value={s.until ?? ""}
                          onChange={(e) =>
                            updateStage(i, { until: e.target.value || undefined })
                          }
                          style={styles.cfgSelect}
                        >
                          <option value="">无(用户确认推进)</option>
                          <option value="ac">until=ac(出AC推进)</option>
                          <option value="selfTest">until=selfTest(出自测推进)</option>
                        </select>
                      </div>
                    )}
                    {s.type === "review" && (
                      <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                        <input
                          value={s.roles.join(", ")}
                          onChange={(e) =>
                            updateStage(i, {
                              roles: e.target.value
                                .split(/[,，\s]+/)
                                .filter(Boolean),
                            })
                          }
                          style={styles.cfgInput}
                          placeholder="对抗角色列表，逗号分隔"
                        />
                      </div>
                    )}
                    {s.type === "checkpoint" && (
                      <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                        <select
                          value={s.editRole ?? ""}
                          onChange={(e) =>
                            updateStage(i, { editRole: e.target.value || undefined })
                          }
                          style={styles.cfgSelect}
                        >
                          <option value="">无(修改意见不转)</option>
                          {Object.keys(cfgEdit.roles).map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                        </select>
                        <input
                          value={s.prompt ?? ""}
                          onChange={(e) => updateStage(i, { prompt: e.target.value })}
                          style={styles.cfgInput}
                          placeholder="提示模板key"
                        />
                        <input
                          value={s.editPrompt ?? ""}
                          onChange={(e) =>
                            updateStage(i, { editPrompt: e.target.value })
                          }
                          style={styles.cfgInput}
                          placeholder="修改指令模板key"
                        />
                      </div>
                    )}
                  </div>
                ))}
                <div style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 10 }}>
                  <button onClick={addStage} style={styles.bindBtn}>
                    + 添加阶段
                  </button>
                  <span style={{ fontSize: 11, color: "#94a3b8" }}>
                    checkpoint 即人工确认点，可插在任何位置
                  </span>
                </div>
                <label style={styles.cfgField}>
                  <span style={styles.cfgLabel}>自动修复轮次（fixRounds）</span>
                  <input
                    type="number"
                    min={0}
                    value={cfgEdit.flow.fixRounds}
                    onChange={(e) =>
                      setCfgFlow({ fixRounds: Number(e.target.value) || 0 })
                    }
                    style={styles.cfgInput}
                  />
                </label>
              </section>
            </div>
            <div style={styles.modalFooter}>
              <span style={{ fontSize: 12, color: "#94a3b8" }}>{cfgMsg}</span>
              <button
                onClick={saveCfg}
                style={styles.sendBtn}
                disabled={cfgSaving}
              >
                {cfgSaving ? "保存中…" : "保存"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function isoNow(): string {
  return new Date().toISOString();
}

function fmtTime(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function shortName(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

function roleColor(role: string): Record<string, string> {
  switch (role) {
    case "user":
      return { color: "#2563eb" };
    case "manager":
      return { color: "#9333ea" };
    case "product":
      return { color: "#059669" };
    case "implementer":
      return { color: "#d97706" };
    case "verifier":
      return { color: "#dc2626" };
    case "reviewer":
      return { color: "#7c3aed" };
    case "dba":
      return { color: "#0891b2" };
    default:
      return { color: "#64748b" };
  }
}

const styles: Record<string, React.CSSProperties> = {
  page: {
    display: "flex",
    height: "100vh",
    fontFamily:
      '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
  },
  sidebar: {
    width: 260,
    borderRight: "1px solid #e2e8f0",
    display: "flex",
    flexDirection: "column",
    background: "#f8fafc",
  },
  sidebarHeader: {
    padding: "14px 16px",
    fontWeight: 600,
    fontSize: 14,
    borderBottom: "1px solid #e2e8f0",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
  },
  newBtn: {
    padding: "3px 10px",
    border: "1px solid #c7d2fe",
    borderRadius: 6,
    background: "#eef2ff",
    color: "#4338ca",
    fontSize: 12,
    cursor: "pointer",
  },
  sidebarList: {
    overflowY: "auto",
    flex: 1,
  },
  sidebarListCompact: {
    maxHeight: 170,
    overflowY: "auto",
    borderBottom: "1px solid #e2e8f0",
  },
  inlineInputRow: {
    display: "flex",
    gap: 6,
    padding: "8px 16px",
    alignItems: "center",
    borderBottom: "1px solid #e2e8f0",
  },
  inlineInput: {
    flex: 1,
    minWidth: 0,
    padding: "6px 8px",
    border: "1px solid #cbd5e1",
    borderRadius: 6,
    fontSize: 12,
    outline: "none",
  },
  inlineBtn: {
    padding: "5px 8px",
    border: "1px solid #c7d2fe",
    borderRadius: 6,
    background: "#eef2ff",
    color: "#4338ca",
    fontSize: 11,
    cursor: "pointer",
    flexShrink: 0,
  },
  headerRepoInput: {
    flex: 1,
    minWidth: 0,
    padding: "3px 8px",
    border: "1px solid #cbd5e1",
    borderRadius: 4,
    fontSize: 11,
    outline: "none",
  },
  sidebarItem: {
    display: "block",
    width: "100%",
    textAlign: "left",
    padding: "10px 16px",
    border: "none",
    borderBottom: "1px solid #f1f5f9",
    background: "transparent",
    cursor: "pointer",
  },
  sidebarItemActive: {
    background: "#e0e7ff",
  },
  sidebarTitle: {
    fontSize: 13,
    fontWeight: 500,
    color: "#0f172a",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  sidebarTime: {
    fontSize: 11,
    color: "#94a3b8",
    marginTop: 2,
  },
  empty: {
    padding: "16px",
    fontSize: 12,
    color: "#94a3b8",
  },
  cfgBtn: {
    margin: "10px 16px",
    padding: "7px 12px",
    border: "1px solid #c7d2fe",
    borderRadius: 6,
    background: "#eef2ff",
    color: "#4338ca",
    fontSize: 12,
    cursor: "pointer",
    flexShrink: 0,
  },
  modalMask: {
    position: "fixed",
    inset: 0,
    background: "rgba(15, 23, 42, 0.45)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 100,
  },
  modalPanel: {
    width: "min(720px, 92vw)",
    height: "min(80vh, 700px)",
    background: "#fff",
    borderRadius: 12,
    boxShadow: "0 20px 50px rgba(0,0,0,0.25)",
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
  },
  modalHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "12px 16px",
    borderBottom: "1px solid #e2e8f0",
  },
  modalBody: {
    flex: 1,
    overflowY: "auto",
    padding: "14px 16px",
  },
  modalFooter: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "10px 16px",
    borderTop: "1px solid #e2e8f0",
  },
  cfgSectionTitle: {
    margin: "14px 0 8px",
    fontSize: 13,
    fontWeight: 600,
    color: "#0f172a",
  },
  cfgField: {
    display: "block",
    marginBottom: 10,
  },
  cfgLabel: {
    display: "block",
    fontSize: 12,
    color: "#64748b",
    marginBottom: 4,
  },
  cfgTextarea: {
    width: "100%",
    padding: "8px 10px",
    border: "1px solid #cbd5e1",
    borderRadius: 6,
    fontSize: 12,
    fontFamily: "monospace",
    lineHeight: 1.5,
    resize: "vertical",
    outline: "none",
    background: "#f8fafc",
  },
  cfgInput: {
    width: "100%",
    padding: "7px 10px",
    border: "1px solid #cbd5e1",
    borderRadius: 6,
    fontSize: 12,
    outline: "none",
  },
  cfgSelect: {
    padding: "6px 8px",
    border: "1px solid #cbd5e1",
    borderRadius: 6,
    fontSize: 12,
    background: "#f8fafc",
    outline: "none",
  },
  stageRow: {
    border: "1px solid #e2e8f0",
    borderRadius: 8,
    padding: "8px 10px",
    marginBottom: 8,
    background: "#fff",
  },
  main: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
  },
  header: {
    display: "flex",
    alignItems: "center",
    gap: 16,
    padding: "10px 16px",
    borderBottom: "1px solid #e2e8f0",
  },
  tabs: { display: "flex", gap: 4 },
  tab: {
    padding: "6px 14px",
    border: "1px solid transparent",
    borderRadius: 6,
    background: "transparent",
    cursor: "pointer",
    fontSize: 13,
    color: "#64748b",
  },
  tabActive: {
    padding: "6px 14px",
    border: "1px solid #c7d2fe",
    borderRadius: 6,
    background: "#eef2ff",
    cursor: "pointer",
    fontSize: 13,
    color: "#4338ca",
    fontWeight: 600,
  },
  headerInfo: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    gap: 2,
    minWidth: 0,
  },
  headerTitle: {
    fontSize: 14,
    fontWeight: 600,
    color: "#0f172a",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  headerDir: {
    fontSize: 11,
    color: "#94a3b8",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  headerRepo: {
    fontSize: 11,
    color: "#94a3b8",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    display: "flex",
    alignItems: "center",
    gap: 6,
  },
  bindBtn: {
    padding: "1px 8px",
    border: "1px solid #c7d2fe",
    borderRadius: 4,
    background: "#eef2ff",
    color: "#4338ca",
    fontSize: 11,
    cursor: "pointer",
  },
  timeline: {
    flex: 1,
    overflowY: "auto",
    padding: "16px 20px",
  },
  msgRow: {
    display: "flex",
    alignItems: "flex-start",
    gap: 10,
    marginBottom: 14,
  },
  msgRole: {
    fontSize: 12,
    fontWeight: 600,
    minWidth: 56,
    paddingTop: 4,
    flexShrink: 0,
  },
  msgBubble: {
    background: "#f8fafc",
    border: "1px solid #e2e8f0",
    borderRadius: 8,
    padding: "10px 14px",
    maxWidth: "100%",
    overflowX: "auto",
  },
  footer: {
    borderTop: "1px solid #e2e8f0",
    padding: "12px 16px",
    background: "#fff",
  },
  inputWrap: {
    display: "flex",
    gap: 8,
  },
  input: {
    flex: 1,
    padding: "10px 14px",
    border: "1px solid #cbd5e1",
    borderRadius: 8,
    fontSize: 14,
    outline: "none",
  },
  sendBtn: {
    padding: "10px 20px",
    border: "none",
    borderRadius: 8,
    background: "#4338ca",
    color: "#fff",
    fontSize: 14,
    cursor: "pointer",
  },
  stubNote: {
    marginTop: 8,
    fontSize: 11,
    color: "#94a3b8",
  },
};
