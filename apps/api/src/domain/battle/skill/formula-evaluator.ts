import type { EventUnitRole } from "../../catalog/definitions/event-unit-role.js";
import { requireEventUnit, type TriggerEventPayload } from "../targeting/trigger-event-payload.js";
import { referencedMarkerStacks } from "../model/marker-holdings.js";
import type {
  FormulaDefinition,
  StatRatioStat,
} from "../../catalog/definitions/formula-definition.js";
import type { Side as SelectorSide } from "../../catalog/definitions/catalog-enums.js";
import type { TargetBindingId } from "../../catalog/definitions/catalog-ids.js";
import type {
  FormulaSourceReference,
  LastResultReference,
} from "../../catalog/definitions/references.js";
import { DomainValidationError } from "../../shared/errors.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { SkillUseId } from "../../shared/event-ids.js";
import { hitPointRatio, isDefeated, type BattleUnit } from "../model/battle-unit.js";
import { truncateFraction } from "../model/resource-gauge.js";
import type { Side } from "../../shared/side.js";
import { matchesRelativeSideOf } from "../targeting/target-selection-policy.js";
import type { ExerciseRuntime } from "../model/exercise-runtime.js";

/**
 * R-NUM-04のFormulaEvaluatorが数値を導出するために参照する実行時状態。
 * `skillSource`/`target`は常に必須（`STAT_RATIO`等のsourceが`SKILL_SOURCE`/
 * `TARGET`を要求し得るため）。`triggerSource`/`triggerTarget`/`bindings`/
 * `lastResults`は呼び出し側がまだ用意できない場合があり、Formulaが実際に
 * それらを参照した時点でだけ`DomainValidationError`を投げる
 * （`07_戦闘ルール詳細.md` R-NUM-04「参照が存在しない場合は戦闘開始前の
 * Catalog検証またはpreflightで拒否する」の実行時側の代替 — preflight自体は
 * 別Issueのスコープで、このEvaluatorは代わりに呼び出し時点で明確に失敗する）。
 */
/**
 * `lastResults`のキー。Catalogが`sourceResult`で名指しできる`LastResultReference`に加え、
 * `HP_CONSUMED_RATIO`だけが読む`SUM_HP_CONSUMED`（同じEffectSequence解決で使用者自身が
 * `MODIFY_RESOURCE(HP)`で消費したHPの合計）を持つ。
 */
export type FormulaResultKey = LastResultReference | "SUM_HP_CONSUMED";

