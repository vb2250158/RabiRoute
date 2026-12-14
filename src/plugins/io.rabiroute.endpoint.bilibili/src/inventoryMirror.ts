import fs from "node:fs";
import path from "node:path";

/**
 * One Bilibili sign-in should feed every Rabi feature that uses that account.
 *
 * The inbox saves its session encrypted beside the route; the duplicate check and the video
 * submission read a separate file, which used to be written by hand when the old bilibili-mcp
 * project went away. Mirroring the credential here keeps a scan from leaving the two halves
 * out of step: after one sign-in, check and submission see the session the inbox got.
 */
export function resolveInventoryCredentialPath(
  env: Readonly<Record<string, string | undefined>> = process.env
): string {
  const explicit = String(env.RABIROUTE_BILIBILI_INVENTORY_CREDENTIAL ?? "").trim();
  if (explicit) return explicit;
  const dataRoot = String(env.RABIROUTE_DATA_ROOT ?? "").trim()
    || path.join(env.LOCALAPPDATA || env.USERPROFILE || env.HOME || "", "RabiRoute", "data");
  return path.join(dataRoot, "bilibili-inventory", "credential.json");
}

type InventoryCredential = Readonly<{ uid: string; sessdata: string; biliJct?: string }>;

/**
 * Write the shared credential file. `bili_jct` is kept from the previous file when the scan
 * did not return it, because that token is what the submission needs and a manual edit only
 * carries SESSDATA. Returns whether the file is now in sync.
 */
export function writeInventoryCredential(
  credential: InventoryCredential,
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  const target = resolveInventoryCredentialPath(env);
  try {
    let biliJct = credential.biliJct ?? "";
    if (!biliJct) {
      try {
        const previous = JSON.parse(fs.readFileSync(target, "utf8")) as Record<string, unknown>;
        const previousUid = String(previous.dedeuserid ?? previous.DedeUserID ?? "");
        if (previousUid === credential.uid) biliJct = String(previous.bili_jct ?? previous.biliJct ?? "");
      } catch { /* no readable previous file */ }
    }
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    const payload = { sessdata: credential.sessdata, bili_jct: biliJct, dedeuserid: credential.uid };
    fs.writeFileSync(target, JSON.stringify(payload) + "\n", { mode: 0o600 });
    return true;
  } catch { return false; }
}
