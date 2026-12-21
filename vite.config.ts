import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";
import { pdfPreviewAssets } from "./scripts/vite/pdf-preview-assets";

export default defineConfig({
  // Preserve the larger Node heap configured in package.json, but let
  // Rollup/Vite determine the module graph. The package-by-package
  // manualChunks strategy from PR #27 could complete the build while creating
  // a broken runtime dependency order before the login route mounted.
  build: {
    target: "es2020",
    sourcemap: false,
    minify: "esbuild",
    reportCompressedSize: false,
    chunkSizeWarningLimit: 2500,
    commonjsOptions: { transformMixedEsModules: true },
  },
  plugins: [
    react(), tailwindcss(), pdfPreviewAssets(),
    {
      // Kepler checks every loader even on CSV. loaders.gl 4.5 renamed its WASM reader.
      name: "maono-kepler-parquet-export",
      enforce: "pre",
      transform(code, id) {
        const file = id.split("?")[0].replaceAll("\\", "/");
        if (!file.endsWith("/@loaders.gl/parquet/dist/index.js") ||
            code.includes("ParquetWasmLoader") || !code.includes("ParquetArrowLoader")) return null;
        return {
          code: code + '\nexport { ParquetArrowLoader as ParquetWasmLoader } from "./parquet-arrow-loader.js";\n',
          map: null,
        };
      },
    },
  ],
  optimizeDeps: {
    exclude: ["kepler.gl", "react-audio-voice-recorder"],
  },
  resolve: {
    alias: [
      // Kepler's CJS dependency otherwise selects Parquet's CJS wrapper,
      // whose default-import interop skips WASM initialization in browsers.
      // Use the same installed native loader through its supported ESM build.
      { find: /^@loaders\.gl\/parquet$/, replacement: path.resolve(__dirname, "node_modules/@loaders.gl/parquet/dist/index.js") },
      // Kepler validates Arrow tables with instanceof. Parquet and the native
      // processors must share one constructor rather than ESM/CJS duplicates.
      { find: /^apache-arrow$/, replacement: path.resolve(__dirname, "node_modules/apache-arrow/Arrow.dom.mjs") },
      { find: "react-audio-voice-recorder", replacement: path.resolve(
        __dirname,
        "node_modules/react-audio-voice-recorder/dist/react-audio-voice-recorder.es.js",
      ) },
    ],
  },
});
