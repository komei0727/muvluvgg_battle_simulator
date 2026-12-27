import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// deploy-edge.sh talks to Cloudflare only through `pnpm ... wrangler`, so a stub
// on PATH stands in for it: it prints what wrangler prints, URL included, and
// writes the machine-readable result wrangler writes.
const SCRIPT = fileURLToPath(new URL("./deploy-edge.sh", import.meta.url));
const API_ORIGIN = "https://api-example.a.run.app";
const EDGE_URL = "https://muvluvgg-battle-simulator.example.workers.dev";

function runDeploy({ env = {}, wranglerExit = 0, targets = [EDGE_URL] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "deploy-edge-test-"));
  const stub = join(dir, "pnpm");
  const callFile = join(dir, "call");
  const outputFile = join(dir, "github-output");
  writeFileSync(outputFile, "");
  writeFileSync(
    stub,
    `#!/usr/bin/env bash
printf '%s\\n' "$@" > "${callFile}"
echo "Deployed muvluvgg-battle-simulator triggers"
echo "  ${EDGE_URL}" >&2
[ "${String(wranglerExit)}" = "0" ] || exit ${String(wranglerExit)}
echo '{"type":"wrangler-session"}' > "$WRANGLER_OUTPUT_FILE_PATH"
echo '${JSON.stringify({ type: "deploy", version_id: "v-1", targets })}' >> "$WRANGLER_OUTPUT_FILE_PATH"
`,
  );
  chmodSync(stub, 0o755);
  const result = spawnSync("bash", [SCRIPT], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${dir}:${process.env["PATH"] ?? ""}`,
      GITHUB_OUTPUT: outputFile,
      GITHUB_SHA: "abc123",
      API_ORIGIN,
      CLOUDFLARE_API_TOKEN: "token-value",
      CLOUDFLARE_ACCOUNT_ID: "account",
      ...env,
    },
  });
  return {
    ...result,
    log: result.stdout + result.stderr,
    output: readFileSync(outputFile, "utf8"),
    call: existsSync(callFile) ? readFileSync(callFile, "utf8").split("\n") : undefined,
  };
}

test("deploys with the API origin and hands the URL and version to later steps", () => {
  const { status, call, output } = runDeploy();
  assert.equal(status, 0);
  assert.ok(call.includes("deploy"));
  assert.ok(call.includes(`API_ORIGIN:${API_ORIGIN}`));
  assert.equal(output, `url=${EDGE_URL}\nversion_id=v-1\n`);
});

// The Actions log of a public repository is readable by anyone. The URL reaches
// the log only as the mask command, which the runner does not print.
test("the log never shows the deployed URL, on success or on failure", () => {
  for (const wranglerExit of [0, 1]) {
    const { log } = runDeploy({ wranglerExit });
    assert.doesNotMatch(log.replaceAll(/^::add-mask::.*$/gm, ""), /example\.workers\.dev/);
    assert.match(log, /<workers\.dev>/);
  }
  assert.match(runDeploy().log, new RegExp(`^::add-mask::${EDGE_URL}$`, "m"));
});

test("a failed wrangler deploy fails the step and hands nothing over", () => {
  const { status, output } = runDeploy({ wranglerExit: 1 });
  assert.notEqual(status, 0);
  assert.equal(output, "");
});

test("a deploy without a workers.dev URL fails, because nothing could be smoke-tested", () => {
  const { status, output } = runDeploy({ targets: [] });
  assert.notEqual(status, 0);
  assert.equal(output, "");
});

test("a missing setting stops the deploy and is named", () => {
  for (const name of ["API_ORIGIN", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"]) {
    const { status, log, call } = runDeploy({ env: { [name]: "" } });
    assert.notEqual(status, 0);
    assert.match(log, new RegExp(name));
    assert.equal(call, undefined);
  }
});

// The Worker appends the path as is: a trailing slash or a path would send every
// request to a wrong URL, and plain http would expose the access key.
test("an API origin that is not a bare https origin stops the deploy without being printed", () => {
  for (const value of [`${API_ORIGIN}/`, `${API_ORIGIN}/api`, "http://api.example"]) {
    const { status, log, call } = runDeploy({ env: { API_ORIGIN: value } });
    assert.notEqual(status, 0);
    assert.ok(!log.includes(value));
    assert.equal(call, undefined);
  }
});
