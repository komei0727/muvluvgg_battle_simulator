import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const workflow = readFileSync(
  new URL("../../.github/workflows/release-images.yml", import.meta.url),
  "utf8",
);

// Artifact Registry's keepCount counts versions, not releases. With the default
// provenance attestation one release is three versions (index, image,
// attestation), so the revision a rollback goes back to would lose its image
// after one or two releases, and could no longer be redeployed.
test("the API image is built without a provenance attestation, so one release is one version in Artifact Registry", () => {
  const start = workflow.indexOf("- name: Build API image");
  const step = workflow.slice(start, workflow.indexOf("- name:", start + 1));
  assert.match(step, /docker build [^#]*--provenance=false/);
});
