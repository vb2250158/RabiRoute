import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createNapcatPool, napcatPoolPath } from "./napcatInstancePool.js";

function fixture(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-napcat-pool-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, pool: createNapcatPool(root) };
}

const account = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  name: `账号 ${id}`,
  httpUrl: "http://127.0.0.1:3000",
  webuiUrl: "http://127.0.0.1:6099/webui",
  workingDir: "C:/napcat/" + id,
  botUserId: "10000",
  ...overrides
});

test("a missing pool file reads as an empty pool so untouched installs keep working", t => {
  const { root, pool } = fixture(t);
  assert.deepEqual(pool.read(), []);
  assert.equal(pool.get("anything"), undefined);
  assert.equal(fs.existsSync(napcatPoolPath(root)), false, "reading must not create the file");
});

test("saving one account keeps its facts and survives a fresh read", t => {
  const { root, pool } = fixture(t);
  pool.save(account("yeyu"));

  const reread = createNapcatPool(root).get("yeyu");
  assert.equal(reread?.httpUrl, "http://127.0.0.1:3000");
  assert.equal(reread?.workingDir, "C:/napcat/yeyu");
  assert.equal(reread?.botUserId, "10000");
  assert.ok(reread?.createdAt && reread?.updatedAt);
});

test("several accounts coexist and are listed in save order", t => {
  const { pool } = fixture(t);
  pool.save(account("first", { httpUrl: "http://127.0.0.1:3001" }));
  pool.save(account("second", { httpUrl: "http://127.0.0.1:3002" }));

  const ids = pool.read().map(item => item.id);
  assert.deepEqual(ids, ["first", "second"]);
  assert.equal(pool.get("second")?.httpUrl, "http://127.0.0.1:3002");
});

test("saving the same id updates facts instead of duplicating the account", t => {
  const { pool } = fixture(t);
  const created = pool.save(account("yeyu"));
  pool.save(account("yeyu", { httpUrl: "http://127.0.0.1:3100", botNickname: "夜雨" }));

  const instances = pool.read();
  assert.equal(instances.length, 1);
  assert.equal(instances[0]?.httpUrl, "http://127.0.0.1:3100");
  assert.equal(instances[0]?.botNickname, "夜雨");
  assert.equal(instances[0]?.createdAt, created.createdAt, "creation time is stable across updates");
});

test("ensure inserts a missing account and never overwrites an existing one", t => {
  const { pool } = fixture(t);
  const inserted = pool.ensure(account("yeyu", { httpUrl: "http://127.0.0.1:3000" }));
  assert.equal(inserted?.httpUrl, "http://127.0.0.1:3000");

  const second = pool.ensure(account("yeyu", { httpUrl: "http://127.0.0.1:9999" }));
  assert.equal(second, undefined, "an existing pool entry is authoritative");
  assert.equal(pool.get("yeyu")?.httpUrl, "http://127.0.0.1:3000");
});

test("removing an account reports whether anything was removed", t => {
  const { pool } = fixture(t);
  pool.save(account("yeyu"));
  assert.equal(pool.remove("yeyu"), true);
  assert.equal(pool.remove("yeyu"), false);
  assert.deepEqual(pool.read(), []);
});

test("an account without an OneBot origin is rejected before it reaches the file", t => {
  const { pool } = fixture(t);
  assert.throws(() => pool.save(account("broken", { httpUrl: "" })), /OneBot HTTP/);
  assert.deepEqual(pool.read(), [], "a rejected write leaves the pool unchanged");
});

test("a malformed pool file is reported instead of silently replaced", t => {
  const { root, pool } = fixture(t);
  const filePath = napcatPoolPath(root);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify({ schemaVersion: 99, instances: [] }), "utf8");

  assert.throws(() => pool.read(), /实例池文件格式不正确/);
});

test("allocated ids never collide with accounts already pooled", t => {
  const { pool } = fixture(t);
  pool.save(account("napcat-fixed"));
  const generated = pool.nextId();
  assert.match(generated, /^napcat-/);
  assert.notEqual(generated, "napcat-fixed");
});
