"use client";

import { useEffect, useState } from "react";
import { AppShell, PageHeader } from "@/app/components/AppShell";
import { Spinner, formatDateTime } from "@/app/components/ui";

type Config = {
  adapter: string;
  implementMode: string;
  intentMaxAttempts: number;
  reviewConcurrency: number;
  fixRounds: number;
  changesetMaxBytes: number;
  ccBin: string;
  dbPath: string;
  workspaceRoot: string;
};

export default function SettingsPage() {
  const [cfg, setCfg] = useState<Config | null>(null);
  const [defaults, setDefaults] = useState<Config | null>(null);
  const [health, setHealth] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function load() {
    try {
      const [r1, r2] = await Promise.all([
        fetch("/api/settings"),
        fetch("/api/health"),
      ]);
      const d = await r1.json();
      if (!r1.ok) throw new Error(d.error ?? "读取设置失败");
      setCfg(d.config);
      setDefaults(d.defaults);
      setHealth(r2.ok ? await r2.json() : { ok: false });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  function set<K extends keyof Config>(key: K, value: Config[K]) {
    setCfg((c) => (c ? { ...c, [key]: value } : c));
  }

  async function save() {
    if (!cfg) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cfg),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "保存失败");
      setCfg(data.config);
      setNotice("设置已保存。数据库/工作区路径变更会在下次请求时生效。");
      const h = await fetch("/api/health");
      setHealth(await h.json());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <AppShell>
      <PageHeader
        kicker="本地运行配置"
        title="设置"
        description="适配器、路径与循环参数。环境变量优先于本页配置；保存后下一次请求生效。"
      />

      {loading || !cfg ? (
        <Spinner label="读取配置…" />
      ) : (
        <div className="settings-grid">
          <section className="panel">
            <div className="panel-head">
              <div>
                <p className="panel-title">Agent</p>
                <p className="panel-note">
                  当前健康状态：{health?.ok ? "正常" : "异常"} ·{" "}
                  {health?.requirements ?? 0} 个需求
                </p>
              </div>
            </div>
            <div className="form-grid">
              <label className="field">
                <span>默认适配器</span>
                <select
                  value={cfg.adapter}
                  onChange={(e) => set("adapter", e.target.value)}
                >
                  <option value="mock">Mock（不耗额度）</option>
                  <option value="claude-cli">Claude Code CLI</option>
                </select>
              </label>
              <label className="field">
                <span>CC_BIN</span>
                <input
                  value={cfg.ccBin}
                  onChange={(e) => set("ccBin", e.target.value)}
                  placeholder="claude"
                />
              </label>
              <label className="field">
                <span>实现模式</span>
                <select
                  value={cfg.implementMode}
                  onChange={(e) => set("implementMode", e.target.value)}
                >
                  <option value="intent-loop">intent 循环（一条 AC 一次调用）</option>
                  <option value="single">single（一次调用）</option>
                </select>
              </label>
              <label className="field">
                <span>intent 最大尝试次数</span>
                <input
                  type="number"
                  min={1}
                  max={5}
                  value={cfg.intentMaxAttempts}
                  onChange={(e) => set("intentMaxAttempts", Number(e.target.value))}
                />
              </label>
              <label className="field">
                <span>自动修复轮次</span>
                <input
                  type="number"
                  min={0}
                  max={10}
                  value={cfg.fixRounds}
                  onChange={(e) => set("fixRounds", Number(e.target.value))}
                />
              </label>
              <label className="field">
                <span>审查并发数</span>
                <input
                  type="number"
                  min={1}
                  max={3}
                  value={cfg.reviewConcurrency}
                  onChange={(e) => set("reviewConcurrency", Number(e.target.value))}
                />
              </label>
              <label className="field">
                <span>变更集上限（字节）</span>
                <input
                  type="number"
                  min={1024}
                  step={1024}
                  value={cfg.changesetMaxBytes}
                  onChange={(e) => set("changesetMaxBytes", Number(e.target.value))}
                />
              </label>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <div>
                <p className="panel-title">存储路径</p>
                <p className="panel-note">
                  相对路径以项目根目录为基准。改路径不会自动迁移已有数据。
                </p>
              </div>
            </div>
            <label className="field">
              <span>SQLite 数据库</span>
              <input
                value={cfg.dbPath}
                onChange={(e) => set("dbPath", e.target.value)}
              />
            </label>
            <label className="field">
              <span>工作区根目录</span>
              <input
                value={cfg.workspaceRoot}
                onChange={(e) => set("workspaceRoot", e.target.value)}
              />
            </label>
            <div className="settings-note">
              <p className="mini-heading">环境变量</p>
              <p>
                <code>DEVFLOW_DB</code> · <code>WORKSPACE_ROOT</code> ·{" "}
                <code>AGENT_ADAPTER</code> · <code>CC_BIN</code> ·{" "}
                <code>CC_TIMEOUT_MS</code>
              </p>
            </div>
          </section>

          <ApiTokenSection />

          <VerificationCommandsEditor />

          <section className="panel settings-foot">
            <div className="panel-head">
              <div>
                <p className="panel-title">保存</p>
                <p className="panel-note">
                  适配器切到 Claude Code CLI 前，确认本机 <code>CC_BIN</code> 可执行且已配置认证。
                </p>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                disabled={saving}
                onClick={save}
              >
                {saving ? "保存中…" : "保存设置"}
              </button>
            </div>
            {notice ? <p className="form-notice">{notice}</p> : null}
            {error ? <p className="form-error">{error}</p> : null}
            {defaults ? (
              <details className="defaults">
                <summary>内置默认值</summary>
                <pre>{JSON.stringify(defaults, null, 2)}</pre>
              </details>
            ) : null}
          </section>
        </div>
      )}
    </AppShell>
  );
}

