import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "./",
  build: { assetsDir: "rabi-site", assetsInlineLimit: 0 },
  plugins: [{
    name: "site-share-image",
    apply: "build",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "hero.webp",
        source: readFileSync(new URL("./media/rabi-nightfall.webp", import.meta.url)),
      });
    },
  }],
});
