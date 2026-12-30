import { shieldPoolsOf } from "../../domain/battle/combat/shield-policy.js";
import { subUnitInstances } from "../../domain/battle/combat/sub-unit-policy.js";
import type { BattleLogEvent } from "../observation/battle-log-event.js";
import type { StateTransition } from "../observation/battle-observation.js";
import { combatStatusOf, type CombatStatus } from "../observation/combat-status.js";
import type { UnitBattleSummary } from "../observation/unit-battle-summary-projector.js";
import type {
  ActionReservationResponseBody,
  BattleSimulationResponseBody,
  BattleStateDeltaResponseBody,
  BattleStateResponseBody,
  BattleUnitStateResponseBody,
  ChargeStateResponseBody,
  CombatStatsResponseBody,
  CooldownStateResponseBody,
  EffectStateResponseBody,
  EntityCollectionDeltaResponseBody,
  FormationPositionResponseBody,
  FormationsDeltaResponseBody,
  FormationsStateResponseBody,
  MarkerStateResponseBody,
  StateTransitionResponseBody,
  SubUnitStateResponseBody,
  UnitBattleSummaryResponseBody,
  UnitStateDeltaResponseBody,
  ValueChangeBody,
} from "../contracts/response.js";
import type { BattleLogEventResponseBody } from "../contracts/battle-log.js";
import type { SimulateBattleResult } from "./simulation-result-assembler.js";
import type {
  BattleUnitRosterEntry,
  BattleUnitSnapshot,
} from "../../domain/battle/lifecycle/battle-state-snapshot.js";
import type {
  CooldownState,
  EffectSnapshot,
  FormationsStateDelta,
  FormationsStateSnapshot,
  MarkerSnapshot,
  StateDelta,
  UnitStateDelta,
} from "../../domain/battle/events/state-delta.js";
import type { FormationPosition } from "../../domain/battle/model/formation-input.js";
import type { CombatStats } from "../../domain/battle/model/starting-combat-stats.js";
import type { PositionColumn } from "../../domain/catalog/definitions/catalog-enums.js";
import type { SkillDefinitionId } from "../../domain/catalog/definitions/catalog-ids.js";
import type { BattleUnitId } from "../../domain/shared/ids.js";

/** `10_API設計.md`「レスポンス本文スキーマのバージョン」。全成功レスポンスで同じ値を返す。 */
export const SCHEMA_VERSION = 1;

const REVERSE_COLUMNS: Record<PositionColumn, number> = { LEFT: 0, CENTER: 1, RIGHT: 2 };
const PERCENTAGE_POINT_SCALE = 100;

/**
 * R-NUM-01: Domain内部の割合は`1.0 = 100%`で保持する。`10_API設計.md`
 * 「CombatStatsResponse」はパーセントポイントで返す契約(`criticalRate: 15`は
 * 15%)のため、公開境界でだけ100倍する。
 */
export function toPercentagePoints(ratio: number): number {
  return ratio * PERCENTAGE_POINT_SCALE;
}

/**
 * `10_API設計.md`「FormationPositionRequest」の陣営内表現へ戻す。編成ステータス
 * プレビュー（`preview-formation-stats-response-mapper.ts`）とも共有する ——
 * 同じ配置を2つの表へ写す実装が並ぶと、片方だけ列の対応が変わっても気づけない。
 */
export function toFormationPositionResponseBody(
  position: FormationPosition,
): FormationPositionResponseBody {
  return {
    column: REVERSE_COLUMNS[position.column],
    row: position.row === "FRONT" ? "FRONT" : "REAR",
  };
}

/**
 * `10_API設計.md`「CombatStatsResponse」: `maximumHp`を持たず、割合3項目だけを
 * パーセントポイントへ直す公開形。戦闘状態とプレビューで共有する。
 */
export function toCombatStatsResponseBody(combatStats: CombatStats): CombatStatsResponseBody {
  return {
    attack: combatStats.attack,
    defense: combatStats.defense,
    criticalRate: toPercentagePoints(combatStats.criticalRate),
    actionSpeed: combatStats.actionSpeed,
    affinityBonus: toPercentagePoints(combatStats.affinityBonus),
    criticalDamageBonus: toPercentagePoints(combatStats.criticalDamageBonus),
  };
}

/**
 * `10_API設計.md`「CooldownStateResponse」: `unit`に応じて`setAtActionId`/
 * `setAtTurnNumber`のうち**対応する側だけ**を持つdiscriminated unionを構築する。
 * Domainの`CooldownState`は`unit`と`setActionId`/`setTurnNumber`が独立した
 * optionalフィールドなのでこの対応をコンパイル時に強制できず、反対側のscope
 * フィールドが同時に存在する場合は黙って捨てず例外にする（Domain不変条件が
 * 破れているサインを握りつぶさない）。
 *
 * 対応する側が**不在**なのは正当な状態で、例外にしない。PSがターン開始・終了など
 * 行動外のトップレベルイベントから発動したクールタイムは設定scopeを持たず
 * （`cooldown-state.ts`の`startCooldown`）、その不在自体が「どの行動でも設定scopeに
 * 一致しない」の正本になる（R-SKL-04）。ここで落としていたため、
 * `UNIT_LUCIE_MAID`のような実在Unitの戦闘が実HTTP経路で
 * `500 INTERNAL_INVARIANT_VIOLATION`になっていた。
 */
