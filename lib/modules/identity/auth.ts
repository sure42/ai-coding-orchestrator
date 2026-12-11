// lib/modules/identity/auth.ts
// 守卫 + 身份服务。守卫是纯函数（可注入 store 以在 node:test 中测试）；
// getAuthUser/require* 经 next/headers cookies()（Next 16 async）读 devflow_session。
import { cookies, headers } from "next/headers";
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
  generateApiToken,
  hashApiToken,
} from "./session";
import { ApiTokenRecord, MemberRecord, SqliteIdentityStore, TeamRecord } from "./store";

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

/** 固定假口令 PHC：用户名不存在时也跑一次 scrypt，避免计时侧信道暴露用户是否存在。 */
const DUMMY_PASSWORD_PHC =
  "scrypt$16384$8$1$4Hy6DQ8Sk9Rpgog3cH9Rzw==$1G5FkvE6MVbstdD3RVRBhAUuwoU0FPnvxg2qNFIksi/8NNpFRlG0KNou8xJ3RUxCGlJYPepiXiPpRGGJUHdBAg==";

export function assertRole(user: AuthUser, roles: TeamRole[]): void {
  if (!roles.includes(user.role)) {
    throw new DevflowError("权限不足", 403, "FORBIDDEN");
  }
}

// Task 6 才会给 Requirement 增 teamId 列；此处用可选交集类型，避免跨任务改动 types.ts。
export function assertRequirementAccess(user: AuthUser, requirement: Requirement & { teamId?: string }): void {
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

/** 读 Authorization: Bearer <token>；无 Bearer 头返回 null。 */
async function readBearerToken(): Promise<string | null> {
  const h = await headers();
  const authorization = h.get("authorization");
  if (!authorization) return null;
  const m = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  return m ? m[1].trim() : null;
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

/** on 模式：按 API Token 解析身份；撤销/过期/未知 → null（401）；disabled/无成员行 → 403。回写 last_used_at。 */
export async function resolveUserFromApiToken(store: SqliteIdentityStore, rawToken: string): Promise<AuthUser | null> {
  const token = store.findActiveTokenByHash(hashApiToken(rawToken));
  if (!token) return null;
  const user = store.getUserById(token.userId);
  if (!user) return null;
  if (user.status === "disabled") {
    throw new DevflowError("账号已停用", 403, "USER_DISABLED");
  }
  const member = store.getUserMembership(user.id);
  if (!member) {
    throw new DevflowError("尚未加入任何团队", 403, "NOT_IN_TEAM");
  }
  // 节流：last_used_at 仅在缺失或超过 60 秒时回写，避免每次请求都写库。
  if (!token.lastUsedAt || Date.now() - new Date(token.lastUsedAt).getTime() > 60_000) {
    store.touchToken(token.id);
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
  const bearer = await readBearerToken();
  if (bearer !== null) {
    // Authorization 头存在时以 Bearer 为准；非法/撤销/过期一律 401，不回落 Cookie。
    return resolveUserFromApiToken(await getStore(), bearer);
  }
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
    verifyPassword(input.password ?? "", DUMMY_PASSWORD_PHC); // 计时均衡：无此用户也跑 scrypt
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
  const member = s.getUserMembership(user.id);
  if (!member) throw new DevflowError("用户不在任何团队中", 403, "NOT_IN_TEAM");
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

/** 移除成员核心逻辑（可注入 actor/store 测试）：除成员行外，一并删除会话并撤销 API Token，
 *  避免成员被重新加入后旧会话/旧 Token 死而复生。 */
export async function removeMemberAs(
  actor: AuthUser,
  teamId: string,
  userId: string,
  store?: SqliteIdentityStore,
): Promise<{ ok: true }> {
  if (actor.role !== "admin" && actor.role !== "owner") throw new DevflowError("权限不足", 403, "FORBIDDEN");
  if (teamId !== actor.teamId) throw new DevflowError("团队不存在", 404, "TEAM_NOT_FOUND");
  const s = store ?? (await getStore());
  if (!s.getTeamById(teamId)) throw new DevflowError("团队不存在", 404, "TEAM_NOT_FOUND");
  const target = s.getMembership(teamId, userId);
  if (!target) throw new DevflowError("成员不存在", 404, "USER_NOT_FOUND");
  assertMemberRemoval(actor, target, s.countAdmins(teamId));
  s.removeMember(teamId, userId);
  s.deleteSessionsForUser(userId);
  s.revokeAllTokensForUser(userId);
  s.audit({ actorUserId: actor.id, actorUsername: actor.username, action: "team.member.remove", targetType: "user", targetId: userId });
  return { ok: true };
}

export async function removeMember(teamId: string, userId: string): Promise<{ ok: true }> {
  const { store: s, user: actor } = await requireTeamAdmin(teamId);
  return removeMemberAs(actor, teamId, userId, s);
}

export async function listRecentAudit(limit = 30): Promise<{ audit: import("./store").AuditRecord[] }> {
  await requireRole("owner", "admin");
  return { audit: (await getStore()).listAudit(limit) };
}

// ===== API Token 服务 =====

export interface ApiTokenView {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}

function tokenView(t: ApiTokenRecord): ApiTokenView {
  return {
    id: t.id,
    name: t.name,
    prefix: t.prefix,
    createdAt: t.createdAt,
    lastUsedAt: t.lastUsedAt,
    expiresAt: t.expiresAt,
    revokedAt: t.revokedAt,
  };
}

function assertAuthOn(): void {
  if (getAuthMode() === "off") throw new DevflowError("身份认证未启用", 409, "AUTH_DISABLED");
}

export async function createApiToken(
  user: AuthUser,
  input: { name?: string; expiresInDays?: number },
  store?: SqliteIdentityStore,
): Promise<{ rawToken: string; tokenInfo: ApiTokenView }> {
  assertAuthOn();
  const s = store ?? (await getStore());
  const name = (input.name ?? "").trim();
  if (!name || name.length > 80) throw new DevflowError("名称需 1-80 字符", 400, "INVALID_TOKEN_NAME");
  let expiresAt: string | null = null;
  if (input.expiresInDays !== undefined && input.expiresInDays !== null) {
    const days = input.expiresInDays;
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      throw new DevflowError("有效期需为 1-365 的整数天数", 400, "INVALID_TOKEN_EXPIRES");
    }
    expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
  }
  const { rawToken, tokenHash, prefix } = generateApiToken();
  const record = s.createToken({ userId: user.id, teamId: user.teamId, name, tokenHash, prefix, expiresAt });
  s.audit({ actorUserId: user.id, actorUsername: user.username, action: "api_token.create", targetType: "api_token", targetId: record.id, detail: name });
  return { rawToken, tokenInfo: tokenView(record) };
}

export async function listApiTokens(user: AuthUser, store?: SqliteIdentityStore): Promise<ApiTokenView[]> {
  assertAuthOn();
  const s = store ?? (await getStore());
  return s.listTokens(user.id).map(tokenView);
}

export async function revokeApiToken(user: AuthUser, tokenId: string, store?: SqliteIdentityStore): Promise<{ ok: true }> {
  assertAuthOn();
  const s = store ?? (await getStore());
  const owned = s.listTokens(user.id).find((t) => t.id === tokenId);
  if (!owned) throw new DevflowError("Token 不存在", 404, "TOKEN_NOT_FOUND");
  s.revokeToken(user.id, tokenId);
  s.audit({ actorUserId: user.id, actorUsername: user.username, action: "api_token.revoke", targetType: "api_token", targetId: tokenId, detail: owned.name });
  return { ok: true };
}

// ===== 管理员重置密码 =====

export async function resetMemberPassword(
  actor: AuthUser,
  teamId: string,
  userId: string,
  input: { password?: string },
  store?: SqliteIdentityStore,
): Promise<{ ok: true }> {
  assertAuthOn();
  if (actor.role !== "admin" && actor.role !== "owner") throw new DevflowError("权限不足", 403, "FORBIDDEN");
  if (teamId !== actor.teamId) throw new DevflowError("团队不存在", 404, "TEAM_NOT_FOUND");
  const s = store ?? (await getStore());
  const target = s.getMembership(teamId, userId);
  if (!target) throw new DevflowError("成员不存在", 404, "USER_NOT_FOUND");
  if (actor.role === "admin") {
    if (target.role === "owner") throw new DevflowError("admin 不可重置 owner 的密码", 409, "OWNER_IMMUTABLE");
    if (target.role === "admin") throw new DevflowError("admin 不可重置 admin 的密码", 409, "ADMIN_IMMUTABLE");
  } else if (target.userId === actor.id) {
    throw new DevflowError("owner 不可重置自己的密码", 409, "OWNER_IMMUTABLE");
  }
  const password = input.password ?? "";
  if (password.length < 8) throw new DevflowError("密码至少 8 位", 400, "PASSWORD_TOO_SHORT");
  s.updateUserPassword(userId, hashPassword(password));
  s.deleteSessionsForUser(userId);
  s.revokeAllTokensForUser(userId);
  s.audit({ actorUserId: actor.id, actorUsername: actor.username, action: "member.password_reset", targetType: "user", targetId: userId });
  return { ok: true };
}

export { serializeCookie, clearCookie };
