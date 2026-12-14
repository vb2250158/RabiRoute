import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { finished } from "node:stream/promises";
import { MAX_VIDEO_BYTES, PART_BYTES, SMALL_VIDEO_BYTES, inspectBilibiliVideo, stageBilibiliVideo } from "./videoFile.mjs";

const maxConcurrent = 2;
const maxReceipts = 128;
const receiptLifetimeMs = 30 * 60_000;
const resourcePattern = "^[A-Za-z0-9._:-]{1,128}$";
const uploadRefPattern = "^[a-f0-9-]{36}$";
const resourceId = new RegExp(resourcePattern);
const providerToken = /^[A-Za-z0-9._~+\/=-]{1,1024}$/;
const text = { type: "string" };
const int = { type: "integer" };
const nat = { type: "integer", minimum: 0 };
const reqBody = schema => ({ kind: "json", schema, maxBytes: 16 * 1024 });
const checkedInt = value => Number.isSafeInteger(value) ? value : undefined;
const trimText = value => typeof value === "string" ? value.trim() : "";
const charLength = value => [...value].length;
const videoStates = ["all", "is_pubing", "pubed", "not_pubed"];

function credentialIdentity(credential) {
  return createHash("sha256").update(JSON.stringify([credential.clientId, credential.accessToken])).digest("hex");
}

function normalizeSubmission(body) {
  const title = trimText(body?.title);
  const desc = trimText(body?.description);
  const source = trimText(body?.repostSource);
  const tag = Array.isArray(body?.tags) && body.tags.every(item => typeof item === "string" && item.trim() && !item.includes(","))
    ? body.tags.map(item => item.trim()).join(",") : "";
  if (!title || charLength(title) >= 80 || charLength(desc) >= 250 || !tag || charLength(tag) >= 200
      || !Number.isSafeInteger(body?.category) || body.category < 1 || ![1, 2].includes(body?.copyright)
      || (body.copyright === 2 && !source)) return undefined;
  return { title, tid: body.category, tag, desc, copyright: body.copyright,
    ...(source && body.copyright === 2 ? { source } : {}), no_reprint: body.allowReprint === false ? 1 : 0 };
}

function normalizeDraft(data) {
  const fields = {
    title: typeof data.title === "string" ? data.title : undefined, category: checkedInt(data.tid),
    description: typeof data.desc === "string" ? data.desc : undefined,
    state: checkedInt(data.addit_info?.state),
    stateDescription: typeof data.addit_info?.state_desc === "string" ? data.addit_info.state_desc : undefined,
    rejectReason: typeof data.addit_info?.reject_reason === "string" ? data.addit_info.reject_reason : undefined,
    createdAt: checkedInt(data.ctime), publishedAt: checkedInt(data.ptime), duration: checkedInt(data.video_info?.duration)
  };
  return { resourceId: data.resource_id, ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) };
}

