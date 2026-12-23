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

/** 対象数の範囲を、結果を保持せずに1件ずつ広げる。 */
class CountAccumulator {
  private minimum = Number.POSITIVE_INFINITY;
  private maximum = 0;

  private readonly side: Side;

  constructor(side: Side) {
    this.side = side;
  }

  add(units: readonly BattleUnit[]): void {
    const count = units.filter((unit) => unit.side === this.side).length;
    this.minimum = Math.min(this.minimum, count);
    this.maximum = Math.max(this.maximum, count);
  }

  range(): TargetCountRange {
    return { minimum: this.minimum, maximum: this.maximum };
  }
}

/** 対象指定1件のあり得る結果を、保持せずに`TargetPreview`へまとめる。 */
class PreviewAccumulator {
  private readonly allies = new CountAccumulator("ALLY");
  private readonly enemies = new CountAccumulator("ENEMY");
  private first: readonly BattleUnit[] | undefined;
  private certain = true;

  add({ drawn, selected }: Pick<TargetOutcome, "drawn" | "selected">): void {
    this.first ??= selected;
    this.certain &&= !drawn && sameOrder(selected, this.first);
    this.allies.add(selected);
    this.enemies.add(selected);
  }

  preview(): TargetPreview {
    if (this.certain && this.first !== undefined) {
      return { status: "PREVIEW", targetUnitIds: this.first.map((unit) => unit.battleUnitId) };
    }
    return {
      status: "UNDETERMINED",
      allyCount: this.allies.range(),
      enemyCount: this.enemies.range(),
    };
  }
}

/** selector（代替の指定を含む）の陣営指定だけで絞った、対象になり得る全員。 */
function selectableUnits(
  selector: TargetSelectorDefinition,
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
): readonly BattleUnit[] {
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
  return [...selectable];
}

/** 選択の根拠になる盤面か先行する選択が分からない指定。0体から`selectable`全員までがあり得る。 */
function previewUnknown(selectable: readonly BattleUnit[]): TargetPreview {
  const accumulator = new PreviewAccumulator();
  accumulator.add({ drawn: true, selected: [] });
  accumulator.add({ drawn: true, selected: selectable });
  return accumulator.preview();
}

/**
 * 1つの対象指定で個別に調べる結果の数の上限。抽選した対象を後続が参照すると、あり得る結果は
 * 抽選の数だけ掛け合わされ、束縛数に上限が無い定義では時間もメモリも際限なく増える。
 */
const MAX_EXAMINED_OUTCOMES = 512;

function bindingReferencesOf(selector: TargetSelectorDefinition): ReadonlySet<TargetBindingId> {
  const references = new Set<TargetBindingId>();
  collectBindingReferenceIds(selector, references);
  return references;
}

/**
 * 先行する指定のあり得る結果。上限以内なら1通りずつ持つ（`merged: false`）。
 *
 * まとめた後（`merged: true`）は、選択ごとに、どの結果でも消費済みのステルスだけを持つ分岐と、
 * どれかの結果で消費済みのステルスを全て持つ分岐の2つで代表する。選択が左右されるのは先頭の候補に
 * 未消費のステルスが残るかどうかだけなので、間のどの消費状態でも結果はこの2つのどちらかになる。
 */
interface PreviewState {
  readonly branches: readonly PreviewBranch[];
  readonly merged: boolean;
  /** まとめたことで、どの対象になるかを持たなくなった指定。 */
  readonly unknown: ReadonlySet<TargetBindingId>;
}

/** 選択を残したまま、消費状態を「確実に消費済み」と「消費済みの可能性がある」の両端で代表する。 */
function boundConsumption(branches: readonly PreviewBranch[]): readonly PreviewBranch[] {
  const certain = [...branches[0]!.consumed].filter((id) =>
    branches.every(({ consumed }) => consumed.has(id)),
  );
  const possible = branches.flatMap(({ consumed }) => [...consumed]);
  const bounded = new Map<string, PreviewBranch>();
  for (const { selections } of branches) {
    for (const consumed of [new Set(certain), new Set(possible)]) {
      const branch = { selections, consumed };
      bounded.set(branchKey(branch), branch);
    }
  }
  return [...bounded.values()];
}

/** どの分岐でも同じ選択だけを残し、分岐を高々2つにする。 */
function mergeBranches({ branches, unknown }: PreviewState): PreviewState {
  const [first, ...rest] = branches;
  const common = new Map<TargetBindingId, readonly BattleUnit[]>();
  const lost = new Set(unknown);
  for (const [id, units] of first!.selections) {
    if (rest.every(({ selections }) => sameOrder(selections.get(id)!, units))) {
      common.set(id, units);
    } else {
      lost.add(id);
    }
  }
  return {
    branches: boundConsumption(branches.map(({ consumed }) => ({ selections: common, consumed }))),
    merged: true,
    unknown: lost,
  };
}

