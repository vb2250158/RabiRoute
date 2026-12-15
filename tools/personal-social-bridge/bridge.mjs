import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const HOST = "127.0.0.1";
const PORT = 43283;
const PAGE_SIZE = 50;
const PLATFORMS = new Set(["douyin-personal", "xiaohongshu-personal"]);
const ACCOUNT_ID = /^[a-zA-Z0-9\u4e00-\u9fff][a-zA-Z0-9\u4e00-\u9fff_-]{0,63}$/u;
const ID = /^[A-Za-z0-9._:-]{1,200}$/;
const CURSOR = /^(0|[1-9][0-9]{0,15})$/;
const MAX_BODY = 64 * 1024;
const staticFiles = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/app.css": ["app.css", "text/css; charset=utf-8"]
};

class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function check(valid, message, status = 400) {
  if (!valid) throw new RequestError(status, message);
}

function id(value, field) {
  check(typeof value === "string" && ID.test(value), "Invalid " + field + ".");
  return value;
}

function scope(source, conversation = false) {
  check(PLATFORMS.has(source.platform), "Choose a supported personal platform.");
  check(typeof source.accountId === "string" && ACCOUNT_ID.test(source.accountId), "Invalid accountId.");
  return {
    platform: source.platform,
    accountId: source.accountId,
    ...(conversation ? { conversationId: id(source.conversationId, "conversationId") } : {})
  };
}

function text(value) {
  check(typeof value === "string" && value.trim() && value.length <= 8000, "Enter a message of 1–8,000 characters.");
  return value;
}

function restrictKeys(object, keys) {
  check(object && typeof object === "object" && !Array.isArray(object) &&
    Object.keys(object).every(key => keys.includes(key)), "Unexpected request fields.");
}

function digest(value) { return createHash("sha256").update(value).digest(); }
function authorized(request, expected) {
  const header = request.headers.authorization;
  return typeof header === "string" && header.startsWith("Bearer ") &&
    timingSafeEqual(digest(header.slice("Bearer ".length)), expected);
}

async function jsonBody(request) {
  check(request.headers["content-type"]?.split(";")[0].trim() === "application/json", "Use application/json.", 415);
  const chunks = [];
  let size = 0;
  for await (const part of request.iterator({ destroyOnReturn: false })) {
    size += part.length;
    check(size <= MAX_BODY, "Request body is too large.", 413);
    chunks.push(part);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
    check(value && typeof value === "object" && !Array.isArray(value), "Use a JSON object.");
    return value;
  } catch {
    throw new RequestError(400, "Use a valid JSON object.");
  }
}

