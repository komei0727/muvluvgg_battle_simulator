import type { EffectSequence } from "../../catalog/definitions/effect-sequence.js";
import type { TargetBindingId } from "../../catalog/definitions/catalog-ids.js";
import type { TargetReference } from "../../catalog/definitions/references.js";
import type { TargetSelectorDefinition } from "../../catalog/definitions/target-selector-definition.js";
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

const roleOf = (kind: string | undefined): TriggerRole | undefined =>
  ROLE_BY_KIND[kind as TargetReference["kind"]];

const ALL_OPPONENTS: TargetSelectorDefinition = {
  kind: "SELECT",
  side: "ENEMY",
  count: "ALL",
  filters: [],
  order: ["DEFAULT"],
  includeDefeated: false,
};

function baseKindsOf(selector: TargetSelectorDefinition): readonly (string | undefined)[] {
  return [
    selector.base?.kind,
    ...(selector.fallback === undefined ? [] : baseKindsOf(selector.fallback)),
  ];
}

/**
 * 契機の相手を、絞り込まずにstepの対象または範囲の基準にする参照の役割。効果の対象を決めない
 * 参照（条件・計算式と、条件だけが使う指定`conditionOnly`）は数えない。
 */
function directRoles(
  sequence: EffectSequence,
  conditionOnly: ReadonlySet<TargetBindingId>,
): ReadonlySet<TriggerRole> {
  const kinds = [
    ...sequence.targetBindings
      .filter(({ targetBindingId }) => !conditionOnly.has(targetBindingId))
      .flatMap(({ selector }) => baseKindsOf(selector)),
    ...sequence.steps.flatMap(collectStepTargets).map(({ kind }) => kind),
  ];
  return new Set(kinds.flatMap((kind) => roleOf(kind) ?? []));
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

/** 契機の相手`replaced`を除き、所持者を先頭に置いた文脈。 */
function redirectContext(
  role: TriggerRole,
  context: TriggerContext,
  ids: readonly BattleUnitId[],
  holderId: BattleUnitId,
  replaced: BattleUnitId | undefined,
): TriggerContext {
  const next = [holderId, ...ids.filter((id) => id !== holderId && id !== replaced)];
  const beforeAttraction = context.beforeAttraction ?? context;
  switch (role) {
    case "SOURCE":
      return { ...context, beforeAttraction, triggerSourceUnitId: holderId };
    case "TARGET":
      return { ...context, beforeAttraction, triggerTargetUnitIds: next };
    case "PRIMARY_TARGET":
      return { ...context, beforeAttraction, triggerProcessedTargetUnitIds: next };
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
 * 同じ所持者を指す。倒れている相手を狙う指定は対象不在であり、所持者へは移さない。
 *
 * 契機の相手を候補にする対象指定（`kind: TRIGGER_TARGET`など）は、指定ごとの絞り込み条件と、
 * 先に決まった指定の対象に左右されるため、ここでは扱わず対象選択が1件ずつ判定する。
 */
export function attractTriggerTargets(
  sequence: EffectSequence,
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  triggerContext: TriggerContext | undefined,
  conditionOnly: ReadonlySet<TargetBindingId>,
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
  for (const role of directRoles(sequence, conditionOnly)) {
    const ids = idsOf(role, context, source, findUnit);
    const targets = ids
      .map(findUnit)
      .filter((unit): unit is BattleUnit => unit !== undefined && !isDefeated(unit));
    const [first] = targets;
    if (first === undefined || first.side === source.side) {
      continue;
    }
    // 契機の相手の後に相手陣営の全員を既定順（R-TGT-02）で続け、優先順で最初の所持者を選ぶ。
    const opponents = probeTargetSelection(ALL_OPPONENTS, source, allUnits).candidates;
    attraction = decideAttraction(
      [...targets, ...opponents.filter((unit) => !targets.includes(unit))],
      source.side,
      attraction,
    );
    if (attraction.kind !== "ATTRACTED" || attraction.battleUnitId === first.battleUnitId) {
      continue;
    }
    const holderId = attraction.battleUnitId;
    const isAlreadyTarget = targets.some((unit) => unit.battleUnitId === holderId);
    const replaced = isAlreadyTarget ? undefined : first.battleUnitId;
    context = redirectContext(role, context, ids, holderId, replaced);
    if (replaced !== undefined) {
      replacedUnitIds.add(replaced);
    }
  }
  return { triggerContext: context, attraction, replacedUnitIds };
}

/** 契機の相手を候補にする対象指定1件の、誘引を適用した結果。 */
export interface TriggerBindingOutcome {
  readonly selected: readonly BattleUnit[];
  /** 所持者へ置き換えた、契機の本来の相手。 */
  readonly attractedFrom: BattleUnitId | undefined;
}

/**
 * R-TGT-14: 契機の相手を対象指定だけで狙うスキルでは、そのすべてが所持者へ移った場合に限り、
 * 契機の相手を参照する条件・計算式も所持者を指す。一部の指定だけが移ったなら、契機の相手は
 * 本来の相手のままとする。
 */
export function alignTriggerContext(
  sequence: EffectSequence,
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  triggerContext: TriggerContext | undefined,
  conditionOnly: ReadonlySet<TargetBindingId>,
  attraction: AttractionState,
  outcomes: ReadonlyMap<TargetBindingId, TriggerBindingOutcome>,
): TriggerContext | undefined {
  if (triggerContext === undefined || attraction.kind !== "ATTRACTED") {
    return triggerContext;
  }
  const holderId = attraction.battleUnitId;
  const direct = directRoles(sequence, conditionOnly);
  const findUnit = (id: BattleUnitId) => allUnits.find((unit) => unit.battleUnitId === id);
  let context = triggerContext;
  for (const role of ["SOURCE", "TARGET"] as const) {
    const results = sequence.targetBindings
      .filter(
        ({ targetBindingId, selector }) =>
          roleOf(selector.kind) === role && !conditionOnly.has(targetBindingId),
      )
      .map(({ targetBindingId }) => outcomes.get(targetBindingId));
    if (
      direct.has(role) ||
      results.length === 0 ||
      !results.every((result) => result?.selected[0]?.battleUnitId === holderId)
    ) {
      continue;
    }
    const replaced = results.find((result) => result?.attractedFrom !== undefined)?.attractedFrom;
    context = redirectContext(
      role,
      context,
      idsOf(role, context, source, findUnit),
      holderId,
      replaced,
    );
  }
  return context;
}
