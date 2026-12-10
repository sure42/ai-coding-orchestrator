"use client";

import { useEffect, useState } from "react";
import { AppShell, PageHeader } from "@/app/components/AppShell";
import { Spinner } from "@/app/components/ui";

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
