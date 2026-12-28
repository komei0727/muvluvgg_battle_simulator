import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// push-image.sh talks to the registry only through `docker`, so a stub on
// PATH stands in for it: `push` and `buildx imagetools inspect` succeed unless
// FAIL names them.
const SCRIPT = fileURLToPath(new URL("./push-image.sh", import.meta.url));
const DIGEST = "sha256:" + "a".repeat(64);
const REF = "registry.example/app:abcdef0123";

function runPushImage({ fail = "", refs = [REF] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "push-image-test-"));
  const dockerStub = join(dir, "docker");
  writeFileSync(
    dockerStub,
    `#!/usr/bin/env bash
if [ "$1" = "push" ]; then
  if [ "$FAIL" = "push" ]; then
    echo "push failed: $2" >&2
    exit 1
  fi
  exit 0
fi
if [ "$1" = "buildx" ] && [ "$2" = "imagetools" ] && [ "$3" = "inspect" ]; then
  if [ "$FAIL" = "inspect" ]; then
    echo "inspect failed: $4" >&2
    exit 1
  fi
  echo '{"digest":"${DIGEST}"}'
  exit 0
fi
echo "unexpected docker call: $*" >&2
exit 2
`,
  );
  chmodSync(dockerStub, 0o755);
  const summaryFile = join(dir, "summary.md");
  writeFileSync(summaryFile, "");
  const result = spawnSync("bash", [SCRIPT, ...refs], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${dir}:${process.env["PATH"] ?? ""}`,
      FAIL: fail,
      GITHUB_STEP_SUMMARY: summaryFile,
    },
  });
  return { ...result, summary: readFileSync(summaryFile, "utf8") };
}

test("a pushed image is recorded, and its digest is printed for the deploy", () => {
  const { status, stdout, summary } = runPushImage();
  assert.equal(status, 0);
  assert.equal(stdout.trim(), `digest=${DIGEST}`);
  assert.equal(summary, `- pushed \`${REF}\` → \`${DIGEST}\`\n`);
});

test("when the push fails, nothing is recorded as pushed and no digest is printed", () => {
  const { status, stdout, summary } = runPushImage({ fail: "push" });
  assert.notEqual(status, 0);
  assert.equal(stdout.trim(), "");
  assert.equal(summary, "");
});

test("when the digest lookup fails after the push, the tag is still recorded with an unconfirmed digest", () => {
  const { status, stdout, summary } = runPushImage({ fail: "inspect" });
  assert.notEqual(status, 0);
  assert.equal(stdout.trim(), "");
  assert.match(summary, /registry\.example\/app:abcdef0123.*digest未確認/);
});

test("anything but exactly one image is refused", () => {
  assert.equal(runPushImage({ refs: [] }).status, 2);
  assert.equal(runPushImage({ refs: [REF, REF] }).status, 2);
});