function toCooldownStateResponseBody(
  skillDefinitionId: string,
  state: CooldownState,
): CooldownStateResponseBody {
  if (state.unit === "ACTION") {
    if (state.setTurnNumber !== undefined) {
      throw new Error(
        `cooldowns["${skillDefinitionId}"] has unit "ACTION" but also has setTurnNumber (the setting scope must match the unit)`,
      );
    }
    return {
      skillDefinitionId,
      unit: "ACTION",
      remaining: state.remaining,
      ...(state.setActionId !== undefined ? { setAtActionId: state.setActionId } : {}),
    };
  }
  if (state.setActionId !== undefined) {
    throw new Error(
      `cooldowns["${skillDefinitionId}"] has unit "TURN" but also has setActionId (the setting scope must match the unit)`,
    );
  }
  return {
    skillDefinitionId,
    unit: "TURN",
    remaining: state.remaining,
    ...(state.setTurnNumber !== undefined ? { setAtTurnNumber: state.setTurnNumber } : {}),
  };
}

/** `10_API設計.md`「BattleUnitStateResponse.cooldowns」: 残数があるスキルクールタイムだけを返す。 */
function toCooldownStateResponseBodies(
  cooldowns: BattleUnitSnapshot["cooldowns"],
): readonly CooldownStateResponseBody[] {
  if (cooldowns === undefined) {
    return [];
  }
  return (Object.entries(cooldowns) as [SkillDefinitionId, CooldownState][])
    .filter(([, state]) => state.remaining > 0)
    .map(([skillDefinitionId, state]) => toCooldownStateResponseBody(skillDefinitionId, state));
}

/** `10_API設計.md`「ChargeStateResponse.status」: M5時点のDomainはCHARGING以外の状態を生成しない。 */
function toChargeStateResponseBody(
  charge: BattleUnitSnapshot["charge"],
): ChargeStateResponseBody | undefined {
  if (charge === undefined) {
    return undefined;
  }
  return {
    skillDefinitionId: charge.skillDefinitionId,
    startedActionId: charge.startedActionId,
    status: "CHARGING",
  };
}

/**
 * `10_API設計.md`「EffectStateResponse.category」。R-STS-01「状態異常はデバフの
 * 一種とする」に従い、状態異常だけを`STATUS_ABNORMALITY`として区別して返す。
 *
 * 分類は`EffectSnapshot.categories`——`effect-category-classifier.ts`
 * （R-EFF-02/03の解除・免疫判定の正本）が付与時点に確定し、`EffectApplied`・
 * `BattleUnitSnapshot`・独立Reducerが同じ値を運ぶ——だけを読む。
 *
 * RES-004-STATUS-CONDITION（Issue #224）: 以前は
 * `statusKind`の有無で分岐し、持たない効果を`magnitude`の符号で分類していた。
 * `APPLY_CONTINUOUS_DAMAGE`は`statusKind`を持たず`magnitude`（ダメージ量）が
 * 正値のため、毒・炎上・固定継続ダメージがすべて公開API上だけ`BUFF`になり、
 * Domain分類（毒・炎上＝`STATUS`+`DEBUFF`、固定＝`DEBUFF`）と矛盾していた。
 * 符号から導き直すのをやめ、分類元を1つに保つ。
 *
 * `STEALTH`/`EVASION`/`DAMAGE_IMMUNITY`等の対象自身に有利な`APPLY_STATUS`が
 * `BUFF`になることは`categories`側が`["BUFF"]`を返すため
 * 変わらない。`SHIELD`/`SUBUNIT`のように極性を持たない分類も、デバフでない以上
 * 従来どおり`BUFF`へ落ちる。
 */
function effectCategoryOf(effect: EffectSnapshot): string {
  if (effect.categories.includes("STATUS")) {
    return "STATUS_ABNORMALITY";
  }
  return effect.categories.includes("DEBUFF") ? "DEBUFF" : "BUFF";
}

/**
 * `10_API設計.md`「EffectStateResponse」。`statusKind`は`APPLY_STATUS`由来の効果が
 * どの状態か（有利な状態を含む）をクライアントが定義ID命名から推測せずに表示する
 * ための任意プロパティ（「バージョニング」の後方互換な追加、M7-009／Issue #182）。
 * `value`は`effectKindKey`ごとの具体Schema（`oneOf`によるdiscriminated union）が
 * 定まるまでは、`EffectSnapshot`が実際に持つ`magnitude`だけを構造化して返す
 * （`response.ts`の`EffectStateResponseBody.value`コメント参照）。
 */
