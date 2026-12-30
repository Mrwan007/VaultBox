import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";

// Android build: a single self-contained HTML file (JS + CSS + WASM inline)
// loaded by the native WebView from file:///android_asset/index.html.
export default defineConfig({
  plugins: [react(), viteSingleFile()],
  base: "./",
  clearScreen: false,
  publicDir: false,
  build: {
    target: "chrome80",
    outDir: "android/assets",
    emptyOutDir: true,
    cssCodeSplit: false,
    assetsInlineLimit: 100000000,
    chunkSizeWarningLimit: 8000,
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
});
