// The published adapter decides which tags exist. Only describe registered events here.
const events = {
  SessionStart: ["会话启动或恢复", "按会话绑定载入角色、工作约定和任务背景。未绑定时可提示如何关联角色。"],
  UserPromptSubmit: ["提交新消息", "根据本轮问题检索相关计划、记忆和技能，按需补充到本轮上下文。"],
  PreInvocation: ["开始一轮调用", "用本轮提示检索角色上下文、计划、记忆和技能，作为附加步骤交给 Agent。"],
  PreToolUse: ["工具执行前", "检查跨会话投递是否符合规则，可拒绝违规调用。根据工具输入补充本轮新命中的知识。"],
  PostToolUse: ["工具执行后", "从工具结果中查找相关计划、记忆和技能。只补充本轮新增的命中项，避免重复注入。"],
  AssistantProgress: ["助手回复过程中", "按需向请求方转发进度，不向模型注入内容。"],
  Stop: ["本轮回答结束", "检查计划追问规则。无需追问时，按会话归属保存最终回复，并按配置通知绑定任务的接收方。不会自动把计划标为完成。"],
} as const;

type EventName = keyof typeof events;
const standard: EventName[] = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"];
const phases: Readonly<Partial<Record<string, readonly EventName[]>>> = {
  codex: standard,
  workbuddy: standard,
  antigravity: ["PreInvocation", "PostToolUse", "Stop"],
  dsh: ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "AssistantProgress", "Stop"],
};

const summaries = new Map([
  ["skills", "将 Rabi 技能安装到该端。Agent 可以按任务读取技能中的操作步骤、参考资料和脚本。"],
  ["mcp-apps", "在支持 MCP Apps 的会话里打开工具返回的交互界面，查看结果并继续操作。"],
  ["subagents", "在会话中查看主 Agent 派生的子 Agent，了解子任务的执行情况。"],
  ["ds-bot", "可将自动化规则的投递目标设为指定的 DS Bot，让消息直接进入该 Bot，无需配置主角色会话。"],
  ["agent-preset", "为 DeepSeek Harness 提供可复用的 Agent 配置，创建会话时可选用预设。"],
]);

export function enhancementDetail(type: string, id: string) {
  const keys = id === "hook" ? phases[type] : undefined;
  return {
    summary: keys ? "Rabi 在指定时机补充上下文、检查调用或发送通知。实际执行取决于该端的安装状态和角色设置。"
      : summaries.get(id) ?? "适配器已声明这项能力，尚未提供详细说明。",
    steps: (keys ?? []).map(event => ({ event, title: events[event][0], body: events[event][1] })),
  };
}
