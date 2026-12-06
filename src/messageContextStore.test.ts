import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  appendMessageContextToDir,
  messageContextArchiveIndexPath,
  messageContextCurrentPath,
  messageContextFromHistoryRecord,
  messageContextFromOutboxEvent,
  readMessageContextArchiveIndex,
  recentMessageContextItems,
  recentMessageContextText
} from "./messageContextStore.js";

function temporaryDir(name: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `rabiroute-${name}-`));
}

for (const legacyFilter of [false, true]) test(`archive negative hints cannot prove absence after same-size same-mtime replacement (legacy=${legacyFilter})`, t => {
  const dir = temporaryDir("archive-negative-version");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = Date.parse("2026-10-31T12:00:00Z"), original = { id: "old-a", time: 1, text: "original", adapter: "synthetic", direction: "inbound" as const };
  appendMessageContextToDir(dir, original, { archiveCheck: false });
  appendMessageContextToDir(dir, { id: "new-a", time: now / 1000, text: "new", adapter: "synthetic", direction: "inbound" }, { now });
  const archive = path.join(dir, "conversation/archive", readMessageContextArchiveIndex(dir).archives[0]!.file);
  const fixed = new Date("2020-01-01T00:00:00Z"); fs.utimesSync(archive, fixed, fixed);
  appendMessageContextToDir(dir, { id: "new-b", time: now / 1000, text: "new", adapter: "synthetic", direction: "inbound" }, { archiveCheck: false });
  if (legacyFilter) {
    const index = readMessageContextArchiveIndex(dir); delete index.archives[0]!.duplicateFilter!.sourceVersion;
    fs.writeFileSync(messageContextArchiveIndexPath(dir), JSON.stringify(index));
  }
  const before = fs.statSync(archive);
  fs.writeFileSync(archive, fs.readFileSync(archive, "utf8").replace("old-a", "old-b").replace('"time":1,', '"time":2,'));
  fs.utimesSync(archive, fixed, fixed);
  const after = fs.statSync(archive); assert.equal(after.size, before.size); assert.equal(after.mtimeMs, before.mtimeMs);
  assert.deepEqual(recentMessageContextItems([dir], { limit: 10, includeArchives: true, from: 2, to: 2 }).map(record => record.id), ["old-b"]);
  const current = fs.readFileSync(messageContextCurrentPath(dir)), preservedArchive = fs.readFileSync(archive);
  const result = appendMessageContextToDir(dir, { ...original, id: "old-b" }, { archiveCheck: false })!;
  assert.equal(result.appended, false); assert.equal(result.record.id, "old-b"); assert.equal(result.record.sequence, 1);
  assert.deepEqual(fs.readFileSync(messageContextCurrentPath(dir)), current); assert.deepEqual(fs.readFileSync(archive), preservedArchive);
});

test("archive range compaction agrees with containment oracle including crossing and equal ranges", t => {
  const dir = temporaryDir("archive-range-oracle");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.dirname(messageContextArchiveIndexPath(dir)), { recursive: true });
  const ranges = [[1, 10], [1, 8], [2, 12], [3, 7], [20, 30], [20, 30], [29, 40], [31, 39]];
  const archives = ranges.map(([firstSequence, lastSequence], i) => ({ file: `${i}.jsonl`, firstSequence, lastSequence,
    entryCount: lastSequence - firstSequence + 1, startedAt: "2026-08-01T00:00:00Z", endedAt: "2026-08-02T00:00:00Z" }));
  const expected = archives.filter((item, i) => !archives.some((other, j) => i !== j
    && other.firstSequence <= item.firstSequence && other.lastSequence >= item.lastSequence
    && (other.firstSequence < item.firstSequence || other.lastSequence > item.lastSequence || other.file.localeCompare(item.file) < 0)))
    .sort((a, b) => a.firstSequence - b.firstSequence || a.lastSequence - b.lastSequence);
  fs.writeFileSync(messageContextArchiveIndexPath(dir), JSON.stringify({ schemaVersion: 1, nextSequence: 41, archives }));
  assert.deepEqual(readMessageContextArchiveIndex(dir).archives, expected);
});