type TokenInfo = {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
};

function ApiTokenSection() {
  const [authOn, setAuthOn] = useState<boolean | null>(null);
  const [tokens, setTokens] = useState<TokenInfo[]>([]);
  const [name, setName] = useState("");
  const [expiresInDays, setExpiresInDays] = useState<number | undefined>(undefined);
  const [creating, setCreating] = useState(false);
  const [rawToken, setRawToken] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function load() {
    try {
      const statusRes = await fetch("/api/auth/status");
      const status = await statusRes.json();
      if (status.authMode !== "on") {
        setAuthOn(false);
        return;
      }
      setAuthOn(true);
      const res = await fetch("/api/tokens");
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "读取 Token 失败");
      setTokens(d.tokens ?? []);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function create() {
    setCreating(true);
    setError("");
    setNotice("");
    setRawToken("");
    try {
      const res = await fetch("/api/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, expiresInDays }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "创建失败");
      setRawToken(d.token);
      setName("");
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCreating(false);
    }
  }

  async function revoke(t: TokenInfo) {
    if (!window.confirm(`确定撤销 Token「${t.name}」？`)) return;
    setError("");
    setNotice("");
    const res = await fetch(`/api/tokens/${t.id}`, { method: "DELETE" });
    const d = await res.json();
    if (!res.ok) return setError(d.error ?? "撤销失败");
    setNotice(`已撤销 Token「${t.name}」`);
    load();
  }

  if (authOn === null) return <Spinner label="读取 API Token…" />;

  if (authOn === false) {
    return (
      <section className="panel">
        <div className="panel-head">
          <div>
            <p className="panel-title">API Token</p>
            <p className="panel-note">身份认证未启用（DEVFLOW_AUTH=off）。</p>
          </div>
        </div>
        <p className="panel-note">
          以 <code>DEVFLOW_AUTH=on</code> 启动后，可在此创建用于脚本 / CLI 调用的 API Token。
        </p>
      </section>
    );
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <p className="panel-title">API Token</p>
          <p className="panel-note">
            用于脚本 / CLI 调用（Authorization: Bearer）。完整 token 仅在创建时展示一次。
          </p>
        </div>
        <div className="team-add">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Token 名称"
            aria-label="Token 名称"
          />
          <select
            value={expiresInDays ?? ""}
            onChange={(e) => setExpiresInDays(e.target.value ? Number(e.target.value) : undefined)}
            aria-label="Token 有效期"
          >
            <option value="">永不过期</option>
            <option value="30">30 天</option>
            <option value="90">90 天</option>
            <option value="365">365 天</option>
          </select>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={creating || !name.trim()}
            onClick={create}
          >
            {creating ? "创建中…" : "创建 Token"}
          </button>
        </div>
      </div>
      {error ? <p className="form-error">{error}</p> : null}
      {notice ? <p className="form-notice">{notice}</p> : null}
      {rawToken ? (
        <div className="token-reveal">
          <p className="mini-heading">新 Token（仅此一次，请复制保存）</p>
          <code className="token-raw">{rawToken}</code>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              void navigator.clipboard?.writeText(rawToken);
            }}
          >
            复制
          </button>
        </div>
      ) : null}
      {tokens.length === 0 ? (
        <p className="panel-note">还没有 API Token。</p>
      ) : (
        <div className="member-table">
          <div className="member-row member-head">
            <span>名称</span>
            <span>前缀</span>
            <span>最后使用</span>
            <span>过期</span>
            <span>状态</span>
            <span />
          </div>
          {tokens.map((t) => (
            <div key={t.id} className="member-row">
              <span className="member-username">{t.name}</span>
              <span>
                <code>{t.prefix}</code>
              </span>
              <span className="member-time">{formatDateTime(t.lastUsedAt ?? undefined) || "从未使用"}</span>
              <span className="member-time">{t.expiresAt ? formatDateTime(t.expiresAt) : "永不过期"}</span>
              <span>{t.revokedAt ? "已撤销" : "有效"}</span>
              <span>
                {t.revokedAt ? null : (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => revoke(t)}>
                    撤销
                  </button>
                )}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

type Cmd = {
  key: string;
  projectKey: string;
  label: string;
  argv: string[];
  cwd?: string;
  timeoutMs: number;
  envAllowlist: string[];
  expectedExitCode: number;
  gateKey: string | null;
  enabled: boolean;
};

function VerificationCommandsEditor() {
  const [commands, setCommands] = useState<Cmd[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function load() {
    try {
      const res = await fetch("/api/settings/commands");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "读取命令失败");
      setCommands(Array.isArray(data.commands) ? data.commands : []);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  function patch(index: number, p: Partial<Cmd>) {
    setCommands((cs) => cs.map((c, i) => (i === index ? { ...c, ...p } : c)));
  }

  function add() {
    setCommands((cs) => [
      ...cs,
      {
        key: "",
        projectKey: "default",
        label: "",
        argv: ["pnpm", "test"],
        cwd: undefined,
        timeoutMs: 600000,
        envAllowlist: [],
        expectedExitCode: 0,
        gateKey: "ac",
        enabled: true,
      },
    ]);
  }

  function remove(index: number) {
    setCommands((cs) => cs.filter((_, i) => i !== index));
  }

  async function save() {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/settings/commands", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ commands }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "保存失败");
      setCommands(Array.isArray(data.commands) ? data.commands : []);
      setNotice("验证命令已保存。");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <Spinner label="读取验证命令…" />;

  return (
    <section className="panel command-editor-panel">
      <div className="panel-head">
        <div>
          <p className="panel-title">验证命令</p>
          <p className="panel-note">
            阶段 5/6「去验证」可执行的白名单命令；argv[0] 必须是 pnpm / npm / npx / node / curl / git。
          </p>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={add}>
          新增命令
        </button>
      </div>
      {commands.length === 0 ? (
        <p className="panel-note">还没有验证命令。</p>
      ) : (
        <div className="command-editor">
          {commands.map((c, i) => (
            <div key={i} className="command-editor-row">
              <label className="field">
                <span>key</span>
                <input
                  value={c.key}
                  onChange={(e) => patch(i, { key: e.target.value })}
                  placeholder="test"
                />
              </label>
              <label className="field">
                <span>label</span>
                <input
                  value={c.label}
                  onChange={(e) => patch(i, { label: e.target.value })}
                  placeholder="运行测试"
                />
              </label>
              <label className="field">
                <span>argv（空格分隔）</span>
                <input
                  value={c.argv.join(" ")}
                  onChange={(e) =>
                    patch(i, { argv: e.target.value.split(/\s+/).filter(Boolean) })
                  }
                />
              </label>
              <label className="field">
                <span>cwd（相对 repoDir，可空）</span>
                <input
                  value={c.cwd ?? ""}
                  onChange={(e) => patch(i, { cwd: e.target.value || undefined })}
                />
              </label>
              <label className="field">
                <span>超时 ms</span>
                <input
                  type="number"
                  min={1000}
                  step={1000}
                  value={c.timeoutMs}
                  onChange={(e) =>
                    patch(i, { timeoutMs: Number(e.target.value) || 600000 })
                  }
                />
              </label>
              <label className="field">
                <span>预期退出码</span>
                <input
                  type="number"
                  value={c.expectedExitCode}
                  onChange={(e) =>
                    patch(i, { expectedExitCode: Number(e.target.value) || 0 })
                  }
                />
              </label>
              <label className="field">
                <span>门禁项</span>
                <select
                  value={c.gateKey ?? ""}
                  onChange={(e) => patch(i, { gateKey: e.target.value || null })}
                >
                  <option value="">无</option>
                  <option value="ac">ac</option>
                  <option value="smoke">smoke</option>
                  <option value="regression">regression</option>
                  <option value="regressionFinalCode">regressionFinalCode</option>
                  <option value="manualTest">manualTest</option>
                </select>
              </label>
              <label className="field">
                <span>启用</span>
                <input
                  type="checkbox"
                  checked={c.enabled}
                  onChange={(e) => patch(i, { enabled: e.target.checked })}
                />
              </label>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => remove(i)}>
                删除
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="button-row">
        <button type="button" className="btn btn-primary" disabled={saving} onClick={save}>
          {saving ? "保存中…" : "保存命令"}
        </button>
      </div>
      {notice ? <p className="form-notice">{notice}</p> : null}
      {error ? <p className="form-error">{error}</p> : null}
    </section>
  );
}
