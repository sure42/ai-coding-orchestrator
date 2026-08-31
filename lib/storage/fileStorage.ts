// lib/storage/fileStorage.ts
// Storage 的本地文件实现：按 requirement-tracker 约定
// docs/<YYYY-MM>/<需求名>/ 组织，桩文档与消息都落盘在这里。

import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Storage, RequirementMeta, ChatMessage } from "./Storage";

const ROOT = process.env.STORAGE_ROOT ?? path.join(process.cwd(), "docs");
const CHAT_FILE = "chat.jsonl";
const META_FILE = "meta.json";

export class FileStorage implements Storage {
  async createRequirement(title: string): Promise<RequirementMeta> {
    const month = monthDir();
    const base = sanitize(title);
    let dir = path.join(ROOT, month, base);
    let n = 2;
    while (await exists(dir)) {
      dir = path.join(ROOT, month, `${base}-${n++}`);
    }
    await fs.mkdir(dir, { recursive: true });

    const now = new Date().toISOString();
    const meta: RequirementMeta = {
      id: crypto.randomUUID(),
      title: title.trim() || "未命名需求",
      dir,
      createdAt: now,
      updatedAt: now,
    };
    await fs.writeFile(
      path.join(dir, META_FILE),
      JSON.stringify(meta, null, 2),
      "utf8",
    );
    return meta;
  }

  async listRequirements(): Promise<RequirementMeta[]> {
    const out: RequirementMeta[] = [];
    for (const month of await safeReadDir(ROOT)) {
      if (!/^\d{4}-\d{2}$/.test(month)) continue;
      // ROOT 为运行时环境变量（STORAGE_ROOT），忽略 Turbopack 全量 trace，桩文档在运行时读取
      const monthPath = path.join(/*turbopackIgnore: true*/ ROOT, month);
      for (const name of await safeReadDir(monthPath)) {
        try {
          const raw = await fs.readFile(
            path.join(monthPath, name, META_FILE),
            "utf8",
          );
          out.push(JSON.parse(raw));
        } catch {
          // 非需求目录（缺 meta.json）跳过
        }
      }
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getRequirement(id: string): Promise<RequirementMeta | null> {
    const all = await this.listRequirements();
    return all.find((r) => r.id === id) ?? null;
  }

  async updateRequirement(
    id: string,
    patch: Partial<RequirementMeta>,
  ): Promise<RequirementMeta | null> {
    const meta = await this.getRequirement(id);
    if (!meta) return null;
    const updated: RequirementMeta = {
      ...meta,
      ...patch,
      id: meta.id,
      dir: meta.dir,
      updatedAt: new Date().toISOString(),
    };
    await fs.writeFile(
      path.join(meta.dir, META_FILE),
      JSON.stringify(updated, null, 2),
      "utf8",
    );
    return updated;
  }

  async writeDoc(id: string, docName: string, content: string): Promise<string> {
    const meta = await this.getRequirement(id);
    if (!meta) throw new Error(`需求不存在: ${id}`);
    const file = path.join(meta.dir, docName);
    await fs.writeFile(file, content, "utf8");
    await this.touch(id);
    return file;
  }

  async readDoc(id: string, docName: string): Promise<string | null> {
    const meta = await this.getRequirement(id);
    if (!meta) return null;
    try {
      return await fs.readFile(path.join(meta.dir, docName), "utf8");
    } catch {
      return null;
    }
  }

  async appendMessage(id: string, msg: ChatMessage): Promise<void> {
    const meta = await this.getRequirement(id);
    if (!meta) throw new Error(`需求不存在: ${id}`);
    await fs.appendFile(
      path.join(meta.dir, CHAT_FILE),
      JSON.stringify(msg) + "\n",
      "utf8",
    );
  }

  async getMessages(id: string): Promise<ChatMessage[]> {
    const meta = await this.getRequirement(id);
    if (!meta) return [];
    try {
      const raw = await fs.readFile(path.join(meta.dir, CHAT_FILE), "utf8");
      return raw
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  }

  // ===== 全局代码库管理（docs/codebases.json） =====

  async listCodebases(): Promise<string[]> {
    return this.readCodebases();
  }

  async addCodebase(p: string): Promise<string[]> {
    const list = await this.readCodebases();
    const clean = p.trim().replace(/[\\/]+$/, "");
    if (clean && !list.includes(clean)) list.push(clean);
    await this.writeCodebases(list);
    return list;
  }

  async removeCodebase(p: string): Promise<string[]> {
    const list = await this.readCodebases();
    const next = list.filter((x) => x !== p);
    await this.writeCodebases(next);
    return next;
  }

  private async readCodebases(): Promise<string[]> {
    try {
      const raw = await fs.readFile(path.join(ROOT, "codebases.json"), "utf8");
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  private async writeCodebases(list: string[]): Promise<void> {
    await fs.writeFile(
      path.join(ROOT, "codebases.json"),
      JSON.stringify(list, null, 2),
      "utf8",
    );
  }

  /** 更新 updatedAt，写回 meta.json */
  private async touch(id: string): Promise<void> {
    const meta = await this.getRequirement(id);
    if (!meta) return;
    meta.updatedAt = new Date().toISOString();
    await fs.writeFile(
      path.join(meta.dir, META_FILE),
      JSON.stringify(meta, null, 2),
      "utf8",
    );
  }
}

function monthDir(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

// 去文件名非法字符 + 压缩空白 + 截断
function sanitize(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (cleaned || "未命名需求").slice(0, 40);
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function safeReadDir(p: string): Promise<string[]> {
  try {
    return await fs.readdir(p);
  } catch {
    return [];
  }
}
