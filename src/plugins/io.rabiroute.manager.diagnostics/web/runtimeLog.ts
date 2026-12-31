const timestampPrefix = /^\[(\d{4}(?:\/\d{1,2}\/\d{1,2}|-\d{2}-\d{2})[ T]\d{1,2}:\d{2}:\d{2}(?:\.\d+)?Z?)\][ \t]*/;
const modulePrefix = /^\[([\p{L}][\p{L}\p{N}_.-]*(?: [\p{L}\p{N}_.-]+)*)\](?:\s|$)/u;
const sourcePrefix = /^\[([^\]\r\n]+)\](?:\s|$)/;
const rabiPluginId = /^io\.rabiroute\.(?:agent|endpoint|manager)\.[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
const severityPrefix = /^(?:\[(ERR(?:OR)?|WARN(?:ING)?)\]|(ERR(?:OR)?|WARN(?:ING)?))(?=\s|$)/;
export type RuntimeLogScope = "all" | "attention" | "normal";

export const unmarkedPlugin = "来源未标记";
export const napcatPlugin = "io.rabiroute.endpoint.napcat";

export function parseRuntimeLog(raw: string, napcatNames?: ReadonlySet<string>, pluginIds?: ReadonlySet<string>) {
  const timestamp = timestampPrefix.exec(raw);
  const message = raw.slice(timestamp?.[0].length ?? 0);
  // Only trust an explicit level in the log header. A payload can itself quote errors.
  const prefix = severityPrefix.exec(message);
  const source = prefix ? message.slice(prefix[0].length).trimStart() : message;
  const tag = modulePrefix.exec(source)?.[1];
  const header = sourcePrefix.exec(source);
  const sourceName = header?.[1];
  const level = prefix ?? (header ? severityPrefix.exec(source.slice(header[0].length).trimStart()) : null);
  const isError = !!level?.[0].includes("ERR");
  const isWarning = !!level?.[0].includes("WARN");
  let pluginId = unmarkedPlugin;
  if (sourceName && (pluginIds?.has(sourceName) || rabiPluginId.test(sourceName))) {
    pluginId = sourceName;
  } else if (sourceName && napcatNames?.has(sourceName)) {
    pluginId = napcatPlugin;
  }

  let module = tag?.replace(/ \d+$/, "") ?? "其他";
  if (!tag && /^(?:RABIROUTE_GATEWAY_|READY\s+generation=|starting pid=|exited code=|Gateway\s)/.test(source)) {
    module = "Gateway";
  }

  const payload = header && (tag || pluginId !== unmarkedPlugin)
    ? source.slice(header[0].length).replace(severityPrefix, "").trimStart() : source;
  const summary = (payload || message).split(/\r?\n/, 1)[0];
  const firstLine = message.split(/\r?\n/, 1)[0];
  const expandable = firstLine.length > 180 || firstLine.length !== message.length;
  return {
    time: timestamp?.[1] ?? "",
    module,
    pluginId,
    message,
    isError,
    isWarning,
    sourceName: tag || (pluginId !== unmarkedPlugin ? sourceName : undefined),
    summary: summary.length > 180 || summary !== (payload || message) ? summary.slice(0, 180).trimEnd() + "…" : summary,
    preview: expandable ? firstLine.slice(0, 180).trimEnd() + "…" : message,
    expandable
  };
}

// Called only when the filtered list has no rows. The page renders the error and retry separately.
export function runtimeLogPlaceholder(state: { total: number; hasFilters: boolean; loading: boolean; error: string }) {
  if (!state.total && state.loading) return "loading";
  if (!state.total && state.error) return "failed";
  return state.hasFilters ? "filtered" : "empty";
}

type FilterableLog = {
  module: string; pluginId: string; message?: string; time?: string;
  isError?: boolean; isWarning?: boolean;
};

export function filterRuntimeLogs<T extends FilterableLog>(
  logs: readonly T[], modules: readonly string[], plugins: readonly string[],
  scope: RuntimeLogScope = "all", query = "", pluginTitle?: (pluginId: string) => string,
): readonly T[] {
  const term = query.trim().toLowerCase();
  if (!modules.length && !plugins.length && !term && scope === "all") return logs;
  const selectedModules = new Set(modules);
  const selectedPlugins = new Set(plugins);
  return logs.filter(log => {
    if (selectedModules.size && !selectedModules.has(log.module)) return false;
    if (selectedPlugins.size && !selectedPlugins.has(log.pluginId)) return false;
    if (scope !== "all" && (scope === "attention") !== !!(log.isError || log.isWarning)) return false;
    return !term || [log.message, log.time, log.module, log.pluginId, pluginTitle?.(log.pluginId)]
      .some(value => value?.toLowerCase().includes(term));
  });
}