test("archive history reads current records once and keeps public field normalization", t => {
  const dir = temporaryDir("history-current-read");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.dirname(messageContextArchiveIndexPath(dir)), { recursive: true });
  fs.writeFileSync(messageContextArchiveIndexPath(dir), JSON.stringify({ schemaVersion: 1, nextSequence: 2, archives: [] }));
  fs.writeFileSync(messageContextCurrentPath(dir), JSON.stringify({ id: "record", sequence: 1, time: 10,
    adapter: "speech", text: " needle ", speakerId: "local-person", speakerVerified: true, unknownPrivateField: "private",
    voiceprintProfileId: "voiceprint", attachments: [{ name: "folder/notes.txt" }] }) + "\n");
  const originalRead = fs.readFileSync;
  let reads = 0;
  t.mock.method(fs, "readFileSync", ((...args: Parameters<typeof fs.readFileSync>) => {
    if (String(args[0]) === messageContextCurrentPath(dir)) reads++;
    return Reflect.apply(originalRead, fs, args);
  }) as typeof fs.readFileSync);
  const result = recentMessageContextItems([dir], { limit: 10, includeArchives: true, query: "needle" });
  assert.equal(reads, 1);
  assert.equal(result[0].text, "needle");
  assert.equal(result[0].speakerId, undefined);
  assert.equal(result[0].speakerVerified, undefined);
  assert.equal(result[0].voiceprintId, "voiceprint");
  assert.equal(result[0].attachments?.[0].name, "notes.txt");
  assert.equal((result[0] as unknown as Record<string, unknown>).unknownPrivateField, undefined);
});

test("message context archives an exact old prefix only after the 72h trigger", () => {
  const dir = temporaryDir("message-context-archive");
  const now = Date.UTC(2026, 6, 21, 12, 0, 0);
  const hour = 60 * 60;
  appendMessageContextToDir(dir, {
    time: now / 1_000 - 80 * hour,
    direction: "inbound",
    adapter: "speech",
    channel: "speech",
    conversationKey: "speech:session:one",
    kind: "asr",
    text: "最早的语音"
  }, { archiveCheck: false, now });
  appendMessageContextToDir(dir, {
    time: now / 1_000 - 30 * hour,
    direction: "outbound",
    adapter: "speech",
    channel: "speech",
    conversationKey: "speech:session:one",
    kind: "tts",
    text: "较早的回复"
  }, { archiveCheck: false, now });
  const appended = appendMessageContextToDir(dir, {
    time: now / 1_000 - hour,
    direction: "inbound",
    adapter: "speech",
    channel: "speech",
    conversationKey: "speech:session:one",
    kind: "asr",
    text: "当前语音"
  }, { now });

  assert.match(appended?.archivedPath || "", /1~2\.jsonl$/);
  const index = readMessageContextArchiveIndex(dir);
  assert.deepEqual(index.archives.map((item) => [item.firstSequence, item.lastSequence, item.entryCount]), [[1, 2, 2]]);
  assert.equal(fs.readFileSync(messageContextCurrentPath(dir), "utf8").trim().split(/\r?\n/).length, 1);
  assert.deepEqual(recentMessageContextItems([dir], { limit: 10 }).map((item) => item.text), ["当前语音"]);
  assert.deepEqual(recentMessageContextItems([dir], { limit: 10, includeArchives: true }).map((item) => item.text), [
    "最早的语音",
    "较早的回复",
    "当前语音"
  ]);
});

test("message context time windows do not read indexed archives outside the requested range", () => {
  const dir = temporaryDir("message-context-archive-window");
  const now = Date.UTC(2026, 6, 21, 12, 0, 0);
  const hour = 60 * 60;
  appendMessageContextToDir(dir, {
    time: now / 1_000 - 80 * hour,
    direction: "inbound",
    adapter: "speech",
    kind: "asr",
    text: "历史语音"
  }, { archiveCheck: false, now });
  appendMessageContextToDir(dir, {
    time: now / 1_000,
    direction: "inbound",
    adapter: "speech",
    kind: "asr",
    text: "当前语音"
  }, { now });
  const archiveFile = path.join(dir, "conversation", "archive", "1~1.jsonl");
  assert.equal(fs.existsSync(archiveFile), true);
  const originalReadFileSync = fs.readFileSync;
  let archiveReads = 0;
  fs.readFileSync = ((target: fs.PathOrFileDescriptor, ...args: unknown[]) => {
    if (typeof target === "string" && path.resolve(target) === path.resolve(archiveFile)) {
      archiveReads += 1;
    }
    return originalReadFileSync(target, ...(args as [never]));
  }) as typeof fs.readFileSync;
  try {
    assert.deepEqual(recentMessageContextItems([dir], {
      limit: 10,
      includeArchives: true,
      from: now / 1_000 - 2 * hour
    }).map(item => item.text), ["当前语音"]);
    assert.equal(archiveReads, 0);
  } finally {
    fs.readFileSync = originalReadFileSync;
  }
});

