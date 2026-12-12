export function roleServicesChatPath(overviewPath: string): string {
  return `${overviewPath.replace(/\/$/, "")}/chat`;
}

export function isRoleServicesChatPath(path: string): boolean {
  return /^(?:\/routes\/[^/]+)?\/overview\/chat\/?$/.test(path);
}
