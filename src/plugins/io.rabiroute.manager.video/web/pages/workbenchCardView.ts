// Card badges and the merged input list. Pure so the canvas can stay declarative
// and the two input sources can be reasoned about without a browser.
import type { FlowNode } from "./workbenchEditor";

/** The empty card describes its configured execution mode, never an invented result. */
export function emptyTextCard(node: FlowNode): string {
  if (node.kind === "web-search") return node.config.query || "填写搜索词，或连接上游文本";
  if (node.config.apiModelId) return "文本 · API 模式";
  if (node.config.cli) return "文本 · CLI 模式";
  return node.config.agentBindingKey || node.config.target ? "文本 · Agent 会话" : "双击编辑文本";
}

export type ArtifactKind = "text" | "image" | "video" | "audio" | "other";

const extensions: Record<string, ArtifactKind> = {
  txt: "text", md: "text", json: "text", jsonl: "text", ndjson: "text", csv: "text", tsv: "text", log: "text",
  yml: "text", yaml: "text", xml: "text", html: "text", srt: "text", vtt: "text", py: "text", js: "text", ts: "text",
  png: "image", jpg: "image", jpeg: "image", webp: "image", gif: "image", bmp: "image", svg: "image", avif: "image",
  mp4: "video", mov: "video", webm: "video", mkv: "video", avi: "video", m4v: "video",
  wav: "audio", mp3: "audio", m4a: "audio", flac: "audio", ogg: "audio", aac: "audio", opus: "audio",
};

export const artifactKindIcons: Record<ArtifactKind, string> = {
  text: "mdi-format-text",
  image: "mdi-image-outline",
  video: "mdi-video-outline",
  audio: "mdi-music-note-outline",
  other: "mdi-file-outline",
};

/** The path decides the icon. An unknown extension uses the generic file icon. */
export function artifactKind(value: string | undefined): ArtifactKind {
  if (!value) return "other";
  const match = /\.([a-z0-9]+)(?:$|[?#])/i.exec(value);
  return match ? extensions[match[1]!.toLowerCase()] ?? "other" : "other";
}

export type ArtifactLike = { key?: string; path?: string };

/** One icon per artifact: a card that writes three files shows three icons. */
export function artifactBadge(artifacts: readonly ArtifactLike[]) {
  const kinds = artifacts.map(artifact => artifactKind(artifact.path ?? artifact.key));
  return { count: artifacts.length, kinds, icons: kinds.map(kind => artifactKindIcons[kind]) };
}

export type MergedInput = {
  from: string;
  title: string;
  kind: "material" | "text";
  artifactKeys: readonly string[];
  artifactKinds: readonly ArtifactKind[];
};

/**
 * The canvas used to render material links and text links as two separate chip
 * rows; one card can receive both from the same upstream node. Merge by source
 * so a single row explains everything that card will consume at run time.
 *
 * `artifactKeys` are declaration keys such as `result-1`, not file paths, so the
 * producer's requirements are the only place the real type can come from.
 */
export function mergedInputs(input: {
  material: readonly { from: string; sourceTitle: string; artifactKeys: readonly string[] }[];
  text: readonly { id: string; title: string }[];
  pathByKey?: (sourceId: string, artifactKey: string) => string | undefined;
}): MergedInput[] {
  const rows = new Map<string, MergedInput>();
  const kindOf = (sourceId: string, key: string): ArtifactKind => {
    const path = input.pathByKey?.(sourceId, key);
    return path ? artifactKind(path) : artifactKind(key);
  };
  for (const link of input.material) {
    const current = rows.get(link.from);
    const artifactKeys = [...new Set([...(current?.artifactKeys ?? []), ...link.artifactKeys])];
    rows.set(link.from, {
      from: link.from,
      title: current?.title ?? link.sourceTitle,
      kind: "material",
      artifactKeys,
      artifactKinds: artifactKeys.map(key => kindOf(link.from, key)),
    });
  }
  for (const source of input.text) {
    const current = rows.get(source.id);
    if (current) continue;
    rows.set(source.id, { from: source.id, title: source.title, kind: "text", artifactKeys: [], artifactKinds: ["text"] });
  }
  return [...rows.values()];
}

/**
 * Counts and type icons shown on the two corners of a card.
 *
 * A card that has not run yet still declares what it will produce, and those
 * declarations carry a path, so the corner can show the real type before the
 * files are created.
 */
export function cardBadges(node: FlowNode | undefined, outputs: readonly ArtifactLike[], inputs: readonly MergedInput[]) {
  const declared = (node?.requirements ?? []).map(requirement => ({
    key: typeof requirement?.key === "string" ? requirement.key : undefined,
    path: typeof requirement?.path === "string" ? requirement.path : undefined,
  }));
  const output = artifactBadge(outputs.length ? outputs : declared);
  const inputIcons = inputs.flatMap(row => row.artifactKinds).map(kind => artifactKindIcons[kind]);
  return {
    outputCount: output.count,
    outputIcons: output.icons,
    inputCount: inputIcons.length,
    inputIcons,
  };
}
