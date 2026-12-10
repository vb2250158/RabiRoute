import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dayFormatter, dayKey, DAY_MS } from "./usage-range.mjs";
import { readBuddy, readClaude, readCodex, readDsh, readOpenCode } from "./usage-readers.mjs";

const ignored = new Set(["artifacts", "attachments", "blobs", "node_modules", ".git", "tool-results"]);

function sources(home, env) {
  const codex = new Set([join(home, ".codex"), env.CODEX_HOME, join(home, ".codex-paperclip-rabi")].filter(Boolean));
  const dsh = new Set([join(home, ".dsh"), env.DSH_HOME,
    ...["desktop", "web", "headless", "acp"].map(profile => join(home, ".dsh", "profiles", profile))].filter(Boolean));
  return [
    { agent: "WorkBuddy", roots: [join(home, ".workbuddy", "projects"), join(home, ".workbuddy-ai", "projects")], match: /\.jsonl$/, read: readBuddy },
    { agent: "CodeBuddy", roots: [join(home, ".codebuddy", "projects")], match: /\.jsonl$/, read: readBuddy },
    { agent: "Claude Code", roots: [join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects")], match: /\.jsonl$/, read: readClaude },
    { agent: "OpenCode", roots: [join(env.XDG_DATA_HOME || join(home, ".local", "share"), "opencode", "opencode.db")], database: true, read: readOpenCode },
    { agent: "DSH", roots: [...dsh].map(root => join(root, "sessions")), match: /^session.*\.v4\.jsonl(?:\.zstd)?$/, read: readDsh },
    { agent: "Codex", roots: [...codex].flatMap(root => [join(root, "sessions"), join(root, "archived_sessions")]), match: /\.jsonl(?:\.zst|\.zstd)?$/, read: readCodex }
  ];
}

async function* logFiles(root, match, coverage) {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error.code !== "ENOENT") coverage.failed++;
    return;
  }
  coverage.present = true;
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory() && !ignored.has(entry.name)) yield* logFiles(path, match, coverage);
    else if (entry.isFile() && match.test(entry.name)) yield path;
  }
}

export function createUsageIndex({ home = homedir(), env = process.env } = {}) {
  const database = new DatabaseSync(":memory:");
  database.exec(`CREATE TABLE usage (
    path TEXT NOT NULL, agent TEXT NOT NULL, request TEXT NOT NULL, time INTEGER NOT NULL,
    model TEXT NOT NULL, input INTEGER NOT NULL, cached INTEGER NOT NULL,
    output INTEGER NOT NULL, written INTEGER NOT NULL, PRIMARY KEY(path, request)
  );
  CREATE INDEX by_usage_time ON usage(time);`);
  const catalog = sources(home, env);
  const unsupported = [
    ["Antigravity", join(home, ".gemini", "antigravity", "conversations")],
    ["Grok", join(home, ".grok", "sessions")],
    ["GitHub Copilot", join(home, ".copilot", "session-state")],
    ["Gemini CLI", join(home, ".gemini", "tmp")]
  ];
  const files = new Map();
  const remove = database.prepare("DELETE FROM usage WHERE path = ?");
  const insert = database.prepare("INSERT OR REPLACE INTO usage VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const select = database.prepare(`SELECT agent, time, MAX(model) AS model, input, cached, output, written
    FROM usage WHERE time >= ? AND time < ? GROUP BY agent, request`);
  const statuses = new Map();
  let indexedStart = Infinity;
  let indexedAt = 0;

  async function scan(source, cutoff) {
    const coverage = { agent: source.agent, present: false, files: 0, invalid: 0, failed: 0 };
    const seen = new Set();

    async function importFile(path) {
      seen.add(path);
      try {
        const info = await stat(path);
        coverage.present = true;
        if (!source.database && info.mtimeMs < cutoff && !files.has(path)) return;
        coverage.files++;
        const wal = source.database ? await stat(path + "-wal").catch(() => null) : null;
        const signature = [info.ino, info.size, info.mtimeMs, wal?.size, wal?.mtimeMs].join(":");
        const saved = files.get(path);
        if (saved?.signature === signature && saved.cutoff <= cutoff) {
          coverage.invalid += saved.invalid;
          return;
        }
        const health = { invalid: 0 };
        const events = await source.read(path, health, cutoff);
        coverage.invalid += health.invalid;
        database.exec("BEGIN");
        try {
          remove.run(path);
          for (const row of events) {
            if (row.time < cutoff) continue;
            insert.run(path, source.agent, row.key, row.time, row.model, row.input, row.cached, row.output, row.cacheWrite);
          }
          database.exec("COMMIT");
        } catch (error) {
          database.exec("ROLLBACK");
          throw error;
        }
        files.set(path, { agent: source.agent, signature, invalid: health.invalid, cutoff });
      } catch (error) {
        if (!source.database || error.code !== "ENOENT") coverage.failed++;
      }
    }

    for (const root of source.roots) {
      if (source.database) {
        await importFile(root);
        continue;
      }
      for await (const path of logFiles(root, source.match, coverage)) await importFile(path);
    }

    if (!coverage.failed) {
      for (const [path, file] of files) {
        if (file.agent !== source.agent || seen.has(path)) continue;
        remove.run(path);
        files.delete(path);
      }
    }
    statuses.set(source.agent, coverage);
  }

  async function summarize(range, observedAt) {
      const formatter = dayFormatter(range.timeZone);
      const grouped = new Map();
      const observed = new Set();
      for (const row of select.iterate(range.start, range.end)) {
        const day = dayKey(formatter, row.time);
        const group = JSON.stringify([day, row.agent, row.model]);
        const summary = grouped.get(group) ?? {
          day, agent: row.agent, model: row.model, input: 0, cached: 0, output: 0, cacheWrite: 0, requests: 0
        };
        summary.input += row.input;
        summary.cached += row.cached;
        summary.output += row.output;
        summary.cacheWrite += row.written;
        summary.requests++;
        grouped.set(group, summary);
        observed.add(row.agent);
      }
      const coverage = [...statuses.values()].map(({ agent, present, failed, invalid }) => ({
        agent, failed, invalid,
        state: failed || invalid ? "partial" : observed.has(agent) ? "ready" : present ? "empty" : "missing"
      }));
      for (const [agent, root] of unsupported) {
        if (await stat(root).then(info => info.isDirectory(), () => false)) {
          coverage.push({ agent, state: "unsupported", failed: 0, invalid: 0 });
        }
      }
      return {
        rows: [...grouped.values()], sources: coverage,
        checkedAt: new Date().toISOString(), indexedAt: new Date(observedAt).toISOString()
      };
  }

  return {
    async query(range, now = Date.now(), progress) {
      const scanStart = range.start - DAY_MS;
      if (scanStart < indexedStart || now - indexedAt >= 60000) {
        const cutoff = Math.min(indexedStart, scanStart);
        let lastReport = 0;
        for (const source of catalog) {
          await scan(source, cutoff);
          if (progress && Date.now() - lastReport > 1500) {
            lastReport = Date.now();
            progress(await summarize(range, lastReport));
          }
        }
        indexedStart = cutoff;
        indexedAt = Date.now();
      }
      return summarize(range, indexedAt);
    },
    close() { database.close(); }
  };
}