export interface FormulaEvaluationContext {
  /**
   * R-MEM-04（Issue #179）: Memory の `triggeredEffects` から評価する場合だけ
   * `undefined`（Memoryは使用者BattleUnitを持たず、source sideだけを持つ）。
   * `SKILL_SOURCE`参照を実際に使うFormulaはその時点で`DomainValidationError`に
   * なる（他の未提供参照と同じ扱い）。`ALIVE_UNIT_COUNT_SCALE`の相対陣営は
   * `sourceSide`で代替できる。
   */
  readonly skillSource?: BattleUnit;
  /** `skillSource`不在時の相対陣営基準（Memoryを指定した陣営）。 */
  readonly sourceSide?: Side;
  readonly target: BattleUnit;
  readonly allUnits: readonly BattleUnit[];
  readonly triggerSource?: BattleUnit;
  readonly triggerTarget?: BattleUnit;
  /** `TRIGGER_UNIT`が役割を引く契機イベント。ユニットの値は`allUnits`の最新の状態から読む。 */
  readonly triggerEventPayload?: TriggerEventPayload | undefined;
  readonly bindings?: ReadonlyMap<TargetBindingId, BattleUnit>;
  /**
   * `references.ts`の`LAST_RESULT_REFERENCE_KINDS`をキーとする、確定済みダメージ結果。
   * `LAST_DAMAGE_*`は1解決スコープ（=1行動）の直前結果（R-SKL-08）、`SUM_DAMAGE_*`は
   * 1回のEffectSequence解決内の累計（G-10／RES-003A、Issue #257）で、どちらも
   * `damageResultsFor`が`DamageResultRegistry`から組み立てる。
   */
  readonly lastResults?: Readonly<Partial<Record<FormulaResultKey, number>>>;
  /**
   * R-SUB-02（DMG-005、Issue #190）: `SUBUNIT_ADDITIONAL_DAMAGE.providerAttack:
   * SOURCE_SNAPSHOT_ATTACK`が参照する、サブユニット**付与者**の付与時点攻撃力。
   * 実体は`AppliedEffect.snapshot[SUBUNIT_PROVIDER_ATTACK_KEY]`（継続ダメージの
   * `sourceAttack`と同じ「付与時snapshot」規約）で、追加ダメージを解決する
   * `sub-unit-policy.ts`がインスタンスごとにここへ載せる。`skillSource`は
   * 追加ダメージを発生させた**所持者**（`ownerAttack: CURRENT_ATTACK`）であり
   * 付与者とは別のユニットになり得るため、両者を混同しないよう別fieldにする。
   */
  readonly subUnitProviderAttack?: number;
  /**
   * R-TEX-04（一般化）: ブレイクのある戦闘モードのときだけ呼び出し側が渡す、
   * Battleが所有する演習状態。`STAT_RATIO`/`MAX_HP_RATIO`の`source`がボスを
   * 指すとき（R-CEX-06 #5）、ブレイク強化後の`combatStats`ではなく`
   * originalBossBaseCombatStats`（戦闘開始時＝Break0の原基準値）を基準に評価する
   * （`combat-stat-recalculation-service.ts`の`ratioEffectBaseValue`と同じ原則を
   * Formula評価全体へ一般化したもの）。`CURRENT_HP_RATIO`・`MISSING_HP_RATIO`・
   * `LOST_HP_RATIO`・`HP_RATIO_SCALE`・`SUBUNIT_ADDITIONAL_DAMAGE`は現在値の参照が
   * 定義上明示されているため対象外。
   */
  readonly exercise?: ExerciseRuntime;
}

function resolveSourceUnit(
  ref: FormulaSourceReference,
  context: FormulaEvaluationContext,
  path: string,
): BattleUnit {
  switch (ref.kind) {
    case "SKILL_SOURCE":
      if (context.skillSource === undefined) {
        throw new DomainValidationError(
          path,
          'kind "SKILL_SOURCE" requires a source BattleUnit, which Memory triggeredEffects do not have (R-MEM-04)',
        );
      }
      return context.skillSource;
    case "TARGET":
      return context.target;
    case "TRIGGER_SOURCE":
      if (context.triggerSource === undefined) {
        throw new DomainValidationError(
          path,
          'kind "TRIGGER_SOURCE" requires a triggerSource in the evaluation context (RES-005, Issue #172, wires this in production)',
        );
      }
      return context.triggerSource;
    case "TRIGGER_TARGET":
      if (context.triggerTarget === undefined) {
        throw new DomainValidationError(
          path,
          'kind "TRIGGER_TARGET" requires a triggerTarget in the evaluation context (RES-005, Issue #172, wires this in production)',
        );
      }
      return context.triggerTarget;
    case "TRIGGER_UNIT":
      return requireEventUnit(
        context.triggerEventPayload,
        ref.role as EventUnitRole,
        context.allUnits,
      );
    case "BINDING": {
      const bound =
        ref.targetBindingId !== undefined ? context.bindings?.get(ref.targetBindingId) : undefined;
      if (bound === undefined) {
        throw new DomainValidationError(
          path,
          `targetBindingId "${ref.targetBindingId}" is not resolved in the evaluation context`,
        );
      }
      return bound;
    }
  }
}

/**
 * R-TEX-04（一般化）: 対象が演習のボスなら、ブレイク強化後の`combatStats`では
 * なく`exercise.originalBossBaseCombatStats`（Break0の原基準値）を基準にする。
 * ボス以外のユニットや`exercise`未指定（NORMALモード）、未ブレイク（両者が等しい）では
 * 結果は変わらない。
 */
