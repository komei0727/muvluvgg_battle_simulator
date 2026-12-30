import { exactRatioIsOne, timesRatioExactly, type ExactRatio } from "../../shared/decimal-sum.js";
import type { ActionKind } from "../../catalog/definitions/catalog-enums.js";
import type { EffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { FormulaDefinition } from "../../catalog/definitions/formula-definition.js";
import type { DeathSurvivalHealTiming } from "../../catalog/definitions/effect-action-payload.js";
import type { EffectInstanceId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { AppliedEffect } from "../model/applied-effect.js";
import { isDefeated, type BattleUnit } from "../model/battle-unit.js";

/**
 * R-INT-01「防御介入順」（DMG-006、Issue #188）の**選択**だけを担う純粋関数群。
 * 状態変更もイベント発行も行わない（`damage-application-service.ts`が呼び出し、
 * 成立した介入ごとに`DamageRedirected`／`ReflectedDamageGenerated`／
 * `LethalDamageSurvived`を発行する）。`shield-policy.ts`／`sub-unit-policy.ts`が
 * 吸収の計算だけを担うのと同じ切り分けである。
 *
 * R-INT-01は評価順を次のように定める。
 *
 * 1. `APPLY_TARGET_REDIRECT`（引き寄せ・挑発）
 * 2. `APPLY_COVER`（肩代わり）
 * 3. `APPLY_DAMAGE_LINK`（継続リンク状態、`DMG-007`／Issue #187、R-LNK-01〜03）
 * 4. `APPLY_REFLECT`（反射）
 * 5. `APPLY_DEATH_SURVIVAL`（致死耐え）
 *
 * #1・#2はダメージ計算の**防御側そのもの**を変えるためこの時点で確定させ、
 * #3・#4・#5は成立の判定だけをこの時点で行い（R-INT-01「`DamageWillBeApplied`後、
 * ダメージ確定前に…評価する」）、実際の作用はそれぞれ元ダメージの適用後
 * （R-LNK-01「対象へ算出された最終ダメージをリンク元の量とする」、R-INT-03
 * 「反射は元ダメージの確定後…に発生する」。R-INT-01の評価順どおりリンクが先）と
 * HP適用時に起きる。
 */

/**
 * 引き寄せ・肩代わりの候補が「この攻撃に適用されるか」（`appliesTo.actionKinds`）。
 *
 * 呼び出し側（`damage-application-service.ts`）はR-INT-01の評価点で
 * ある`"DAMAGE"`でしかこの判定を行わないため、Catalogは`["DAMAGE"]`以外の宣言を
 * ロード時点で拒否する（`UNSUPPORTED_DEFENSIVE_INTERVENTION`）。`ANY`の分岐をここに
 * 残すのは、Catalogを経由しない合成定義（単体テスト）と、将来デバフのライフサイクルへ
 * 配線した際に`appliesTo`の意味論をこの関数が正しく持ち続けるためである。
 */
function appliesToActionKind(actionKinds: readonly ActionKind[], actionKind: ActionKind): boolean {
  return actionKinds.includes("ANY") || actionKinds.includes(actionKind);
}

/**
 * R-INT-02第3項「複数の肩代わり候補がある場合の優先順は実装時に具体化する」の
 * 具体化: **付与順の古い順**（先に成立した介入が優先される）。同じ行動の中で後から
 * 発動したPSが既に成立している介入を横取りしないため、結果が後続のPS発動順に依存しない。
 * 引き寄せ（R-INT-01 #1）と致死耐え（#5）にも同じ規約を適用する
 * （`appliedEffects`の配列順＝付与順、R-TGT-10と同じ定義順評価）。
 */
function firstMatching(
  unit: BattleUnit,
  predicate: (effect: AppliedEffect) => boolean,
): AppliedEffect | undefined {
  return unit.appliedEffects.find(predicate);
}

/** 現在の盤面からユニットを引く。引ければよく、`Map`を作り直す必要はない。 */
export interface UnitLookup {
  get(battleUnitId: BattleUnitId): BattleUnit | undefined;
}

/** `units`をそのまま探す`UnitLookup`。対象ごとに引く回数が少ない経路で使う。 */
export function unitLookupOf(units: readonly BattleUnit[]): UnitLookup {
  return { get: (id) => units.find((unit) => unit.battleUnitId === id) };
}

/**
 * R-INT-01: `attacker`が自陣営のユニットを攻撃しているか。引き寄せ・肩代わりは敵の攻撃から
 * 味方を守る介入であり、自陣営への攻撃（味方も攻撃するスキル・混乱）は引き受けない。
 * 状態は攻撃側が保持したまま同じ行動の別の攻撃にも残るため、攻撃の対象ごとに確かめる。
 */
function attacksOwnSide(
  attacker: BattleUnit,
  targetUnitId: BattleUnitId,
  units: UnitLookup,
): boolean {
  return units.get(targetUnitId)?.side === attacker.side;
}

/** R-INT-01 #1: この攻撃の対象を差し替える引き寄せ。 */
export interface TargetRedirectSelection {
  readonly effectInstanceId: EffectInstanceId;
  readonly effectActionDefinitionId: EffectActionDefinitionId;
  /** 選択した時点の盤面での引き寄せ先。連鎖を挟んだ後は、IDから引き直して使う。 */
  readonly destination: BattleUnit;
}

/**
 * R-INT-01 #1: `attacker`が保持する`APPLY_TARGET_REDIRECT`から、この攻撃へ実際に
 * 適用されるものを1件選ぶ。
 *
 * 次の場合は成立しない（`undefined`）。
 * - 攻撃の対象が`attacker`と同じ陣営（`attacksOwnSide`）
 * - `appliesTo.actionKinds`がこの攻撃の種別を含まない
 * - 引き寄せ先が盤面から引けない、または戦闘不能（R-ACTN-01 #2。攻撃は元の対象へ向かう）
 * - 引き寄せ先が既にこの攻撃の対象（差し替える先が同じなら`DamageRedirected`も発行しない）
 */
export function selectTargetRedirect(
  attacker: BattleUnit,
  currentTargetUnitId: BattleUnitId,
  actionKind: ActionKind,
  units: UnitLookup,
): TargetRedirectSelection | undefined {
  if (attacksOwnSide(attacker, currentTargetUnitId, units)) {
    return undefined;
  }
  for (const effect of attacker.appliedEffects) {
    const redirect = effect.targetRedirect;
    if (redirect === undefined || !appliesToActionKind(redirect.actionKinds, actionKind)) {
      continue;
    }
    const destination = units.get(redirect.redirectToUnitId);
    if (
      destination !== undefined &&
      !isDefeated(destination) &&
      destination.battleUnitId !== currentTargetUnitId
    ) {
      return {
        effectInstanceId: effect.effectInstanceId,
        effectActionDefinitionId: effect.effectActionDefinitionId,
        destination,
      };
    }
  }
  return undefined;
}

/** R-INT-01 #2／R-INT-02: 成立した肩代わり。 */
export interface CoverSelection {
  readonly effectInstanceId: EffectInstanceId;
  readonly effectActionDefinitionId: EffectActionDefinitionId;
  readonly covererUnitId: BattleUnitId;
  readonly damageShareRate: number;
  readonly guardRate: number;
}

/**
 * R-INT-01 #2／R-INT-02: `attacker`が保持する`APPLY_COVER`から、この攻撃へ実際に
 * 適用されるものを1件選ぶ。`14_Catalog定義スキーマ.md`「`APPLY_TARGET_REDIRECT`と
 * `APPLY_COVER`を同じ行動で付与する場合、redirect後の攻撃対象に対してcoverを評価する」
 * のとおり、呼び出し側は引き寄せ解決**後**の対象を`currentTargetUnitId`へ渡す。
 *
 * 肩代わり者が既に対象自身の場合も成立させる（`undefined`にしない）— production定義
 * （`ACT_EVIE_ECO_PS1_COVER`、引き寄せと同じPSで自身へ引き寄せてから50%ガードして
 * 肩代わりする）では防御側は変わらないが`guardRate`の軽減は起きるためである。
 * 戦闘不能な肩代わり者は成立させない（R-ACTN-01 #2）。`attacker`と同じ陣営への攻撃でも
 * 成立させない（`attacksOwnSide`）。
 */
export function selectCover(
  attacker: BattleUnit,
  currentTargetUnitId: BattleUnitId,
  actionKind: ActionKind,
  units: UnitLookup,
): CoverSelection | undefined {
  if (attacksOwnSide(attacker, currentTargetUnitId, units)) {
    return undefined;
  }
  const effect = firstMatching(attacker, (candidate) => {
    const cover = candidate.cover;
    if (cover === undefined || !appliesToActionKind(cover.actionKinds, actionKind)) {
      return false;
    }
    const coverer = units.get(cover.covererUnitId);
    return coverer !== undefined && !isDefeated(coverer);
  });
  const cover = effect?.cover;
  if (effect === undefined || cover === undefined) {
    return undefined;
  }
  // 肩代わり者が対象自身で、かつ軽減もしないなら何も変化しない（イベントも発行しない）。
  if (cover.covererUnitId === currentTargetUnitId && cover.guardRate === 0) {
    return undefined;
  }
  return {
    effectInstanceId: effect.effectInstanceId,
    effectActionDefinitionId: effect.effectActionDefinitionId,
    covererUnitId: cover.covererUnitId,
    damageShareRate: cover.damageShareRate,
    guardRate: cover.guardRate,
  };
}

/** 1攻撃につき1体分だけ引き受ける肩代わりで、候補になる元の対象。 */
export type InterceptionCandidates =
  /** 単体・複数体: 最初に選ばれた攻撃ターゲットだけ。 */
  | { readonly kind: "ORIGIN"; readonly targetUnitId: BattleUnitId | undefined }
  /** 範囲: 範囲内の適用対象すべて。 */
  | { readonly kind: "RANGE"; readonly targetUnitIds: ReadonlySet<BattleUnitId> };

/**
 * R-INT-02: `attacker`の1回の攻撃で、引き寄せ・肩代わりが引き受ける元の対象1体を選ぶ。
 *
 * 範囲攻撃では、別のユニットが引き受けられる生存対象のうち前列・絶対左列を優先する。処理順や
 * 起点は優先順に影響しない。`attacker`と同じ陣営の対象は候補にならない。該当がなければ、
 * 肩代わり者自身が受ける分だけが残る（防御側は変わらず`guardRate`の軽減だけが成立する）。
 */
export function selectInterceptedTarget(
  attacker: BattleUnit,
  candidates: InterceptionCandidates,
  units: readonly BattleUnit[],
): BattleUnitId | undefined {
  if (candidates.kind === "ORIGIN") {
    return candidates.targetUnitId;
  }
  if (!attacker.appliedEffects.some((effect) => effect.targetRedirect ?? effect.cover)) {
    return undefined;
  }
  const lookup = unitLookupOf(units);
  let guardedSelf: BattleUnit | undefined;
  let selected: BattleUnit | undefined;
  for (const unit of units) {
    if (!candidates.targetUnitIds.has(unit.battleUnitId) || isDefeated(unit)) {
      continue;
    }
    const redirect = selectTargetRedirect(attacker, unit.battleUnitId, "DAMAGE", lookup);
    const cover = selectCover(attacker, unit.battleUnitId, "DAMAGE", lookup);
    if (
      redirect === undefined &&
      (cover === undefined || cover.covererUnitId === unit.battleUnitId)
    ) {
      guardedSelf = cover === undefined ? guardedSelf : unit;
      continue;
    }
    if (selected === undefined || precedesInFormation(unit, selected)) {
      selected = unit;
    }
  }
  return (selected ?? guardedSelf)?.battleUnitId;
}

/** 前列を後列より、同じ列の中では絶対左を先とする。 */
function precedesInFormation(a: BattleUnit, b: BattleUnit): boolean {
  return a.position.row === b.position.row
    ? a.globalCoordinate.x < b.globalCoordinate.x
    : a.position.row === "FRONT";
}

/**
 * R-INT-02第2項「肩代わり時に軽減する割合」とR-DMG-09のガード倍率: 確定前ダメージへ
 * `(1 - guardRate) × ガード倍率`を掛け、切り捨て前の値と切り捨てた値を返す（最低1ダメージは
 * 呼び出し側）。どちらも被ダメージ補正とは独立した倍率であり、互いにも積になる。
 * Q-DMG-01「計算の途中では丸めず、最終結果で切り捨てる」に従い、切り捨ては1回だけ行う。
 *
 * ガードがあるときは、ガード倍率を10進の正確な比のまま掛けて切り捨てる。binary64で掛けると
 * `10000 × 0.567`が`5669.999…`になり、ガードの付与順で最終ダメージとR-DMG-07の閾値判定が
 * 変わるためである。ガードが無いときは従来どおりbinary64のまま切り捨てる。
 */
export function guardedDamage(
  preTruncationDamage: number,
  guardRate: number,
  guardRatio: ExactRatio,
): { readonly preTruncationDamage: number; readonly flooredDamage: number } {
  const covered = preTruncationDamage * (1 - guardRate);
  if (exactRatioIsOne(guardRatio)) {
    return { preTruncationDamage: covered, flooredDamage: Math.floor(covered) };
  }
  const guarded = timesRatioExactly(covered, guardRatio);
  return { preTruncationDamage: guarded.value, flooredDamage: guarded.floored };
}

/** R-INT-01 #4／R-INT-03: 元ダメージの適用後に反射を発生させる1インスタンス。 */
export interface ReflectSelection {
  readonly effectInstanceId: EffectInstanceId;
  readonly effectActionDefinitionId: EffectActionDefinitionId;
  readonly formula: FormulaDefinition;
}

/**
 * R-INT-01 #4: `defender`（この攻撃で実際にダメージを受ける側）が保持する
 * `APPLY_REFLECT`をすべて付与順に返す。R-INT-03は反射の件数を制限しないため、
 * 保持している数だけ反射が発生する。
 *
 * R-INT-03第2項「反射からさらに反射を発生させない」の再反射防止は、反射ダメージの
 * 適用経路自体が介入解決を通らないことで満たす（`damage-application-service.ts`）。
 * `allowRecursiveReflect: true`はCatalogロード時点で拒否済み
 * （`UNSUPPORTED_RECURSIVE_REFLECT`）だが、実行時にもこの選択から除外する。
 */
export function selectReflects(defender: BattleUnit): readonly ReflectSelection[] {
  return defender.appliedEffects.flatMap((effect) =>
    effect.reflect !== undefined && !effect.reflect.allowRecursiveReflect
      ? [
          {
            effectInstanceId: effect.effectInstanceId,
            effectActionDefinitionId: effect.effectActionDefinitionId,
            formula: effect.reflect.formula,
          },
        ]
      : [],
  );
}

/** R-INT-01 #3／R-LNK-01〜03: 元ダメージの適用後にリンク先ダメージを発生させる1インスタンス。 */
export interface DamageLinkSelection {
  readonly effectInstanceId: EffectInstanceId;
  readonly effectActionDefinitionId: EffectActionDefinitionId;
  readonly linkToUnitId: BattleUnitId;
  readonly linkRate: number;
}

/**
 * R-INT-01 #3（DMG-007、Issue #187）: `damagedUnit`（この攻撃で実際にダメージを
 * 受ける側＝リンク元）が保持する`APPLY_DAMAGE_LINK`のうち、実際にリンク先ダメージを
 * 発生させられるものを付与順に返す。R-LNK-02は件数を制限せず「対象数で分割しない」と
 * 定めるため、各リンクが自分の`linkRate`を使う。分配量と未分配残量による上限は
 * `allocateDamageLinks`が確定する。
 *
 * 次のリンクは成立させない。
 * - 自己リンク（リンク先が保持者自身）: 自分へ分配しても被害は変わらないため恒等として
 *   扱う。`allocateHealingLinkTransfers`が自己リンクを恒等として扱うのと同じ規約である
 * - リンク先が盤面から引けない、または戦闘不能（R-ACTN-01 #2）
 *
 * R-LNK-03第2項「`isLinkedDamage=true`のダメージから新たなリンクを発生させない」の
 * 再リンク防止は、リンクダメージの適用経路自体が介入解決を通らないことで満たす
 * （`damage-application-service.ts`、反射の再反射防止とまったく同じ構造）。
 */
export function selectDamageLinks(
  damagedUnit: BattleUnit,
  units: ReadonlyMap<BattleUnitId, BattleUnit>,
): readonly DamageLinkSelection[] {
  return damagedUnit.appliedEffects.flatMap((effect) => {
    const link = effect.damageLink;
    if (link === undefined || link.linkToUnitId === damagedUnit.battleUnitId) {
      return [];
    }
    const destination = units.get(link.linkToUnitId);
    if (destination === undefined || isDefeated(destination)) {
      return [];
    }
    return [
      {
        effectInstanceId: effect.effectInstanceId,
        effectActionDefinitionId: effect.effectActionDefinitionId,
        linkToUnitId: link.linkToUnitId,
        linkRate: link.linkRate,
      },
    ];
  });
}

/** R-INT-01 #5: 致死ダメージを耐える1インスタンス。 */
export interface DeathSurvivalSelection {
  readonly effectInstanceId: EffectInstanceId;
  readonly effectActionDefinitionId: EffectActionDefinitionId;
  readonly survivalHp: FormulaDefinition;
  readonly healAfterSurvival: FormulaDefinition | null;
  readonly healTiming: DeathSurvivalHealTiming;
}

/**
 * R-INT-01 #5: 1回の攻撃（DAMAGE 1回の全対象・全ヒット）で致死を耐えたユニットと、その耐えに
 * 使った致死耐え。同じ攻撃の残りヒットはこの耐えでHPを止め、耐えの回数は攻撃の終了時に
 * 1回分だけ使う（`state`）。
 */
export type AttackDeathSurvivalLedger = Map<BattleUnitId, AttackDeathSurvivalEntry>;

/**
 * 致死耐えの使用1回の精算状態。予約として数えるのは`PENDING`だけで、回数の減算と同時に
 * `SETTLING`へ移す。回復（または見送り）まで終えて`SETTLED`になる。
 */
export type DeathSurvivalUseState = "PENDING" | "SETTLING" | "SETTLED";

export interface AttackDeathSurvivalEntry {
  readonly selection: DeathSurvivalSelection;
  /** 耐えに使った順。中断時に、複数の攻撃の未精算分を使用順に精算するために使う。 */
  readonly usedOrder: number;
  state: DeathSurvivalUseState;
}

export const NO_RESERVATIONS: ReadonlyMap<EffectInstanceId, number> = new Map();

/**
 * R-INT-01 #5: `target`が保持する`APPLY_DEATH_SURVIVAL`から、実際に致死を耐えられる
 * ものを1件選ぶ（付与順の古い順）。
 *
 * R-EFF-07の消費条件（production定義はすべて`consumption.kind: LETHAL_DAMAGE`、
 * `maxCount: 1`）を使い切ったインスタンスは選ばない — 消費残0のインスタンスの実際の
 * 失効は`consumeEffectDuration`が行うが、その失効が完了する前でも耐えてはならない
 * （`shield-policy.ts`が残量0のシールドをプールへ含めないのと同じ規約）。消費条件を
 * 持たないインスタンス（回数無制限）は常に選べる。
 */
export function selectDeathSurvival(
  target: BattleUnit,
  /**
   * 同じstepのまだ終わっていない別の攻撃が耐えに使い、攻撃の終了で消費する予定の回数。
   * その回数を除いても残る致死耐えだけを選ぶ。回数制限のある候補を初めて調べるときに1回だけ
   * 数え、この選択の中で使い回す。
   */
  countReserved: () => ReadonlyMap<EffectInstanceId, number> = () => NO_RESERVATIONS,
): DeathSurvivalSelection | undefined {
  let reserved: ReadonlyMap<EffectInstanceId, number> | undefined;
  const reservedCountOf = (id: EffectInstanceId): number =>
    (reserved ??= countReserved()).get(id) ?? 0;
  const effect = firstMatching(
    target,
    (candidate) =>
      candidate.deathSurvival !== undefined &&
      (candidate.duration.consumptionRemaining === undefined ||
        (candidate.duration.consumptionRemaining > 0 &&
          candidate.duration.consumptionRemaining - reservedCountOf(candidate.effectInstanceId) >
            0)),
  );
  const deathSurvival = effect?.deathSurvival;
  return effect === undefined || deathSurvival === undefined
    ? undefined
    : {
        effectInstanceId: effect.effectInstanceId,
        effectActionDefinitionId: effect.effectActionDefinitionId,
        survivalHp: deathSurvival.survivalHp,
        healAfterSurvival: deathSurvival.healAfterSurvival,
        healTiming: deathSurvival.healTiming,
      };
}
