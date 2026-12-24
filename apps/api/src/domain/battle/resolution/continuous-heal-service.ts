import type { ChainNotification } from "../events/marker-reduction-notice.js";
import { isDefeated, type BattleUnit } from "../model/battle-unit.js";
import { applyOneHeal, type HealEventContext } from "./heal-application-service.js";
import {
  applyOneContinuousDamage,
  type ContinuousDamageEventContext,
} from "./continuous-damage-service.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { DomainEventId, EffectInstanceId } from "../../shared/event-ids.js";

/**
 * R-HEAL-03（M7-005、Issue #184）が実装対象とする`APPLY_CONTINUOUS_HEAL`の
 * `timing`。production Catalogの継続回復13件はすべてこの組み合わせだけを使う
 * （「2行動の間、行動時に最大HP×10%分のHPが回復する」）。それ以外の組み合わせは
 * `catalog-integrity.ts`がCatalogロード時点で拒否するため、この関数は到達しない。
 */
export const SUPPORTED_CONTINUOUS_HEAL_TIMING = {
  eventType: "ActionStarted",
  targetSelector: "EFFECT_OWNER",
} as const;

export interface FireContinuousHealsResult {
  readonly units: readonly BattleUnit[];
  readonly lastEventId: DomainEventId;
}

/**
 * R-HEAL-03 / R-DOT-01: `ActionStarted`の発行時点で保持者が持つ、行動開始時の継続効果を
 * 付与順に固定する。行動開始の連鎖で付与されたものは次の行動から発火し、解除されたものは
 * 発火時の有効性確認で落ちる。継続回復と継続ダメージを1つの列にするのは、種別ごとに走査すると
 * 両方を持つ保持者の解決順が付与順でなく種別順になるためである。
 */
export function actionStartContinuousEffectIds(
  owner: BattleUnit,
  effectActions: HealEventContext["effectActions"],
): readonly EffectInstanceId[] {
  return owner.appliedEffects
    .filter((effect) => {
      const definition = effectActions.get(effect.effectActionDefinitionId);
      return (
        definition !== undefined &&
        (definition.kind === "APPLY_CONTINUOUS_HEAL" ||
          definition.kind === "APPLY_CONTINUOUS_DAMAGE") &&
        definition.payload.timing.eventType === SUPPORTED_CONTINUOUS_HEAL_TIMING.eventType &&
        definition.payload.timing.targetSelector === SUPPORTED_CONTINUOUS_HEAL_TIMING.targetSelector
      );
    })
    .map((effect) => effect.effectInstanceId);
}

/**
 * R-HEAL-03 継続回復（M7-005、Issue #184）: 保持者の`ActionStarted`を契機に、
 * その保持者が持つ`APPLY_CONTINUOUS_HEAL`由来の`AppliedEffect`を定義順（付与順）に
 * 発火させ、R-HEAL-01と同じ手順（`applyOneHeal`）で回復する。
 *
 * 回復量Formulaは既定（`evaluation`省略または`ON_FIRE`）では付与時点の`magnitude`
 * スナップショットではなく発火のたびに評価し直す — production定義の`MAX_HP_RATIO`/
 * `MISSING_HP_RATIO`は発火時点の対象HPを参照する必要があり、`SKILL_POWER`も回復元の
 * 現在の攻撃力を基礎にする（R-HEAL-03「`R-HEAL-01`と同じ手順で回復する」）。
 * `evaluation: ON_APPLY`だけは原文が「効果付与時の」値を指定するため、付与時の
 * `magnitude`を回復量として使う。
 *
 * `sourceUnitId`（回復元）はその`AppliedEffect`の付与者とし、`SKILL_POWER`が
 * 参照する攻撃力もこの付与者から引く。付与者が盤面から引けない場合（防御的
 * fallback、現行モデルでは戦闘不能ユニットも配列に残るため通常起きない）は
 * 保持者自身を回復元として扱う。
 *
 * Durationの減算・失効はR-EFF-01/04の共通ライフサイクル
 * （`duration-expiry-service.ts`）が扱い、この関数は関与しない。
 */
