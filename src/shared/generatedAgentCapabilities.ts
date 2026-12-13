// 此文件由 scripts/generate-agent-capability-defaults.mjs 自动生成，不要手改。
// 单一数据源：各端 src/plugins/io.rabiroute.agent.*/agent-adapter.json 的
// capabilities.turnDelivery 与 capabilities.executionControls。
// 改了任何一端的能力声明，请重新运行生成脚本；--check 会在 CI 里拦下未同步的情况。

export type GeneratedDeliveryDefault = {
  readonly insert: boolean;
  readonly queue: boolean;
  readonly field?: string;
  readonly fallbackMode?: string;
};

export type GeneratedExecutionControls = {
  readonly modelControls: boolean;
  readonly inheritsRouteDefaults: boolean;
  readonly selfManagedRuntime: boolean;
  readonly connectionFields: readonly string[];
};

/** 端展示名，供错误消息使用。 */
export const AGENT_ADAPTER_LABELS: Readonly<Record<string, string>> = {
  "aider": "Aider",
  "amp": "Amp",
  "antigravity": "Google Antigravity",
  "antigravityCli": "Antigravity CLI",
  "astrbot": "AstrBot",
  "claudeCode": "Claude Code",
  "cline": "Cline",
  "codebuddy": "CodeBuddy Code",
  "codex": "Codex",
  "copilotCli": "GitHub Copilot CLI",
  "crush": "Crush",
  "cursorCli": "Cursor Agent CLI",
  "deviceAgent": "设备 Agent（实验）",
  "doubaoCli": "豆包 CLI",
  "dsh": "DeepSeek Harness",
  "geminiCli": "Gemini CLI",
  "goose": "goose",
  "grokBot": "Grok Bot",
  "iflow": "iFlow CLI",
  "kiloCode": "Kilo Code",
  "kimiCli": "Kimi Code CLI",
  "kiro": "Kiro",
  "marvis": "Marvis",
  "minimaxCode": "MiniMax Code",
  "openclaw": "OpenClaw",
  "opencode": "OpenCode",
  "openhands": "OpenHands",
  "qoder": "Qoder",
  "qwenCode": "Qwen Code",
  "rooCode": "Roo Code",
  "trae": "TRAE",
  "warp": "Warp",
  "windsurf": "Windsurf",
  "workbuddy": "WorkBuddy",
  "zed": "Zed"
};

/** 声明了 turnDelivery 的端，及其字段与兜底方式。 */
export const AGENT_DELIVERY_DEFAULTS: Readonly<Record<string, GeneratedDeliveryDefault>> = {
  "codex": {
    "insert": true,
    "queue": true,
    "field": "codexDeliveryMode"
  },
  "dsh": {
    "insert": true,
    "queue": true,
    "field": "dshDeliveryMode"
  },
  "minimaxCode": {
    "insert": true,
    "queue": true,
    "field": "minimaxCodeDeliveryMode",
    "fallbackMode": "queue"
  },
  "workbuddy": {
    "insert": true,
    "queue": false,
    "field": "workbuddyDeliveryMode",
    "fallbackMode": "direct"
  }
};

/** 声明了 executionControls 的端。 */
export const AGENT_EXECUTION_CONTROLS: Readonly<Record<string, GeneratedExecutionControls>> = {
  "codex": {
    "modelControls": true,
    "inheritsRouteDefaults": true,
    "selfManagedRuntime": false,
    "connectionFields": []
  },
  "deviceAgent": {
    "modelControls": false,
    "inheritsRouteDefaults": false,
    "selfManagedRuntime": true,
    "connectionFields": []
  },
  "dsh": {
    "modelControls": false,
    "inheritsRouteDefaults": false,
    "selfManagedRuntime": false,
    "connectionFields": [
      "dshBaseUrl"
    ]
  }
};
