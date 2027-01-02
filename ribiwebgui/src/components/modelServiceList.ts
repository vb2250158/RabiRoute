import type { LocalCliProvider } from "../localCliCatalog";
import { antigravityCliProviderId } from "../antigravityCliModelService";
import { cliModelLibraryMatches, type ApiModelLibraryRow } from "./modelLibraryPresentation";

const categories = [
  ["llm", "文本", "text", "mdi-chat-processing-outline"],
  ["image", "图片", "image", "mdi-image-outline"],
  ["video", "视频", "video", "mdi-video-outline"],
  ["tts", "语音合成", "text-to-speech", "mdi-account-voice"],
  ["asr", "语音识别", "speech recognition", "mdi-waveform"],
  ["speaker", "说话人识别", "speaker recognition", "mdi-account-search-outline"],
  ["audio", "音频", "audio", "mdi-waveform"],
  ["3d", "三维", "3D", "mdi-cube-outline"],
  ["embedding", "向量", "embedding", "mdi-vector-polyline"],
  ["other", "其他", "other", "mdi-cube-outline"],
] as const;

export type ModelServiceCount = { kind: string; count: number; label: string; icon: string };

export type ModelServiceRow = {
  id: string;
  name: string;
  api?: ApiModelLibraryRow;
  cli?: LocalCliProvider;
  counts: ModelServiceCount[];
  referenceCounts: ModelServiceCount[];
  references: number;
  visible: boolean;
};

function modelCounts(api: ApiModelLibraryRow | undefined, cli: LocalCliProvider | undefined, english: boolean) {
  const groups = new Map<string, Set<string>>();
  const referenceGroups = new Map<string, Set<string>>();
  function add(type: string | undefined, id: string, reference = false) {
    const kind = categories.some(([key]) => key === type) ? type! : "other";
    if (reference && groups.get(kind)?.has(id)) return;
    if (!reference) referenceGroups.get(kind)?.delete(id);
    const target = reference ? referenceGroups : groups;
    if (!target.has(kind)) target.set(kind, new Set());
    target.get(kind)!.add(id);
  }
  // Matched models are only a search preview. A workflow group can even hide them all.
  if (api?.catalog) {
    for (const model of api.catalog.allModels) add(model.kind, model.id, model.catalogReference);
  } else if (api?.modelId) add(api.kind, api.modelId, api.catalogReference);
  for (const model of cli?.models ?? []) add("llm", model.id);
  for (const model of cli?.imageModels ?? []) add("image", model.id);
  const workflow = api?.catalog?.workflows;
  const summarize = (source: Map<string, Set<string>>) => categories.flatMap(([kind, zh, en, icon]) => {
    const count = source.get(kind)?.size;
    if (!count) return [];
    const label = english ? `${en} ${workflow ? "workflow" : "model"}${count === 1 ? "" : "s"}`
      : `个${zh}${workflow ? "工作流" : "模型"}`;
    return [{ kind, count, label, icon }];
  });
  const referenceCounts = summarize(referenceGroups);
  return { counts: summarize(groups), referenceCounts, references: referenceCounts.reduce((sum, item) => sum + item.count, 0) };
}

export function modelServiceList(services: readonly ApiModelLibraryRow[], matches: readonly ApiModelLibraryRow[],
  providers: readonly LocalCliProvider[], search: string, english: boolean, focused = false) {
  const query = search.trim().toLocaleLowerCase();
  const match = (value: string) => value.toLocaleLowerCase().includes(query);
  const apiMatches = new Set(matches.map(row => row.id));
  const installed = new Map(providers.filter(cli => cli.installed).map(cli => [cli.id, cli]));
  const rows: ModelServiceRow[] = [];
  function append(api?: ApiModelLibraryRow, cli?: LocalCliProvider) {
    const title = api?.name ?? cli!.label;
    const name = title.replace(/\s+(API|CLI)$/i, "").trim() || title;
    const { counts, referenceCounts, references } = modelCounts(api, cli, english);
    const visible = !query || match(name) || counts.some(item => match(item.label))
      || (references > 0 && (match("仅供查看") || match("Reference only") || referenceCounts.some(item => match(item.label))))
      || Boolean(api && (apiMatches.has(api.id) || match("支持 API") || match("Supports API")))
      || Boolean(cli && (match("支持 CLI") || match("Supports CLI") || cliModelLibraryMatches(cli, query)
        || cli.imageModels?.some(model => match(model.id) || match(model.label))
        || (cli.id === antigravityCliProviderId && match("反重力"))));
    rows.push({ id: api?.id ?? "cli:" + cli!.id, name, api, cli, counts, referenceCounts, references, visible });
  }
  for (const api of services) {
    // Only the subscription family owns this CLI. User-named compatible connections stay independent.
    const cli = api.id === "api-family:codex" ? installed.get("codex")
      : api.id === "api-family:workbuddy" ? installed.get("workbuddy") : undefined;
    if (cli) installed.delete(cli.id);
    append(api, cli);
  }
  if (!focused) for (const cli of installed.values()) append(undefined, cli);
  return { rows, count: rows.filter(row => row.visible).length };
}
