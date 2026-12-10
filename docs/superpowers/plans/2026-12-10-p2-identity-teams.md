# P2 第一片：身份 / 会话 / 团队 / RBAC Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在自托管 SQLite 版补齐产品基础能力的第一片——账号注册/登录/会话、团队与成员、角色权限（RBAC）、需求按团队隔离、身份审计。`DEVFLOW_AUTH=off|on` 控制开关，默认 `off` 保持现有单机单用户零登录行为。

**Design source:** `docs/superpowers/specs/2026-12-10-p2-identity-teams-design.md`。本计划是该设计的可执行拆解；设计中的 `password.ts` 合并为 `crypto.ts`、`guards.ts`/`service.ts` 合并为 `auth.ts`（服务+守卫同文件），其余文件与签名不变。

**Architecture:** 新建 `lib/modules/identity/*`（schema/config/crypto/session/store/auth），复用 `lib/devflow/{db,repo,runtime,http,types}`。identity 模块只拥有 `users/sessions/teams/team_members/identity_audit` 五张表；`requirements.team_id/owner_user_id` 是 flow 表加列，由 identity 的 `migrateIdentity` 加列、`bootstrapIdentity` 迁移赋值。守卫是纯函数（可注入 store）以在 `node:test` 中测试；`getAuthUser/require*` 通过 `next/headers` 的 `cookies()`（Next 16 async）读会话。**采用每路由守卫，不用 middleware**（node:sqlite 不兼容 edge）。

**Tech Stack:** Next.js 16.3.1 App Router、React 19、`node:sqlite`（`DatabaseSync`）、`node:crypto`（scrypt/`timingSafeEqual`/sha256/`randomBytes`）、`node:test` + `tsx`、`next/headers` cookies。

> 仓库当前有未提交改动（`feat/node-io-replay` 分支）。本计划**不包含 git commit 步骤**；每个任务以「测试通过 / 类型检查通过」为完成判据，提交由用户决定。

---

## 文件结构

| 文件 | 职责 |
|---|---|
| `lib/modules/identity/config.ts` | **新建**：`TeamRole`/`AuthUser` 类型、`LOCAL_USER`、`getAuthMode()`（进程内缓存一次） |
| `lib/modules/identity/schema.ts` | **新建**：五表 DDL + `migrateIdentity`（建表+`requirements` 加列+默认团队）+ `bootstrapIdentity(db, authOn)`（过期会话清理+authOn 旧需求迁移） |
| `lib/modules/identity/crypto.ts` | **新建**：`hashPassword`/`verifyPassword`（scrypt PHC + `timingSafeEqual`） |
| `lib/modules/identity/session.ts` | **新建**：`createSession`/`hashToken`/`serializeCookie`/`clearCookie`/过期与滑动判定 |
| `lib/modules/identity/store.ts` | **新建**：`SqliteIdentityStore`（users/sessions/teams/team_members/identity_audit CRUD + 计数 + 审计） |
| `lib/modules/identity/auth.ts` | **新建**：守卫（`getAuthUser/requireUser/requireTeam/requireRole/requireRequirementAccess`）+ 服务（`register/login/logout/getMe/authStatus/getTeam/成员增删改/listRecentAudit`）+ 可注入 store 的纯函数 + `resetIdentityService` |
| `app/api/auth/register/route.ts` | **新建**：POST 注册（首注册，201 + Set-Cookie） |
| `app/api/auth/login/route.ts` | **新建**：POST 登录（200 + Set-Cookie） |
| `app/api/auth/logout/route.ts` | **新建**：POST 登出（清 Cookie） |
| `app/api/auth/me/route.ts` | **新建**：GET 当前身份 |
| `app/api/auth/status/route.ts` | **新建**：GET 公开 `{authMode, registrationOpen}`（登录/注册页 UX；设计 §9 的补充，见下） |
| `app/api/teams/route.ts` | **新建**：GET 当前团队+成员 |
| `app/api/teams/[teamId]/members/route.ts` | **新建**：GET 成员列表 / POST 添加成员（可带初始密码建号） |
| `app/api/teams/[teamId]/members/[userId]/route.ts` | **新建**：PATCH 改角色 / DELETE 移除 |
| `app/api/teams/audit/route.ts` | **新建**：GET 最近身份审计（admin/owner） |
| `lib/devflow/db.ts` | 修改：`migrate()` 末尾调用 `migrateIdentity(db)` |
| `lib/devflow/runtime.ts` | 修改：`getRepository()` 调 `bootstrapIdentity(...)`；`resetRuntime()` 调 `resetIdentityService()` |
| `lib/devflow/types.ts` | 修改：`Requirement` 增 `teamId?`/`ownerUserId?` |
| `lib/devflow/repo.ts` | 修改：`createRequirement` 增 `teamId/ownerUserId`；`listRequirements(teamId?)`；`getRequirement(id, teamId?)`；`mapRequirement` 透出两列 |
| `app/api/requirements/**`（22 个文件） | 修改：按 §任务 6 表格加守卫 |
| `app/api/templates/route.ts`、`templates/reset/route.ts`、`settings/route.ts`、`settings/commands/route.ts`、`activity/route.ts` | 修改：加 `requireUser`/`requireRole` |
| `app/components/ui.tsx` | 修改：新增 `RoleBadge` + `ROLE_LABEL` |
| `app/components/AppShell.tsx` | 修改：NAV 加「团队」、加载 `/api/auth/me` 与 401 重定向、用户菜单/登出 |
| `app/login/page.tsx` | **新建**：登录页（独立卡片，不套 AppShell） |
| `app/register/page.tsx` | **新建**：首注册页 |
| `app/team/page.tsx` | **新建**：团队成员页 |
| `app/globals.css` | 修改：登录卡/用户菜单/角色徽标/成员表样式（末尾追加） |
| `scripts/test-devflow.ts` | 修改：新增身份测试（约 10 条） |
| `scripts/smoke-auth.ts` | **新建**：auth-on 冒烟（fetch + Cookie） |

**依赖方向**：`lib/modules/identity/*` 只依赖 `node:*`、`lib/core/ports`（`SystemClock`）、`lib/devflow/{runtime,types}`（只读 `getRepository()` + `DevflowError`/`Requirement` 类型）；不 SELECT flow 表（唯一的 `requirements` 触碰在 `migrateIdentity`/`bootstrapIdentity` 的迁移边界）。`db.ts`/`runtime.ts`（组装）依赖 `schema.ts` 的 DDL。

**关于 `app/api/auth/status` 的说明**：设计 §6 只列了四个 auth 端点，但 §9 要求登录页在「auth=on 且用户数为 0」时显示注册链接——而 `/api/auth/me` 在无会话时返回 401，无法携带 `authMode`。因此新增公开的 `GET /api/auth/status`（只读 `getAuthMode()` + `countUsers()`）供登录/注册页使用；不改变任何既有契约。

---

### Task 1: identity config + schema + 迁移接线

**Files:**
- Create: `lib/modules/identity/config.ts`
- Create: `lib/modules/identity/schema.ts`
- Modify: `lib/devflow/db.ts`
- Modify: `lib/devflow/runtime.ts`
- Test: `scripts/test-devflow.ts`

- [ ] **Step 1: 写失败测试**

在 `scripts/test-devflow.ts` import 区（`import { SystemClock } from "../lib/core/ports";` 之后）追加：

```ts
import { getAuthMode, resetAuthMode, LOCAL_USER, TeamRole, AuthUser } from "../lib/modules/identity/config";
import { IDENTITY_SCHEMA_SQL, migrateIdentity, bootstrapIdentity } from "../lib/modules/identity/schema";
```

在文件末尾追加：

