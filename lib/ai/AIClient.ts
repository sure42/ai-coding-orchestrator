// lib/ai/AIClient.ts
// AI 调用抽象层：管理者和角色通过此接口调 AI，不直接依赖具体实现。
// 迁移关键：换 provider / 换 SDK 只改这一层。

export interface AIMessage {
  role: "user" | "assistant";
  content: string;
}

// 流式事件：assistant=文本增量；result=完整结果；error=失败
export type AIEvent =
  | { type: "assistant"; content: string }
  | { type: "result"; content: string }
  | { type: "error"; message: string }
  | { type: "raw"; payload: unknown };

export interface SendOptions {
  /** true = 恢复已有会话（--resume），false = 新建会话（--session-id）。默认 false */
  resume?: boolean;
  /** 绑定的业务代码库目录（--add-dir），实现/验收/Review 角色读代码用 */
  addDir?: string;
  /** 子进程工作目录（默认继承当前进程） */
  cwd?: string;
  /** 禁止的工具/命令模式（透传 --disallowedTools，best-effort denylist） */
  disallowedTools?: string[];
  /** Claude Code 可执行文件；缺省读 CC_BIN 环境变量 */
  bin?: string;
  /** 中止信号；触发时杀掉子进程 */
  signal?: AbortSignal;
  /**
   * 权限模式：
   * read = 只读（验收/Review，--allowedTools Read Glob Grep）
   * write = 可改代码 + 跑验证（实现角色，--permission-mode acceptEdits）
   */
  permission?: "none" | "read" | "write";
}

export interface AIClient {
  /**
   * 发送消息并流式返回事件。
   * @param sessionId 会话 ID（UUID），同一角色用同一 ID 保持上下文
   * @param systemPrompt 角色系统提示词（内置）
   * @param messages 输入消息（角色是独立会话，通常只传最新一条用户消息，历史由 CC 会话自持）
   * @param opts.resume true 用 --resume 恢复会话；false 用 --session-id 新建（同一 ID 不可重复建）
   */
  send(
    sessionId: string,
    systemPrompt: string,
    messages: AIMessage[],
    opts?: SendOptions,
  ): AsyncGenerator<AIEvent>;
}
