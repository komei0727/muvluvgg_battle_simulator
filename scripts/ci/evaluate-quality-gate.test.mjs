import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { evaluateQualityGate } from "./evaluate-quality-gate.mjs";

const CLI = fileURLToPath(new URL("./evaluate-quality-gate.mjs", import.meta.url));

// A reusable-workflow call that skips produces a check-run named after the
// caller job id alone (`quality`), never the inner job name
// (`quality / Quality Gate`). Branch protection therefore cannot require the
// per-workspace gates directly — it requires the aggregate job this logic
// backs, which `if: always()` guarantees is created on every run.

test("UI-only change passes when the UI gate succeeded and the API gates skipped", () => {
  const result = evaluateQualityGate({
    runApi: false,
    runUi: true,
    results: {
      changes: "success",
      common: "success",
      quality: "skipped",
      container: "skipped",
      ui: "success",
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.failures, []);
});

test("full change passes when every gate succeeded", () => {
  const result = evaluateQualityGate({
    runApi: true,
    runUi: true,
    results: {
      changes: "success",
      common: "success",
      quality: "success",
      container: "success",
      ui: "success",
    },
  });
  assert.equal(result.ok, true);
});

test("documentation-only change passes when every gate skipped", () => {
  const result = evaluateQualityGate({
    runApi: false,
    runUi: false,
    results: {
      changes: "success",
      common: "success",
      quality: "skipped",
      container: "skipped",
      ui: "skipped",
    },
  });
  assert.equal(result.ok, true);
});

test("a required gate that failed fails the aggregate", () => {
  const result = evaluateQualityGate({
    runApi: true,
    runUi: true,
    results: {
      changes: "success",
      common: "success",
      quality: "failure",
      container: "success",
      ui: "success",
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.failures.length, 1);
  assert.match(result.failures[0], /quality/);
});

test("a required gate that was cancelled fails the aggregate", () => {
  const result = evaluateQualityGate({
    runApi: false,
    runUi: true,
    results: {
      changes: "success",
      common: "success",
      quality: "skipped",
      container: "skipped",
      ui: "cancelled",
    },
  });
  assert.equal(result.ok, false);
  assert.match(result.failures[0], /ui/);
});

// The dangerous case this job exists to catch: a gate the classification
// demanded never ran. Treating that as success would let an unverified
// change merge behind a green aggregate check.
test("a required gate that was skipped fails the aggregate", () => {
  const result = evaluateQualityGate({
    runApi: true,
    runUi: true,
    results: {
      changes: "success",
      common: "success",
      quality: "skipped",
      container: "success",
      ui: "success",
    },
  });
  assert.equal(result.ok, false);
  assert.match(result.failures[0], /quality/);
});

test("a gate that ran despite not being required fails the aggregate", () => {
  const result = evaluateQualityGate({
    runApi: false,
    runUi: true,
    results: {
      changes: "success",
      common: "success",
      quality: "success",
      container: "skipped",
      ui: "success",
    },
  });
  assert.equal(result.ok, false);
  assert.match(result.failures[0], /quality/);
});

test("a failed classification job fails the aggregate", () => {
  const result = evaluateQualityGate({
    runApi: false,
    runUi: false,
    results: {
      changes: "failure",
      common: "success",
      quality: "skipped",
      container: "skipped",
      ui: "skipped",
    },
  });
  assert.equal(result.ok, false);
  assert.match(result.failures[0], /changes/);
});

// `changes` has no `if:` guard, so a skip can only be a cancellation casualty.
test("a skipped classification job fails the aggregate", () => {
  const result = evaluateQualityGate({
    runApi: false,
    runUi: false,
    results: {
      changes: "skipped",
      common: "success",
      quality: "skipped",
      container: "skipped",
      ui: "skipped",
    },
  });
  assert.equal(result.ok, false);
  assert.match(result.failures[0], /changes/);
});

// Formatting and the CI scripts are checked nowhere else, so a run that never
// reported them must not pass, even when no workspace gate was needed.
test("common checks that did not succeed fail the aggregate, whatever was changed", () => {
  for (const common of ["failure", "cancelled", "skipped", "", undefined]) {
    for (const required of [true, false]) {
      const gate = required ? "success" : "skipped";
      const result = evaluateQualityGate({
        runApi: required,
        runUi: required,
        results: { changes: "success", common, quality: gate, container: gate, ui: gate },
      });
      assert.equal(result.ok, false);
      assert.equal(result.failures.length, 1);
      assert.match(result.failures[0], /common/);
    }
  }
});

test("a required gate without a result fails the aggregate", () => {
  const result = evaluateQualityGate({
    runApi: true,
    runUi: true,
    results: { changes: "success", common: "success", quality: "success", ui: "success" },
  });
  assert.equal(result.ok, false);
  assert.match(result.failures[0], /container/);
});

// The workspace jobs read the same outputs in their `if:`, so with an empty
// output every gate skips and each result alone looks as expected.
test("a classification that reported nothing fails the aggregate", () => {
  const cli = (env) =>
    spawnSync(process.execPath, [CLI], {
      encoding: "utf8",
      env: {
        CHANGES_RESULT: "success",
        COMMON_RESULT: "success",
        QUALITY_RESULT: "skipped",
        CONTAINER_RESULT: "skipped",
        UI_RESULT: "skipped",
        ...env,
      },
    });
  assert.equal(cli({ RUN_API: "false", RUN_UI: "false" }).status, 0);
  for (const env of [{}, { RUN_API: "", RUN_UI: "" }, { RUN_API: "false", RUN_UI: "" }]) {
    const result = cli(env);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /changes: no classification/);
  }
});

test("every violated expectation is reported, not just the first", () => {
  const result = evaluateQualityGate({
    runApi: true,
    runUi: true,
    results: {
      changes: "success",
      common: "success",
      quality: "failure",
      container: "failure",
      ui: "failure",
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.failures.length, 3);
});

test("the summary lists every gate with its classification and result", () => {
  const result = evaluateQualityGate({
    runApi: false,
    runUi: true,
    results: {
      changes: "success",
      common: "success",
      quality: "skipped",
      container: "skipped",
      ui: "success",
    },
  });
  assert.match(result.summary, /run_api/);
  assert.match(result.summary, /run_ui/);
  assert.match(result.summary, /common/);
  assert.match(result.summary, /quality/);
  assert.match(result.summary, /container/);
  assert.match(result.summary, /ui/);
});
