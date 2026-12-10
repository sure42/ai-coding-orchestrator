# P2 第一片：身份 / 会话 / 团队 / RBAC — 设计

> 日期：2026-12-10 ｜ 状态：已实现（2026-12-10）
> 所属需求：[AI 研发流程控制台 产品化](../../2026-12/AI%20研发流程控制台%20产品化/需求记录.md)
> 上一稿：[P1 模块化骨架 + 单机验证 Runner](./2026-12-10-p1-modular-runner-design.md)
> 约束：Next.js 16.3.1（`cookies()` 为 async、params 为 Promise）、TypeScript、`node:sqlite`（`DatabaseSync`）、自托管 SQLite、模块化单体（沿用 P1 边界）。

## 1. 目标 / 非目标

**目标**：在自托管 SQLite 版中补齐产品基础能力的第一片——账号注册/登录/会话、团队与成员、角色权限（RBAC）、需求按团队隔离、身份审计；用 `DEVFLOW_AUTH=off|on` 控制开关，默认 `off` 保持现有单机单用户零登录行为。

**非目标**：Postgres、SSO/OAuth、邮箱邀请、邮件/密码重置、API Token、计费/配额、软删除/回收站、评论通知、服务器纳管（P4 才进入矩阵）、CSRF Token（靠 SameSite 与 JSON+CORS 兜底，见 §14）。

## 2. edition 行为（auth off / on）

`DEVFLOW_AUTH=off|on` 只读环境变量（不落 `config/devflow.json`），由 `lib/modules/identity/config.ts` 的 `getAuthMode(): "off" | "on"` 读取，默认 `off`。进程内缓存一次。

- **off（默认）**：不建真用户、不发会话、不设 Cookie。守卫返回合成本地身份常量 `LOCAL_USER`：`{ id:"local", username:"local", displayName:"本地用户", teamId:"local", role:"owner" }`。所有需求 API 不按团队过滤（维持现状）；`/login`、`/register` 重定向回 `/`；`/team` 显示「本地单机模式，未启用团队」。现有测试与冒烟不改任何断言即可跑通。
- **on**：启用真实账号与会话。守卫从 `devflow_session` Cookie 解析会话，无会话/过期返回 401；权限不足返回 403；需求按 `team_id` 隔离，跨团队返回 404（信息不回泄漏存在性）。

## 3. 数据模型（`lib/modules/identity/schema.ts`）

全部幂等 `CREATE TABLE IF NOT EXISTS`，由 `lib/devflow/db.ts` 的 `migrate()` 调用 `migrateIdentity(db)`；对 `requirements` 的新列走 `ensureColumns`。identity 模块只拥有 `users/sessions/teams/team_members/identity_audit` 五张表，不读 flow 表；`requirements.team_id/owner_user_id` 是 flow 表上加列，由 flow 拥有、identity 只负责加列与迁移赋值。

```sql
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,        -- 3-32 位 [a-zA-Z0-9_-]，转小写存储
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,          -- scrypt PHC 字符串（含参数+盐+哈希，单列）
  status TEXT NOT NULL DEFAULT 'active',-- active|disabled
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,      -- SHA-256(raw token) 的 hex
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
  slug TEXT NOT NULL UNIQUE,            -- 'default' 为引导团队
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS team_members (
  team_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',  -- owner|admin|member|viewer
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
  action TEXT NOT NULL,                 -- 见 §10
  target_type TEXT,
  target_id TEXT,
  detail TEXT,
  ip TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_identity_audit_time ON identity_audit(created_at);
```

`requirements` 加列（沿用 `ensureColumns` 的 `PRAGMA table_info` 模式）：

```ts
ensureColumns(db, "requirements", [
  ["team_id", "TEXT"],        // 可空：auth=off 恒为 NULL
  ["owner_user_id", "TEXT"],  // 可空：旧数据迁移后仍为 NULL（legacy）
]);
```

**默认团队引导**（`bootstrapIdentity(db, authOn)`，幂等）：`migrateIdentity` 时确保存在 `slug='default'` 的团队（缺失则插入 `{name:'默认团队', slug:'default'}`）。仅当 `auth=on` 且存在用户时执行一次迁移：`UPDATE requirements SET team_id=<default_team_id> WHERE team_id IS NULL`。首个注册用户插入 `team_members(role='owner')`。`owner_user_id` 对旧需求保持 NULL。

