import { config } from "@rabiroute/host-api/config";
import type { DingtalkEndpoint } from "./dingtalk.js";

/**
 * 本端声明的 Route 字段由宿主以只读代理叠加到 `config` 上。
 * 这里只描述本端用到的字段，不扩充宿主的配置类型声明。
 */
type DingtalkRouteSettings = {
  dingtalkClientId?: unknown;
  dingtalkClientSecret?: unknown;
  dingtalkRobotCode?: unknown;
  dingtalkWebhookUrl?: unknown;
  dingtalkApiBaseUrl?: unknown;
};

function textSetting(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 入站适配器与出站 sendVariants 都从这里取端点配置，
 * 保证同一个消息端实例在收、发两条路径上读到同一份凭据与接口地址。
 */
export function dingtalkEndpointFromConfig(): DingtalkEndpoint {
  const settings = config as unknown as DingtalkRouteSettings;
  return {
    clientId: textSetting(settings.dingtalkClientId),
    clientSecret: textSetting(settings.dingtalkClientSecret),
    robotCode: textSetting(settings.dingtalkRobotCode),
    webhookUrl: textSetting(settings.dingtalkWebhookUrl),
    apiBaseUrl: textSetting(settings.dingtalkApiBaseUrl)
  };
}
