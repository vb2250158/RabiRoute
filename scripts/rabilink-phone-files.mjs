import { createHash, randomUUID } from "node:crypto";
import { RelayProxyRequestQueue } from "./rabilink-proxy-request-queue.mjs";

export const phoneFilesCapability = "phone-files-v1";
export const phoneFilesPath = "/api/rabilink/mobile/files";
export const phoneLocationCapability = "phone-location-v1";
export const phoneLocationPath = "/api/rabilink/mobile/location";
export const phoneScreenCapability = "phone-screen-v1";
export const phoneScreenConsentCapability = "phone-screen-consent-v1";
export const phoneScreenStatusCapability = "phone-screen-status-events-v1";
export const phoneInputCapability = "phone-input-v1";
export const phoneAppsCapability = "phone-apps-v1";
export const phoneScreenPath = "/api/rabilink/mobile/screen";
const timeoutMs = 30_000;
const actions = new Set([
  "file.list", "file.stat", "file.read", "file.mkdir", "file.rename", "file.delete", "file.settings.read", "file.settings.update",
  "upload.begin", "upload.write", "upload.status", "upload.commit", "upload.abort"
]);
const readActions = new Set(["file.list", "file.stat", "file.read", "file.settings.read", "upload.status"]);
const secretHash = secret => createHash("sha256").update(secret).digest("hex");

export function createPhoneFilesRelay({ events, sendJson, selectPhone, callerIsCurrent }) {
  return createPhoneRelayChannel({ events, sendJson, selectPhone, callerIsCurrent },
    { path: phoneFilesPath, name: "Phone file", idPrefix: "phone-file", errorPrefix: "PHONE_FILES", event: "phone_files_available",
      actions, readActions });
}

export function createPhoneLocationRelay({ events, sendJson, selectPhone, callerIsCurrent }) {
  const read = new Set(["location.read", "location.settings.read"]);
  return createPhoneRelayChannel({ events, sendJson, selectPhone, callerIsCurrent },
    { path: phoneLocationPath, name: "Phone location", idPrefix: "phone-location", errorPrefix: "PHONE_LOCATION",
      event: "phone_location_available", actions: new Set([...read, "location.settings.update"]), readActions: read });
}

export function createPhoneScreenRelay({ events, sendJson, selectPhone, callerIsCurrent }) {
  const read = new Set(["screen.status", "screen.capture", "screen.wait", "input.status", "apps.list"]);
  return createPhoneRelayChannel({ events, sendJson, selectPhone, callerIsCurrent },
    { path: phoneScreenPath, name: "Phone screen", idPrefix: "phone-screen", errorPrefix: "PHONE_SCREEN",
      event: "phone_screen_available", changes: "phone_screen_changed",
      actions: new Set([...read, "screen.consent.request", "input.perform", "input.cancel", "apps.open"]), readActions: read,
      unsupported: (worker, action) => {
        if (action === "screen.consent.request" && !worker.capabilities?.includes(phoneScreenConsentCapability)) return "PHONE_SCREEN_CONSENT_GUIDE_UNAVAILABLE";
        if (action.startsWith("input.") && !worker.capabilities?.includes(phoneInputCapability)) return "PHONE_INPUT_UNAVAILABLE";
        if (action.startsWith("apps.") && !worker.capabilities?.includes(phoneAppsCapability)) return "PHONE_APPS_UNAVAILABLE";
      } });
}