**TypeScript 映射**：`Requirement` 类型新增可选 `teamId?: string`、`ownerUserId?: string`，`repo.ts` 的 `mapRequirement` 从 `r.team_id`/`r.owner_user_id` 透出；镜像 Markdown 不新增字段（避免旧镜像 diff 噪音）。`owner` 列（现恒为 `"me"`）保留：auth=on 时填 `ownerUserId`，auth=off 时仍 `"me"`，仅作展示，不作为权限依据（权限一律看 `team_members.role`）。

## 4. 认证设计

- **口令哈希**（`lib/modules/identity/password.ts`，`node:crypto`）：`scrypt(password, salt, 64)`，参数 `N=16384, r=8, p=1`，盐 `randomBytes(16)`。输出单列 PHC 字符串 `scrypt$16384$8$1$<saltB64>$<hashB64>`，无独立 salt 列。校验：解析 PHC 取参数+盐，重算后 `timingSafeEqual` 比较；旧库无该格式则直接视为不匹配。空/短口令（<8 位）在 register 侧拒绝，不落库。函数签名：`hashPassword(plain): string`、`verifyPassword(plain, phc): boolean`。
- **会话令牌**：登录成功 `randomBytes(32).toString("base64url")` 作为 raw token 返回浏览器，库里只存 `sha256(raw)`（hex）。Cookie `devflow_session`：`httpOnly`、`SameSite=Lax`、`Secure`（仅当请求协议为 https 时，本地 http 不带）、`Path=/`、`Max-Age=604800`（7 天）。函数签名：`createSession(userId, nowIso): { rawToken, record }`、`hashToken(raw): string`、`serializeCookie(raw): string`（返回 Set-Cookie 头串）、`clearCookie(): string`（`Max-Age=0`）、`parseSessionCookie(store): string | null`（取 `devflow_session` 值）。
- **滑动过期**：`requireUser` 命中会话时，若 `last_seen_at` 距今 >1 天则把 `last_seen_at` 与 `expires_at=now+7d` 回写（每请求至多一次 UPDATE，不每次刷新 Max-Age，避免 Cookie 重设风暴）。过期或 token 不匹配一律 401，并删除该会话行。登录时顺带清理该用户已过期会话；启动时（`bootstrapIdentity`）执行一次 `DELETE FROM sessions WHERE expires_at < now` 兜底。
- **登出**：删除 `sessions` 行（按 token_hash）+ `Set-Cookie` 清空（`Max-Age=0`）。
- **首注册规则**（保持简单，无邀请/管理员路径）：仅当 `SELECT COUNT(*) FROM users` 为 0 时允许注册；否则 `409 REGISTRATION_CLOSED`。首位注册者成为 `default` 团队 owner。后续成员只能由 admin/owner 通过 `/api/teams/[teamId]/members` 手动添加（先注册账号后加入团队的分两段：账号注册由 owner 用 `POST /api/teams/[teamId]/members` 里的 `{ username, role, password }` 一次性创建并拉入，详见 §6）。

## 5. RBAC 矩阵与守卫

| 动作 | viewer | member | admin | owner |
|---|---|---|---|---|
| 读需求 / 读运行 / 读验证 / 读审计 | ✓ | ✓ | ✓ | ✓ |
| 建/改需求、进阶段、卡点签字、产物 | — | ✓ | ✓ | ✓ |
| 运行 Agent（agent-runs） | — | ✓ | ✓ | ✓ |
| 运行验证（verifications） | — | ✓ | ✓ | ✓ |
| 管理验证命令（settings/commands、settings 保存） | — | — | ✓ | ✓ |
| 管理成员（add/update role/remove） | — | — | ✓ | ✓ |
| 变更 owner / 解散团队 / 管理服务器（P4） | — | — | — | ✓ |

规则：

- **仅服务端强制**（Route Handler / Server Component 内判断，前端按钮只做隐藏不视为安全边界）。
- admin 不得提升/降级/移除 owner，不得自降为 viewer 导致团队无 admin（至少保留一名 admin/owner）；owner 唯一。
- 角色解析：`getAuthUser` 从 `sessions JOIN users JOIN team_members`（按 user 的默认团队取一行 `role`）；`status='disabled'` 返回 403；无成员行返回 403（提示加入团队）。

