import { createHash } from "node:crypto";
import { Ajv, type ErrorObject } from "ajv";

/**
 * `manifest.json` shape and hash verification — the "Read → Hash" stage of
 * the Catalog load pipeline (`11_インフラストラクチャ設計.md`). `schemaVersion`
 * is fixed at `3` for Catalog v3 (`14_Catalog定義スキーマ.md`). v3 dropped
 * `capabilities.json` and every definition's `requiredCapabilities`.
 */

export const CATALOG_FILE_NAMES = [
  "units.json",
  "skills.json",
  "effects.json",
  "memories.json",
] as const;
/**
 * 複合戦術演習の固定編成（R-CEX-01）。固定編成を持たないCatalogも読み込めるよう任意とし、
 * manifestに記載がなければ0件として扱う。
 */
export const ENCOUNTERS_FILE_NAME = "encounters.json";

export type RequiredCatalogFileName = (typeof CATALOG_FILE_NAMES)[number];
export type CatalogFileName = RequiredCatalogFileName | typeof ENCOUNTERS_FILE_NAME;

/** 定義ファイルごとの値（manifestのhash、読み込んだ内容）。任意ファイルはキー自体が無いことがある。 */
export type CatalogFileTable = Readonly<Record<RequiredCatalogFileName, string>> & {
  readonly [ENCOUNTERS_FILE_NAME]?: string;
};

export const CURRENT_CATALOG_SCHEMA_VERSION = 3;

export interface CatalogManifest {
  readonly schemaVersion: number;
  readonly catalogRevision: string;
  readonly files: CatalogFileTable;
}

const manifestSchema = {
  $id: "https://muvluvgg.local/catalog/manifest.json",
  type: "object",
  additionalProperties: false,
  required: ["schemaVersion", "catalogRevision", "files"],
  properties: {
    schemaVersion: { type: "integer" },
    catalogRevision: { type: "string", minLength: 1 },
    files: {
      type: "object",
      additionalProperties: false,
      required: [...CATALOG_FILE_NAMES],
      properties: Object.fromEntries(
        [...CATALOG_FILE_NAMES, ENCOUNTERS_FILE_NAME].map((name) => [
          name,
          { type: "string", pattern: "^sha256:[0-9a-f]{64}$" },
        ]),
      ),
    },
  },
} as const;

const ajv = new Ajv({ allErrors: true, strict: false });
const validateManifestDto = ajv.compile(manifestSchema);

export class CatalogManifestValidationError extends Error {
  readonly errors: readonly ErrorObject[];

  constructor(errors: readonly ErrorObject[]) {
    super(`manifest.json: failed JSON Schema shape validation (${errors.length} error(s))`);
    this.name = "CatalogManifestValidationError";
    this.errors = errors;
  }
}

export class UnsupportedCatalogSchemaVersionError extends Error {
  readonly schemaVersion: number;

  constructor(schemaVersion: number) {
    super(
      `unsupported Catalog schemaVersion ${schemaVersion}; expected ${CURRENT_CATALOG_SCHEMA_VERSION}`,
    );
    this.name = "UnsupportedCatalogSchemaVersionError";
    this.schemaVersion = schemaVersion;
  }
}

export function parseCatalogManifest(dto: unknown): CatalogManifest {
  if (!validateManifestDto(dto)) {
    throw new CatalogManifestValidationError(validateManifestDto.errors ?? []);
  }
  const manifest = dto as CatalogManifest;
  if (manifest.schemaVersion !== CURRENT_CATALOG_SCHEMA_VERSION) {
    throw new UnsupportedCatalogSchemaVersionError(manifest.schemaVersion);
  }
  return manifest;
}

/** このCatalogに含まれる定義ファイル。任意ファイルはmanifestに記載されたときだけ含む。 */
export function catalogFileNamesOf(manifest: CatalogManifest): readonly CatalogFileName[] {
  return manifest.files[ENCOUNTERS_FILE_NAME] === undefined
    ? CATALOG_FILE_NAMES
    : [...CATALOG_FILE_NAMES, ENCOUNTERS_FILE_NAME];
}

export function sha256Hex(content: string): string {
  return `sha256:${createHash("sha256").update(content, "utf8").digest("hex")}`;
}

export interface CatalogFileHashMismatch {
  readonly file: CatalogFileName;
  readonly expected: string;
  readonly actual: string;
}

export class CatalogFileHashMismatchError extends Error {
  readonly mismatches: readonly CatalogFileHashMismatch[];

  constructor(mismatches: readonly CatalogFileHashMismatch[]) {
    super(
      `Catalog file hash mismatch: ` +
        mismatches.map((m) => `${m.file} expected ${m.expected}, got ${m.actual}`).join("; "),
    );
    this.name = "CatalogFileHashMismatchError";
    this.mismatches = mismatches;
  }
}

export function verifyCatalogFileHashes(
  manifest: CatalogManifest,
  fileContents: CatalogFileTable,
): void {
  const mismatches: CatalogFileHashMismatch[] = [];
  for (const file of catalogFileNamesOf(manifest)) {
    const expected = manifest.files[file] ?? "";
    const actual = sha256Hex(fileContents[file] ?? "");
    if (expected !== actual) {
      mismatches.push({ file, expected, actual });
    }
  }
  if (mismatches.length > 0) {
    throw new CatalogFileHashMismatchError(mismatches);
  }
}
