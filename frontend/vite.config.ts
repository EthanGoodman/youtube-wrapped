import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// `npm run dev` serves the UI on :5173 and forwards /api to the Python server on :8000
// (start it with `python run.py --no-browser --dev`: the dev page has no app token).
// `npm run dev:cloud` is the cloud version (stats computed in the browser) against the Worker on :8787
// (`npm run dev` in worker/). `npm run build:cloud` builds it into dist-cloud/, which the Worker serves.
export default defineConfig(({ mode }) => ({
  plugins: [react()],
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
