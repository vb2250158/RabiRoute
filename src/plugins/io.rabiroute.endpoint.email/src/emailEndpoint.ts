import { xoauth } from "./oauth.js";
import { config } from "@rabiroute/host-api/config";
import { normalizeEmailEndpoint, type EmailEndpoint } from "./email.js";

/**
 * 本端声明的路由字段由宿主以只读代理叠加到 `config` 上。
 * 这里只描述本端用到的字段，不扩充宿主的配置类型声明。
 */
type EmailRouteSettings = {
  emailLinkRef?: unknown;
  emailSmtpHost?: unknown;
  emailSmtpPort?: unknown;
  emailSmtpSecure?: unknown;
  emailImapHost?: unknown;
  emailImapPort?: unknown;
  emailUsername?: unknown;
  emailOAuthRef?: unknown;
  emailPassword?: unknown;
  emailFrom?: unknown;
  emailDisplayName?: unknown;
  id?: unknown;
  instanceId?: unknown;
};

function emailRouteSettings(): EmailRouteSettings {
  return config as unknown as EmailRouteSettings;
}

function textSetting(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 入站适配器与出站 sendVariants 都从这里取端点配置，
 * 保证「同一个邮箱实例」在各条路径上读到同一份账号与服务器设置。
 */
export function emailEndpointFromConfig(): EmailEndpoint {
  return emailEndpointFromSettings(emailRouteSettings());
}

export function sharedMailReference(): string {
  return textSetting(emailRouteSettings().emailLinkRef);
}

export function emailEndpointFromSettings(settings: EmailRouteSettings): EmailEndpoint {
  if (textSetting(settings.emailLinkRef)) {
    return normalizeEmailEndpoint({ username: textSetting(settings.emailUsername) });
  }
  return normalizeEmailEndpoint({
    smtpHost: textSetting(settings.emailSmtpHost),
    smtpPort: settings.emailSmtpPort as number | undefined,
    smtpSecure: settings.emailSmtpSecure as boolean | undefined,
    imapHost: textSetting(settings.emailImapHost),
    imapPort: settings.emailImapPort as number | undefined,
    username: textSetting(settings.emailUsername),
    oauthRef: textSetting(settings.emailOAuthRef),
    authorize: xoauth,
    password: typeof settings.emailPassword === "string" ? settings.emailPassword : "",
    from: textSetting(settings.emailFrom),
    displayName: textSetting(settings.emailDisplayName)
  });
}

/** 实例 ID 用于身份命名空间回退，取值顺序与端点配置保持同源。 */
export function emailInstanceIdFromConfig(): string {
  const settings = emailRouteSettings();
  return textSetting(settings.instanceId) || textSetting(settings.id);
}
