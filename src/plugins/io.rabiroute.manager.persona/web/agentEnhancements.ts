// The published adapter decides which tags exist. Only describe registered events here.
const events = {
  SessionStart: { title: "会话启动或恢复", basis: "用会话 ID 查找绑定的角色。此时没有新问题，不做关键词检索。", body: "角色 ID、角色指令摘要、计划与记忆的查询入口。常规模式还带成长规则和技能摘要，精简模式给出文件路径。未绑定时只提示如何查询 Agent 会话。" },
  UserPromptSubmit: { title: "提交新消息", basis: "将本轮消息与当前角色的计划、记忆和技能的 ID、标题、关键词匹配。进行中的计划和活跃的近期记忆优先。", body: "列出命中条目和阅读全文的 GET 路径。常规模式还列出可用技能、当前计划和近期记忆。重新绑定、主动刷新或角色资料变化时，补发角色指令。" },
  PreInvocation: { title: "开始一轮调用", basis: "先读本轮 prompt。为空时，从会话记录末尾取最近的用户输入或系统消息，再按角色知识的 ID、标题和关键词匹配。", body: "合并会话入口和提问两个步骤。首次载入或资料变化时附上角色指令，再列出命中的计划、记忆、技能和读取路径。" },
  PreToolUse: { title: "工具执行前", basis: "把工具名和输入参数中的路径、搜索词等与角色知识的 ID、标题和关键词比对。工具输入最多取 12,000 个字符。", body: "追加本轮首次命中的计划、记忆或技能及读取路径。没有新命中时通常不追加。若 Manager 明确拒绝调用，宿主会收到拒绝原因。" },
  PostToolUse: { title: "工具执行后", basis: "在工具名和输入之外，再用工具结果中的文件名、错误信息等匹配同一批知识。结果最多取 18,000 个字符。", body: "只补充新命中项和读取路径。有轮次 ID 时，同一轮里类型、ID 和修订时间相同的条目只提示一次。不会把工具输出全文再发给模型。" },
  AssistantProgress: { title: "助手回复过程中", basis: "读取未中断的助手过程文本，按触发设备、项目、绑定计划和会话筛选投递规则。", body: "只向匹配规则指定的目标发送过程文本，不向模型注入。开启排除心跳任务后，等本轮结束确认再投递。" },
  Stop: { title: "本轮回答结束", basis: "用会话、设备和轮次核对绑定计划、计划状态、待回复请求及本轮文件改动。", body: "命中追问或待回复检查时，把提示词交回当前会话继续处理。正常结束时按归属记录最终回复，按规则通知接收方。文件变更可触发检查计划的提醒，不会自动改计划。" },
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

function automationSections(type: string) {
  const delivery = type === "codex" ? "可选择任务完成或任务过程文本。Codex 的过程文本仅限本机，由会话记录提供，不属于「触发与注入」中的五个命令事件。"
    : type === "dsh" ? "可选择任务完成或任务过程文本。过程文本由 DSH 的 AssistantProgress 事件提供。"
    : "此端只能选择任务完成事件，不提供过程文本投递。";
  return [
    { title: "支持在界面新增规则", lines: ["先在 Agent 端安装 Hook，再到角色的「自动化 → Agent Hook」选中该端。「触发与上下文」控制会话上下文、工具调用时刷新和计划任务完成通知。"] },
    { title: "事件投递", lines: [delivery, "在「新增 Agent 规则」里限定设备、项目、计划绑定或会话。命中后向所选消息端发送正文或前 500 字的摘录，可选择是否附带文件。"] },
    { title: "TTS 播报", lines: ["把匹配事件的回复交给语音服务朗读。播报和消息投递都不会给模型追加指令。"] },
    { title: "自动追问", lines: [
      "选择触发设备、计划状态并填写提示词。会话只绑定一个可推进的未归档计划时，按顺序采用首条匹配规则，让 Agent 在本轮继续。相同轮次、计划进展与规则未变或仍在冷却期时跳过。",
      "例如，选择一个可继续执行的计划状态，填写「继续下一步并运行验收测试」。再次命中时会把这句话交给 Agent。冷却结束不会定时唤醒任务。",
      ...(type === "dsh" ? ["DSH 原生插件可以用追问继续当前轮次。只有伴随插件时，Stop 负责上报结束，不执行原生续答。"] : []),
    ] },
    { title: "哪些扩展需要开发", lines: ["在「自动化 → Agent Hook」可以新增规则和自定义追问词。新增生命周期事件、执行自定义脚本或改变知识匹配算法，需要修改适配器或 Manager。这里没有任意脚本入口。"] },
  ];
}

const contextNotes = [
  { title: "会话绑定", lines: ["未绑定时，普通提问和工具调用不会带入角色知识。发送 [rabi:use 角色ID] 绑定当前会话，用 [rabi:status] 查看、[rabi:refresh] 重新载入、[rabi:off] 解绑。"] },
  { title: "匹配示例", lines: ["假设计划有关键词「导出报表」。提问包含这个词时，Agent 会看到命中计划的标题和读取路径。随后工具结果也包含「导出报表」，若仍在同一轮且计划未改动，就不再追加。"] },
  { title: "上下文范围", lines: ["这里只列出 Rabi 注册的事件。端上其他插件独立注入的技能清单、项目规则不属于这个 Hook。"] },
];

export function enhancementDetail(type: string, id: string) {
  const keys = id === "hook" ? phases[type] : undefined;
  if (!keys) return {
    summary: summaries.get(id) ?? "适配器已声明这项能力，尚未提供详细说明。",
    steps: [], notes: [], automation: [],
  };
  return {
    summary: type === "antigravity" ? "用 conversationId 确认会话。命中内容通过 injectSteps 作为标记为 SYSTEM_SDK 的额外消息加入。没有会话 ID 时跳过。"
      : type === "dsh" ? "DSH 在本轮开始前把角色资料和检索结果合成一条带来源标记的用户消息。工具调用期间，新增内容会插入当前对话。"
      : "绑定角色后，Rabi 通过 additionalContext 把文字交给当前会话的模型。计划、记忆和技能只给出摘要或索引及读取路径，全文由 Agent 按需读取。",
    steps: keys.map(event => ({
      event,
      ...events[event],
      action: event === "Stop" || event === "AssistantProgress" ? "处理" : "注入",
      body: event === "Stop" && type === "antigravity" ? "没有独立的会话启动或工具执行前事件。追问和文件改动提醒会作为额外消息返回，完成通知按规则发送，不会自动改计划。"
        : event === "Stop" && type === "dsh" ? "任务完成时，记录有明确归属的最终回复，按规则投递。命中追问时，原生插件会将提示词带回当前对话，暂缓完成通知。"
        : events[event].body,
    })),
    notes: contextNotes,
    automation: automationSections(type),
  };
}
