import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { pelicanLoginAccount, pelicanTargets, previewDocument, pelicanPrompt } from "../src/components/pelicanTest";
import { chatMarkdown } from "../src/chatMarkdown";

test("only finished results resolve to a current desktop account by stable ID", () => {
  const alice = { id: "alice", username: "shared", number: 2, buckets: [] };
  const bob = { ...alice, id: "bob", number: 1 };
  const accounts = new Map([[bob.id, bob], [alice.id, alice]]);
  const cached = { account: alice.id, name: bob.username, service: bob.id, phase: "ready", end: 10 };
  assert.equal(pelicanLoginAccount(cached, accounts), alice);
  assert.equal(pelicanLoginAccount({ ...cached, phase: "recovered" }, accounts), alice);
  assert.equal(pelicanLoginAccount({ ...cached, phase: "output", end: undefined }, accounts), undefined);
  assert.equal(pelicanLoginAccount({ ...cached, phase: "stopped" }, accounts), undefined);
  accounts.delete(alice.id);
  assert.equal(pelicanLoginAccount(cached, accounts), undefined);
});

test("only registered account-specific Codex text targets are callable", async () => {
  const id = "codex-sub-" + createHash("sha256").update("alice\0test").digest("hex").slice(0,40);
  const service = { id, provider:"codex-subscription", invocation:"generate-text", callable:true, model:"test" };
  const targets = await pelicanTargets(["bob","alice"], [service]);
  assert.deepEqual([...targets.get("test")!], [["alice",id]]);
  for (const change of [{ callable:false }, { provider:"other" }, { invocation:"search" }, { model:"other" }]) {
    assert.equal((await pelicanTargets(["alice"], [{ ...service, ...change }])).size, 0);
  }
  assert.equal(pelicanPrompt, "创建一个HTML，内容是SVG绘制一个鹈鹕骑自行车的 2D 动画，不要看本地任何文件");
});
test("preview extracts a fenced SVG document and omits redirects", () => {
  assert.equal(previewDocument("no result"), "");
  const doc = previewDocument("ok\n\x60\x60\x60html\n<html><meta http-equiv=refresh><svg></svg></html>\n\x60\x60\x60\nend");
  assert.match(doc, /default-src 'none'/);
  assert.match(doc, /<svg>/);
  assert.doesNotMatch(doc, /refresh|end/);
});
test("account note links open separately and reject active markup", () => {
  const html = chatMarkdown("**A** [B](https://example.org) https://example.net\n<script>alert(1)</script> [x](javascript:alert(1))");
  assert.equal(html.match(/target="_blank" rel="noopener noreferrer"/g)?.length, 2);
  assert.match(html, /<strong>A<\/strong>/);
  assert.doesNotMatch(html, /<script|href="javascript:/i);
});

test("recover only closed documents when the stream loses its terminal frame", () => {
  const content = "<html><body><svg>" + " ".repeat(46497) + "</svg></body>";
  assert.equal(previewDocument(content, true), "");
  assert.equal(previewDocument("<svg><path/>", true), "");
  assert.ok(previewDocument(content + "</html>", true).includes("Content-Security-Policy"));
  assert.ok(previewDocument("```html\n" + content + "</html>\n```", true));
  assert.ok(previewDocument("<svg></svg>", true));
});

test('unlisted trials stay separate from registered and explicitly blocked targets',async()=>{
  const make=(id:string)=>'codex-sub-'+createHash('sha256').update(id+'\0test').digest('hex').slice(0,40);
  const service={id:make('alice'),model:'test',provider:'codex-subscription',callable:true,invocation:'generate-text'};
  const missing=new Map<string, Map<string,string>>();
  const catalog=await pelicanTargets(['alice','bob','charlie'],[service,{...service,id:make('bob'),callable:false}],missing);
  assert.deepEqual([...catalog.get('test')!.keys()],['alice']);
  assert.deepEqual([...missing.get('test')!],[['charlie',make('charlie')]]);
});