function statValue(
  unit: BattleUnit,
  stat: StatRatioStat,
  context: FormulaEvaluationContext,
): number {
  const stats =
    context.exercise?.isBoss(unit) === true
      ? context.exercise.originalBossBaseCombatStats
      : unit.combatStats;
  switch (stat) {
    case "MAXIMUM_HP":
      return stats.maximumHp;
    case "ATTACK":
      return stats.attack;
    case "DEFENSE":
      return stats.defense;
    case "CRITICAL_RATE":
      return stats.criticalRate;
    case "CRITICAL_DAMAGE_BONUS":
      return stats.criticalDamageBonus;
    case "AFFINITY_BONUS":
      return stats.affinityBonus;
    case "ACTION_SPEED":
      return stats.actionSpeed;
  }
}

/**
 * `ALIVE_UNIT_RATIO`: 生存数÷戦闘開始時の人数。戦闘不能ユニットは盤面に残るため
 * （R-TWR-03 #8）、開始時の人数は戦闘不能を含めた盤面の人数で数える。総力戦では全滅した
 * 過去の編成も同じ一覧に残るので、陣営ごとに出撃中（番号が最大）の編成だけに絞る。
 * 陣営が`ALL`なら陣営ごとの編成番号で絞った両陣営の合計で比べる。
 */
function aliveUnitRatio(
  perspectiveSide: Side,
  allUnits: readonly BattleUnit[],
  side: SelectorSide,
): number {
  const candidates = allUnits.filter((unit) => matchesRelativeSideOf(unit, perspectiveSide, side));
  const activeFormationBySide = new Map<Side, number>();
  for (const unit of candidates) {
    if (unit.formationNumber !== undefined) {
      activeFormationBySide.set(
        unit.side,
        Math.max(activeFormationBySide.get(unit.side) ?? 0, unit.formationNumber),
      );
    }
  }
  const atBattleStart = candidates.filter((unit) => {
    const active = activeFormationBySide.get(unit.side);
    return active === undefined || unit.formationNumber === active;
  });
  if (atBattleStart.length === 0) {
    return 0;
  }
  return atBattleStart.filter((unit) => !isDefeated(unit)).length / atBattleStart.length;
}

/**
 * 「1件ごとに効果量が増え、`max`で頭打ちになる」形のFormula（`MARKER_COUNT_SCALE`・
 * `ALIVE_UNIT_COUNT_SCALE`）の頭打ちを、**0から遠い側**で切る。
 *
 * `max`は効果量の絶対値の上限であり、符号は効果の向きを表す。減少側の定義
 * （`ACT_LYDIA_GENIUS_PS1_SHIELD_BUFF`の`perUnit: -0.05` / `max: -0.25`）で
 * `Math.min`を使うと常に`max`が選ばれ、「数が多いほど高い効果」というスケール
 * そのものが効かなくなる。
 */
function scaleUpToCap(scaled: number, max: number): number {
  return max >= 0 ? Math.min(scaled, max) : Math.max(scaled, max);
}

/**
 * `ALIVE_UNIT_COUNT_SCALE`には`STAT_RATIO`等と異なり相対陣営の基準となる
 * `source`フィールドが無い。`ConditionDefinition.ALIVE_UNIT_COUNT`が
 * PS所有者（`context.owner`）を暗黙の基準にするのと同じく、ここでは
 * `context.skillSource`（Formulaを持つ効果の使用者）を基準にする。
 */
function aliveUnitCount(
  perspectiveSide: Side,
  allUnits: readonly BattleUnit[],
  side: SelectorSide,
): number {
  return allUnits.filter(
    (unit) => !isDefeated(unit) && matchesRelativeSideOf(unit, perspectiveSide, side),
  ).length;
}