test("message context archive index drops contained snapshots without rereading their bodies", () => {
  const dir = temporaryDir("message-context-contained-archives");
  const archiveDir = path.join(dir, "conversation", "archive");
  fs.mkdirSync(archiveDir, { recursive: true });
  const first = path.join(archiveDir, "1~2.jsonl");
  const covering = path.join(archiveDir, "1~3.jsonl");
  fs.writeFileSync(first, "invalid legacy snapshot that must not be read\n", "utf8");
  fs.writeFileSync(covering, "invalid covering snapshot that must not be read\n", "utf8");
  fs.writeFileSync(messageContextArchiveIndexPath(dir), `${JSON.stringify({
    schemaVersion: 1,
    nextSequence: 4,
    archives: [
      { file: "1~2.jsonl", startedAt: "2026-08-01T00:00:00.000Z", endedAt: "2026-08-01T00:01:00.000Z", entryCount: 2, firstSequence: 1, lastSequence: 2 },
      { file: "1~3.jsonl", startedAt: "2026-08-01T00:00:00.000Z", endedAt: "2026-08-01T00:02:00.000Z", entryCount: 3, firstSequence: 1, lastSequence: 3 }
    ]
  })}\n`, "utf8");

  const originalReadFileSync = fs.readFileSync;
  const archiveReads: string[] = [];
  fs.readFileSync = ((target: fs.PathOrFileDescriptor, ...args: unknown[]) => {
    if (typeof target === "string" && /^\d+~\d+\.jsonl$/i.test(path.basename(target)) && path.dirname(path.resolve(target)) === path.resolve(archiveDir)) {
      archiveReads.push(path.basename(target));
    }
    return originalReadFileSync(target, ...(args as [never]));
  }) as typeof fs.readFileSync;
  try {
    const index = readMessageContextArchiveIndex(dir);
    assert.deepEqual(index.archives.map(item => item.file), ["1~3.jsonl"]);
    assert.deepEqual(archiveReads, []);
  } finally {
    fs.readFileSync = originalReadFileSync;
  }
});

test("message context archive discovery reads only maximal snapshots when the index is missing", () => {
  const dir = temporaryDir("message-context-discovered-overlap");
  const archiveDir = path.join(dir, "conversation", "archive");
  fs.mkdirSync(archiveDir, { recursive: true });
  const records = [1, 2, 3].map(sequence => JSON.stringify({
    schemaVersion: 1,
    id: `record-${sequence}`,
    sequence,
    recordedAt: `2026-08-01T00:0${sequence}:00.000Z`,
    time: Date.UTC(2026, 7, 1, 0, sequence, 0) / 1_000,
    direction: "inbound",
    adapter: "napcat",
    text: `record ${sequence}`
  }));
  fs.writeFileSync(path.join(archiveDir, "1~2.jsonl"), `${records.slice(0, 2).join("\n")}\n`, "utf8");
  fs.writeFileSync(path.join(archiveDir, "1~3.jsonl"), `${records.join("\n")}\n`, "utf8");

  const originalReadFileSync = fs.readFileSync;
  const archiveReads: string[] = [];
  fs.readFileSync = ((target: fs.PathOrFileDescriptor, ...args: unknown[]) => {
    if (typeof target === "string" && /^\d+~\d+\.jsonl$/i.test(path.basename(target)) && path.dirname(path.resolve(target)) === path.resolve(archiveDir)) {
      archiveReads.push(path.basename(target));
    }
    return originalReadFileSync(target, ...(args as [never]));
  }) as typeof fs.readFileSync;
  try {
    const index = readMessageContextArchiveIndex(dir);
    assert.deepEqual(index.archives.map(item => item.file), ["1~3.jsonl"]);
    assert.deepEqual(archiveReads, ["1~3.jsonl"]);
  } finally {
    fs.readFileSync = originalReadFileSync;
  }
});

