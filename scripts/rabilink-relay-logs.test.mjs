import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRelayAccountLog, createRelayEventLog } from "./lib/rabilink-relay-logs.mjs";

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "rabilink-relay-logs-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

async function readRows(file) {
  const contents = await fs.readFile(file, "utf8");
  return contents.trim().split("\n").map(line => JSON.parse(line));
}

test("event log preserves the oversized legacy file and rotates ordered bounded JSONL", async t => {
  const directory = await fixture(t);
  const file = path.join(directory, "events.jsonl");
  const legacy = Buffer.alloc(128, 97);
  await fs.writeFile(file, legacy);
  const maxBytes = 30;
  const log = createRelayEventLog({ file, maxBytes, archives: 2 });
  for (let index = 0; index < 9; index++) log.append({ index });
  await log.flush();
  const files = await fs.readdir(directory);
  const legacyFiles = files.filter(name => name.startsWith("events.legacy-"));
  assert.equal(legacyFiles.length, 1);
  assert.deepEqual(await fs.readFile(path.join(directory, legacyFiles[0])), legacy);
  assert.deepEqual(files.filter(name => !name.startsWith("events.legacy-")).sort(),
    ["events.1.jsonl", "events.2.jsonl", "events.jsonl"]);
  const records = [];
  for (const name of ["events.2.jsonl", "events.1.jsonl", "events.jsonl"]) {
    const target = path.join(directory, name);
    assert.ok((await fs.stat(target)).size <= maxBytes);
    records.push(...await readRows(target));
  }
  assert.deepEqual(records.map(row => row.index), [4, 5, 6, 7, 8]);

  const reopened = createRelayEventLog({ file, maxBytes, archives: 2 });
  reopened.append({ index: 9 });
  await reopened.flush();
  assert.deepEqual((await readRows(file)).map(row => row.index), [8, 9]);
  assert.deepEqual(await fs.readFile(path.join(directory, legacyFiles[0])), legacy);

  const reduced = createRelayEventLog({ file, maxBytes, archives: 1 });
  reduced.append({ index: 10 });
  await reduced.flush();
  await assert.rejects(fs.stat(path.join(directory, "events.2.jsonl")), { code: "ENOENT" });
  assert.deepEqual((await readRows(path.join(directory, "events.1.jsonl"))).map(row => row.index), [8, 9]);
  assert.deepEqual(await readRows(file), [{ index: 10 }]);
});

test("event log reports disk write failure and resumes on the same writer", async t => {
  const directory = await fixture(t);
  const file = path.join(directory, "pending", "events.jsonl");
  const drops = [];
  const log = createRelayEventLog({ file, maxBytes: 1024, archives: 2, onDrop: (...args) => drops.push(args) });
  log.append({ index: 1 });
  await log.flush();
  assert.deepEqual(drops, [["events", "ENOENT", 1]]);
  await fs.mkdir(path.dirname(file));
  log.append({ index: 2 });
  await log.flush();
  assert.deepEqual(await readRows(file), [{ index: 2 }]);
});

test("an oversized log queue submission is reported without blocking later events", async t => {
  const directory = await fixture(t);
  const file = path.join(directory, "events.jsonl");
  const drops = [];
  const log = createRelayEventLog({ file, maxBytes: 1024, archives: 1, onDrop: (...args) => drops.push(args) });
  log.append({ metadata: "x".repeat(4 * 1024 * 1024) });
  log.append({ index: 1 });
  await log.flush();
  assert.deepEqual(drops, [["events", "QUEUE_FULL", 1]]);
  assert.deepEqual(await readRows(file), [{ index: 1 }]);
});

test("overlapping account log writes retain the latest rows and isolate a failed account", async t => {
  const directory = await fixture(t);
  const file = path.join(directory, "good.jsonl");
  const failed = path.join(directory, "missing", "other.jsonl");
  await fs.writeFile(file, '{"index":0}\n');
  const drops = [];
  const log = createRelayAccountLog({ maxRows: 3, onDrop: (...args) => drops.push(args) });
  const committed = [];
  log.append({ index: 99 }, { file: failed, onCommitted: () => committed.push(99) });
  for (let index = 1; index < 7; index++) {
    log.append({ index }, { file, onCommitted: () => committed.push(index) });
  }
  await log.flush();
  assert.deepEqual((await readRows(file)).map(row => row.index), [4, 5, 6]);
  assert.deepEqual(committed, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(drops, [["account", "ENOENT", 1]]);
});
