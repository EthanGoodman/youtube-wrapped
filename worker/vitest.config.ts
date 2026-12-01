import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests run inside the real Workers runtime with a local, throwaway D1 and R2 per test file.
export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.toml" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations, ENVIRONMENT: "development", SITE_URL: "http://localhost:8787",
            MAIL_FROM: "no-reply@localhost.test", ACCOUNTS_KEY: "test".repeat(10) + "abc", YOUTUBE_API_KEY: "fake-key-for-tests",
            GOOGLE_CLIENT_ID: "test-client.apps.example", GOOGLE_CLIENT_SECRET: "test-client-secret", TMDB_TOKEN: "fake-tmdb-token-for-tests",
            STEAM_API_KEY: "fake-steam-key-for-tests",
          },
        },
      }),
    ],
    test: { setupFiles: ["./test/apply-migrations.ts"] },
  };
});
