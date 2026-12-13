import { fileURLToPath, URL } from "node:url";
import vue from "@vitejs/plugin-vue";
import path from "node:path";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { gzipSync } from "node:zlib";
import { defineConfig, normalizePath, type Plugin } from "vite";
import { webRuntimeVitePlugin } from "../scripts/lib/plugin-web-runtime.mjs";
import { webAssetDigestVitePlugin } from "../plugins/contracts/plugin-sdk/web-builder.mjs";
import { discoverManagerBaseUrl } from "../scripts/lib/discover-manager-url.mjs";

const root = realpathSync.native(fileURLToPath(new URL(".", import.meta.url)));
const require = createRequire(import.meta.url);

function mdiFontSubsets(): Plugin {
  const upstreamCss = require.resolve("@mdi/font/css/materialdesignicons.css");
  const upstreamFont = path.resolve(path.dirname(upstreamCss), "../fonts/materialdesignicons-webfont.woff2");
  const subsets = path.join(root, "src/fonts/mdi");
  const manifest = JSON.parse(readFileSync(path.join(subsets, "manifest.json"), "utf8"));
  const sha256 = (filename: string) => createHash("sha256").update(readFileSync(filename)).digest("hex");
  const matchesUpstream = sha256(upstreamCss) === manifest.upstreamCssSha256 &&
    sha256(upstreamFont) === manifest.upstreamWoff2Sha256;
  const officialId = normalizePath(upstreamCss);
  const subsetId = normalizePath(path.join(subsets, "mdi-subsets.css"));

  return {
    name: "rabi-mdi-font-subsets",
    enforce: "pre",
    transform(source, id) {
      const filename = normalizePath(id.split("?", 1)[0]);
      if (filename === officialId && matchesUpstream) return source.replace(/@font-face\s*\{[^}]*\}/, "");
      if (filename === subsetId && !matchesUpstream) return "";
    }
  };
}

const managerProxyPaths = [
  "/gateways",
  "/network-options",
  "/open-config-file",
  "/manager",
  "/meta",
  "/api",
  "/assets"
];

export default defineConfig(({ command }) => {
  // The proxy exists only for the development server. A production build must
  // not depend on a running Manager, while development fails closed when no
  // explicit environment URL or complete Host READY identity is available.
  const managerTarget = command === "serve" ? discoverManagerBaseUrl() : "";
  const proxy = managerTarget
    ? Object.fromEntries(managerProxyPaths.map((path) => [path, managerTarget]))
    : {};

  return {
    root,
    plugins: [vue(), mdiFontSubsets(), webRuntimeVitePlugin(path.resolve(root, "..")), webAssetDigestVitePlugin(), {
      name: "rabi-precompress-web-assets",
      generateBundle: { order: "post", handler(_options, bundle) {
        for (const [fileName, asset] of Object.entries(bundle)) {
          if (!/^assets\/[^/]+-[A-Za-z0-9_-]{8,}\.(?:js|css)$/.test(fileName)) continue;
          const content = asset.type === "chunk" ? asset.code : asset.source;
          const source = typeof content === "string" ? Buffer.from(content) : content;
          if (source.length < 16 * 1024) continue;
          const compressed = gzipSync(source, { level: 6 });
          if (compressed.length < source.length) this.emitFile({ type: "asset", fileName: `${fileName}.gz`, source: compressed });
        }
      } }
    }, {
      // Retained Core versions still use the shell descriptor. New packages use their own immutable asset.
      name: "rabi-legacy-node-enrollment-installer",
      generateBundle() {
        const filename = path.join(root, "src/nodeEnrollmentInstaller.mjs");
        this.addWatchFile(filename);
        const source = readFileSync(filename);
        const sha256 = createHash("sha256").update(source).digest("hex");
        const asset = `node-enrollment-${sha256}.mjs`;
        this.emitFile({ type: "asset", fileName: `assets/${asset}`, source });
        this.emitFile({ type: "asset", fileName: "assets/node-enrollment.json", source: JSON.stringify({ asset, sha256, invitationStdin: true }) });
      }
    }],
    resolve: {
      alias: {
        "@": path.join(root, "src"),
        "@shared": path.resolve(root, "../src/shared"),
        "@rabiroute/host-api": path.resolve(root, "../src")
      }
    },
    // Relative URLs are required because a Bundle is served below its immutable revision URL.
    base: "./",
    build: {
      target: "esnext",
      outDir: "dist",
      emptyOutDir: true,
      manifest: true,
      rollupOptions: {
        preserveEntrySignatures: "exports-only",
        // The entry name is part of the published contract: runtime pages load
        // `web/assets/app-<hash>.js`, so the key must stay "app".
        input: { app: path.join(root, "index.html") }
      }
    },
    server: {
      port: 8793,
      proxy
    }
  };
});