/**
 * R-ATM-02 #1「予備選出」: `targetBindings`を定義順に、本確定と同じ優先順位で仮に選ぶ。
 * 乱数もステルスも実際には消費しない。
 *
 * - ステルスの消費予定は後続の指定へ反映する。`stealthExempt`（条件だけが参照する束縛）は
 *   消費しないため予定に加えない。
 * - 抽選は結果を仮定せず、あり得る結果ごとに分けて後続を求める。どの結果でも同じ対象を同じ順で
 *   選ぶ指定だけを`PREVIEW`とする。
 * - 結果の数が上限を超えたら先行する結果をまとめる。まとめて分からなくなった選択を参照する指定は、
 *   対象数を広めの範囲で表した`UNDETERMINED`とし、確定していない対象を`PREVIEW`にはしない。
 */
export function previewTargetBindings(
  bindings: readonly TargetBindingDefinition[],
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition> | undefined,
  stealthExempt: ReadonlySet<TargetBindingId>,
): ReadonlyMap<TargetBindingId, TargetPreview> {
  const previews = new Map<TargetBindingId, TargetPreview>();
  let state: PreviewState = {
    branches: [{ selections: new Map(), consumed: new Set() }],
    merged: false,
    unknown: new Set(),
  };

  bindings.forEach(({ targetBindingId, selector, evaluation }, index) => {
    if (evaluation === "ON_FIRST_REFERENCE") {
      previews.set(targetBindingId, previewUnknown(selectableUnits(selector, source, allUnits)));
      return;
    }
    const references = bindingReferencesOf(selector);
    // 後続が参照しない選択まで持ち越すと、抽選の結果の数だけ分岐が残ってしまう。
    const referencedLater = new Set<TargetBindingId>();
    collectBindingReferenceIds(
      bindings.slice(index + 1).map((binding) => binding.selector),
      referencedLater,
    );
    const plansConsumption = !stealthExempt.has(targetBindingId);

    /** 全分岐での結果を求める。`limit`を超えたら途中で打ち切り、`undefined`を返す。 */
    const examine = (branches: readonly PreviewBranch[], limit: number) => {
      const accumulator = new PreviewAccumulator();
      const next = new Map<string, PreviewBranch>();
      let examined = 0;
      for (const branch of branches) {
        for (const outcome of previewTargetOutcomes(
          selector,
          source,
          allUnits,
          branch.selections,
          unitDefinitions,
          branch.consumed,
        )) {
          examined += 1;
          if (examined > limit) {
            return undefined;
          }
          accumulator.add(outcome);
          const { selected, stealthConsumption } = outcome;
          const following: PreviewBranch = {
            selections: new Map(
              [...branch.selections, [targetBindingId, selected] as const].filter(([id]) =>
                referencedLater.has(id),
              ),
            ),
            consumed:
              stealthConsumption === undefined || !plansConsumption
                ? branch.consumed
                : new Set([...branch.consumed, stealthConsumption.effectInstanceId]),
          };
          next.set(branchKey(following), following);
        }
      }
      return { preview: accumulator.preview(), branches: [...next.values()], examined };
    };

    const referencesUnknown = () => [...references].some((id) => state.unknown.has(id));
    let result = referencesUnknown() ? undefined : examine(state.branches, MAX_EXAMINED_OUTCOMES);
    if (result === undefined) {
      state = mergeBranches(state);
      // まとめた分岐は高々2つなので、1回の抽選で選び得る組み合わせの分しか調べない。
      result = referencesUnknown() ? undefined : examine(state.branches, Number.POSITIVE_INFINITY);
    }
    if (result === undefined) {
      const selectable = selectableUnits(selector, source, allUnits);
      previews.set(targetBindingId, previewUnknown(selectable));
      const stealthIds = plansConsumption
        ? selectable.flatMap((unit) =>
            unit.appliedEffects
              .filter((effect) => effect.statusKind === "STEALTH")
              .map((effect) => effect.effectInstanceId),
          )
        : [];
      state = {
        branches: boundConsumption([
          ...state.branches,
          ...state.branches.map(({ selections, consumed }) => ({
            selections,
            consumed: new Set([...consumed, ...stealthIds]),
          })),
        ]),
        merged: true,
        unknown: new Set([...state.unknown, targetBindingId]),
      };
      return;
    }
    previews.set(targetBindingId, result.preview);
    state = {
      ...state,
      branches: state.merged ? boundConsumption(result.branches) : result.branches,
    };
    if (result.examined > MAX_EXAMINED_OUTCOMES) {
      state = mergeBranches(state);
    }
  });
  return previews;
}
