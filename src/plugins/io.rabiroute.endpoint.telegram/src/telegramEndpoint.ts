import { config } from "@rabiroute/host-api/config";
import { normalizeTelegramPollTimeoutSeconds, type TelegramEndpoint } from "./telegram.js";

/**
 * 本端声明的路由字段由宿主以只读代理叠加到 `config` 上。
 * 这里只描述本端用到的字段，不扩充宿主的配置类型声明。
 */
type TelegramRouteSettings = {
  telegramBotToken?: unknown;
  telegramApiBaseUrl?: unknown;
  telegramPollTimeoutSeconds?: unknown;
  id?: unknown;
  instanceId?: unknown;
};

function telegramRouteSettings(): TelegramRouteSettings {
  return config as unknown as TelegramRouteSettings;
}

function textSetting(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 入站适配器与出站 sendVariants 都从这里取端点配置，
 * 保证「同一个消息端实例」在各条路径上读到同一份令牌与接口地址。
 */
export function telegramEndpointFromConfig(): TelegramEndpoint {
  const settings = telegramRouteSettings();
  return {
    token: textSetting(settings.telegramBotToken),
    apiBaseUrl: textSetting(settings.telegramApiBaseUrl) || undefined,
    pollTimeoutSeconds: normalizeTelegramPollTimeoutSeconds(
      typeof settings.telegramPollTimeoutSeconds === "number"
        ? settings.telegramPollTimeoutSeconds
        : Number(settings.telegramPollTimeoutSeconds)
    )
  };
}

/** 实例 ID 用于身份命名空间回退，取值顺序与端点配置保持同源。 */
export function telegramInstanceIdFromConfig(): string {
  const settings = telegramRouteSettings();
  return textSetting(settings.instanceId) || textSetting(settings.id);
}
