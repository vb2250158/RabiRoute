import fs from "node:fs";
import path from "node:path";
import { roleLifecyclePresentation } from "../roleLifecycle.js";
import { readPersonaAvatar } from "../plugins/io.rabiroute.manager.persona/src/personaAvatar.js";
import { sanitizeRoleId } from "../shared/routeIdentity.js";
import { normalizePersonaFile, roleFilePath, roleFolderPath } from "../shared/routePaths.js";

export type RouteCatalogPersonaPresentation = Readonly<{
  archivedAt?: string | null;
  lifecycleError?: string;
  rolesRoot: string;
  roleId: string;
  isPersona: boolean;
  displayName: string;
  avatarConfigured: boolean;
  avatarVersion?: string;
  files: readonly RouteCatalogPersonaFilePresentation[];
  speech: RouteCatalogPersonaSpeechPresentation;
}>;

export type RouteCatalogPersonaFilePresentation = Readonly<{
  fileName: string;
  exists: boolean;
  title: string;
  content: string;
  contentTruncated: boolean;
  errorCode?: "PERSONA_FILE_UNAVAILABLE";
}>;

export type RouteCatalogPersonaSpeechPresentation = Readonly<{
  voiceReady: boolean;
  defaultModel?: string;
  language?: string;
  instructions?: string;
  speed?: number;
  voiceStyleSummary?: string;
}>;

function safePersonaDisplayName(value: string, fallback: string): string {
  const compact = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return compact.replace(/(?:\s*[-—–:：]\s*)?(?:角色提示词|角色)$/u, "").trim().slice(0, 80) || fallback;
}

const PERSONA_CONTENT_MAX_BYTES = 1024 * 1024;

function personaMarkdownTitle(content: string): string {
  for (const line of content.split(/\r?\n/)) {
    const text = line.trim().replace(/^\uFEFF/, "");
    if (text.startsWith("# ")) return text.slice(2).trim();
    if (text) return "";
  }
  return "";
}

function readPersonaFilePresentation(
  rolesRoot: string,
  roleId: string,
  roleFile: string
): RouteCatalogPersonaFilePresentation {
  const fileName = normalizePersonaFile(roleFile);
  const target = roleFilePath(rolesRoot, roleId, fileName);
  let handle: number | undefined;
  try {
    handle = fs.openSync(target, "r");
    const stat = fs.fstatSync(handle);
    if (!stat.isFile()) throw new Error("not a file");
    const byteLimit = Math.min(stat.size, PERSONA_CONTENT_MAX_BYTES);
    const buffer = Buffer.alloc(byteLimit);
    const bytesRead = byteLimit > 0 ? fs.readSync(handle, buffer, 0, byteLimit, 0) : 0;
    const content = buffer.toString("utf8", 0, bytesRead);
    return Object.freeze({
      fileName,
      exists: true,
      title: personaMarkdownTitle(content),
      content,
      contentTruncated: stat.size > PERSONA_CONTENT_MAX_BYTES
    });
  } catch {
    return Object.freeze({
      fileName,
      exists: false,
      title: "",
      content: "",
      contentTruncated: false,
      errorCode: "PERSONA_FILE_UNAVAILABLE"
    });
  } finally {
    if (handle !== undefined) {
      try { fs.closeSync(handle); } catch { /* child process owns this bounded read */ }
    }
  }
}

function optionalString(value: unknown): string | undefined {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || undefined;
}

function personaSpeechPresentation(roleDir: string): RouteCatalogPersonaSpeechPresentation {
  const voiceRoot = path.join(roleDir, "voice");
  const profilePath = path.join(voiceRoot, "voice-profile.json");
  let profile: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(profilePath, "utf8").replace(/^\uFEFF/, ""));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      profile = parsed as Record<string, unknown>;
    }
  } catch { /* missing or malformed private voice metadata remains unavailable */ }
  const speed = Number(profile.speed);
  return Object.freeze({
    voiceReady: fs.existsSync(profilePath) || fs.existsSync(path.join(voiceRoot, "voice-index.json")),
    ...(optionalString(profile.default_model ?? profile.defaultModel) ? {
      defaultModel: optionalString(profile.default_model ?? profile.defaultModel)
    } : {}),
    ...(optionalString(profile.language) ? { language: optionalString(profile.language) } : {}),
    ...(optionalString(profile.instructions) ? { instructions: optionalString(profile.instructions) } : {}),
    ...(Number.isFinite(speed) ? { speed } : {}),
    ...(optionalString(profile.voice_style_summary ?? profile.voiceStyleSummary) ? {
      voiceStyleSummary: optionalString(profile.voice_style_summary ?? profile.voiceStyleSummary)
    } : {})
  });
}

export function personaPresentation(
  rolesRoot: string,
  roleId: string,
  isPersona: boolean,
  roleFiles: Iterable<string>
): RouteCatalogPersonaPresentation {
  const roleDir = roleFolderPath(rolesRoot, roleId);
  const files = Object.freeze([...new Set([...roleFiles].map(file => normalizePersonaFile(file)))]
    .sort((a, b) => a.localeCompare(b))
    .map(file => readPersonaFilePresentation(rolesRoot, roleId, file)));
  const personaFile = files.find(file => file.fileName.toLowerCase() === "persona.md");
  let displayName = roleId;
  if (isPersona && personaFile?.title) displayName = safePersonaDisplayName(personaFile.title, roleId);
  const avatar = isPersona ? readPersonaAvatar(roleDir) : { configured: false };
  return Object.freeze({
    rolesRoot: path.resolve(rolesRoot),
    roleId,
    isPersona,
    ...roleLifecyclePresentation(roleDir),
    displayName,
    avatarConfigured: avatar.configured,
    ...(avatar.version ? { avatarVersion: avatar.version } : {}),
    files,
    speech: personaSpeechPresentation(roleDir)
  });
}

export function readRouteCatalogPersona(
  rolesRoot: string,
  roleId: string,
  roleFiles: readonly string[]
): RouteCatalogPersonaPresentation {
  if (!sanitizeRoleId(roleId) || sanitizeRoleId(roleId) !== roleId) throw new Error("Invalid startup role identity.");
  let isPersona = false;
  try {
    isPersona = fs.statSync(roleFilePath(rolesRoot, roleId, "persona.md")).isFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return personaPresentation(rolesRoot, roleId, isPersona, isPersona ? ["persona.md", ...roleFiles] : roleFiles);
}
