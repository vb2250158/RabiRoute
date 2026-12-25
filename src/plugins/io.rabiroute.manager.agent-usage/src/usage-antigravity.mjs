import { basename, dirname } from "node:path";
import { event, logEvents } from "./usage-readers.mjs";

const counter = value => Number.isSafeInteger(value) && value >= 0;

export async function readAntigravity(file, health) {
  // Both transcript variants replay the same steps under <session>/.system_generated/logs.
  const session = basename(dirname(dirname(dirname(file))));
  const rows = new Map();
  for await (const row of logEvents(file, /"source"\s*:\s*"MODEL"/, health)) {
    if (row?.source !== "MODEL") continue;
    const { step_index: step, input_tokens: input, cache_read_tokens: cached = 0, output_tokens: output } = row;
    if (input === undefined && output === undefined && row.status !== "DONE") continue;
    // Older transcripts can contain completed replies without any usage data.
    if (!counter(step) || !counter(input) || !counter(cached) || !counter(output) || !counter(input + cached)) {
      health.invalid++;
      continue;
    }
    // Antigravity reports uncached input separately from cache reads.
    const item = event([session, step].join(":"), row.created_at, row.model, input + cached, cached, output);
    if (item) rows.set(item.key, item);
    else health.invalid++;
  }
  return [...rows.values()];
}