function openStore(filename) {
  const db = new DatabaseSync(filename);
  db.exec(
    "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=2000;" +
    "CREATE TABLE IF NOT EXISTS inbox (" +
      "seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, platform TEXT NOT NULL, accountId TEXT NOT NULL, " +
      "conversationId TEXT NOT NULL, senderId TEXT NOT NULL, text TEXT NOT NULL, time INTEGER NOT NULL, " +
      "isSelf INTEGER NOT NULL, importKey TEXT NOT NULL UNIQUE, nativeId TEXT, UNIQUE(platform,accountId,conversationId,nativeId));" +
    "CREATE INDEX IF NOT EXISTS inbox_by_account ON inbox(platform,accountId,seq);" +
    "CREATE TABLE IF NOT EXISTS reply (" +
      "deliveryId TEXT PRIMARY KEY, platform TEXT NOT NULL, accountId TEXT NOT NULL, conversationId TEXT NOT NULL, " +
      "text TEXT NOT NULL, status TEXT NOT NULL, messageId TEXT, confirmation TEXT, outcome TEXT, createdAt INTEGER NOT NULL);" +
    "CREATE INDEX IF NOT EXISTS replies_by_account ON reply(platform,accountId,status,createdAt);"
  );
  const findImport = db.prepare("SELECT * FROM inbox WHERE importKey = ?");
  const findNative = db.prepare("SELECT * FROM inbox WHERE platform=? AND accountId=? AND conversationId=? AND nativeId=?");
  const insertInbox = db.prepare(
    "INSERT INTO inbox (id,platform,accountId,conversationId,senderId,text,time,isSelf,importKey,nativeId) VALUES (?,?,?,?,?,?,?,?,?,?)"
  );
  const listInbox = db.prepare("SELECT * FROM inbox WHERE platform=? AND accountId=? AND seq>? ORDER BY seq LIMIT ?");
  const findReply = db.prepare("SELECT * FROM reply WHERE deliveryId = ?");
  const insertReply = db.prepare("INSERT INTO reply (deliveryId, platform, accountId, conversationId, text, status, createdAt) VALUES (?,?,?,?,?,'pending',?)");
  const listReplies = db.prepare(
    "SELECT * FROM reply WHERE platform=? AND accountId=? AND status IN ('pending','unknown') ORDER BY status,createdAt,deliveryId LIMIT ?"
  );
  const updateReply = db.prepare("UPDATE reply SET status=?, messageId=?, outcome=?, confirmation=? WHERE deliveryId=?");

  // The transaction seals each read-and-update operation across processes sharing the database.
  function atomic(action) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = action();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  return {
    close() { db.close(); },
    importMessage(input) {
      const target = scope(input, true);
      const senderId = id(input.senderId, "senderId");
      const message = text(input.text);
      const { time, isSelf } = input;
      check(Number.isSafeInteger(time) && time > 0 && typeof isSelf === "boolean", "Provide UTC milliseconds and the message direction.");
      const importKey = id(input.importKey, "importKey");
      const nativeId = input.nativeId === undefined ? null : id(input.nativeId, "nativeId");
      return atomic(() => {
        const original = findImport.get(importKey) ??
          (nativeId ? findNative.get(target.platform, target.accountId, target.conversationId, nativeId) : undefined);
        if (original) {
          check(matchesScope(original, target) && original.senderId === senderId && original.text === message &&
            (original.importKey !== importKey || (original.time === time && original.nativeId === nativeId)) &&
            Boolean(original.isSelf) === isSelf, "The original import has different details.", 409);
          return { id: original.id, imported: false };
        }
        const eventId = "manual:" + randomUUID();
        insertInbox.run(eventId, target.platform, target.accountId, target.conversationId, senderId, message, time, Number(isSelf), importKey, nativeId);
        return { id: eventId, imported: true };
      });
    },
    inbox(target, cursor) {
      const rows = listInbox.all(target.platform, target.accountId, cursor, PAGE_SIZE);
      return {
        ...target,
        events: rows.map(({ id, platform, accountId, conversationId, senderId, text, time, isSelf }) => ({
          id, platform, accountId, conversationId, senderId, text, time, isSelf: Boolean(isSelf)
        })),
        nextCursor: String(rows.at(-1)?.seq ?? cursor)
      };
    },
    submitReply(input) {
      const target = scope(input, true);
      const deliveryId = id(input.deliveryId, "deliveryId");
      const message = text(input.text);
      return atomic(() => {
        const existing = findReply.get(deliveryId);
        if (existing) {
          check(matchesScope(existing, target) && existing.text === message, "The delivery ID already belongs to another request.", 409);
          return receipt(existing);
        }
        insertReply.run(deliveryId, target.platform, target.accountId, target.conversationId, message, Date.now());
        return receipt(findReply.get(deliveryId));
      });
    },
    readReply(target, deliveryId) {
      const row = findReply.get(deliveryId);
      check(row && matchesScope(row, target), "The original reply was not found for this account and conversation.", 404);
      return receipt(row);
    },
    replies(target) {
      return listReplies.all(target.platform, target.accountId, PAGE_SIZE).map(row => ({
        ...receipt(row), text: row.text, createdAt: row.createdAt
      }));
    },
    confirmReply(input) {
      const target = scope(input, true);
      const deliveryId = id(input.deliveryId, "deliveryId");
      const decision = input.decision;
      check(["observed", "uncertain", "not_sent"].includes(decision), "Choose a valid confirmation.");
      const messageId = input.messageId === undefined ? null : id(input.messageId, "messageId");
      check(!messageId || decision === "observed", "A native message ID requires observed delivery.");
      return atomic(() => {
        const row = findReply.get(deliveryId);
        check(row && matchesScope(row, target), "The original reply was not found for this account and conversation.", 404);
        const status = decision === "not_sent" ? "failed" : messageId ? "sent" : "unknown";
        const outcome = decision === "not_sent" ? "not_started" : null;
        const confirmation = decision === "observed" ? "operator-observed" : null;
        if (row.status === "sent" || row.status === "failed") {
          check(row.status === status && row.messageId === messageId, "The original reply already has a terminal receipt.", 409);
          return receipt(row);
        }
        if (row.status === "unknown") {
          check(status !== "failed", "The original reply has an uncertain outcome.", 409);
          if (row.confirmation === "operator-observed" && !confirmation) return receipt(row);
        }
        updateReply.run(status, messageId, outcome, confirmation, deliveryId);
        return receipt(findReply.get(deliveryId));
      });
    }
  };
}

function matchesScope(row, target) {
  return row.platform === target.platform && row.accountId === target.accountId && row.conversationId === target.conversationId;
}

function receipt(row) {
  const { platform, accountId, conversationId, deliveryId, status, messageId, outcome, confirmation } = row;
  return {
    platform, accountId, conversationId, deliveryId, status,
    ...(messageId ? { messageId } : {}),
    ...(outcome ? { outcome } : {}),
    ...(confirmation ? { confirmation } : {})
  };
}

const responseHeaders = {
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cross-origin-resource-policy": "same-origin"
};

function output(response, status, payload, contentType = "application/json; charset=utf-8") {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, { ...responseHeaders, "content-type": contentType });
  response.end(typeof payload === "string" || Buffer.isBuffer(payload) ? payload : JSON.stringify(payload));
}

