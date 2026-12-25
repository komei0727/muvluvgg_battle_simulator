import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CatalogIntegrityError } from "../../../domain/catalog/integrity/catalog-integrity.js";
import { loadBattleCatalogDirectory, loadCatalogFromDirectory } from "./catalog-file-loader.js";
import { generateCatalogFiles } from "../source/catalog-src-generator.js";
import { CatalogShapeValidationError } from "./catalog-definition-mapper.js";
import {
  CatalogFileHashMismatchError,
  sha256Hex,
  UnsupportedCatalogSchemaVersionError,
} from "./catalog-manifest.js";

function fixturePath(...segments: string[]): string {
  return fileURLToPath(new URL(`../__fixtures__/${segments.join("/")}`, import.meta.url));
}

describe("loadCatalogFromDirectory", () => {
  it("IT-CAT-LOADER-001: loads the minimal Catalog and builds an in-memory index", () => {
    const catalog = loadCatalogFromDirectory(fixturePath("runtime", "valid", "minimal"));
    expect(catalog.catalogRevision).toBe("test-minimal.1");
    const snapshot = catalog.loadSnapshot(["UNIT_001" as never], []);
    expect(snapshot.catalogRevision).toBe("test-minimal.1");
    expect(snapshot.units.has("UNIT_001" as never)).toBe(true);
    expect(snapshot.skills.has("SKL_001_AS1" as never)).toBe(true);
    expect(snapshot.skills.has("SKL_001_EX" as never)).toBe(true);
    expect(snapshot.effectActions.has("ACT_DAMAGE_PHYSICAL_100" as never)).toBe(true);
  });

  it("IT-CAT-LOADER-002: loading the same directory twice yields an identical snapshot for the same revision", () => {
    const first = loadCatalogFromDirectory(fixturePath("runtime", "valid", "minimal")).loadSnapshot(
      ["UNIT_001" as never],
      [],
    );
    const second = loadCatalogFromDirectory(
      fixturePath("runtime", "valid", "minimal"),
    ).loadSnapshot(["UNIT_001" as never], []);
    expect(second.catalogRevision).toBe(first.catalogRevision);
    expect([...second.units.keys()]).toEqual([...first.units.keys()]);
    expect([...second.skills.keys()]).toEqual([...first.skills.keys()]);
  });

  it("IT-CAT-LOADER-003: rejects a Catalog with a duplicate id, naming the offending id", () => {
    try {
      loadCatalogFromDirectory(fixturePath("runtime", "invalid", "duplicate-id"));
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(CatalogIntegrityError);
      const err = error as CatalogIntegrityError;
      expect(err.violations[0]?.rule).toBe("DUPLICATE_ID");
      expect(err.violations[0]?.targetId).toBe("UNIT_001");
    }
  });

  it("IT-CAT-LOADER-004: rejects a Catalog with a dangling Skill reference", () => {
    try {
      loadCatalogFromDirectory(fixturePath("runtime", "invalid", "dangling-reference"));
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(err.violations[0]?.rule).toBe("DANGLING_REFERENCE");
    }
  });

  it("IT-CAT-LOADER-005: rejects a Catalog referencing a Skill of the wrong skillType", () => {
    try {
      loadCatalogFromDirectory(fixturePath("runtime", "invalid", "wrong-skill-type"));
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(err.violations[0]?.rule).toBe("TYPE_MISMATCH");
    }
  });

  it("IT-CAT-LOADER-006: rejects a Catalog whose EX skill cost.amount mismatches extraGaugeMaximum", () => {
    try {
      loadCatalogFromDirectory(fixturePath("runtime", "invalid", "ex-cost-mismatch"));
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(err.violations[0]?.rule).toBe("EX_COST_MISMATCH");
    }
  });

  it("IT-CAT-LOADER-008: rejects a Catalog with a Trigger referencing an unknown eventType", () => {
    try {
      loadCatalogFromDirectory(fixturePath("runtime", "invalid", "unknown-event-type"));
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(err.violations[0]?.rule).toBe("UNKNOWN_EVENT_TYPE");
    }
  });

  it("IT-CAT-LOADER-009: rejects a Catalog whose file content does not match the manifest hash", () => {
    expect(() =>
      loadCatalogFromDirectory(fixturePath("runtime", "invalid", "hash-mismatch")),
    ).toThrow(CatalogFileHashMismatchError);
  });

  it("IT-CAT-LOADER-010: rejects a Catalog with an unknown schemaVersion", () => {
    expect(() =>
      loadCatalogFromDirectory(fixturePath("runtime", "invalid", "unknown-schema-version")),
    ).toThrow(UnsupportedCatalogSchemaVersionError);
  });

  it("IT-CAT-LOADER-011: loadSnapshot excludes Skills belonging to Units that were not requested", () => {
    const catalog = loadCatalogFromDirectory(fixturePath("runtime", "valid", "minimal"));
    const snapshot = catalog.loadSnapshot([], []);
    expect(snapshot.units.size).toBe(0);
    expect(snapshot.skills.size).toBe(0);
    expect(snapshot.effectActions.size).toBe(0);
  });

  it("IT-CAT-LOADER-012: loadSnapshot omits ids that do not exist in the Catalog rather than throwing", () => {
    const catalog = loadCatalogFromDirectory(fixturePath("runtime", "valid", "minimal"));
    const snapshot = catalog.loadSnapshot(["UNIT_MISSING" as never], []);
    expect(snapshot.units.has("UNIT_MISSING" as never)).toBe(false);
    expect(snapshot.units.size).toBe(0);
  });
});