function lastResultValue(
  context: FormulaEvaluationContext,
  key: FormulaResultKey,
  path: string,
): number {
  const value = context.lastResults?.[key];
  if (value === undefined) {
    throw new DomainValidationError(
      path,
      `sourceResult "${key}" has no recorded value in the evaluation context (LAST_DAMAGE_* requires a prior DAMAGE result in this resolution scope; SUM_DAMAGE_* requires the evaluation to happen inside an EffectSequence resolution, G-10/RES-003A; TRIGGER_SKILL_USE_DAMAGE_* requires a PS activated by an event that belongs to a skill use, R-SKL-08)`,
    );
  }
  return value;
}

/** `DamageResultRegistry`が1ユニットについて保持する、スコープ別のDAMAGE結果。 */
export interface DamageResultRegistryEntry {
  readonly lastDamageDealt?: number;
  readonly lastDamageReceived?: number;
  /**
   * G-10（`14_Catalog定義スキーマ.md`）／RES-003A（Issue #257）: `SUM_DAMAGE_DEALT`が
   * 参照する「同一`EffectSequence`実行中」の累計。EffectSequence 1回の解決を
   * 一意に識別する`SkillUseId`をキーにする。
   */
  readonly sumDamageDealt?: ReadonlyMap<SkillUseId, number>;
  /** `SUM_DAMAGE_RECEIVED`側の同じもの。 */
  readonly sumDamageReceived?: ReadonlyMap<SkillUseId, number>;
  /** `SUM_HP_CONSUMED`: EffectSequence解決ごとの、自身が`MODIFY_RESOURCE(HP)`で消費したHP。 */
  readonly sumHpConsumed?: ReadonlyMap<SkillUseId, number>;
}

/**
 * R-SKL-08: `LAST_DAMAGE_DEALT`/`LAST_DAMAGE_RECEIVED`は
 * 「同じ解決スコープ内で直前に確定したDAMAGE結果」だけを参照する。`BattleUnit`の
 * 永続状態にすると別行動・別PS解決の古い値まで見えてしまうため、代わりに
 * 呼び出し側（`action-skill-use-resolver.ts`/`action-charge-resolver.ts`が
 * 1解決スコープ＝1行動ごとに新規生成し、`PassiveActivationRuntime`がそのスコープ内の
 * PS連鎖へ使い回す）が保持する実行時registryとして扱う。`BattleUnit`のフィールドでは
 * ないため、StateDelta・独立Reducer復元の対象にもならない（スコープ終了と同時に
 * 破棄する短命な実行コンテキストであり、監査対象の永続状態ではないため）。
 *
 * G-10／RES-003A（Issue #257）: 同じregistryが`SUM_DAMAGE_DEALT`/`SUM_DAMAGE_RECEIVED`
 * の累計も保持するが、そちらのスコープは1行動ではなく**1回のEffectSequence解決**で
 * ある。`SkillUseId`はまさにその単位で採番される既存の実行時識別子（AS/EXは
 * `action-skill-use-resolver.ts`、チャージ解放は`action-charge-resolver.ts`、PSは
 * `passive-activation-service.ts`の`activatePassiveCandidate`がそれぞれ
 * `recorder.nextSkillUseId()`で新規採番し、`EFFECT_SEQUENCE`スコープの
 * `RuntimeCounter`もこれをキーにする、EFF-006）であるため、`SkillUseId`ごとに
 * 累計を分けることが「同一EffectSequence内のDAMAGE結果合算」そのものになる。
 * 結果として、同じ行動中にPS連鎖が与えたダメージは別のEffectSequence解決
 * （別の`SkillUseId`）に属し、そのスキル自身の累計へは混入しない。
 */
export type DamageResultRegistry = Map<BattleUnitId, DamageResultRegistryEntry>;