test("message context does not archive a 24h-old prefix until a record exceeds 72h", () => {
  const dir = temporaryDir("message-context-no-archive");
  const now = Date.UTC(2026, 6, 21, 12, 0, 0);
  appendMessageContextToDir(dir, {
    time: now / 1_000 - 48 * 60 * 60,
    direction: "inbound",
    adapter: "wecom",
    channel: "wecom",
    conversationKey: "wecom:chat-one",
    text: "两天前"
  }, { archiveCheck: false, now });
  const appended = appendMessageContextToDir(dir, {
    time: now / 1_000,
    direction: "inbound",
    adapter: "wecom",
    channel: "wecom",
    conversationKey: "wecom:chat-one",
    text: "现在"
  }, { now });
  assert.equal(appended?.archivedPath, undefined);
  assert.equal(readMessageContextArchiveIndex(dir).archives.length, 0);
});

test("automatic context shares one ASR/TTS budget within the current endpoint conversation", () => {
  const dir = temporaryDir("message-context-filter");
  const records = [
    { time: 1, direction: "inbound" as const, adapter: "speech", channel: "speech", conversationKey: "speech:session:one", kind: "asr", text: "ASR 一" },
    { time: 2, direction: "outbound" as const, adapter: "speech", channel: "speech", conversationKey: "speech:session:one", kind: "tts", text: "TTS 一" },
    { time: 3, direction: "inbound" as const, adapter: "napcat", channel: "napcat", conversationKey: "napcat:group:100", kind: "group", text: "QQ 消息" },
    { time: 4, direction: "inbound" as const, adapter: "speech", channel: "speech", conversationKey: "speech:session:two", kind: "asr", text: "另一个 session" }
  ];
  for (const record of records) appendMessageContextToDir(dir, record, { archiveCheck: false });

  const items = recentMessageContextItems([dir], {
    limit: 2,
    adapter: "speech",
    channel: "speech",
    conversationKey: "speech:session:one"
  });
  assert.deepEqual(items.map((item) => [item.direction, item.kind, item.text]), [
    ["inbound", "asr", "ASR 一"],
    ["outbound", "tts", "TTS 一"]
  ]);
  assert.match(recentMessageContextText([dir], {
    limit: 2,
    adapter: "speech",
    channel: "speech",
    conversationKey: "speech:session:one"
  }), /出站 \| speech\/tts/);
});

test("legacy raw logs migrate once while failed Outbox sends stay out of context", () => {
  const dir = temporaryDir("message-context-legacy");
  fs.writeFileSync(path.join(dir, "group-messages.jsonl"), `${JSON.stringify({
    time: 10,
    groupId: 100,
    userId: 200,
    rawMessage: "旧入站",
    messageId: "in-1"
  })}\n`, "utf8");
  fs.writeFileSync(path.join(dir, "outbox-adapter.log.jsonl"), [
    JSON.stringify({ time: 11, event: "reply_sent", message: "旧出站", data: { targetType: "group", groupId: 100, sentMessageId: "out-1", messageId: "in-1" } }),
    JSON.stringify({ time: 12, event: "reply_failed", message: "未发送", data: { targetType: "group", groupId: 100 } })
  ].join("\n") + "\n", "utf8");

  appendMessageContextToDir(dir, {
    time: 13,
    direction: "inbound",
    adapter: "napcat",
    channel: "napcat",
    conversationKey: "napcat:group:100",
    text: "新入站",
    messageId: "in-2"
  }, { archiveCheck: false });

  assert.deepEqual(recentMessageContextItems([dir], {
    limit: 10,
    adapter: "napcat",
    channel: "napcat",
    conversationKey: "napcat:group:100"
  }).map((item) => item.text), ["旧入站", "旧出站", "新入站"]);
});