```ts
test("身份 schema：建五表 + requirements 加列 + 默认团队 + 幂等", () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-ischema-"));
  try {
    const db = new DatabaseSync(path.join(root, "i.db"));
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(`CREATE TABLE requirements (id TEXT PRIMARY KEY);`); // 最小旧库
    migrateIdentity(db);
    const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as any[])
      .map((r) => String(r.name));
    for (const t of ["users", "sessions", "teams", "team_members", "identity_audit"]) {
      assert.ok(tables.includes(t));
    }
    const cols = (db.prepare(`SELECT name FROM pragma_table_info('requirements')`).all() as any[])
      .map((r) => String(r.name));
    assert.ok(cols.includes("team_id"));
    assert.ok(cols.includes("owner_user_id"));
    assert.ok(db.prepare(`SELECT id FROM teams WHERE slug='default'`).get());
    migrateIdentity(db); // 幂等
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM teams`).get() as any).n, 1);
    db.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("引导：auth=on 且已有用户时旧需求迁移到 default 团队", () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-boot-"));
  try {
    const db = new DatabaseSync(path.join(root, "b.db"));
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(`CREATE TABLE requirements (id TEXT PRIMARY KEY, title TEXT, team_id TEXT, owner_user_id TEXT);`);
    migrateIdentity(db);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO requirements (id, title) VALUES ('r1','旧需求')`).run();
    db.prepare(
      `INSERT INTO users (id, username, display_name, password_hash, status, created_at, updated_at)
       VALUES ('u1','alice','Alice','x','active',?,?)`,
    ).run(now, now);
    bootstrapIdentity(db, true);
    const team = db.prepare(`SELECT id FROM teams WHERE slug='default'`).get() as any;
    assert.equal((db.prepare(`SELECT team_id FROM requirements WHERE id='r1'`).get() as any).team_id, team.id);
    // 无用户时不迁移
    db.prepare(`UPDATE requirements SET team_id=NULL WHERE id='r1'`).run();
    db.prepare(`DELETE FROM users`).run();
    bootstrapIdentity(db, true);
    assert.equal((db.prepare(`SELECT team_id FROM requirements WHERE id='r1'`).get() as any).team_id, null);
    db.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec tsx --test --test-name-pattern "身份 schema|引导" scripts/test-devflow.ts`
Expected: FAIL，`Cannot find module '../lib/modules/identity/config'`。

- [ ] **Step 3: 新建 `lib/modules/identity/config.ts`**

```ts
// lib/modules/identity/config.ts
// 身份模块的共享类型与运行开关。DEVFLOW_AUTH 只读环境变量（不落 config/devflow.json）。

export type TeamRole = "owner" | "admin" | "member" | "viewer";

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  teamId: string;
  role: TeamRole;
}

/** auth=off 的合成本地身份：守卫短路返回它，永不抛 401/403。 */
export const LOCAL_USER: AuthUser = {
  id: "local",
  username: "local",
  displayName: "本地用户",
  teamId: "local",
  role: "owner",
};

let cached: "off" | "on" | null = null;

export function getAuthMode(): "off" | "on" {
  if (cached === null) {
    cached = process.env.DEVFLOW_AUTH === "on" ? "on" : "off";
  }
  return cached;
}

/** 仅供测试在改 DEVFLOW_AUTH 后重置缓存。 */
export function resetAuthMode(): void {
  cached = null;
}
```

- [ ] **Step 4: 新建 `lib/modules/identity/schema.ts`**

```ts
// lib/modules/identity/schema.ts
// identity 模块的五张表 DDL 与迁移/引导。由 lib/devflow/db.ts 的 migrate() 调用；
// requirements.team_id/owner_user_id 是 flow 表的加列，本模块只负责加列与迁移赋值，不读 flow 数据。
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { SystemClock } from "../../core/ports";

export const DEFAULT_TEAM_SLUG = "default";

export const IDENTITY_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

  CREATE TABLE IF NOT EXISTS teams (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS team_members (
    team_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    created_at TEXT NOT NULL,
    PRIMARY KEY (team_id, user_id),
    FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_team_members_user ON team_members(user_id);

  CREATE TABLE IF NOT EXISTS identity_audit (
    id TEXT PRIMARY KEY,
    actor_user_id TEXT,
    actor_username TEXT,
    action TEXT NOT NULL,
    target_type TEXT,
    target_id TEXT,
    detail TEXT,
    ip TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_identity_audit_time ON identity_audit(created_at);
`;

/** 建五表 + requirements 加列 + 默认团队引导（幂等）。 */
export function migrateIdentity(db: DatabaseSync): void {
  db.exec(IDENTITY_SCHEMA_SQL);
  ensureColumns(db, "requirements", [
    ["team_id", "TEXT"],
    ["owner_user_id", "TEXT"],
  ]);
  ensureDefaultTeam(db);
}

/** 启动兜底：清理过期会话；authOn 且有用户时把旧需求（team_id NULL）迁移到 default 团队（仅一次，幂等）。 */
export function bootstrapIdentity(db: DatabaseSync, authOn: boolean): void {
  const now = SystemClock.nowIso();
  db.prepare(`DELETE FROM sessions WHERE expires_at < ?`).run(now);
  if (!authOn) return;
  const users = Number((db.prepare(`SELECT COUNT(*) AS n FROM users`).get() as any).n);
  if (users === 0) return;
  const team = db.prepare(`SELECT id FROM teams WHERE slug = ?`).get(DEFAULT_TEAM_SLUG) as any;
  if (!team) return;
  const res = db.prepare(`UPDATE requirements SET team_id = ? WHERE team_id IS NULL`).run(String(team.id));
  if (Number(res.changes) > 0) {
    db.prepare(
      `INSERT INTO identity_audit (id, actor_user_id, actor_username, action, target_type, target_id, detail, ip, created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    ).run(randomUUID(), null, null, "requirements.migrate_team", "requirements", String(res.changes), null, null, now);
  }
}

function ensureDefaultTeam(db: DatabaseSync): void {
  const existing = db.prepare(`SELECT id FROM teams WHERE slug = ?`).get(DEFAULT_TEAM_SLUG) as any;
  if (existing) return;
  const now = SystemClock.nowIso();
  const id = randomUUID();
  db.prepare(`INSERT INTO teams (id, name, slug, created_at, updated_at) VALUES (?,?,?,?,?)`)
    .run(id, "默认团队", DEFAULT_TEAM_SLUG, now, now);
  db.prepare(
    `INSERT INTO identity_audit (id, actor_user_id, actor_username, action, target_type, target_id, detail, ip, created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  ).run(randomUUID(), null, null, "team.created", "team", id, null, null, now);
}

function ensureColumns(db: DatabaseSync, table: string, columns: [name: string, type: string][]): void {
  const existing = new Set(
    (db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as any[]).map((r) => String(r.name)),
  );
  for (const [name, type] of columns) {
    if (!existing.has(name)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    }
  }
}
```

- [ ] **Step 5: 接线 `lib/devflow/db.ts`**

顶部 import 区（`import { migrateVerification } ...` 之后）追加：

```ts
import { migrateIdentity } from "../modules/identity/schema";
```

`migrate()` 末尾，把：

```ts
  migrateVerification(db);
}
```

改为：

```ts
  migrateVerification(db);
  migrateIdentity(db);
}
```

- [ ] **Step 6: 接线 `lib/devflow/runtime.ts`**

顶部 import 区追加：

```ts
import { bootstrapIdentity } from "../modules/identity/schema";
import { getAuthMode } from "../modules/identity/config";
import { resetIdentityService } from "../modules/identity/auth";
```

`getRepository()` 中，把：

```ts
    repo.recoverStaleRuns();
    recoverStaleVerificationJobs(repo.database);
    currentKey = key;
```

改为：

```ts
    repo.recoverStaleRuns();
    recoverStaleVerificationJobs(repo.database);
    bootstrapIdentity(repo.database, getAuthMode() === "on");
    currentKey = key;
```

`resetRuntime()` 中，把：

```ts
  resetVerificationService();
  repo?.close();
```

改为：

```ts
  resetVerificationService();
  resetIdentityService();
  repo?.close();
```

- [ ] **Step 7: 运行测试确认通过**

Run: `pnpm exec tsx --test --test-name-pattern "身份 schema|引导" scripts/test-devflow.ts`
Expected: 2 tests PASS。

- [ ] **Step 8: 类型检查**

Run: `pnpm typecheck`
Expected: 无错误。

---

### Task 2: crypto + session 原语

**Files:**
- Create: `lib/modules/identity/crypto.ts`
- Create: `lib/modules/identity/session.ts`
- Test: `scripts/test-devflow.ts`

- [ ] **Step 1: 写失败测试**

`scripts/test-devflow.ts` import 区追加：

```ts
import { hashPassword, verifyPassword } from "../lib/modules/identity/crypto";
import { createSession, hashToken, serializeCookie, clearCookie, isSessionExpired, shouldSlideSession } from "../lib/modules/identity/session";
```

文件末尾追加：

```ts
test("身份：scrypt 哈希可验证且同口令两次盐不同", () => {
  const h1 = hashPassword("correct horse");
  const h2 = hashPassword("correct horse");
  assert.notEqual(h1, h2);
  assert.ok(h1.startsWith("scrypt$16384$8$1$"));
  assert.equal(verifyPassword("correct horse", h1), true);
  assert.equal(verifyPassword("wrong", h1), false);
  assert.equal(verifyPassword("correct horse", "not-a-phc"), false);
});

test("会话：token 只存哈希、Cookie 序列化、过期/滑动判定", () => {
  const { rawToken, record } = createSession("u1", new Date().toISOString());
  assert.notEqual(record.tokenHash, rawToken);
  assert.equal(record.tokenHash, hashToken(rawToken));
  assert.equal(record.tokenHash.length, 64);
  const cookie = serializeCookie(rawToken, false);
  assert.match(cookie, /devflow_session=/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.doesNotMatch(cookie, /Secure/);
  assert.match(serializeCookie(rawToken, true), /Secure/);
  assert.match(clearCookie(), /Max-Age=0/);
  assert.equal(isSessionExpired(new Date(Date.now() - 1000).toISOString(), new Date().toISOString()), true);
  assert.equal(isSessionExpired(record.expiresAt, new Date().toISOString()), false);
  assert.equal(shouldSlideSession(new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(), new Date().toISOString()), true);
  assert.equal(shouldSlideSession(record.lastSeenAt, new Date().toISOString()), false);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec tsx --test --test-name-pattern "scrypt|会话：" scripts/test-devflow.ts`
Expected: FAIL，`Cannot find module '../lib/modules/identity/crypto'`。

- [ ] **Step 3: 新建 `lib/modules/identity/crypto.ts`**

```ts
// lib/modules/identity/crypto.ts
// 口令哈希：node:crypto scrypt，输出单列 PHC 字符串 scrypt$N$r$p$saltB64$hashB64。
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEYLEN = 64;

export function hashPassword(plain: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(plain, salt, KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export function verifyPassword(plain: string, phc: string): boolean {
  const parts = phc.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
  const salt = Buffer.from(parts[4], "base64");
  const expected = Buffer.from(parts[5], "base64");
  if (expected.length !== KEYLEN) return false;
  const actual = scryptSync(plain, salt, KEYLEN, { N: n, r, p });
  return timingSafeEqual(actual, expected);
}
```

- [ ] **Step 4: 新建 `lib/modules/identity/session.ts`**

```ts
// lib/modules/identity/session.ts
// 会话令牌：库里只存 SHA-256(raw) hex；Cookie httpOnly + SameSite=Lax（https 下加 Secure）。
import { createHash, randomBytes } from "node:crypto";

export const SESSION_COOKIE = "devflow_session";
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7; // 7 天
const SLIDING_MS = 24 * 60 * 60 * 1000; // last_seen 超过 1 天才回写

export interface SessionRecord {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: string;
  createdAt: string;
  lastSeenAt: string;
}

export function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export function createSession(userId: string, nowIso: string): { rawToken: string; record: SessionRecord } {
  const rawToken = randomBytes(32).toString("base64url");
  const expiresAt = new Date(new Date(nowIso).getTime() + SESSION_MAX_AGE_SECONDS * 1000).toISOString();
  return {
    rawToken,
    record: {
      id: randomBytes(16).toString("hex"),
      userId,
      tokenHash: hashToken(rawToken),
      expiresAt,
      createdAt: nowIso,
      lastSeenAt: nowIso,
    },
  };
}

export function isSessionExpired(expiresAt: string, nowIso: string): boolean {
  return new Date(expiresAt).getTime() <= new Date(nowIso).getTime();
}

export function shouldSlideSession(lastSeenAt: string, nowIso: string): boolean {
  return new Date(nowIso).getTime() - new Date(lastSeenAt).getTime() > SLIDING_MS;
}

export function serializeCookie(raw: string, secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE}=${raw}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_MAX_AGE_SECONDS}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function clearCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}
```

- [ ] **Step 5: 运行测试确认通过**

Run: `pnpm exec tsx --test --test-name-pattern "scrypt|会话：" scripts/test-devflow.ts`
Expected: 2 tests PASS。

- [ ] **Step 6: 类型检查**

Run: `pnpm typecheck`
Expected: 无错误。

---

### Task 3: SqliteIdentityStore

**Files:**
- Create: `lib/modules/identity/store.ts`
- Test: `scripts/test-devflow.ts`

- [ ] **Step 1: 写失败测试**

`scripts/test-devflow.ts` import 区追加：

```ts
import { SqliteIdentityStore } from "../lib/modules/identity/store";
import type { MemberRecord } from "../lib/modules/identity/store";
```

文件末尾追加：

```ts
test("身份存储：用户/会话/成员 CRUD + 审计", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(IDENTITY_SCHEMA_SQL);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO teams (id,name,slug,created_at,updated_at) VALUES ('t1','默认团队','default',?,?)`).run(now, now);
    const store = new SqliteIdentityStore(db);
    assert.equal(store.countUsers(), 0);
    const alice = store.createUser({ username: "alice", displayName: "Alice", passwordHash: "phc" });
    assert.equal(store.getUserByUsername("alice")?.id, alice.id);
    assert.equal(store.getUserByUsername("Alice"), null); // 大小写区分（服务层转小写）
    store.addMember("t1", alice.id, "owner");
    assert.equal(store.getUserMembership(alice.id)?.role, "owner");
    assert.equal(store.countAdmins("t1"), 1);

    const { record } = createSession(alice.id, now);
    store.createSession(record);
    assert.equal(store.getSessionByTokenHash(record.tokenHash)?.id, record.id);
    store.touchSession(record.id, now, now);
    store.deleteExpiredSessionsForUser(alice.id, new Date(Date.now() + 1000).toISOString());
    assert.equal(store.getSessionByTokenHash(record.tokenHash), null);

    store.audit({ actorUserId: alice.id, actorUsername: alice.username, action: "user.register", targetType: "user", targetId: alice.id });
    assert.equal(store.listAudit().length, 1);
    assert.equal(store.listAudit()[0].action, "user.register");
  } finally {
    db.close();
  }
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec tsx --test --test-name-pattern "身份存储" scripts/test-devflow.ts`
Expected: FAIL，`Cannot find module '../lib/modules/identity/store'`。

- [ ] **Step 3: 实现 `lib/modules/identity/store.ts`**

```ts
// lib/modules/identity/store.ts
// SqliteIdentityStore：只读写 identity 的五张表，永不 SELECT flow 表。
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { SystemClock } from "../../core/ports";
import type { TeamRole } from "./config";
import type { SessionRecord } from "./session";

export interface UserRecord {
  id: string;
  username: string;
  displayName: string;
  passwordHash: string;
  status: "active" | "disabled";
  createdAt: string;
  updatedAt: string;
}

export interface TeamRecord {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
  updatedAt: string;
}

export interface MemberRecord {
  teamId: string;
  userId: string;
  username: string;
  displayName: string;
  role: TeamRole;
  createdAt: string;
}

export interface AuditRecord {
  id: string;
  actorUserId?: string;
  actorUsername?: string;
  action: string;
  targetType?: string;
  targetId?: string;
  detail?: string;
  ip?: string;
  createdAt: string;
}

export interface AuditInput {
  actorUserId?: string;
  actorUsername?: string;
  action: string;
  targetType?: string;
  targetId?: string;
  detail?: string;
  ip?: string;
}

export class SqliteIdentityStore {
  constructor(private readonly db: DatabaseSync) {}

  countUsers(): number {
    return Number((this.db.prepare(`SELECT COUNT(*) AS n FROM users`).get() as any).n);
  }

  getUserByUsername(username: string): UserRecord | null {
    const row = this.db.prepare(`SELECT * FROM users WHERE username = ?`).get(username) as any;
    return row ? mapUser(row) : null;
  }

  getUserById(id: string): UserRecord | null {
    const row = this.db.prepare(`SELECT * FROM users WHERE id = ?`).get(id) as any;
    return row ? mapUser(row) : null;
  }

  createUser(input: { username: string; displayName: string; passwordHash: string }): UserRecord {
    const now = SystemClock.nowIso();
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO users (id, username, display_name, password_hash, status, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?)`,
      )
      .run(id, input.username, input.displayName, input.passwordHash, "active", now, now);
    return this.getUserById(id)!;
  }

  createSession(record: SessionRecord): void {
    this.db
      .prepare(
        `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at, last_seen_at)
         VALUES (?,?,?,?,?,?)`,
      )
      .run(record.id, record.userId, record.tokenHash, record.expiresAt, record.createdAt, record.lastSeenAt);
  }

  getSessionByTokenHash(tokenHash: string): SessionRecord | null {
    const row = this.db.prepare(`SELECT * FROM sessions WHERE token_hash = ?`).get(tokenHash) as any;
    return row ? mapSession(row) : null;
  }

  deleteSessionByTokenHash(tokenHash: string): void {
    this.db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(tokenHash);
  }

  deleteExpiredSessionsForUser(userId: string, nowIso: string): void {
    this.db.prepare(`DELETE FROM sessions WHERE user_id = ? AND expires_at < ?`).run(userId, nowIso);
  }

  touchSession(id: string, lastSeenAt: string, expiresAt: string): void {
    this.db.prepare(`UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?`).run(lastSeenAt, expiresAt, id);
  }

  getDefaultTeam(): TeamRecord | null {
    const row = this.db.prepare(`SELECT * FROM teams WHERE slug = 'default'`).get() as any;
    return row ? mapTeam(row) : null;
  }

  getTeamById(teamId: string): TeamRecord | null {
    const row = this.db.prepare(`SELECT * FROM teams WHERE id = ?`).get(teamId) as any;
    return row ? mapTeam(row) : null;
  }

  listMembers(teamId: string): MemberRecord[] {
    const rows = this.db
      .prepare(
        `SELECT m.team_id, m.user_id, m.role, m.created_at, u.username, u.display_name
         FROM team_members m JOIN users u ON u.id = m.user_id
         WHERE m.team_id = ? ORDER BY m.created_at ASC`,
      )
      .all(teamId) as any[];
    return rows.map(mapMember);
  }

  getMembership(teamId: string, userId: string): MemberRecord | null {
    const row = this.db
      .prepare(
        `SELECT m.team_id, m.user_id, m.role, m.created_at, u.username, u.display_name
         FROM team_members m JOIN users u ON u.id = m.user_id
         WHERE m.team_id = ? AND m.user_id = ?`,
      )
      .get(teamId, userId) as any;
    return row ? mapMember(row) : null;
  }

  /** 单团队假设：取用户第一条成员行（default 团队）。 */
  getUserMembership(userId: string): MemberRecord | null {
    const row = this.db
      .prepare(
        `SELECT m.team_id, m.user_id, m.role, m.created_at, u.username, u.display_name
         FROM team_members m JOIN users u ON u.id = m.user_id
         WHERE m.user_id = ? ORDER BY m.created_at ASC LIMIT 1`,
      )
      .get(userId) as any;
    return row ? mapMember(row) : null;
  }

  addMember(teamId: string, userId: string, role: TeamRole): void {
    this.db
      .prepare(`INSERT INTO team_members (team_id, user_id, role, created_at) VALUES (?,?,?,?)`)
      .run(teamId, userId, role, SystemClock.nowIso());
  }

  updateMemberRole(teamId: string, userId: string, role: TeamRole): void {
    this.db.prepare(`UPDATE team_members SET role = ? WHERE team_id = ? AND user_id = ?`).run(role, teamId, userId);
  }

  removeMember(teamId: string, userId: string): void {
    this.db.prepare(`DELETE FROM team_members WHERE team_id = ? AND user_id = ?`).run(teamId, userId);
  }

  countAdmins(teamId: string): number {
    return Number(
      (this.db
        .prepare(`SELECT COUNT(*) AS n FROM team_members WHERE team_id = ? AND role IN ('admin','owner')`)
        .get(teamId) as any).n,
    );
  }

  audit(input: AuditInput): void {
    this.db
      .prepare(
        `INSERT INTO identity_audit (id, actor_user_id, actor_username, action, target_type, target_id, detail, ip, created_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        randomUUID(),
        input.actorUserId ?? null,
        input.actorUsername ?? null,
        input.action,
        input.targetType ?? null,
        input.targetId ?? null,
        input.detail ?? null,
        input.ip ?? null,
        SystemClock.nowIso(),
      );
  }

  listAudit(limit = 50): AuditRecord[] {
    const rows = this.db.prepare(`SELECT * FROM identity_audit ORDER BY created_at DESC LIMIT ?`).all(limit) as any[];
    return rows.map(mapAudit);
  }
}

function mapUser(r: any): UserRecord {
  return {
    id: String(r.id),
    username: String(r.username),
    displayName: String(r.display_name),
    passwordHash: String(r.password_hash),
    status: r.status === "disabled" ? "disabled" : "active",
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function mapSession(r: any): SessionRecord {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    tokenHash: String(r.token_hash),
    expiresAt: String(r.expires_at),
    createdAt: String(r.created_at),
    lastSeenAt: String(r.last_seen_at),
  };
}

function mapTeam(r: any): TeamRecord {
  return {
    id: String(r.id),
    name: String(r.name),
    slug: String(r.slug),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function mapMember(r: any): MemberRecord {
  return {
    teamId: String(r.team_id),
    userId: String(r.user_id),
    username: String(r.username),
    displayName: String(r.display_name),
    role: String(r.role) as TeamRole,
    createdAt: String(r.created_at),
  };
}

function mapAudit(r: any): AuditRecord {
  return {
    id: String(r.id),
    actorUserId: r.actor_user_id ?? undefined,
    actorUsername: r.actor_username ?? undefined,
    action: String(r.action),
    targetType: r.target_type ?? undefined,
    targetId: r.target_id ?? undefined,
    detail: r.detail ?? undefined,
    ip: r.ip ?? undefined,
    createdAt: String(r.created_at),
  };
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm exec tsx --test --test-name-pattern "身份存储" scripts/test-devflow.ts`
Expected: PASS。

- [ ] **Step 5: 类型检查**

Run: `pnpm typecheck`
Expected: 无错误。

---

### Task 4: auth 守卫 + 服务

**Files:**
- Create: `lib/modules/identity/auth.ts`
- Test: `scripts/test-devflow.ts`

- [ ] **Step 1: 写失败测试**

`scripts/test-devflow.ts` import 区追加：

```ts
import {
  getAuthUser, assertRole, assertRequirementAccess, assertMemberRoleChange, assertMemberRemoval,
  resolveUserFromToken, register, login,
} from "../lib/modules/identity/auth";
import type { Requirement } from "../lib/devflow/types";
```

文件末尾追加：

```ts
test("auth-off：getAuthUser 返回合成身份，权限断言放行", async () => {
  assert.equal(getAuthMode(), "off");
  const user = await getAuthUser();
  assert.equal(user?.id, "local");
  assert.equal(user?.role, "owner");
  assert.doesNotThrow(() => assertRole(user!, ["owner"]));
  assert.doesNotThrow(() => assertRole(user!, ["member", "admin", "owner"]));
});

test("RBAC：assertRole 允许/拒绝矩阵", () => {
  const base = { id: "v", username: "v", displayName: "v", teamId: "t" };
  const viewer = { ...base, role: "viewer" as TeamRole };
  assert.doesNotThrow(() => assertRole(viewer, ["viewer", "member", "admin", "owner"]));
  assert.throws(() => assertRole(viewer, ["member", "admin", "owner"]), (e: any) => e.code === "FORBIDDEN");
  const member = { ...base, role: "member" as TeamRole };
  assert.throws(() => assertRole(member, ["admin", "owner"]), (e: any) => e.code === "FORBIDDEN");
  assert.doesNotThrow(() => assertRole(member, ["member", "admin", "owner"]));
  const admin = { ...base, role: "admin" as TeamRole };
  assert.doesNotThrow(() => assertRole(admin, ["admin", "owner"]));
  assert.throws(() => assertRole(admin, ["owner"]), (e: any) => e.code === "FORBIDDEN");
});

test("RBAC：跨团队需求访问 404（assertRequirementAccess）", () => {
  const userA = { id: "a", username: "a", displayName: "a", teamId: "team-a", role: "owner" as TeamRole };
  const base = { id: "r1", title: "x", rawInput: "", status: "active", currentStage: 0, owner: "me", workspaceDir: "w", createdAt: "", updatedAt: "" };
  const reqB = { ...base, teamId: "team-b" } as unknown as Requirement;
  assert.throws(() => assertRequirementAccess(userA, reqB), (e: any) => e.code === "REQUIREMENT_NOT_FOUND");
  assert.doesNotThrow(() => assertRequirementAccess(userA, { ...base, teamId: "team-a" } as unknown as Requirement));
  assert.doesNotThrow(() => assertRequirementAccess(userA, { ...base, teamId: undefined } as unknown as Requirement)); // off/legacy 不过滤
});

test("RBAC：admin 不能改 owner / 不能移除最后一个 admin（409）", () => {
  const admin = { id: "a", username: "a", displayName: "a", teamId: "t", role: "admin" as TeamRole };
  const owner = { teamId: "t", userId: "o", username: "o", displayName: "o", role: "owner" as TeamRole, createdAt: "x" } as MemberRecord;
  const admin2 = { teamId: "t", userId: "a2", username: "a2", displayName: "a2", role: "admin" as TeamRole, createdAt: "x" } as MemberRecord;
  assert.throws(() => assertMemberRoleChange(admin, owner, "member", 2), (e: any) => e.code === "OWNER_IMMUTABLE");
  assert.throws(() => assertMemberRemoval(admin, owner, 2), (e: any) => e.code === "OWNER_IMMUTABLE");
  assert.throws(() => assertMemberRoleChange(admin, admin2, "member", 1), (e: any) => e.code === "LAST_ADMIN");
  assert.throws(() => assertMemberRemoval(admin, admin2, 1), (e: any) => e.code === "LAST_ADMIN");
  assert.doesNotThrow(() => assertMemberRoleChange(admin, admin2, "member", 2));
});

test("会话：过期被拒绝 + token 不可逆 + 滑动刷新", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "devflow-sess-"));
  try {
    const db = new DatabaseSync(path.join(root, "s.db"));
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(IDENTITY_SCHEMA_SQL);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO teams (id,name,slug,created_at,updated_at) VALUES ('t1','默认团队','default',?,?)`).run(now, now);
    const store = new SqliteIdentityStore(db);
    const user = store.createUser({ username: "alice", displayName: "Alice", passwordHash: "phc" });
    store.addMember("t1", user.id, "owner");

    const { rawToken, record } = createSession(user.id, now);
    store.createSession(record);
    const resolved = await resolveUserFromToken(store, rawToken);
    assert.equal(resolved?.role, "owner");
    assert.equal(store.getSessionByTokenHash(rawToken), null); // raw 不落库
    assert.ok(store.getSessionByTokenHash(record.tokenHash));

    const r2 = createSession(user.id, now);
    store.createSession(r2.record);
    store.touchSession(r2.record.id, now, new Date(Date.now() - 1000).toISOString()); // 过期
    assert.equal(await resolveUserFromToken(store, r2.rawToken), null);

    const r3 = createSession(user.id, now);
    store.createSession(r3.record);
    store.touchSession(r3.record.id, new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(), r3.record.expiresAt);
    await resolveUserFromToken(store, r3.rawToken); // 触发滑动
    const updated = store.getSessionByTokenHash(r3.record.tokenHash)!;
    assert.ok(new Date(updated.lastSeenAt).getTime() > Date.now() - 60 * 1000);
    db.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("注册/登录：首位注册者为 owner；REGISTRATION_CLOSED / INVALID_CREDENTIALS", async () => {
  const prev = process.env.DEVFLOW_AUTH;
  process.env.DEVFLOW_AUTH = "on";
  resetAuthMode();
  const root = mkdtempSync(path.join(tmpdir(), "devflow-reg-"));
  try {
    const db = new DatabaseSync(path.join(root, "r.db"));
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(IDENTITY_SCHEMA_SQL);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO teams (id,name,slug,created_at,updated_at) VALUES ('t1','默认团队','default',?,?)`).run(now, now);
    const store = new SqliteIdentityStore(db);
    const { user } = await register({ username: "Alice", password: "password123", displayName: "Alice" }, "", store);
    assert.equal(user.role, "owner");
    assert.equal(user.teamId, "t1");
    assert.equal(store.getUserByUsername("alice")?.id, user.id);
    await assert.rejects(() => register({ username: "bob", password: "password123" }, "", store), (e: any) => e.code === "REGISTRATION_CLOSED");
    await assert.rejects(() => register({ username: "x", password: "short" }, "", store), (e: any) => e.code === "PASSWORD_TOO_SHORT");
    await assert.rejects(() => login({ username: "alice", password: "wrong-pass" }, "", store), (e: any) => e.code === "INVALID_CREDENTIALS");
    const ok = await login({ username: "Alice", password: "password123" }, "", store);
    assert.equal(ok.user.username, "alice");
    assert.equal(ok.team.slug, "default");
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
    if (prev === undefined) delete process.env.DEVFLOW_AUTH;
    else process.env.DEVFLOW_AUTH = prev;
    resetAuthMode();
  }
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec tsx --test --test-name-pattern "auth-off|RBAC|会话：|注册/登录" scripts/test-devflow.ts`
Expected: FAIL，`Cannot find module '../lib/modules/identity/auth'`。

- [ ] **Step 3: 实现 `lib/modules/identity/auth.ts`**

```ts
// lib/modules/identity/auth.ts
// 守卫 + 身份服务。守卫是纯函数（可注入 store 以在 node:test 中测试）；
// getAuthUser/require* 经 next/headers cookies()（Next 16 async）读 devflow_session。
import { cookies } from "next/headers";
import { getRepository } from "../../devflow/runtime";
import { DevflowError, Requirement } from "../../devflow/types";
import { AuthUser, getAuthMode, LOCAL_USER, TeamRole } from "./config";
import { hashPassword, verifyPassword } from "./crypto";
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  clearCookie,
  createSession,
  hashToken,
  isSessionExpired,
  serializeCookie,
  shouldSlideSession,
} from "./session";
import { MemberRecord, SqliteIdentityStore, TeamRecord } from "./store";

// ===== 组装（composition root）：进程内单例，键随 repo 的 DatabaseSync 实例失效 =====

let svc: SqliteIdentityStore | null = null;
let svcDb: unknown = null;

async function getStore(): Promise<SqliteIdentityStore> {
  const repo = await getRepository();
  if (!svc || svcDb !== repo.database) {
    svc = new SqliteIdentityStore(repo.database);
    svcDb = repo.database;
  }
  return svc;
}

export function resetIdentityService(): void {
  svc = null;
  svcDb = null;
}

// ===== 常量与纯校验 =====

export const USERNAME_RE = /^[a-zA-Z0-9_-]{3,32}$/;
export const MANAGED_ROLES: TeamRole[] = ["member", "viewer", "admin"];

export function assertRole(user: AuthUser, roles: TeamRole[]): void {
  if (!roles.includes(user.role)) {
    throw new DevflowError("权限不足", 403, "FORBIDDEN");
  }
}

export function assertRequirementAccess(user: AuthUser, requirement: Requirement): void {
  if (requirement.teamId && requirement.teamId !== user.teamId) {
    throw new DevflowError("需求不存在", 404, "REQUIREMENT_NOT_FOUND");
  }
}

export function assertMemberRoleChange(_actor: AuthUser, target: MemberRecord, role: TeamRole, adminCount: number): void {
  if (target.role === "owner") throw new DevflowError("owner 不可变更", 409, "OWNER_IMMUTABLE");
  if (target.role === "admin" && role !== "admin" && adminCount <= 1) {
    throw new DevflowError("必须保留至少一名 admin/owner", 409, "LAST_ADMIN");
  }
}

export function assertMemberRemoval(_actor: AuthUser, target: MemberRecord, adminCount: number): void {
  if (target.role === "owner") throw new DevflowError("owner 不可移除", 409, "OWNER_IMMUTABLE");
  if (target.role === "admin" && adminCount <= 1) {
    throw new DevflowError("必须保留至少一名 admin/owner", 409, "LAST_ADMIN");
  }
}

export function clientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  return fwd ? fwd.split(",")[0].trim() : "";
}

// ===== 会话解析 =====

async function readSessionToken(): Promise<string | null> {
  const store = await cookies();
  return store.get(SESSION_COOKIE)?.value ?? null;
}

/** on 模式：按 raw token 解析会话；无/过期返回 null；disabled 403；无成员行 403。滑动过期（>1 天）回写。 */
export async function resolveUserFromToken(store: SqliteIdentityStore, rawToken: string): Promise<AuthUser | null> {
  const now = new Date().toISOString();
  const session = store.getSessionByTokenHash(hashToken(rawToken));
  if (!session) return null;
  if (isSessionExpired(session.expiresAt, now)) {
    store.deleteSessionByTokenHash(session.tokenHash);
    return null;
  }
  const user = store.getUserById(session.userId);
  if (!user) return null;
  if (user.status === "disabled") {
    throw new DevflowError("账号已停用", 403, "USER_DISABLED");
  }
  const member = store.getUserMembership(user.id);
  if (!member) {
    throw new DevflowError("尚未加入任何团队", 403, "NOT_IN_TEAM");
  }
  if (shouldSlideSession(session.lastSeenAt, now)) {
    store.touchSession(session.id, now, new Date(Date.now() + SESSION_MAX_AGE_SECONDS * 1000).toISOString());
  }
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    teamId: member.teamId,
    role: member.role,
  };
}

// ===== 守卫 =====

export async function getAuthUser(): Promise<AuthUser | null> {
  if (getAuthMode() === "off") return LOCAL_USER;
  const token = await readSessionToken();
  if (!token) return null;
  return resolveUserFromToken(await getStore(), token);
}

export async function requireUser(): Promise<AuthUser> {
  const user = await getAuthUser();
  if (!user) throw new DevflowError("未登录", 401, "UNAUTHORIZED");
  return user;
}

export async function requireTeam(): Promise<{ teamId: string }> {
  return { teamId: (await requireUser()).teamId };
}

export async function requireRole(...roles: TeamRole[]): Promise<AuthUser> {
  const user = await requireUser();
  assertRole(user, roles);
  return user;
}

export async function requireRequirementAccess(requirementId: string): Promise<Requirement> {
  const user = await requireUser();
  const repo = await getRepository();
  const requirement = repo.getRequirement(requirementId);
  assertRequirementAccess(user, requirement);
  return requirement;
}

// ===== 认证服务 =====

export async function register(
  input: { username?: string; password?: string; displayName?: string },
  ip: string,
  store?: SqliteIdentityStore,
): Promise<{ rawToken: string; user: AuthUser }> {
  if (getAuthMode() === "off") throw new DevflowError("身份认证未启用", 409, "AUTH_DISABLED");
  const s = store ?? (await getStore());
  const username = (input.username ?? "").trim().toLowerCase();
  const password = input.password ?? "";
  if (!USERNAME_RE.test(username)) throw new DevflowError("用户名需 3-32 位字母/数字/下划线/连字符", 400, "INVALID_USERNAME");
  if (password.length < 8) throw new DevflowError("密码至少 8 位", 400, "PASSWORD_TOO_SHORT");
  if (s.countUsers() > 0) throw new DevflowError("注册已关闭", 409, "REGISTRATION_CLOSED");
  if (s.getUserByUsername(username)) throw new DevflowError("用户名已被占用", 400, "USERNAME_TAKEN");
  const displayName = (input.displayName ?? "").trim() || username;
  const user = s.createUser({ username, displayName, passwordHash: hashPassword(password) });
  const team = s.getDefaultTeam()!;
  s.addMember(team.id, user.id, "owner");
  const { rawToken, record } = createSession(user.id, new Date().toISOString());
  s.createSession(record);
  s.audit({ actorUserId: user.id, actorUsername: user.username, action: "user.register", targetType: "user", targetId: user.id, ip });
  return { rawToken, user: { id: user.id, username: user.username, displayName: user.displayName, teamId: team.id, role: "owner" } };
}

export async function login(
  input: { username?: string; password?: string },
  ip: string,
  store?: SqliteIdentityStore,
): Promise<{ rawToken: string; user: AuthUser; team: TeamRecord }> {
  if (getAuthMode() === "off") throw new DevflowError("身份认证未启用", 409, "AUTH_DISABLED");
  const s = store ?? (await getStore());
  const username = (input.username ?? "").trim().toLowerCase();
  const user = s.getUserByUsername(username);
  if (!user) {
    s.audit({ action: "auth.login.failure", targetType: "user", detail: username, ip });
    throw new DevflowError("用户名或密码错误", 401, "INVALID_CREDENTIALS");
  }
  if (user.status === "disabled") throw new DevflowError("账号已停用", 403, "USER_DISABLED");
  if (!verifyPassword(input.password ?? "", user.passwordHash)) {
    s.audit({ action: "auth.login.failure", targetType: "user", targetId: user.id, detail: username, ip });
    throw new DevflowError("用户名或密码错误", 401, "INVALID_CREDENTIALS");
  }
  const now = new Date().toISOString();
  s.deleteExpiredSessionsForUser(user.id, now);
  const member = s.getUserMembership(user.id)!;
  const team = s.getTeamById(member.teamId)!;
  const { rawToken, record } = createSession(user.id, now);
  s.createSession(record);
  s.audit({ actorUserId: user.id, actorUsername: user.username, action: "auth.login.success", ip });
  return {
    rawToken,
    user: { id: user.id, username: user.username, displayName: user.displayName, teamId: team.id, role: member.role },
    team,
  };
}

export async function logout(): Promise<void> {
  if (getAuthMode() === "off") return;
  const token = await readSessionToken();
  if (!token) return;
  const s = await getStore();
  const hash = hashToken(token);
  const found = s.getSessionByTokenHash(hash);
  s.deleteSessionByTokenHash(hash);
  if (found) {
    const user = s.getUserById(found.userId);
    s.audit({ actorUserId: found.userId, actorUsername: user?.username, action: "auth.logout" });
  }
}

export async function getMe(): Promise<{ authMode: "off" | "on"; user: AuthUser; team: TeamRecord | null; role: TeamRole }> {
  if (getAuthMode() === "off") return { authMode: "off", user: LOCAL_USER, team: null, role: "owner" };
  const user = await requireUser();
  const team = (await getStore()).getTeamById(user.teamId);
  return { authMode: "on", user, team, role: user.role };
}

export async function authStatus(): Promise<{ authMode: "off" | "on"; registrationOpen: boolean }> {
  if (getAuthMode() === "off") return { authMode: "off", registrationOpen: false };
  const s = await getStore();
  return { authMode: "on", registrationOpen: s.countUsers() === 0 };
}

// ===== 团队服务 =====

async function requireTeamAdmin(teamId: string): Promise<{ store: SqliteIdentityStore; user: AuthUser }> {
  const user = await requireRole("owner", "admin");
  if (teamId !== user.teamId) throw new DevflowError("团队不存在", 404, "TEAM_NOT_FOUND");
  const store = await getStore();
  if (!store.getTeamById(teamId)) throw new DevflowError("团队不存在", 404, "TEAM_NOT_FOUND");
  return { store, user };
}

export function memberView(m: MemberRecord) {
  return { userId: m.userId, username: m.username, displayName: m.displayName, role: m.role, createdAt: m.createdAt };
}

export async function getTeam(): Promise<{ authMode: "off" | "on"; team: TeamRecord | null; role: TeamRole; members: MemberRecord[] }> {
  if (getAuthMode() === "off") return { authMode: "off", team: null, role: "owner", members: [] };
  const user = await requireUser();
  const store = await getStore();
  const team = store.getTeamById(user.teamId);
  if (!team) throw new DevflowError("团队不存在", 404, "TEAM_NOT_FOUND");
  return { authMode: "on", team, role: user.role, members: store.listMembers(team.id) };
}

export async function listMembers(teamId: string): Promise<{ members: MemberRecord[] }> {
  const { store } = await requireTeamAdmin(teamId);
  return { members: store.listMembers(teamId) };
}

export async function addMember(
  teamId: string,
  input: { username?: string; role?: string; password?: string },
  ip: string,
  store?: SqliteIdentityStore,
): Promise<{ member: MemberRecord }> {
  const { store: s0, user: actor } = await requireTeamAdmin(teamId);
  const s = store ?? s0;
  const username = (input.username ?? "").trim().toLowerCase();
  if (!USERNAME_RE.test(username)) throw new DevflowError("用户名需 3-32 位字母/数字/下划线/连字符", 400, "INVALID_USERNAME");
  if (!MANAGED_ROLES.includes(input.role as TeamRole)) throw new DevflowError("角色只能是 member/viewer/admin", 400, "BAD_ROLE");
  const role = input.role as TeamRole;
  let user = s.getUserByUsername(username);
  if (!user) {
    const password = input.password ?? "";
    if (password.length < 8) throw new DevflowError("新账号必须提供至少 8 位密码", 400, "PASSWORD_REQUIRED");
    user = s.createUser({ username, displayName: username, passwordHash: hashPassword(password) });
  }
  if (s.getMembership(teamId, user.id)) throw new DevflowError("成员已存在", 409, "MEMBER_EXISTS");
  s.addMember(teamId, user.id, role);
  s.audit({ actorUserId: actor.id, actorUsername: actor.username, action: "team.member.add", targetType: "user", targetId: user.id, detail: role, ip });
  return { member: s.getMembership(teamId, user.id)! };
}

export async function updateMemberRole(
  teamId: string,
  userId: string,
  input: { role?: string },
  store?: SqliteIdentityStore,
): Promise<{ member: MemberRecord }> {
  const { store: s0, user: actor } = await requireTeamAdmin(teamId);
  const s = store ?? s0;
  if (!MANAGED_ROLES.includes(input.role as TeamRole)) throw new DevflowError("角色只能是 member/viewer/admin", 400, "BAD_ROLE");
  const target = s.getMembership(teamId, userId);
  if (!target) throw new DevflowError("成员不存在", 404, "USER_NOT_FOUND");
  assertMemberRoleChange(actor, target, input.role as TeamRole, s.countAdmins(teamId));
  s.updateMemberRole(teamId, userId, input.role as TeamRole);
  s.audit({ actorUserId: actor.id, actorUsername: actor.username, action: "team.member.role", targetType: "user", targetId: userId, detail: input.role });
  return { member: s.getMembership(teamId, userId)! };
}

export async function removeMember(teamId: string, userId: string): Promise<{ ok: true }> {
  const { store: s, user: actor } = await requireTeamAdmin(teamId);
  const target = s.getMembership(teamId, userId);
  if (!target) throw new DevflowError("成员不存在", 404, "USER_NOT_FOUND");
  assertMemberRemoval(actor, target, s.countAdmins(teamId));
  s.removeMember(teamId, userId);
  s.audit({ actorUserId: actor.id, actorUsername: actor.username, action: "team.member.remove", targetType: "user", targetId: userId });
  return { ok: true };
}

export async function listRecentAudit(limit = 30): Promise<{ audit: import("./store").AuditRecord[] }> {
  await requireRole("owner", "admin");
  return { audit: (await getStore()).listAudit(limit) };
}

export { serializeCookie, clearCookie };
```

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm exec tsx --test --test-name-pattern "auth-off|RBAC|会话：|注册/登录" scripts/test-devflow.ts`
Expected: 6 tests PASS。

- [ ] **Step 5: 类型检查**

Run: `pnpm typecheck`
Expected: 无错误。

---

### Task 5: 认证 + 团队 API 路由

**Files:**
- Create: `app/api/auth/register/route.ts`
- Create: `app/api/auth/login/route.ts`
- Create: `app/api/auth/logout/route.ts`
- Create: `app/api/auth/me/route.ts`
- Create: `app/api/auth/status/route.ts`
- Create: `app/api/teams/route.ts`
- Create: `app/api/teams/[teamId]/members/route.ts`
- Create: `app/api/teams/[teamId]/members/[userId]/route.ts`
- Create: `app/api/teams/audit/route.ts`

- [ ] **Step 1: `app/api/auth/register/route.ts`**

```ts
// POST /api/auth/register — 首注册（仅用户数为 0 时开放），成功自动登录（Set-Cookie）
import { errorResponse, readJson } from "@/lib/devflow/http";
import { clientIp, register } from "@/lib/modules/identity/auth";
import { serializeCookie } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await readJson<{ username?: string; password?: string; displayName?: string }>(req);
    const { rawToken, user } = await register(body, clientIp(req));
    const secure = new URL(req.url).protocol === "https:";
    return Response.json(
      { user: { id: user.id, username: user.username, displayName: user.displayName } },
      { status: 201, headers: { "Set-Cookie": serializeCookie(rawToken, secure) } },
    );
  } catch (e) {
    return errorResponse(e);
  }
}
```

- [ ] **Step 2: `app/api/auth/login/route.ts`**

```ts
// POST /api/auth/login — 登录（Set-Cookie 7 天会话）
import { errorResponse, readJson } from "@/lib/devflow/http";
import { clientIp, login, serializeCookie } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await readJson<{ username?: string; password?: string }>(req);
    const { rawToken, user, team } = await login(body, clientIp(req));
    const secure = new URL(req.url).protocol === "https:";
    return Response.json(
      {
        user: { id: user.id, username: user.username, displayName: user.displayName },
        team: { id: team.id, name: team.name, slug: team.slug },
        role: user.role,
      },
      { headers: { "Set-Cookie": serializeCookie(rawToken, secure) } },
    );
  } catch (e) {
    return errorResponse(e);
  }
}
```

- [ ] **Step 3: `app/api/auth/logout/route.ts`**

```ts
// POST /api/auth/logout — 删除会话 + 清 Cookie
import { errorResponse } from "@/lib/devflow/http";
import { clearCookie, logout } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  try {
    await logout();
    return Response.json({ ok: true }, { headers: { "Set-Cookie": clearCookie() } });
  } catch (e) {
    return errorResponse(e);
  }
}
```

- [ ] **Step 4: `app/api/auth/me/route.ts`**

```ts
// GET /api/auth/me — 当前身份（off 返回合成身份；on 无会话 401）
import { errorResponse } from "@/lib/devflow/http";
import { getMe } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const me = await getMe();
    return Response.json({
      authMode: me.authMode,
      user: me.user,
      team: me.team ? { id: me.team.id, name: me.team.name, slug: me.team.slug } : null,
      role: me.role,
    });
  } catch (e) {
    return errorResponse(e);
  }
}
```

- [ ] **Step 5: `app/api/auth/status/route.ts`**

```ts
// GET /api/auth/status — 公开：authMode + 是否开放注册（登录/注册页 UX 用，无敏感数据）
import { authStatus } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(await authStatus());
}
```

- [ ] **Step 6: `app/api/teams/route.ts`**

```ts
// GET /api/teams — 当前用户所在团队 + 成员（off 返回 authMode:"off"）
import { errorResponse } from "@/lib/devflow/http";
import { getTeam, memberView } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const data = await getTeam();
    if (data.authMode === "off") {
      return Response.json({ authMode: "off", team: null, role: "owner", members: [] });
    }
    return Response.json({
      authMode: "on",
      team: { id: data.team!.id, name: data.team!.name, slug: data.team!.slug },
      role: data.role,
      members: data.members.map(memberView),
    });
  } catch (e) {
    return errorResponse(e);
  }
}
```

- [ ] **Step 7: `app/api/teams/[teamId]/members/route.ts`**

```ts
// GET  /api/teams/[teamId]/members — 成员列表（owner/admin）
// POST /api/teams/[teamId]/members — 添加成员（目标不存在时带 password 一并建号）
import { errorResponse, readJson } from "@/lib/devflow/http";
import { addMember, clientIp, listMembers, memberView } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ teamId: string }> },
) {
  try {
    const { teamId } = await params;
    const { members } = await listMembers(teamId);
    return Response.json({ members: members.map(memberView) });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ teamId: string }> },
) {
  try {
    const { teamId } = await params;
    const body = await readJson<{ username?: string; role?: string; password?: string }>(req);
    const { member } = await addMember(teamId, body, clientIp(req));
    return Response.json({ member: memberView(member) }, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
```

- [ ] **Step 8: `app/api/teams/[teamId]/members/[userId]/route.ts`**

```ts
// PATCH /api/teams/[teamId]/members/[userId] — 改角色（member/viewer/admin）
// DELETE /api/teams/[teamId]/members/[userId] — 移除成员
import { errorResponse, readJson } from "@/lib/devflow/http";
import { memberView, removeMember, updateMemberRole } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ teamId: string; userId: string }> },
) {
  try {
    const { teamId, userId } = await params;
    const body = await readJson<{ role?: string }>(req);
    const { member } = await updateMemberRole(teamId, userId, body);
    return Response.json({ member: memberView(member) });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ teamId: string; userId: string }> },
) {
  try {
    const { teamId, userId } = await params;
    return Response.json(await removeMember(teamId, userId));
  } catch (e) {
    return errorResponse(e);
  }
}
```

- [ ] **Step 9: `app/api/teams/audit/route.ts`**

```ts
// GET /api/teams/audit?limit=30 — 最近身份审计（admin/owner）
import { errorResponse } from "@/lib/devflow/http";
import { listRecentAudit } from "@/lib/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const raw = Number(new URL(req.url).searchParams.get("limit") ?? 30);
    const limit = Number.isFinite(raw) ? Math.min(200, Math.max(1, Math.trunc(raw))) : 30;
    return Response.json(await listRecentAudit(limit));
  } catch (e) {
    return errorResponse(e);
  }
}
```

- [ ] **Step 10: 类型检查与构建**

Run: `pnpm typecheck`
Expected: 无错误。

Run: `pnpm build`
Expected: 构建成功。

- [ ] **Step 11: 手工 curl（auth=on 服务）**

启动：`DEVFLOW_DB=./data/devflow-p2.db WORKSPACE_ROOT=./workspace-p2 DEVFLOW_AUTH=on pnpm dev --port 3101`（另开终端）

Run:

```sh
curl -si http://127.0.0.1:3101/api/auth/status
# → {"authMode":"on","registrationOpen":true}

