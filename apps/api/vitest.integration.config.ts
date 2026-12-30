import { defineConfig } from "vitest/config";

// Worker and HTTP integration tests — runs on main branch and selected PRs.
export default defineConfig({
  test: {
    include: ["src/**/*.integration.test.ts"],
    passWithNoTests: false,
    globals: false,
    environment: "node",
    // These tests load the compiled dist/.
    globalSetup: ["src/testing/build/compile-dist.ts"],
  },
});