/**
 * `DamageResultRegistry`の該当ユニット分を`FormulaEvaluationContext.lastResults`の
 * 断片へ変換する。
 *
 * `effectSequenceId`（現在解決中のEffectSequenceの`SkillUseId`）を渡した場合だけ
 * `SUM_DAMAGE_DEALT`/`SUM_DAMAGE_RECEIVED`を含める。まだ1件もDAMAGE結果が無い
 * EffectSequenceでは0を返す — 空集合の合計は0として定義され、`LAST_DAMAGE_*`の
 * 「直前結果が存在しない」（そもそも値が無い）とは異なるため。逆に
 * EffectSequenceの外（`continuous-heal-service.ts`の継続回復など）から呼ばれた
 * 場合はキー自体を含めず、`SUM_*`を参照するFormulaを`evaluateFormula`が明確な
 * 例外で拒否できるようにする（暗黙の0にしない）。
 *
 * `triggerSkillUseId`（PSを発動させた原因イベントが属するスキル使用）を渡した場合だけ
 * `TRIGGER_SKILL_USE_DAMAGE_*`を含める。PSは契機のスキル使用の効果処理が終わってから
 * 解決される（R-ATM-01）ため、この累計は元攻撃全体（全DAMAGE・全ヒット・その攻撃に
 * 属するサブユニット追加）になり、PS自身の反撃（別の`SkillUseId`）は混ざらない。
 */
export function damageResultsFor(
  registry: DamageResultRegistry | undefined,
  unitId: BattleUnitId,
  effectSequenceId?: SkillUseId,
  triggerSkillUseId?: SkillUseId,
): NonNullable<FormulaEvaluationContext["lastResults"]> {
  const entry = registry?.get(unitId);
  return {
    ...(registry !== undefined && triggerSkillUseId !== undefined
      ? {
          TRIGGER_SKILL_USE_DAMAGE_DEALT: entry?.sumDamageDealt?.get(triggerSkillUseId) ?? 0,
          TRIGGER_SKILL_USE_DAMAGE_RECEIVED: entry?.sumDamageReceived?.get(triggerSkillUseId) ?? 0,
        }
      : {}),
    ...(entry?.lastDamageDealt !== undefined ? { LAST_DAMAGE_DEALT: entry.lastDamageDealt } : {}),
    ...(entry?.lastDamageReceived !== undefined
      ? { LAST_DAMAGE_RECEIVED: entry.lastDamageReceived }
      : {}),
    ...(registry !== undefined && effectSequenceId !== undefined
      ? {
          SUM_DAMAGE_DEALT: entry?.sumDamageDealt?.get(effectSequenceId) ?? 0,
          SUM_DAMAGE_RECEIVED: entry?.sumDamageReceived?.get(effectSequenceId) ?? 0,
          SUM_HP_CONSUMED: entry?.sumHpConsumed?.get(effectSequenceId) ?? 0,
        }
      : {}),
  };
}

/**
 * `MODIFY_RESOURCE(HP)`で使用者自身のHPが減った量を、そのEffectSequence解決の
 * `SUM_HP_CONSUMED`へ加算する。`HP_CONSUMED_RATIO`（「消費分×N%」）が後続の効果で読む。
 */
export function recordHitPointConsumed(
  registry: DamageResultRegistry | undefined,
  unitId: BattleUnitId,
  consumed: number,
  effectSequenceId: SkillUseId | undefined,
): void {
  if (registry === undefined || effectSequenceId === undefined || consumed <= 0) {
    return;
  }
  const before = registry.get(unitId);
  registry.set(unitId, {
    ...before,
    sumHpConsumed: accumulated(before?.sumHpConsumed, effectSequenceId, consumed),
  });
}

/** `effectSequenceId`分の累計へ`finalDamage`を加算した新しいMapを返す（元のMapは変更しない）。 */
function accumulated(
  sums: ReadonlyMap<SkillUseId, number> | undefined,
  effectSequenceId: SkillUseId,
  finalDamage: number,
): ReadonlyMap<SkillUseId, number> {
  const next = new Map(sums);
  next.set(effectSequenceId, (sums?.get(effectSequenceId) ?? 0) + finalDamage);
  return next;
}

