import type { AppliedEffect, EffectDurationState } from "./applied-effect.js";
import { isWithdrawn, type BattleUnit } from "./battle-unit.js";
import type { ActionId, EffectInstanceId, SkillUseId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { ConsumptionKind, DamageType } from "../../catalog/definitions/catalog-enums.js";

/**
 * `14_Catalog定義スキーマ.md`「DurationDefinition」`timeLimit.owner`が省略された
 * 場合の既定値。production Catalogの`ACTION`単位行は常に`owner`を明示するが、
 * `TURN`単位行は常に省略する（実データを網羅した調査、EFF-003スコープ）ため、
 * このデフォルトは主に`TURN`単位行に適用される。
 */
const DEFAULT_TIME_LIMIT_OWNER = "EFFECT_TARGET";

/** `timeLimit.unit === "ACTION"`の効果すべてに共通する、単位ごとの1減算結果。 */
export interface EffectDurationChange {
  readonly battleUnitId: BattleUnitId;
  readonly effectInstanceId: EffectInstanceId;
  readonly unit: "ACTION" | "TURN" | "SKILL_USE";
  readonly before: number;
  readonly after: number;
}

export interface DecrementEffectDurationsResult {
  readonly units: readonly BattleUnit[];
  readonly changes: readonly EffectDurationChange[];
}

/**
 * `14_Catalog定義スキーマ.md`「DurationDefinition」`timeLimit.owner`を、実際に
 * 行動・ターンの完了契機と突き合わせられる具体的な戦闘ユニットIDへ解決する
 * （R-EFF-04/06）。`AppliedEffect`は常に対象(`targetUnitId`)側の`appliedEffects`へ
 * 保持されるため（`effect-grant-service.ts`）、`EFFECT_SOURCE`のように保持者と
 * 別のユニットの行動を契機にする場合はこの解決が必須になる。`BATTLE`は
 * 特定ユニットに紐付かない（いずれのユニットの行動・ターン終了でも減算する）
 * ことを表すセンチネルとして`"BATTLE"`をそのまま返す。
 */
export function resolveTimeLimitOwnerUnitId(effect: AppliedEffect): BattleUnitId | "BATTLE" {
  const owner = effect.duration.definition.timeLimit?.owner ?? DEFAULT_TIME_LIMIT_OWNER;
  if (owner === "BATTLE") {
    return "BATTLE";
  }
  // R-MEM-04（Issue #179）: Memory由来の効果は付与者ユニットを持たないため、
  // `EFFECT_SOURCE`を突き合わせる相手が存在しない。Catalog整合性検証
  // （`MEMORY_REQUIRES_SOURCE_UNIT`）がMemoryからの
  // `owner: EFFECT_SOURCE`宣言自体を拒否するため通常ここへは到達しないが、
  // 万一到達しても減算契機を完全に失って永続化しないよう、`BATTLE`と同じ
  // 「いずれのユニットの完了契機でも減算する」扱いへ倒す。
  return owner === "EFFECT_SOURCE" ? (effect.sourceUnitId ?? "BATTLE") : effect.targetUnitId;
}

function isOwnedBy(effect: AppliedEffect, actingUnitId: BattleUnitId): boolean {
  const owner = resolveTimeLimitOwnerUnitId(effect);
  return owner === "BATTLE" || owner === actingUnitId;
}

function decrementDurations(
  units: readonly BattleUnit[],
  unit: "ACTION" | "TURN" | "SKILL_USE",
  isEligible: (effect: AppliedEffect) => boolean,
): DecrementEffectDurationsResult {
  const changes: EffectDurationChange[] = [];
  const nextUnits = units.map((battleUnit) => {
    if (isWithdrawn(battleUnit)) {
      return battleUnit;
    }
    let changedInUnit = false;
    const nextEffects = battleUnit.appliedEffects.map((effect) => {
      const timeLimit = effect.duration.definition.timeLimit;
      if (
        timeLimit?.unit !== unit ||
        effect.duration.timeLimitRemaining === undefined ||
        effect.duration.timeLimitRemaining <= 0 ||
        !isEligible(effect)
      ) {
        return effect;
      }
      const before = effect.duration.timeLimitRemaining;
      const after = before - 1;
      changes.push({
        battleUnitId: battleUnit.battleUnitId,
        effectInstanceId: effect.effectInstanceId,
        unit,
        before,
        after,
      });
      changedInUnit = true;
      return { ...effect, duration: { ...effect.duration, timeLimitRemaining: after } };
    });
    return changedInUnit ? { ...battleUnit, appliedEffects: nextEffects } : battleUnit;
  });
  return { units: nextUnits, changes };
}

/**
 * R-EFF-04「行動単位期間の減算」: `actingUnitId`が1つの行動を完了したときに
 * 呼ぶ。`timeLimit.owner`が解決する具体的なユニットが`actingUnitId`と一致する
 * （`BATTLE`はどのユニットの行動でも一致する）行動単位効果のうち、今回完了した
 * 行動中に付与されたもの（`grantedActionId === currentActionId`）を除く各
 * インスタンスの残り回数を1減らす。`timeLimit.countGrantAction`を宣言した効果は
 * 例外で、今回完了した行動中に付与されたものを行動者・ownerを問わず1減らす
 * （敵の攻撃行動を契機に付与し、その行動の終了で消える保護）。0になったインスタンスもこの関数自身は
 * 除去しない — 失効処理（`EffectExpired`発行・除去・CombatStat再計算・
 * linkedEffectGroupカスケード）は呼び出し側の責務。
 */
export function decrementActionEffectDurations(
  units: readonly BattleUnit[],
  actingUnitId: BattleUnitId,
  currentActionId: ActionId,
): DecrementEffectDurationsResult {
  return decrementDurations(units, "ACTION", (effect) => {
    // R-EFF-04 #2: 付与した行動では減らさない。`countGrantAction`はその例外で、
    // 付与した行動の完了は行動者がownerでなくても1回と数える。
    if (effect.duration.grantedActionId === currentActionId) {
      return effect.duration.definition.timeLimit?.countGrantAction === true;
    }
    return isOwnedBy(effect, actingUnitId);
  });
}

/**
 * `timeLimit.countGrantAction`の行動外版: 戦闘開始時・ターン開始時・ターン終了時など、
 * 行動を持たない解決フェーズの終了時に呼ぶ。行動の外で付与された（`grantedActionId`を
 * 持たない）`countGrantAction`の効果を1減らす。`countGrantAction`は`count: 1`に限るため、
 * そのフェーズで付与されたものだけがここまで残っている。0になったインスタンスの失効は
 * 呼び出し側の責務。
 */
export function decrementOutOfActionGrantDurations(
  units: readonly BattleUnit[],
): DecrementEffectDurationsResult {
  return decrementDurations(
    units,
    "ACTION",
    (effect) =>
      effect.duration.grantedActionId === undefined &&
      effect.duration.definition.timeLimit?.countGrantAction === true,
  );
}

/**
 * TGT-004フェーズ1（Issue #167）「SKILL_USE単位期間の減算」:
 * `actingUnitId`が1回のスキル使用（AS/EX、`SkillUseCompleted`）を完了したときに
 * 呼ぶ。R-EFF-04（ACTION単位）と同じ規約 — `timeLimit.owner`が解決する具体的な
 * ユニットが`actingUnitId`と一致する（`BATTLE`はどのユニットのスキル使用でも
 * 一致する）スキル使用単位効果のうち、今回完了した使用中に付与されたもの
 * （`grantedSkillUseId === currentSkillUseId`）を除く各インスタンスの残り回数を
 * 1減らす。中断された（`SkillUseInterrupted`）スキル使用はこの関数の呼び出し
 * 契機に含めない（呼び出し側が`SkillUseCompleted`だけを境界にする）。0になったインスタンスもこの関数自身は
 * 除去しない — 失効処理は呼び出し側の責務。
 */
export function decrementSkillUseEffectDurations(
  units: readonly BattleUnit[],
  actingUnitId: BattleUnitId,
  currentSkillUseId: SkillUseId,
): DecrementEffectDurationsResult {
  return decrementDurations(
    units,
    "SKILL_USE",
    (effect) =>
      effect.duration.definition.timeLimit?.countTriggerSkillUse !== true &&
      effect.duration.grantedSkillUseId !== currentSkillUseId &&
      isOwnedBy(effect, actingUnitId),
  );
}

/**
 * `timeLimit.countGrantSkillUse`: スキル使用`endingSkillUseId`の効果処理を終えたとき、
 * 完了イベント（`SkillUseCompleted`/`PassiveResolved`等）の発行前に呼ぶ。その使用中に
 * 付与された`countGrantSkillUse`の効果だけを、行動者・ownerを問わず1減らす。
 * 完了イベントを契機にするPSや次の行動へ「このスキル中のみ」の補正を持ち越さないため、
 * 完了後の`decrementSkillUseEffectDurations`より前に置く（そちらは付与した使用の分を
 * 減らさないので二重には減らない）。0になったインスタンスの失効は呼び出し側の責務。
 */
export function decrementGrantingSkillUseDurations(
  units: readonly BattleUnit[],
  endingSkillUseId: SkillUseId,
): DecrementEffectDurationsResult {
  return decrementDurations(units, "SKILL_USE", (effect) =>
    endsWithSkillUse(effect, endingSkillUseId),
  );
}

/**
 * `countGrantSkillUse`は付与したスキル使用、`countTriggerSkillUse`は契機のスキル使用
 * （原因イベントがスキル使用に属さず結びつく先が無ければ、付与したスキル使用）の終了で減らす。
 */
function endsWithSkillUse(effect: AppliedEffect, endingSkillUseId: SkillUseId): boolean {
  const timeLimit = effect.duration.definition.timeLimit;
  if (timeLimit?.countGrantSkillUse === true) {
    return effect.duration.grantedSkillUseId === endingSkillUseId;
  }
  if (timeLimit?.countTriggerSkillUse === true) {
    return (
      (effect.duration.triggerSkillUseId ?? effect.duration.grantedSkillUseId) === endingSkillUseId
    );
  }
  return false;
}

/** `reapplySkillUseDurationDecrement`が対象を指定するための最小限のキー。 */
export interface SkillUseDurationDecrementTarget {
  readonly battleUnitId: BattleUnitId;
  readonly effectInstanceId: EffectInstanceId;
}

/**
 * TGT-004フェーズ3（Issue #167）: `decrementSkillUseEffectDurations`
 * が連鎖解決前のunitsスナップショットから決定した対象（`battleUnitId`+
 * `effectInstanceId`のキーだけ）を、連鎖解決後のunitsへ実際に1減算として適用
 * する。`08_ドメインイベント.md`「イベント発行と処理」の順序契約（原因イベント
 * 自身のPS/Memory候補を直ちに解決してから、子イベントを発生順に処理する）を
 * 満たすため、`SkillUseCompleted`/`PassiveResolved`自身のPS連鎖解決を終えて
 * から期間減算を行う必要がある。しかしその連鎖解決前のunitsスナップショットから
 * 対象を決定しないと、連鎖中に新たに付与された別の`SkillUseId`を持つ
 * `SKILL_USE`効果まで「直前の使用分」として誤って減算・即時失効させてしまう。
 * そのため呼び出し側は「連鎖解決前のunitsで対象（キーのみ）を決定→連鎖解決後の
 * unitsへこの関数で実際に減算」という2段階に分ける。
 *
 * 減算量（before/after）は連鎖解決前のスナップショット値を使い回さず、この
 * 関数へ渡された`units`（連鎖解決後の現在値）から都度再計算する — 同じowner
 * に属する独立した「1回のスキル使用
 * 完了」（この完了イベント自身の連鎖の中で反応した子PS自身の完了など）が、
 * 連鎖解決中に同じインスタンスを既に1減算している場合があるため——古い
 * スナップショット値をそのまま設定すると、子PSが既に適用した減算を上書きし、
 * 2回分の減算のうち1回を消してしまう。対象インスタンスが連鎖解決中に既に
 * 除去されていた場合、または`timeLimitRemaining`を持たない場合は無視する。
 */
export function reapplySkillUseDurationDecrement(
  units: readonly BattleUnit[],
  targets: readonly SkillUseDurationDecrementTarget[],
): DecrementEffectDurationsResult {
  if (targets.length === 0) {
    return { units, changes: [] };
  }
  const targetInstanceIdsByUnit = new Map<BattleUnitId, Set<EffectInstanceId>>();
  for (const target of targets) {
    const instanceIds =
      targetInstanceIdsByUnit.get(target.battleUnitId) ?? new Set<EffectInstanceId>();
    instanceIds.add(target.effectInstanceId);
    targetInstanceIdsByUnit.set(target.battleUnitId, instanceIds);
  }
  const changes: EffectDurationChange[] = [];
  const nextUnits = units.map((unit) => {
    const instanceIds = targetInstanceIdsByUnit.get(unit.battleUnitId);
    if (instanceIds === undefined) {
      return unit;
    }
    let changedInUnit = false;
    const nextEffects = unit.appliedEffects.map((effect) => {
      if (
        !instanceIds.has(effect.effectInstanceId) ||
        effect.duration.timeLimitRemaining === undefined
      ) {
        return effect;
      }
      const before = effect.duration.timeLimitRemaining;
      const after = before - 1;
      changes.push({
        battleUnitId: unit.battleUnitId,
        effectInstanceId: effect.effectInstanceId,
        unit: "SKILL_USE",
        before,
        after,
      });
      changedInUnit = true;
      return { ...effect, duration: { ...effect.duration, timeLimitRemaining: after } };
    });
    return changedInUnit ? { ...unit, appliedEffects: nextEffects } : unit;
  });
  return { units: nextUnits, changes };
}

/**
 * R-EFF-06「ターン単位期間の減算」: ターン終了時に1度だけ呼ぶ。行動単位と
 * 異なり、ターン終了は特定ユニットの行動に紐付かないトップレベルの契機の
 * ため、`timeLimit.owner`に関わらず全ユニットのターン単位効果を対象にする
 * （production Catalogの`TURN`単位行はいずれも`owner`を指定しない、
 * `06_戦闘状態遷移.md` TURN_ENDING #5も owner を区別しない）。今回終了した
 * ターン中に付与されたもの（`grantedTurnNumber === currentTurnNumber`）は
 * 除く（`timeLimit.countGrantTurn`を宣言したものは除かない）。0になった
 * インスタンスの除去・失効処理は呼び出し側の責務。
 */
export function decrementTurnEffectDurations(
  units: readonly BattleUnit[],
  currentTurnNumber: number,
): DecrementEffectDurationsResult {
  return decrementDurations(
    units,
    "TURN",
    (effect) => !isSkippedAtGrantTurnEnd(effect.duration, currentTurnNumber),
  );
}

/** R-EFF-06 #2: 付与ターンの終了時は減算しない。`countGrantTurn`はその例外。 */
export function isSkippedAtGrantTurnEnd(
  duration: EffectDurationState,
  currentTurnNumber: number,
): boolean {
  return (
    duration.grantedTurnNumber === currentTurnNumber &&
    duration.definition.timeLimit?.countGrantTurn !== true
  );
}

/** `consumption.kind`ごとの1消費結果。 */
export interface ConsumptionChange {
  readonly battleUnitId: BattleUnitId;
  readonly effectInstanceId: EffectInstanceId;
  readonly kind: ConsumptionKind;
  readonly before: number;
  readonly after: number;
}

export interface ConsumeEffectDurationsResult {
  readonly units: readonly BattleUnit[];
  readonly changes: readonly ConsumptionChange[];
}

/**
 * R-HIT-04（M7-018、Issue #272）: 回避効果（`EVASION`/
 * `HIT_EVASION`）の`INCOMING_HIT`消費は、R-EFF-07の一般規則（命中がMISSでなく
 * 確定した時点）ではなく「自身が回避を成立させた被ヒット」でだけ起きる。
 * つまり同じkindでありながら消費契機が逆で、確率判定に失敗した回避や、
 * 必中（R-HIT-05）で発動しなかった回避は残数を失ってはならない
 * （production定義の`ACT_STELLA_STATUE_AS2_SELF_EVASION`は確率0.6のため、
 * 実戦で毎回起こりうる）。回避成立時の消費は
 * `damage-application-service.ts`が`effectInstanceId`を明示して行うため、
 * インスタンス指定のない一括消費からは常に除外する。
 */
function isHitCountEvasionStatus(effect: AppliedEffect): boolean {
  return effect.statusKind === "EVASION" || effect.statusKind === "HIT_EVASION";
}

/**
 * R-DMG-07: 閾値付き被ダメージ軽減も回避と同じ消費契機の反転を持つ —— 消費は
 * 「命中確定した被ヒット」ではなく「自身が実際に軽減を適用したヒット」でだけ起きる
 * （閾値未満のヒットで残数を失ってはならない）。適用時の消費は
 * `damage-application-service.ts`が`effectInstanceId`を明示して行うため、
 * インスタンス指定のない一括消費からは常に除外する。
 */
function isThresholdGatedDamageModifier(effect: AppliedEffect): boolean {
  return effect.damageModifier?.damageThreshold !== undefined;
}

/**
 * R-EFF-07: `consumption.onlyWhenConditionMet`を宣言した条件付き補正も、消費契機が
 * 「補正の条件が成立したヒット」に限られる。成立の判定は補正の合成（R-DMG-04）と同じ
 * 時点で行う必要があり、成立したインスタンスを`damage-application-service.ts`が
 * `effectInstanceId`を明示して消費するため、インスタンス指定のない一括消費からは除外する。
 */
function isConditionGatedConsumption(effect: AppliedEffect): boolean {
  return effect.duration.definition.consumption?.onlyWhenConditionMet === true;
}

/**
 * R-EFF-07「消費条件」: `ownerUnitId`が`kind`に該当する事象（次の攻撃・被ヒット等）
 * に到達したときに呼ぶ。`consumption`は`timeLimit`と異なり、常に効果を保持する
 * ユニット自身（`effect.targetUnitId`、`AppliedEffect`は常に対象側の`appliedEffects`
 * に保持される）を「効果owner」とする — `timeLimit.owner`のようなEFFECT_SOURCE/
 * BATTLEの切り替えは存在しない（`consumption`はDurationDefinition上で`timeLimit`
 * から独立したフィールドであり、`owner`を持たない）。`consumptionRemaining`が
 * 0より大きい、`kind`が一致するインスタンスだけを1減らす。0になったインスタンス
 * の除去・失効処理は呼び出し側の責務。
 *
 * R-HIT-04（M7-018、Issue #272）: `effectInstanceId`を指定すると、そのインスタンス
 * 1件だけへ消費を限定する。Nヒット回避は「回避を成立させたインスタンス自身」を
 * 回避した被ヒットで消費するが、同じ対象が持つ他の`INCOMING_HIT`消費効果は
 * R-EFF-07の一般規則どおり命中確定でしか消費しないため、owner+kindだけでは
 * 対象を絞れない。逆向きの除外も同時に必要になる — `isHitCountEvasionStatus`を
 * 参照。
 *
 * `attackDamageType`は消費の契機になった攻撃のダメージタイプ。`consumption.damageType`を
 * 宣言した効果は、それと一致する攻撃でだけ消費する。
 */
export function consumeEffectDurations(
  units: readonly BattleUnit[],
  ownerUnitId: BattleUnitId,
  kind: ConsumptionKind,
  effectInstanceId?: EffectInstanceId,
  attackDamageType?: DamageType,
): ConsumeEffectDurationsResult {
  const changes: ConsumptionChange[] = [];
  const nextUnits = units.map((battleUnit) => {
    if (battleUnit.battleUnitId !== ownerUnitId) {
      return battleUnit;
    }
    let changedInUnit = false;
    const nextEffects = battleUnit.appliedEffects.map((effect) => {
      const consumption = effect.duration.definition.consumption;
      if (
        consumption?.kind !== kind ||
        (consumption.damageType !== undefined && consumption.damageType !== attackDamageType) ||
        (effectInstanceId !== undefined
          ? effect.effectInstanceId !== effectInstanceId
          : isConditionGatedConsumption(effect) ||
            (kind === "INCOMING_HIT" &&
              (isHitCountEvasionStatus(effect) || isThresholdGatedDamageModifier(effect)))) ||
        effect.duration.consumptionRemaining === undefined ||
        effect.duration.consumptionRemaining <= 0
      ) {
        return effect;
      }
      const before = effect.duration.consumptionRemaining;
      const after = before - 1;
      changes.push({
        battleUnitId: battleUnit.battleUnitId,
        effectInstanceId: effect.effectInstanceId,
        kind,
        before,
        after,
      });
      changedInUnit = true;
      return { ...effect, duration: { ...effect.duration, consumptionRemaining: after } };
    });
    return changedInUnit ? { ...battleUnit, appliedEffects: nextEffects } : battleUnit;
  });
  return { units: nextUnits, changes };
}

/**
 * `timeLimit.countTriggerSkillUse`: 契機のスキル使用に結びついた効果は、そのスキル使用の
 * ヒットにだけ効く。別のスキル使用・スキル使用の外のヒットからは、補正の合成（R-DMG-04、
 * `NON_STACKABLE`の選択より前）にも攻撃単位の消費（R-EFF-07）にも現れない。
 */
export function isHiddenFromSkillUse(
  effect: AppliedEffect,
  skillUseId: SkillUseId | undefined,
): boolean {
  if (effect.duration.definition.timeLimit?.countTriggerSkillUse !== true) {
    return false;
  }
  const bound = effect.duration.triggerSkillUseId;
  return bound === undefined || bound !== skillUseId;
}