export function fireContinuousHealsOnActionStart(
  units: readonly BattleUnit[],
  ownerId: BattleUnitId,
  /** `ActionStarted`の発行時点で`actionStartContinuousEffectIds`が固定したインスタンス。 */
  firingInstanceIds: readonly EffectInstanceId[],
  context: Omit<HealEventContext, "parentEventId" | "sourceUnitId"> & {
    /**
     * R-DOT-01（DMG-008、Issue #189）: 同じ走査で解決する継続ダメージ用のcontext。
     * 未指定なら継続ダメージは発火しない（`APPLY_CONTINUOUS_DAMAGE`を持たない
     * 既存テスト向けの後方互換）。
     */
    readonly continuousDamage?: Omit<
      ContinuousDamageEventContext,
      "recorder" | "turnNumber" | "cycleNumber" | "resolutionScopeId" | "rootEventId" | "actionId"
    >;
  },
  parentEventId: DomainEventId,
  onFactEvent?: (event: ChainNotification, units: readonly BattleUnit[]) => readonly BattleUnit[],
): FireContinuousHealsResult {
  let working = units;
  let lastEventId = parentEventId;

  for (const effectInstanceId of firingInstanceIds) {
    const currentOwner = working.find((u) => u.battleUnitId === ownerId);
    if (currentOwner === undefined) {
      break;
    }
    // R-DOT-01／R-ACTN-01: 先行するインスタンスの発生（またはその連鎖）で保持者が
    // 戦闘不能になったら、残りの継続効果は発火させない。
    if (isDefeated(currentOwner)) {
      break;
    }
    // 連鎖の途中でこのインスタンスが失効・除去された場合は発火しない。
    const effect = currentOwner.appliedEffects.find(
      (candidate) => candidate.effectInstanceId === effectInstanceId,
    );
    if (effect === undefined) {
      continue;
    }
    const definition = context.effectActions.get(effect.effectActionDefinitionId);
    if (definition === undefined) {
      continue;
    }

    // R-DOT-01〜04（DMG-008、Issue #189）: 継続ダメージは`applyOneContinuousDamage`が
    // `ContinuousDamageApplied`（致死なら`UnitDefeated`）まで発行し、連鎖もその中で
    // 解決する（継続回復の`applyOneHeal`と同じ規約）。
    if (definition.kind === "APPLY_CONTINUOUS_DAMAGE") {
      if (context.continuousDamage === undefined) {
        continue;
      }
      const damaged = applyOneContinuousDamage(
        effect,
        definition,
        currentOwner,
        working.find((u) => u.battleUnitId === effect.sourceUnitId),
        working,
        {
          recorder: context.recorder,
          turnNumber: context.turnNumber,
          cycleNumber: context.cycleNumber,
          ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
          ...(context.skillUseId !== undefined ? { skillUseId: context.skillUseId } : {}),
          resolutionScopeId: context.resolutionScopeId,
          rootEventId: context.rootEventId,
          effectActions: context.effectActions,
          ...(context.continuousDamage.expireDepletedAbsorbers !== undefined
            ? { expireDepletedAbsorbers: context.continuousDamage.expireDepletedAbsorbers }
            : {}),
          // R-TEX-02 #3: 継続ダメージの計上先。
          ...(context.continuousDamage.exercise !== undefined
            ? { exercise: context.continuousDamage.exercise }
            : {}),
          ...(context.continuousDamage.passiveActivationDeferral !== undefined
            ? { passiveActivationDeferral: context.continuousDamage.passiveActivationDeferral }
            : {}),
        },
        lastEventId,
        onFactEvent,
      );
      working = damaged.units;
      lastEventId = damaged.lastEventId;
      continue;
    }

    if (definition.kind !== "APPLY_CONTINUOUS_HEAL") {
      continue;
    }
    const healer = working.find((u) => u.battleUnitId === effect.sourceUnitId) ?? currentOwner;

    // R-HEAL-04（Issue #229）: 連鎖は`applyOneHeal`が
    // `HealApplied`／各`HealingTransferred`の発行直後にその場で解決する。ここで
    // まとめて連鎖させると`HealApplied`起点のPSが転送後のHPを観測してしまうため、
    // callbackはcontext経由で渡し、この関数は連鎖順に関与しない。
    const applied = applyOneHeal(
      {
        effectActionDefinitionId: effect.effectActionDefinitionId,
        // R-HEAL-03: `ON_APPLY`は付与時に評価して`magnitude`へ保持した回復量で毎回回復する。
        // 回復量補正などR-HEAL-01の後段は発動時点の状態で通常どおり掛かる。
        formula:
          definition.payload.evaluation === "ON_APPLY"
            ? { kind: "CONSTANT", value: effect.magnitude }
            : definition.payload.formula,
      },
      healer,
      currentOwner,
      working,
      {
        ...context,
        parentEventId: lastEventId,
        // R-MEM-04（Issue #179）: Memory由来の継続回復は付与者ユニットを持たない
        // ため、回復の発生源としては`healer`（保持者へフォールバック済み）を使う。
        sourceUnitId: effect.sourceUnitId ?? healer.battleUnitId,
        ...(onFactEvent !== undefined ? { onFactEventForPassiveChain: onFactEvent } : {}),
      },
      lastEventId,
    );
    if (applied === undefined) {
      continue;
    }
    working = applied.units;
    lastEventId = applied.lastEventId;
  }

  return { units: working, lastEventId };
}