/**
 * `applyDamageAction`が確定させたダメージ結果を`registry`へ記録する
 * （ミュータブルな共有Mapを直接更新する — 新しいオブジェクトの返却も
 * イミュータブルコピーも不要、`registry`自体が1解決スコープの寿命を表す）。
 * `effectSequenceId`（このDAMAGEが属するEffectSequence解決の`SkillUseId`）を
 * 渡した場合は、G-10の累計（`SUM_DAMAGE_DEALT`/`SUM_DAMAGE_RECEIVED`）へも
 * 同じ値を加算する。
 *
 * R-SKL-08: MISS・対象不在などで効果が
 * 適用されなかった場合も「同じ解決スコープ内で直前に確定した結果」であり、
 * 正規の直前結果として記録する契約 — R-NUM-04の「参照が存在しない場合は
 * Catalog検証またはpreflightで拒否する」はCatalog定義自体の誤り（存在し得ない
 * 参照）を指し、有効な定義のもとで通常発生し得る実行時のMISSを指すものでは
 * ない。呼び出し側（`applyDamageAction`）は不成立ヒットでも`finalDamage: 0`で
 * この関数を呼ぶことで、以前の成功結果を透けて見せずに済ませつつ、後続の
 * `DAMAGE_DEALT_RATIO`/`DAMAGE_RECEIVED_RATIO`評価を（`DomainValidationError`
 * ではなく）0として決定的に解決させる。累計側では0の加算が恒等演算になるため、
 * 不成立ヒットはそれまでの累計をそのまま保つ。
 */
export function recordDamageResult(
  registry: DamageResultRegistry | undefined,
  dealerId: BattleUnitId,
  receiverId: BattleUnitId,
  finalDamage: number,
  effectSequenceId?: SkillUseId,
): void {
  if (registry === undefined) {
    return;
  }
  const dealerBefore = registry.get(dealerId);
  registry.set(dealerId, {
    ...dealerBefore,
    lastDamageDealt: finalDamage,
    ...(effectSequenceId !== undefined
      ? { sumDamageDealt: accumulated(dealerBefore?.sumDamageDealt, effectSequenceId, finalDamage) }
      : {}),
  });
  // 自傷（dealerId === receiverId）では上の`set`で書いたエントリを起点に
  // `lastDamageReceived`も重ねる必要があるため、`registry.get`をここで取り直す。
  const receiverBefore = registry.get(receiverId);
  registry.set(receiverId, {
    ...receiverBefore,
    lastDamageReceived: finalDamage,
    ...(effectSequenceId !== undefined
      ? {
          sumDamageReceived: accumulated(
            receiverBefore?.sumDamageReceived,
            effectSequenceId,
            finalDamage,
          ),
        }
      : {}),
  });
}

/**
 * R-DMG-10: 追加ダメージ（サブユニット・追撃・攻撃時追加攻撃）の基本ダメージ。所持者の
 * 攻撃力が対象の防御力以上なら`granted`（付与時に確定した、付与者の攻撃力 × 倍率）のまま、
 * 下回るときだけその差を引く。通常ヒットの防御力減衰（R-DMG-01）とは別の式で、防御力無視
 * （R-DMG-03）は使わず、現在の防御力とそのまま比べる。0以下にもなり得る。
 */
export function attenuateAdditionalDamage(
  granted: number,
  ownerAttack: number,
  targetDefense: number,
): number {
  return ownerAttack >= targetDefense ? granted : granted - (targetDefense - ownerAttack);
}

/**
 * R-NUM-04のFormulaEvaluator: `FormulaDefinition`を状態変更なしに数値へ評価する。
 * `SUM`/`MIN`/`MAX`/`CLAMP`は子Formulaの評価結果を丸めずに合成する
 * （このファイル自身がどこにも`Math.round`/`Math.floor`を持たないことで保証する
 * — 整数化（R-NUM-02）は適用側の責務）。`SUBUNIT_ADDITIONAL_DAMAGE`（R-SUB-02、
 * DMG-005、Issue #190）は`context.subUnitProviderAttack`（付与者の付与時攻撃力
 * snapshot）を要求し、`skillSource`をサブユニット所持者として扱う。
 */
