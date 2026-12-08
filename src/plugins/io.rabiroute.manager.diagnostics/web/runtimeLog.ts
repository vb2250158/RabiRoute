const timestampPrefix = /^\[(\d{4}(?:\/\d{1,2}\/\d{1,2}|-\d{2}-\d{2})[ T]\d{1,2}:\d{2}:\d{2}(?:\.\d+)?Z?)\][ \t]*/;
const modulePrefix = /^\[([\p{L}][\p{L}\p{N}_.-]*(?: [\p{L}\p{N}_.-]+)*)\](?:\s|$)/u;
const sourcePrefix = /^\[([^\]\r\n]+)\](?:\s|$)/;
const rabiPluginId = /^io\.rabiroute\.(?:agent|endpoint|manager)\.[a-z0-9]+(?:[.-][a-z0-9]+)*$/;

export const unmarkedPlugin = "来源未标记";
export const napcatPlugin = "io.rabiroute.endpoint.napcat";

export function parseRuntimeLog(raw: string, napcatNames?: ReadonlySet<string>, pluginIds?: ReadonlySet<string>) {
  const timestamp = timestampPrefix.exec(raw);
  const message = raw.slice(timestamp?.[0].length ?? 0);
  const isError = /^ERR(?:\s|$)/.test(message);
  const source = isError ? message.slice(3).trimStart() : message;
  const tag = modulePrefix.exec(source)?.[1];
  const sourceName = sourcePrefix.exec(source)?.[1];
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

  const firstLine = message.split(/\r?\n/, 1)[0];
  const expandable = firstLine.length > 180 || firstLine.length !== message.length;
  return {
    time: timestamp?.[1] ?? "",
    module,
    pluginId,
    message,
    isError,
    preview: expandable ? firstLine.slice(0, 180).trimEnd() + "…" : message,
    expandable
  };
}

export function filterRuntimeLogs<T extends { module: string; pluginId: string }>(
  logs: readonly T[], modules: readonly string[], plugins: readonly string[]
): readonly T[] {
  if (!modules.length && !plugins.length) return logs;
  const selectedModules = new Set(modules);
  const selectedPlugins = new Set(plugins);
  return logs.filter(log => (!selectedModules.size || selectedModules.has(log.module))
    && (!selectedPlugins.size || selectedPlugins.has(log.pluginId)));
}