curl -si -X POST http://127.0.0.1:3101/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"password123","displayName":"管理员"}'
# → 201 + Set-Cookie: devflow_session=...; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800

curl -s http://127.0.0.1:3101/api/auth/me
# → {"authMode":"on","user":{"username":"admin",...},"role":"owner",...}

curl -si -X POST http://127.0.0.1:3101/api/auth/login \
  -H "Content-Type: application/json" -d '{"username":"admin","password":"bad"}'
# → 401 {"error":"用户名或密码错误","code":"INVALID_CREDENTIALS"}
```

---

### Task 6: 需求归属 + 全路由守卫

**Files:**
- Modify: `lib/devflow/types.ts`
- Modify: `lib/devflow/repo.ts`
- Modify: 22 个 `app/api/requirements/**/route.ts`
- Modify: `app/api/templates/route.ts`、`app/api/templates/reset/route.ts`、`app/api/settings/route.ts`、`app/api/settings/commands/route.ts`、`app/api/activity/route.ts`
- Test: `scripts/test-devflow.ts`

- [ ] **Step 1: 写失败测试**

`scripts/test-devflow.ts` 文件末尾追加：

```ts
test("需求归属：createRequirement 写 team/owner，listRequirements 按团队过滤，跨团队 404", () => {
  const env = tempEnv();
  try {
    const a = env.repo.createRequirement({ title: "A", rawInput: "x", teamId: "team-a", ownerUserId: "u-a" });
    assert.equal(a.teamId, "team-a");
    assert.equal(a.ownerUserId, "u-a");
    assert.equal(a.owner, "u-a"); // owner 列透出 ownerUserId
    env.repo.createRequirement({ title: "B", rawInput: "x" });
    assert.equal(env.repo.listRequirements().length, 2);
    assert.equal(env.repo.listRequirements("team-a").length, 1);
    assert.throws(() => env.repo.getRequirement(a.id, "team-b"), (e: any) => e.code === "REQUIREMENT_NOT_FOUND");
    assert.equal(env.repo.getRequirement(a.id, "team-a").id, a.id);
  } finally {
    env.close();
  }
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec tsx --test --test-name-pattern "需求归属" scripts/test-devflow.ts`
Expected: FAIL（`a.teamId` 为 undefined）。

- [ ] **Step 3: `lib/devflow/types.ts` 加字段**

`Requirement` 接口（第 77-88 行）追加两行：

```ts
export interface Requirement {
  id: string;
  title: string;
  rawInput: string;
  status: RequirementStatus;
  currentStage: number;
  owner: string;
  workspaceDir: string;
  repoDir?: string;
  teamId?: string;
  ownerUserId?: string;
  createdAt: string;
  updatedAt: string;
}
```

- [ ] **Step 4: `lib/devflow/repo.ts` 四处修改**

(1) `createRequirement` 签名与 INSERT（第 86-120 行）。把：

```ts
  createRequirement(input: {
    title: string;
    rawInput: string;
    repoDir?: string;
  }): Requirement {
```

改为：

```ts
  createRequirement(input: {
    title: string;
    rawInput: string;
    repoDir?: string;
    teamId?: string;
    ownerUserId?: string;
  }): Requirement {
```

把 INSERT 与 `.run`：

```ts
      this.db
        .prepare(
          `INSERT INTO requirements
           (id,title,raw_input,status,current_stage,owner,workspace_dir,repo_dir,created_at,updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          id,
          title,
          rawInput,
          "active",
          0,
          "me",
          workspaceDir,
          input.repoDir?.trim() || null,
          now,
          now,
        );
```

改为：

```ts
      this.db
        .prepare(
          `INSERT INTO requirements
           (id,title,raw_input,status,current_stage,owner,workspace_dir,repo_dir,team_id,owner_user_id,created_at,updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          id,
          title,
          rawInput,
          "active",
          0,
          input.ownerUserId ?? "me",
          workspaceDir,
          input.repoDir?.trim() || null,
          input.teamId ?? null,
          input.ownerUserId ?? null,
          now,
          now,
        );
```

(2) `listRequirements`（第 134-139 行）：

```ts
  listRequirements(teamId?: string): Requirement[] {
    const rows = (teamId
      ? this.db
          .prepare(`SELECT * FROM requirements WHERE team_id = ? ORDER BY updated_at DESC`)
          .all(teamId)
      : this.db.prepare(`SELECT * FROM requirements ORDER BY updated_at DESC`).all()) as any[];
    return rows.map(mapRequirement);
  }
```

(3) `getRequirement`（第 141-147 行）：

```ts
  getRequirement(id: string, teamId?: string): Requirement {
    const row = this.db.prepare(`SELECT * FROM requirements WHERE id = ?`).get(id) as any;
    if (!row) throw new DevflowError("需求不存在", 404, "REQUIREMENT_NOT_FOUND");
    if (teamId && row.team_id != null && String(row.team_id) !== teamId) {
      throw new DevflowError("需求不存在", 404, "REQUIREMENT_NOT_FOUND");
    }
    return mapRequirement(row);
  }
```

(4) `mapRequirement`（第 1502-1515 行）：

```ts
function mapRequirement(r: any): Requirement {
  return {
    id: r.id,
    title: r.title,
    rawInput: r.raw_input,
    status: r.status,
    currentStage: Number(r.current_stage),
    owner: r.owner,
    workspaceDir: r.workspace_dir,
    repoDir: r.repo_dir ?? undefined,
    teamId: r.team_id ?? undefined,
    ownerUserId: r.owner_user_id ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
```

- [ ] **Step 5: 运行测试确认通过**

Run: `pnpm exec tsx --test --test-name-pattern "需求归属" scripts/test-devflow.ts`
Expected: PASS。

- [ ] **Step 6: 守卫配方与路由表格**

**配方（读 / 写两种）：**

导入（加到各文件 `import { getRepository } from "@/lib/devflow/runtime";` 或最后一个 devflow import 之后）：

```ts
import { requireRequirementAccess, requireRole } from "@/lib/modules/identity/auth";
```

只读 handler（在 `const { id } = await params;` 之后立刻插入）：

```ts
    await requireRequirementAccess(id);
```

写 handler（在 `const { id } = await params;` 之后立刻插入两行，顺序：先角色后资源）：

```ts
    await requireRole("member", "admin", "owner");
    await requireRequirementAccess(id);
```

**路由清单（全部 22 个文件）：**

| 文件 | handler | 守卫 |
|---|---|---|
| `app/api/requirements/route.ts` | GET | `const teamId = getAuthMode() === "on" ? (await requireUser()).teamId : undefined;` 后用 `repo.listRequirements(teamId)`（见 Step 7） |
| `app/api/requirements/route.ts` | POST | `const user = await requireRole("member","admin","owner");` + 传 `teamId/ownerUserId`（见 Step 7） |
| `app/api/requirements/[id]/route.ts` | GET | `await requireRequirementAccess(id);` |
| `app/api/requirements/[id]/route.ts` | PUT | `await requireRole("member","admin","owner");` + `await requireRequirementAccess(id);` |
| `app/api/requirements/[id]/stages/[stage]/enter/route.ts` | POST | 写两行 |
| `app/api/requirements/[id]/stages/[stage]/skip/route.ts` | POST | 写两行 |
| `app/api/requirements/[id]/stages/[stage]/checkpoint/route.ts` | POST | 写两行 |
| `app/api/requirements/[id]/artifacts/route.ts` | GET | `await requireRequirementAccess(id);` |
| `app/api/requirements/[id]/artifacts/route.ts` | POST | 写两行 |
| `app/api/requirements/[id]/artifacts/[artifactId]/route.ts` | GET | `await requireRequirementAccess(id);` |
| `app/api/requirements/[id]/artifacts/[artifactId]/route.ts` | PATCH | 写两行 |
| `app/api/requirements/[id]/artifacts/[artifactId]/confirm/route.ts` | POST | 写两行 |
| `app/api/requirements/[id]/agent-runs/route.ts` | GET | `await requireRequirementAccess(id);` |
| `app/api/requirements/[id]/agent-runs/route.ts` | POST | 写两行 |
| `app/api/requirements/[id]/agent-runs/[runId]/route.ts` | GET | `await requireRequirementAccess(id);` |
| `app/api/requirements/[id]/agent-runs/[runId]/events/route.ts` | GET | `await requireRequirementAccess(id);` |
| `app/api/requirements/[id]/agent-runs/[runId]/abort/route.ts` | POST | 写两行 |
| `app/api/requirements/[id]/verifications/commands/route.ts` | GET | `await requireRequirementAccess(id);` |
| `app/api/requirements/[id]/verifications/route.ts` | GET | `await requireRequirementAccess(id);` |
| `app/api/requirements/[id]/verifications/route.ts` | POST | 写两行 |
| `app/api/requirements/[id]/verifications/[jobId]/route.ts` | GET | `await requireRequirementAccess(id);` |
| `app/api/requirements/[id]/verifications/[jobId]/logs/route.ts` | GET | `await requireRequirementAccess(id);` |
| `app/api/requirements/[id]/verifications/[jobId]/cancel/route.ts` | POST | 写两行 |
| `app/api/requirements/[id]/graph/route.ts` | GET | `await requireRequirementAccess(id);` |
| `app/api/requirements/[id]/graph/rebuild/route.ts` | POST | 写两行 |
| `app/api/requirements/[id]/export/route.ts` | GET | `await requireRequirementAccess(id);` |
| `app/api/requirements/[id]/changeset/route.ts` | GET | `await requireRequirementAccess(id);` |
| `app/api/requirements/[id]/prompt/route.ts` | GET | `await requireRequirementAccess(id);` |

**非需求路由：**

| 文件 | handler | 导入 | 守卫 |
|---|---|---|---|
| `app/api/templates/route.ts` | GET/PUT | `import { requireUser } from "@/lib/modules/identity/auth";` | 各 handler try 首行 `await requireUser();` |
| `app/api/templates/reset/route.ts` | POST | 同上 | `await requireUser();` |
| `app/api/settings/route.ts` | GET | `import { requireUser } from ...` | `await requireUser();` |
| `app/api/settings/route.ts` | PUT | `import { requireRole } from ...` | `await requireRole("admin","owner");` |
| `app/api/settings/commands/route.ts` | GET | `requireUser` | `await requireUser();` |
| `app/api/settings/commands/route.ts` | PUT | `requireRole` | `await requireRole("admin","owner");` |
| `app/api/activity/route.ts` | GET | `requireUser` | `await requireUser();` |

**保持公开（不改）：** `app/api/health/route.ts`、`app/api/events/route.ts`、`app/api/auth/*`、`app/api/teams/*`。

- [ ] **Step 7: `app/api/requirements/route.ts` 精确改法**

顶部 import 区（`import { publish } from "@/lib/devflow/events";` 之后）追加：

```ts
import { getAuthMode, requireRole, requireUser } from "@/lib/modules/identity/auth";
```

`GET` 中，把：

```ts
    const repo = await getRepository();
    const list = repo.listRequirements().map((r) => {
```

改为：

```ts
    const repo = await getRepository();
    const teamId = getAuthMode() === "on" ? (await requireUser()).teamId : undefined;
    const list = repo.listRequirements(teamId).map((r) => {
```

`POST` 中，把：

```ts
    const rawInput = (body.rawInput ?? body.message ?? "").trim();
```

改为：

```ts
    const rawInput = (body.rawInput ?? body.message ?? "").trim();
    const authOn = getAuthMode() === "on";
    const user = await requireRole("member", "admin", "owner");
```

并把 `createRequirement` 调用：

```ts
    const requirement = repo.createRequirement({
      title: title.slice(0, 80),
      rawInput,
      repoDir: body.repoDir?.trim() || undefined,
    });
```

改为：

```ts
    const requirement = repo.createRequirement({
      title: title.slice(0, 80),
      rawInput,
      repoDir: body.repoDir?.trim() || undefined,
      teamId: authOn ? user.teamId : undefined,
      ownerUserId: authOn ? user.id : undefined,
    });
```

（其余 21 个文件按 Step 6 配方逐文件插入；`requireRequirementAccess` 与 `requireRole` 导入放在各自 `import { getRepository ... }`/`import { errorResponse ... }` 之后的 import 块。）

- [ ] **Step 8: 全量测试 + 类型检查**

Run: `pnpm exec tsx --test scripts/test-devflow.ts`
Expected: 全部（44 旧 + 新增）通过——旧 44 条不因加列/签名改动而变（`createRequirement` 新参数可选、`listRequirements()` 缺省全量、`getRequirement(id)` 缺省不过滤）。

Run: `pnpm typecheck`
Expected: 无错误。

Run: `pnpm build`
Expected: 构建成功。

---

### Task 7: UI——登录/注册/团队/用户菜单/角色徽标

**Files:**
- Modify: `app/components/ui.tsx`
- Modify: `app/components/AppShell.tsx`
- Create: `app/login/page.tsx`
- Create: `app/register/page.tsx`
- Create: `app/team/page.tsx`
- Modify: `app/globals.css`（末尾追加）

- [ ] **Step 1: `RoleBadge` 加进 `app/components/ui.tsx`**

文件末尾追加：

```tsx
export const ROLE_LABEL: Record<string, string> = {
  owner: "所有者",
  admin: "管理员",
  member: "成员",
  viewer: "观察者",
};

export function RoleBadge({ role }: { role?: string }) {
  const r = role ?? "viewer";
  return (
    <span className={`role-badge role-${r}`} data-role={r}>
      {ROLE_LABEL[r] ?? r}
    </span>
  );
}
```

- [ ] **Step 2: `AppShell` 三处修改**

(1) 顶部 import（`import { StatusDot, formatTime, isRefreshEvent } from "./ui";`）改为：

```tsx
import { RoleBadge, StatusDot, formatTime, isRefreshEvent } from "./ui";
```

(2) NAV 数组（第 19-24 行）改为：

```tsx
const NAV = [
  { href: "/", label: "总览" },
  { href: "/board", label: "看板" },
  { href: "/templates", label: "模板库" },
  { href: "/team", label: "团队" },
  { href: "/settings", label: "设置" },
];
```

(3) 组件内 `requirements` state 之后加：

```tsx
  const [me, setMe] = useState<{
    authMode: string;
    user: { displayName: string; role: string };
  } | null>(null);
```

(4) `load()` 中，把：

```tsx
      const [r1, r2] = await Promise.all([
        fetch("/api/requirements"),
        fetch("/api/health"),
      ]);
      const list = await r1.json();
      setRequirements(Array.isArray(list) ? (list as RequirementSummary[]) : []);
      setHealth(r2.ok ? await r2.json() : { ok: false });
```

改为：

```tsx
      const [r1, r2, r3] = await Promise.all([
        fetch("/api/requirements"),
        fetch("/api/health"),
        fetch("/api/auth/me"),
      ]);
      const list = await r1.json();
      setRequirements(Array.isArray(list) ? (list as RequirementSummary[]) : []);
      setHealth(r2.ok ? await r2.json() : { ok: false });
      if (r3.status === 401) {
        window.location.href = "/login";
        return;
      }
      if (r3.ok) setMe(await r3.json());
```

(5) 加 `logout`（`load` 定义后）：

```tsx
  async function logout() {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      /* ignore */
    }
    window.location.href = "/login";
  }
```

(6) `sidebar-foot` 之前插入用户区。把：

```tsx
        <div className="sidebar-foot">
```

改为：

```tsx
        <div className="sidebar-user">
          {!me || me.authMode === "off" ? (
            <span className="user-line">
              <span className="user-avatar" aria-hidden="true" />
              <span className="user-main">
                <span className="user-name">本地用户</span>
              </span>
            </span>
          ) : (
            <details className="user-menu">
              <summary className="user-line">
                <span className="user-avatar" aria-hidden="true" />
                <span className="user-main">
                  <span className="user-name">{me.user.displayName}</span>
                  <RoleBadge role={me.user.role} />
                </span>
              </summary>
              <div className="user-dropdown">
                <Link href="/team" className="user-dropdown-item">
                  团队成员
                </Link>
                <button type="button" className="user-dropdown-item" onClick={logout}>
                  退出登录
                </button>
              </div>
            </details>
          )}
        </div>

        <div className="sidebar-foot">
```

- [ ] **Step 3: 新建 `app/login/page.tsx`**

```tsx
"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Spinner } from "@/app/components/ui";

export default function LoginPage() {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [registrationOpen, setRegistrationOpen] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const status = await fetch("/api/auth/status");
        const data = await status.json();
        if (data.authMode === "off") {
          router.replace("/");
          return;
        }
        setRegistrationOpen(!!data.registrationOpen);
        const me = await fetch("/api/auth/me");
        if (me.ok) router.replace("/");
      } catch {
        /* ignore */
      } finally {
        setLoading(false);
      }
    })();
  }, [router]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "登录失败");
      router.replace("/");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className="auth-shell">
        <Spinner label="加载中…" />
      </div>
    );
  }

  return (
    <div className="auth-shell">
      <form className="auth-card" onSubmit={submit}>
        <div className="brand">
          <span className="brand-word">
            devflow
            <small>研发流程控制台</small>
          </span>
        </div>
        <h1 className="auth-title">登录</h1>
        <label className="field">
          <span>用户名</span>
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
        </label>
        <label className="field">
          <span>密码</span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
          />
        </label>
        {error ? <p className="form-error">{error}</p> : null}
        <button type="submit" className="btn btn-primary" disabled={submitting}>
          {submitting ? "登录中…" : "登录"}
        </button>
        {registrationOpen ? (
          <p className="auth-switch">
            还没有账号？<Link href="/register">注册</Link>
          </p>
        ) : null}
      </form>
    </div>
  );
}
```

- [ ] **Step 4: 新建 `app/register/page.tsx`**

```tsx
"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Spinner } from "@/app/components/ui";

