import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";

export type ShortcutResource = { name: string; digest: string; bytes: number };
export type ShortcutAttachment = { name: string; content: string };
export type Png = { width: number; height: number; data: Buffer };
const allowedName = /^[a-z0-9][a-z0-9._-]{0,69}\.(?:js|png)$/i;
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
// Workers and WASM load sibling assets from their installed packages.
const packageRoot = process.env.RABIROUTE_PACKAGE_ROOT;
export const requireShortcutRuntime = createRequire(packageRoot && path.isAbsolute(packageRoot)
  ? path.join(packageRoot, "package.json") : import.meta.url);

function resourceFault(message: string) {
  return Object.assign(Error(message), { status: 400, errorCode: "SHORTCUT_RESOURCE_INVALID" });
}

export function decodeShortcutPng(encoded: Buffer): Png {
  if (encoded.length < 33 || !encoded.subarray(0, 8).equals(signature) || encoded.length > 12 * 1024 ** 2) throw resourceFault("Expected a PNG image.");
  const width = encoded.readUInt32BE(16), height = encoded.readUInt32BE(20);
  if (!width || !height || width * height > 8_500_000) throw resourceFault("Image exceeds the pixel budget.");
  const { PNG } = requireShortcutRuntime("pngjs") as { PNG: { sync: { read(data: Buffer): Png } } };
  return PNG.sync.read(encoded);
}

function digest(data: Buffer) { return createHash("sha256").update(data).digest("hex"); }

export function parseShortcutAttachment(attachment: ShortcutAttachment) {
  if (!allowedName.test(attachment.name)) throw resourceFault("Use a simple .js or .png filename.");
  const png = attachment.name.toLowerCase().endsWith(".png");
  if (png && !/^[a-z0-9+/]+={0,2}$/i.test(attachment.content)) throw resourceFault("PNG content must be Base64.");
  const data = Buffer.from(attachment.content, png ? "base64" : "utf8");
  if (!data.length || data.length > (png ? 2 * 1024 ** 2 : 96 * 1024)) throw resourceFault("Resource exceeds its size limit.");
  if (png) decodeShortcutPng(data);
  return { manifest: { name: attachment.name, digest: digest(data), bytes: data.length }, data };
}

async function resourceDirectory(group: string, create = false) {
  const directory = path.join(group, "assets");
  if (create) await fs.mkdir(directory, { recursive: true });
  if (!(await fs.lstat(directory)).isDirectory()) throw resourceFault("Shortcut assets must be a regular directory.");
  return directory;
}

function artifactFile(directory: string, resource: ShortcutResource) {
  if (!allowedName.test(resource.name) || !/^[a-f0-9]{64}$/.test(resource.digest)) throw resourceFault("Invalid resource reference.");
  return path.join(directory, `${resource.digest}-${resource.name}`);
}

export async function readShortcutResource(group: string, resource: ShortcutResource): Promise<Buffer> {
  const file = artifactFile(await resourceDirectory(group), resource);
  const info = await fs.lstat(file);
  if (!info.isFile() || info.nlink !== 1 || info.size !== resource.bytes || info.size > 2 * 1024 ** 2) throw resourceFault("Shortcut resource size changed.");
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.ino !== info.ino || stat.dev !== info.dev || stat.nlink !== 1 || stat.size !== resource.bytes) throw resourceFault("Shortcut resource changed.");
    const data = await handle.readFile();
    if (digest(data) !== resource.digest) throw resourceFault("Shortcut resource hash changed.");
    return data;
  } finally { await handle.close(); }
}

export async function writeShortcutResource(group: string, parsed: ReturnType<typeof parseShortcutAttachment>) {
  const file = artifactFile(await resourceDirectory(group, true), parsed.manifest);
  const audit = (outcome: "committed" | "failed") => {
    const id = digest(Buffer.from(file));
    recordDataMutationAudit({ group: "persona", event: "role_shortcut_attachment_write", owner: "persona-shortcut",
      action: "publish-attachment", target: { type: "shortcut-attachment", id }, dataSource: { kind: "file", id }, outcome });
  };
  try { await fs.writeFile(file, parsed.data, { flag: "wx" }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      await readShortcutResource(group, parsed.manifest);
      return;
    }
    audit("failed");
    throw error;
  }
  audit("committed");
}

export function matchShortcutTemplate(value: unknown, template: Buffer, threshold: number) {
  const result = value as { capture?: { data?: string; mimeType?: string; source?: unknown }; data?: string; mimeType?: string; source?: unknown } | undefined;
  const frame = result?.capture ?? result;
  if (frame?.mimeType !== "image/png" || typeof frame.data !== "string") throw resourceFault("The earlier step did not return a PNG screenshot.");
  const image = decodeShortcutPng(Buffer.from(frame.data, "base64"));
  const pattern = decodeShortcutPng(template);
  const cols = image.width - pattern.width + 1, rows = image.height - pattern.height + 1;
  if (cols < 1 || rows < 1) return { state: "not-matched", score: 0 };
  if (cols * rows > 2_500_000 || pattern.width * pattern.height > 160_000) throw resourceFault("Choose a smaller image search region.");
  const stride = Math.max(1, Math.floor(Math.sqrt(pattern.width * pattern.height / 64)));
  const samples: { x: number; y: number; color: number }[] = [];
  for (let y = 0; y < pattern.height; y += stride) for (let x = 0; x < pattern.width; x += stride) {
    const index = (y * pattern.width + x) * 4;
    if (pattern.data[index + 3] >= 128) samples.push({ x, y, color: pattern.data.readUIntBE(index, 3) });
  }
  if (!samples.length) throw resourceFault("The template has no visible sampling points.");
  let best = Infinity, left = 0, top = 0, ties = false;
  const pixels = image.data;
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    let delta = 0;
    for (const point of samples) {
      const i = ((y + point.y) * image.width + x + point.x) * 4;
      delta += Math.abs(pixels[i] - (point.color >> 16)) + Math.abs(pixels[i + 1] - ((point.color >> 8) & 255)) + Math.abs(pixels[i + 2] - (point.color & 255));
      if (delta > best) break;
    }
    if (delta < best) { best = delta; left = x; top = y; ties = false; }
    else if (delta === best && Math.max(Math.abs(left - x), Math.abs(top - y)) >= 3) ties = true;
  }
  const score = 1 - best / (765 * samples.length);
  if (score < threshold) return { state: "not-matched", score };
  if (ties) return { state: "ambiguous", score };
  return { state: "matched", score, x: left + Math.floor(pattern.width / 2), y: top + Math.floor(pattern.height / 2),
    bounds: { x: left, y: top, width: pattern.width, height: pattern.height }, source: frame.source };
}
