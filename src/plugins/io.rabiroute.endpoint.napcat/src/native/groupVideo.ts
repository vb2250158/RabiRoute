import { createHash } from "node:crypto";
import { extname } from "node:path";
import type { MessageEndpointVariantSendInput } from "@rabiroute/plugin-sdk";
import { qqReadSettings } from "@rabiroute/host-api/shared/qqReadSettings";
import {
    callNapcatApi, NapcatApiError, uploadNapcatManagedFileStream, verifyNapcatApiIdentity,
    type NapcatApiSelection, type NapcatApiTransportContext
} from "../manager/napcatApiTransport.js";
import { qqMessageMedia } from "../manager/qqMessageMedia.js";
import { readExactQqMessage } from "../manager/qqMessageRoutes.js";

const videoActions = new Set(["send_group_msg"]);

/** Upload to the selected instance, then send only its verified native file as a video. */
export async function sendManagedGroupVideo(input: MessageEndpointVariantSendInput, groupId: string,
    context: NapcatApiTransportContext, selection: NapcatApiSelection, signal: AbortSignal) {
    const attachment = input.attachments?.length === 1 ? input.attachments[0] : undefined;
    if (attachment?.kind !== "file") throw new NapcatApiError(422, "QQ_NATIVE_EGRESS_MANAGED_ATTACHMENT_REQUIRED");
    const sha256 = (input.data.attachment as { fileSha256: string }).fileSha256;
    const streamId = createHash("sha256").update(JSON.stringify([
        "napcat.video", input.gatewayId, input.routeId, selection.instanceId, selection.botUserId, groupId, input.deliveryId, sha256
    ])).digest("hex");
    const extension = extname(attachment.fileName);
    const staged = await uploadNapcatManagedFileStream(context, selection, {
        streamId, fileRetentionMs: 300_000,
        chunkBytes: Math.max(1, Math.min(1024 * 1024, Math.floor((qqReadSettings.jsonBytes - 4096) * 3 / 4))),
        fileExtension: /^\.[a-zA-Z0-9]{1,10}$/.test(extension) ? extension : undefined
    }, { path: attachment.path, sha256 }, signal);
    if (!/^(?:[a-zA-Z]:[\\/]|\/(?!\/))/.test(staged.nativePath)) {
        throw new NapcatApiError(503, "QQ_NATIVE_EGRESS_STAGED_FILE_UNAVAILABLE");
    }
    const result = await callNapcatApi(context, selection, "send_group_msg", {
        group_id: groupId, message: [{ type: "video", data: { file: staged.nativePath } }]
    }, videoActions, signal) as { message_id?: unknown } | null;
    const id = result?.message_id;
    if ((typeof id !== "string" && !Number.isSafeInteger(id)) || !/^-?[1-9]\d{0,19}$/.test(String(id))) {
        throw new NapcatApiError(503, "QQ_NATIVE_EGRESS_MESSAGE_ID_INVALID");
    }
    const messageId = String(id);
    // The write may have succeeded. Keep the original ID for reconciliation and never send a fallback.
    try {
        const message = await readExactQqMessage({ endpoint: selection, kind: "group", target: groupId, messageId,
            signal, current: selection.assertCurrent, transport: context.transport });
        await verifyNapcatApiIdentity(context, selection, signal);
        const senders = [message.user_id, message.sender?.user_id].filter(id => id !== undefined);
        if (senders.length && senders.every(id => String(id) === selection.botUserId)
            && (message.self_id === undefined || String(message.self_id) === selection.botUserId)
            && qqMessageMedia(message.message).some(media => media.kind === "video" && (media.file?.trim() || media.url?.trim()))) {
            return { messageId };
        }
    } catch {
        // Read failures have the same uncertain delivery semantics as an unexpected native message.
    }
    throw new Error(`QQ_VIDEO_UNCONFIRMED: message_id=${messageId}`);
}