守卫签名（`lib/modules/identity/guards.ts`）：

```ts
type TeamRole = "owner" | "admin" | "member" | "viewer";
interface AuthUser { id: string; username: string; displayName: string; teamId: string; role: TeamRole; }

async function getAuthUser(): Promise<AuthUser | null>;      // 无会话返回 null，不抛
async function requireUser(): Promise<AuthUser>;             // 401 UNAUTHORIZED
async function requireTeam(): Promise<{ teamId: string }>;   // 401 UNAUTHORIZED
async function requireRole(...roles: TeamRole[]): Promise<AuthUser>;  // 401 / 403 FORBIDDEN
async function requireRequirementAccess(requirementId: string): Promise<Requirement>; // 401 / 404 跨团队
```

Cookie 读取方式：Route Handler 与 Server Component 中 `import { cookies } from "next/headers"; const store = await cookies(); const token = store.get("devflow_session")?.value;`（Next 16 `cookies()` 必须 `await`）。`auth=off` 时上述函数短路返回合成本地身份、永不抛 401/403。

## 6. API

沿用 `lib/devflow/http.ts` 的 `readJson` / `errorResponse`，错误码走 `DevflowError(message, status, code)`。返回统一 `{ error, code }`。

**认证**（公开路径，见 §7）：

1. `POST /api/auth/register` — body `{ username, password, displayName? }`。校验：用户名格式、密码 ≥8 位、`REGISTRATION_CLOSED`（已有用户时 409）。成功 201 `{ user: {id, username, displayName} }` 并自动登录（下发 Cookie）+ 写 `user.register` 审计。错误码 `400 USERNAME_TAKEN / INVALID_USERNAME / PASSWORD_TOO_SHORT`、`409 REGISTRATION_CLOSED`。
2. `POST /api/auth/login` — body `{ username, password }`。成功 200 `{ user, team: {id, name, slug}, role }` 并 `Set-Cookie`；写 `auth.login.success`。失败 401 `INVALID_CREDENTIALS`（统一文案，不区分用户不存在/密码错）、403 `USER_DISABLED`；失败写 `auth.login.failure`。
3. `POST /api/auth/logout` — 无 body。200 `{ ok:true }`，删除会话 + 清 Cookie；写 `auth.logout`。
4. `GET /api/auth/me` — 200 `{ authMode:"off"|"on", user, team, role }`（off 时 user 为合成身份）；无会话 401。

**团队/成员**（需 `requireUser`）：

5. `GET /api/teams` — 200 `{ team: {id, name, slug}, role, members: [{userId, username, displayName, role, createdAt}] }`（返回当前用户所在团队）。
6. `GET /api/teams/[teamId]/members` — 需 `requireRole("owner","admin")` 且 `teamId === user.teamId`（否则 404 `TEAM_NOT_FOUND`）。200 `{ members: [...] }`。
7. `POST /api/teams/[teamId]/members` — body `{ username, role, password? }`。目标账号已存在则按 role 拉入；不存在则必须带 `password`，服务端一并创建账号（status=active）再拉入。角色校验：`role ∈ {member,viewer,admin}`（不能直接造 owner）、不能重复添加。201 `{ member }`；错误 `400 BAD_ROLE / PASSWORD_REQUIRED`、`404 TEAM_NOT_FOUND / USER_NOT_FOUND`、`409 MEMBER_EXISTS`。
8. `PATCH /api/teams/[teamId]/members/[userId]` — body `{ role }`。admin 可改 member/viewer/admin；不得改 owner、不得把 owner 降级；须保留至少一名 admin/owner。200 `{ member }`；错误 `400 BAD_ROLE`、`403 FORBIDDEN`、`409 LAST_ADMIN / OWNER_IMMUTABLE`。
9. `DELETE /api/teams/[teamId]/members/[userId]` — 同上权限与保护（不能移除 owner/最后一个 admin）。200 `{ ok:true }`；`409 LAST_ADMIN / OWNER_IMMUTABLE`。

**通用约定**：所有响应经 `errorResponse`，错误体形如 `{ "error": "用户名或密码错误", "code": "INVALID_CREDENTIALS" }`。需要登录的接口在 `auth=on` 无会话时返回 401 `UNAUTHORIZED`、权限不足返回 403 `FORBIDDEN`。登录/注册成功通过 `Set-Cookie` 下发会话，客户端后续 `fetch` 走同源自动携带（无需手写 Authorization 头）。

