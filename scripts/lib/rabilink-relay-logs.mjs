import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

function warnAboutDroppedRows(stream, reason, count) {
  console.warn(JSON.stringify({ time: new Date().toISOString(), event: "relay_log_write_failed", stream, reason, droppedRows: count }));
}

function createLogQueue({ stream, writeBatch, onDrop = warnAboutDroppedRows }) {
  const maxBatchBytes = 256 * 1024;
  const maxPendingBytes = 4 * 1024 * 1024;
  let pending = [];
  let pendingBytes = 0;
  let draining;
  let lastWarningAt = -Infinity;
  let warningTimer;
  let lastDropReason;
  let droppedRows = 0;

  function emitWarning() {
    warningTimer = undefined;
    lastWarningAt = Date.now();
    onDrop(stream, lastDropReason, droppedRows);
    droppedRows = 0;
  }

  function reportDrop(reason, count) {
    if (!count) return;
    droppedRows += count;
    lastDropReason = /^[A-Z0-9_]{1,40}$/.test(reason) ? reason : "WRITE_FAILED";
    const delay = 60_000 - (Date.now() - lastWarningAt);
    if (delay <= 0 && !warningTimer) emitWarning();
    else if (!warningTimer) {
      warningTimer = setTimeout(emitWarning, delay);
      warningTimer.unref();
    }
  }

  async function drain() {
    while (pending.length) {
      let batchBytes = 0;
      let batchLength = 0;
      for (const row of pending) {
        if (batchLength && batchBytes + row.bytes > maxBatchBytes) break;
        batchBytes += row.bytes;
        batchLength++;
      }
      const batch = pending.splice(0, batchLength);
      pendingBytes -= batchBytes;
      try {
        await writeBatch(batch, reportDrop);
      } catch (error) {
        reportDrop(error?.code || "WRITE_FAILED", batch.length);
      }
    }
    draining = undefined;
  }

  return {
    append(row, metadata) {
      const line = `${JSON.stringify(row)}\n`;
      const bytes = Buffer.byteLength(line);
      if (pendingBytes + bytes > maxPendingBytes) {
        reportDrop("QUEUE_FULL", 1);
        return;
      }
      pending.push({ line, bytes, metadata });
      pendingBytes += bytes;
      draining ??= new Promise(resolve => setImmediate(resolve)).then(drain);
    },
    async flush() { await draining; }
  };
}

async function statIfPresent(file) {
  try { return await fs.stat(file); }
  catch (error) { if (error?.code !== "ENOENT") throw error; return null; }
}

async function renameIfPresent(source, destination) {
  try { await fs.rename(source, destination); }
  catch (error) { if (error?.code !== "ENOENT") throw error; }
}

export function createRelayEventLog({ file, maxBytes, archives, onDrop }) {
  const stem = path.join(path.dirname(file), path.basename(file, ".jsonl"));
  const archive = index => `${stem}.${index}.jsonl`;
  let activeBytes;
  let initialized = false;

  async function rotate() {
    await fs.rm(archive(archives), { force: true });
    for (let index = archives - 1; index >= 1; index--) {
      await renameIfPresent(archive(index), archive(index + 1));
    }
    await renameIfPresent(file, archive(1));
    activeBytes = 0;
  }

  async function writeBatch(batch, reportDrop) {
    let accounted = 0;
    try {
      if (activeBytes === undefined) {
        activeBytes = (await statIfPresent(file))?.size ?? 0;
      }
      if (!initialized) {
        const names = await fs.readdir(path.dirname(file));
        const base = path.basename(stem);
        const numberedArchive = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.([1-9]\\d*)\\.jsonl$`);
        for (const name of names) {
          const match = numberedArchive.exec(name);
          if (match && Number(match[1]) > archives) await fs.rm(path.join(path.dirname(file), name), { force: true });
        }
        if (activeBytes > maxBytes) {
          await fs.rename(file, `${stem}.legacy-${randomUUID()}.jsonl`);
          activeBytes = 0;
        }
        initialized = true;
      }
      let lines = [];
      let bytes = 0;
      for (const row of batch) {
        if (row.bytes > maxBytes) {
          reportDrop("ROW_TOO_LARGE", 1);
          accounted++;
          continue;
        }
        if (activeBytes + bytes + row.bytes > maxBytes) {
          if (lines.length) {
            await fs.appendFile(file, lines.join(""), { encoding: "utf8", mode: 0o600 });
            accounted += lines.length;
          }
          await rotate();
          lines = [];
          bytes = 0;
        }
        lines.push(row.line);
        bytes += row.bytes;
      }
      if (lines.length) await fs.appendFile(file, lines.join(""), { encoding: "utf8", mode: 0o600 });
      activeBytes += bytes;
    } catch (error) {
      activeBytes = undefined;
      reportDrop(error?.code || "WRITE_FAILED", batch.length - accounted);
    }
  }

  return createLogQueue({ stream: "events", writeBatch, onDrop });
}

export function createRelayAccountLog({ maxRows, onDrop }) {
  return createLogQueue({ stream: "account", onDrop, async writeBatch(batch, reportDrop) {
    const byFile = new Map();
    for (const entry of batch) {
      const file = entry.metadata.file;
      if (!byFile.has(file)) byFile.set(file, []);
      byFile.get(file).push(entry);
    }
    for (const [file, entries] of byFile) {
      const temporary = `${file}.${randomUUID()}.tmp`;
      try {
        let previous = "";
        try { previous = await fs.readFile(file, "utf8"); }
        catch (error) { if (error?.code !== "ENOENT") throw error; }
        const rows = previous.split(/\r?\n/).filter(Boolean);
        rows.push(...entries.map(({ line }) => line.trimEnd()));
        await fs.writeFile(temporary, `${rows.slice(-maxRows).join("\n")}\n`, { flag: "wx", mode: 0o600 });
        await fs.rename(temporary, file);
      } catch (error) {
        await fs.rm(temporary, { force: true }).catch(() => {});
        reportDrop(error?.code || "WRITE_FAILED", entries.length);
        continue;
      }
      for (const { metadata } of entries) metadata.onCommitted();
    }
  } });
}
