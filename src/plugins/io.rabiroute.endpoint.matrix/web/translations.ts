export const pluginTranslations = {
  "en": {
    "Matrix 服务器地址": "Matrix homeserver URL",
    "Matrix 用户 ID": "Matrix user ID",
    "访问令牌": "Access token",
    "密码（无令牌时用于登录）": "Password (used to sign in when no token is set)",
    "访问令牌留空时，用用户 ID 与密码登录换取令牌；令牌只保存在内存，不写入 Route。": "When the access token is empty, RabiRoute signs in with the user ID and password. The returned token stays in memory and is not saved to the Route.",
    "已启用": "Enabled",
    "传输已连接": "Transport connected",
    "已鉴权": "Authenticated",
    "可外发": "Can send",
    "最近状态": "Latest status",
    "尚未收到 Matrix 运行状态。": "No Matrix runtime status yet.",
    "是": "Yes",
    "否": "No"
  },
  "ja": {
    "Matrix 服务器地址": "Matrix ホームサーバー URL",
    "Matrix 用户 ID": "Matrix ユーザー ID",
    "访问令牌": "アクセストークン",
    "密码（无令牌时用于登录）": "パスワード（トークン未設定時のログイン用）",
    "访问令牌留空时，用用户 ID 与密码登录换取令牌；令牌只保存在内存，不写入 Route。": "アクセストークンが空の場合、ユーザー ID とパスワードでログインしてトークンを取得します。トークンはメモリ内だけに保持され、Route には保存されません。",
    "已启用": "有効",
    "传输已连接": "接続済み",
    "已鉴权": "認証済み",
    "可外发": "送信可能",
    "最近状态": "最新状態",
    "尚未收到 Matrix 运行状态。": "Matrix の実行状態はまだありません。",
    "是": "はい",
    "否": "いいえ"
  }
} as const;