function toEffectStateResponseBody(effect: EffectSnapshot): EffectStateResponseBody {
  return {
    effectInstanceId: effect.effectInstanceId,
    effectDefinitionId: effect.effectDefinitionId,
    ...(effect.sourceUnitId !== undefined ? { sourceUnitId: effect.sourceUnitId } : {}),
    // R-MEM-04（M7-006、Issue #179）: Memory由来の効果は付与者ユニットを持たず、付与元の陣営を持つ。
    ...(effect.sourceSide !== undefined ? { sourceSide: effect.sourceSide } : {}),
    category: effectCategoryOf(effect),
    effectKindKey: effect.kindKey,
    ...(effect.statusKind !== undefined ? { statusKind: effect.statusKind } : {}),
    stackMode: effect.duplicate ? "STACKABLE" : "NON_STACKING",
    isEffective: effect.isEffective,
    value: { magnitude: effect.magnitude },
    ...(effect.duration !== undefined ? { duration: effect.duration } : {}),
    appliedTurnNumber: effect.appliedTurnNumber,
    ...(effect.appliedActionId !== undefined ? { appliedActionId: effect.appliedActionId } : {}),
  };
}

/**
 * `10_API設計.md`「SubUnitStateResponse」（DMG-005、Issue #190）: `APPLY_SUBUNIT`
 * 由来の効果インスタンスを、消費順（付与順）のまま1件ずつ返す。`durability`の
 * `maximum`は付与時の最大耐久力（`EffectSnapshot.magnitude`）、`current`は吸収で
 * 減った残量（`subUnit.durability`）である。
 */
function toSubUnitStateResponseBody(effect: EffectSnapshot): SubUnitStateResponseBody {
  return {
    subUnitInstanceId: effect.effectInstanceId,
    subUnitDefinitionId: effect.effectDefinitionId,
    ...(effect.sourceUnitId !== undefined ? { sourceUnitId: effect.sourceUnitId } : {}),
    durability: { current: effect.subUnit!.durability, maximum: effect.magnitude },
    appliedTurnNumber: effect.appliedTurnNumber,
    ...(effect.appliedActionId !== undefined ? { appliedActionId: effect.appliedActionId } : {}),
  };
}

/**
 * `10_API設計.md`「MarkerStateResponse」(R-EFF-10、EFF-004):
 * `MarkerSnapshot`をそのまま外部形へ写す（`sourceUnitId`はこの付与分の付与者）。
 *
 * R-MEM-04のMemory由来Markerは付与者ユニットを持たず付与元陣営だけを持つため、
 * `EffectStateResponse`と同じ「どちらか一方だけを持つ」形で公開する（REL-008／
 * Issue #263）。付与者を推測して埋めることはしない。
 */
function toMarkerStateResponseBody(marker: MarkerSnapshot): MarkerStateResponseBody {
  return {
    markerInstanceId: marker.markerInstanceId,
    markerId: marker.markerId,
    ...(marker.sourceUnitId !== undefined ? { sourceUnitId: marker.sourceUnitId } : {}),
    ...(marker.sourceSide !== undefined ? { sourceSide: marker.sourceSide } : {}),
    stackCount: marker.stackCount,
    stackMax: marker.stackMax,
    ...(marker.duration !== undefined ? { duration: marker.duration } : {}),
  };
}

function toUnitStateResponseBody(
  roster: BattleUnitRosterEntry,
  snapshot: BattleUnitSnapshot,
): BattleUnitStateResponseBody {
  const charge = toChargeStateResponseBody(snapshot.charge);
  return {
    battleUnitId: roster.battleUnitId,
    unitDefinitionId: roster.unitDefinitionId,
    side: roster.side,
    formationPosition: toFormationPositionResponseBody(roster.position),
    coordinate: { x: roster.globalCoordinate.x, y: roster.globalCoordinate.y },
    combatStatus: combatStatusOf(snapshot),
    hp: { current: snapshot.hp, maximum: snapshot.combatStats.maximumHp },
    resources: {
      // G-09（M7-002A／Issue #255）: 上限も`MODIFY_RESOURCE_CAPACITY`で戦闘中に
      // 変わりうるため、`roster`（開始時点の不変値）ではなくこの時点のsnapshotを返す。
      ap: { current: snapshot.ap, maximum: snapshot.maximumAp },
      pp: { current: snapshot.pp, maximum: snapshot.maximumPp },
      extraGauge: { current: snapshot.extraGauge, maximum: snapshot.maximumExtraGauge },
    },
    // R-STA-04: AppliedEffectの付与・失効・解除のたびに再計算される現在値
    // (`snapshot.combatStats`) を返す。`roster.combatStats`は編成補正・適性補正
    // だけを反映した開始時点の基準値であり、この応答が表す時点の実効値とは
    // 別物（`battle-state-snapshot.ts`のフィールドコメント参照）。
    combatStats: toCombatStatsResponseBody(snapshot.combatStats),
    // `10_API設計.md`「ShieldStateResponse」: タイプ別プールは`APPLY_SHIELD`由来の
    // 効果インスタンス（R-SHD-01第3項）からの導出値であり、実体を別に持たない
    // （DMG-004、Issue #194）。
    shields: shieldPoolsOf(snapshot.effects ?? []),
    // `10_API設計.md`「SubUnitStateResponse」（DMG-005、Issue #190、R-SUB-01第3項）:
    // サブユニットは「消費順と固有効果を追跡するためインスタンスごとに返す」ため、
    // `shields`のようなプール合計へは合算せず`APPLY_SUBUNIT`由来の効果インスタンスを
    // そのまま並べる。耐久力が0のインスタンスは失効済み（`SUBUNIT_DEPLETED`）として
    // 除外する（`subUnitInstances`と同じ規約）。
    subUnits: subUnitInstances(snapshot.effects ?? []).map(toSubUnitStateResponseBody),
    effects: (snapshot.effects ?? []).map(toEffectStateResponseBody),
    markers: (snapshot.markers ?? []).map(toMarkerStateResponseBody),
    cooldowns: toCooldownStateResponseBodies(snapshot.cooldowns),
    ...(charge !== undefined ? { charge } : {}),
    ...(roster.formationNumber !== undefined ? { formationNumber: roster.formationNumber } : {}),
  };
}