## 7. 路由 / 页面保护

**采用「每路由守卫」而非 middleware**：Next 16 middleware 默认跑 edge runtime，拿不到 `node:sqlite` 与运行时单例；且 `auth=off` 需要数据库旁路，middleware 做不了。因此：

- **公开路径**：
  - `/login`、`/register`（认证入口页）
  - `/api/auth/*`（注册/登录/登出/me）
  - `/api/health`（健康检查，供验证命令 `health` 探活，不能设防）
  - `/api/events`（SSE，事件总线无敏感数据，保持公开以兼容 off）
  - 静态资源（`_next/*`、字体、favicon）
- **受保护页面**：因 `/login`/`/register` 必须公开，守卫放在各页 Server Component 顶部而非 `app/layout.tsx`（根 layout 只挂字体与全局样式，保持现状）。受保护页（`/`、`/board`、`/templates`、`/settings`、`/team`、`/requirements/[id]`）顶部调用 `requireUser()`；无会话 `redirect("/login")`。`/login`/`/register` 若已有会话 `redirect("/")`。`auth=off` 时 `requireUser()` 直接返回合成身份，页面照常渲染（行为等同现状）。
- **受保护 API**：所有需求/模板/设置/团队 Route Handler 顶部 `requireUser()` 或 `requireRole(...)`；需求类路由额外 `requireRequirementAccess(id)`。`/api/auth/*` 自身不设防。
- **auth-off 旁路**：`getAuthMode()==="off"` 时上述守卫全部短路，不读 Cookie、不查库、不抛错，现有 `pnpm test`、`scripts/smoke-api.ts`、`scripts/ui-check.ts` 无需登录即可全绿。

## 8. 需求归属与团队隔离

需求归团队（`requirements.team_id`）。flow 模块不改读 identity 表——团队判断全部发生在 API 层的 `requireRequirementAccess`（守卫内部 `requireUser()` 后 `repo.getRequirement(id)` 再比对 `team_id`），flow 只多两个可空入参。

**repo/service 改动（高层）**：

- `createRequirement(input)` 增可选 `teamId?`、`ownerUserId?`；写入时 `owner` 列仍填 `ownerUserId ?? "me"`（保持现有镜像兼容）。API `POST /api/requirements` 传 `authUser.teamId / authUser.id`。
- `listRequirements(teamId?)`：`teamId` 非空时 `WHERE team_id = ?`；为空（auth off）保持 `ORDER BY updated_at DESC` 全量。
- `getRequirement(id, teamId?)`：`teamId` 非空且行 `team_id` 不匹配 → `404 REQUIREMENT_NOT_FOUND`（与不存在同码，跨团队不可探测）。
- 其余方法（`getStage/enterStage/checkpoint/createArtifact/agent-runs/verifications` 等）签名不变，靠路由入口的 `requireRequirementAccess` 已完成的团队校验兜底；其内部 `getRequirement(id)` 不再重复带团队。
- `verification` 模块不变：验证命令仍是全局 `project_key='default'`（P1 语义），不按团队隔离——团队隔离只作用于需求本体及其子资源。P4 再决定是否给命令分团队。
- `runtime.ts`：`getRepository()` 建仓后追加 `migrateIdentity`（已在 `migrate()` 内）与 `bootstrapIdentity(db, getAuthMode()==="on")`；`resetRuntime()` 追加 `resetIdentityService()`（若身份服务有单例）。

**Route Handler 接入清单（高层）**：`app/api/requirements/route.ts`（GET 传 teamId、POST 传 teamId+ownerUserId）、`app/api/requirements/[id]/route.ts` 及其下所有子路由（`stages/*`、`artifacts/*`、`agent-runs/*`、`verifications/*`、`graph*`、`export`、`changeset`、`prompt`）顶部加 `requireUser()` + `requireRequirementAccess(id)`；`app/api/templates*`、`app/api/settings*` 加 `requireUser()`（settings 保存类再加 `requireRole("admin","owner")`）；`app/api/activity` 加 `requireUser()`。`app/api/health`、`app/api/events`、`app/api/auth/*` 保持公开。