test("history deduplicates before filtering and keeps the first physical write", () => {
  const dir = temporaryDir("message-context-filter-order");
  const archiveDir = path.join(dir, "conversation", "archive");
  fs.mkdirSync(archiveDir, { recursive: true });
  const archiveRecord = {
    schemaVersion: 1, id: "same-record", sequence: 1, recordedAt: "2026-08-01T00:00:00.000Z",
    time: 1_754_006_400, direction: "inbound", adapter: "napcat", channel: "napcat",
    conversationKey: "napcat:group:100", kind: "group", text: "较早副本"
  };
  const currentRecord = { ...archiveRecord, sequence: 2, recordedAt: "2026-08-01T00:01:00.000Z", time: 1_754_006_460, text: "较晚副本 needle" };
  fs.writeFileSync(path.join(archiveDir, "1~1.jsonl"), `${JSON.stringify(archiveRecord)}\n`, "utf8");
  fs.writeFileSync(messageContextCurrentPath(dir), `${JSON.stringify(currentRecord)}\n`, "utf8");
  fs.writeFileSync(messageContextArchiveIndexPath(dir), `${JSON.stringify({
    schemaVersion: 1, nextSequence: 3, archives: [{
      file: "1~1.jsonl", startedAt: archiveRecord.recordedAt, endedAt: archiveRecord.recordedAt,
      entryCount: 1, firstSequence: 1, lastSequence: 1
    }]
  })}\n`, "utf8");

  assert.deepEqual(recentMessageContextItems([dir], {
    limit: 10, includeArchives: true, query: "needle"
  }), []);
  assert.deepEqual(recentMessageContextItems([dir], {
    limit: 10, includeArchives: true
  }).map(item => item.text), ["较早副本"]);
});

test("stable endpoint message ids deduplicate explicit sends and later self echoes", () => {
  const dir = temporaryDir("message-context-dedupe");
  const sent = messageContextFromOutboxEvent("reply_sent", "已发送", {
    targetType: "group",
    groupId: 100,
    sentMessageId: "out-1"
  }, 20);
  assert.ok(sent);
  appendMessageContextToDir(dir, sent, { archiveCheck: false });
  const echo = messageContextFromHistoryRecord("group", {
    time: 21,
    groupId: 100,
    rawMessage: "已发送",
    messageId: "out-1",
    isSelf: true
  });
  assert.ok(echo);
  const appended = appendMessageContextToDir(dir, echo, { archiveCheck: false });
  assert.equal(appended?.appended, false);
  assert.equal(recentMessageContextItems([dir], 10).length, 1);
});

test("timestamps accept ISO or milliseconds and nextSequence recovers from current records", () => {
  const dir = temporaryDir("message-context-time");
  const firstAt = Date.UTC(2026, 6, 21, 10, 0, 0);
  appendMessageContextToDir(dir, {
    time: new Date(firstAt).toISOString() as unknown as number,
    direction: "inbound",
    adapter: "wecom",
    conversationKey: "wecom:one",
    text: "ISO 时间"
  }, { archiveCheck: false });
  appendMessageContextToDir(dir, {
    time: firstAt + 1_000,
    direction: "inbound",
    adapter: "wecom",
    conversationKey: "wecom:one",
    text: "毫秒时间"
  }, { archiveCheck: false });
  fs.writeFileSync(messageContextArchiveIndexPath(dir), `${JSON.stringify({ schemaVersion: 1, nextSequence: 1, archives: [] })}\n`, "utf8");
  const third = appendMessageContextToDir(dir, {
    time: firstAt / 1_000 + 2,
    direction: "inbound",
    adapter: "wecom",
    conversationKey: "wecom:one",
    text: "恢复序号"
  }, { archiveCheck: false });

  assert.equal(third?.record.sequence, 3);
  assert.deepEqual(recentMessageContextItems([dir], 10).map(item => item.time), [
    firstAt / 1_000,
    firstAt / 1_000 + 1,
    firstAt / 1_000 + 2
  ]);
});

test("message ids are scoped by gateway and archived self echoes still deduplicate", () => {
  const dir = temporaryDir("message-context-scope");
  const now = Date.UTC(2026, 6, 21, 12, 0, 0);
  const old = now / 1_000 - 80 * 60 * 60;
  for (const gatewayId of ["route-a", "route-b"]) {
    appendMessageContextToDir(dir, {
      time: old,
      direction: "outbound",
      adapter: "napcat",
      transport: "napcat",
      gatewayId,
      instanceId: "qq-main",
      conversationKey: `napcat:gateway:${gatewayId}:instance:qq-main:group:100`,
      text: `回复 ${gatewayId}`,
      messageId: "same-id"
    }, { archiveCheck: false, now });
  }
  appendMessageContextToDir(dir, {
    time: now / 1_000,
    direction: "inbound",
    adapter: "napcat",
    gatewayId: "route-a",
    instanceId: "qq-main",
    conversationKey: "napcat:gateway:route-a:instance:qq-main:group:100",
    text: "当前消息",
    messageId: "current"
  }, { now });

  const echo = messageContextFromHistoryRecord("group", {
    time: now / 1_000 + 1,
    groupId: 100,
    rawMessage: "回复 route-a",
    messageId: "same-id",
    isSelf: true,
    gatewayId: "route-a",
    instanceId: "qq-main"
  });
  assert.ok(echo);
  assert.equal(appendMessageContextToDir(dir, echo, { archiveCheck: false, now })?.appended, false);
  assert.equal(recentMessageContextItems([dir], { limit: 10, includeArchives: true }).length, 3);
});