/** `10_API設計.md`「FormationsStateResponse」。陣営キーを公開形（小文字）へ写す。 */
function toFormationsStateResponseBody(
  formations: FormationsStateSnapshot,
): FormationsStateResponseBody {
  return { ally: { ...formations.ALLY }, enemy: { ...formations.ENEMY } };
}

/**
 * 通常戦闘・戦術演習の両レスポンスが同じ`BattleStateResponse`を公開するため
 * （`10_API設計.md`「TacticalExerciseResponse」「`BattleSimulationResponse`と同じ
 * 構造を再利用し、`result`だけを演習結果へ差し替える」）、変換をここに一本化する。
 */
export function toBattleStateResponseBody(
  stateVersion: number,
  snapshot: SimulateBattleResult["initialState"],
  roster: readonly BattleUnitRosterEntry[],
): BattleStateResponseBody {
  // 総力戦の状態は盤面へ加わったことのあるユニットだけを持ち、控えのまま出撃していない
  // ユニットはrosterにだけ居る（`10_API設計.md`「BattleStateResponse」）。他のモードでは
  // rosterと状態のユニットが一致するため、欠落は内部不整合として検出する。
  const isTotalWar = snapshot.formations !== undefined;
  const units = roster.flatMap((entry) => {
    const unitSnapshot = snapshot.units[entry.battleUnitId];
    if (unitSnapshot === undefined) {
      if (isTotalWar) {
        return [];
      }
      throw new Error(
        `unitRoster references a BattleUnitId absent from the state snapshot: "${entry.battleUnitId}"`,
      );
    }
    return [toUnitStateResponseBody(entry, unitSnapshot)];
  });
  // M3時点ではinitialState(READY)/finalState(COMPLETED)いずれも周回外・未行動
  // 予約なしの境界状態しか公開しないため、cycleNumber/actionQueueは常にこの値。
  const actionQueue: readonly ActionReservationResponseBody[] = [];
  return {
    stateVersion,
    battleStatus: snapshot.status,
    turnNumber: snapshot.currentTurn,
    cycleNumber: 0,
    units,
    actionQueue,
    ...(snapshot.formations !== undefined
      ? { formations: toFormationsStateResponseBody(snapshot.formations) }
      : {}),
  };
}

/**
 * `10_API設計.md`「UnitBattleSummaryResponse」。Application Resultの集計値を
 * そのまま公開形へ写す（branded typeがstringへ落ちる境界）。通常戦闘・戦術演習の
 * 両レスポンスが同じ形で返すため、変換をここに一本化する。
 */
export function toUnitBattleSummaryResponseBody(
  summary: UnitBattleSummary,
): UnitBattleSummaryResponseBody {
  return {
    battleUnitId: summary.battleUnitId,
    side: summary.side,
    damageDealt: summary.damageDealt,
    damageTaken: summary.damageTaken,
    healingDone: summary.healingDone,
    finalHp: summary.finalHp,
    maximumHp: summary.maximumHp,
    combatStatus: summary.combatStatus,
    ...(summary.formationNumber !== undefined ? { formationNumber: summary.formationNumber } : {}),
    ...(summary.deployed !== undefined ? { deployed: summary.deployed } : {}),
  };
}

export function toBattleLogEventResponseBody(event: BattleLogEvent): BattleLogEventResponseBody {
  return {
    sequence: event.sequence,
    type: event.type,
    category: event.category,
    turnNumber: event.turnNumber,
    cycleNumber: event.cycleNumber,
    ...(event.actionId !== undefined ? { actionId: event.actionId } : {}),
    ...(event.skillUseId !== undefined ? { skillUseId: event.skillUseId } : {}),
    ...(event.parentSequence !== undefined ? { parentSequence: event.parentSequence } : {}),
    rootSequence: event.rootSequence,
    ...(event.sourceUnitId !== undefined ? { sourceUnitId: event.sourceUnitId } : {}),
    ...(event.sourceSide !== undefined ? { sourceSide: event.sourceSide } : {}),
    targetUnitIds: event.targetUnitIds,
    details: event.details,
    stateVersionBefore: event.stateVersionBefore,
    stateVersionAfter: event.stateVersionAfter,
    ...(event.stateTransitionIndex !== undefined
      ? { stateTransitionIndex: event.stateTransitionIndex }
      : {}),
  };
}

