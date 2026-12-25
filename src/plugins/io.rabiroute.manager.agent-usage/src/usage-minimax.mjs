import { DatabaseSync } from "node:sqlite";
import { event } from "./usage-readers.mjs";

// The v2 ledger has one entry per model call. A turn may contain many calls,
// and a task can have its own entries outside the visible conversation list.
export function readMiniMax(file, health, cutoff = 0) {
  const database = new DatabaseSync(file, { readOnly: true });
  const rows = [];
  try {
    const query = database.prepare(`
      SELECT id, ts, model, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, reasoning_tokens
      FROM local_runtime_token_usage WHERE ts >= ? ORDER BY ts, id`);
    for (const item of query.iterate(cutoff)) {
      const { id, ts, model, input_tokens: input, cache_read_tokens: cached, cache_write_tokens: written,
        output_tokens: output, reasoning_tokens: reasoning } = item;
      if ([ts, input, cached, written, output, reasoning].some(value => !Number.isSafeInteger(value) || value < 0)) {
        health.invalid++;
        continue;
      }
      // MiniMax stores both cache counters and reasoning separately.
      const row = event(id, ts, model, input + cached + written, cached, output + reasoning, written);
      if (row) rows.push(row);
    }
    return rows;
  } finally {
    database.close();
  }
}
