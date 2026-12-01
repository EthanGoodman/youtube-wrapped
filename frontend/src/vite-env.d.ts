/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1" in cloud builds (npm run build:cloud): stats are computed in the browser. */
  readonly VITE_CLOUD?: string;
}
