import { config } from "@rabiroute/host-api/config";
import {
  normalizeIrcChannels,
  normalizeIrcPort,
  normalizeIrcTls,
  type IrcEndpoint
} from "./irc.js";

/**
 * 本端声明的路由字段由宿主以只读代理叠加到 `config` 上。
 * 这里只描述本端用到的字段，不扩充宿主的配置类型声明。
 */
type IrcRouteSettings = {
  ircHost?: unknown;
  ircPort?: unknown;
  ircTls?: unknown;
  ircNick?: unknown;
  ircChannels?: unknown;
  ircServerPassword?: unknown;
  ircNickPassword?: unknown;
  id?: unknown;
  instanceId?: unknown;
};

function ircRouteSettings(): IrcRouteSettings {
  return config as unknown as IrcRouteSettings;
}

function textSetting(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 入站适配器与出站 sendVariants 都从这里取端点配置，
 * 保证「同一个消息端实例」在各条路径上读到同一份服务器、昵称和口令。
 */
export function ircEndpointFromConfig(): IrcEndpoint {
  const settings = ircRouteSettings();
  const tls = normalizeIrcTls(settings.ircTls);
  return {
    host: textSetting(settings.ircHost),
    port: normalizeIrcPort(settings.ircPort, tls),
    tls,
    nick: textSetting(settings.ircNick),
    channels: normalizeIrcChannels(settings.ircChannels),
    serverPassword: textSetting(settings.ircServerPassword) || undefined,
    nickPassword: textSetting(settings.ircNickPassword) || undefined
  };
}

/** 实例 ID 用于身份命名空间回退，取值顺序与端点配置保持同源。 */
export function ircInstanceIdFromConfig(): string {
  const settings = ircRouteSettings();
  return textSetting(settings.instanceId) || textSetting(settings.id);
}
