export const pluginTranslations = {
  "en": {
    "服务器地址": "Server URL",
    "机器人令牌": "Bot token",
    "团队 ID（可选）": "Team ID (optional)",
    "已启用": "Enabled",
    "传输已连接": "Transport connected",
    "已鉴权": "Authenticated",
    "可外发": "Can send",
    "是": "Yes",
    "否": "No",
    "Mattermost 消息端使用 WebSocket 长连接接收频道消息，首帧完成鉴权；模板变量会尽量对齐其他消息端的 conversationId、senderId 和 messageId。": "The Mattermost input receives channel messages over a persistent WebSocket and authenticates in its first frame; template variables align with other endpoints' conversationId, senderId and messageId where possible.",
    "Mattermost 适配器日志": "Mattermost adapter log",
    "连接、鉴权、消息接收和错误日志。": "Connection, authentication, message-receive and error logs.",
    "暂无 Mattermost 适配器日志": "No Mattermost adapter log"
  },
  "ja": {
    "服务器地址": "サーバー URL",
    "机器人令牌": "ボットトークン",
    "团队 ID（可选）": "チーム ID（任意）",
    "已启用": "有効",
    "传输已连接": "接続済み",
    "已鉴权": "認証済み",
    "可外发": "送信可能",
    "是": "はい",
    "否": "いいえ",
    "Mattermost 消息端使用 WebSocket 长连接接收频道消息，首帧完成鉴权；模板变量会尽量对齐其他消息端的 conversationId、senderId 和 messageId。": "Mattermost 入力は WebSocket の常時接続でチャンネルメッセージを受信し、最初のフレームで認証します。テンプレート変数は可能な限り他のエンドポイントの conversationId、senderId、messageId に合わせます。",
    "Mattermost 适配器日志": "Mattermost アダプターログ",
    "连接、鉴权、消息接收和错误日志。": "接続、認証、メッセージ受信、エラーのログ。",
    "暂无 Mattermost 适配器日志": "Mattermost アダプターログはありません"
  }
} as const;
