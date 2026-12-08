const timestampPrefix = /^\[(\d{4}(?:\/\d{1,2}\/\d{1,2}|-\d{2}-\d{2})[ T]\d{1,2}:\d{2}:\d{2}(?:\.\d+)?Z?)\][ \t]*/;
const modulePrefix = /^\[([\p{L}][\p{L}\p{N}_.-]*(?: [\p{L}\p{N}_.-]+)*)\](?:\s|$)/u;

export function parseRuntimeLog(raw: string) {
  const timestamp = timestampPrefix.exec(raw);
  const message = raw.slice(timestamp?.[0].length ?? 0);
  const isError = /^ERR(?:\s|$)/.test(message);
  const source = isError ? message.slice(3).trimStart() : message;
  const tag = modulePrefix.exec(source)?.[1];

  let module = tag?.replace(/ \d+$/, "") ?? "其他";
  if (!tag && /^(?:RABIROUTE_GATEWAY_|READY\s+generation=|starting pid=|exited code=|Gateway\s)/.test(source)) {
    module = "Gateway";
  }

  const firstLine = message.split(/\r?\n/, 1)[0];
  const expandable = firstLine.length > 180 || firstLine.length !== message.length;
  return {
    time: timestamp?.[1] ?? "",
    module,
    message,
    isError,
    preview: expandable ? firstLine.slice(0, 180).trimEnd() + "…" : message,
    expandable
  };
}