export default function RegisterPage() {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    (async () => {
      try {
        const status = await fetch("/api/auth/status");
        const data = await status.json();
        if (data.authMode === "off" || !data.registrationOpen) {
          router.replace("/");
          return;
        }
        const me = await fetch("/api/auth/me");
        if (me.ok) router.replace("/");
      } catch {
        /* ignore */
      } finally {
        setLoading(false);
      }
    })();
  }, [router]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (password !== confirm) {
      setError("两次输入的密码不一致");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password, displayName }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "注册失败");
      router.replace("/");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className="auth-shell">
        <Spinner label="加载中…" />
      </div>
    );
  }

  return (
    <div className="auth-shell">
      <form className="auth-card" onSubmit={submit}>
        <div className="brand">
          <span className="brand-word">
            devflow
            <small>研发流程控制台</small>
          </span>
        </div>
        <h1 className="auth-title">创建第一个账号</h1>
        <p className="panel-note">首个注册账号将成为默认团队的所有者。</p>
        <label className="field">
          <span>用户名</span>
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
        </label>
        <label className="field">
          <span>显示名（可选）</span>
          <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
        </label>
        <label className="field">
          <span>密码（至少 8 位）</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
        </label>
        <label className="field">
          <span>确认密码</span>
          <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
        </label>
        {error ? <p className="form-error">{error}</p> : null}
        <button type="submit" className="btn btn-primary" disabled={submitting}>
          {submitting ? "创建中…" : "创建并登录"}
        </button>
        <p className="auth-switch">
          已有账号？<Link href="/login">登录</Link>
        </p>
      </form>
    </div>
  );
}
```

- [ ] **Step 5: 新建 `app/team/page.tsx`**

```tsx
"use client";

