export type LoginInstance = { gatewayId: string; adapter: string; instanceId?: string; name: string };

// Only platform credentials and identifiers belong in Message services.
// Optional transport overrides stay in the route and never enter the form.
type LoginField = readonly [key: string, label: string, secret?: boolean];
export const loginFields: Record<string, readonly LoginField[]> = {
  telegram: [['telegramBotToken', 'Bot Token', true]],
  discord: [['discordBotToken', 'Bot Token', true], ['discordApplicationId', 'Application ID']],
  slack: [['slackBotToken', 'Bot Token', true], ['slackAppToken', 'App-Level Token', true]],
  dingtalk: [['dingtalkClientId', 'AppKey'], ['dingtalkClientSecret', 'AppSecret', true], ['dingtalkRobotCode', '机器人 Code']],
  feishu: [['feishuAppId', 'App ID'], ['feishuAppSecret', 'App Secret', true], ['feishuVerificationToken', 'Verification Token', true], ['feishuEncryptKey', 'Encrypt Key', true]],
  wecom: [['wecomBotId', 'Bot ID'], ['wecomBotSecret', 'Bot Secret', true]],
  googlechat: [['googlechatServiceAccountJson', '服务账号 JSON', true], ['googlechatVerificationToken', 'Verification Token', true]],
  teams: [['teamsAppId', 'App ID'], ['teamsAppPassword', 'App Password', true], ['teamsTenantId', 'Tenant ID']],
  matrix: [['matrixHomeserverUrl', 'Matrix 服务器地址'], ['matrixUserId', 'Matrix 用户 ID'], ['matrixAccessToken', '访问令牌', true], ['matrixPassword', '密码（无令牌时用于登录）', true]],
  mattermost: [['mattermostBaseUrl', '服务器地址'], ['mattermostBotToken', '机器人令牌', true], ['mattermostTeamId', '团队 ID（可选）']],
  signal: [['signalNumber', 'Signal 手机号'], ['signalBaseUrl', 'Signal 服务地址']],
  zulip: [['zulipSiteUrl', 'Zulip 站点地址'], ['zulipBotEmail', '机器人邮箱'], ['zulipApiKey', 'API Key', true]],
  line: [['lineChannelAccessToken', 'Channel Access Token', true], ['lineChannelSecret', 'Channel Secret', true], ['lineBotUserId', '机器人 userId']],
  whatsapp: [['whatsappPhoneNumberId', 'Phone Number ID'], ['whatsappAccessToken', 'Access Token', true], ['whatsappVerifyToken', 'Webhook Verify Token', true], ['whatsappAppSecret', 'App Secret', true]],
  sms: [['smsAccountSid', 'Account SID'], ['smsAuthToken', 'Auth Token', true], ['smsFrom', '发送号码']],
  email: [['emailUsername', '邮箱账号'], ['emailPassword', '邮箱密码或授权码', true], ['emailSmtpHost', 'SMTP 服务器'], ['emailImapHost', 'IMAP 服务器']],
  irc: [['ircHost', '服务器地址'], ['ircNick', '昵称'], ['ircChannels', '频道列表'], ['ircServerPassword', '服务器密码', true], ['ircNickPassword', 'NickServ 密码', true]],
  bilibili: [['bilibiliLiveAppId', '直播项目 ID'], ['bilibiliLiveCredentialRef', '本机凭据引用']],
  douyin: [['douyinClientKey', 'Client Key'], ['douyinOpenId', '企业号 Open ID'], ['douyinCredentialRef', '本机凭据引用', true]],
  'facebook-messenger': [['pageId', 'Page ID'], ['accessToken', 'Page Access Token', true], ['appSecret', 'App Secret', true], ['verifyToken', 'Webhook Verify Token', true]],
  'tiktok-business': [['businessId', 'Business ID'], ['accessToken', 'Access Token', true], ['appSecret', 'App Secret', true], ['appId', 'App ID']],
  'xiaohongshu-miniapp': [['xiaohongshuMiniappAppId', 'App ID']],
  'wechat-official-account': [['wechatOfficialAccountAppId', 'App ID']],
};

export function accountLabel(type: string, route: object, status: unknown) {
  const runtime = status as Record<string, any> | undefined;
  const state = runtime?.messageAdapters?.[type] ?? runtime?.[type];
  const name = [state?.nickname, state?.username, state?.botName,
    ...loginFields[type]?.filter(([key, , secret]) => !secret && /(?:UserId|Email|Username|Nick|Number|From|BotId)$/.test(key))
      .map(([key]) => (route as Record<string, unknown>)[key]) ?? []]
    .find(value => typeof value === 'string' && value.trim());
  return { name, authenticated: state?.loggedIn === true || state?.authenticated === true };
}
