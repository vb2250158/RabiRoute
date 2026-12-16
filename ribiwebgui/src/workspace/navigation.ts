import type { ComputedRef, InjectionKey, Ref } from "vue";
import type { RouteLocationRaw } from "vue-router";
import type { WebNavigationItem } from "../pluginNavigation";

export const defaultGroups = [
  { key: "daily", label: "日常", routes: ["home", "role.agent-sessions", "global.video", "global.device-link"] },
  { key: "services", label: "服务", routes: ["route.overview", "role.message-history", "global.model-services"] },
  { key: "system", label: "系统", routes: ["route.runtime", "global.settings", "plugins"] }
] as const;
export type Section = typeof defaultGroups[number]["key"];
export type NavLink = Pick<WebNavigationItem, "routeId" | "title" | "icon"> & { to: RouteLocationRaw };
export type NavGroup = { key: Section; title: string; items: NavLink[] };
export type MenuPreferences = {
  labels: Partial<Record<Section, string>>;
  order: Record<Section, string[]>;
  hidden: string[];
};
export type WorkspacePanel = "search" | "all" | "menu" | "";
export const workspaceKey: InjectionKey<{
  links: ComputedRef<Map<string, NavLink>>;
  panel: Ref<WorkspacePanel>;
  drawer: Ref<boolean>;
  refresh: () => Promise<void>;
}> = Symbol("workspace");

export const menuKey = "rabiroute:webgui:menu:v1";
export function readMenu(raw: string | null): MenuPreferences {
  const result: MenuPreferences = { labels: {}, order: { daily: [], services: [], system: [] }, hidden: [] };
  if (!raw) return result;
  const ids = (v: unknown): string[] => Array.isArray(v)
    ? [...new Set(v.filter(k => typeof k === "string" && k.length > 0 && k.length <= 160))] : [];
  try {
    const saved = JSON.parse(raw);
    for (const { key } of defaultGroups) {
      const label = saved?.labels?.[key];
      if (typeof label === "string" && label.trim()) result.labels[key] = label.trim().slice(0, 32);
      result.order[key] = ids(saved?.order?.[key]);
    }
    result.hidden = ids(saved?.hidden).filter(id => id !== "home");
  } catch { /* Unreadable browser preferences use the built-in menu. */ }
  return result;
}

/** Only live contributions provide links. A saved menu never stores a URL or role identity. */
export function arrangeMenu(available: NavLink[], prefs: MenuPreferences, includeHidden = false): NavGroup[] {
  const hidden = new Set(prefs.hidden);
  const pending = new Map(available.filter(link => includeHidden || !hidden.has(link.routeId)).map(link => [link.routeId, link]));
  const groups = defaultGroups.map(({ key, label }) => ({ key, title: prefs.labels[key] || label, items: [] as NavLink[] }));
  function take(group: NavGroup, ids: readonly string[]) {
    for (const id of ids) {
      const item = pending.get(id);
      if (item) { group.items.push(item); pending.delete(id); }
    }
  }
  groups.forEach(group => take(group, prefs.order[group.key]));
  groups.forEach((group, i) => take(group, defaultGroups[i].routes));
  // Additional plugins remain reachable even after users have customised their menu.
  groups[1].items.push(...pending.values());
  return groups;
}

export function moveLink(groups: NavGroup[], id: string, to: Section, before?: string): void {
  const from = groups.find(g => g.items.some(item => item.routeId === id));
  const target = groups.find(g => g.key === to);
  if (!from || !target || id === before) return;
  const [item] = from.items.splice(from.items.findIndex(link => link.routeId === id), 1);
  const next = target.items.findIndex(link => link.routeId === before);
  target.items.splice(next < 0 ? target.items.length : next, 0, item);
}

export function saveOrder(groups: NavGroup[], prefs: MenuPreferences): void {
  const ids = new Set(groups.flatMap(g => g.items.map(item => item.routeId)));
  for (const group of groups) {
    prefs.order[group.key] = [
      ...group.items.map(link => link.routeId),
      ...prefs.order[group.key].filter(id => !ids.has(id))
    ];
  }
}
