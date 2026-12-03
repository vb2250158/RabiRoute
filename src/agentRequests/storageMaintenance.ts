import fs from "node:fs";
import path from "node:path";
import { changeAgentRequestStorage } from "./sqlitePersistence.js";

const [action, statePath, ...extra] = process.argv.slice(2);
if (extra.length || !statePath || !path.isAbsolute(statePath) || path.basename(statePath) !== "agent-requests.json"
  || (action !== "request-migration" && action !== "restore")) {
  throw new Error("Usage: storageMaintenance.js request-migration|restore <absolute path to agent-requests.json>");
}

if (action === "request-migration") {
  if (!fs.lstatSync(statePath).isFile()) throw new Error("Original Agent request ledger is not a regular file.");
  fs.writeFileSync(`${statePath}.migrate-sqlite`, "migrate\n", { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ migration: "requested" }));
} else {
  if (fs.existsSync(`${statePath}.migrate-sqlite`)) throw new Error("Withdraw the pending migration marker before restoring Agent request storage.");
  console.log(JSON.stringify(changeAgentRequestStorage(statePath, "restore")));
}