**组装（composition root）**：`lib/modules/identity/service.ts` 导出 `getIdentityService()` 进程内单例（仿 `getVerificationService`），内部 `new SqliteIdentityStore((await getRepository()).database)`，键随 `DEVFLOW_DB|WORKSPACE_ROOT` 失效重建；`resetIdentityService()` 由 `resetRuntime()` 先于 `repo.close()` 调用，避免残留已关闭连接的陈旧单例。守卫不依赖单例生命周期，直接 `await getIdentityService()`。

## 9. UI（复用现有设计语言）

- **`/login`**：居中卡片（复用 `panel` / `field` / `btn` / `form-error` / `Spinner` 样式），用户名+密码，登录成功后 `router.push("/")`；底部链接到 `/register`（仅 `auth=on` 且用户数为 0 时显示，由 `/api/auth/me` 的 `authMode` 驱动，否则隐藏）。页面不套 `AppShell` 侧栏（独立简洁卡片，居中于视口），避免与需登录的侧栏依赖纠缠。
- **`/register`**：首注册页（仅首次可到达），用户名/显示名/密码/确认密码，成功后自动登录进 `/`。
- **AppShell 用户菜单**：`sidebar-foot` 上方新增用户区，展示 `displayName` + 角色徽标（owner/admin/member/viewer，复用 `status-dot`/徽标样式）；点击下拉「团队成员」「退出登录」（off 模式只显示「本地用户」，无菜单）。
- **`/team` 成员页**：`PageHeader` + 成员表（用户名/显示名/角色徽标/加入时间），admin/owner 可「新增成员」（用户名+角色+可选初始密码）、改角色（下拉）、移除；只读成员仅查看。owner 行不可改/不可删（置灰）。
- **角色徽标**：`viewer` 灰、`member` 蓝、`admin` 橙、`owner` 金，统一小组件 `RoleBadge`（放 `app/components/ui.tsx`）。

## 10. 审计

写 `identity_audit`（identity 拥有，不占用 `audit_log` 的 requirement 外键）。动作枚举：`user.register`、`auth.login.success`、`auth.login.failure`、`auth.logout`、`team.member.add`、`team.member.role`、`team.member.remove`、`team.created`、`requirements.migrate_team`。记录 `actor_user_id/actor_username`、目标类型与 id、`ip`（取 `x-forwarded-for` 首段或直连地址）、`created_at`。登录失败含尝试的用户名（`detail`），不落密码。近期审计可在 `/team` 页以「最近活动」列表展示（限 admin/owner）。

## 11. 测试（扩展 `scripts/test-devflow.ts`，`pnpm test`）

- `身份：scrypt 哈希可验证且同口令两次盐不同`（hash/verify 往返 + PHC 参数解析）
- `身份：timingSafeEqual 拒绝错误口令`
- `会话：过期会话被拒绝`（插入 expires_at 过去的会话 → `getAuthUser` null）
- `会话：7 天滑动过期刷新 expires_at`（last_seen_at 距今 >1 天时回写）
- `会话：token 只存 SHA-256 哈希，原始令牌不可逆`
- `引导：首个注册用户成为 default 团队 owner`
- `引导：auth=on 时旧需求（team_id NULL）迁移到 default 团队`
- `RBAC：viewer 只读、member 可写、admin 可管成员`（requireRole 允许/拒绝矩阵断言）
- `RBAC：admin 不能改 owner / 不能移除最后一个 admin`（409）
- `RBAC：跨团队需求读/写返回 404`（两个团队，A 读 B 的需求 → REQUIREMENT_NOT_FOUND）
- `auth-off：合成本地身份、无需登录、需求不过滤`
- `成员：POST/PATCH/DELETE 成员接口的角色与 LAST_ADMIN/OWNER_IMMUTABLE 保护`
- `迁移：旧库自动加 requirements.team_id/owner_user_id 列`（仿 run-io 旧库测试）
- `注册：已有用户时 REGISTRATION_CLOSED`

API 冒烟（`scripts/smoke-api.ts`）：`DEVFLOW_AUTH=on` 下 register→me→logout→login→me 全流程；`DEVFLOW_AUTH=off` 下现有 8 项冒烟不加登录仍全绿。UI 冒烟（`scripts/ui-check.ts`）：off 模式无回归；on 模式 `/login` 登录后进 `/`、`/team` 列表可读。