/**
 * `10_API設計.md`「UnitStateDeltaResponse.cooldowns」(`EntityCollectionDelta`)。
 * `10_API設計.md`「BattleUnitStateResponse.cooldowns」の「残数があるスキルだけを
 * 返す」規則をここでも適用し、可視状態への出入りから`added`/`updated`/`removed`を
 * 導出する（before===0で新規出現=`added`、after===0で消滅=`removed`、それ以外は
 * `updated`）。`added`は`CooldownStateResponseBody`と同じ完全な形（`setAtActionId`/
 * `setAtTurnNumber`を含む）で持たせ、`stateTransitions`単体（`events`のlogLevel
 * フィルタに依存しない）から`finalState`を厳密に復元できるようにする
 * （`10_API設計.md`「差分の適用」`reconstructedFinalState === finalState`）。
 */
function toCooldownEntityCollectionDeltaResponseBody(
  cooldowns: UnitStateDelta["cooldowns"],
): EntityCollectionDeltaResponseBody | undefined {
  if (cooldowns === undefined) {
    return undefined;
  }
  const added: unknown[] = [];
  const updated: { id: string; before: unknown; after: unknown }[] = [];
  const removed: { id: string; before: unknown }[] = [];
  for (const [skillDefinitionId, change] of Object.entries(cooldowns)) {
    if (change.before === 0) {
      added.push(
        toCooldownStateResponseBody(skillDefinitionId, {
          unit: change.unit,
          remaining: change.after,
          ...(change.setActionId !== undefined ? { setActionId: change.setActionId } : {}),
          ...(change.setTurnNumber !== undefined ? { setTurnNumber: change.setTurnNumber } : {}),
        }),
      );
    } else if (change.after === 0) {
      removed.push({ id: skillDefinitionId, before: change.before });
    } else {
      updated.push({ id: skillDefinitionId, before: change.before, after: change.after });
    }
  }
  return { added, updated, removed };
}

/**
 * `10_API設計.md`「UnitStateDeltaResponse.charge」(`ValueChange`)。「値がなくなった
 * ことを表す必要がある場合だけ`after: null`を使用する」規則に従い、Domainの
 * `undefined`(未チャージ)を`null`へ明示的に変換する。`status`はM5時点で
 * `CHARGING`以外の値を取り得ない定数のため、`toChargeStateResponseBody`と同じ値を
 * ここでも補い、`ChargeStateResponseBody`と同じ完全な形にする(`reconstructedFinalState
 * === finalState`)。
 */
function toChargeValueChangeResponseBody(
  charge: UnitStateDelta["charge"],
): ValueChangeBody<unknown> | undefined {
  if (charge === undefined) {
    return undefined;
  }
  return {
    before:
      charge.before !== undefined
        ? {
            skillDefinitionId: charge.before.skillDefinitionId,
            startedActionId: charge.before.startedActionId,
            status: "CHARGING",
          }
        : null,
    after:
      charge.after !== undefined
        ? {
            skillDefinitionId: charge.after.skillDefinitionId,
            startedActionId: charge.after.startedActionId,
            status: "CHARGING",
          }
        : null,
  };
}

/**
 * `10_API設計.md`「UnitStateDeltaResponse.markers」(`EntityCollectionDelta`、
 * R-EFF-10): `state-delta.ts`の`UnitStateDelta.markers`
 * （`MarkerInstanceId`をキーとする`ValueChange<MarkerSnapshot | undefined>`）を、
 * `toCooldownEntityCollectionDeltaResponseBody`と同じ`added`/`updated`/`removed`
 * 変換へ写す。`before: undefined`は新規付与（`MarkerApplied`）、
 * `after: undefined`は除去（`MarkerRemoved`）、両方存在する場合はスタック/
 * Duration変更（`MarkerUpdated`）を表す — `effects`と異なりcooldownsのような
 * 数値sentinelを使わず、`state-delta.ts`のbefore/after自体がこの意味を持つ。
 */
function toMarkerEntityCollectionDeltaResponseBody(
  markers: UnitStateDelta["markers"],
): EntityCollectionDeltaResponseBody | undefined {
  if (markers === undefined) {
    return undefined;
  }
  const added: unknown[] = [];
  const updated: { id: string; before: unknown; after: unknown }[] = [];
  const removed: { id: string; before: unknown }[] = [];
  for (const [markerInstanceId, change] of Object.entries(markers)) {
    if (change.before === undefined) {
      added.push(toMarkerStateResponseBody(change.after!));
    } else if (change.after === undefined) {
      removed.push({ id: markerInstanceId, before: toMarkerStateResponseBody(change.before) });
    } else {
      updated.push({
        id: markerInstanceId,
        before: toMarkerStateResponseBody(change.before),
        after: toMarkerStateResponseBody(change.after),
      });
    }
  }
  return { added, updated, removed };
}

