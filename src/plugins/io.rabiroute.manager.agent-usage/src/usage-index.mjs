import { readdir, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dayFormatter, dayKey, DAY_MS, usageRefreshInterval } from "./usage-range.mjs";
import { readBuddy, readClaude, readCodex, readDsh, readGemini, readOpenClaw, readOpenCode, readQwen } from "./usage-readers.mjs";
import { readAntigravity } from "./usage-antigravity.mjs";
import { readMiniMax } from "./usage-minimax.mjs";
import { readLogUpdate } from "./usage-cursor.mjs";
import { createUsageDays } from "./usage-days.mjs";

const ignored = new Set(["artifacts", "attachments", "blobs", "node_modules", ".git", "tool-results"]);

function sources(home, env) {
  const localPath = value => value === "~" ? home : /^~[\\/]/.test(value) ? join(home, value.slice(2)) : resolve(value);
  const qwen = localPath(env.QWEN_RUNTIME_DIR?.trim() || env.QWEN_HOME?.trim() || join(home, ".qwen"));
  const claw = localPath(env.OPENCLAW_STATE_DIR?.trim() || join(home, ".openclaw"));
  const minimax = localPath(env.MINIMAX_DATA_DIR?.trim() || env.MAVIS_DATA_DIR?.trim() || join(home, ".minimax"));
  const antigravity = (agent, ...profiles) => ({
    agent, roots: profiles.map(profile => join(home, ".gemini", profile, "brain")),
    folder: ".system_generated", subfolder: "logs", match: /^transcript(?:_full)?\.jsonl$/, read: readAntigravity
  });
  const buddy = env.RABI_CODEBUDDY_HOME?.trim() || env.CODEBUDDY_CONFIG_DIR?.trim();
  const codex = new Set([join(home, ".codex"), env.CODEX_HOME, join(home, ".codex-paperclip-rabi")].filter(Boolean));
  const dsh = new Set([join(home, ".dsh"), env.DSH_HOME,
    ...["desktop", "web", "headless", "acp"].map(profile => join(home, ".dsh", "profiles", profile))].filter(Boolean));
  return [
    antigravity("Antigravity", "antigravity", "antigravity-ide"),
    antigravity("Antigravity CLI", "antigravity-cli"),
    { agent: "MiniMax Code", roots: [join(minimax, "v2", "sqlite", "runtime-state.sqlite")], database: true, read: readMiniMax },
    { agent: "WorkBuddy", roots: [join(home, ".workbuddy", "projects"), join(home, ".workbuddy-ai", "projects")], match: /\.jsonl$/, read: readBuddy },
    { agent: "CodeBuddy", roots: [join(buddy ? resolve(buddy) : join(home, ".codebuddy"), "projects")], match: /\.jsonl$/, read: readBuddy },
    { agent: "OpenClaw", roots: [join(claw, "agents")], folder: "sessions", match: /\.jsonl$/, read: readOpenClaw },
    { agent: "Qwen Code", roots: [join(qwen, "projects"), join(qwen, "tmp")], folder: "chats", archive: true, match: /\.(?:jsonl|telemetry\.json)$/, read: readQwen },
    { agent: "Gemini CLI", roots: [join(home, ".gemini", "tmp")], folder: "chats", match: /\.jsonl?$/, read: readGemini },
    { agent: "Claude Code", roots: [join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects")], match: /\.jsonl$/, read: readClaude },
    { agent: "OpenCode", roots: [join(env.XDG_DATA_HOME || join(home, ".local", "share"), "opencode", "opencode.db")], database: true, read: readOpenCode },
    { agent: "DSH", roots: [...dsh].map(root => join(root, "sessions")), match: /^session.*\.v4\.jsonl(?:\.zstd)?$/, read: readDsh },
    { agent: "Codex", roots: [...codex].flatMap(root => [join(root, "sessions"), join(root, "archived_sessions")]), match: /\.jsonl(?:\.zst|\.zstd)?$/, read: readCodex }
  ];
}

async function* logFiles(root, { match, folder, subfolder, archive }, coverage) {
  const pending = [{ path: root, depth: 0 }];
  while (pending.length) {
    const dirs = pending.splice(0, 32);
    const batches = await Promise.allSettled(dirs.map(dir => readdir(dir.path, { withFileTypes: true })));
    for (const [i, batch] of batches.entries()) {
      if (batch.status === "rejected") {
        if (batch.reason.code !== "ENOENT") coverage.failed++;
        continue;
      }
      coverage.present = true;
      const { path: directory, depth } = dirs[i];
      for (const entry of batch.value) {
        const path = join(directory, entry.name);
        // Scoped layouts only descend through the native session and log directories.
        if (entry.isDirectory() && !ignored.has(entry.name)) {
          if (!folder || depth === 0 || (depth === 1 && entry.name === folder)
            || (depth === 2 && (entry.name === subfolder || (archive && entry.name === "archive")))) {
            pending.push({ path, depth: depth + 1 });
          }
        } else if ((!folder || depth >= (subfolder ? 3 : 2)) && entry.isFile() && match.test(entry.name)) yield path;
      }
    }
  }
}

export function createUsageIndex({ home = homedir(), env = process.env, filename = ":memory:" } = {}) {
  const database = new DatabaseSync(filename, { timeout: 3000 });
  try {
    if (filename !== ":memory:") database.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    database.exec(`PRAGMA cache_size = -32768;
  CREATE TABLE IF NOT EXISTS usage (
    path TEXT NOT NULL, agent TEXT NOT NULL, request TEXT NOT NULL, time INTEGER NOT NULL,
    model TEXT NOT NULL, input INTEGER NOT NULL, cached INTEGER NOT NULL,
    output INTEGER NOT NULL, written INTEGER NOT NULL, PRIMARY KEY(path, request)
  );
  CREATE INDEX IF NOT EXISTS by_usage_time ON usage(time);
  CREATE TABLE IF NOT EXISTS usage_files (
    path TEXT PRIMARY KEY, agent TEXT NOT NULL, signature TEXT NOT NULL, invalid INTEGER NOT NULL, cutoff INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS usage_cursors (
    path TEXT PRIMARY KEY, signature TEXT NOT NULL, data TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS by_other_usage_time ON usage(time) WHERE agent NOT IN ('Codex', 'DSH');
  CREATE TABLE IF NOT EXISTS usage_scan (
    id INTEGER PRIMARY KEY CHECK(id = 1), scope TEXT NOT NULL, start INTEGER NOT NULL,
    scanned_at INTEGER NOT NULL, statuses TEXT NOT NULL, in_progress INTEGER NOT NULL
  );`);
  } catch (error) {
    database.close();
    throw error;
  }
  const catalog = sources(home, env);
  const unsupported = [
    ["Grok", join(home, ".grok", "sessions")],
    ["GitHub Copilot", join(home, ".copilot", "session-state")]
  ];
  const scope = createHash("sha256").update(JSON.stringify(catalog.map(({ agent, roots }) => [agent, roots]))).digest("hex");
  const savedScan = database.prepare("SELECT start, scanned_at, statuses, in_progress FROM usage_scan WHERE id = 1 AND scope = ?").get(scope);
  const markScanStarted = database.prepare("UPDATE usage_scan SET in_progress = 1 WHERE id = 1");
  const saveScan = database.prepare("INSERT OR REPLACE INTO usage_scan VALUES (1, ?, ?, ?, ?, 0)");
  const days = createUsageDays(database);
  const files = new Map(database.prepare(`SELECT f.*, c.data FROM usage_files f
    LEFT JOIN usage_cursors c USING(path, signature)`).all().map(({ data, ...file }) =>
      [file.path, { ...file, cursor: data ? JSON.parse(data) : null }]));
  const saveCursor = database.prepare("INSERT OR REPLACE INTO usage_cursors VALUES (?, ?, ?)");
  const removeCursor = database.prepare("DELETE FROM usage_cursors WHERE path = ?");
  const remove = database.prepare("DELETE FROM usage WHERE path = ?");
  const removeFile = database.prepare("DELETE FROM usage_files WHERE path = ?");
  const saveFile = database.prepare("INSERT OR REPLACE INTO usage_files VALUES (?, ?, ?, ?, ?)");
  const insert = database.prepare("INSERT OR REPLACE INTO usage VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const select = database.prepare(`SELECT agent, time, MAX(model) AS model, input, cached, output, written
    FROM usage WHERE time >= ? AND time < ? AND agent NOT IN ('Codex', 'DSH') GROUP BY agent, request`);
  const statuses = new Map(savedScan ? JSON.parse(savedScan.statuses) : []);
  let indexedStart = savedScan?.start ?? Infinity;
  let indexedAt = savedScan?.scanned_at ?? 0;
  let interrupted = savedScan?.in_progress === 1;

  function updateFile(path, file, events = [], append = false) {
    database.exec("BEGIN");
    try {
      const agent = file?.agent ?? files.get(path)?.agent;
      if (agent === "Codex" || agent === "DSH") days.invalidate(path, events, append);
      if (!append) remove.run(path);
      if (file?.cursor) saveCursor.run(path, file.signature, JSON.stringify(file.cursor));
      else removeCursor.run(path);
      if (file) {
        for (const row of events) {
          if (row.time < file.cutoff) continue;
          insert.run(path, file.agent, row.key, row.time, row.model, row.input, row.cached, row.output, row.cacheWrite);
        }
        saveFile.run(path, file.agent, file.signature, file.invalid, file.cutoff);
      } else {
        removeFile.run(path);
      }
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    if (file) files.set(path, file);
    else files.delete(path);
  }

  async function scan(source, cutoff) {
    const coverage = { agent: source.agent, present: false, files: 0, invalid: 0, failed: 0 };
    const seen = new Set();

    async function importFile(path, info) {
      seen.add(path);
      try {
        info ??= await stat(path);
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
        // A full log parse already covers its entire history. Keep it when a
        // later query expands the range. Older indexes still honor their cutoff.
        const reusable = saved?.cutoff <= cutoff ? saved : undefined;
        const canResume = (path.endsWith(".jsonl") || (source.read === readQwen && path.endsWith(".telemetry.json"))) && source.read !== readDsh;
        const health = { invalid: 0 };
        const result = canResume
          ? await readLogUpdate(path, info, source.read, reusable)
          : { events: await source.read(path, health, cutoff), invalid: health.invalid };
        coverage.invalid += result.invalid;
        updateFile(path, {
          agent: source.agent, signature, invalid: result.invalid, cursor: result.cursor,
          cutoff: source.database ? cutoff : result.append ? saved.cutoff : Number.MIN_SAFE_INTEGER
        }, result.events, result.append);
      } catch (error) {
        if (!source.database || error.code !== "ENOENT") coverage.failed++;
      }
    }

    for (const root of source.roots) {
      if (source.database) {
        await importFile(root);
        continue;
      }
      let batch = [];
      const flush = async () => {
        const stats = await Promise.allSettled(batch.map(path => stat(path)));
        for (const [i, result] of stats.entries()) {
          if (result.status === "fulfilled") await importFile(batch[i], result.value);
          else coverage.failed++;
        }
        batch = [];
      };
      for await (const path of logFiles(root, source, coverage)) {
        batch.push(path);
        if (batch.length === 64) await flush();
      }
      if (batch.length) await flush();
    }

    if (!coverage.failed) {
      for (const [path, file] of files) {
        if (file.agent !== source.agent || seen.has(path)) continue;
        updateFile(path, undefined);
      }
    }
    statuses.set(source.agent, coverage);
  }

  async function summarize(range, observedAt) {
      const formatter = dayFormatter(range.timeZone);
      const grouped = new Map();
      const observed = new Set();
      for (const row of days.read(range, formatter)) {
        grouped.set(JSON.stringify([row.day, row.agent, row.model]), row);
        observed.add(row.agent);
      }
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
    preview: range => indexedAt ? summarize(range, indexedAt) : undefined,
    async query(range, now = Date.now(), progress, refresh = false) {
      const scanStart = range.start - DAY_MS;
      if (refresh || interrupted || scanStart < indexedStart || now - indexedAt >= usageRefreshInterval(range, now)) {
        const cutoff = Math.min(indexedStart, scanStart);
        if (progress && indexedAt) {
          progress(await summarize(range, indexedAt));
        }
        markScanStarted.run();
        interrupted = true;
        for (const source of catalog) {
          await scan(source, cutoff);
        }
        saveScan.run(scope, cutoff, now, JSON.stringify([...statuses]));
        indexedStart = cutoff;
        indexedAt = now;
        interrupted = false;
      }
      return summarize(range, indexedAt);
    },
    close() { database.close(); }
  };
}
