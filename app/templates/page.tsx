"use client";

import { useEffect, useMemo, useState } from "react";
import { AppShell, PageHeader } from "@/app/components/AppShell";
import { EmptyState, Spinner, formatTime } from "@/app/components/ui";

type Template = {
  id: string;
  key: string;
  stage?: number;
  name: string;
  body: string;
  version: number;
  updatedAt: string;
};

export default function TemplatesPage() {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [body, setBody] = useState("");
  const [name, setName] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function load() {
    try {
      const res = await fetch("/api/templates");
      const raw = await res.json();
      const data = Array.isArray(raw) ? (raw as Template[]) : [];
      setTemplates(data);
      if (!selectedKey && data.length) {
        const first = data[0];
        setSelectedKey(first.key);
        setBody(first.body);
        setName(first.name);
      } else if (selectedKey) {
        const cur = data.find((t) => t.key === selectedKey);
        if (cur) {
          setBody(cur.body);
          setName(cur.name);
        }
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selected = templates.find((t) => t.key === selectedKey) ?? null;
  const groups = useMemo(() => {
    const roleOrder = ["product", "implementer", "verifier", "reviewer", "dba"];
    const stageKeyOrder = [
      "stage0_understanding",
      "stage1_clarify",
      "stage2_impact",
      "stage3_implement",
      "stage4_verifier",
      "stage4_reviewer",
      "stage4_dba",
      "stage4_fix",
      "stage5_gate",
      "stage6_manual",
      "stage7_release",
      "stage8_merge",
    ];
    const role = templates
      .filter((t) => t.key.startsWith("role."))
      .sort(
        (a, b) =>
          roleOrder.indexOf(a.key.slice(5)) - roleOrder.indexOf(b.key.slice(5)),
      );
    const stage = templates
      .filter((t) => !t.key.startsWith("role."))
      .sort((a, b) => {
        const byStage = (a.stage ?? 99) - (b.stage ?? 99);
        if (byStage) return byStage;
        return stageKeyOrder.indexOf(a.key) - stageKeyOrder.indexOf(b.key);
      });
    return [
      { title: "角色 system prompt", items: role },
      { title: "九阶段口令", items: stage },
    ];
  }, [templates]);

  function select(t: Template) {
    setSelectedKey(t.key);
    setBody(t.body);
    setName(t.name);
    setNotice("");
    setError("");
  }

  async function resetDefaults() {
    if (!window.confirm("恢复内置模板会覆盖已保存的自定义模板，确定继续？")) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/templates/reset", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "恢复失败");
      setSelectedKey(null);
      setBody("");
      setName("");
      setNotice("已恢复内置模板");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function save() {
    if (!selectedKey) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/templates", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: selectedKey, body, name }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "保存失败");
      setNotice(`已保存 ${data.key}，版本 v${data.version}，下次运行立即生效`);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <AppShell>
      <PageHeader
        kicker="可编辑、可版本化"
        title="模板库"
        description="九阶段口令与角色 system prompt 是数据，不是硬编码。保存后版本递增，下一次 Agent 运行立即使用新模板。"
      />

      {loading ? (
        <Spinner label="读取模板…" />
      ) : templates.length === 0 ? (
        <EmptyState title="模板库为空" />
      ) : (
        <div className="templates-grid">
          <aside className="panel template-list">
            {groups.map((g) => (
              <div key={g.title} className="template-group">
                <p className="mini-heading">{g.title}</p>
                {g.items.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    className={`template-item${t.key === selectedKey ? " active" : ""}`}
                    onClick={() => select(t)}
                  >
                    <span className="template-name">{t.name}</span>
                    <span className="template-meta">
                      {t.stage != null ? `阶段 ${t.stage} · ` : ""}v{t.version}
                    </span>
                  </button>
                ))}
              </div>
            ))}
          </aside>

          <section className="panel template-editor">
            {selected ? (
              <>
                <div className="panel-head">
                  <div>
                    <p className="panel-title">{selected.name}</p>
                    <p className="panel-note">
                      key: <code>{selected.key}</code> · v{selected.version} · 更新于{" "}
                      {formatTime(selected.updatedAt)}
                    </p>
                  </div>
                  <div className="button-row">
                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={saving}
                      onClick={resetDefaults}
                    >
                      恢复默认
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={saving || !body.trim()}
                      onClick={save}
                    >
                      {saving ? "保存中…" : "保存模板"}
                    </button>
                  </div>
                </div>
                <label className="field">
                  <span>名称</span>
                  <input value={name} onChange={(e) => setName(e.target.value)} />
                </label>
                <label className="field">
                  <span>模板正文</span>
                  <textarea
                    className="template-textarea"
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    rows={24}
                    spellCheck={false}
                  />
                </label>
                <p className="panel-note">
                  占位符：{"{rawInput} {context} {ac} {changeset} {repoDir} {intent} {findings}"}
                </p>
                {notice ? <p className="form-notice">{notice}</p> : null}
                {error ? <p className="form-error">{error}</p> : null}
              </>
            ) : (
              <EmptyState title="选择左侧模板" />
            )}
          </section>
        </div>
      )}
    </AppShell>
  );
}
