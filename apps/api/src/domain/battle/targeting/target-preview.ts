import type { TargetBindingId, UnitDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { TargetBindingDefinition } from "../../catalog/definitions/effect-sequence.js";
import type { TargetSelectorDefinition } from "../../catalog/definitions/target-selector-definition.js";
import type { UnitDefinition } from "../../catalog/definitions/unit-definition.js";
import type { EffectInstanceId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { Side } from "../../shared/side.js";
import type { BattleUnit } from "../model/battle-unit.js";
import {
  availableAttractionOf,
  INACTIVE_ATTRACTION,
  UNDECIDED_ATTRACTION,
  type AttractionState,
} from "./attraction.js";
import {
  matchesRelativeSideOf,
  previewTargetOutcomes,
  targetDependencyKey,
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

/** 先行する対象指定が消費する予定のステルスと、スキル使用での誘引の成否。 */
interface PlannedRedirects {
  readonly consumed: ReadonlySet<EffectInstanceId>;
  readonly attraction: AttractionState;
}

/** 抽選の結果ごとに分かれる、先行する対象指定の選択と消費の予定。 */
interface PreviewBranch extends PlannedRedirects {
  readonly selections: ReadonlyMap<TargetBindingId, readonly BattleUnit[]>;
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
 * 先行する結果を1通りずつ区別して調べる数の上限。抽選した対象を後続が参照すると、あり得る結果は
 * 抽選の数だけ掛け合わされ、束縛数に上限が無い定義では時間もメモリも際限なく増える。
 */
const MAX_JOINT_OUTCOMES = 2048;

/** 抽選どうしの組み合わせを保たずに調べ直すときの、対象指定1件あたりの上限。 */
const MAX_INDEPENDENT_OUTCOMES = 32768;

function bindingReferencesOf(selector: unknown): ReadonlySet<TargetBindingId> {
  const references = new Set<TargetBindingId>();
  collectBindingReferenceIds(selector, references);
  return references;
}

/**
 * 先行する指定のあり得る結果を、指定どうしの組み合わせを保たずに表したもの。実際にあり得る
 * 組み合わせを必ず含むため、ここから求めた対象数の下限と上限は本確定でも必ず守られる。
 */
interface IndependentState {
  /** 指定ごとのあり得る選択。無い指定は、何が選ばれるか分からない。 */
  readonly variants: ReadonlyMap<TargetBindingId, readonly (readonly BattleUnit[])[]>;
  /**
   * あり得る誘引の成否ごとの、どの結果でも消費済みのステルスと、どれかの結果で消費済みの
   * ステルス。ステルスで選択が左右されるのは先頭の候補に未消費のステルスが残るかどうかだけ
   * なので、間のどの消費状態でも、結果はこの2つのどちらかと同じになる。
   */
  readonly redirects: readonly PlannedRedirects[];
}

/** 後続の指定が参照するのは選択の先頭（範囲の基準）と集合（除外）だけである。 */
function distinctSelections(
  selections: Iterable<readonly BattleUnit[]>,
): readonly (readonly BattleUnit[])[] {
  const distinct = new Map<string, readonly BattleUnit[]>();
  for (const units of selections) {
    const ids = units.map((unit) => unit.battleUnitId);
    distinct.set(JSON.stringify([ids[0], [...ids].sort()]), units);
  }
  return [...distinct.values()];
}

function consumptionBounds(
  sets: readonly ReadonlySet<EffectInstanceId>[],
): readonly ReadonlySet<EffectInstanceId>[] {
  const possible = new Set(sets.flatMap((set) => [...set]));
  const certain = new Set([...possible].filter((id) => sets.every((set) => set.has(id))));
  return certain.size === possible.size ? [certain] : [certain, possible];
}

function redirectBounds(plans: readonly PlannedRedirects[]): readonly PlannedRedirects[] {
  const attractions = new Map(
    plans.map(({ attraction }) => [JSON.stringify(attraction), attraction]),
  );
  return consumptionBounds(plans.map(({ consumed }) => consumed)).flatMap((consumed) =>
    [...attractions.values()].map((attraction) => ({ consumed, attraction })),
  );
}

function separateBranches(branches: readonly PreviewBranch[]): IndependentState {
  return {
    variants: new Map(
      [...branches[0]!.selections.keys()].map((id) => [
        id,
        distinctSelections(branches.map(({ selections }) => selections.get(id)!)),
      ]),
    ),
    redirects: redirectBounds(branches),
  };
}

/**
 * R-ATM-02 #1「予備選出」: `targetBindings`を定義順に、本確定と同じ優先順位で仮に選ぶ。
 * 乱数もステルスも誘引も実際には消費しない。
 *
 * - ステルスの消費予定と誘引の成否は後続の指定へ反映する。`conditionOnly`（条件だけが参照する
 *   束縛）は消費しないため予定に加えない。
 * - 抽選は結果を仮定せず、あり得る結果ごとに分けて後続を求める。どの結果でも同じ対象を同じ順で
 *   選ぶ指定だけを`PREVIEW`とする。後続の指定から見て同じになる結果は1つにまとめる。
 * - 結果の数が上限を超えたら、抽選どうしの組み合わせを保たない広めの結果へ置き換える。対象数は
 *   実際より広い範囲になり得るが、下限は必ず保証でき、確定していない対象を`PREVIEW`にはしない。
 */
export function previewTargetBindings(
  bindings: readonly TargetBindingDefinition[],
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition> | undefined,
  conditionOnly: ReadonlySet<TargetBindingId>,
  attraction: AttractionState = UNDECIDED_ATTRACTION,
): ReadonlyMap<TargetBindingId, TargetPreview> {
  const previews = new Map<TargetBindingId, TargetPreview>();
  let joint: readonly PreviewBranch[] | undefined = [
    { selections: new Map(), consumed: new Set(), attraction },
  ];
  let independent: IndependentState = {
    variants: new Map(),
    redirects: [{ consumed: new Set(), attraction }],
  };

  const dependencyKey = (
    selectors: readonly TargetSelectorDefinition[],
    selections: PreviewBranch["selections"],
  ) =>
    JSON.stringify(
      selectors.map((selector) =>
        targetDependencyKey(selector, source, allUnits, selections, unitDefinitions),
      ),
    );

  /** `selector`が参照する指定のあり得る選択の組み合わせ。結果が同じになる組は1つにまとめる。 */
  const combineVariants = (
    selector: TargetSelectorDefinition,
  ): readonly PreviewBranch["selections"][] | undefined => {
    let combined: readonly PreviewBranch["selections"][] = [new Map()];
    for (const id of bindingReferencesOf(selector)) {
      const known = independent.variants.get(id);
      if (known === undefined) {
        return undefined;
      }
      // この指定から見て同じになる選択を先に除き、掛け合わせる数を減らす。
      const variants = [
        ...new Map(
          known.map((units) => [dependencyKey([selector], new Map([[id, units]])), units] as const),
        ).values(),
      ];
      if (combined.length * variants.length > MAX_INDEPENDENT_OUTCOMES) {
        return undefined;
      }
      const next = new Map<string, PreviewBranch["selections"]>();
      for (const selections of combined) {
        for (const units of variants) {
          const extended = new Map([...selections, [id, units] as const]);
          next.set(dependencyKey([selector], extended), extended);
        }
      }
      combined = [...next.values()];
    }
    return combined;
  };

  bindings.forEach(({ targetBindingId, selector, evaluation }, index) => {
    if (evaluation === "ON_FIRST_REFERENCE") {
      previews.set(targetBindingId, previewUnknown(selectableUnits(selector, source, allUnits)));
      return;
    }
    // 遅れて評価する指定の結果は先行する選択によらず未確定のため、何を参照するかは問わない。
    const laterSelectors = bindings
      .slice(index + 1)
      .filter((binding) => binding.evaluation !== "ON_FIRST_REFERENCE")
      .map((binding) => binding.selector)
      .filter((later) => bindingReferencesOf(later).size > 0);
    const referencedLater = bindingReferencesOf(laterSelectors);
    const plansConsumption = !conditionOnly.has(targetBindingId);

    /** 全分岐での結果を順に渡す。`limit`を超えたら途中で打ち切り、`undefined`を返す。 */
    const examine = (
      branches: readonly PreviewBranch[],
      limit: number,
      visit: (outcome: TargetOutcome, branch: PreviewBranch) => void,
    ): TargetPreview | undefined => {
      const accumulator = new PreviewAccumulator();
      let examined = 0;
      for (const branch of branches) {
        const outcomes = previewTargetOutcomes(
          selector,
          source,
          allUnits,
          branch.selections,
          unitDefinitions,
          branch.consumed,
          branch.attraction,
        );
        for (const outcome of outcomes) {
          examined += 1;
          if (examined > limit) {
            return undefined;
          }
          accumulator.add(outcome);
          const { stealthConsumption } = outcome;
          visit(outcome, {
            selections: branch.selections,
            consumed:
              stealthConsumption === undefined || !plansConsumption
                ? branch.consumed
                : new Set([...branch.consumed, stealthConsumption.effectInstanceId]),
            attraction: plansConsumption ? outcome.attraction : branch.attraction,
          });
        }
      }
      return accumulator.preview();
    };

    if (joint !== undefined) {
      const next = new Map<string, PreviewBranch>();
      const preview = examine(
        joint,
        MAX_JOINT_OUTCOMES,
        ({ selected }, { selections, ...redirects }) => {
          const following = new Map(
            [...selections, [targetBindingId, selected] as const].filter(([id]) =>
              referencedLater.has(id),
            ),
          );
          next.set(
            JSON.stringify([
              dependencyKey(laterSelectors, following),
              [...redirects.consumed].sort(),
              redirects.attraction,
            ]),
            { selections: following, ...redirects },
          );
        },
      );
      if (preview !== undefined) {
        previews.set(targetBindingId, preview);
        joint = [...next.values()];
        return;
      }
      independent = separateBranches(joint);
      joint = undefined;
    }

    const combined = combineVariants(selector);
    const selected: (readonly BattleUnit[])[] = [];
    const redirects: PlannedRedirects[] = [];
    const preview =
      combined === undefined
        ? undefined
        : examine(
            combined.flatMap((selections) =>
              independent.redirects.map((planned) => ({ selections, ...planned })),
            ),
            MAX_INDEPENDENT_OUTCOMES,
            (outcome, branch) => {
              selected.push(outcome.selected);
              redirects.push(branch);
            },
          );
    if (preview !== undefined) {
      previews.set(targetBindingId, preview);
      independent = {
        variants: referencedLater.has(targetBindingId)
          ? new Map([...independent.variants, [targetBindingId, distinctSelections(selected)]])
          : independent.variants,
        redirects: redirectBounds(redirects),
      };
      return;
    }

    const selectable = selectableUnits(selector, source, allUnits);
    previews.set(targetBindingId, previewUnknown(selectable));
    const stealthIds = selectable.flatMap((unit) =>
      unit.appliedEffects
        .filter((effect) => effect.statusKind === "STEALTH")
        .map((effect) => effect.effectInstanceId),
    );
    const possibleAttractions: readonly AttractionState[] = selectable.flatMap((unit) => {
      const effect = unit.side === source.side ? undefined : availableAttractionOf(unit);
      return effect === undefined
        ? []
        : [
            INACTIVE_ATTRACTION,
            {
              kind: "ATTRACTED" as const,
              battleUnitId: unit.battleUnitId,
              effectInstanceId: effect.effectInstanceId,
            },
          ];
    });
    independent = {
      ...independent,
      redirects: redirectBounds([
        ...independent.redirects,
        ...(plansConsumption
          ? independent.redirects.flatMap((planned) =>
              [
                planned.attraction,
                ...(planned.attraction.kind === "UNDECIDED" ? possibleAttractions : []),
              ].map((next) => ({
                consumed: new Set([...planned.consumed, ...stealthIds]),
                attraction: next,
              })),
            )
          : []),
      ]),
    };
  });
  return previews;
}
