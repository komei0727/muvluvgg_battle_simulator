import type { EffectSequence } from "../../catalog/definitions/effect-sequence.js";
import type { UnitDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { TargetReference } from "../../catalog/definitions/references.js";
import type { TargetSelectorDefinition } from "../../catalog/definitions/target-selector-definition.js";
import type { UnitDefinition } from "../../catalog/definitions/unit-definition.js";
import type { BattleUnitId } from "../../shared/ids.js";
import { isDefeated, type BattleUnit } from "../model/battle-unit.js";
import { decideAttraction, type AttractionState } from "../targeting/attraction.js";
import {
  isMemoryResolutionSource,
  probeTargetSelection,
  type ResolutionSource,
  type TriggerContext,
} from "../targeting/target-selection-policy.js";
import { triggerPrimaryTargetId } from "../targeting/trigger-primary-target.js";
import { collectStepTargets } from "./step-targets.js";

type TriggerRole = "SOURCE" | "TARGET" | "PRIMARY_TARGET";

const ROLE_BY_KIND: Readonly<Partial<Record<TargetReference["kind"], TriggerRole>>> = {
  TRIGGER_SOURCE: "SOURCE",
  TRIGGER_TARGET: "TARGET",
  TRIGGER_TARGET_SINGLE: "TARGET",
  TRIGGER_PRIMARY_TARGET: "PRIMARY_TARGET",
};

const ALL_OPPONENTS: TargetSelectorDefinition = {
  kind: "SELECT",
  side: "ENEMY",
  count: "ALL",
  filters: [],
  order: ["DEFAULT"],
  includeDefeated: false,
};

/** 契機の相手を対象（または範囲の基準）にする参照の役割。条件・計算式だけの参照は数えない。 */
function targetedRoles(sequence: EffectSequence): ReadonlySet<TriggerRole> {
  const kinds: (string | undefined)[] = sequence.targetBindings.flatMap(({ selector }) => [
    selector.kind,
    selector.base?.kind,
  ]);
  kinds.push(...sequence.steps.flatMap(collectStepTargets).map(({ kind }) => kind));
  return new Set(kinds.flatMap((kind) => ROLE_BY_KIND[kind as TargetReference["kind"]] ?? []));
}

function idsOf(
  role: TriggerRole,
  context: TriggerContext,
  source: ResolutionSource,
  findUnit: (id: BattleUnitId) => BattleUnit | undefined,
): readonly BattleUnitId[] {
  switch (role) {
    case "SOURCE":
      return context.triggerSourceUnitId === undefined ? [] : [context.triggerSourceUnitId];
    case "TARGET":
      return context.triggerTargetUnitIds ?? [];
    case "PRIMARY_TARGET": {
      const id = triggerPrimaryTargetId(
        context.triggerProcessedTargetUnitIds,
        source.side,
        findUnit,
      );
      return id === undefined ? [] : [id];
    }
  }
}

function withIds(
  role: TriggerRole,
  context: TriggerContext,
  ids: readonly BattleUnitId[],
): TriggerContext {
  switch (role) {
    case "SOURCE":
      return { ...context, triggerSourceUnitId: ids[0]! };
    case "TARGET":
      return { ...context, triggerTargetUnitIds: ids };
    case "PRIMARY_TARGET":
      return { ...context, triggerProcessedTargetUnitIds: ids };
  }
}

export interface AttractedTriggerTargets {
  readonly triggerContext: TriggerContext | undefined;
  readonly attraction: AttractionState;
  /** 所持者へ読み替えた、契機の本来の相手。並べ替えただけなら含まない。 */
  readonly replacedUnitIds: ReadonlySet<BattleUnitId>;
}

/**
 * R-TGT-14: 契機の相手（攻撃してきた敵・味方が攻撃した敵など）を直接対象にするスキルを、誘引の
 * 所持者へ向け直す。契機が対象を決めていて候補の優先順が無いため、契機の文脈に入っている相手
 * そのものを所持者へ読み替える。これにより攻撃の起点・範囲の基準・対象の状態を見る条件も、
 * 同じ所持者を指す。
 *
 * 所持者は、すべての指定の絞り込み条件に合う相手から選ぶ。契機の相手が倒れている、または
 * 条件に合わない指定は対象不在であり、所持者へは移さない。
 */
export function attractTriggerTargets(
  sequence: EffectSequence,
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  triggerContext: TriggerContext | undefined,
  unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition> | undefined,
  initial: AttractionState,
): AttractedTriggerTargets {
  const replacedUnitIds = new Set<BattleUnitId>();
  if (
    triggerContext === undefined ||
    initial.kind === "INACTIVE" ||
    isMemoryResolutionSource(source)
  ) {
    return { triggerContext, attraction: initial, replacedUnitIds };
  }
  const findUnit = (id: BattleUnitId) => allUnits.find((unit) => unit.battleUnitId === id);
  let context = triggerContext;
  let attraction: AttractionState = initial;
  for (const role of targetedRoles(sequence)) {
    const ids = idsOf(role, context, source, findUnit);
    const targets = ids
      .map(findUnit)
      .filter((unit): unit is BattleUnit => unit !== undefined && !isDefeated(unit));
    const filtered = sequence.targetBindings
      .map(({ selector }) => selector)
      .filter(
        ({ kind, filters, side }) =>
          ROLE_BY_KIND[kind as TargetReference["kind"]] === role &&
          (filters.length > 0 || side !== undefined),
      );
    const isEligible = ({ battleUnitId }: BattleUnit) =>
      filtered.every((selector) =>
        probeTargetSelection(
          selector,
          source,
          allUnits,
          undefined,
          withIds(role, context, [battleUnitId]),
          unitDefinitions,
        ).candidates.some((unit) => unit.battleUnitId === battleUnitId),
      );
    const eligibleTargets = targets.filter(isEligible);
    const [first] = eligibleTargets;
    if (first === undefined || first.side === source.side) {
      continue;
    }
    // 契機の相手の後に相手陣営の全員を既定順（R-TGT-02）で続け、優先順で最初の所持者を選ぶ。
    const opponents = probeTargetSelection(ALL_OPPONENTS, source, allUnits).candidates;
    const candidates = [
      ...eligibleTargets,
      ...opponents.filter((unit) => !targets.includes(unit) && isEligible(unit)),
    ];
    const decided = decideAttraction(candidates, source.side, attraction);
    if (decided.kind !== "ATTRACTED") {
      attraction = decided;
      continue;
    }
    const holderId = decided.battleUnitId;
    // 先の指定で引き付けた所持者が、この指定の条件に合うとは限らない。
    if (
      first.battleUnitId === holderId ||
      !candidates.some((unit) => unit.battleUnitId === holderId)
    ) {
      continue;
    }
    const isAlreadyTarget = targets.some((unit) => unit.battleUnitId === holderId);
    context = withIds(
      role,
      context,
      isAlreadyTarget
        ? [holderId, ...ids.filter((id) => id !== holderId)]
        : ids.map((id) => (id === first.battleUnitId ? holderId : id)),
    );
    attraction = decided;
    if (!isAlreadyTarget) {
      replacedUnitIds.add(first.battleUnitId);
    }
  }
  return { triggerContext: context, attraction, replacedUnitIds };
}