export function createBilibiliVideoOperations({ env, now = Date.now, call, operation, object, fail, ok, credentialFor }) {
  const receipts = new Map();
  let uploading = 0;
  const credentialMissing = () => fail(409, "Configure the selected Bilibili Open Platform account on this host.", {}, "not_started");
  const expired = () => fail(409, "No active uploaded file belongs to the selected account and upload reference.", {}, "not_started");
  const clearExpired = () => {
    for (const [id, receipt] of receipts) {
      if (receipt.state !== "submitting" && receipt.expiresAt <= now()) receipts.delete(id);
    }
  };

  async function sendVideoBytes(input, credential, file, endpoint, query, start, end) {
    const body = createReadStream(file.staged, { start, end });
    // Attach stream completion before fetch so a synchronous abort still releases its file handle.
    const settled = finished(body, { cleanup: true }).catch(() => {});
    try {
      return await call(input, endpoint, body, { credential, method: "POST", upload: true,
        query, timeoutMs: 120_000, contentLength: end - start + 1 });
    } finally {
      body.destroy();
      await settled;
    }
  }

  async function inspect(input) {
    const accountRef = input.path.accountRef;
    if (!credentialFor(accountRef)) return credentialMissing();
    if (uploading >= maxConcurrent) return fail(409, "The Bilibili video queue is full.");
    uploading++;
    try {
      const directory = env["RABIROUTE_BILIBILI_" + accountRef + "_VIDEO_DIR"];
      return ok(await inspectBilibiliVideo(directory, input.body?.relativePath, input.signal));
    } catch {
      return fail(input.signal?.aborted ? 408 : 400, "Cannot verify this file in the selected account's video directory.");
    } finally {
      uploading--;
    }
  }

  async function upload(input) {
    const accountRef = input.path.accountRef;
    const credential = credentialFor(accountRef);
    if (!credential) return credentialMissing();
    clearExpired();
    if (uploading >= maxConcurrent || receipts.size + uploading >= maxReceipts) {
      return fail(409, "The Bilibili video upload queue is full.", {}, "not_started");
    }
    uploading += 1;
    let file;
    try {
      try {
        file = await stageBilibiliVideo(env[`RABIROUTE_BILIBILI_${accountRef}_VIDEO_DIR`],
          input.body?.relativePath, input.body?.sha256, input.signal);
      } catch {
        if (input.signal?.aborted) return fail(408, "Upload canceled before sending the file to Bilibili.", {}, "not_started");
        return fail(400, "The video must be a verified MP4 or FLV in the selected account's configured video directory.", {}, "not_started");
      }
      const small = file.bytes <= SMALL_VIDEO_BYTES;
      const init = await call(input, "/arcopen/fn/archive/video/init", JSON.stringify({ name: file.name, utype: small ? "1" : "0" }), { credential });
      if (init.failure) return init.failure;
      const token = trimText(init.data.upload_token);
      if (!providerToken.test(token)) return fail(502, "Bilibili did not supply an upload token.", { ...init.requestId, uncertain: true }, "unknown");
      const query = { upload_token: token };
      let result;
      if (small) {
        result = await sendVideoBytes(input, credential, file, "/video/v2/upload", query, 0, file.bytes - 1);
      } else {
        for (let offset = 0, part = 1; offset < file.bytes; offset += PART_BYTES, part += 1) {
          result = await sendVideoBytes(input, credential, file, "/video/v2/part/upload", { ...query, part_number: part },
            offset, Math.min(file.bytes, offset + PART_BYTES) - 1);
          if (result.failure) return result.failure;
        }
        result = await call(input, "/arcopen/fn/archive/video/complete", undefined, { credential, method: "POST", query });
      }
      if (result.failure) return result.failure;
      const uploadRef = randomUUID();
      const expiresAt = now() + receiptLifetimeMs;
      receipts.set(uploadRef, { accountRef, credential: credentialIdentity(credential), token, expiresAt, state: "ready" });
      return ok({ uploadRef, expiresAt: new Date(expiresAt).toISOString(), bytes: file.bytes, ...result.requestId });
    } finally {
      uploading -= 1;
      await file?.dispose();
    }
  }

  async function submit(input) {
    const credential = credentialFor(input.path.accountRef);
    if (!credential) return credentialMissing();
    const normalized = normalizeSubmission(input.body);
    if (!normalized) {
      return fail(400, "Provide valid title, category, tags, copyright and the source for a repost.", {}, "not_started");
    }
    clearExpired();
    const receipt = receipts.get(input.body.uploadRef);
    if (!receipt || receipt.accountRef !== input.path.accountRef || receipt.credential !== credentialIdentity(credential)) return expired();
    const submittedBody = JSON.stringify(normalized);
    if (receipt.state === "submitted" && receipt.submittedBody === submittedBody) return receipt.result;
    if (receipt.state !== "ready") {
      return fail(409, "This upload already has a submission or a pending outcome. Check the original request and the account's drafts.",
        { ...receipt.requestId, ...(receipt.state === "unknown" || receipt.state === "submitting" ? { uncertain: true } : {}) },
        receipt.state === "unknown" || receipt.state === "submitting" ? "unknown" : "not_started");
    }
    receipt.state = "submitting";
    receipt.submittedBody = submittedBody;
    const result = await call(input, "/arcopen/fn/archive/add-by-utoken", submittedBody,
      { credential, query: { upload_token: receipt.token } });
    if (result.failure) {
      receipt.state = result.failure.mutationOutcome === "unknown" ? "unknown" : "ready";
      receipt.requestId = result.failure.body.requestId ? { requestId: result.failure.body.requestId } : {};
      return result.failure;
    }
    const id = trimText(result.data.resource_id);
    receipt.requestId = result.requestId;
    if (!resourceId.test(id)) {
      receipt.state = "unknown";
      return fail(502, "Bilibili acknowledged submission without a usable resource ID.", { ...result.requestId, uncertain: true }, "unknown");
    }
    receipt.state = "submitted";
    receipt.result = ok({ resourceId: id, ...result.requestId });
    return receipt.result;
  }

  const readOptions = { path: { resourceId: { type: "string", pattern: resourcePattern } } };
  const draftSchema = object({ resourceId: text, title: text, category: int, description: text, state: int, stateDescription: text,
    rejectReason: text, createdAt: int, publishedAt: int, duration: nat }, ["resourceId"]);

  async function details(input) {
    const id = input.path.resourceId;
    if (!resourceId.test(id ?? "")) return fail(400, "Supply a valid Bilibili resource ID.");
    const result = await call(input, "/arcopen/fn/archive/view", undefined, { query: { resource_id: id } });
    if (result.failure) return result.failure;
    const data = result.data;
    if (data.resource_id !== id) return fail(502, "Bilibili did not confirm the requested draft identity.", result.requestId);
    return ok({ ...normalizeDraft(data), ...result.requestId });
  }

  async function drafts(input) {
    const pn = Number(input.query?.page ?? 1);
    const ps = Number(input.query?.pageSize ?? 20);
    const status = input.query?.status ?? "all";
    if (!Number.isSafeInteger(pn) || pn < 1 || !Number.isSafeInteger(ps) || ps < 1 || ps > 50 || !videoStates.includes(status)) {
      return fail(400, "Supply a valid page, page size and Bilibili video state.");
    }
    const result = await call(input, "/arcopen/fn/archive/viewlist", undefined, { query: { pn, ps, status } });
    if (result.failure) return result.failure;
    const { list, page } = result.data;
    if (!Array.isArray(list) || !Number.isSafeInteger(page?.total) || page.total < 0) {
      return fail(502, "Bilibili did not supply the documented video draft list.", result.requestId);
    }
    const items = list.filter(item => typeof item?.resource_id === "string" && resourceId.test(item.resource_id)).map(normalizeDraft);
    if (list.length && !items.length) return fail(502, "Bilibili returned draft entries without usable resource IDs.", result.requestId);
    return ok({ items, page: pn, pageSize: ps, total: page.total, ...result.requestId });
  }

  async function categories(input) {
    const result = await call(input, "/arcopen/fn/archive/type/list", undefined, { arrayData: true });
    if (result.failure) return result.failure;
    if (!Array.isArray(result.data)) return fail(502, "Bilibili did not supply the documented video category directory.", result.requestId);
    const items = result.data.flatMap(parent => !Array.isArray(parent?.children) || !Number.isSafeInteger(parent.id)
      || typeof parent.name !== "string" ? [] : parent.children
        .filter(child => Number.isSafeInteger(child?.id) && child.id > 0 && typeof child.name === "string")
        .map(child => ({ id: child.id, name: child.name, parentId: parent.id, parentName: parent.name })));
    if (result.data.length && !items.length) {
      return fail(502, "Bilibili returned category entries without usable child category IDs.", result.requestId);
    }
    return ok({ items, ...result.requestId });
  }

  const stats = { views: "view", danmaku: "danmaku", comments: "reply", favorites: "favorite", coins: "coin", shares: "share", likes: "like" };
  async function statistics(input) {
    const id = input.path.resourceId;
    if (!resourceId.test(id ?? "")) return fail(400, "Supply a valid Bilibili resource ID.");
    const result = await call(input, "/arcopen/fn/data/arc/stat", undefined, { query: { resource_id: id } });
    if (result.failure) return result.failure;
    const counts = Object.fromEntries(Object.entries(stats).map(([name, field]) => [name, checkedInt(result.data[field])]));
    if (typeof result.data.title !== "string" || checkedInt(result.data.ptime) === undefined
        || Object.values(counts).some(value => value === undefined || value < 0)) {
      return fail(502, "Bilibili did not supply the documented video statistic fields.", result.requestId);
    }
    return ok({ resourceId: id, title: result.data.title, publishedAt: result.data.ptime, ...counts, ...result.requestId });
  }

  return [
    operation("video.inspect", "POST", "/video-inspection", "Check the size and SHA-256 of a local video without sending it to Bilibili.",
      object({ bytes: { ...nat, maximum: MAX_VIDEO_BYTES }, sha256: text }), inspect,
      reqBody(object({ relativePath: { ...text, minLength: 1, maxLength: 800 } })),
      { readOnly: true, deadlineMs: 120000, effect: "Read only a regular MP4 or FLV in this account's approved video directory." }),
    operation("video.upload", "POST", "/video-uploads", "Upload an approved local MP4 or FLV for Bilibili (ARC_BASE), without creating a public post.",
      object({ uploadRef: text, bytes: { ...nat, maximum: MAX_VIDEO_BYTES }, expiresAt: text, requestId: text },
        ["uploadRef", "bytes", "expiresAt"]), upload, reqBody(object({
        relativePath: { ...text, minLength: 1, maxLength: 800 }, sha256: { ...text, pattern: "^[a-f0-9]{64}$" }
      })), { deadlineMs: 30 * 60_000, effect: "Upload one verified local file to the selected Bilibili account's unpublished storage.",
        recovery: "Keep the returned local upload reference for submission. An interrupted upload never posts a draft." }),
    operation("video.submit", "POST", "/videos", "Submit an uploaded video for Bilibili review (ARC_BASE).",
      object({ resourceId: text, requestId: text }, ["resourceId"]), submit, reqBody(object({
        uploadRef: { ...text, pattern: uploadRefPattern }, title: { ...text, minLength: 1, maxLength: 79 },
        category: { ...int, minimum: 1 }, tags: { type: "array", minItems: 1, maxItems: 199, items: { ...text, minLength: 1, maxLength: 199 } },
        description: { ...text, maxLength: 249 }, copyright: { type: "integer", enum: [1, 2] },
        repostSource: { ...text, maxLength: 500 }, allowReprint: { type: "boolean" }
      }, ["uploadRef", "title", "category", "tags", "copyright"])),
      { effect: "Submit one actual uploaded video to Bilibili for review using the selected account.",
        recovery: "Check the original request ID and the Bilibili Creator Center before retrying an uncertain submission. The same upload reference cannot submit a second time." }),
    operation("video.read", "GET", "/videos/:resourceId", "Read an authorized Bilibili video's draft details and review state (ARC_BASE).",
      object({ ...draftSchema.properties, requestId: text }, draftSchema.required),
      details, undefined, readOptions),
    operation("video.list", "GET", "/videos", "Page through the authorized Bilibili account's video drafts and posts (ARC_BASE).",
      object({ items: { type: "array", items: draftSchema }, page: nat, pageSize: nat, total: nat, requestId: text },
        ["items", "page", "pageSize", "total"]), drafts, undefined, {
        query: object({ page: { ...text, pattern: "^[1-9][0-9]{0,8}$" }, pageSize: { ...text, pattern: "^([1-9]|[1-4][0-9]|50)$" },
          status: { type: "string", enum: videoStates } }, [])
      }),
    operation("video.categories.read", "GET", "/video-categories", "Read the allowed Bilibili video subcategory IDs (ARC_BASE).",
      object({ items: { type: "array", items: object({ id: nat, name: text, parentId: nat, parentName: text }) },
        requestId: text }, ["items"]), categories),
    operation("video.statistics.read", "GET", "/videos/:resourceId/statistics", "Read official statistics for an authorized Bilibili video (ARC_DATA).",
      object({ resourceId: text, title: text, publishedAt: int, ...Object.fromEntries(Object.keys(stats).map(name => [name, nat])),
        requestId: text }, ["resourceId", "title", "publishedAt", ...Object.keys(stats)]),
      statistics, undefined, readOptions)
  ];
}
