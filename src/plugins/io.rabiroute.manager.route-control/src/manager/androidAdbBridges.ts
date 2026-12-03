import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { AndroidAdbControl } from "./androidAdbControl.js";
import type { DeviceComputerPort } from "./deviceControlOperations.js";

type BridgeConfig = { id: string; name: string; serial: string; adb: string; aapt?: string; phoneDeviceId?: string; phoneModel?: string };
const kind = "android-display";
const configPath = "data/android-adb-bridges.json";

function bridgeConfig(value: unknown): value is BridgeConfig {
  if (!value || typeof value !== "object") return false;
  const row = value as BridgeConfig;
  return typeof row.id === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(row.id) &&
    typeof row.name === "string" && Boolean(row.name.trim()) && row.name.length <= 160 &&
    typeof row.serial === "string" && /^[A-Za-z0-9._:\[\]-]{1,128}$/.test(row.serial) &&
    typeof row.adb === "string" && isAbsolute(row.adb) && (row.aapt === undefined || (typeof row.aapt === "string" && isAbsolute(row.aapt))) &&
    (row.phoneDeviceId === undefined || (typeof row.phoneDeviceId === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(row.phoneDeviceId))) &&
    (row.phoneModel === undefined || (row.phoneDeviceId !== undefined && typeof row.phoneModel === "string" &&
      Boolean(row.phoneModel.trim()) && row.phoneModel.length <= 160 && !/[\n\r\0]/.test(row.phoneModel)));
}

/** Adds ADB operations at the bridge owner and uses the existing Android peer routing for other owners. */
export function withAndroidAdbBridges(computer: DeviceComputerPort | undefined, root: string, lifecycle: AbortSignal) {
  const original = computer?.androidDisplays;
  const retirement = new AbortController();
  const lifetime = lifecycle ? AbortSignal.any([lifecycle, retirement.signal]) : retirement.signal;
  const bridges = new Map<string, { name: string; controller: AndroidAdbControl; phoneDeviceId?: string }>();
  const phoneModels = new Map<string, string>();
  let invalid = false;
  try {
    const rows: unknown = JSON.parse(readFileSync(join(root, configPath), "utf8").replace(/^\uFEFF/, ""));
    if (!Array.isArray(rows)) throw new TypeError("Expected a list of authorized Android ADB bridges.");
    const serials = new Set<string>();
    for (const row of rows) {
      if (!bridgeConfig(row) || bridges.has(row.id) || serials.has(row.serial)) {
        invalid = true;
        continue;
      }
      serials.add(row.serial);
      bridges.set(row.id, { name: row.name, controller: new AndroidAdbControl(row, lifetime), phoneDeviceId: row.phoneDeviceId });
      if (row.phoneDeviceId && row.phoneModel && !phoneModels.has(row.phoneDeviceId)) {
        phoneModels.set(row.phoneDeviceId, row.phoneModel.trim());
      }
    }
  } catch (error) {
    invalid = (error as NodeJS.ErrnoException).code !== "ENOENT";
  }

  const port: DeviceComputerPort | undefined = computer && {
    ...computer,
    phoneModel: deviceId => phoneModels.get(deviceId),
    androidDisplays: {
      async list(signal, ownedOnly) {
        const [existing, local] = await Promise.all([
          original?.list(signal, ownedOnly) ?? { targets: [], sourceErrors: [] },
          Promise.all([...bridges].map(async ([bridgeId, { controller, name, phoneDeviceId }]) => ({
            name, online: await controller.online(signal), capabilities: [...controller.capabilities], target: { kind, bridgeId },
            ...(phoneDeviceId ? { phoneDeviceId } : {})
          })))
        ]);
        for (const row of local) {
          const bridge = existing.targets.find(entry => {
            const target = entry.target as { bridgeId?: string; ownerDeviceId?: string; surfaceId?: string } | undefined;
            return target?.bridgeId === row.target.bridgeId && !target.surfaceId && !target.ownerDeviceId;
          });
          if (bridge) row.capabilities.push(...(bridge.capabilities as string[]));
        }
        const replacements = new Set(local.map(row => row.target.bridgeId));
        const remaining = existing.targets.filter(entry => {
          const target = entry.target as { bridgeId: string; ownerDeviceId?: string; surfaceId?: string };
          return target.ownerDeviceId || target.surfaceId || !replacements.has(target.bridgeId);
        });
        signal?.throwIfAborted();
        return { targets: [...remaining, ...local], sourceErrors: [...existing.sourceErrors,
          ...(invalid ? [{ source: "android-adb", message: "Check " + configPath + "." }] : [])] };
      },
      async execute(target, body, label, signal, request) {
        if (!target.ownerDeviceId && !target.surfaceId && String(body.action).startsWith("adb.")) {
          const bridge = bridges.get(target.bridgeId);
          if (bridge) return bridge.controller.execute(body, signal);
        } else if (original) return original.execute(target, body, label, signal, request);
        return { status: 404, body: { code: -1, errorCode: "ANDROID_ADB_ACTION_UNAVAILABLE",
          message: "Choose an Android bridge that advertises the requested action." } };
      }
    }
  };
  return { port, stop: async () => {
    retirement.abort();
    await Promise.allSettled([...bridges.values()].map(bridge => bridge.controller.stop()));
  } };
}
