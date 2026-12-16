import test from "node:test";
import { messageBrandKey } from "../src/messageEndpoints/messageBrandKey";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

test("each desktop message endpoint has a packaged image, and Bilibili appears once", () => {
  const root = path.resolve("ribiwebgui/src/messageEndpoints");
  const assets = new Set(readdirSync(path.join(root, "brands")).map(file => file.replace(/\.(svg|png)$/, "")));
  assert.equal(messageBrandKey("douyin-personal"), "douyin");
  assert.equal(messageBrandKey("xiaohongshu-personal"), "xiaohongshu-miniapp");
  const profile = JSON.parse(readFileSync("plugins/profiles/desktop.json","utf8"));
  assert.deepEqual(profile.instances.map((item: { id: string }) => item.id).filter((id: string) => id.startsWith("endpoint:bilibili")), ["endpoint:bilibili"]);
  for (const item of profile.instances) {
    if (!item.id.startsWith("endpoint:")) continue;
    const type = item.id.slice("endpoint:".length);
    assert.ok(assets.has(messageBrandKey(type)), type);
  }
  for (const id of ["bilibili","douyin","tiktok-business","facebook-messenger","xiaohongshu-miniapp","wechat-official-account","napcat","rabilink"]) {
    assert.equal(readFileSync(path.join(root,"brands",id + ".png")).subarray(0,8).toString("hex"), "89504e470d0a1a0a");
  }
});
