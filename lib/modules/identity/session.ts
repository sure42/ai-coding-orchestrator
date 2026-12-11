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

// ===== API Token =====
// 格式：dvf_ + 32 随机字节 base64url；库里只存 SHA-256(raw) hex，raw 仅在创建时返回一次。
export const API_TOKEN_PREFIX = "dvf_";

export function generateApiToken(): { rawToken: string; tokenHash: string; prefix: string } {
  const rawToken = `${API_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  return {
    rawToken,
    tokenHash: hashApiToken(rawToken),
    prefix: rawToken.slice(0, 12),
  };
}

export function hashApiToken(raw: string): string {
  return hashToken(raw);
}
