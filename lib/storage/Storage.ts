// lib/storage/Storage.ts
// 桩与对话记录的读写抽象层。换数据库/对象存储只换实现。

export interface RequirementMeta {
  id: string; // 需求 ID（UUID）
  title: string; // 一句话需求标题
  dir: string; // 需求目录绝对路径
  repoDir?: string; // 绑定的业务代码库路径（用户可配置、可随时修改）
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessage {
  role: "user" | "manager" | "product" | string; // 发言者
  content: string;
  createdAt: string;
  /** 总览时间线展示用的提炼版（角色输出，对话化、只留重点）；无则回退 content */
  overview?: string;
}

export interface Storage {
  /** 新建需求（建好目录），返回元信息 */
  createRequirement(title: string): Promise<RequirementMeta>;
  /** 列出所有需求（侧边栏），按创建时间倒序 */
  listRequirements(): Promise<RequirementMeta[]>;
  /** 按 ID 取需求元信息 */
  getRequirement(id: string): Promise<RequirementMeta | null>;
  /** 更新需求元信息（如绑定/改绑代码库目录 repoDir） */
  updateRequirement(
    id: string,
    patch: Partial<RequirementMeta>,
  ): Promise<RequirementMeta | null>;
  /** 写一份桩文档（需求记录.md / 部署变更清单.md），返回绝对路径 */
  writeDoc(id: string, docName: string, content: string): Promise<string>;
  /** 读一份桩文档 */
  readDoc(id: string, docName: string): Promise<string | null>;
  /** 追加一条对话消息（总览时间线） */
  appendMessage(id: string, msg: ChatMessage): Promise<void>;
  /** 取某需求全部消息 */
  getMessages(id: string): Promise<ChatMessage[]>;
  /** 列出全局已添加的代码库目录 */
  listCodebases(): Promise<string[]>;
  /** 添加一个代码库目录（返回最新列表） */
  addCodebase(path: string): Promise<string[]>;
  /** 移除一个代码库目录（返回最新列表） */
  removeCodebase(path: string): Promise<string[]>;
}
