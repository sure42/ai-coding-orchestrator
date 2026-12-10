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
