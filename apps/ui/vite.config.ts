import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type ViteUserConfig } from "vitest/config";
import { loadEnv } from "vite";
import type { Plugin } from "vite";

// The served image (apps/ui/Dockerfile) sits at the host root; VITE_BASE_PATH
// can move it under a subpath.
const basePath = process.env["VITE_BASE_PATH"] ?? "/";

const uiRoot = fileURLToPath(new URL(".", import.meta.url));

// The served image calls the API on the same origin, so VITE_API_BASE_URL is
// left unset there. Vite leaves an undefined `%VITE_API_BASE_URL%` in
// index.html verbatim, which would put a bogus source into the CSP
// connect-src; defining it as empty keeps connect-src at 'self' and lets
// resolveApiBaseUrl() fall back to the same origin. The fallback applies only
// when neither the shell nor the `.env*` files for this mode set it: Vite
// gives process.env precedence over `.env*`, so filling process.env up front
// would silently override a URL in `.env.local`.
function applySameOriginApiFallback(mode: string): void {
  const loaded = loadEnv(mode, uiRoot, "VITE_");
  if (loaded["VITE_API_BASE_URL"] === undefined) {
    process.env["VITE_API_BASE_URL"] = "";
  }
}

// index.html's CSP meta (style-src 'self') targets the production build,
// which never generates inline styles (05_非機能・アクセシビリティ設計.md
// §11). `vite dev` doesn't meet that assumption — it injects CSS Modules as
// inline <style> tags for HMR — so the same meta blocks all styling under
// `pnpm run dev`. Strip it for the dev server only; `vite build` output is
// untouched.
function stripDevCspMeta(): Plugin {
  return {
    name: "strip-dev-csp-meta",
    apply: "serve",
    transformIndexHtml(html) {
      return html.replace(/\s*<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?\/>\n?/, "");
    },
  };
}

const config: ViteUserConfig = {
  base: basePath,
  plugins: [react(), stripDevCspMeta()],
  build: {
    outDir: "dist",
  },
  test: {
    environment: "jsdom",
    globals: false,
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    setupFiles: [fileURLToPath(new URL("./src/test/setup.ts", import.meta.url))],
    css: true,
    // ページ全体を描画するcomponentテストはCIランナー上で開発機の約10倍かかる
    // （`UI-CT-035`はローカル0.5秒に対しCI 4.8〜5.0秒。1キーストロークごとに
    // ページ再描画とステータスプレビュー再取得が走るため）。既定の5秒では
    // 実装の退行ではなくランナーの負荷で落ちるので、ハングの検出力を残したまま
    // 3倍の余裕を持たせる。
    testTimeout: 15_000,
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov", "html"],
      // Vitest 4 measures only files loaded during the run by default;
      // include untested source files too so the denominator is the whole app.
      include: ["src/**/*.{ts,tsx}"],
      exclude: [
        "src/**/*.{test,spec}.{ts,tsx}",
        "src/test/**",
        "src/main.tsx",
        "src/vite-env.d.ts",
      ],
      // Floor matches the API-side gate (apps/api/vitest.config.ts): baseline
      // (measured at Issue #593: lines 93.50 / branches 87.60 / functions
      // 96.98 / statements 93.59) minus a ~3pt regression margin, rounded
      // down. Raise stepwise as the suite grows; never lower to admit a
      // regression (06_UIテスト戦略.md §10).
      thresholds: {
        lines: 90,
        functions: 93,
        branches: 84,
        statements: 90,
        // 06_UIテスト戦略.md §10: request mapper / validator / summary
        // projector / error normalizer target 100% branch coverage. Enforced
        // per-file at the measured baseline (Issue #593) so it guards against
        // regression even where the target isn't fully reached yet.
        "src/features/formation/request-mapper.ts": { branches: 94 },
        "src/shared/api/response-validator.ts": { branches: 88 },
        "src/shared/api/error-normalizer.ts": { branches: 91 },
        "src/features/summary/summary-projector.ts": { branches: 100 },
        // REF-055 (Issue #600): selectRoster moved out of summary-projector.ts
        // into entities/roster.ts along with RosterEntry; it carries the same
        // 100% branch target it had before the move.
        "src/entities/roster.ts": { branches: 100 },
        // REF-060 (Issue #605): abort/token bookkeeping moved out into
        // shared/async/, and the remaining error-classification/guidance
        // branches gained direct tests, raising this file from the 71.79%
        // called out in the Issue to a measured 91.02%. Floor set 1pt below
        // to guard against regression without chasing the few branches that
        // only a stale-response race after supersession could hit.
        "src/features/exercise/use-exercise-statistics-run.ts": { branches: 90 },
      },
    },
  },
};

export default defineConfig(({ mode }) => {
  applySameOriginApiFallback(mode);
  return config;
});
