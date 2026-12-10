import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // e2e-спеки запускаются Playwright'ом, а не Vitest.
    exclude: ["e2e/**", "node_modules/**", "dist/**"],
  },
});