describe("loadCatalogFromDirectory with encounters.json (R-CEX-01)", () => {
  let catalogDir: string;

  beforeEach(async () => {
    catalogDir = mkdtempSync(join(tmpdir(), "catalog-file-loader-test-"));
    await generateCatalogFiles({
      catalogSrcDir: fixturePath("catalog-src", "valid", "with-encounter"),
      catalogDir,
      catalogRevision: "test-encounter.1",
    });
  });

  afterEach(() => {
    rmSync(catalogDir, { recursive: true, force: true });
  });

  /** `encounters.json`を差し替え、manifestのhashも合わせる（`null`は記載ごと外す）。 */
  function replaceEncounters(content: string, hash: string | null = sha256Hex(content)): void {
    const manifestPath = join(catalogDir, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      files: Record<string, string>;
    };
    delete manifest.files["encounters.json"];
    if (hash !== null) {
      manifest.files["encounters.json"] = hash;
    }
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(catalogDir, "encounters.json"), content);
  }

  function encounterWith(units: readonly unknown[]): string {
    return JSON.stringify([{ encounterId: "ENC_001", displayName: "x", active: true, units }]);
  }

  it("IT-CAT-LOADER-015: accepts the generated encounters", () => {
    expect(loadCatalogFromDirectory(catalogDir).catalogRevision).toBe("test-encounter.1");
  });

  it("IT-CAT-LOADER-020: finds a loaded encounter by id, and answers undefined for an unknown id", () => {
    const catalog = loadCatalogFromDirectory(catalogDir);
    const [encounterId] = [
      ...loadBattleCatalogDirectory(catalogDir).loadSnapshot().encounters.keys(),
    ];

    expect(catalog.findEncounter(encounterId!)).toMatchObject({ encounterId });
    expect(catalog.findEncounter("ENC_MISSING" as never)).toBeUndefined();
  });

  it("IT-CAT-LOADER-021: lists every encounter in the directory snapshot", () => {
    const { encounters } = loadBattleCatalogDirectory(catalogDir).loadSnapshot();
    const listed = JSON.parse(readFileSync(join(catalogDir, "encounters.json"), "utf8")) as {
      encounterId: string;
    }[];

    expect([...encounters.keys()]).toEqual(listed.map((encounter) => encounter.encounterId));
  });

  it("IT-CAT-LOADER-016: rejects an encounter that breaks the integrity rules, naming it", () => {
    replaceEncounters(
      encounterWith([
        { unitDefinitionId: "UNIT_ALLY", position: { column: 1, row: "FRONT" } },
        { unitDefinitionId: "UNIT_MISSING", position: { column: 1, row: "FRONT" } },
      ]),
    );
    try {
      loadCatalogFromDirectory(catalogDir);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(CatalogIntegrityError);
      const { violations } = error as CatalogIntegrityError;
      expect(new Set(violations.map((violation) => violation.targetId))).toEqual(
        new Set(["ENC_001"]),
      );
      expect(violations.map((violation) => violation.rule).sort()).toEqual([
        "DANGLING_REFERENCE",
        "ENCOUNTER_BOSS_NOT_SINGLE",
        "ENCOUNTER_POSITION_OVERLAP",
        "ENCOUNTER_UNIT_CATEGORY_MISMATCH",
      ]);
    }
  });

  it("IT-CAT-LOADER-017: rejects an encounter with a misspelled property", () => {
    replaceEncounters(
      encounterWith([
        { unitDefinitionId: "UNIT_BOSS", position: { column: 1, row: "FRONT" }, isBoss: true },
      ]),
    );
    expect(() => loadCatalogFromDirectory(catalogDir)).toThrow(CatalogShapeValidationError);
  });

  it("IT-CAT-LOADER-018: verifies the hash of encounters.json", () => {
    replaceEncounters("[]", sha256Hex("something else"));
    expect(() => loadCatalogFromDirectory(catalogDir)).toThrow(CatalogFileHashMismatchError);
  });

  it("IT-CAT-LOADER-019: rejects an encounters.json that the manifest does not list", () => {
    replaceEncounters("[]", null);
    expect(() => loadCatalogFromDirectory(catalogDir)).toThrow("encounters.json");
  });
});

describe("loadBattleCatalogDirectory", () => {
  it("IT-CAT-LOADER-013 (11_インフラストラクチャ設計.md「Catalog一覧read modelを起動時に1回だけ構築する」): loads the whole Catalog into a BattleCatalogDirectory snapshot without requesting specific ids", () => {
    const directory = loadBattleCatalogDirectory(fixturePath("runtime", "valid", "minimal"));
    const snapshot = directory.loadSnapshot();
    expect(snapshot.catalogRevision).toBe("test-minimal.1");
    expect(snapshot.units.has("UNIT_001" as never)).toBe(true);
    expect(snapshot.skills.has("SKL_001_AS1" as never)).toBe(true);
    expect(snapshot.effectActions.has("ACT_DAMAGE_PHYSICAL_100" as never)).toBe(true);
  });

  it("IT-CAT-LOADER-014: rejects the same invalid Catalogs as loadCatalogFromDirectory (shares the Read → Hash → Shape → Resolve → Semantic pipeline)", () => {
    expect(() =>
      loadBattleCatalogDirectory(fixturePath("runtime", "invalid", "dangling-reference")),
    ).toThrow(CatalogIntegrityError);
  });
});