/**
 * `10_API設計.md`「UnitStateDeltaResponse.effects」(`EntityCollectionDelta`、
 * R-EFF-01、Issue #243): `state-delta.ts`の`UnitStateDelta.
 * effects`（`EffectInstanceId`をキーとする`ValueChange<EffectSnapshot | undefined>`）
 * を、`toMarkerEntityCollectionDeltaResponseBody`と同じ`added`/`updated`/`removed`
 * 変換へ写す。`markers`と同じくcooldownsのような数値sentinelを使わず、
 * `before`/`after`自体のundefinedがこの意味を持つ（`before: undefined`は新規付与
 * `EffectApplied`、`after: undefined`は失効・解除、両方存在する場合は
 * `blockedCount`変化等の更新）。この変換が欠けていると、`APPLY_STAT_MOD`/
 * `APPLY_STATUS`/`EFFECT_IMMUNITY`等が付与する`AppliedEffect`が戦闘終了まで
 * 残る場合、`finalState.effects`には存在する一方で公開`stateTransitions`側の
 * 付与差分が空のままになり、`10_API設計.md`「差分の適用」の
 * `initialState + stateTransitions = finalState`契約を満たせない。
 */
function toEffectEntityCollectionDeltaResponseBody(
  effects: UnitStateDelta["effects"],
): EntityCollectionDeltaResponseBody | undefined {
  if (effects === undefined) {
    return undefined;
  }
  const added: unknown[] = [];
  const updated: { id: string; before: unknown; after: unknown }[] = [];
  const removed: { id: string; before: unknown }[] = [];
  for (const [effectInstanceId, change] of Object.entries(effects)) {
    if (change.before === undefined) {
      added.push(toEffectStateResponseBody(change.after!));
    } else if (change.after === undefined) {
      removed.push({ id: effectInstanceId, before: toEffectStateResponseBody(change.before) });
    } else {
      updated.push({
        id: effectInstanceId,
        before: toEffectStateResponseBody(change.before),
        after: toEffectStateResponseBody(change.after),
      });
    }
  }
  return { added, updated, removed };
}

/**
 * `10_API設計.md`「CombatStatsResponse」がパーセントポイントで返すstat
 * （`toUnitStateResponseBody`で`toPercentagePoints`を通しているもの）。差分側も
 * 同じ単位で出さないと、クライアントは`ValueChange.before`を現在値と
 * 突き合わせられず、`stateTransitions`だけからの復元が成立しない。
 */
const PERCENTAGE_POINT_COMBAT_STATS: ReadonlySet<string> = new Set([
  "criticalRate",
  "affinityBonus",
  "criticalDamageBonus",
]);

/**
 * R-STA-04: `CombatStatChanged`が持つ`stateDelta.combatStats`を公開レスポンスへ
 * 変換する。`maximumHp`だけは`BattleUnitStateResponse`上の置き場所が
 * `combatStats`ではなく`hp.maximum`（`CombatStatsResponse`は`maximumHp`を持たない）
 * のため、`hpMaximum`として分けて運ぶ。
 *
 * この変換が欠けると、`combatStats`差分は公開レスポンスへ一切現れない。`APPLY_STAT_MOD(MAXIMUM_HP)`や
 * `MODIFY_RESOURCE_CAPACITY(resource: HP)`（G-09／M7-002A・Issue #255）でHP上限が
 * 動くシナリオでは、`initialState` + `stateTransitions`から`hp.maximum`を復元できず
 * `10_API設計.md`「差分の適用」の`reconstructedFinalState === finalState`契約を
 * 満たせない。
 */
function toCombatStatsDeltaResponseBody(delta: UnitStateDelta["combatStats"]): {
  readonly hpMaximum?: ValueChangeBody<number>;
  readonly combatStats?: Readonly<Record<string, ValueChangeBody<number>>>;
} {
  if (delta === undefined) {
    return {};
  }
  const combatStats: Record<string, ValueChangeBody<number>> = {};
  let hpMaximum: ValueChangeBody<number> | undefined;
  for (const [field, change] of Object.entries(delta) as [string, ValueChangeBody<number>][]) {
    if (field === "maximumHp") {
      hpMaximum = change;
      continue;
    }
    combatStats[field] = PERCENTAGE_POINT_COMBAT_STATS.has(field)
      ? {
          before: toPercentagePoints(change.before),
          after: toPercentagePoints(change.after),
        }
      : change;
  }
  return {
    ...(hpMaximum !== undefined ? { hpMaximum } : {}),
    ...(Object.keys(combatStats).length > 0 ? { combatStats } : {}),
  };
}

/**
 * R-TEX-04: `UnitRevived`が所有する**基礎**戦闘ステータスの差分。`combatStats`
 * （実効値）と違い公開状態（`BattleUnitStateResponse`）に適用先を持たない監査用の
 * 差分であるため、パーセントポイントへは直さず`UNIT_REVIVED.details.baseCombatStats`
 * と同じ比率のまま運ぶ——単位を変えると同じ値が2つの表記で公開され、突き合わせ
 * できなくなる。`maximumHp`も基礎値の一部なのでキーから外さない（`hpMaximum`が
 * 運ぶのは実効値側のHP上限であり、こちらとは別物）。
 */
