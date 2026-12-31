import path from 'node:path';

export type MessageServiceInstance = {
  gatewayId: string;
  adapter: string;
  instanceId?: string;
  name: string;
  acceptsLegacyInstance: boolean;
};
export type HistorySource = { directory: string; ownsRoute: boolean };
export type MessageServiceDirectory = {
  instances(target?: { gatewayId: string; adapter: string }): MessageServiceInstance[];
  sources(gatewayId: string): HistorySource[];
};

type DirectoryPorts<Route> = {
  routes(): readonly Route[];
  adapters(route: Route): readonly string[];
  napcatAccounts(route: Route): readonly { id: string; name?: string; botNickname?: string }[];
  directoryFor(route: Route): string | undefined;
  // Include historical owners even when no current connection is bound to them.
  historyDirectories(): readonly string[];
};

export function createMessageServiceDirectory<Route extends { id: string; name?: string; configName?: string }>(
  ports: DirectoryPorts<Route>
): MessageServiceDirectory {
  return {
    instances(target) {
      const entries: MessageServiceInstance[] = [];
      for (const route of ports.routes()) {
        if (target && target.gatewayId !== route.id) continue;
        const routeName = route.name || route.configName || route.id;
        for (const adapter of ports.adapters(route)) {
          if (target && target.adapter !== adapter) continue;
          if (['disabled', 'rolePanel', 'remoteAgent', 'wearable', 'heartbeat'].includes(adapter)) continue;
          if (adapter !== 'napcat') {
            entries.push({ gatewayId: route.id, adapter, name: routeName, acceptsLegacyInstance: true });
            continue;
          }
          const accounts = ports.napcatAccounts(route);
          for (const account of accounts) {
            entries.push({
              gatewayId: route.id, adapter, instanceId: account.id,
              name: account.botNickname || account.name || routeName,
              acceptsLegacyInstance: accounts.length === 1
            });
          }
        }
      }
      return entries;
    },
    sources(gatewayId) {
      const routes = ports.routes();
      const route = routes.find(item => item.id === gatewayId);
      if (!route) return [];
      const otherDirectories: string[] = [];
      for (const other of routes) {
        if (other === route) continue;
        const directory = ports.directoryFor(other);
        if (directory) otherDirectories.push(directory);
      }
      return messageServiceHistorySources(ports.directoryFor(route), otherDirectories, ports.historyDirectories());
    }
  };
}

export function messageServiceHistorySources(routeDirectory: string | undefined, otherRouteDirectories: readonly string[], historyDirectories: readonly string[]): HistorySource[] {
  const directoryKey = (directory: string) => {
    const absolute = path.resolve(directory);
    return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
  };
  const sources = new Map(historyDirectories.map(directory => [directoryKey(directory), { directory, ownsRoute: false }]));
  if (!routeDirectory) return [...sources.values()];
  const routeKey = directoryKey(routeDirectory);
  const ownsRoute = !sources.has(routeKey) && !otherRouteDirectories.some(directory => directoryKey(directory) === routeKey);
  sources.delete(routeKey);
  return [{ directory: routeDirectory, ownsRoute }, ...sources.values()];
}
