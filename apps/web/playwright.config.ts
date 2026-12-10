import { defineConfig } from "playwright/test";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:5173";
const API_URL = process.env.VITE_API_URL ?? "http://localhost:7101";

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: BASE_URL,
    screenshot: "only-on-failure",
  },
  webServer: process.env.BASE_URL
    ? undefined
    : [
        {
          command: "pnpm dev --port 5173 --strictPort",
          url: BASE_URL,
          reuseExistingServer: !process.env.CI,
          timeout: 60_000,
        },
        {
          // Игровой сервер из собранного dist (требуется pnpm build).
          // Issue 8 (e2e коопа): own-auth, чтобы два браузера были разными
          // игроками; спеки регистрируются через /v1/auth/register.
          command: "node ../game-server/dist/main.js",
          url: `${API_URL}/v1/health`,
          env: { PORT: "7101", AUTH_MODE: "own", AUTH_SECRET: "e2e-test-secret" },
          reuseExistingServer: !process.env.CI,
          timeout: 60_000,
        },
      ],
});