import { useCallback, useEffect, useState } from "react";
import { AppShell, PageHeader } from "@/app/components/AppShell";
import { EmptyState, RoleBadge, Spinner, formatDateTime } from "@/app/components/ui";

type Member = { userId: string; username: string; displayName: string; role: string; createdAt: string };
type TeamData = { authMode: string; team: { id: string; name: string; slug: string } | null; role: string; members: Member[] };
type AuditRow = { id: string; action: string; actorUsername?: string; targetId?: string; detail?: string; createdAt: string };

const ROLE_OPTIONS = ["member", "viewer", "admin"];

export default function TeamPage() {
  const [data, setData] = useState<TeamData | null>(null);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [username, setUsername] = useState("");
  const [role, setRole] = useState("member");
  const [password, setPassword] = useState("");
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    try {
      const [t, a] = await Promise.all([fetch("/api/teams"), fetch("/api/teams/audit")]);
      const td = await t.json();
      if (!t.ok) throw new Error(td.error ?? "读取团队失败");
      setData(td);
      if (a.ok) setAudit((await a.json()).audit ?? []);
      else setAudit([]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const canManage = data?.role === "owner" || data?.role === "admin";

  async function add() {
    setAdding(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch(`/api/teams/${data!.team!.id}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, role, password: password || undefined }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "添加失败");
      setNotice(`已添加成员 ${d.member.username}`);
      setUsername("");
      setPassword("");
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAdding(false);
    }
  }

  async function changeRole(m: Member, next: string) {
    setError("");
    setNotice("");
    const res = await fetch(`/api/teams/${data!.team!.id}/members/${m.userId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: next }),
    });
    const d = await res.json();
    if (!res.ok) return setError(d.error ?? "改角色失败");
    setNotice(`已更新 ${m.username} 的角色`);
    load();
  }

  async function remove(m: Member) {
    if (!window.confirm(`确定移除成员 ${m.username}？`)) return;
    setError("");
    setNotice("");
    const res = await fetch(`/api/teams/${data!.team!.id}/members/${m.userId}`, { method: "DELETE" });
    const d = await res.json();
    if (!res.ok) return setError(d.error ?? "移除失败");
    setNotice(`已移除成员 ${m.username}`);
    load();
  }

  return (
    <AppShell>
      <PageHeader kicker="团队与权限" title="团队" description="成员、角色与最近身份活动。权限仅服务端强制。" />

      {loading || !data ? (
        <Spinner label="读取团队…" />
      ) : data.authMode === "off" ? (
        <section className="panel">
          <EmptyState title="本地单机模式，未启用团队">
            <p>以 <code>DEVFLOW_AUTH=on</code> 启动可启用账号、团队与权限。</p>
          </EmptyState>
        </section>
      ) : (
        <div className="team-grid">
          <section className="panel">
            <div className="panel-head">
              <div>
                <p className="panel-title">{data.team!.name}</p>
                <p className="panel-note">slug: {data.team!.slug} · {data.members.length} 名成员</p>
              </div>
              {canManage ? (
                <div className="team-add">
                  <input
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="用户名"
                    aria-label="新成员用户名"
                  />
                  <select value={role} onChange={(e) => setRole(e.target.value)} aria-label="新成员角色">
                    {ROLE_OPTIONS.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="初始密码（新账号必填）"
                    aria-label="新成员初始密码"
                  />
                  <button type="button" className="btn btn-primary btn-sm" disabled={adding} onClick={add}>
                    {adding ? "添加中…" : "添加成员"}
                  </button>
                </div>
              ) : null}
            </div>
            {error ? <p className="form-error">{error}</p> : null}
            {notice ? <p className="form-notice">{notice}</p> : null}
            {data.members.length === 0 ? (
              <EmptyState title="暂无成员" />
            ) : (
              <div className="member-table">
                <div className="member-row member-head">
                  <span>用户名</span>
                  <span>显示名</span>
                  <span>角色</span>
                  <span>加入时间</span>
                  <span />
                </div>
                {data.members.map((m) => (
                  <div key={m.userId} className="member-row">
                    <span className="member-username">{m.username}</span>
                    <span>{m.displayName}</span>
                    <span>
                      <RoleBadge role={m.role} />
                    </span>
                    <span className="member-time">{formatDateTime(m.createdAt)}</span>
                    <span>
                      {canManage && m.role !== "owner" ? (
                        <>
                          <select
                            value={m.role}
                            onChange={(e) => changeRole(m, e.target.value)}
                            aria-label={`${m.username} 角色`}
                          >
                            {ROLE_OPTIONS.map((r) => (
                              <option key={r} value={r}>
                                {r}
                              </option>
                            ))}
                          </select>
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => remove(m)}>
                            移除
                          </button>
                        </>
                      ) : (
                        <span className="member-owner">owner</span>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="panel">
            <div className="panel-head">
              <div>
                <p className="panel-title">最近活动</p>
                <p className="panel-note">身份审计（登录/成员变更）</p>
              </div>
            </div>
            {audit.length === 0 ? (
              <EmptyState title="暂无身份活动" />
            ) : (
              <div className="activity-list">
                {audit.map((a) => (
                  <div key={a.id} className="activity-row">
                    <span className="activity-time">{formatDateTime(a.createdAt)}</span>
                    <span className="activity-main">
                      <span className="activity-action">{a.action}</span>
                    </span>
                    <span className="audit-actor">{a.actorUsername ?? "system"}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </AppShell>
  );
}
```

- [ ] **Step 6: `app/globals.css` 末尾追加**

```css
/* ===== 身份：登录/注册卡片 ===== */
.auth-shell {
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 24px;
}

.auth-card {
  width: 100%;
  max-width: 380px;
  display: grid;
  gap: 14px;
  padding: 28px;
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: 6px;
}

.auth-title {
  font-size: 20px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.auth-switch {
  color: var(--muted);
  font-size: 13px;
}

.auth-switch a {
  color: var(--signal);
  text-decoration: none;
}

/* ===== 身份：侧栏用户区 / 菜单 ===== */
.sidebar-user {
  padding: 10px 12px;
  border-top: 1px solid var(--line);
}

.user-line {
  display: flex;
  align-items: center;
  gap: 10px;
  cursor: pointer;
  list-style: none;
}

.user-avatar {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: var(--signal);
  opacity: 0.85;
  flex: none;
}

.user-main {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.user-name {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.user-menu {
  position: relative;
}

.user-dropdown {
  position: absolute;
  bottom: calc(100% + 6px);
  left: 0;
  right: 0;
  display: grid;
  padding: 4px;
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: 6px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12);
  z-index: 40;
}

.user-dropdown-item {
  display: block;
  padding: 8px 10px;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  font-size: 13px;
  border-radius: 4px;
  cursor: pointer;
  text-decoration: none;
}

.user-dropdown-item:hover {
  background: rgba(21, 34, 32, 0.05);
}

/* ===== 角色徽标 ===== */
.role-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.6;
}

.role-owner { background: rgba(200, 160, 40, 0.16); color: #8a6d1a; }
.role-admin { background: rgba(220, 120, 40, 0.16); color: #9a5416; }
.role-member { background: rgba(40, 120, 220, 0.14); color: #1a5a9a; }
.role-viewer { background: rgba(120, 120, 120, 0.14); color: var(--muted); }

/* ===== 团队页 ===== */
.team-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 16px;
}

@media (min-width: 900px) {
  .team-grid { grid-template-columns: 2fr 1fr; align-items: start; }
}

.team-add {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}

.team-add input,
.team-add select {
  padding: 5px 8px;
  border: 1px solid var(--line);
  border-radius: 3px;
  background: var(--bg);
}

.member-table {
  display: grid;
  gap: 4px;
}

.member-row {
  display: grid;
  grid-template-columns: 1.2fr 1.2fr 0.9fr 1.2fr 1.4fr;
  gap: 8px;
  align-items: center;
  padding: 8px 4px;
  border-top: 1px solid var(--line);
  font-size: 13px;
}

.member-row.member-head {
  border-top: 0;
  color: var(--muted);
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.member-username { font-weight: 600; }
.member-time { color: var(--muted); }
.member-owner { color: var(--muted); font-size: 11px; }
```

- [ ] **Step 7: 类型检查与构建**

Run: `pnpm typecheck`
Expected: 无错误。

Run: `pnpm build`
Expected: 构建成功。

---

### Task 8: 脚本兼容 + auth-on 冒烟

**Files:**
- Create: `scripts/smoke-auth.ts`

- [ ] **Step 1: 确认 off 模式兼容（不改 smoke-api.ts / ui-check.ts）**

Run（off 模式服务：`pnpm dev --port 3100` 另开终端）：

```sh
BASE_URL=http://127.0.0.1:3100 pnpm exec tsx scripts/smoke-api.ts
BASE_URL=http://127.0.0.1:3100 pnpm exec tsx scripts/ui-check.ts
```

Expected: 与改前完全一致地通过（auth=off 时所有守卫短路，`/api/activity`、`/api/requirements` 等不加登录仍全绿）。两个脚本零改动。

- [ ] **Step 2: 新建 `scripts/smoke-auth.ts`**

```ts
// Auth-on API 冒烟：对 DEVFLOW_AUTH=on 启动的服务跑 注册→me→登出→登录→me→列表→建需求→加成员→越权保护。
// 用法：BASE_URL=http://127.0.0.1:3101 pnpm exec tsx scripts/smoke-auth.ts
const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3101";

let cookie = "";

async function api<T = any>(pathname: string, init?: RequestInit): Promise<{ status: number; data: T }> {
  const res = await fetch(`${BASE}${pathname}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
      ...(init?.headers ?? {}),
    },
    redirect: "manual",
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  return { status: res.status, data: data as T };
}

async function expectStatus(pathname: string, init: RequestInit | undefined, status: number): Promise<any> {
  const res = await api(pathname, init);
  if (res.status !== status) {
    throw new Error(`${init?.method ?? "GET"} ${pathname} → ${res.status}（期望 ${status}）: ${JSON.stringify(res.data)}`);
  }
  return res.data;
}

async function main() {
  await expectStatus("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({ username: "smoke-admin", password: "password123", displayName: "冒烟管理员" }),
  }, 201);

  const me = await expectStatus("/api/auth/me", undefined, 200);
  if (me.user.username !== "smoke-admin" || me.role !== "owner") throw new Error("me 校验失败");

  await expectStatus("/api/auth/logout", { method: "POST" }, 200);
  cookie = "";

  const login = await expectStatus("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username: "smoke-admin", password: "password123" }),
  }, 200);
  if (!login.team) throw new Error("login 未返回团队");

  await expectStatus("/api/auth/me", undefined, 200);

  const teams = await expectStatus("/api/teams", undefined, 200);
  const teamId = teams.team.id;

  const created = await expectStatus("/api/requirements", {
    method: "POST",
    body: JSON.stringify({ title: "auth 冒烟需求", rawInput: "auth 冒烟" }),
  }, 200);

  const add = await expectStatus(`/api/teams/${teamId}/members`, {
    method: "POST",
    body: JSON.stringify({ username: "smoke-member", role: "viewer", password: "password123" }),
  }, 201);

  const members = await expectStatus(`/api/teams/${teamId}/members`, undefined, 200);
  const list = members.members as any[];
  if (list.length !== 2) throw new Error("成员数应为 2");

  // owner 不可降级 / 不可移除
  const owner = list.find((m: any) => m.username === "smoke-admin");
  await expectStatus(`/api/teams/${teamId}/members/${owner.userId}`, {
    method: "PATCH",
    body: JSON.stringify({ role: "member" }),
  }, 409);

  // 错误口令 401
  await expectStatus("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username: "smoke-admin", password: "wrong-pass" }),
  }, 401);

  console.log("\nAuth-on 冒烟通过 ✅");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
```

- [ ] **Step 3: 运行 auth-on 冒烟**

Run（新 db + auth=on 服务）：

```sh
DEVFLOW_DB=./data/devflow-auth-smoke.db WORKSPACE_ROOT=./workspace-auth-smoke DEVFLOW_AUTH=on pnpm dev --port 3101
```

Run（另开终端）：

```sh
BASE_URL=http://127.0.0.1:3101 pnpm exec tsx scripts/smoke-auth.ts
```

Expected: 全部步骤通过，结尾 `Auth-on 冒烟通过 ✅`。

---

### Task 9: 全量验证 + 文档回写

- [ ] **Step 1: 全量测试**

Run: `pnpm test`
Expected: 全部通过（旧 44 条 + 新增身份测试）。

- [ ] **Step 2: 类型检查 + 构建**

Run: `pnpm typecheck`
Expected: 无错误。

Run: `pnpm build`
Expected: 构建成功。

- [ ] **Step 3: 双模式冒烟**

Run（off）：`BASE_URL=http://127.0.0.1:3100 pnpm exec tsx scripts/smoke-api.ts` 与 `scripts/ui-check.ts`
Expected: 通过（无回归）。

Run（on）：`BASE_URL=http://127.0.0.1:3101 pnpm exec tsx scripts/smoke-auth.ts`
Expected: 通过。

- [ ] **Step 4: 文档回写**

- `docs/superpowers/specs/2026-12-10-p2-identity-teams-design.md`：首行 `> 日期：2026-12-10 ｜ 状态：草案（待实现）` 改为 `> 日期：2026-12-10 ｜ 状态：已实现`。
- `docs/2026-12/AI 研发流程控制台 产品化/需求记录.md`：在需求记录中追加 P2 完成记录（身份/会话/团队/RBAC/需求隔离/审计，`DEVFLOW_AUTH` 开关），并补充部署变更清单的「数据库变更」段（五张 identity 表 + `requirements.team_id/owner_user_id` 加列）。遵循 requirement-board / requirement-tracker 技能的多窗口回写纪律。

---

### Task 10: 迁移 / 回滚说明与验收标准

- [ ] **Step 1: 迁移说明**

- **纯增量**：全部 `CREATE TABLE IF NOT EXISTS` + `ALTER TABLE ... ADD COLUMN`（`ensureColumns`），旧库自动补齐，不丢数据。
- **加列**：`requirements.team_id`/`owner_user_id` 可空；auth=off 恒为 NULL；auth=on 且存在用户时启动引导把 `team_id IS NULL` 的旧需求赋给 `default` 团队（`owner_user_id` 保持 NULL 表示 legacy）。
- **默认团队**：`migrateIdentity` 保证 `slug='default'` 团队存在；首个注册用户成为其 owner。
- **会话清理**：启动时 `DELETE FROM sessions WHERE expires_at < now`；登录时清理本人过期行；命中时惰性删除过期行。

- [ ] **Step 2: 回滚 SQL（有损，仅应急）**

```sql
ALTER TABLE requirements DROP COLUMN team_id;
ALTER TABLE requirements DROP COLUMN owner_user_id;
DROP TABLE identity_audit;
DROP TABLE team_members;
DROP TABLE teams;
DROP TABLE sessions;
DROP TABLE users;
```

（SQLite ≥ 3.35 支持 `DROP COLUMN`；执行前先备份 `devflow.db`。回滚后所有身份/权限数据丢失，回到单机单用户行为。）

- [ ] **Step 3: 验收标准（对照设计 §13）**

1. `DEVFLOW_AUTH=off`（默认）：现有单机行为不变，无登录、无 Cookie、无团队过滤；`pnpm test` 与 `smoke-api.ts`/`ui-check.ts` 全绿。
2. `DEVFLOW_AUTH=on`：首位用户可注册并成为 default 团队 owner；旧需求自动归入 default 团队；登录拿到 7 天滑动会话 Cookie；登出删除会话。
3. 会话 Cookie `httpOnly + SameSite=Lax`，https 下 `Secure`；库中只存 SHA-256 token 哈希；口令只存 scrypt PHC。
4. RBAC：viewer 只读、member 可写、admin 可管成员、owner 唯一；所有权限仅服务端强制，越权返回 401/403。
5. 需求按团队隔离：跨团队读写一律 404，本地模式（off）不受影响。
6. 身份事件（登录成败、成员增删改）写 `identity_audit`，不污染 `audit_log`。
7. 迁移纯增量，旧库自动补齐且不丢数据。
8. `pnpm test`、`pnpm typecheck`、`pnpm build` 全绿；两个冒烟脚本在 off 下通过，`smoke-auth.ts` 在 on 下通过。
