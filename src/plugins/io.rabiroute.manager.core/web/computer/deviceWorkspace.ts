/** Browser-local view preferences, independent of device permissions and runtime selection. */
export type DeviceView = { list: boolean; pins: string[] };

export function deviceViewKey(host: string | undefined, account: string | undefined): string | undefined {
  return host ? "rabiroute.device-view.v1:" + JSON.stringify([host, account || ""]) : undefined;
}

export function parseDeviceView(raw: string | null): DeviceView {
  try {
    const saved = raw && JSON.parse(raw);
    if (saved && Array.isArray(saved.pins)) {
      const ids = saved.pins.filter((id: unknown): id is string =>
        typeof id === "string" && /^(computer|phone|display|glasses):.+/.test(id));
      return { list: saved.list === true, pins: [...new Set<string>(ids)] };
    }
  } catch { /* A corrupt display preference must not block device access. */ }
  return { list: false, pins: [] };
}

export function pinDevicesFirst<T extends { key: string }>(rows: readonly T[], pins: string[]): readonly T[] {
  if (!pins.length) return rows;
  const rank = new Map(pins.map((key, index) => [key, index]));
  // Preserve the default online, recent activity and name order within the other devices.
  return [...rows].sort((a, b) => (rank.get(a.key) ?? pins.length) - (rank.get(b.key) ?? pins.length));
}

export function updateDevicePin(pins: string[], key: string): string[] {
  return pins.includes(key) ? pins.filter(pin => pin !== key) : [key, ...pins];
}

export function deviceMatches(query: string, fields: (string | undefined)[]): boolean {
  const words = query.trim().toLocaleLowerCase().split(/\s+/);
  return words.every(word => fields.some(field => field?.toLocaleLowerCase().includes(word)));
}
