import { defineConfig, devices } from "@playwright/test";
import { PREVIEW_ORIGIN, PREVIEW_PORT } from "./e2e/support/constants.js";

// Mirrors the served container image (apps/ui/Dockerfile): the UI at the root
// path, the API on the same origin.
const basePath = "/";
const port = PREVIEW_PORT;
const baseURL = `${PREVIEW_ORIGIN}${basePath}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env["CI"],
  retries: process.env["CI"] ? 1 : 0,
  reporter: "list",
  use: {
    baseURL,
    trace: "on-first-retry",
  },
  webServer: {
    command: `pnpm run build && pnpm exec vite preview --port ${port} --strictPort --host 127.0.0.1`,
    url: baseURL,
    reuseExistingServer: !process.env["CI"],
    timeout: 60_000,
    env: {
      VITE_BASE_PATH: basePath,
      // Empty, as in the image: the UI calls `/api/v1/*` on its own origin and
      // every spec mocks those paths via page.route (e2e/support/mock-api.ts).
      // Set explicitly so an exported VITE_API_BASE_URL cannot leak in.
      VITE_API_BASE_URL: "",
    },
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
