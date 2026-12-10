import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });
}

async function waitForHealth(baseUrl, child) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (child.exitCode != null) throw new Error(`relay exited with code ${child.exitCode}`);
    try {
      if ((await fetch(`${baseUrl}/health`)).ok) return;
    } catch {
      // Relay is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("relay did not become healthy");
}

test("relay stores mobile chat attachments per application and requires authenticated download", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rabilink-relay-device-media-"));
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const staleMedia = path.join(directory, "device-media", "stale-app", "stale.bin");
  fs.mkdirSync(path.dirname(staleMedia), { recursive: true });
  fs.writeFileSync(staleMedia, "expired");
  const staleTime = new Date(Date.now() - 2 * 60 * 60 * 1000);
  fs.utimesSync(staleMedia, staleTime, staleTime);
  const child = spawn(process.execPath, [path.resolve("scripts/rabilink-relay-server.mjs")], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      RABILINK_RELAY_DATA_DIR: directory,
      RABILINK_RELAY_DEVICE_MEDIA_TTL_MS: String(60 * 60 * 1000),
      RABILINK_RELAY_WEBGUI_DIST_DIR: path.join(directory, "missing-webgui")
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
  try {
    await waitForHealth(baseUrl, child);
    assert.equal(fs.existsSync(staleMedia), false);
    const account = await fetch(`${baseUrl}/manage/api/accounts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "device-media-test", password: "strong-test-password" })
    });
    assert.equal(account.status, 200);
    const cookie = String(account.headers.get("set-cookie") || "").split(";")[0];

    const createApp = async (name) => {
      const response = await fetch(`${baseUrl}/manage/api/apps`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ name })
      });
      assert.equal(response.status, 200);
      return (await response.json()).app.token;
    };
    const ownerToken = await createApp("Media owner");
    const otherToken = await createApp("Other app");
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 1, 2, 3, 4]);
    const upload = await fetch(`${baseUrl}/api/rabilink/devices/media?fileName=..%2Fphoto.jpg`, {
      method: "POST",
      headers: { "content-type": "image/jpeg", "x-rabilink-token": ownerToken },
      body: bytes
    });
    assert.equal(upload.status, 201);
    const attachment = (await upload.json()).attachment;
    assert.equal(attachment.fileName, "photo.jpg");
    assert.equal(attachment.kind, "image");
    assert.equal(attachment.size, bytes.length);

    const download = await fetch(`${baseUrl}${attachment.downloadPath}`, {
      headers: { "x-rabilink-token": ownerToken }
    });
    assert.equal(download.status, 200);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);

    const isolated = await fetch(`${baseUrl}${attachment.downloadPath}`, {
      headers: { "x-rabilink-token": otherToken }
    });
    assert.equal(isolated.status, 404);
    assert.equal((await fetch(`${baseUrl}${attachment.downloadPath}`)).status, 401);

    const arbitraryFile = await fetch(`${baseUrl}/api/rabilink/devices/media?fileName=payload.html`, {
      method: "POST",
      headers: { "content-type": "text/html", "x-rabilink-token": ownerToken },
      body: "ordinary attachment"
    });
    assert.equal(arbitraryFile.status, 201);
    const arbitraryAttachment = (await arbitraryFile.json()).attachment;
    assert.equal(arbitraryAttachment.kind, "file");
    const arbitraryDownload = await fetch(`${baseUrl}${arbitraryAttachment.downloadPath}`, {
      headers: { "x-rabilink-token": ownerToken }
    });
    assert.equal(arbitraryDownload.status, 200);
    assert.equal(arbitraryDownload.headers.get("content-type"), "application/octet-stream");

    const worker = await fetch(`${baseUrl}/worker/tasks?taskFormat=opaque-v1&deviceId=pc-media&deviceGuid=guid-media&deviceName=Media%20PC&waitMs=0`, {
      headers: { "x-rabilink-token": ownerToken }
    });
    assert.equal(worker.status, 200);
    const selectTarget = await fetch(`${baseUrl}/api/rabilink/mobile/target`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-rabilink-token": ownerToken },
      body: JSON.stringify({ targetDeviceId: "pc-media" })
    });
    assert.equal(selectTarget.status, 200);
    const preferenceInput = await fetch(`${baseUrl}/api/rabilink/devices/input`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-rabilink-token": ownerToken },
      body: JSON.stringify({
        text: "用户明确更新了主动性偏好：balanced",
        type: "rabilink.preference",
        deliveryMode: "observe",
        sender: "RabiLink Phone",
        sourceDeviceId: "phone-owner",
        sourceDeviceKind: "phone",
        channelType: "settings",
        routeProfileId: "route-companion",
        proactivityPreference: "balanced",
        preferenceKind: "proactivity",
        preferenceValue: "balanced",
        explicitPreference: true
      })
    });
    assert.equal(preferenceInput.status, 202);
    const preferenceClaim = await fetch(`${baseUrl}/worker/tasks?taskFormat=opaque-v1&deviceId=pc-media&deviceGuid=guid-media&deviceName=Media%20PC&waitMs=0`, {
      headers: { "x-rabilink-token": ownerToken }
    });
    assert.equal(preferenceClaim.status, 200);
    const preferenceReceipt = (await preferenceClaim.json()).tasks[0];
    assert.equal(preferenceReceipt.inputFormat, "opaque-v1");
    const preferenceTask = preferenceReceipt.raw;
    assert.equal(preferenceTask.type, "rabilink.preference");
    assert.equal(preferenceTask.routeProfileId, "route-companion");
    assert.equal(preferenceTask.channelType, "settings");
    assert.equal(preferenceTask.proactivityPreference, "balanced");
    assert.equal(preferenceTask.preferenceKind, "proactivity");
    assert.equal(preferenceTask.preferenceValue, "balanced");
    assert.equal(preferenceTask.explicitPreference, true);

    const voiceBytes = Buffer.from([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70]);
    const voiceUpload = await fetch(`${baseUrl}/api/rabilink/devices/media?fileName=voice.m4a`, {
      method: "POST",
      headers: { "content-type": "audio/mp4", "x-rabilink-token": ownerToken },
      body: voiceBytes,
    });
    assert.equal(voiceUpload.status, 201);
    const voiceAttachment = (await voiceUpload.json()).attachment;
    assert.equal(voiceAttachment.kind, "audio");
    assert.equal(voiceAttachment.contentType, "audio/mp4");
    assert.equal(voiceAttachment.size, voiceBytes.length);

    const mediaInput = {
      type: "rabilink.message", deliveryMode: "direct", source: "rabilink-phone-chat",
      sourceDeviceKind: "phone", sourceDeviceId: "phone-owner", sessionId: "phone-owner",
      routeProfileId: "route-companion", clientMessageId: "phone-text-cf865928-285a-4283-8587-3654eeb8f02c",
      channelType: "chat", transport: "phone-chat-backend", text: "手机发送的媒体消息",
      capturedAt: 1796832000000, attachments: [voiceAttachment],
    };
    const sendMedia = (body) => fetch(`${baseUrl}/api/rabilink/devices/input`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-rabilink-token": ownerToken,
        "x-rabilink-portable-target": "pc-media", "x-rabilink-expected-worker-id": "pc-media" },
      body: JSON.stringify(body),
    });
    const submitted = await sendMedia(mediaInput);
    assert.equal(submitted.status, 202);
    const { eventId } = await submitted.json();
    const repeated = await sendMedia(mediaInput);
    assert.equal(repeated.status, 202);
    assert.equal((await repeated.json()).eventId, eventId);
    assert.equal((await sendMedia({ ...mediaInput, attachments: [attachment] })).status, 409);
    const mediaClaim = await fetch(`${baseUrl}/worker/tasks?taskFormat=opaque-v1&deviceId=pc-media&deviceGuid=guid-media&deviceName=Media%20PC&waitMs=0`, {
      headers: { "x-rabilink-token": ownerToken },
    });
    assert.equal(mediaClaim.status, 200);
    const mediaTasks = (await mediaClaim.json()).tasks;
    assert.equal(mediaTasks.length, 1);
    assert.equal(mediaTasks[0].id, eventId);
    assert.deepEqual(mediaTasks[0].raw, mediaInput);
    const voiceDownload = await fetch(`${baseUrl}${mediaTasks[0].raw.attachments[0].downloadPath}`, {
      headers: { "x-rabilink-token": ownerToken },
    });
    assert.equal(voiceDownload.status, 200);
    assert.equal(voiceDownload.headers.get("content-type"), "application/octet-stream");
    assert.deepEqual(Buffer.from(await voiceDownload.arrayBuffer()), voiceBytes);

    const attachmentOnly = await fetch(`${baseUrl}/worker/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-rabilink-token": ownerToken },
      body: JSON.stringify({
        text: "",
        deliveryId: "attachment-only-delivery",
        proactive: true,
        targetDeviceKinds: ["phone"],
        presentation: ["text"],
        attachments: [arbitraryAttachment]
      })
    });
    assert.equal(attachmentOnly.status, 200);
    const phoneMessages = await fetch(`${baseUrl}/api/rabilink/devices/messages?deviceId=phone-test&deviceKind=phone&after=&waitMs=0&stream=1`, {
      headers: { "x-rabilink-token": ownerToken }
    });
    assert.equal(phoneMessages.status, 200);
    const page = await phoneMessages.json();
    assert.equal(page.messages.length, 1);
    assert.equal(page.messages[0].text, "");
    assert.equal(page.messages[0].attachments[0].fileName, "payload.html");
  } finally {
    child.kill();
    await new Promise((resolve) => {
      if (child.exitCode != null) return resolve();
      child.once("exit", resolve);
      setTimeout(resolve, 2000);
    });
    fs.rmSync(directory, { recursive: true, force: true });
  }
  assert.equal(stderr.includes("SyntaxError"), false, stderr);
});
