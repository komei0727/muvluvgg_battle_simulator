import type { DamageType } from "../../catalog/definitions/catalog-enums.js";
import type { EffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type {
  ActionId,
  DomainEventId,
  EffectInstanceId,
  ResolutionScopeId,
  SkillUseId,
} from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";
import { truncateFraction } from "../model/resource-gauge.js";
import {
  exactIntegerSum,
  exactOnePlusSumAtLeastZero,
  exactRatioIsOne,
  exactRatioToNumber,
  floorDivideByRatio,
  floorTimesRatio,
  timesRatioIsAtMost,
  type ExactRatio,
} from "../../shared/decimal-sum.js";
import type { AppliedEffect, ShieldState } from "../model/applied-effect.js";
import { selectEffectiveInstances } from "../model/effective-effect-selector.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { EventRecorder } from "../events/event-recorder.js";
import type { ShieldConsumptionReason } from "../events/domain-event.js";
import { toEffectSnapshot, type EffectSnapshot, type ValueChange } from "../events/state-delta.js";

/**
 * `05_ドメインモデル.md`「ShieldState」/`10_API設計.md`「ShieldStateResponse」:
 * 物理・EN・タイプなしの3プール。R-SHD-01第3項のとおり実体はインスタンス
 * （`AppliedEffect.shield`）側にあり、この型はそこからの導出値である。
 */
export interface ShieldPools {
  readonly physical: number;
  readonly energy: number;
  readonly untyped: number;
}

export const EMPTY_SHIELD_POOLS: ShieldPools = { physical: 0, energy: 0, untyped: 0 };

/** 1つのシールドインスタンスが1回の減少（吸収または漸減）で失った残量。 */
export interface ShieldInstanceChange {
  readonly effectInstanceId: EffectInstanceId;
  readonly before: number;
  readonly after: number;
}

/**
 * `08_ドメインイベント.md`「ShieldConsumed payload」が要求する**プール単位**の変化。
 *
 * `poolBefore`/`poolAfter`は、この減少で変化しなかった同タイプのインスタンスも
 * 含めたプール合計である（R-SHD-01「同じタイプのシールド付与値を加算する」）。
 * 変化したインスタンスの合計だけを載せると、同タイプのシールドが `10 + 50` あり
 * 5だけ吸収した場合に `before: 10 / after: 5` という「プールの前後値」ではない
 * 値を公開してしまう。
 */
export interface ShieldPoolChange {
  readonly battleUnitId: BattleUnitId;
  /** `null`はタイプなしシールドプール。 */
  readonly shieldType: DamageType | null;
  readonly poolBefore: number;
  readonly poolAfter: number;
  /**
   * 受け止めたダメージ量（ダメージの単位）。シールド被ダメージ補正（R-SHD-04）が無ければ
   * プールの減少量（`poolBefore - poolAfter`）と一致する。
   */
  readonly absorbed: number;
  /**
   * R-SHD-04: このプールの減少に掛けた倍率。正確な倍率がちょうど1（補正が無い・相殺した）
   * なら持たない。値は公開用に丸めたもので、binary64の最大値を超える倍率は最大値に留める。
   */
  readonly shieldDamageMultiplier?: number;
  readonly instances: readonly ShieldInstanceChange[];
  /** 残量が0になったインスタンス。呼び出し側がR-SHD-01の個別消滅として失効させる。 */
  readonly depletedEffectInstanceIds: readonly EffectInstanceId[];
}

export interface ShieldPoolAbsorption {
  readonly absorbed: number;
  /**
   * R-DMG-03: シールド無視が無ければこのプールがさらに受け止めた量（ダメージの単位）。
   * ヒット前の残量で無視なしの吸収量を求め、実際の吸収量を引く（R-SHD-04の倍率も同じ規則で
   * 掛ける）。呼び出し側は、HPへ通った量とこの値の合計の小さい方を「無視がなければ受け止め
   * られた量」（`hpDirectDamage`）とする。
   */
  readonly ignoredAbsorbable: number;
  /** 吸収を反映した`appliedEffects`。吸収が起きなければ入力と同一参照を返す。 */
  readonly appliedEffects: readonly AppliedEffect[];
  /** 吸収量が0（＝プールが空、または残ダメージが0）なら`undefined`。 */
  readonly change?: ShieldPoolChange;
}

/**
 * R-SHD-01: シールドを保持する`AppliedEffect`だけを付与順のまま返す。
 * `duplicate: true`固定で付与する（`effect-action-group-resolver.ts`）ため
 * R-EFF-05の最強選択（重複なしグループの絞り込み）は関与せず、残存インスタンスは
 * すべて有効である。残量0のインスタンスは失効済みとして扱い、除去が完了する前に
 * 参照された場合でも合計へ含めない。
 */
function shieldInstances<T extends { readonly shield?: ShieldState }>(
  effects: readonly T[],
): readonly T[] {
  return effects.filter((effect) => effect.shield !== undefined && effect.shield.remaining > 0);
}

/**
 * R-SHD-01「同じタイプのシールド付与値を加算する」: 有効なインスタンスからプール
 * 合計を導く。`AppliedEffect`（Domain）と`EffectSnapshot`（状態スナップショット・
 * StateDelta共通の外部公開形）の双方から同じ導出を共有できるよう、`shield`だけを
 * 要求する構造型を受け取る — `10_API設計.md`「ShieldStateResponse」を組み立てる
 * Response Mapperは`BattleUnit`ではなくスナップショットを持つため。
 */
export function shieldPoolsOf(effects: readonly { readonly shield?: ShieldState }[]): ShieldPools {
  let physical = 0;
  let energy = 0;
  let untyped = 0;
  for (const effect of shieldInstances(effects)) {
    const shield = effect.shield!;
    if (shield.shieldType === "PHYSICAL") {
      physical += shield.remaining;
    } else if (shield.shieldType === "EN") {
      energy += shield.remaining;
    } else {
      untyped += shield.remaining;
    }
  }
  return { physical, energy, untyped };
}

/**
 * R-SHD-04: 保持者のシールドが受けるダメージの倍率 `max(0, 1 + Σ補正)`。
 * `APPLY_SHIELD_DAMAGE_MOD`（`isShieldDamageModifier`）のうちR-EFF-05で有効な
 * インスタンス（重複なしは同種の最強1件、重複ありはすべて）の`magnitude`を合算する。
 *
 * R-EFF-07: 同じstepの別の攻撃が使い切って失効を待っている補正
 * （`excludedEffectInstanceIds`）は、最強選択の前に除く。除かずに選ぶと、使い切った
 * 補正が同じグループの残っている補正を押しのけたまま、この攻撃にも掛かってしまう。
 *
 * 補正は10進で合計し、整数との積・商を正確に切り捨てる（R-NUM-02と同じ扱い）。binary64の
 * 演算では`1000 × 1.2`が1200を下回り得る一方、誤差を許容幅で吸収すると`1 − 2^-53`のような
 * 実在する端数まで繰り上がり、巨大な補正では積が`Infinity`へ溢れるためである。
 */
function composeExactShieldDamageMultiplier(
  holder: BattleUnit,
  excludedEffectInstanceIds: ReadonlySet<EffectInstanceId>,
): ExactRatio {
  const modifiers = holder.appliedEffects.filter(
    (effect) =>
      effect.isShieldDamageModifier === true &&
      !excludedEffectInstanceIds.has(effect.effectInstanceId),
  );
  const effective = selectEffectiveInstances(modifiers);
  return exactOnePlusSumAtLeastZero(
    modifiers
      .filter((effect) => effective.has(effect.effectInstanceId))
      .map((effect) => effect.magnitude),
  );
}

/** {@link composeExactShieldDamageMultiplier}を表示用の`number`で返す。 */
export function composeShieldDamageMultiplier(
  holder: BattleUnit,
  excludedEffectInstanceIds: ReadonlySet<EffectInstanceId> = new Set(),
): number {
  return exactRatioToNumber(composeExactShieldDamageMultiplier(holder, excludedEffectInstanceIds));
}

/**
 * R-SHD-04: シールド無視が無いときに、残量`usable`のプールが`amount`から受け止める量。
 * `amount × m ≤ usable`なら全量、超えれば`切り捨て(usable ÷ m)`、倍率0なら全量。
 */
function absorbableWithoutIgnore(amount: number, usable: bigint, multiplier: ExactRatio): number {
  if (multiplier.numerator === 0n || timesRatioIsAtMost(amount, multiplier, usable)) {
    return amount;
  }
  return Number(floorDivideByRatio(usable, multiplier));
}

/**
 * R-SHD-02: `shieldType`が選ぶ**1つのプール**から`amount`まで吸収する。
 *
 * R-SHD-02の適用順（タイプあり→タイプなし→サブユニット→HP）そのものは
 * 呼び出し側（`damage-application-service.ts`）が順に駆動する。プール1つを単位に
 * したのは、`08_ドメインイベント.md`が要求する「各FACTイベントに対応するPS/Memory
 * 候補を直ちに解決する」を満たすため — プールごとに `減少 → ShieldConsumed →
 * 連鎖解決 → 枯渇分の失効` を完了してから次のプールへ進む必要がある。
 * まとめて吸収してから通知すると、タイプありプールの
 * `ShieldConsumed`に反応するPSが、まだ未処理のはずのタイプなしプールとHPまで
 * 変更済みの状態を観測してしまう。
 *
 * R-SHD-04の倍率`m`は、プール単位で1回だけ掛けて切り捨てる（R-SHD-01の加算プール）。
 * プールのうち、このヒットで機能分を持つインスタンス（シールド無視が無ければすべて）だけが
 * 吸収に参加し、その残量の合計を`S`とする。
 * 1. 受け止める量`T`を先に決める。シールド無視（R-DMG-03）があれば、上限は各インスタンスの
 *    機能分の合計（倍率0でもこの上限は残る）
 * 2. `T × m ≤ S`なら`T`を全量受け止め、参加したインスタンスは合計`切り捨て(T × m)`減る
 * 3. 収まらなければ参加したインスタンスは割れ（残量0）、受け止めるのは`切り捨て(S ÷ m)`
 * 4. `m = 0`なら`T`を受け止め、減らない
 *
 * 減少量は、参加したインスタンスへ付与順の古い順に配る。各インスタンスにはまず自分が
 * 受け止めた量に倍率を掛けた分（切り捨て）を割り当て、端数の合計で生じた残りを古い順に
 * 足す。機能分が0のインスタンスは吸収に参加していないため配らない（配ると、受け止めて
 * いないシールドとその連動効果が失効し得る）。倍率1では受け止めた量＝減少量となり、
 * R-DMG-03の「吸収体が失うのは実際に吸収した量だけ」と一致する。R-SHD-01/R-SHD-02は
 * プール内のどのインスタンスから先に減らすかを規定しないため、R-EFF-02 #3「優先順が
 * 未指定の場合は付与順の古い順」と同じ既定を採る — 個別消滅条件を持つインスタンスの
 * 失効順を、Setの反復順のような不安定な基準に委ねないため。
 *
 * 「対応しないタイプありシールドへダメージを適用しない」（R-SHD-02末尾）は、
 * 呼び出し側がヒットの`damageType`と一致するプールしか選ばないことで満たす。
 */
export function absorbFromShieldPool(
  target: BattleUnit,
  amount: number,
  shieldType: DamageType | null,
  /**
   * R-EFF-07: このヒットの攻撃では使わないインスタンス（同じstepの別の攻撃が使い切り、
   * 失効を待っているシールド・シールド被ダメージ補正）。プール合計（`poolBefore`）には
   * 含めたまま、吸収と倍率の合成からだけ外す。
   */
  excludedEffectInstanceIds: ReadonlySet<EffectInstanceId> = new Set(),
  /** R-DMG-03: このヒットのシールド無視率。各インスタンスの機能分を決める。 */
  shieldIgnoreRate = 0,
): ShieldPoolAbsorption {
  const exactMultiplier = composeExactShieldDamageMultiplier(target, excludedEffectInstanceIds);
  const remainingOf = (index: number): number => target.appliedEffects[index]!.shield!.remaining;
  const usableIndices: number[] = [];
  target.appliedEffects.forEach((effect, index) => {
    const shield = effect.shield;
    if (
      shield !== undefined &&
      shield.remaining > 0 &&
      shield.shieldType === shieldType &&
      !excludedEffectInstanceIds.has(effect.effectInstanceId)
    ) {
      usableIndices.push(index);
    }
  });
  // 残量は1枚ずつ有限でも、合計はbinary64で溢れ得るため整数のまま足す。
  const usable = exactIntegerSum(usableIndices.map(remainingOf));
  if (amount <= 0 || usable <= 0n) {
    return { absorbed: 0, ignoredAbsorbable: 0, appliedEffects: target.appliedEffects };
  }

  // 1. 機能分を持つインスタンスが、付与順に機能分まで受け止める量を割り当てる。シールド無視が
  //    無ければ受け止め量の上限は残量と倍率だけで決まる（手順3）ため、ここでは制限しない。
  const shareOf = (index: number): number =>
    shieldIgnoreRate > 0
      ? functioningShare(remainingOf(index), shieldIgnoreRate)
      : Number.POSITIVE_INFINITY;
  const participantIndices = usableIndices.filter((index) => shareOf(index) > 0);
  const participating = exactIntegerSum(participantIndices.map(remainingOf));
  const takenByIndex = new Map<number, number>();
  let candidate = 0;
  for (const index of participantIndices) {
    if (candidate >= amount) {
      break;
    }
    const taken = Math.min(amount - candidate, shareOf(index));
    takenByIndex.set(index, taken);
    candidate += taken;
  }

  // 2〜4. 参加したインスタンス全体で受け止め量と減少量を確定する。減少量は残量と同じく
  //    binary64で溢れ得るため、各インスタンスへ配り終えるまで整数のまま扱う。
  const remainingBigOf = (index: number): bigint => BigInt(remainingOf(index));
  let absorbed: number;
  const drainByIndex = new Map<number, bigint>();
  if (exactMultiplier.numerator === 0n) {
    absorbed = candidate;
  } else if (timesRatioIsAtMost(candidate, exactMultiplier, participating)) {
    absorbed = candidate;
    let drainLeft = floorTimesRatio(candidate, exactMultiplier);
    for (const [index, taken] of takenByIndex) {
      const drain = minBigInt(
        remainingBigOf(index),
        drainLeft,
        floorTimesRatio(taken, exactMultiplier),
      );
      drainByIndex.set(index, drain);
      drainLeft -= drain;
    }
    for (const index of participantIndices) {
      if (drainLeft <= 0n) {
        break;
      }
      const assigned = drainByIndex.get(index) ?? 0n;
      const extra = minBigInt(remainingBigOf(index) - assigned, drainLeft);
      if (extra > 0n) {
        drainByIndex.set(index, assigned + extra);
        drainLeft -= extra;
      }
    }
  } else {
    absorbed = Number(floorDivideByRatio(participating, exactMultiplier));
    for (const index of participantIndices) {
      drainByIndex.set(index, remainingBigOf(index));
    }
  }

  // R-DMG-03: ヒット前の残量で無視が無い場合に受け止めた量との差を、無視で通した量とする。
  const ignoredAbsorbable = Math.max(
    0,
    absorbableWithoutIgnore(amount, usable, exactMultiplier) - absorbed,
  );
  const drainedTotal = [...drainByIndex.values()].reduce((sum, drain) => sum + drain, 0n);
  if (absorbed === 0 && drainedTotal === 0n) {
    return { absorbed: 0, ignoredAbsorbable, appliedEffects: target.appliedEffects };
  }
  const poolBefore = exactPoolTotalOf(target.appliedEffects, shieldType);
  const instances: ShieldInstanceChange[] = [];
  const depleted: EffectInstanceId[] = [];
  const appliedEffects = target.appliedEffects.map((effect, index) => {
    const drain = drainByIndex.get(index);
    // 倍率0で受け止めただけのインスタンスも、減少0の変化として載せる。
    if (drain === undefined && !takenByIndex.has(index)) {
      return effect;
    }
    const shield = effect.shield!;
    const after = Number(BigInt(shield.remaining) - (drain ?? 0n));
    instances.push({ effectInstanceId: effect.effectInstanceId, before: shield.remaining, after });
    if (after === 0) {
      depleted.push(effect.effectInstanceId);
    }
    return { ...effect, shield: { ...shield, remaining: after } };
  });

  return {
    absorbed,
    ignoredAbsorbable,
    appliedEffects,
    change: {
      battleUnitId: target.battleUnitId,
      shieldType,
      poolBefore: toPublicPoolTotal(poolBefore),
      poolAfter: toPublicPoolTotal(poolBefore - drainedTotal),
      absorbed,
      ...(exactRatioIsOne(exactMultiplier)
        ? {}
        : { shieldDamageMultiplier: exactRatioToNumber(exactMultiplier) }),
      instances,
      depletedEffectInstanceIds: depleted,
    },
  };
}

/** `shieldType`が選ぶプール（`null`はタイプなし）の合計残量を、溢れないよう整数で求める。 */
function exactPoolTotalOf(
  effects: readonly { readonly shield?: ShieldState }[],
  shieldType: DamageType | null,
): bigint {
  return exactIntegerSum(
    shieldInstances(effects)
      .filter((effect) => effect.shield!.shieldType === shieldType)
      .map((effect) => effect.shield!.remaining),
  );
}

/**
 * `ShieldConsumed`の`before`/`after`へ載せるプール合計。公開形式は整数型のため、
 * 正確に表せる最大の整数（`Number.MAX_SAFE_INTEGER`）を超える合計はその値に留める。
 * 各インスタンスの正確な残量は状態差分（`stateDelta`）が運ぶ。
 */
function toPublicPoolTotal(total: bigint): number {
  return total > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(total);
}

function minBigInt(first: bigint, ...rest: readonly bigint[]): bigint {
  return rest.reduce((min, value) => (value < min ? value : min), first);
}

/**
 * R-DMG-03／Q-SRV-01: シールド無視を受けた吸収体（シールド・サブユニット）1つが、
 * 1ヒットで受け止められる上限（機能分）。`切り捨て(残量 × (1 − 無視率))`。
 *
 * 無視された分はHPへ直通するのではなく、吸収体に残る。機能分を超えたダメージだけが
 * 次の吸収先・HPへ進み、吸収体が失うのは実際に吸収した量（最大で機能分）だけである。
 * 多段攻撃の次のヒットは、その時点の残量に改めて無視率を掛ける。同じプールに複数の
 * インスタンスがあれば1つずつ機能分を求める。
 *
 * 無視率は貫通の合成（`1 - Π(1 - 各無視率)`）で2進小数にならない値を取り得るため、
 * 整数の機能分がわずかに下回って1減らないよう、切り捨ての前に微小な許容を足す。
 */
export function functioningShare(remaining: number, shieldIgnoreRate: number): number {
  if (shieldIgnoreRate <= 0) {
    return remaining;
  }
  if (shieldIgnoreRate >= 1) {
    return 0;
  }
  return Math.max(0, truncateFraction(remaining * (1 - shieldIgnoreRate) + 1e-9));
}

export interface ShieldConsumedContext {
  readonly recorder: EventRecorder;
  readonly turnNumber: number;
  readonly cycleNumber: number;
  readonly actionId?: ActionId;
  readonly skillUseId?: SkillUseId;
  readonly resolutionScopeId: ResolutionScopeId;
  readonly rootEventId: DomainEventId;
}

/** `reason: DAMAGE_ABSORPTION`のときだけ持つ、この吸収が属するヒットの識別。 */
export interface ShieldConsumedHitContext {
  readonly effectActionDefinitionId: EffectActionDefinitionId;
  readonly hitIndex: number;
}

/**
 * `08_ドメインイベント.md`「ShieldConsumed payload」: 減少した**1プール**につき
 * 1件発行する。呼び出し側は、このイベントを発行した直後にPS/Memoryの即時連鎖を
 * 解決し、枯渇したインスタンスを失効させてから次のプール・次の適用先へ進む。
 *
 * `holder`は変化を適用した**後**の状態を渡す（`emitEffectDurationReducedEvents`と
 * 同じ規約）。`before`スナップショットは`shield.remaining`だけを変化前の値へ
 * 差し替えて構築し、`isEffective`は現在の状態から1回だけ導出する — シールド残量の
 * 増減はR-EFF-05の採用可否を変えない（付与は常に`duplicate: true`）。
 */
export function emitShieldConsumed(
  context: ShieldConsumedContext,
  holder: BattleUnit,
  change: ShieldPoolChange,
  reason: ShieldConsumptionReason,
  parentEventId: DomainEventId,
  hitContext?: ShieldConsumedHitContext,
): DomainEventId {
  const effectiveIds = selectEffectiveInstances(holder.appliedEffects);
  const effects: Record<EffectInstanceId, ValueChange<EffectSnapshot | undefined>> = {};
  for (const instance of change.instances) {
    // 変化後のインスタンスは、枯渇（`after === 0`）でこの直後に失効させる場合でも
    // まだ`holder.appliedEffects`に残っている（除去は`EffectExpired`が行う）。
    const effect = holder.appliedEffects.find(
      (candidate) => candidate.effectInstanceId === instance.effectInstanceId,
    )!;
    const afterSnapshot = toEffectSnapshot(effect, effectiveIds.has(instance.effectInstanceId));
    effects[instance.effectInstanceId] = {
      before: { ...afterSnapshot, shield: { ...effect.shield!, remaining: instance.before } },
      after: afterSnapshot,
    };
  }
  const consumed = context.recorder.record({
    eventType: "ShieldConsumed",
    category: "FACT",
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
    ...(context.skillUseId !== undefined ? { skillUseId: context.skillUseId } : {}),
    resolutionScopeId: context.resolutionScopeId,
    parentEventId,
    rootEventId: context.rootEventId,
    sourceUnitId: holder.battleUnitId,
    targetUnitIds: [holder.battleUnitId],
    payload: {
      ...(hitContext !== undefined
        ? {
            effectActionDefinitionId: hitContext.effectActionDefinitionId,
            hitIndex: hitContext.hitIndex,
          }
        : {}),
      battleUnitId: holder.battleUnitId,
      reason,
      shieldType: change.shieldType,
      before: change.poolBefore,
      after: change.poolAfter,
      absorbed: change.absorbed,
      ...(change.shieldDamageMultiplier !== undefined
        ? { shieldDamageMultiplier: change.shieldDamageMultiplier }
        : {}),
    },
    stateDelta: { units: { [holder.battleUnitId]: { effects } } },
  });
  return consumed.eventId;
}

/**
 * `ShieldDecayDefinition.owner`を具体的なユニットIDへ解決する（`applied-effect-
 * duration.ts`の`resolveTimeLimitOwnerUnitId`と同じ規約・同じ既定`EFFECT_TARGET`）。
 * 漸減の契機はR-EFF-04の行動単位期間と同じCOMPLETINGタイミングを共有するため、
 * 「誰の行動で減らすか」の解決規則も共有する。
 */
function resolveDecayOwnerUnitId(effect: AppliedEffect): BattleUnitId | "BATTLE" {
  const owner = effect.shield?.decay?.owner ?? "EFFECT_TARGET";
  if (owner === "BATTLE") {
    return "BATTLE";
  }
  return owner === "EFFECT_SOURCE" ? (effect.sourceUnitId ?? "BATTLE") : effect.targetUnitId;
}

export interface ShieldDecayResult {
  readonly units: readonly BattleUnit[];
  /** 変化したプールの差分。漸減対象が無ければ`undefined`。 */
  readonly change?: ShieldPoolChange;
}

/**
 * `SHIELD_DECAY_OVER_TIME`（DMG-004、Issue #194、R-SHD-01）: `actingUnitId`が1つの
 * 行動を完了したとき、`holderUnitId`が保持する`shieldType`プールの漸減を解決する。
 * `decay.owner`が解決するユニットが`actingUnitId`と一致する（`BATTLE`はどの
 * ユニットの行動でも一致する）インスタンスの残量を
 * `切り捨て(付与時最大値 × decay.ratio)`だけ減らす。raw原文の例は
 * `SKL_SHIRANA_LUCKY_EX`「シールドは1行動に付き最大値の25%減少する」。
 *
 * 減少量の基準を**付与時最大値**（`magnitude`）に置くのは原文が「最大値の25%」と
 * 明示しているためで、残量に対する等比減衰ではない（4行動でちょうど枯渇する）。
 * R-NUM-02の一般規約どおり切り捨てるが、`ratio > 0`なら最低1は減らす — 切り捨てで
 * 0になると漸減が永久に進まず、`decay`の宣言が無意味になるため。
 *
 * 保持者ではなく**保持者×プール**を1回の単位にする。
 * 保持者の全プールをまとめて減らしてから順にイベントを発行すると、最初の
 * `ShieldConsumed`の時点で後続プールも既に漸減済みになり、`08_ドメインイベント.md`
 * の「保持者→プールの単位で、減少→通知→失効を完了してから次へ進む」契約を
 * 満たせない。加えて、最初のイベントのPS/Memory連鎖が後続プールの効果を解除すると
 * 事前に集めた差分が古くなり、`emitShieldConsumed`が存在しないインスタンスを
 * 参照して失敗し得る。呼び出し側は`shieldDecayPools`で得た並びに沿って、
 * そのつど最新の`units`からこの関数を呼び直す。
 *
 * `decrementActionEffectDurations`と同じく、0になったインスタンスをこの関数自身は
 * 除去しない（`EffectExpired`発行・除去・カスケードは呼び出し側の責務）。
 * シールドを付与した行動そのものの完了では減らさない（`ShieldState.grantedActionId`）。
 * 「1行動に付き」は付与後の行動から数え、付与したEX自身の終了で最大値を割り込ませない。
 */
export function decayActionShields(
  units: readonly BattleUnit[],
  actingUnitId: BattleUnitId,
  holderUnitId: BattleUnitId,
  shieldType: DamageType | null,
  currentActionId?: ActionId,
): ShieldDecayResult {
  const holder = units.find((unit) => unit.battleUnitId === holderUnitId);
  if (holder === undefined) {
    return { units };
  }
  // プール合計（`ShieldConsumed.before`）は、漸減しないインスタンスも含めた
  // 変化前の総量である。
  const poolBefore = exactPoolTotalOf(holder.appliedEffects, shieldType);
  const instances: ShieldInstanceChange[] = [];
  const depleted: EffectInstanceId[] = [];
  let absorbed = 0;
  let drained = 0n;
  const nextEffects = holder.appliedEffects.map((effect) => {
    const shield = effect.shield;
    if (
      shield?.decay === undefined ||
      shield.remaining <= 0 ||
      shield.shieldType !== shieldType ||
      !decaysOnAction(effect, actingUnitId, currentActionId)
    ) {
      return effect;
    }
    const step = Math.max(1, truncateFraction(effect.magnitude * shield.decay.ratio));
    const after = Math.max(0, shield.remaining - step);
    instances.push({ effectInstanceId: effect.effectInstanceId, before: shield.remaining, after });
    absorbed += shield.remaining - after;
    drained += BigInt(shield.remaining) - BigInt(after);
    if (after === 0) {
      depleted.push(effect.effectInstanceId);
    }
    return { ...effect, shield: { ...shield, remaining: after } };
  });

  if (instances.length === 0) {
    return { units };
  }
  return {
    units: units.map((unit) =>
      unit.battleUnitId === holderUnitId ? { ...unit, appliedEffects: nextEffects } : unit,
    ),
    change: {
      battleUnitId: holderUnitId,
      shieldType,
      poolBefore: toPublicPoolTotal(poolBefore),
      poolAfter: toPublicPoolTotal(poolBefore - drained),
      absorbed,
      // 漸減はダメージではないため、シールド被ダメージ補正（R-SHD-04）を掛けない
      // （`shieldDamageMultiplier`を持たない）。
      instances,
      depletedEffectInstanceIds: depleted,
    },
  };
}

/**
 * `decayActionShields`の対象になる保持者を`units`の並び（決定的）で列挙する。
 * `decay.owner`が`BATTLE`/`EFFECT_SOURCE`の場合、行動者以外のユニットが保持する
 * シールドも同じ完了契機で減るため、呼び出し側は全ユニットを走査する必要がある。
 */
export function shieldDecayHolders(
  units: readonly BattleUnit[],
  actingUnitId: BattleUnitId,
  currentActionId?: ActionId,
): readonly BattleUnitId[] {
  return units
    .filter((unit) => decayablePoolsOf(unit, actingUnitId, currentActionId).length > 0)
    .map((unit) => unit.battleUnitId);
}

/**
 * `holderUnitId`が持つ漸減対象プールを、R-SHD-02の適用順と同じ並び
 * （タイプあり→タイプなし）で列挙する。呼び出し側はこの並びを**先に確定させて**
 * から1プールずつ解決する — 解決中のPS/Memory連鎖が新しいシールドを付与しても、
 * 同じ行動完了で連鎖的に漸減が増えないようにするため（列挙は固定、各プールの
 * 実際の減少量だけがそのつど最新状態から決まる）。
 */
export function shieldDecayPools(
  units: readonly BattleUnit[],
  actingUnitId: BattleUnitId,
  holderUnitId: BattleUnitId,
  currentActionId?: ActionId,
): readonly (DamageType | null)[] {
  const holder = units.find((unit) => unit.battleUnitId === holderUnitId);
  return holder === undefined ? [] : decayablePoolsOf(holder, actingUnitId, currentActionId);
}

/**
 * `actingUnitId`の行動`currentActionId`の完了で`effect`のシールドが漸減するか。owner
 * （`decay.owner`）の行動であり、かつシールドを付与した行動そのものではないこと。
 */
function decaysOnAction(
  effect: AppliedEffect,
  actingUnitId: BattleUnitId,
  currentActionId: ActionId | undefined,
): boolean {
  const owner = resolveDecayOwnerUnitId(effect);
  if (owner !== "BATTLE" && owner !== actingUnitId) {
    return false;
  }
  const grantedActionId = effect.shield?.grantedActionId;
  return grantedActionId === undefined || grantedActionId !== currentActionId;
}

function decayablePoolsOf(
  holder: BattleUnit,
  actingUnitId: BattleUnitId,
  currentActionId: ActionId | undefined,
): readonly (DamageType | null)[] {
  const pools: (DamageType | null)[] = [];
  for (const effect of holder.appliedEffects) {
    const shield = effect.shield;
    if (
      shield?.decay === undefined ||
      shield.remaining <= 0 ||
      !decaysOnAction(effect, actingUnitId, currentActionId)
    ) {
      continue;
    }
    if (!pools.includes(shield.shieldType)) {
      pools.push(shield.shieldType);
    }
  }
  return pools.sort((a, b) => (a === null ? 1 : 0) - (b === null ? 1 : 0));
}