命令：`pnpm test`（`node --test` via `tsx --test scripts/test-devflow.ts`）、`pnpm typecheck`（`tsc --noEmit`）、`pnpm build`（`next build`）、`pnpm exec tsx scripts/smoke-api.ts`、`pnpm exec tsx scripts/ui-check.ts`。验证门禁：前三者全绿 + 两个冒烟在 `off` 与 `on` 两种 `DEVFLOW_AUTH` 下均通过。

## 12. 实施拆分（每步应用可运行）

1. **schema + 迁移**：`lib/modules/identity/schema.ts`（五表 DDL + `migrateIdentity` + `ensureColumns` 加列 + `bootstrapIdentity`），接线 `db.ts migrate()`；旧库迁移测试。
2. **口令与令牌**：`password.ts`（scrypt/verify）、`session.ts`（token 生成/hash、Cookie 序列化/解析）、`config.ts`（`getAuthMode`）。
3. **存储与服务**：`store.ts`（`SqliteIdentityStore`：users/sessions/teams/members/audit）、`service.ts`（register/login/logout/me/bootstrap/成员增删改）。
4. **守卫**：`guards.ts`（`getAuthUser/requireUser/requireTeam/requireRole/requireRequirementAccess` + off 旁路）。
5. **API**：`/api/auth/*`、`/api/teams`、`/api/teams/[teamId]/members[/userId]`。
6. **需求隔离**：`repo.createRequirement/listRequirements/getRequirement` 增可选参；所有需求 Route Handler 顶部接入 `requireUser`/`requireRequirementAccess`。
7. **UI**：`/login`、`/register`、`/team`、AppShell 用户菜单 + `RoleBadge`。
8. **测试与审计**：补齐 §11 全部测试与冒烟，跑 `pnpm test / typecheck / build`。

## 13. 验收标准

1. `DEVFLOW_AUTH=off`（默认）：现有单机行为不变，无登录、无 Cookie、无团队过滤；`pnpm test` 与两个冒烟脚本全绿。
2. `DEVFLOW_AUTH=on`：首位用户可注册并成为 default 团队 owner；旧需求自动归入 default 团队；登录拿到 7 天滑动会话 Cookie；登出删除会话。
3. 会话 Cookie `httpOnly + SameSite=Lax`，https 下 `Secure`；库中只存 SHA-256 token 哈希；口令只存 scrypt PHC。
4. RBAC：viewer 只读、member 可写、admin 可管成员、owner 唯一；所有权限仅服务端强制，越权返回 401/403。
5. 需求按团队隔离：跨团队读写一律 404，本地模式（off）用 default 语义不受影响。
6. 身份事件（登录成败、成员增删改）写 `identity_audit`，不污染 `audit_log`。
7. 迁移纯增量（`CREATE TABLE IF NOT EXISTS` + `ensureColumns`），旧库自动补齐且不丢数据。
8. `pnpm test`、`pnpm typecheck`、`pnpm build` 全绿；`scripts/smoke-api.ts`、`scripts/ui-check.ts` 在两种 auth 模式下均通过。

## 14. 风险 / 限制

- **Cookie 安全**：无 CSRF Token。缓解：`SameSite=Lax` 阻断跨站 POST 携带 Cookie；且所有写接口是 JSON POST/PATCH/DELETE，跨域请求会触发 CORS preflight 而被拒；本产品自托管、不暴露公网为默认边界。若日后开放公网，需补 CSRF 或改用 `Authorization` 头。
- **本地单机边界**：身份与权限是应用级约束，不是 OS 隔离；受信本机用户可读写 SQLite 文件直接绕过（与 P1 非沙箱声明一致）。
- **口令重置缺失**：忘记口令需手动清库或重建，属非目标；不提供邮箱/SSO 找回。
- **scrypt 成本**：N=16384 在 Node 上单次约 50-100ms，登录为低频操作可接受；不做 bcrypt/argon2 依赖。
- **会话表增长**：过期会话不立即清理（懒删除 + 登录时清理本人过期行）；可加启动清理 `DELETE FROM sessions WHERE expires_at < now`。
- **`DEVFLOW_AUTH` 仅环境变量**：切换需重启；不进 settings 页，避免运行时关库与权限漂移。
- **验证命令全局共享**：P2 不按团队隔离命令（沿用 `project_key='default'`），多团队共用一个白名单，P4 再议。