test("voice context keeps opaque evidence and endpoint metadata without host identity", () => {
  const dir = temporaryDir("message-context-speaker");
  const voice = messageContextFromHistoryRecord("voice", {
    time: Date.now() / 1_000,
    rawMessage: "明天三点开会",
    kind: "asr",
    adapterType: "speech",
    transport: "rabipc",
    sessionId: "meeting-one",
    source: "remote_audio",
    channelType: "speech.remote_audio",
    sourceDeviceId: "meeting-room-pc",
    sourceDeviceName: "Meeting Room PC",
    sourceDeviceKind: "windows_audio_client",
    sourceStreamId: "capture-stream-42",
    sourceArea: "meeting-room",
    sourceHostId: "host-guid-one",
    sourceHostName: "Studio PC",
    provider: "dashscope",
    model: "paraformer-v2",
    language: "zh",
    sampleRate: 16000,
    audioFormat: "pcm_s16le",
    channels: 1,
    ingestedAt: "2026-07-23T10:00:03.300Z",
    startedAt: "2026-07-23T10:00:00.000Z",
    endedAt: "2026-07-23T10:00:03.200Z",
    durationSeconds: 3.2,
    peak: 0.42,
    rms: 0.18,
    speakerId: "person-qiu-yu",
    speakerName: "秋雨",
    speakerKind: "known",
    speakerConfidence: 0.94,
    speakerDecision: "voiceprint",
    voiceprintId: "voiceprint-qiu-yu",
    speakerVerified: true,
    segments: [
      {
        id: 0,
        start: 0,
        end: 1.2,
        text: "明天三点开会",
        speakerLabel: "Speaker 1",
        speakerId: "voiceprint-a",
        speakerDecision: "voiceprint_auto_match",
        words: [{ id: 0, word: "明天", start: 0, end: 0.4, probability: 0.95 }]
      },
      { id: 1, start: 1.3, end: 2.1, text: "好的", speakerLabel: "Speaker 2", speakerClusterId: "cluster-guest", speakerDecision: "voiceprint_unknown_cluster" }
    ]
  });
  const heartbeat = messageContextFromHistoryRecord("heartbeat", {
    time: Date.now() / 1_000 + 1,
    rawMessage: "检查进度"
  });
  assert.ok(voice);
  assert.ok(heartbeat);
  appendMessageContextToDir(dir, voice, { archiveCheck: false });
  appendMessageContextToDir(dir, heartbeat, { archiveCheck: false });

  const items = recentMessageContextItems([dir], 10);
  assert.equal(items[0].speakerId, undefined);
  assert.equal(items[0].speakerName, undefined);
  assert.equal(items[0].speakerKind, undefined);
  assert.equal(items[0].source, "remote_audio");
  assert.equal(items[0].channelType, "speech.remote_audio");
  assert.equal(items[0].sourceDeviceId, "meeting-room-pc");
  assert.equal(items[0].sourceDeviceKind, "windows_audio_client");
  assert.equal(items[0].sourceStreamId, "capture-stream-42");
  assert.equal(items[0].sourceHostId, "host-guid-one");
  assert.equal(items[0].sourceHostName, "Studio PC");
  assert.equal(items[0].provider, "dashscope");
  assert.equal(items[0].model, "paraformer-v2");
  assert.equal(items[0].sampleRate, 16000);
  assert.equal(items[0].audioFormat, "pcm_s16le");
  assert.equal(items[0].channels, 1);
  assert.equal(items[0].durationSeconds, 3.2);
  assert.equal(items[0].peak, 0.42);
  assert.equal(items[0].rms, 0.18);
  assert.equal(items[0].voiceprintId, "voiceprint-qiu-yu");
  assert.equal(items[0].segments?.[0]?.speakerId, undefined);
  assert.equal(items[0].segments?.[0]?.speakerName, undefined);
  assert.equal(items[0].segments?.[0]?.words?.[0]?.word, "明天");
  assert.equal(items[0].segments?.[0]?.words?.[0]?.probability, 0.95);
  assert.equal(items[0].speakerVerified, undefined);
  assert.equal(items[0].segments?.[1]?.speakerClusterId, "cluster-guest");
  assert.match(recentMessageContextText([dir], 10), /Speaker 1：明天三点开会/);
  assert.match(recentMessageContextText([dir], 10), /cluster-guest：好的/);
  assert.doesNotMatch(recentMessageContextText([dir], 10), /voiceprint-a：/);
  assert.doesNotMatch(recentMessageContextText([dir], 10), /秋雨/);
  assert.equal(items[1].adapter, "heartbeat");
});

