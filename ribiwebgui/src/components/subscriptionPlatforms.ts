import type { LoginProvider } from "./apiModelCatalog";

type Platform = {
  name: string;
  icon: string;
  aliases: string;
  accounts: string;
  signIn: [string, string];
  deviceCode?: boolean;
  desktop?: boolean;
};

export const loginPlatforms: Record<LoginProvider, Platform> = {
  codex: {
    name: "Codex", icon: "mdi-console", aliases: "OpenAI ChatGPT GPT",
    accounts: "codex-subscription-accounts", signIn: ["使用 ChatGPT 登录", "Sign in with ChatGPT"], deviceCode: true,
  },
  workbuddy: {
    name: "WorkBuddy", icon: "mdi-monitor", aliases: "腾讯 腾讯云 CodeBuddy Tencent",
    accounts: "workbuddy-accounts", signIn: ["授权 WorkBuddy 国内版", "Connect WorkBuddy China"], desktop: true,
  },
};

export const platformList = (Object.keys(loginPlatforms) as LoginProvider[])
  .map(id => ({ id, ...loginPlatforms[id] }));

const normalize = (value: string) => value.toLowerCase().replace(/\s+/g, "");
export function filterPlatforms<T extends Pick<Platform, "name" | "aliases">>(items: T[], search: string) {
  const query = normalize(search);
  return items.filter(item => normalize(item.name).includes(query) ||
    item.aliases.split(" ").some(alias => normalize(alias).includes(query)));
}
