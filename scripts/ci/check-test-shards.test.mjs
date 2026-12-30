import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./check-test-shards.mjs", import.meta.url));

function check(files) {
  const dir = mkdtempSync(join(tmpdir(), "test-shards-"));
  try {
    for (const file of files) {
      writeFileSync(join(dir, file), "");
    }
    return spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("accepts the reports of every shard", () => {
  for (const files of [["blob-1-1.json"], ["blob-2-2.json", "blob-1-2.json"]]) {
    const { status, stderr } = check(files);
    assert.equal(status, 0, stderr);
  }
});

for (const [name, files, message] of [
  ["a missing shard", ["blob-1-3.json", "blob-3-3.json"], /missing shard 2\/3/],
  ["no report at all", [], /no shard report/],
  ["shards of different splits", ["blob-1-2.json", "blob-2-3.json"], /different shard counts/],
  ["a shard outside the split", ["blob-1-1.json", "blob-2-1.json"], /unexpected shard 2\/1/],
  [
    "a report that is not from a shard",
    ["blob-1-1.json", "blob.json"],
    /unexpected file: blob\.json/,
  ],
]) {
  test(`rejects ${name}`, () => {
    const { status, stderr } = check(files);
    assert.equal(status, 1);
    assert.match(stderr, message);
  });
}

test("rejects a directory that does not exist", () => {
  const { status, stderr } = spawnSync(process.execPath, [script, join(tmpdir(), "no-such-dir")], {
    encoding: "utf8",
  });
  assert.equal(status, 1);
  assert.match(stderr, /no shard report/);
});
