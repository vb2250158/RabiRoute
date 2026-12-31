import assert from "node:assert/strict";
import test from "node:test";
import { clearPersistentPreviewPrefix, clearPreviewPrefix, clearReadPreviews, readPersistentPreview, readPreview, writePersistentPreview, writePreview } from "../src/readPreviewCache";
import { messageHistoryPreviewScope } from "../src/messageServices/model/messageServiceHistoryClient";
import { WEBGUI_TOKEN_SESSION_KEY } from "../src/webguiAccessToken";

test("previews survive reads across modules and stay scoped to source and API origin", t => {
  const entries = new Map<string, string>();
  const browser = {
    __RABI_MANAGER_API_BASE__: "/manage/account-a/computer-a",
    sessionStorage: {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
      removeItem: (key: string) => entries.delete(key)
    }
  };
  t.mock.method(Date, "now", () => 100);
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: browser });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });

  const local = ["role-catalog", ""];
  const remote = ["role-catalog", "peer-a"];
  writePreview(local, [{ title: "Local" }]);
  writePreview(remote, [{ title: "Peer" }]);
  assert.deepEqual(readPreview(local), [{ title: "Local" }]);
  assert.deepEqual(readPreview(remote), [{ title: "Peer" }]);
  browser.__RABI_MANAGER_API_BASE__ = "/manage/account-b/computer-a";
  assert.equal(readPreview(local), undefined);
  browser.__RABI_MANAGER_API_BASE__ = "/manage/account-a/computer-a";
  writePreview(remote, undefined);
  assert.equal(readPreview(remote), undefined);
  assert.deepEqual(readPreview(local), [{ title: "Local" }]);

  t.mock.method(Date, "now", () => 160);
  assert.equal(readPreview(local, 60), undefined);
  assert.deepEqual(readPreview(local, 61), [{ title: "Local" }]);

  t.mock.method(Date, "now", () => 100 + 86_400_000);
  assert.equal(readPreview(local), undefined);
  writePreview(local, []);
  assert.deepEqual(readPreview(local), []);
  clearReadPreviews();
  assert.equal(readPreview(local), undefined);
});

test("persistent previews survive new tabs and token-scoped previews stay in their authenticated session", t => {
  function storage() {
    const entries = new Map<string, string>();
    return {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
      removeItem: (key: string) => entries.delete(key)
    };
  }
  const browser = { __RABI_MANAGER_API_BASE__: "/manage/computer-a", sessionStorage: storage(), localStorage: storage() };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: browser });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });

  const key = ["model-library", "configured"];
  writePersistentPreview(key, ["desktop model"]);
  const dates = [["agent-usage", "today"], ["agent-usage", "week"]];
  for (const date of dates) writePersistentPreview(date, ["local"]);
  writePreview(key, ["only this tab"]);
  browser.sessionStorage = storage();
  assert.deepEqual(readPersistentPreview(key), ["desktop model"]);
  assert.equal(readPreview(key), undefined);
  browser.__RABI_MANAGER_API_BASE__ = "/manage/computer-b";
  assert.equal(readPersistentPreview(key), undefined);
  writePersistentPreview(dates[1], ["other origin"]);

  browser.__RABI_MANAGER_API_BASE__ = "/manage/computer-a";
  browser.sessionStorage.setItem(WEBGUI_TOKEN_SESSION_KEY, "sample-token");
  assert.equal(readPersistentPreview(key), undefined);
  writePersistentPreview(key, ["authenticated model"]);
  assert.deepEqual(readPersistentPreview(key), ["authenticated model"]);
  for (const date of dates) writePersistentPreview(date, ["session"]);
  clearPersistentPreviewPrefix(["agent-usage"]);
  for (const date of dates) assert.equal(readPersistentPreview(date), undefined);
  assert.deepEqual(readPersistentPreview(key), ["authenticated model"]);
  browser.sessionStorage = storage();
  assert.deepEqual(readPersistentPreview(dates[0]), ["local"]);
  writePersistentPreview(["agent-usage-extra"], ["other page"]);
  clearPersistentPreviewPrefix(["agent-usage"]);
  for (const date of dates) assert.equal(readPersistentPreview(date), undefined);
  assert.deepEqual(readPersistentPreview(["agent-usage-extra"]), ["other page"]);
  assert.deepEqual(readPersistentPreview(key), ["desktop model"]);
  browser.__RABI_MANAGER_API_BASE__ = "/manage/computer-b";
  assert.deepEqual(readPersistentPreview(dates[1]), ["other origin"]);
  browser.__RABI_MANAGER_API_BASE__ = "/manage/computer-a";
  clearReadPreviews();
  assert.equal(readPersistentPreview(key), undefined);
});

test("access lost on a first directory read clears that directory only, with a single storage write", t => {
  const entries = new Map<string, string>();
  let writes = 0;
  const browser = {
    __RABI_MANAGER_API_BASE__: "/manager-a",
    sessionStorage: {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem(key: string, value: string) { writes++; entries.set(key, value); },
      removeItem(key: string) { writes++; entries.delete(key); }
    }
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: browser });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const list = ["message-conversations", "", "", "message-accounts", "wecom", "a", ""];
  const chat = ["message-text", "", "", "message-accounts", "wecom", "b", "", "session"];
  const source = ["message-text", "", "selected-role", "wecom", "b", "", "session"];
  const other = ["message-text", "", "", "message-services", "wecom", "b", "", "session"];
  const account = { directory: "message-accounts" as const, adapter: "wecom", gatewayId: "b", instanceId: "web" };
  const preview = (part: string, includeLegacy: boolean) => [part, "", "",
    ...messageHistoryPreviewScope({ ...account, acceptsLegacyInstance: includeLegacy }),
    ...(part === "message-text" ? ["session"] : [])];
  for (const part of ["message-conversations", "message-text"]) {
    writePreview(preview(part, true), "previous access");
    assert.equal(readPreview(preview(part, true)), "previous access");
    assert.equal(readPreview(preview(part, false)), undefined);
    writePreview(preview(part, false), "current access");
  }
  for (const key of [list, chat, source, other]) writePreview(key, "local");
  browser.__RABI_MANAGER_API_BASE__ = "/manager-b";
  writePreview(chat, "peer");
  browser.__RABI_MANAGER_API_BASE__ = "/manager-a";
  writes = 0;
  clearPreviewPrefix(["message-conversations", "", "", "message-accounts"], ["message-text", "", "", "message-accounts"]);
  assert.equal(writes, 1);
  for (const part of ["message-conversations", "message-text"]) {
    assert.equal(readPreview(preview(part, true)), undefined);
    assert.equal(readPreview(preview(part, false)), undefined);
  }
  assert.equal(readPreview(list), undefined);
  assert.equal(readPreview(chat), undefined);
  assert.equal(readPreview(source), "local");
  assert.equal(readPreview(other), "local");
  browser.__RABI_MANAGER_API_BASE__ = "/manager-b";
  assert.equal(readPreview(chat), "peer");
});
