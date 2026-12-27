import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// push-image.sh talks to the registry only through `docker`, so a stub on
// PATH stands in for it: `push` fails for the tag named in FAIL_PUSH_TAG and
// `buildx imagetools inspect` reports a fixed digest unless the ref is named in
// FAIL_INSPECT_REF.
const SCRIPT = fileURLToPath(new URL("./push-image.sh", import.meta.url));
const DIGEST = "sha256:" + "a".repeat(64);

function runPushImage({
  failPushTag = "",
  failInspectRef = "",
  tags = ["20261212000000-abcdef0", "abcdef0123"],
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "push-image-test-"));
  const dockerStub = join(dir, "docker");
  writeFileSync(
    dockerStub,
    `#!/usr/bin/env bash
if [ "$1" = "push" ]; then
  if [ -n "$FAIL_PUSH_TAG" ] && [ "$2" = "$FAIL_PUSH_TAG" ]; then
    echo "push failed: $2" >&2
    exit 1
  fi
  exit 0
fi
if [ "$1" = "buildx" ] && [ "$2" = "imagetools" ] && [ "$3" = "inspect" ]; then
  if [ -n "$FAIL_INSPECT_REF" ] && [ "$4" = "$FAIL_INSPECT_REF" ]; then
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
  const result = spawnSync("bash", [SCRIPT, "ghcr.io/example/app", ...tags], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${dir}:${process.env["PATH"] ?? ""}`,
      FAIL_PUSH_TAG: failPushTag,
      FAIL_INSPECT_REF: failInspectRef,
      GITHUB_STEP_SUMMARY: summaryFile,
    },
  });
  return { ...result, summary: readFileSync(summaryFile, "utf8") };
}

test("pushing both tags prints the digest for release.json and records each tag", () => {
  const { status, stdout, summary } = runPushImage();
  assert.equal(status, 0);
  assert.equal(stdout.trim(), `digest=${DIGEST}`);
  assert.match(summary, /ghcr\.io\/example\/app:20261212000000-abcdef0.*sha256:a{64}/);
  assert.match(summary, /ghcr\.io\/example\/app:abcdef0123.*sha256:a{64}/);
});

test("when the second tag fails, the first tag is still recorded as pushed and no digest is printed", () => {
  const { status, stdout, summary } = runPushImage({
    failPushTag: "ghcr.io/example/app:abcdef0123",
  });
  assert.notEqual(status, 0);
  assert.equal(stdout.trim(), "");
  assert.match(summary, /ghcr\.io\/example\/app:20261212000000-abcdef0.*sha256:a{64}/);
  assert.doesNotMatch(summary, /ghcr\.io\/example\/app:abcdef0123.*sha256/);
});

test("when the first tag fails, nothing is recorded as pushed and no digest is printed", () => {
  const { status, stdout, summary } = runPushImage({
    failPushTag: "ghcr.io/example/app:20261212000000-abcdef0",
  });
  assert.notEqual(status, 0);
  assert.equal(stdout.trim(), "");
  assert.equal(summary, "");
});

test("when the digest lookup fails after a successful push, the tag is still recorded with an unconfirmed digest", () => {
  const { status, stdout, summary } = runPushImage({
    failInspectRef: "ghcr.io/example/app:abcdef0123",
  });
  assert.notEqual(status, 0);
  assert.equal(stdout.trim(), "");
  assert.match(summary, /ghcr\.io\/example\/app:20261212000000-abcdef0.*sha256:a{64}/);
  assert.match(summary, /ghcr\.io\/example\/app:abcdef0123.*digest未確認/);
});

test("a registry that needs only the commit SHA tag can be pushed with a single tag", () => {
  const { status, stdout, summary } = runPushImage({ tags: ["abcdef0123"] });
  assert.equal(status, 0);
  assert.equal(stdout.trim(), `digest=${DIGEST}`);
  assert.match(summary, /ghcr\.io\/example\/app:abcdef0123.*sha256:a{64}/);
});

test("pushing without any tag is refused", () => {
  assert.equal(runPushImage({ tags: [] }).status, 2);
});
