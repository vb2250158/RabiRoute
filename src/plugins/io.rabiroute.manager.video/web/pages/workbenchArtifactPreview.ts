// §2.2: an artifact previewed inside the card. The bytes always come from the
// run-scoped endpoint — the browser cannot read a local path, and the owner
// re-checks ownership, root and hash on every read.
import { artifactKind, artifactKindIcons, type ArtifactKind } from "./workbenchCardView";

export type PreviewArtifact = { id: string; name: string; path: string; href: string; key?: string; sourceRunId?: string; textRoute?: string; existing?: boolean };

export type ArtifactPreviewChoice = { id: string; name: string; path: string; icon: string; artifact?: PreviewArtifact };

export type Preview =
  | { mode: "text"; url: string; kind: ArtifactKind }
  | { mode: "image"; url: string; kind: ArtifactKind }
  | { mode: "video"; url: string; kind: ArtifactKind }
  | { mode: "audio"; url: string; kind: ArtifactKind }
  | { mode: "none"; kind: ArtifactKind; reason: string };

/** Which renderer a card body should use; text needs a fetch, the rest can bind src. */
export function previewFor(artifact: PreviewArtifact | undefined, resolve: (href: string) => string): Preview {
  if (!artifact) return { mode: "none", kind: "other", reason: "还没有产物。" };
  const kind = artifactKind(artifact.path || artifact.name);
  const url = resolve(artifact.href);
  if (kind === "image") return { mode: "image", url, kind };
  if (kind === "video") return { mode: "video", url, kind };
  if (kind === "audio") return { mode: "audio", url, kind };
  if (kind === "text") return { mode: "text", url, kind };
  return { mode: "none", kind, reason: "这一类文件不提供内联预览，可用「下载」查看。" };
}

/** §2.2: the text shown in the card body, trimmed to the first few lines. */
export function previewText(source: string, lineLimit = 6) {
  const normalized = source.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const shown = lines.slice(0, lineLimit).join("\n");
  return { text: shown, truncated: lines.length > lineLimit };
}

export async function readFullArtifactText(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal, cache: "no-store" });
  if (!response.ok) throw new Error("无法读取本次运行的文本产物。");
  return response.text();
}

/** Verified files come first. Auxiliary files stay in the node's artifact list. */
export function artifactPreviewChoices(
  artifacts: readonly PreviewArtifact[],
  requirements: readonly { key?: unknown; path?: unknown; auxiliary?: unknown }[],
): ArtifactPreviewChoice[] {
  const auxiliaryKeys = new Set(requirements.filter(requirement => requirement.auxiliary === true).map(requirement => requirement.key));
  const presentKeys = new Set(artifacts.flatMap(artifact => artifact.key === undefined ? [] : [artifact.key]));
  const presentPaths = new Set(artifacts.filter(artifact => artifact.key === undefined).map(artifact => artifact.path));
  const choices: ArtifactPreviewChoice[] = artifacts.filter(artifact => !auxiliaryKeys.has(artifact.key)).map(artifact => ({
    id: artifact.id, name: artifact.name, path: artifact.path,
    icon: artifactKindIcons[artifactKind(artifact.path || artifact.name)], artifact,
  }));
  for (const [index, requirement] of requirements.entries()) {
    if (requirement.auxiliary === true) continue;
    const key = typeof requirement.key === "string" ? requirement.key : "";
    const path = typeof requirement.path === "string" ? requirement.path : "";
    if (presentKeys.has(key) || presentPaths.has(path)) continue;
    const name = path.split(/[\\/]/).at(-1) || key || `产物 ${index + 1}`;
    choices.push({ id: `requirement:${key || path}:${index}`, name, path, icon: artifactKindIcons[artifactKind(path || key)] });
  }
  return choices;
}

export function selectedArtifactPreview(
  choices: readonly ArtifactPreviewChoice[],
  selectedId?: string,
): ArtifactPreviewChoice | undefined {
  return choices.find(choice => choice.id === selectedId) ?? choices.find(choice => choice.artifact);
}
