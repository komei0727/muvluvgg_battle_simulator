import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { EventRecorder } from "../../domain/battle/events/event-recorder.js";
import {
  findEventDefinition,
  type EventTargetCount,
} from "../../domain/catalog/definitions/catalog-event-types.js";
import { loadCatalogFromDirectory } from "../../infrastructure/catalog/runtime/catalog-file-loader.js";
import {
  BATTLE_EVENT_AUDIT_MODES,
  drawBattleEventAuditInput,
  loadBattleEventAuditPool,
  runBattleEventAuditInput,
} from "../../testing/audit/battle-event-audit.js";

const CATALOG_DIR = join(import.meta.dirname, "../../../catalog");
const TRIALS_PER_MODE = 4;
const AUDIT_TIMEOUT_MS = 120_000;

interface RecordedShape {
  readonly eventType: string;
  readonly sourceUnitId?: unknown;
  readonly sourceSide?: unknown;
  readonly targetUnitIds?: readonly unknown[];
  readonly skillUseId?: unknown;
  readonly payload: Readonly<Record<string, unknown>>;
}

function targetCountFits(count: number | undefined, allowed: readonly EventTargetCount[]): boolean {
  return allowed.some((kind) =>
    kind === "NONE" ? count === undefined : kind === "ONE" ? count === 1 : count !== undefined,
  );
}

/** 1件の記録が、イベント定義表の発生元・対象数・スキル使用・必須payloadと食い違う点。 */
function deviationsOf(event: RecordedShape): readonly string[] {
  const definition = findEventDefinition(event.eventType);
  if (definition === undefined) {
    return [`${event.eventType}: 未定義`];
  }
  const source =
    event.sourceUnitId !== undefined ? "UNIT" : event.sourceSide !== undefined ? "SIDE" : "SYSTEM";
  const hasSkillUse = event.skillUseId !== undefined;
  const skillUseFits =
    definition.skillUse === "SOMETIMES" || hasSkillUse === (definition.skillUse !== "NONE");
  return [
    ...(definition.source.includes(source) ? [] : [`${event.eventType}: 発生元${source}`]),
    ...(targetCountFits(event.targetUnitIds?.length, definition.targets)
      ? []
      : [`${event.eventType}: 対象${event.targetUnitIds?.length ?? "なし"}`]),
    ...(skillUseFits ? [] : [`${event.eventType}: skillUseId ${hasSkillUse ? "あり" : "なし"}`]),
    ...Object.entries(definition.payload ?? {})
      .filter(([name, field]) => field.optional !== true && event.payload[name] === undefined)
      .map(([name]) => `${event.eventType}: payload.${name}なし`),
  ];
}

/** 配布カタログの全ファイルから、`key`という名前の配列に並ぶ定義を数える。 */
function countEntries(count: (node: Readonly<Record<string, unknown>>) => number): number {
  const visit = (value: unknown): number => {
    if (Array.isArray(value)) {
      return value.reduce<number>((sum, entry) => sum + visit(entry), 0);
    }
    if (typeof value !== "object" || value === null) {
      return 0;
    }
    const node = value as Readonly<Record<string, unknown>>;
    return count(node) + Object.values(node).reduce<number>((sum, entry) => sum + visit(entry), 0);
  };
  return readdirSync(CATALOG_DIR, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".json"))
    .reduce(
      (sum, file) => sum + visit(JSON.parse(readFileSync(join(CATALOG_DIR, file), "utf8"))),
      0,
    );
}

const lengthOf = (value: unknown): number => (Array.isArray(value) ? value.length : 0);

describe("発動契機の定義と実際の記録の照合 (R-PS-01)", () => {
  let catalog: ReturnType<typeof loadCatalogFromDirectory>;
  beforeAll(() => {
    // 読込自体が全条件の検査を兼ね、1件でも違反があれば例外になる。
    catalog = loadCatalogFromDirectory(CATALOG_DIR);
  }, AUDIT_TIMEOUT_MS);
  afterEach(() => vi.restoreAllMocks());

  it("UT-CAT-TRGC-050: 本番カタログの全契機が読込検査を通る", () => {
    expect(catalog).toBeDefined();
    // 走査が空振りして「違反なし」になっていないことを、基準時点の件数以上で確かめる。
    expect(countEntries((node) => lengthOf(node["triggers"]))).toBeGreaterThanOrEqual(236);
    expect(countEntries((node) => lengthOf(node["triggeredEffects"]))).toBeGreaterThanOrEqual(107);
    expect(countEntries((node) => lengthOf(node["counterUpdates"]))).toBeGreaterThanOrEqual(61);
  });

  it(
    "UT-CAT-TRGC-051: 戦闘が記録するイベントは、定義表の発生元・対象数・スキル使用・必須情報に従う",
    () => {
      const deviations = new Set<string>();
      const seen = new Set<string>();
      // eslint-disable-next-line @typescript-eslint/unbound-method -- 記録後に`call`で元の受け手へ渡す
      const record = EventRecorder.prototype.record;
      vi.spyOn(EventRecorder.prototype, "record").mockImplementation(function (
        this: EventRecorder,
        event,
      ) {
        seen.add(event.eventType);
        deviationsOf(event).forEach((deviation) => deviations.add(deviation));
        return record.call(this, event);
      });
      const pool = loadBattleEventAuditPool();
      for (const mode of BATTLE_EVENT_AUDIT_MODES) {
        for (let trial = 0; trial < TRIALS_PER_MODE; trial += 1) {
          runBattleEventAuditInput(
            catalog,
            drawBattleEventAuditInput(mode, trial, pool),
            "DETAILED",
          );
        }
      }
      expect([...deviations]).toEqual([]);
      expect(seen.size).toBeGreaterThan(60);
    },
    AUDIT_TIMEOUT_MS,
  );
});
