import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { GatewayDefinition } from "@rabiroute/host-api/shared/gatewayConfigModel";
import { createNapcatVideoProducer } from "./egressProducers.js";

async function fixture(t: TestContext, size = 45) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "napcat-group-video-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const file = path.join(root, "managed");
    const bytes = Buffer.alloc(size, 53);
    await fs.writeFile(file, bytes);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const route: GatewayDefinition = { id: "route", enabled: true, gatewayPort: 0, messageAdapters: ["napcat"],
        napcatInstances: [{ id: "selected", enabled: true, gatewayPort: 0, httpUrl: "http://127.0.0.1:12345", botUserId: "12345" }] };
    const request = { gatewayId: "route", routeId: "route", deliveryId: "intent", sourceDataDirs: [],
        target: { target: "group", groupId: "789", instanceId: "selected" },
        data: { attachment: { fileId: randomUUID(), fileSha256: sha256 } },
        attachments: [{ kind: "file" as const, path: file, fileName: "演示.mp4" }] };
    const actions: string[] = [];
    const chunks: Buffer[] = [];
    const state = { account: "12345", messageId: -123, stagedPath: "C:/native/clip.mp4", sha256,
        message: { message_type: "group", group_id: 789, user_id: 12345, self_id: 12345, message_id: -123,
            message: [{ type: "video", data: { file: "video.mp4" } }] } as Record<string, unknown> };
    const ok = (data: unknown) => Response.json({ status: "ok", retcode: 0, data });
    const producer = createNapcatVideoProducer({ route: () => route, transport: async (url, init) => {
        const action = new URL(String(url)).pathname.slice(1);
        actions.push(action);
        const body = JSON.parse(String(init?.body));
        switch (action) {
            case "get_login_info": return ok({ user_id: state.account });
            case "upload_file_stream": {
                const stream = { stream_id: body.stream_id, received_chunks: chunks.length, total_chunks: chunks.length };
                if (body.is_complete) {
                    assert.deepEqual(Buffer.concat(chunks), bytes);
                    return ok({ ...stream, type: "response", status: "file_complete", file_path: state.stagedPath,
                        file_size: bytes.length, sha256: state.sha256 });
                }
                assert.match(body.filename, /^[0-9a-f]{64}\.mp4$/);
                assert.equal(body.expected_sha256, sha256);
                assert.equal(body.chunk_index, chunks.length);
                chunks.push(Buffer.from(body.chunk_data, "base64"));
                return ok({ ...stream, type: "stream", status: "chunk_received", received_chunks: chunks.length, total_chunks: body.total_chunks });
            }
            case "send_group_msg":
                assert.deepEqual(body, { group_id: "789", message: [{ type: "video", data: { file: state.stagedPath } }] });
                return ok({ message_id: state.messageId });
            case "get_msg":
                assert.deepEqual(body, { message_id: "-123" });
                return ok(state.message);
            default: throw new Error("Unexpected call " + action);
        }
    } });
    return { state, actions, chunks, request, send: () => producer.send(request) };
}

test("group video uses only the selected instance's streamed file and confirms a native video in the original group", async t => {
    const f = await fixture(t, 1024 * 1024 + 7);
    assert.deepEqual(await f.send(), { messageId: "-123" });
    assert.ok(f.chunks.length > 1);
    assert.deepEqual(f.actions.filter(action => !["get_login_info", "upload_file_stream"].includes(action)), ["send_group_msg", "get_msg"]);
    const cq = await fixture(t);
    delete cq.state.message.user_id;
    cq.state.message.sender = { user_id: "12345" };
    cq.state.message.message = "[CQ:video,file=clip.mp4]";
    assert.deepEqual(await cq.send(), { messageId: "-123" });
    const url = await fixture(t);
    url.state.message.message = [{ type: "video", data: { url: "https://example.invalid/video.mp4" } }];
    assert.deepEqual(await url.send(), { messageId: "-123" });
});

test("group video rejects a changed account, hash or unsafe staging result before posting", async t => {
    for (const change of [{ account: "54321" }, { sha256: "f".repeat(64) }, { stagedPath: "https://example.invalid/clip.mp4" }]) {
        const f = await fixture(t);
        Object.assign(f.state, change);
        await assert.rejects(f.send(), /QQ_API_ACCOUNT_MISMATCH|QQ_NATIVE_UPLOAD_COMPLETION_UNCONFIRMED|QQ_NATIVE_EGRESS_STAGED_FILE_UNAVAILABLE/);
        assert.ok(!f.actions.includes("send_group_msg"));
    }
});

test("a file, foreign message, absent video or missing receipt cannot confirm delivery or trigger a second post", async t => {
    const invalid = await fixture(t);
    invalid.state.messageId = 0;
    await assert.rejects(invalid.send(), /QQ_NATIVE_EGRESS_MESSAGE_ID_INVALID/);
    assert.ok(!invalid.actions.includes("get_msg"));
    for (const change of [{ message: [{ type: "file", data: { file: "clip.mp4" } }] }, { message: [] },
        { message: [{ type: "video", data: {} }] }, { message: "[CQ:video,file= ]" }, { sender: { user_id: 555 } },
        { user_id: 555 }, { self_id: 555 }, { group_id: 456 }, { message_id: -456 }]) {
        const f = await fixture(t);
        Object.assign(f.state.message, change);
        await assert.rejects(f.send(), /QQ_VIDEO_UNCONFIRMED: message_id=-123/);
        assert.equal(f.actions.filter(action => action === "send_group_msg").length, 1);
        assert.ok(!f.actions.includes("upload_group_file"));
    }
});
