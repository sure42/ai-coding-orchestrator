// Auth-on API 冒烟：对 DEVFLOW_AUTH=on 启动的服务跑 注册→me→登出→登录→建需求→加成员→角色不变量→401。
// 用法：BASE_URL=http://127.0.0.1:3101 pnpm exec tsx scripts/smoke-auth.ts
// 注意：注册仅在用户数为 0 时开放（REGISTRATION_CLOSED），请用全新的临时 DB 启动服务；
//       用户名带随机后缀，配合临时 DB 即可安全重复运行。

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3101";

// 随机后缀：让多次运行之间用户名不冲突。
const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const adminUsername = `smoke_${suffix}`;
const memberUsername = `smokem_${suffix}`;
const password = "password123";

let cookie = "";

async function api<T = any>(
  pathname: string,
  init?: RequestInit,
): Promise<{ status: number; data: T }> {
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

async function expectStatus(
  pathname: string,
  init: RequestInit | undefined,
  status: number,
): Promise<any> {
  const res = await api(pathname, init);
  if (res.status !== status) {
    throw new Error(
      `${init?.method ?? "GET"} ${pathname} → ${res.status}（期望 ${status}）: ${JSON.stringify(res.data)}`,
    );
  }
  return res.data;
}

async function main() {
  // 前置：确认 auth=on 且注册开放（否则给出可操作报错，而非 409）
  const status = await expectStatus("/api/auth/status", undefined, 200);
  if (status.authMode !== "on") {
    throw new Error(`DEVFLOW_AUTH 未开启（authMode=${status.authMode}），请用 DEVFLOW_AUTH=on 启动服务`);
  }
  if (!status.registrationOpen) {
    throw new Error("注册已关闭（库中已有用户）。请用全新的临时 DB 启动服务以便重复运行冒烟。");
  }

  await expectStatus(
    "/api/auth/register",
    {
      method: "POST",
      body: JSON.stringify({ username: adminUsername, password, displayName: "冒烟管理员" }),
    },
    201,
  );
  console.log(`✓ 注册 ${adminUsername}（首注册，201）`);

  const me = await expectStatus("/api/auth/me", undefined, 200);
  if (me.user.username !== adminUsername || me.role !== "owner") {
    throw new Error(`me 校验失败：注册者应为 owner，实际 ${me.user.username}/${me.role}`);
  }
  console.log(`✓ me：${me.user.username} / ${me.role}`);

  await expectStatus("/api/auth/logout", { method: "POST" }, 200);
  cookie = "";
  console.log("✓ 登出（清 Cookie）");

  const login = await expectStatus(
    "/api/auth/login",
    { method: "POST", body: JSON.stringify({ username: adminUsername, password }) },
    200,
  );
  if (!login.team) throw new Error("login 未返回团队");
  console.log(`✓ 登录 ${login.user.username} → 团队 ${login.team.slug}`);

  await expectStatus("/api/auth/me", undefined, 200);

  const teams = await expectStatus("/api/teams", undefined, 200);
  const teamId = teams.team.id;

  const created = await expectStatus(
    "/api/requirements",
    {
      method: "POST",
      body: JSON.stringify({ title: "auth 冒烟需求", rawInput: "auth 冒烟" }),
    },
    200,
  );
  console.log(`✓ 创建需求：${created.requirement.id}`);

  await expectStatus(
    `/api/teams/${teamId}/members`,
    {
      method: "POST",
      body: JSON.stringify({ username: memberUsername, role: "viewer", password }),
    },
    201,
  );
  console.log(`✓ 添加成员 ${memberUsername}（viewer）`);

  const members = await expectStatus(`/api/teams/${teamId}/members`, undefined, 200);
  const list = members.members as any[];
  const admin = list.find((m: any) => m.username === adminUsername);
  const member = list.find((m: any) => m.username === memberUsername);
  if (!admin || admin.role !== "owner") throw new Error("成员列表缺少 owner 或角色不符");
  if (!member || member.role !== "viewer") throw new Error("新成员未出现或角色非 viewer");
  if (list.length !== 2) throw new Error(`成员数应为 2，实际 ${list.length}`);
  console.log(`✓ 成员列表：owner + viewer 共 ${list.length} 人`);

  // owner 不可降级（角色不变量）
  await expectStatus(
    `/api/teams/${teamId}/members/${admin.userId}`,
    { method: "PATCH", body: JSON.stringify({ role: "member" }) },
    409,
  );
  console.log("✓ owner 不可降级（409）");

  // 错误口令 401
  await expectStatus(
    "/api/auth/login",
    { method: "POST", body: JSON.stringify({ username: adminUsername, password: "wrong-pass" }) },
    401,
  );
  console.log("✓ 错误口令登录（401）");

  // API Token：创建 → Bearer 访问 me → 撤销 → 401
  const createdToken = await expectStatus(
    "/api/tokens",
    { method: "POST", body: JSON.stringify({ name: "冒烟 token" }) },
    201,
  );
  if (!createdToken.token || !String(createdToken.token).startsWith("dvf_")) {
    throw new Error(`创建 Token 未返回 raw token：${JSON.stringify(createdToken)}`);
  }
  console.log(`✓ 创建 API Token（prefix ${createdToken.tokenInfo.prefix}）`);

  const bearerMe = await expectStatus(
    "/api/auth/me",
    { headers: { Authorization: `Bearer ${createdToken.token}` } },
    200,
  );
  if (bearerMe.user.username !== adminUsername) {
    throw new Error(`Bearer 身份解析错误：${JSON.stringify(bearerMe)}`);
  }
  console.log("✓ Bearer 访问 /api/auth/me 解析身份");

  await expectStatus(`/api/tokens/${createdToken.tokenInfo.id}`, { method: "DELETE" }, 200);
  console.log("✓ 撤销 API Token");

  await expectStatus(
    "/api/auth/me",
    { headers: { Authorization: `Bearer ${createdToken.token}` } },
    401,
  );
  console.log("✓ 已撤销 Token 访问 me（401）");

  console.log("\nAuth-on 冒烟通过 ✅");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
