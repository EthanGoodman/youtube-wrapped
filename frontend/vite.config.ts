import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

// `npm run dev` serves the UI on :5173 and forwards /api to the Python server on :8000
// (start it with `python run.py --no-browser --dev`: the dev page has no app token).
// `npm run dev:cloud` is the cloud version (stats computed in the browser) against the Worker on :8787
// (`npm run dev` in worker/). `npm run build:cloud` builds it into dist-cloud/, which the Worker serves.
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  // which server this build talks to, as a literal so each build carries only its own code (src/data/config.ts)
  define: { __ON_WORKER__: JSON.stringify(loadEnv(mode, process.cwd(), "VITE_").VITE_BACKEND === "worker") },
  server: {
    proxy: { "/api": mode === "cloud" ? "http://127.0.0.1:8787" : "http://127.0.0.1:8000" },
    fs: { allow: [".", "../shared"] },
  },
  build: {
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        // charts are big: keep them in their own cached chunk
        manualChunks: (id: string) => (/node_modules[\/](echarts|echarts-for-react|zrender)[\/]/.test(id) ? "echarts" : undefined),
      },
    },
  },
}));
