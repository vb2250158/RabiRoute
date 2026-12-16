const aliases = new Map([["xiaomiHome","xiaomi-home"], ["bilibili-inbox","bilibili"],
  ["douyin-personal","douyin"], ["xiaohongshu-personal","xiaohongshu-miniapp"]]);

export const messageBrandKey = (id: string) => aliases.get(id) ?? id;