function toBaseCombatStatsDeltaResponseBody(
  delta: UnitStateDelta["baseCombatStats"],
): Readonly<Record<string, ValueChangeBody<number>>> | undefined {
  if (delta === undefined) {
    return undefined;
  }
  return { ...delta };
}

function combatStatusChangeOf(hp: UnitStateDelta["hp"]): ValueChangeBody<CombatStatus> | undefined {
  if (hp === undefined) {
    return undefined;
  }
  const before = combatStatusOf({ hp: hp.before });
  const after = combatStatusOf({ hp: hp.after });
  return before === after ? undefined : { before, after };
}

/**
 * `08_ドメインイベント.md`のフラットな`hp`/`ap`/`pp`/`extraGauge`を、
 * `10_API設計.md`「UnitStateDeltaResponse」の`hp`/`resources.{ap,pp,extraGauge}`
 * 形へ組み替える。`hp`が0を跨ぐ変化を伴う場合は、Domainが明示的には記録しない
 * `combatStatus`変化を同じ値から導出して補う（`isDefeated`と同じ規則）。複合戦術演習の撤退
 * （R-CEX-04 #5）だけはHPから決まらず、Domainが記録した差分をそのまま使う。
 */
function toUnitStateDeltaResponseBody(delta: UnitStateDelta): UnitStateDeltaResponseBody {
  const resources =
    delta.ap !== undefined || delta.pp !== undefined || delta.extraGauge !== undefined
      ? {
          ...(delta.ap !== undefined ? { ap: delta.ap } : {}),
          ...(delta.pp !== undefined ? { pp: delta.pp } : {}),
          ...(delta.extraGauge !== undefined ? { extraGauge: delta.extraGauge } : {}),
        }
      : undefined;
  // G-09（M7-002A／Issue #255）: `ResourceCapacityChanged`が所有する上限差分。
  // 現在値（`resources`）と同じ`ap`/`pp`/`extraGauge`キーだが、独立に変化するため
  // 別のネストへ置く（`resources.ap`は`BattleUnitStateResponse.resources.ap.current`、
  // `resourceMaximums.ap`は同`.maximum`に対応する）。
  const resourceMaximums =
    delta.maximumAp !== undefined ||
    delta.maximumPp !== undefined ||
    delta.maximumExtraGauge !== undefined
      ? {
          ...(delta.maximumAp !== undefined ? { ap: delta.maximumAp } : {}),
          ...(delta.maximumPp !== undefined ? { pp: delta.maximumPp } : {}),
          ...(delta.maximumExtraGauge !== undefined ? { extraGauge: delta.maximumExtraGauge } : {}),
        }
      : undefined;
  const combatStatus = delta.combatStatus ?? combatStatusChangeOf(delta.hp);
  const cooldowns = toCooldownEntityCollectionDeltaResponseBody(delta.cooldowns);
  const markers = toMarkerEntityCollectionDeltaResponseBody(delta.markers);
  const effects = toEffectEntityCollectionDeltaResponseBody(delta.effects);
  const charge = toChargeValueChangeResponseBody(delta.charge);
  const { hpMaximum, combatStats } = toCombatStatsDeltaResponseBody(delta.combatStats);
  const baseCombatStats = toBaseCombatStatsDeltaResponseBody(delta.baseCombatStats);

  return {
    ...(delta.hp !== undefined ? { hp: delta.hp } : {}),
    ...(hpMaximum !== undefined ? { hpMaximum } : {}),
    ...(resources !== undefined ? { resources } : {}),
    ...(resourceMaximums !== undefined ? { resourceMaximums } : {}),
    ...(combatStats !== undefined ? { combatStats } : {}),
    ...(combatStatus !== undefined ? { combatStatus } : {}),
    ...(cooldowns !== undefined ? { cooldowns } : {}),
    ...(markers !== undefined ? { markers } : {}),
    ...(effects !== undefined ? { effects } : {}),
    ...(charge !== undefined ? { charge } : {}),
    ...(baseCombatStats !== undefined ? { baseCombatStats } : {}),
  };
}

/**
 * 公開レスポンスへ写さない内部専用の`UnitStateDelta`キー（Issue #700）。これだけを持つユニット差分は
 * 写すと`{}`になり、状態が変わっていないユニットを変化ありとして見せてしまうため、ユニットごと省く。
 * `skillCounters`等の既存の内部キーは従来どおりの出力を変えないよう対象に含めない。
 */
const INTERNAL_ONLY_UNIT_DELTA_KEYS: ReadonlySet<string> = new Set(["cumulativeDamageDealt"]);

function carriesPublicUnitDelta(delta: UnitStateDelta): boolean {
  return Object.keys(delta).some((key) => !INTERNAL_ONLY_UNIT_DELTA_KEYS.has(key));
}

/**
 * R-TWR-04: 出撃したユニットの開始状態を`BattleStateResponse.units`の要素と同じ形・同じ並び
 * （roster順＝陣営、編成番号、配置順）で写す。静的項目（配置・座標・編成番号）は差分が
 * 持たずrosterにだけあるため、rosterを受け取らない変換で現れたら内部不整合とする。
 */