function createPhoneRelayChannel({ events, sendJson, selectPhone, callerIsCurrent }, channel) {
  const sessions = new Map();
  const queue = new RelayProxyRequestQueue({
    name: channel.name, idPrefix: channel.idPrefix, requestWaitMs: timeoutMs, leaseMs: timeoutMs * 2, retentionMs: 0
  });
  const key = (appId, id) => JSON.stringify([appId, id]);
  const headers = { "cache-control": "private, no-store" };
  const errorCode = suffix => channel.errorPrefix + "_" + suffix;
  const failure = (res, status, suffix) => sendJson(res, status, { code: -1, errorCode: errorCode(suffix) }, headers);
  const owns = (request, session) => request.appId === session.appId && request.targetDeviceId === session.id
    && request.phoneSession === session && callerIsCurrent(request.caller);
  const changeChannel = (appId, id) => `${channel.name}:${key(appId, id)}`;
  const cursorGeneration = channel.changes && randomUUID();
  const offlineCursor = identity => secretHash(`${cursorGeneration}:${identity}`);
  const publishChange = (session, id) => {
    events.publish(channel.changes, { appId: session.appId, targetDeviceId: session.id,
      channel: changeChannel(session.appId, session.id), id });
  };
  const markChanged = session => {
    session.statusCursor = randomUUID();
    publishChange(session, session.statusCursor);
  };

  return {
    connect(appId, id, appTokenHash, secret, statusEvents = false) {
      const session = { appId, id, appTokenHash, hash: secretHash(secret), pending: 0, statusEvents, statusCursor: "" };
      const identity = key(appId, id);
      const previous = sessions.get(identity);
      sessions.set(identity, session);
      if (statusEvents) markChanged(session);
      else if (previous?.statusEvents) publishChange(previous, offlineCursor(identity));
      return () => {
        if (sessions.get(identity) !== session) return;
        sessions.delete(identity);
        if (session.statusEvents) publishChange(session, offlineCursor(identity));
      };
    },
    async handle(req, url, res, auth, body) {
      const stream = channel.changes && req.method === "GET" && url.pathname === channel.path + "/events";
      if (!stream && req.method !== "POST") return failure(res, 405, "METHOD_INVALID");
      if (auth.deviceBinding || !req.headers["x-rabilink-token"]) return failure(res, 403, "CREDENTIAL_REQUIRED");
      if (stream) {
        const targetId = url.searchParams.get("targetId");
        const targetGuid = url.searchParams.get("targetGuid");
        if (!targetId || targetGuid === null) return failure(res, 400, "REQUEST_INVALID");
        const target = selectPhone(auth, targetId, targetGuid);
        if (!target) return failure(res, 404, "DEVICE_UNKNOWN");
        if (!target.worker.capabilities?.includes(phoneScreenStatusCapability)) return failure(res, 404, "EVENTS_UNAVAILABLE");
        const caller = { appId: auth.app.id, credentialHash: auth.pcCredential?.credentialHash ?? secretHash(auth.app.token),
          targetAppId: target.app.id, targetId, targetGuid };
        const identity = key(target.app.id, target.worker.id);
        const isCurrent = () => callerIsCurrent(caller) && sessions.get(identity)?.statusEvents !== false;
        if (!isCurrent()) return failure(res, 403, "CREDENTIAL_CHANGED");
        const subscription = events.subscribe(res, { appId: target.app.id, deviceId: target.worker.id,
          channel: changeChannel(target.app.id, target.worker.id), isCurrent, readyId: "" });
        res.once("close", subscription.close);
        const after = req.headers["last-event-id"];
        const latest = sessions.get(identity)?.statusCursor || offlineCursor(identity);
        // Changes invalidate derived state. Recover one current revision, independent of the number of missed notifications.
        if (typeof after === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(after) && after !== latest) {
          subscription.emit(channel.changes, { type: channel.changes, time: new Date().toISOString() }, latest);
        }
        return;
      }
      if (url.pathname === channel.path) {
        const { action, targetId, targetGuid, ...input } = body ?? {};
        if (!channel.actions.has(action) || typeof targetId !== "string" || !targetId || typeof targetGuid !== "string") {
          return failure(res, 400, "REQUEST_INVALID");
        }
        const target = selectPhone(auth, targetId, targetGuid);
        if (!target) return failure(res, 404, "DEVICE_UNKNOWN");
        const unsupported = channel.unsupported?.(target.worker, action);
        if (unsupported) {
          return sendJson(res, 503, { code: -1, errorCode: unsupported }, headers);
        }
        const session = sessions.get(key(target.app.id, target.worker.id));
        if (!session || session.appTokenHash !== secretHash(target.app.token)) {
          return failure(res, 503, "NOT_CONNECTED");
        }
        if (session.pending >= 4 || queue.counts().total >= 64) return failure(res, 429, "BUSY");
        const caller = { appId: auth.app.id, credentialHash: auth.pcCredential?.credentialHash ?? secretHash(auth.app.token),
          targetAppId: target.app.id, targetId, targetGuid };
        const request = queue.create({ appId: session.appId, targetDeviceId: session.id, path: action,
          method: channel.readActions.has(action) ? "GET" : "POST", bodyBase64: Buffer.from(JSON.stringify(input)).toString("base64") });
        Object.assign(request, { phoneSession: session, caller });
        session.pending += 1;
        const cancel = () => queue.expire(request.id, errorCode("CLIENT_CLOSED"));
        res.once("close", cancel);
        try {
          events.publish(channel.event, { appId: session.appId, targetDeviceId: session.id, deviceKind: "phone" });
          await queue.waitForCompletion(request, timeoutMs);
          if (res.destroyed) return;
          if (!request.response) return failure(res, 504, request.attempts && request.nonReplayable
            ? "OUTCOME_UNCERTAIN" : "TIMEOUT");
          if (!callerIsCurrent(caller)) return failure(res, 403, "CREDENTIAL_CHANGED");
          return sendJson(res, request.response.statusCode, request.response.body, headers);
        } finally {
          res.off("close", cancel);
          session.pending -= 1;
          queue.requests.delete(request.id);
        }
      }
      const change = Boolean(channel.changes && url.pathname === channel.path + "/change");
      if (!change && ![channel.path + "/claim", channel.path + "/result"].includes(url.pathname)) {
        return failure(res, 404, "ENDPOINT_UNKNOWN");
      }
      const id = body?.phoneId;
      const secret = req.headers["x-rabilink-phone-session"];
      const session = typeof id === "string" && sessions.get(key(auth.app.id, id));
      if (auth.pcCredential || !session || typeof secret !== "string" || session.hash !== secretHash(secret)
        || session.appTokenHash !== secretHash(auth.app.token)) {
        return failure(res, 403, "SESSION_INVALID");
      }
      if (change) {
        if (!session.statusEvents) return failure(res, 404, "EVENTS_UNAVAILABLE");
        markChanged(session);
        return sendJson(res, 200, { code: 0 }, headers);
      }
      if (url.pathname.endsWith("/claim")) {
        const [request] = queue.claim(1, candidate => owns(candidate, session));
        return sendJson(res, 200, { code: 0, data: request ? {
          id: request.id, action: request.path, remainingMs: Math.max(0, request.expiresAt - Date.now()),
          input: JSON.parse(Buffer.from(request.bodyBase64, "base64").toString("utf8"))
        } : null }, headers);
      }
      const request = typeof body.requestId === "string" && queue.get(body.requestId);
      if (!request || request.status !== "leased" || !owns(request, session)) return failure(res, 404, "REQUEST_UNKNOWN");
      if (!Number.isInteger(body.status) || body.status < 200 || body.status > 599 || !body.result
        || typeof body.result !== "object" || Array.isArray(body.result)) return failure(res, 400, "RESULT_INVALID");
      queue.complete(request.id, { statusCode: body.status });
      request.response.body = body.result;
      return sendJson(res, 200, { code: 0 }, headers);
    }
  };
}
