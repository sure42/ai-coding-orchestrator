// 旧编排台数据导入：扫描 docs/<YYYY-MM>/<需求>/meta.json + record.json，
// 转成新控制台的 Requirement / Artifact / StageState。已导入的目录写 marker，重复执行不重复导入。
//
// 用法：pnpm exec tsx scripts/import-legacy.ts [--dry-run]

import { promises as fs } from "node:fs";
import * as path from "node:path";
import { createRepository } from "../lib/devflow/repo";
import {
  loadDevflowConfig,
  resolveDbPath,
  resolveWorkspaceRoot,
} from "../lib/devflow/config";

const DRY = process.argv.includes("--dry-run");
const ALL_MONTHS = process.argv.includes("--all");
const MARKER = ".devflow-imported.json";
const LEGACY_STAGES = [5, 6, 7, 8];

interface LegacyMeta {
  id: string;
  title: string;
  dir: string;
  repoDir?: string;
  createdAt?: string;
  updatedAt?: string;
}

interface LegacyRecord {
  requirement?: string;
  ac?: string;
  selfTest?: string;
  findings?: Record<string, string>;
  communication?: string[];
  changes?: string[];
  timeline?: string[];
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function readJson<T>(p: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(p, "utf8")) as T;
  } catch {
    return null;
  }
}

function firstHeading(md: string): string {
  const m = md.match(/^#\s+(.+)$/m);
  return m?.[1]?.trim() ?? "";
}

function section(md: string, heading: string): string {
  const lines = md.split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^##\s*(.+?)\s*$/);
    if (m && m[1] === heading) {
      start = i + 1;
      break;
    }
  }
  if (start < 0) return "";
  const out: string[] = [];
  for (let i = start; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out.join("\n").trim();
}

function parseLegacyMarkdown(md: string): LegacyRecord {
  const understanding = section(md, "需求理解");
  const ac = section(md, "验收标准（AC）") || section(md, "验收标准");
  const selfTest =
    section(md, "实现自测报告") || section(md, "自测") || section(md, "自测报告");
  return {
    requirement: understanding,
    ac,
    selfTest,
  };
}

async function main() {
  const cfg = await loadDevflowConfig();
  const docsRoot = path.join(process.cwd(), "docs");
  const repo = createRepository({
    dbPath: resolveDbPath(cfg),
    workspaceRoot: resolveWorkspaceRoot(cfg),
  });

  let imported = 0;
  let skipped = 0;
  try {
    const currentMonth = new Date().toISOString().slice(0, 7);
    const months = (await fs.readdir(docsRoot)).filter(
      (m) => /^\d{4}-\d{2}$/.test(m) && (ALL_MONTHS || m < currentMonth),
    );
    for (const month of months) {
      const monthPath = path.join(docsRoot, month);
      for (const name of await fs.readdir(monthPath)) {
        const dir = path.join(monthPath, name);
        const markerPath = path.join(dir, MARKER);
        if (await exists(markerPath)) {
          const marker = await readJson<{ requirementId?: string }>(markerPath);
          if (marker?.requirementId) {
            try {
              repo.getRequirement(marker.requirementId);
              skipped++;
              continue;
            } catch {
              // 数据库被删除/换路径：marker 还在但需求不存在，重新导入
            }
          } else {
            skipped++;
            continue;
          }
        }
        const metaPath = path.join(dir, "meta.json");
        const recordPath = path.join(dir, "record.json");
        const markdownPath = path.join(dir, "需求记录.md");
        let meta: LegacyMeta | null = null;
        let record: LegacyRecord = {};
        if (await exists(metaPath)) {
          meta = await readJson<LegacyMeta>(metaPath);
          record = (await readJson<LegacyRecord>(recordPath)) ?? {};
        } else if (await exists(markdownPath)) {
          // 手写的旧需求记录没有 meta.json，从 Markdown 章节回退提取
          const md = await fs.readFile(markdownPath, "utf8");
          record = parseLegacyMarkdown(md);
          meta = {
            id: dir,
            title: firstHeading(md) || name,
            dir,
          };
        }
        if (!meta?.title) continue;

        const rawInput = (record.requirement || meta.title).trim();
        console.log(`\n导入：${meta.title}`);
        console.log(`  来源：${dir}`);
        if (DRY) {
          console.log("  [dry-run] 跳过写入");
          continue;
        }

        const requirement = repo.createRequirement({
          title: meta.title,
          rawInput: rawInput || meta.title,
          repoDir: meta.repoDir,
        });

        if (record.requirement?.trim()) {
          repo.updateRequirement(requirement.id, { currentStage: 0 });
          repo.createArtifact({
            requirementId: requirement.id,
            stage: 0,
            type: "requirement_understanding",
            content: record.requirement,
            producedBy: "agent",
          });
        }
        if (record.ac?.trim()) {
          repo.updateRequirement(requirement.id, { currentStage: 1 });
          repo.createArtifact({
            requirementId: requirement.id,
            stage: 1,
            type: "ac",
            content: record.ac,
            producedBy: "agent",
          });
        }
        if (record.selfTest?.trim()) {
          repo.updateRequirement(requirement.id, { currentStage: 3 });
          repo.createArtifact({
            requirementId: requirement.id,
            stage: 3,
            type: "self_test_report",
            content: record.selfTest,
            producedBy: "agent",
          });
        }
        const findings = Object.entries(record.findings ?? {})
          .map(([role, content]) => `## ${role}\n\n${content}`)
          .join("\n\n");
        if (findings.trim()) {
          repo.updateRequirement(requirement.id, { currentStage: 4 });
          repo.createArtifact({
            requirementId: requirement.id,
            stage: 4,
            type: "defect_list",
            content: findings,
            producedBy: "agent",
          });
        }

        repo.setStageStatus(requirement.id, 0, record.requirement ? "approved" : "skipped", record.requirement ? undefined : "旧数据无需求理解");
        repo.setStageStatus(requirement.id, 1, record.ac ? "approved" : "skipped", record.ac ? undefined : "旧数据无 AC");
        repo.setStageStatus(requirement.id, 2, "skipped", "旧编排台无阶段 2：影响面清单");
        repo.setStageStatus(requirement.id, 3, record.selfTest ? "approved" : "skipped", record.selfTest ? undefined : "旧数据无自测报告");
        repo.setStageStatus(requirement.id, 4, findings.trim() ? "approved" : "skipped", findings.trim() ? undefined : "旧数据无对抗结果");
        for (const s of LEGACY_STAGES) {
          repo.setStageStatus(requirement.id, s, "skipped", "旧编排台无此阶段");
        }
        repo.updateRequirement(requirement.id, {
          status: "completed",
          currentStage: 8,
        });

        await fs.writeFile(
          path.join(dir, MARKER),
          JSON.stringify(
            {
              importedAt: new Date().toISOString(),
              requirementId: requirement.id,
              note: "由 scripts/import-legacy.ts 导入；原目录保留只读。",
            },
            null,
            2,
          ),
          "utf8",
        );
        console.log(`  完成：${requirement.id}`);
        imported++;
      }
    }
    console.log(`\n导入完成：${imported} 个，跳过 ${skipped} 个已导入目录。`);
    console.log(`数据库：${resolveDbPath(cfg)}`);
    console.log(`工作区：${resolveWorkspaceRoot(cfg)}`);
  } finally {
    repo.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
