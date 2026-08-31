// 验证实现角色（permission=write + addDir）在 headless 下能否：读目录 → 写代码 → 跑验证
import * as fs from "node:fs";
import * as path from "node:path";
import { ClaudeCodeClient } from "../lib/ai/claudeCodeClient";

const dir = path.join(process.env.TEMP ?? "C:\\Temp", "cc-perm-test");
fs.mkdirSync(dir, { recursive: true });

const SYSTEM = `你是测试助手，验证权限能力。操作目录：${dir}
1. 用 Read 看看该目录里有什么（若为空没关系）
2. 用 Write 在该目录新建 add.js：内容为 function add(a,b){return a+b;} module.exports={add};
3. 用 Bash 运行：node -e "const {add}=require('${dir.replace(/\\/g, "\\\\")}/add.js'); console.log('result='+add(1,2)); if(add(1,2)!==3) process.exit(1)"
4. 用 Read 读 add.js 确认内容
分步报告每步是否成功；全部完成后再总结。`;

async function main() {
  console.log("验证目录:", dir);
  const client = new ClaudeCodeClient();
  const sid = crypto.randomUUID();

  for await (const ev of client.send(
    sid,
    SYSTEM,
    [{ role: "user", content: "开始执行验证任务" }],
    { addDir: dir, permission: "write" },
  )) {
    if (ev.type === "assistant") process.stdout.write(ev.content);
    else if (ev.type === "result") console.log("\n[result] 完成");
    else if (ev.type === "error") console.error("\n[err]", ev.message);
  }

  // 检查 add.js 是否真的写出来了
  const p = path.join(dir, "add.js");
  console.log("\n--- 落盘检查 ---");
  console.log(fs.existsSync(p) ? `add.js 已创建:\n${fs.readFileSync(p, "utf8")}` : "add.js 未创建");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