test("attachment-only messages remain visible without persisting local paths", () => {
  const dir = temporaryDir("message-context-attachment-only");
  const record = messageContextFromHistoryRecord("role_panel", {
    time: Date.now() / 1_000,
    roleId: "Rabi",
    rawMessage: "",
    attachments: [{
      id: "attachment-one",
      kind: "file",
      fileName: "C:\\Users\\PrivateUser\\Documents\\meeting-notes.pdf",
      mimeType: "application/pdf",
      size: 128
    }]
  });
  assert.ok(record);
  assert.equal(record.text, "[附件消息] meeting-notes.pdf");
  assert.equal(record.attachments?.[0]?.name, "meeting-notes.pdf");
  assert.doesNotMatch(JSON.stringify(record), /PrivateUser|Documents/);
  appendMessageContextToDir(dir, record, { archiveCheck: false });
  assert.equal(recentMessageContextItems([dir], 10)[0]?.text, "[附件消息] meeting-notes.pdf");
});

test("legacy RabiLink archived segments are imported into the canonical ledger", () => {
  const dir = temporaryDir("message-context-rabilink-archive");
  const archiveDir = path.join(dir, "rabilink-conversations");
  fs.mkdirSync(archiveDir, { recursive: true });
  fs.writeFileSync(path.join(archiveDir, "2026-07-20.jsonl"), `${JSON.stringify({
    schemaVersion: 1,
    entryId: "rabilink-archived-1",
    recordedAt: "2026-07-20T10:00:00.000Z",
    time: Date.UTC(2026, 6, 20, 10, 0, 0) / 1_000,
    direction: "user_to_agent",
    kind: "voice_transcript",
    channel: "rabilink",
    text: "归档眼镜消息",
    sourceDeviceKind: "wearable",
    transport: "rabilink",
    sessionId: "glasses-one"
  })}\n`, "utf8");
  appendMessageContextToDir(dir, {
    time: Date.UTC(2026, 6, 21, 10, 0, 0) / 1_000,
    direction: "inbound",
    adapter: "wearable",
    transport: "rabilink",
    conversationKey: "wearable:session:glasses-one",
    text: "当前眼镜消息"
  }, { archiveCheck: false });

  const items = recentMessageContextItems([dir], { limit: 10, adapter: "wearable" });
  assert.deepEqual(items.map(item => item.text), ["归档眼镜消息", "当前眼镜消息"]);
  assert.equal(items[0].transport, "rabilink");
});

test("Feishu conversation context is isolated by source chat and shared with replies", () => {
  const inboundA = messageContextFromHistoryRecord("feishu", {
    time: 1,
    rawMessage: "chat A",
    messageId: "om-a",
    adapterType: "feishu",
    chatId: "oc-a",
    groupId: "oc-a",
    userId: "ou-user",
    messageType: "text"
  });
  const inboundB = messageContextFromHistoryRecord("feishu", {
    time: 2,
    rawMessage: "chat B",
    messageId: "om-b",
    adapterType: "feishu",
    chatId: "oc-b",
    groupId: "oc-b",
    userId: "ou-user",
    messageType: "text"
  });
  const outboundA = messageContextFromOutboxEvent("feishu_reply_sent", "reply A", {
    adapterType: "feishu",
    targetType: "group",
    groupId: "oc-a",
    chatId: "oc-a",
    text: "reply A"
  }, 3);

  assert.equal(inboundA?.conversationKey, "feishu:chat:oc-a");
  assert.equal(inboundB?.conversationKey, "feishu:chat:oc-b");
  assert.notEqual(inboundA?.conversationKey, inboundB?.conversationKey);
  assert.equal(outboundA?.conversationKey, inboundA?.conversationKey);
});
