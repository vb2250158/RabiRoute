import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { auditMobileEndpoint } from "./audit-rabi-mobile-endpoint.mjs";
const root = path.resolve(import.meta.dirname, "..");
const phone = "apps/rabi-mobile/android/app/src/main/java/com/rabi/link/";
const files = new Map();
const read = (relative) => { if (!files.has(relative)) files.set(relative, fs.readFileSync(path.join(root, relative), "utf8")); return files.get(relative); };
const mutate = (relative, from, to = "") => { const source = read(relative); assert.notEqual(source.indexOf(from), -1, `mutation anchor missing: ${from}`); files.set(relative, source.split(from).join(to)); };
const expectReject = (name, mutation, message) => test(name, () => { files.clear(); mutation(); assert.throws(() => auditMobileEndpoint(read), message); });
test("baseline audit passes", () => { files.clear(); assert.equal(auditMobileEndpoint(read), true); });
expectReject("BT gate mutation is rejected", () => mutate(phone + "RabiConversationService.java", "acceptsGlassCallback(callbackGeneration)", "false"));
expectReject("worker policy fencing mutation is rejected", () => mutate(phone + "modules/rokid/RabiGlassPcBackend.java", "supportsCaptureProcessing", "processingSupportRemoved"));
expectReject("chat capture consent mutation is rejected", () => mutate(phone + "MainActivity.kt", "RabiConversationService.start(this) // Message transport only.", "RabiConversationService.startRecording(this)"));

expectReject("unread summary cannot disappear", () => mutate(phone + "MainActivity.kt",
  "workspaceNavigation.unread(rows.sumOf { it.unread })", "workspaceNavigation.unread(0)"), /mobile chat is missing workspaceNavigation/);
expectReject("legacy conversations remain addressable", () => mutate(phone + "RabiChatStore.java",
  "RabiConversationRules.LEGACY_CONVERSATION_ID", "null"), /durable conversation ledger/);
expectReject("startup cannot initialize WebRTC per tunnel", () => mutate(phone + "transport/TunnelChannel.kt",
  "newPeerFactory(context)", "PeerConnectionFactory.builder().createPeerConnectionFactory()"), /shared initializer/);
expectReject("capture request is saved before starting the service", () => mutate(phone + "RabiConversationService.java",
  "rememberRecordingRequest(context);", "/* skipped */"), /persist explicit consent/);
expectReject("PCM drain must keep its scheduling guard", () => mutate(phone + "modules/rokid/RabiGlassPcBackend.java",
  "audioWriteDrainActive.compareAndSet(false, true)", "true"), /PCM wakeups/);
expectReject("the recording owner stays private", () => mutate("apps/rabi-mobile/android/app/src/main/AndroidManifest.xml",
  'android:exported="false"', 'android:exported="true"'), /internal services must be private/);
expectReject("text-free attachments are not filtered out", () => mutate("scripts/rabilink-relay-server.mjs",
  "text || attachments.length > 0", "text"), /portable opaque Relay envelope/);
