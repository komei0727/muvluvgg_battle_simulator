import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// verify-release.sh asks the registry for digests only through
// `docker buildx imagetools inspect`, so a stub on PATH stands in for it:
// it reports the digest given for each ref in REGISTRY_DIGESTS ("ref=digest"
// lines) and fails for any other ref.
const SCRIPT = fileURLToPath(new URL("./verify-release.sh", import.meta.url));
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const API = "ghcr.io/komei0727/muvluvgg-battle-simulator-api";
const UI = "ghcr.io/komei0727/muvluvgg-battle-simulator-ui";
const API_DIGEST = "sha256:" + "a".repeat(64);
const UI_DIGEST = "sha256:" + "b".repeat(64);
const REGISTRY = {
  [`${API}:${COMMIT}`]: API_DIGEST,
  [`${UI}:${COMMIT}`]: UI_DIGEST,
};
const VALID_RELEASE = {
  commit: COMMIT,
  images: { api: `${API}@${API_DIGEST}`, ui: `${UI}@${UI_DIGEST}` },
};

function runVerify({
  release = VALID_RELEASE,
  rawRelease,
  registry = REGISTRY,
  writeFile = true,
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "verify-release-test-"));
  const dockerStub = join(dir, "docker");
  writeFileSync(
    dockerStub,
    `#!/usr/bin/env bash
if [ "$1" = "buildx" ] && [ "$2" = "imagetools" ] && [ "$3" = "inspect" ]; then
  while IFS='=' read -r ref digest; do
    if [ "$ref" = "$4" ]; then
      printf '{"digest":"%s"}\\n' "$digest"
      exit 0
    fi
  done <<< "$REGISTRY_DIGESTS"
  echo "not found: $4" >&2
  exit 1
fi
echo "unexpected docker call: $*" >&2
exit 2
`,
  );
  chmodSync(dockerStub, 0o755);
  const releaseFile = join(dir, "release.json");
  if (writeFile) {
    writeFileSync(releaseFile, rawRelease ?? JSON.stringify(release));
  }
  const result = spawnSync("bash", [SCRIPT, releaseFile], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${dir}:${process.env["PATH"] ?? ""}`,
      REGISTRY_DIGESTS: Object.entries(registry)
        .map(([ref, digest]) => `${ref}=${digest}`)
        .join("\n"),
    },
  });
  return result;
}

test("prints OK for both images when release.json matches the registry", () => {
  const { status, stdout } = runVerify();
  assert.equal(status, 0);
  assert.match(stdout, new RegExp(`OK api ${API_DIGEST}`));
  assert.match(stdout, new RegExp(`OK ui ${UI_DIGEST}`));
});

test("fails without OK when release.json is missing (download failed)", () => {
  const { status, stdout } = runVerify({ writeFile: false });
  assert.notEqual(status, 0);
  assert.doesNotMatch(stdout, /OK/);
});

test("fails without OK when release.json is not valid JSON", () => {
  const { status, stdout } = runVerify({ rawRelease: "not json" });
  assert.notEqual(status, 0);
  assert.doesNotMatch(stdout, /OK/);
});

test("fails without OK when an image entry is missing", () => {
  const { status, stdout } = runVerify({
    release: { commit: COMMIT, images: { api: `${API}@${API_DIGEST}` } },
  });
  assert.notEqual(status, 0);
  assert.doesNotMatch(stdout, /OK ui/);
});

test("fails when an image entry is not a sha256 digest reference", () => {
  const { status } = runVerify({
    release: { commit: COMMIT, images: { api: `${API}@${API_DIGEST}`, ui: `${UI}:latest` } },
  });
  assert.notEqual(status, 0);
});

test("fails when the registry lookup fails", () => {
  const { status, stdout } = runVerify({ registry: { [`${API}:${COMMIT}`]: API_DIGEST } });
  assert.notEqual(status, 0);
  assert.doesNotMatch(stdout, /OK ui/);
});

test("fails when the registry digest differs (a stale release.json)", () => {
  const { status, stdout } = runVerify({
    registry: { ...REGISTRY, [`${UI}:${COMMIT}`]: "sha256:" + "c".repeat(64) },
  });
  assert.notEqual(status, 0);
  assert.doesNotMatch(stdout, /OK ui/);
});
