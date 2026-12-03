import type { AndroidDisplayDirectoryEntry, RabiLinkHomeDevice } from "../../../../../ribiwebgui/src/rabiLinkHomeClient";

/** A RabiLink phone as the device list needs it: identity plus a display name. */
export type PhoneDevice = RabiLinkHomeDevice & { displayName: string };

export function groupPhoneAdbBridges(phones: readonly Pick<PhoneDevice, "id">[], displays: readonly AndroidDisplayDirectoryEntry[]) {
  const phoneIds = new Set(phones.map(phone => phone.id));
  const byPhone = new Map<string, AndroidDisplayDirectoryEntry[]>();
  const standalone: AndroidDisplayDirectoryEntry[] = [];
  for (const entry of displays) {
    const id = entry.phoneDeviceId;
    if (!id || !phoneIds.has(id) || entry.target.surfaceId || !entry.capabilities.includes("adb.status")) {
      standalone.push(entry);
      continue;
    }
    let bridges = byPhone.get(id);
    if (!bridges) byPhone.set(id, bridges = []);
    bridges.push(entry);
  }
  return { byPhone, standalone };
}

/** Retain saved phone links from the former computer/phone tab layout. */
export function phoneDeepLink(query: Record<string, unknown>): string {
  if (typeof query.phoneId === "string") return query.phoneId;
  return query.deviceType === "phone" && typeof query.deviceId === "string" ? query.deviceId : "";
}