export function evaluateFormula(
  formula: FormulaDefinition,
  context: FormulaEvaluationContext,
  path = "formula",
): number {
  switch (formula.kind) {
    case "CONSTANT":
      return formula.value;
    case "SKILL_POWER":
      return formula.power;
    case "SUBUNIT_ADDITIONAL_DAMAGE": {
      // R-SUB-02・R-DMG-10: 付与者の付与時攻撃力 × スキル倍率を、所持者の攻撃力が対象の
      // 防御力を下回る場合だけ減衰させる。最終切り捨てと最低1ダメージは適用側の責務である
      // （このファイルはどこでも丸めない）。
      if (context.skillSource === undefined) {
        throw new DomainValidationError(
          path,
          'kind "SUBUNIT_ADDITIONAL_DAMAGE" requires the SubUnit holder as skillSource (ownerAttack: CURRENT_ATTACK)',
        );
      }
      if (context.subUnitProviderAttack === undefined) {
        throw new DomainValidationError(
          path,
          'kind "SUBUNIT_ADDITIONAL_DAMAGE" requires subUnitProviderAttack in the evaluation context (providerAttack: SOURCE_SNAPSHOT_ATTACK)',
        );
      }
      const ownerAttack = context.skillSource.combatStats.attack;
      const targetDefense = context.target.combatStats.defense;
      return attenuateAdditionalDamage(
        context.subUnitProviderAttack * formula.skillMultiplier,
        ownerAttack,
        targetDefense,
      );
    }
    case "STAT_RATIO": {
      const source = resolveSourceUnit(formula.source, context, `${path}.source`);
      return statValue(source, formula.stat, context) * formula.ratio;
    }
    case "MAX_HP_RATIO": {
      const source = resolveSourceUnit(formula.source, context, `${path}.source`);
      return statValue(source, "MAXIMUM_HP", context) * formula.ratio;
    }
    case "CURRENT_HP_RATIO": {
      const source = resolveSourceUnit(formula.source, context, `${path}.source`);
      return source.currentHp * formula.ratio;
    }
    case "MISSING_HP_RATIO":
    case "LOST_HP_RATIO": {
      // `BattleUnit`は累積被ダメージを別途追跡していないため、「不足HP」と
      // 「失ったHP」はどちらも`maximumHp - currentHp`として同じ値になる
      // （両者が乖離するのは戦闘中にmaximumHp自体が変化した場合だが、それを
      // 区別する専用フィールドは現行モデルに存在しない）。分母はR-NUM-02に
      // 従い切り捨て後の最大HPで揃える — 切り捨て前のまま引くと、満タンでも
      // 「不足HP」が最大1未満の端数として残ってしまう（Issue #586）。
      const source = resolveSourceUnit(formula.source, context, `${path}.source`);
      return (truncateFraction(source.combatStats.maximumHp) - source.currentHp) * formula.ratio;
    }
    case "DAMAGE_DEALT_RATIO":
    case "DAMAGE_RECEIVED_RATIO":
      return lastResultValue(context, formula.sourceResult, `${path}.sourceResult`) * formula.ratio;
    case "MARKER_COUNT_SCALE": {
      const target = resolveSourceUnit(formula.target, context, `${path}.target`);
      const stackCount = referencedMarkerStacks(target.markers, formula);
      return scaleUpToCap(stackCount * formula.perStack, formula.max);
    }
    case "HP_RATIO_SCALE": {
      // DMG-002（Issue #192、`HP_RATIO_SCALE_FORMULA`）: 参照対象のHP割合で
      // `min`〜`max`を線形補間する。`LOWER_HP_IS_MAX`はHPが少ないほど`max`へ、
      // `HIGHER_HP_IS_MAX`はHPが多いほど`max`へ近づく。ここでは丸めない
      // （このEvaluator全体の契約 — 整数化は適用側の責務、R-NUM-02）。
      //
      // Issue #680: `lowerBoundRatio`/`upperBoundRatio`（省略時0/1）は補間の定義域を
      // HP割合の一部区間へ絞り込む。区間外のHP割合は区間の近い側の端へクランプしてから
      // 区間内で0〜1へ正規化する — 区間の外側は「まだ/もう区間に到達していない」ので
      // 端の値（min側またはmax側）をそのまま返す。
      const target = resolveSourceUnit(formula.target, context, `${path}.target`);
      // R-NUM-02: 分母は切り捨て後の最大HPで揃える（`hitPointRatio`）。最大HPが
      // 0以下（理論上のみ）ならHP割合を0とみなす — 0除算でNaNを伝播させると、
      // 以降のダメージ計算全体が静かに壊れるため（Issue #586）。
      const hpRatio = Math.min(1, Math.max(0, hitPointRatio(target)));
      const clampedHpRatio = Math.min(
        formula.upperBoundRatio,
        Math.max(formula.lowerBoundRatio, hpRatio),
      );
      const normalizedHpRatio =
        (clampedHpRatio - formula.lowerBoundRatio) /
        (formula.upperBoundRatio - formula.lowerBoundRatio);
      const towardMax =
        formula.direction === "HIGHER_HP_IS_MAX" ? normalizedHpRatio : 1 - normalizedHpRatio;
      return formula.min + (formula.max - formula.min) * towardMax;
    }
    case "ALIVE_UNIT_COUNT_SCALE": {
      const relativeSide = context.skillSource?.side ?? context.sourceSide;
      if (relativeSide === undefined) {
        throw new DomainValidationError(
          `${path}.side`,
          'kind "ALIVE_UNIT_COUNT_SCALE" requires a source BattleUnit or sourceSide to resolve the relative side',
        );
      }
      const count = aliveUnitCount(relativeSide, context.allUnits, formula.side);
      return scaleUpToCap(count * formula.perUnit, formula.max);
    }
    case "ALIVE_UNIT_RATIO": {
      const relativeSide = context.skillSource?.side ?? context.sourceSide;
      if (relativeSide === undefined) {
        throw new DomainValidationError(
          `${path}.side`,
          'kind "ALIVE_UNIT_RATIO" requires a source BattleUnit or sourceSide to resolve the relative side',
        );
      }
      return aliveUnitRatio(relativeSide, context.allUnits, formula.side) * formula.ratio;
    }
    case "HP_CONSUMED_RATIO":
      return lastResultValue(context, "SUM_HP_CONSUMED", `${path}.ratio`) * formula.ratio;
    case "PRODUCT":
      // DMG-002（Issue #192）: `SUM`の乗算版。「威力 × (1 + HP割合スケール)」のように
      // 逓減倍率を基礎量へ掛ける形（`SKL_SENKA_CHRISTMAS_AS2`）を、丸めを挟まずに
      // 1つのFormulaで表すために追加した。空集合の積は1（`SUM`の0に対応）だが、
      // `formulas`はCatalog検証で非空が保証される。
      return formula.formulas.reduce(
        (total, child, index) =>
          total * evaluateFormula(child, context, `${path}.formulas[${index}]`),
        1,
      );
    case "SUM":
      return formula.formulas.reduce(
        (total, child, index) =>
          total + evaluateFormula(child, context, `${path}.formulas[${index}]`),
        0,
      );
    case "MIN":
      return Math.min(
        ...formula.formulas.map((child, index) =>
          evaluateFormula(child, context, `${path}.formulas[${index}]`),
        ),
      );
    case "MAX":
      return Math.max(
        ...formula.formulas.map((child, index) =>
          evaluateFormula(child, context, `${path}.formulas[${index}]`),
        ),
      );
    case "CLAMP": {
      const value = evaluateFormula(formula.formula, context, `${path}.formula`);
      return Math.min(formula.max, Math.max(formula.min, value));
    }
  }
}
