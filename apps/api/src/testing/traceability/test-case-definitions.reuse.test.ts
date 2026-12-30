import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collectTestCaseDefinitions, LOOSE_TEST_CASE_ID_PATTERN } from "./test-case-definitions.js";

vi.mock(import("typescript"), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, createSourceFile: vi.fn(original.createSourceFile) };
});

const parsedFiles = () => vi.mocked(ts.createSourceFile).mock.calls.map(([file]) => file);

describe("collectTestCaseDefinitions の解析結果の再利用", () => {
  let dir: string;

  const write = (name: string, title: string) => {
    writeFileSync(
      join(dir, name),
      `import { it } from "vitest";\nit(${JSON.stringify(title)}, () => {});\n`,
    );
  };
  const collectedIds = (pattern?: RegExp) =>
    [...collectTestCaseDefinitions(dir, undefined, pattern).keys()].sort();

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "test-case-definitions-reuse-"));
    vi.mocked(ts.createSourceFile).mockClear();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("UT-TESTDEFS-003: parses each file once for repeated scans, and still applies each scan's own pattern", () => {
    write("a.test.ts", "UT-REUSE-001b: a lower-case suffix only the loose pattern keeps");
    write("b.test.ts", "UT-REUSE-B-002: matched by both patterns");

    expect(collectedIds()).toEqual(["UT-REUSE-B-002"]);
    expect(collectedIds(LOOSE_TEST_CASE_ID_PATTERN)).toEqual(["UT-REUSE-001b", "UT-REUSE-B-002"]);
    expect(collectedIds()).toEqual(["UT-REUSE-B-002"]);
    expect(parsedFiles().sort()).toEqual([`${dir}/a.test.ts`, `${dir}/b.test.ts`]);
  });

  // watchでの再実行は、同じプロセスのまま入力だけが変わる。
  it("UT-TESTDEFS-004: reflects files that were changed, added or deleted since the previous scan", () => {
    write("changed.test.ts", "UT-REUSE-010: before");
    write("deleted.test.ts", "UT-REUSE-011: deleted later");
    expect(collectedIds()).toEqual(["UT-REUSE-010", "UT-REUSE-011"]);

    // 同じ長さの書き換えも検出する。
    write("changed.test.ts", "UT-REUSE-020: before");
    write("added.test.ts", "UT-REUSE-012: added");
    rmSync(join(dir, "deleted.test.ts"));
    expect(collectedIds()).toEqual(["UT-REUSE-012", "UT-REUSE-020"]);
  });

  it("UT-TESTDEFS-005: a caller that edits its result does not affect the next scan", () => {
    write("a.test.ts", "UT-REUSE-030: kept");
    const first = collectTestCaseDefinitions(dir);
    first.get("UT-REUSE-030")!.length = 0;
    first.clear();
    expect(collectTestCaseDefinitions(dir).get("UT-REUSE-030")).toHaveLength(1);
  });

  it("UT-TESTDEFS-006: reports the same id in two files as two definitions, also when both are reused", () => {
    write("a.test.ts", "UT-REUSE-040: first");
    write("b.test.ts", "UT-REUSE-040: second");
    for (const _scan of [1, 2]) {
      expect(
        collectTestCaseDefinitions(dir)
          .get("UT-REUSE-040")!
          .map(({ file }) => file)
          .sort(),
      ).toEqual([`${dir}/a.test.ts`, `${dir}/b.test.ts`]);
    }
  });
});
