// This process handles the key. Keep the signer dependency-free and offline.
// Neither a private key nor its value belongs in argv, artifacts or stdout.
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function signCatalog(payload, secret, keyId = "official-v1") {
  const key = createPrivateKey({ key: Buffer.from(secret.trim(), "base64"), type: "pkcs8", format: "der" });
  if (key.asymmetricKeyType !== "ed25519") throw new Error("Expected Ed25519 signing key");
  const publicKey = createPublicKey(key).export({ format: "der", type: "spki" }).toString("base64");
  const signature = sign(null, Buffer.from(payload), key).toString("base64url");
  return { raw: JSON.stringify({ keyId, payload, signature }), publicKey };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.argv[2];
  if (!root) throw new Error("Missing staging directory");
  const payload = await readFile(path.join(root, "payload.json"), "utf8");
  const data = JSON.parse(payload);
  if (data.repository !== "vb2250158/RabiRoute" || !["stable", "main"].includes(data.channel) ||
      data.schemaVersion !== 1 || data.platform !== "win32-x64" || !data.hosts?.length ||
      !data.plugins?.length || !Number.isSafeInteger(data.sequence)) throw new Error("Invalid payload identity");
  let key = process.env.RABIROUTE_UPDATE_SIGNING_KEY;
  delete process.env.RABIROUTE_UPDATE_SIGNING_KEY;
  if (!key && !process.stdin.isTTY) {
    key = "";
    for await (const chunk of process.stdin) key += chunk;
  }
  if (!key?.trim()) throw new Error("RABIROUTE_UPDATE_SIGNING_KEY is missing");
  const { raw, publicKey } = signCatalog(payload, key);
  await writeFile(path.join(root, "catalog.json"), raw, { flag: "wx", mode: 0o600 });
  console.log("Signed", data.channel, data.sequence, "with public key", publicKey);
}
