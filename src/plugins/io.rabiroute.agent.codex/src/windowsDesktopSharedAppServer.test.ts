import assert from "node:assert/strict";
import test from "node:test";
import { desktopAppServerArgs, isDesktopAppServerCommand } from "./windowsDesktopSharedAppServer.js";

test("the repair launcher preserves Desktop's leading config and child arguments", () => {
  const desktopArguments = ["-c", "fixture=value", "app-server", "--analytics-default-enabled", "--listen=stdio://", "-c", "another=value"];
  assert.deepEqual(desktopAppServerArgs(desktopArguments, "fixture-token"), [
    "-c", "fixture=value", "app-server", "--analytics-default-enabled", "-c", "another=value",
    "--listen", "ws://127.0.0.1:0", "--ws-auth", "capability-token", "--ws-token-file", "fixture-token"
  ]);
  assert.equal(isDesktopAppServerCommand(["-c", "app-server", "--version"]), false);
  assert.throws(() => desktopAppServerArgs(["app-server", "--listen", "ws://127.0.0.1:4510"], "fixture-token"), /another App Server transport/);
  assert.throws(() => desktopAppServerArgs(["app-server", "--ws-auth=capability-token"], "fixture-token"), /ordinary Codex Desktop/);
});
