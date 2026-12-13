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

async function readEventsUntil(response, type) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const events = [];
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new Error(`SSE closed before ${type}`);
      buffer += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = buffer.indexOf("\n\n")) >= 0) {
        const lines = buffer.slice(0, boundary).split("\n");
        buffer = buffer.slice(boundary + 2);
        const event = lines.find((line) => line.startsWith("event: "))?.slice(7);
        const data = lines.find((line) => line.startsWith("data: "))?.slice(6);
        if (event && data) events.push({ event, data: JSON.parse(data) });
        if (event === type) return events;
      }
    }
  } finally {
    await reader.cancel();
  }
}

test("portable devices persist idempotent delivered and played receipts for their targeted message", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rabilink-relay-message-receipts-"));
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.resolve("scripts/rabilink-relay-server.mjs")], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      RABILINK_RELAY_DATA_DIR: directory,
      RABILINK_RELAY_WEBGUI_DIST_DIR: path.join(directory, "missing-webgui")
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
  try {
    await waitForHealth(baseUrl, child);
    const account = await fetch(`${baseUrl}/manage/api/accounts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "message-receipt-test", password: "strong-test-password" })
    });
    assert.equal(account.status, 200);
    const cookie = String(account.headers.get("set-cookie") || "").split(";")[0];
    const appResponse = await fetch(`${baseUrl}/manage/api/apps`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: "Message receipts" })
    });
    const token = (await appResponse.json()).app.token;
    const worker = await fetch(`${baseUrl}/worker/tasks?taskFormat=opaque-v1&deviceId=pc-receipts&deviceGuid=guid-receipts&deviceName=Receipt%20PC&waitMs=0`, {
      headers: { "x-rabilink-token": token }
    });
    assert.equal(worker.status, 200);
    const target = await fetch(`${baseUrl}/api/rabilink/mobile/target`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-rabilink-token": token },
      body: JSON.stringify({ targetDeviceId: "pc-receipts" })
    });
    assert.equal(target.status, 200);
    const registeredPhoneId = "rabi-phone-0123456789abcdef";
    const phoneStream = await fetch(`${baseUrl}/api/rabilink/events?deviceId=${registeredPhoneId}&deviceKind=phone`, {
      headers: { "x-rabilink-token": token }
    });
    assert.equal(phoneStream.status, 200);
    await phoneStream.body.cancel();
    const rejectedTarget = await fetch(`${baseUrl}/worker/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-rabilink-token": token },
      body: JSON.stringify({ messages: [
        { text: "must not be partially published", deliveryId: "atomic-valid" },
        { text: "mistyped Android id", deliveryId: "atomic-invalid", targetDeviceIds: ["rabi-phone-0123456789abcd"] }
      ] })
    });
    assert.equal(rejectedTarget.status, 422);
    assert.equal((await rejectedTarget.json()).errorCode, "RABILINK_PHONE_TARGET_NOT_REGISTERED");
    const beforePush = await fetch(`${baseUrl}/api/rabilink/devices/messages?deviceId=phone-one&deviceKind=phone&waitMs=0&stream=1`, {
      headers: { "x-rabilink-token": token }
    });
    assert.deepEqual((await beforePush.json()).messages, []);
    const acceptedTarget = await fetch(`${baseUrl}/worker/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-rabilink-token": token },
      body: JSON.stringify({ text: "registered phone delivery", deliveryId: "registered-target", targetDeviceIds: [registeredPhoneId] })
    });
    assert.equal(acceptedTarget.status, 200);
    assert.deepEqual((await acceptedTarget.json()).messages[0].targetDeviceIds, [registeredPhoneId]);
    const pushed = await fetch(`${baseUrl}/worker/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-rabilink-token": token },
      body: JSON.stringify({
        text: "receipt smoke",
        deliveryId: "receipt-delivery-one",
        proactive: true,
        targetDeviceIds: ["phone-one"],
        targetDeviceKinds: ["phone"],
        presentation: ["text", "tts"]
      })
    });
    assert.equal(pushed.status, 200);
    const pushedBody = await pushed.json();
    const messageId = pushedBody.messages[0].id;

    const post = (endpoint, body) => fetch(`${baseUrl}${endpoint}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-rabilink-token": token },
      body: JSON.stringify(body)
    });
    const chat = { type: "rabilink.message", deliveryMode: "direct", sourceDeviceKind: "phone",
      sourceDeviceId: registeredPhoneId, clientMessageId: "mobile-status-1", routeProfileId: "test-route", text: "Status check" };
    const receiptKey = "a".repeat(64);
    const separateApp = await fetch(`${baseUrl}/manage/api/apps`, {
      method: "POST", headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: "Separate receipt application" })
    });
    assert.equal(separateApp.status, 200);
    const otherAppToken = (await separateApp.json()).app.token;
    const otherWorker = { deviceId: "pc-other-receipts", deviceGuid: "guid-other-receipts" };
    assert.equal((await fetch(`${baseUrl}/worker/tasks?taskFormat=opaque-v1&deviceId=${otherWorker.deviceId}&deviceGuid=${otherWorker.deviceGuid}&waitMs=0`, {
      headers: { "x-rabilink-token": otherAppToken }
    })).status, 200);
    const subscribe = (deviceId, key, credential = token) => fetch(`${baseUrl}/api/rabilink/events?deviceId=${deviceId}&deviceKind=phone`, {
      headers: { "x-rabilink-token": credential, ...(key && { "x-rabilink-task-receipt-key": key }) }, signal: AbortSignal.timeout(10000)
    });
    const [ownerStream, wrongKeyStream, wrongDeviceStream, wrongAppStream, legacyStream] = await Promise.all([
      subscribe(registeredPhoneId, receiptKey),
      subscribe(registeredPhoneId, "b".repeat(64)),
      subscribe("rabi-phone-other", receiptKey),
      subscribe(registeredPhoneId, receiptKey, otherAppToken),
      subscribe(registeredPhoneId, "")
    ]);
    const endEvent = "mobile_receipt_test_barrier";
    const streamResults = Promise.all([ownerStream, wrongKeyStream, wrongDeviceStream, wrongAppStream, legacyStream]
      .map((stream) => readEventsUntil(stream, endEvent)));
    void streamResults.catch(() => {});
    const submit = (body) => fetch(`${baseUrl}/api/rabilink/devices/input`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-rabilink-token": token, "x-rabilink-task-receipt-key": receiptKey },
      body: JSON.stringify(body)
    });
    const submitted = await submit(chat);
    assert.equal(submitted.status, 202);
    const { eventId } = await submitted.json();
    assert.equal((await (await post("/api/rabilink/devices/input", chat)).json()).eventId, eventId);
    assert.equal((await post("/api/rabilink/devices/input", { ...chat, text: "Different message" })).status, 409);
    const readTask = async () => (await fetch(`${baseUrl}/rokid/rabilink/tasks/${eventId}`, {
      headers: { "x-rabilink-token": token }
    })).json();
    const workerPath = `/worker/tasks/${eventId}`;
    const identity = { deviceId: "pc-receipts", deviceGuid: "guid-receipts" };
    assert.equal((await readTask()).chatDeliveryStatus, undefined);
    assert.equal((await post(`${workerPath}/host-received`, identity)).status, 409);
    const claimedChat = await fetch(`${baseUrl}/worker/tasks?taskFormat=opaque-v1&deviceId=pc-receipts&deviceGuid=guid-receipts&waitMs=0`, {
      headers: { "x-rabilink-token": token }
    });
    assert.equal((await claimedChat.json()).tasks[0].id, eventId);
    assert.equal((await readTask()).chatDeliveryStatus, undefined);
    assert.equal((await post(`${workerPath}/host-received`, identity)).status, 200);
    const received = await readTask();
    assert.equal(received.status, "pending");
    assert.equal(received.chatDeliveryStatus, "host_received");
    assert.equal((await post(`${workerPath}/finish`, { ...identity, chatDeliveryStatus: "delivered" })).status, 200);
    assert.equal((await post(`${workerPath}/host-received`, identity)).status, 200);
    const deliveredChat = await readTask();
    assert.equal(deliveredChat.status, "done");
    assert.equal(deliveredChat.chatDeliveryStatus, "delivered");
    const expiration = await submit({ ...chat, clientMessageId: "mobile-status-expired" });
    assert.equal(expiration.status, 202);
    const expirationId = (await expiration.json()).eventId;
    const runtimeStatePath = path.join(directory, "runtime-state.json");
    const privateState = JSON.parse(fs.readFileSync(runtimeStatePath, "utf8"));
    privateState.tasks.find((task) => task.id === expirationId).expiresAt = Date.now() - 1;
    fs.writeFileSync(runtimeStatePath, JSON.stringify(privateState));
    assert.equal((await fetch(`${baseUrl}/health`)).status, 200);
    const expired = await (await fetch(`${baseUrl}/rokid/rabilink/tasks/${expirationId}`, {
      headers: { "x-rabilink-token": token }
    })).json();
    assert.equal(expired.status, "failed");
    assert.match(expired.text, /Task expired/);
    const afterExpiration = JSON.parse(fs.readFileSync(runtimeStatePath, "utf8"));
    assert.equal(afterExpiration.tasks.find((task) => task.id === expirationId).status, "expired");
    assert.equal((await post("/worker/webgui-events", {
      ...identity, streamPath: "/api/events", eventType: endEvent, deliveryChannel: "connection", data: {}
    })).status, 202);
    const separateBarrier = await fetch(`${baseUrl}/worker/webgui-events`, {
      method: "POST", headers: { "content-type": "application/json", "x-rabilink-token": otherAppToken },
      body: JSON.stringify({ ...otherWorker, streamPath: "/api/events", eventType: endEvent, deliveryChannel: "connection", data: {} })
    });
    assert.equal(separateBarrier.status, 202);
    const [ownerEvents, wrongKeyEvents, wrongDeviceEvents, wrongAppEvents, legacyEvents] = await streamResults;
    const receiptHints = (events) => events.filter(({ event }) => event === "mobile_task_receipt_changed")
      .map(({ data }) => data);
    assert.deepEqual(receiptHints(ownerEvents).map(({ taskId }) => taskId), [eventId, eventId, expirationId]);
    assert.ok(receiptHints(ownerEvents).every((data) => Object.keys(data).sort().join(",") === "taskId,time,type"));
    assert.deepEqual(receiptHints(wrongKeyEvents), []);
    assert.deepEqual(receiptHints(wrongDeviceEvents), []);
    assert.deepEqual(receiptHints(wrongAppEvents), []);
    assert.deepEqual(receiptHints(legacyEvents), []);

    const unconfirmed = await (await post("/api/rabilink/devices/input", { ...chat, clientMessageId: "mobile-status-2" })).json();
    await fetch(`${baseUrl}/worker/tasks?taskFormat=opaque-v1&deviceId=pc-receipts&deviceGuid=guid-receipts&waitMs=0`, {
      headers: { "x-rabilink-token": token }
    });
    assert.equal((await post(`/worker/tasks/${unconfirmed.eventId}/finish`, { ...identity, chatDeliveryStatus: "host_received" })).status, 200);
    const hostOnly = await (await fetch(`${baseUrl}/rokid/rabilink/tasks/${unconfirmed.eventId}`, {
      headers: { "x-rabilink-token": token }
    })).json();
    assert.equal(hostOnly.status, "done");
    assert.equal(hostOnly.chatDeliveryStatus, "host_received");

    const retryable = await (await post("/api/rabilink/devices/input", { ...chat, clientMessageId: "mobile-status-3" })).json();
    const retryPath = `/worker/tasks/${retryable.eventId}`;
    const claimUrl = `${baseUrl}/worker/tasks?taskFormat=opaque-v1&deviceId=pc-receipts&deviceGuid=guid-receipts&waitMs=0`;
    const headers = { "x-rabilink-token": token };
    assert.equal((await (await fetch(claimUrl, { headers })).json()).tasks[0].id, retryable.eventId);
    const chatReceiptId = "agent-" + "a".repeat(64);
    const deferred = { ...identity, chatDeliveryStatus: "desktop_unavailable", chatReceiptId };
    assert.equal((await (await post(`${retryPath}/finish`, deferred)).json()).status, "waiting_for_receipt");
    const readRetryable = async () => (await fetch(`${baseUrl}/rokid/rabilink/tasks/${retryable.eventId}`, { headers })).json();
    const waiting = await readRetryable();
    assert.equal(waiting.status, "pending");
    assert.equal(waiting.chatDeliveryStatus, "delivery_unconfirmed");
    assert.equal(waiting.chatReceiptId, undefined);
    assert.equal((await post(`${retryPath}/finish`, { ...deferred, chatReceiptId: "agent-" + "b".repeat(64) })).status, 409);
    // The receipt-specific lease is bounded and old workers cannot forward it again.
    const staleWorker = await (await fetch(claimUrl.replace("waitMs=0", "waitMs=16500"), { headers })).json();
    assert.deepEqual(staleWorker.tasks, []);
    const reclaimed = (await (await fetch(claimUrl + "&chatReceiptRecovery=1", { headers })).json()).tasks[0];
    assert.equal(reclaimed.id, retryable.eventId);
    assert.equal(reclaimed.chatReceiptId, chatReceiptId);
    assert.equal((await post(`${retryPath}/finish`, { ...identity, chatDeliveryStatus: "delivered" })).status, 200);
    assert.equal((await readRetryable()).chatDeliveryStatus, "delivered");

    const ask = async (deliveryId) => {
      const result = await post("/worker/messages", {
        text: "Which version?", deliveryId, routeProfileId: "test-route",
        targetDeviceIds: ["phone-one"], deviceId: "pc-receipts", deviceGuid: "guid-receipts",
        metadata: { questionOptions: [{ id: "latest", label: "Latest" }, { id: "stable", label: "Stable" }] }
      });
      assert.equal(result.status, 200);
      return (await result.json()).messages[0];
    };
    const question = await ask("question-delivery");
    assert.deepEqual(question.questionOptions.map(option => option.label), ["Latest", "Stable"]);
    const sendAnswer = (body) => post("/api/rabilink/devices/question-answer", {
      questionId: question.deliveryId, sourceDeviceId: "phone-one", clientMessageId: "first-answer",
      questionOptionId: "stable", text: "Ignored for a selected option", ...body
    });
    assert.equal((await sendAnswer({ sourceDeviceId: "phone-two" })).status, 404);
    assert.equal((await sendAnswer({ questionOptionId: "unknown" })).status, 400);
    const copy = await Promise.all([sendAnswer({}), sendAnswer({})]);
    assert.deepEqual(copy.map(response => response.status), [202, 202]);
    const receipts = await Promise.all(copy.map(response => response.json()));
    assert.equal(receipts[0].eventId, receipts[1].eventId);
    assert.equal((await sendAnswer({ questionOptionId: "latest" })).status, 409);
    assert.equal((await ask("question-delivery")).questionAnswered, true);
    const nextQuestion = await ask("free-text-question");
    const written = await sendAnswer({ questionId: nextQuestion.deliveryId, clientMessageId: "written-answer",
      questionOptionId: "", text: " Try both versions. " });
    assert.equal(written.status, 202);
    const skipQuestion = await ask("skippable-question");
    const skipInput = { questionId: skipQuestion.deliveryId, clientMessageId: "skipped-answer",
      questionOptionId: "", text: "", questionSkipped: true };
    assert.equal((await sendAnswer({ ...skipInput, questionOptionId: "stable" })).status, 400);
    const skipped = await sendAnswer(skipInput);
    assert.equal(skipped.status, 202);
    const skippedReceipt = await skipped.json();
    const retriedSkip = await sendAnswer(skipInput);
    assert.equal(retriedSkip.status, 202);
    assert.equal((await retriedSkip.json()).eventId, skippedReceipt.eventId);
    assert.equal((await sendAnswer({ ...skipInput, questionSkipped: false, text: "用户跳过了此问题。" })).status, 409);
    const claims = await fetch(`${baseUrl}/worker/tasks?taskFormat=opaque-v1&deviceId=pc-receipts&deviceGuid=guid-receipts&limit=5&waitMs=0`, {
      headers: { "x-rabilink-token": token }
    });
    const claimed = (await claims.json()).tasks;
    assert.deepEqual(claimed.map(task => [task.id, task.questionDeliveryId, task.raw.answerText]), [
      [receipts[0].eventId, "question-delivery", "Stable"],
      [(await written.json()).eventId, "free-text-question", "Try both versions."],
      [skippedReceipt.eventId, "skippable-question", "用户跳过了此问题。"]
    ]);
    assert.deepEqual(claimed.map(task => task.raw.questionSkipped === true), [false, false, true]);

    const postReceipt = (body) => fetch(`${baseUrl}/api/rabilink/devices/message-receipts`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-rabilink-token": token },
      body: JSON.stringify(body)
    });
    const delivered = await postReceipt({
      messageId,
      deliveryId: "receipt-delivery-one",
      deviceId: "phone-one",
      deviceKind: "phone",
      state: "delivered"
    });
    assert.equal(delivered.status, 200);
    const deliveredAt = (await delivered.json()).receipt.deliveredAt;
    assert.equal(typeof deliveredAt, "number");

    const deliveredRetry = await postReceipt({
      deliveryId: "receipt-delivery-one",
      deviceId: "phone-one",
      deviceKind: "phone",
      state: "delivered"
    });
    assert.equal(deliveredRetry.status, 200);
    assert.equal((await deliveredRetry.json()).receipt.deliveredAt, deliveredAt);

    const played = await postReceipt({
      deliveryId: "receipt-delivery-one",
      deviceId: "phone-one",
      deviceKind: "phone",
      state: "played"
    });
    assert.equal(played.status, 200);
    const playedReceipt = (await played.json()).receipt;
    assert.equal(playedReceipt.deliveredAt, deliveredAt);
    assert.equal(typeof playedReceipt.playedAt, "number");

    const wrongDevice = await postReceipt({
      deliveryId: "receipt-delivery-one",
      deviceId: "phone-two",
      deviceKind: "tablet",
      state: "played"
    });
    assert.equal(wrongDevice.status, 403);

    const pageResponse = await fetch(`${baseUrl}/api/rabilink/devices/messages?deviceId=phone-one&deviceKind=phone&after=&waitMs=0&stream=1`, {
      headers: { "x-rabilink-token": token }
    });
    assert.equal(pageResponse.status, 200);
    const page = await pageResponse.json();
    assert.equal(page.messages.length, 4);
    assert.deepEqual(page.messages.slice(1).map(message => [message.deliveryId, message.questionAnswered]), [
      ["question-delivery", true], ["free-text-question", true], ["skippable-question", true]
    ]);
    assert.deepEqual(page.messages[0].receipts, [playedReceipt]);

    const persisted = JSON.parse(fs.readFileSync(path.join(directory, "runtime-state.json"), "utf8"));
    assert.deepEqual(persisted.outboxMessages.find(message => message.id === messageId)?.receipts, [playedReceipt]);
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
