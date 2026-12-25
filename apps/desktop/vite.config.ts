import { fileURLToPath, URL } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Windows WebView2 (Chromium) always supports modern WASM (SIMD + threads).
 * Dropping the legacy `jassub-worker-*.wasm` saves ~2 MB from the embedded frontend bundle.
 */
function dropLegacyJassubWasm(): Plugin {
  return {
    name: "hp-drop-legacy-jassub-wasm",
    apply: "build",
    generateBundle(_options, bundle) {
      for (const fileName of Object.keys(bundle)) {
        if (/jassub-worker(?!-modern).*\.wasm$/i.test(fileName)) {
          delete bundle[fileName];
        }
      }
    },
  };
}

// 多入口：主界面 + dockview popout 宿主页
export default defineConfig({
  plugins: [react(), dropLegacyJassubWasm()],
  server: { port: 5173 },
  optimizeDeps: {
    exclude: ["jassub"],
  },
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        popout: fileURLToPath(new URL("./popout.html", import.meta.url)),
      },
    },
  },
});
