import { readPreview, writePreview } from "../readPreviewCache";

// Independently packaged pages can use this cache with older role-store runtimes.
type CatalogDevice = { deviceId: string; name: string };
const devicePreviewKey = ["role-catalog-computers"];
export function readRoleDevices(): CatalogDevice[] {
  return readPreview<CatalogDevice[]>(devicePreviewKey) ?? [];
}
export function rememberRoleDevices(devices: CatalogDevice[] | undefined): void {
  writePreview(devicePreviewKey, devices?.map(({ deviceId, name }) => ({ deviceId, name })));
}
