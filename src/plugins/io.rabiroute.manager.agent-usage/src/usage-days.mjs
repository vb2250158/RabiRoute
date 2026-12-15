import { dayStart, DAY_MS } from "./usage-range.mjs";

// Codex and DSH include the timestamp in the request key. Their duplicates
// always fall on the same day. Other readers deduplicate across the full query.
export function createUsageDays(database) {
  database.exec(`CREATE TABLE IF NOT EXISTS usage_days (
    start INTEGER NOT NULL, end INTEGER NOT NULL, totals TEXT NOT NULL,
    PRIMARY KEY(start, end)
  )`);
  const cached = database.prepare("SELECT totals FROM usage_days WHERE start = ? AND end = ?");
  const save = database.prepare("INSERT OR REPLACE INTO usage_days VALUES (?, ?, ?)");
  const invalidate = database.prepare("DELETE FROM usage_days WHERE end > ? AND start <= ?");
  const span = database.prepare("SELECT min(time) AS low, max(time) AS high FROM usage WHERE path = ?");
  const aggregate = database.prepare(`SELECT agent, model, SUM(input) AS input, SUM(cached) AS cached,
    SUM(output) AS output, SUM(written) AS cacheWrite, COUNT(*) AS requests
    FROM (SELECT agent, MAX(model) AS model, input, cached, output, written
          FROM usage WHERE time >= ? AND time < ? AND agent IN ('Codex', 'DSH')
          GROUP BY agent, request)
    GROUP BY agent, model`);

  return {
    invalidate(path, events, append) {
      let low = Infinity, high = -Infinity;
      if (!append) {
        const previous = span.get(path);
        if (previous.low != null) ({ low, high } = previous);
      }
      for (const { time } of events) {
        low = Math.min(low, time);
        high = Math.max(high, time);
      }
      if (low <= high) invalidate.run(low, high);
    },
    *read(range, formatter) {
      let start = range.start;
      for (let date = Date.parse(range.from); date <= Date.parse(range.to); date += DAY_MS) {
        const day = new Date(date).toISOString().slice(0, 10);
        const end = day === range.to ? range.end : dayStart(new Date(date + DAY_MS).toISOString().slice(0, 10), formatter);
        if (start >= end) continue;
        const hit = cached.get(start, end);
        const rows = hit ? JSON.parse(hit.totals) : aggregate.all(start, end);
        if (!hit) save.run(start, end, JSON.stringify(rows));
        for (const row of rows) yield { ...row, day };
        start = end;
      }
    }
  };
}
