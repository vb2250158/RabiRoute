// 由 site/generate-agent-data.mjs 生成，请勿手改。
// 发行版 v0.15.251 · 共 35 个已启用 Agent 适配器（发行版已含 35 个）
export const agentData = {
  "release": {
    "tag": "v0.15.251"
  },
  "counts": {
    "total": 35,
    "inRelease": 35,
    "mainOnly": 0,
    "verified": 2,
    "experimental": 32,
    "stub": 1
  },
  "agents": [
    {
      "id": "agent:codex",
      "type": "codex",
      "package": "io.rabiroute.agent.codex",
      "label": "Codex",
      "maturity": "verified",
      "host": "Codex/ChatGPT Desktop",
      "hostRequired": true,
      "transport": "Codex Desktop IPC",
      "transportMode": "desktop-owner",
      "resumesSessions": true,
      "capabilities": {
        "messageProcessingAgent": true,
        "planAssistantSessions": true,
        "memoryConsolidationAgent": true,
        "hooks": true,
        "agentThreads": true,
        "imageAttachments": true,
        "deliveryReceiptRecovery": true,
        "configuredSessionRecovery": true
      },
      "featured": true,
      "inRelease": true,
      "version": "0.1.73",
      "mainVersion": "0.1.74"
    },
    {
      "id": "agent:claude-code",
      "type": "claude-code",
      "package": "io.rabiroute.agent.claude-code",
      "label": "Claude Code",
      "maturity": "experimental",
      "host": "Claude Code CLI",
      "hostRequired": true,
      "transport": "process",
      "transportMode": "claude-cli",
      "resumesSessions": true,
      "capabilities": {},
      "featured": true,
      "inRelease": true,
      "version": "0.1.3",
      "mainVersion": "0.1.3"
    },
    {
      "id": "agent:opencode",
      "type": "opencode",
      "package": "io.rabiroute.agent.opencode",
      "label": "OpenCode",
      "maturity": "verified",
      "host": null,
      "hostRequired": false,
      "transport": "process",
      "transportMode": "opencode-cli",
      "resumesSessions": true,
      "capabilities": {},
      "featured": true,
      "inRelease": true,
      "version": "0.1.6",
      "mainVersion": "0.1.6"
    },
    {
      "id": "agent:cursor-cli",
      "type": "cursor-cli",
      "package": "io.rabiroute.agent.cursor-cli",
      "label": "Cursor Agent CLI",
      "maturity": "experimental",
      "host": null,
      "hostRequired": false,
      "transport": "process",
      "transportMode": "cursor-agent-cli",
      "resumesSessions": true,
      "capabilities": {
        "agentThreads": true
      },
      "featured": true,
      "inRelease": true,
      "version": "0.1.3",
      "mainVersion": "0.1.3"
    },
    {
      "id": "agent:gemini-cli",
      "type": "gemini-cli",
      "package": "io.rabiroute.agent.gemini-cli",
      "label": "Gemini CLI",
      "maturity": "experimental",
      "host": "Gemini CLI",
      "hostRequired": true,
      "transport": "process",
      "transportMode": "gemini-cli-headless",
      "resumesSessions": true,
      "capabilities": {
        "agentThreads": true
      },
      "featured": true,
      "inRelease": true,
      "version": "0.1.2",
      "mainVersion": "0.1.2"
    },
    {
      "id": "agent:dsh",
      "type": "dsh",
      "package": "io.rabiroute.agent.dsh",
      "label": "DeepSeek Harness",
      "maturity": "experimental",
      "host": "DSH apiproxy",
      "hostRequired": true,
      "transport": "http",
      "transportMode": "session.list/create/rename/prompt",
      "resumesSessions": true,
      "capabilities": {
        "messageProcessingAgent": true,
        "planAssistantSessions": true,
        "memoryConsolidationAgent": true,
        "hooks": true,
        "agentThreads": true,
        "configuredSessionRecovery": true,
        "imageAttachments": true
      },
      "featured": true,
      "inRelease": true,
      "version": "0.1.41",
      "mainVersion": "0.1.41"
    },
    {
      "id": "agent:workbuddy",
      "type": "workbuddy",
      "package": "io.rabiroute.agent.workbuddy",
      "label": "WorkBuddy",
      "maturity": "experimental",
      "host": "WorkBuddy Desktop",
      "hostRequired": true,
      "transport": "http",
      "transportMode": "session-gateway",
      "resumesSessions": true,
      "capabilities": {
        "messageProcessingAgent": true,
        "hooks": true,
        "agentThreads": true,
        "imageAttachments": true,
        "deliveryReceiptRecovery": true
      },
      "featured": true,
      "inRelease": true,
      "version": "0.1.33",
      "mainVersion": "0.1.34"
    },
    {
      "id": "agent:aider",
      "type": "aider",
      "package": "io.rabiroute.agent.aider",
      "label": "Aider",
      "maturity": "experimental",
      "host": null,
      "hostRequired": false,
      "transport": "process",
      "transportMode": "aider-cli-message-file",
      "resumesSessions": false,
      "capabilities": {},
      "featured": false,
      "inRelease": true,
      "version": "0.1.0",
      "mainVersion": "0.1.0"
    },
    {
      "id": "agent:amp",
      "type": "amp",
      "package": "io.rabiroute.agent.amp",
      "label": "Amp",
      "maturity": "experimental",
      "host": "Amp CLI",
      "hostRequired": true,
      "transport": "process",
      "transportMode": "amp-cli-execute",
      "resumesSessions": true,
      "capabilities": {
        "agentThreads": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.2",
      "mainVersion": "0.1.2"
    },
    {
      "id": "agent:antigravity-cli",
      "type": "antigravity-cli",
      "package": "io.rabiroute.agent.antigravity-cli",
      "label": "Antigravity CLI",
      "maturity": "experimental",
      "host": "Antigravity CLI",
      "hostRequired": true,
      "transport": "acp",
      "transportMode": "stdio",
      "resumesSessions": true,
      "capabilities": {},
      "featured": false,
      "inRelease": true,
      "version": "0.1.10",
      "mainVersion": "0.1.10"
    },
    {
      "id": "agent:astrbot",
      "type": "astrbot",
      "package": "io.rabiroute.agent.astrbot",
      "label": "AstrBot",
      "maturity": "experimental",
      "host": null,
      "hostRequired": false,
      "transport": "http",
      "transportMode": "astrbot-chatui",
      "resumesSessions": true,
      "capabilities": {
        "agentThreads": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.11",
      "mainVersion": "0.1.11"
    },
    {
      "id": "agent:cline",
      "type": "cline",
      "package": "io.rabiroute.agent.cline",
      "label": "Cline",
      "maturity": "experimental",
      "host": null,
      "hostRequired": false,
      "transport": "process",
      "transportMode": "cline-cli-headless",
      "resumesSessions": true,
      "capabilities": {
        "agentThreads": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.2",
      "mainVersion": "0.1.2"
    },
    {
      "id": "agent:codebuddy",
      "type": "codebuddy",
      "package": "io.rabiroute.agent.codebuddy",
      "label": "CodeBuddy Code",
      "maturity": "experimental",
      "host": null,
      "hostRequired": false,
      "transport": "process",
      "transportMode": "codebuddy-cli-print",
      "resumesSessions": true,
      "capabilities": {
        "messageProcessingAgent": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.3",
      "mainVersion": "0.1.3"
    },
    {
      "id": "agent:crush",
      "type": "crush",
      "package": "io.rabiroute.agent.crush",
      "label": "Crush",
      "maturity": "experimental",
      "host": null,
      "hostRequired": false,
      "transport": "process",
      "transportMode": "crush-cli-non-interactive",
      "resumesSessions": true,
      "capabilities": {
        "agentThreads": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.1",
      "mainVersion": "0.1.1"
    },
    {
      "id": "agent:copilot-cli",
      "type": "copilot-cli",
      "package": "io.rabiroute.agent.copilot-cli",
      "label": "GitHub Copilot CLI",
      "maturity": "experimental",
      "host": null,
      "hostRequired": false,
      "transport": "process",
      "transportMode": "copilot-cli",
      "resumesSessions": true,
      "capabilities": {
        "agentThreads": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.10",
      "mainVersion": "0.1.10"
    },
    {
      "id": "agent:antigravity",
      "type": "antigravity",
      "package": "io.rabiroute.agent.antigravity",
      "label": "Google Antigravity",
      "maturity": "experimental",
      "host": "Antigravity Desktop",
      "hostRequired": true,
      "transport": "agentapi",
      "transportMode": "desktop-or-cli-owner",
      "resumesSessions": true,
      "capabilities": {
        "messageProcessingAgent": true,
        "planAssistantSessions": true,
        "memoryConsolidationAgent": true,
        "hooks": true,
        "agentThreads": true,
        "deliveryReceiptRecovery": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.18",
      "mainVersion": "0.1.18"
    },
    {
      "id": "agent:goose",
      "type": "goose",
      "package": "io.rabiroute.agent.goose",
      "label": "goose",
      "maturity": "experimental",
      "host": "goose CLI",
      "hostRequired": true,
      "transport": "process",
      "transportMode": "goose-cli-run",
      "resumesSessions": true,
      "capabilities": {
        "agentThreads": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.2",
      "mainVersion": "0.1.2"
    },
    {
      "id": "agent:grok-bot",
      "type": "grok-bot",
      "package": "io.rabiroute.agent.grok-bot",
      "label": "Grok Bot",
      "maturity": "experimental",
      "host": "Grok Bot cloud owner",
      "hostRequired": true,
      "transport": "http",
      "transportMode": "grok-bot-owner",
      "resumesSessions": true,
      "capabilities": {
        "agentThreads": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.8",
      "mainVersion": "0.1.8"
    },
    {
      "id": "agent:iflow",
      "type": "iflow",
      "package": "io.rabiroute.agent.iflow",
      "label": "iFlow CLI",
      "maturity": "experimental",
      "host": "iFlow CLI",
      "hostRequired": true,
      "transport": "process",
      "transportMode": "iflow-cli-headless",
      "resumesSessions": true,
      "capabilities": {},
      "featured": false,
      "inRelease": true,
      "version": "0.1.2",
      "mainVersion": "0.1.2"
    },
    {
      "id": "agent:kilo-code",
      "type": "kilo-code",
      "package": "io.rabiroute.agent.kilo-code",
      "label": "Kilo Code",
      "maturity": "experimental",
      "host": "Kilo Code CLI",
      "hostRequired": true,
      "transport": "process",
      "transportMode": "kilo-cli-one-shot",
      "resumesSessions": true,
      "capabilities": {
        "agentThreads": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.4",
      "mainVersion": "0.1.4"
    },
    {
      "id": "agent:kimi-cli",
      "type": "kimi-cli",
      "package": "io.rabiroute.agent.kimi-cli",
      "label": "Kimi Code CLI",
      "maturity": "experimental",
      "host": "Kimi Code CLI",
      "hostRequired": true,
      "transport": "process",
      "transportMode": "kimi-code-print",
      "resumesSessions": true,
      "capabilities": {
        "agentThreads": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.2",
      "mainVersion": "0.1.2"
    },
    {
      "id": "agent:kiro",
      "type": "kiro",
      "package": "io.rabiroute.agent.kiro",
      "label": "Kiro",
      "maturity": "experimental",
      "host": "Kiro CLI",
      "hostRequired": true,
      "transport": "process",
      "transportMode": "kiro-cli-headless",
      "resumesSessions": true,
      "capabilities": {
        "agentThreads": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.2",
      "mainVersion": "0.1.2"
    },
    {
      "id": "agent:minimax-code",
      "type": "minimax-code",
      "package": "io.rabiroute.agent.minimax-code",
      "label": "MiniMax Code",
      "maturity": "experimental",
      "host": "MiniMax Code",
      "hostRequired": true,
      "transport": "process",
      "transportMode": "mcode-headless",
      "resumesSessions": true,
      "capabilities": {
        "agentThreads": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.12",
      "mainVersion": "0.1.12"
    },
    {
      "id": "agent:openclaw",
      "type": "openclaw",
      "package": "io.rabiroute.agent.openclaw",
      "label": "OpenClaw",
      "maturity": "experimental",
      "host": "OpenClaw Gateway",
      "hostRequired": true,
      "transport": "gateway-ws",
      "transportMode": "openclaw-gateway",
      "resumesSessions": true,
      "capabilities": {
        "agentThreads": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.2",
      "mainVersion": "0.1.2"
    },
    {
      "id": "agent:openhands",
      "type": "openhands",
      "package": "io.rabiroute.agent.openhands",
      "label": "OpenHands",
      "maturity": "experimental",
      "host": "OpenHands Agent Server",
      "hostRequired": true,
      "transport": "http",
      "transportMode": "openhands-agent-server",
      "resumesSessions": true,
      "capabilities": {
        "agentThreads": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.3",
      "mainVersion": "0.1.3"
    },
    {
      "id": "agent:qoder",
      "type": "qoder",
      "package": "io.rabiroute.agent.qoder",
      "label": "Qoder",
      "maturity": "experimental",
      "host": null,
      "hostRequired": false,
      "transport": "process",
      "transportMode": "qoder-cli",
      "resumesSessions": true,
      "capabilities": {
        "agentThreads": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.3",
      "mainVersion": "0.1.3"
    },
    {
      "id": "agent:qwen-code",
      "type": "qwen-code",
      "package": "io.rabiroute.agent.qwen-code",
      "label": "Qwen Code",
      "maturity": "experimental",
      "host": "Qwen Code",
      "hostRequired": true,
      "transport": "process",
      "transportMode": "qwen-code-headless",
      "resumesSessions": true,
      "capabilities": {
        "agentThreads": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.2",
      "mainVersion": "0.1.2"
    },
    {
      "id": "agent:roo-code",
      "type": "roo-code",
      "package": "io.rabiroute.agent.roo-code",
      "label": "Roo Code",
      "maturity": "experimental",
      "host": null,
      "hostRequired": false,
      "transport": "process",
      "transportMode": "roo-code-cli-print",
      "resumesSessions": true,
      "capabilities": {
        "agentThreads": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.3",
      "mainVersion": "0.1.3"
    },
    {
      "id": "agent:trae",
      "type": "trae",
      "package": "io.rabiroute.agent.trae",
      "label": "TRAE",
      "maturity": "experimental",
      "host": null,
      "hostRequired": false,
      "transport": "process",
      "transportMode": "traecode-cli-exec",
      "resumesSessions": false,
      "capabilities": {
        "agentThreads": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.3",
      "mainVersion": "0.1.3"
    },
    {
      "id": "agent:warp",
      "type": "warp",
      "package": "io.rabiroute.agent.warp",
      "label": "Warp",
      "maturity": "experimental",
      "host": null,
      "hostRequired": false,
      "transport": "manual",
      "transportMode": "open-or-copy",
      "resumesSessions": false,
      "capabilities": {
        "agentThreads": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.1",
      "mainVersion": "0.1.1"
    },
    {
      "id": "agent:windsurf",
      "type": "windsurf",
      "package": "io.rabiroute.agent.windsurf",
      "label": "Windsurf",
      "maturity": "experimental",
      "host": null,
      "hostRequired": false,
      "transport": "manual",
      "transportMode": "open-or-copy",
      "resumesSessions": false,
      "capabilities": {
        "agentThreads": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.2",
      "mainVersion": "0.1.2"
    },
    {
      "id": "agent:zed",
      "type": "zed",
      "package": "io.rabiroute.agent.zed",
      "label": "Zed",
      "maturity": "experimental",
      "host": null,
      "hostRequired": false,
      "transport": "manual",
      "transportMode": "open-or-copy",
      "resumesSessions": false,
      "capabilities": {
        "agentThreads": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.1",
      "mainVersion": "0.1.1"
    },
    {
      "id": "agent:device-agent",
      "type": "device-agent",
      "package": "io.rabiroute.agent.device-agent",
      "label": "设备 Agent（实验）",
      "maturity": "experimental",
      "host": "Device Agent runtime",
      "hostRequired": true,
      "transport": "http",
      "transportMode": "device-owner-mailbox",
      "resumesSessions": false,
      "capabilities": {
        "agentThreads": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.10",
      "mainVersion": "0.1.10"
    },
    {
      "id": "agent:doubao-cli",
      "type": "doubao-cli",
      "package": "io.rabiroute.agent.doubao-cli",
      "label": "豆包 CLI",
      "maturity": "experimental",
      "host": "豆包 CLI",
      "hostRequired": true,
      "transport": "acp",
      "transportMode": "stdio",
      "resumesSessions": true,
      "capabilities": {
        "agentThreads": true
      },
      "featured": false,
      "inRelease": true,
      "version": "0.1.5",
      "mainVersion": "0.1.5"
    },
    {
      "id": "agent:marvis",
      "type": "marvis",
      "package": "io.rabiroute.agent.marvis",
      "label": "Marvis",
      "maturity": "stub",
      "host": null,
      "hostRequired": false,
      "transport": "manual",
      "transportMode": "open-or-copy",
      "resumesSessions": false,
      "capabilities": {},
      "featured": false,
      "inRelease": true,
      "version": "0.1.6",
      "mainVersion": "0.1.6"
    }
  ],
  "messageSources": [
    {
      "id": "endpoint:napcat",
      "type": "napcat",
      "group": "chat",
      "label": "NapCat / OneBot",
      "description": "连接 QQ 群聊和私聊",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:qqbot",
      "type": "qqbot",
      "group": "chat",
      "label": "QQ 官方机器人",
      "description": "连接 QQ 开放平台的机器人",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:weixin",
      "type": "weixin",
      "group": "chat",
      "label": "微信机器人",
      "description": "通过腾讯 iLink 收发微信消息",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:wecom",
      "type": "wecom",
      "group": "chat",
      "label": "企业微信",
      "description": "连接企业微信智能机器人",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:feishu",
      "type": "feishu",
      "group": "chat",
      "label": "飞书",
      "description": "连接飞书应用消息",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:rabilink",
      "type": "rabilink",
      "group": "chat",
      "label": "手机 / RabiLink",
      "description": "连接 RabiLink 手机及 Relay 消息",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:speech",
      "type": "speech",
      "group": "other",
      "label": "语音消息端",
      "description": "将语音转写按订阅发送给人格与消息路由",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:webhook",
      "type": "webhook",
      "group": "other",
      "label": "通用 Webhook",
      "description": "通过 HTTP 接入自定义消息",
      "egress": false,
      "inRelease": true
    },
    {
      "id": "endpoint:heartbeat",
      "type": "heartbeat",
      "group": "other",
      "label": "自动化调度",
      "description": "执行自动化中的定时任务；无需添加消息连接器",
      "egress": false,
      "inRelease": true
    },
    {
      "id": "manager:xiaomi-home",
      "type": "xiaomi-home",
      "group": "other",
      "label": "米家 / Xiaomi Home",
      "description": "连接家庭设备、状态与事件",
      "egress": false,
      "inRelease": true
    },
    {
      "id": "manager:wearable-companion",
      "type": "wearable-companion",
      "group": "other",
      "label": "可穿戴健康同步",
      "description": "从手机与可穿戴设备同步健康记录",
      "egress": false,
      "inRelease": true
    },
    {
      "id": "endpoint:bilibili",
      "type": "bilibili",
      "group": "chat",
      "label": "哔哩哔哩",
      "description": "接收 B 站私信、赞、回复、@ 和直播弹幕，支持视频投稿",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:dingtalk",
      "type": "dingtalk",
      "group": "chat",
      "label": "钉钉",
      "description": "连接钉钉机器人，接收单聊与群聊消息并回发",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:discord",
      "type": "discord",
      "group": "chat",
      "label": "Discord",
      "description": "连接 Discord 服务器频道与私信",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:douyin",
      "type": "douyin",
      "group": "chat",
      "label": "抖音企业号",
      "description": "接收并回复已授权抖音企业号的私信",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:douyin-personal",
      "type": "douyin-personal",
      "group": "chat",
      "label": "抖音个人号",
      "description": "通过个人账号投稿，使用本机桥接转交和回复私信",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:email",
      "type": "email",
      "group": "chat",
      "label": "邮件",
      "description": "用 SMTP 与 IMAP 连接邮箱收发邮件消息",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:facebook-messenger",
      "type": "facebook-messenger",
      "group": "chat",
      "label": "Facebook Page Messenger",
      "description": "接收 Facebook 公共主页私信并通过 Messenger 回复",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:googlechat",
      "type": "googlechat",
      "group": "chat",
      "label": "Google Chat",
      "description": "连接 Google Chat",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:irc",
      "type": "irc",
      "group": "chat",
      "label": "IRC",
      "description": "连接 IRC 频道与私聊消息",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:line",
      "type": "line",
      "group": "chat",
      "label": "LINE",
      "description": "连接 LINE Messaging API",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:matrix",
      "type": "matrix",
      "group": "chat",
      "label": "Matrix",
      "description": "连接 Matrix 聊天室",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:mattermost",
      "type": "mattermost",
      "group": "chat",
      "label": "Mattermost",
      "description": "连接 Mattermost 团队协作",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:signal",
      "type": "signal",
      "group": "chat",
      "label": "Signal",
      "description": "连接 Signal 私聊与群聊",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:slack",
      "type": "slack",
      "group": "chat",
      "label": "Slack",
      "description": "连接 Slack 工作区的频道与私聊",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:sms",
      "type": "sms",
      "group": "chat",
      "label": "短信",
      "description": "连接 Twilio 兼容短信网关",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:teams",
      "type": "teams",
      "group": "chat",
      "label": "Microsoft Teams",
      "description": "连接 Microsoft Teams 机器人",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:telegram",
      "type": "telegram",
      "group": "chat",
      "label": "Telegram",
      "description": "连接 Telegram 机器人消息",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:tiktok-business",
      "type": "tiktok-business",
      "group": "chat",
      "label": "TikTok Business",
      "description": "接收和回复已授权 TikTok 企业号私信",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:wechat-official-account",
      "type": "wechat-official-account",
      "group": "chat",
      "label": "微信公众号",
      "description": "通过微信公众平台接收用户消息并发送客服回复",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:whatsapp",
      "type": "whatsapp",
      "group": "chat",
      "label": "WhatsApp",
      "description": "连接 WhatsApp Cloud API",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:xiaohongshu-miniapp",
      "type": "xiaohongshu-miniapp",
      "group": "chat",
      "label": "小红书小程序客服",
      "description": "通过小红书小程序开放平台接收和回复客服消息",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:xiaohongshu-personal",
      "type": "xiaohongshu-personal",
      "group": "chat",
      "label": "小红书个人号",
      "description": "通过个人账号投稿，使用本机桥接转交和回复私信",
      "egress": true,
      "inRelease": true
    },
    {
      "id": "endpoint:zulip",
      "type": "zulip",
      "group": "chat",
      "label": "Zulip",
      "description": "连接 Zulip 团队聊天",
      "egress": true,
      "inRelease": true
    }
  ]
};