function toAddedUnitsResponseBody(
  addedUnits: NonNullable<StateDelta["addedUnits"]>,
  roster: readonly BattleUnitRosterEntry[] | undefined,
): readonly BattleUnitStateResponseBody[] {
  if (roster === undefined) {
    throw new Error("a state delta adds units, but no unit roster was given to resolve them");
  }
  const added = roster.flatMap((entry) => {
    const snapshot = addedUnits[entry.battleUnitId];
    return snapshot !== undefined ? [toUnitStateResponseBody(entry, snapshot)] : [];
  });
  if (added.length !== Object.keys(addedUnits).length) {
    throw new Error("a state delta adds a BattleUnitId absent from the unit roster");
  }
  return added;
}

/** `10_API設計.md`「BattleStateDeltaResponse」の`formations`。陣営キーを公開形へ写す。 */
function toFormationsDeltaResponseBody(
  formations: FormationsStateDelta,
): FormationsDeltaResponseBody {
  return {
    ...(formations.ALLY !== undefined ? { ally: { ...formations.ALLY } } : {}),
    ...(formations.ENEMY !== undefined ? { enemy: { ...formations.ENEMY } } : {}),
  };
}

function toBattleStateDeltaResponseBody(
  delta: StateDelta,
  roster: readonly BattleUnitRosterEntry[] | undefined,
): BattleStateDeltaResponseBody {
  const battle =
    delta.battleStatus !== undefined || delta.turnNumber !== undefined
      ? {
          ...(delta.battleStatus !== undefined ? { battleStatus: delta.battleStatus } : {}),
          ...(delta.turnNumber !== undefined ? { turnNumber: delta.turnNumber } : {}),
        }
      : undefined;
  const unitEntries = (
    Object.entries(delta.units ?? {}) as [BattleUnitId, UnitStateDelta][]
  ).filter(([, unitDelta]) => carriesPublicUnitDelta(unitDelta));
  const units =
    unitEntries.length > 0
      ? Object.fromEntries(
          unitEntries.map(([battleUnitId, unitDelta]) => [
            battleUnitId,
            toUnitStateDeltaResponseBody(unitDelta),
          ]),
        )
      : undefined;

  return {
    ...(battle !== undefined ? { battle } : {}),
    ...(units !== undefined ? { units } : {}),
    // R-TEX-02／03: 戦術演習だけが持つ演習状態差分。通常戦闘の`StateDelta`には
    // 現れないため、モードで分岐せず差分の有無だけで写す。
    ...(delta.exercise !== undefined ? { exercise: delta.exercise } : {}),
    // R-TWR-03／04: 総力戦だけが持つ差分。演習と同じく差分の有無だけで写す。
    ...(delta.addedUnits !== undefined
      ? { addedUnits: toAddedUnitsResponseBody(delta.addedUnits, roster) }
      : {}),
    ...(delta.formations !== undefined
      ? { formations: toFormationsDeltaResponseBody(delta.formations) }
      : {}),
  };
}

/**
 * `10_API設計.md`「StateTransitionResponse」: `causedBySequence`/`stateVersion*`は
 * Applicationの`StateTransition`とそのまま同じ意味を持つため直接写す。
 */
export function toStateTransitionResponseBody(
  transition: StateTransition,
  roster?: readonly BattleUnitRosterEntry[],
): StateTransitionResponseBody {
  return {
    causedBySequence: transition.causedBySequence,
    stateVersionBefore: transition.stateVersionBefore,
    stateVersionAfter: transition.stateVersionAfter,
    delta: toBattleStateDeltaResponseBody(transition.stateDelta, roster),
  };
}

/**
 * `09_アプリケーション設計.md`のApplication Result(`SimulateBattleResult`)を
 * `10_API設計.md`のBattleSimulationResponseへ変換する。ドメインのbranded
 * type（`BattleId`/`BattleUnitId`など）はここで通常の`string`へ落ちる境界。
 */
export function toBattleSimulationResponseBody(
  result: SimulateBattleResult,
): BattleSimulationResponseBody {
  const stateTransitions = result.stateTransitions.map((transition) =>
    toStateTransitionResponseBody(transition),
  );
  const finalStateVersion =
    stateTransitions.length > 0
      ? stateTransitions[stateTransitions.length - 1]!.stateVersionAfter
      : 0;

  return {
    schemaVersion: SCHEMA_VERSION,
    battleId: result.battleId,
    catalogRevision: result.catalogRevision,
    result: {
      outcome: result.outcome,
      completionReason: result.completionReason,
      completedTurn: result.completedTurn,
    },
    initialState: toBattleStateResponseBody(0, result.initialState, result.unitRoster),
    ...(result.finalState !== undefined
      ? {
          finalState: toBattleStateResponseBody(
            finalStateVersion,
            result.finalState,
            result.unitRoster,
          ),
        }
      : {}),
    unitSummaries: result.unitSummaries.map(toUnitBattleSummaryResponseBody),
    events: result.events.map(toBattleLogEventResponseBody),
    stateTransitions,
  };
}