export async function startPersonalSocialBridge({ token, operatorToken, databasePath, port = PORT }) {
  if (![token, operatorToken].every(value => typeof value === "string" && /^[!-~]{24,512}$/.test(value)) || token === operatorToken) {
    throw new Error("Supply two distinct non-space tokens of at least 24 characters.");
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Use a valid loopback port.");
  if (databasePath !== ":memory:") await mkdir(path.dirname(databasePath), { recursive: true, mode: 0o700 });
  const store = openStore(databasePath);
  const runtimeAuth = digest(token);
  const operatorAuth = digest(operatorToken);
  let origin;
  const server = createServer({ headersTimeout: 5000, requestTimeout: 10000 }, (request, response) => {
    void dispatch(request, response).catch(error => {
      const status = error instanceof RequestError ? error.status : 500;
      if (status === 413 && !response.headersSent) response.setHeader("connection", "close");
      output(response, status, { error: error instanceof RequestError ? error.message : "The local bridge could not complete this request." });
    });
  });

  async function dispatch(request, response) {
    check(origin && request.headers.host === new URL(origin).host, "Use the local bridge address.", 403);
    check(!request.headers.origin || request.headers.origin === origin, "Cross-origin requests are unavailable.", 403);
    const url = new URL(request.url ?? "/", origin);
    check(url.origin === origin, "Invalid local request target.", 403);
    const resource = Object.hasOwn(staticFiles, url.pathname) ? staticFiles[url.pathname] : undefined;
    if (request.method === "GET" && resource) {
      const [file, contentType] = resource;
      output(response, 200, await readFile(new URL("./web/" + file, import.meta.url)), contentType);
      return;
    }
    const method = request.method;
    const query = Object.fromEntries(url.searchParams);
    const operator = url.pathname.startsWith("/operator/");
    check(authorized(request, operator ? operatorAuth : runtimeAuth), "Local bridge authorization required.", 401);

    if (method === "GET" && url.pathname === "/v1/inbox") {
      restrictKeys(query, ["platform", "accountId", "cursor"]);
      const cursor = query.cursor || "0";
      check(CURSOR.test(cursor) && Number.isSafeInteger(Number(cursor)), "Invalid inbox cursor.");
      output(response, 200, store.inbox(scope(query), Number(cursor)));
    } else if (url.pathname === "/v1/reply" && method === "POST") {
      const body = await jsonBody(request);
      restrictKeys(body, ["platform", "accountId", "conversationId", "deliveryId", "text"]);
      const reply = store.submitReply(body);
      output(response, reply.status === "pending" ? 202 : 200, reply);
    } else if (url.pathname === "/v1/reply" && method === "GET") {
      restrictKeys(query, ["platform", "accountId", "conversationId", "deliveryId"]);
      output(response, 200, store.readReply(scope(query, true), id(query.deliveryId, "deliveryId")));
    } else if (url.pathname === "/operator/inbox" && method === "POST") {
      const body = await jsonBody(request);
      restrictKeys(body, ["platform", "accountId", "conversationId", "senderId", "text", "time", "isSelf", "importKey", "nativeId"]);
      output(response, 200, store.importMessage(body));
    } else if (url.pathname === "/operator/replies" && method === "GET") {
      restrictKeys(query, ["platform", "accountId"]);
      output(response, 200, { replies: store.replies(scope(query)) });
    } else if (url.pathname === "/operator/reply" && method === "POST") {
      const body = await jsonBody(request);
      restrictKeys(body, ["platform", "accountId", "conversationId", "deliveryId", "decision", "messageId"]);
      output(response, 200, store.confirmReply(body));
    } else {
      output(response, 404, { error: "Local bridge operation not found." });
    }
  }

  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, HOST, () => { server.off("error", reject); resolve(); });
    });
  } catch (error) {
    store.close();
    throw error;
  }
  origin = "http://" + HOST + ":" + String(server.address().port);
  let closed;
  return {
    origin,
    close() {
      return closed ??= new Promise((resolve, reject) => {
        server.close(error => {
          store.close();
          if (error) reject(error);
          else resolve();
        });
        server.closeIdleConnections();
      });
    }
  };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const state = process.env.RABIROUTE_PERSONAL_SOCIAL_BRIDGE_STATE_DIR ??
    path.join(process.env.LOCALAPPDATA ?? os.homedir(), "RabiRoute", "personal-social-bridge");
  try {
    const bridge = await startPersonalSocialBridge({
      token: process.env.RABIROUTE_PERSONAL_SOCIAL_BRIDGE_TOKEN,
      operatorToken: process.env.RABIROUTE_PERSONAL_SOCIAL_OPERATOR_TOKEN,
      databasePath: path.join(state, "bridge.sqlite"),
      port: Number(process.env.RABIROUTE_PERSONAL_SOCIAL_BRIDGE_PORT ?? PORT)
    });
    process.stdout.write("PERSONAL_SOCIAL_BRIDGE_READY " + bridge.origin + "\n");
    for (const signal of ["SIGINT", "SIGTERM"]) {
      process.once(signal, () => { void bridge.close().catch(() => { process.exitCode = 1; }); });
    }
  } catch (error) {
    process.stderr.write("Personal social bridge startup failed. " +
      (error instanceof Error ? error.message : "Check the local configuration.") + "\n");
    process.exitCode = 1;
  }
}
