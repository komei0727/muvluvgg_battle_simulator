import type { TargetBindingId, UnitDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { TargetBindingDefinition } from "../../catalog/definitions/effect-sequence.js";
import type { TargetSelectorDefinition } from "../../catalog/definitions/target-selector-definition.js";
import type { UnitDefinition } from "../../catalog/definitions/unit-definition.js";
import type { EffectInstanceId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { Side } from "../../shared/side.js";
import type { BattleUnit } from "../model/battle-unit.js";
import {
  matchesRelativeSideOf,
  previewTargetOutcomes,
  type ResolutionSource,
  type TargetOutcome,
} from "./target-selection-policy.js";

/** 対象になる異なるユニット数の範囲。確実に言えるのは`minimum`体までである。 */
export interface TargetCountRange {
  readonly minimum: number;
  readonly maximum: number;
}

/**
 * IDまたは順序が抽選・先行する抽選のステルス消費・遅れて評価する束縛で変わり得る対象。
 * 部分的なIDは持たず、陣営ごとの対象数だけを持つ（決定B57・B58）。
 */
export interface UndeterminedTargets {
  readonly allyCount: TargetCountRange;
  readonly enemyCount: TargetCountRange;
}

/** 副作用なしに求めた対象指定1件の結果。`PREVIEW`の空配列は対象0体の確定を表す。 */
export type TargetPreview =
  | { readonly status: "PREVIEW"; readonly targetUnitIds: readonly BattleUnitId[] }
  | ({ readonly status: "UNDETERMINED" } & UndeterminedTargets);

/** 予備選出での対象指定1件。`targetBindingId`が無ければ使用者自身（`SELF`）を表す。 */
export type PreviewedTargetSelection = TargetPreview & {
  readonly targetBindingId?: TargetBindingId;
};

/** 値の中の`TargetReference.kind: BINDING`を、構造を問わずすべて集める。 */
export function collectBindingReferenceIds(value: unknown, collected: Set<TargetBindingId>): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectBindingReferenceIds(item, collected);
    }
    return;
  }
  if (value === null || typeof value !== "object") {
    return;
  }
  const record = value as Record<string, unknown>;
  if (record["kind"] === "BINDING" && typeof record["targetBindingId"] === "string") {
    collected.add(record["targetBindingId"] as TargetBindingId);
  }
  for (const child of Object.values(record)) {
    collectBindingReferenceIds(child, collected);
  }
}

/** 抽選の結果ごとに分かれる、先行する対象指定の選択とステルスの消費予定。 */
interface PreviewBranch {
  readonly selections: ReadonlyMap<TargetBindingId, readonly BattleUnit[]>;
  readonly consumed: ReadonlySet<EffectInstanceId>;
}

function branchKey({ selections, consumed }: PreviewBranch): string {
  return JSON.stringify([
    [...selections].map(([id, units]) => [id, units.map((unit) => unit.battleUnitId)]),
    [...consumed].sort(),
  ]);
}

function sameOrder(a: readonly BattleUnit[], b: readonly BattleUnit[]): boolean {
  return a.length === b.length && a.every((unit, i) => unit.battleUnitId === b[i]!.battleUnitId);
}

function countRange(selections: readonly (readonly BattleUnit[])[], side: Side): TargetCountRange {
  const counts = selections.map((units) => units.filter((unit) => unit.side === side).length);
  return { minimum: Math.min(...counts), maximum: Math.max(...counts) };
}

function undetermined(selections: readonly (readonly BattleUnit[])[]): TargetPreview {
  return {
    status: "UNDETERMINED",
    allyCount: countRange(selections, "ALLY"),
    enemyCount: countRange(selections, "ENEMY"),
  };
}

function previewOf(outcomes: readonly TargetOutcome[]): TargetPreview {
  const [first] = outcomes;
  if (
    first !== undefined &&
    outcomes.every(({ drawn, selected }) => !drawn && sameOrder(selected, first.selected))
  ) {
    return { status: "PREVIEW", targetUnitIds: first.selected.map((unit) => unit.battleUnitId) };
  }
  return undetermined(outcomes.map(({ selected }) => selected));
}

/** 初回参照の盤面で選ぶ束縛。0体から、どれかのselectorが対象にできる全員までがあり得る。 */
function previewDeferred(
  selector: TargetSelectorDefinition,
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
): TargetPreview {
  const selectable = new Set<BattleUnit>();
  for (let current: TargetSelectorDefinition | undefined = selector; current !== undefined; ) {
    const { side, fallback }: TargetSelectorDefinition = current;
    for (const unit of allUnits) {
      if (side === undefined || matchesRelativeSideOf(unit, source.side, side)) {
        selectable.add(unit);
      }
    }
    current = fallback;
  }
  return undetermined([[], [...selectable]]);
}

/**
 * R-ATM-02 #1「予備選出」: `targetBindings`を定義順に、本確定と同じ優先順位で仮に選ぶ。
 * 乱数もステルスも実際には消費しない。
 *
 * - ステルスの消費予定は後続の指定へ反映する。`stealthExempt`（条件だけが参照する束縛）は
 *   消費しないため予定に加えない。
 * - 抽選は結果を仮定せず、あり得る結果ごとに分けて後続を求める。どの結果でも同じ対象を同じ順で
 *   選ぶ指定だけを`PREVIEW`とする。
 */
export function previewTargetBindings(
  bindings: readonly TargetBindingDefinition[],
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition> | undefined,
  stealthExempt: ReadonlySet<TargetBindingId>,
): ReadonlyMap<TargetBindingId, TargetPreview> {
  // 後続が参照しない選択まで持ち越すと、抽選の結果の数だけ分岐が残ってしまう。
  const referenced = new Set<TargetBindingId>();
  collectBindingReferenceIds(
    bindings.map((binding) => binding.selector),
    referenced,
  );
  const previews = new Map<TargetBindingId, TargetPreview>();
  let branches: readonly PreviewBranch[] = [{ selections: new Map(), consumed: new Set() }];
  for (const { targetBindingId, selector, evaluation } of bindings) {
    if (evaluation === "ON_FIRST_REFERENCE") {
      previews.set(targetBindingId, previewDeferred(selector, source, allUnits));
      continue;
    }
    const outcomes: TargetOutcome[] = [];
    const next = new Map<string, PreviewBranch>();
    for (const branch of branches) {
      for (const outcome of previewTargetOutcomes(
        selector,
        source,
        allUnits,
        branch.selections,
        unitDefinitions,
        branch.consumed,
      )) {
        outcomes.push(outcome);
        const { selected, stealthConsumption } = outcome;
        const following: PreviewBranch = {
          selections: referenced.has(targetBindingId)
            ? new Map([...branch.selections, [targetBindingId, selected]])
            : branch.selections,
          consumed:
            stealthConsumption === undefined || stealthExempt.has(targetBindingId)
              ? branch.consumed
              : new Set([...branch.consumed, stealthConsumption.effectInstanceId]),
        };
        next.set(branchKey(following), following);
      }
    }
    branches = [...next.values()];
    previews.set(targetBindingId, previewOf(outcomes));
  }
  return previews;
}
