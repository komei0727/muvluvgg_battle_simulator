import type { EffectActionDefinitionId } from "../definitions/catalog-ids.js";
import {
  ACTION_SELECTION_UNEVALUABLE_CONDITION_KINDS,
  type ConditionDefinition,
} from "../definitions/condition-definition.js";
import type { TargetReference } from "../definitions/references.js";

/**
 * `ConditionDefinition`ツリー（AND/OR/NOTの入れ子）を降下する述語・収集関数。
 * どれも条件木だけを見る純関数で、EffectStepツリーの降下は
 * `effect-step-inspection.ts`が`effect-step-walk.ts`経由で行う。
 *
 * `domain/catalog`は`domain/battle`へ依存できない（module境界）ため、
 * `effect-step-condition-evaluator.ts`／`skill-resolution-service.ts`側の
 * 同名判定とは意図的な重複である。
 */

/** 条件木の中の`TargetReference`と、その定義path。 */
export interface ConditionTargetReferencePath {
  readonly reference: TargetReference;
  readonly path: string;
}

/**
 * `ConditionDefinition`内に埋め込まれた`TargetReference`（`TARGET_STATE`/
 * `TARGET_HAS_MARKER`/`TARGET_HAS_EFFECT`/`POSITION_RELATION`/`TARGET_SET_COUNT`の
 * `target`）を再帰的に収集する。step自身の`target`だけを見る検証はcondition内の
 * 参照を素通ししてしまうため（`TRIGGER_SOURCE`/`TRIGGER_TARGET`の
 * `CAP_TRIGGER_CONTEXT`宣言、`LAST_*`の`MISSING_PRECEDING_RESULT`）、条件木側も
 * 同じ規則で走査する。
 */
export function collectConditionTargetReferences(
  condition: ConditionDefinition,
): readonly TargetReference[] {
  switch (condition.kind) {
    case "TARGET_STATE":
    case "TARGET_HAS_MARKER":
    case "TARGET_HAS_EFFECT":
    case "TARGET_EFFECT_COUNT":
    case "ATTRIBUTE_ADVANTAGE":
    case "POSITION_RELATION":
    case "TARGET_SET_COUNT":
    case "TRIGGER_SKILL_USE_HIT":
    case "TRIGGER_SKILL_USE_TARGET":
      return [condition.target];
    case "AND":
    case "OR":
      return condition.conditions.flatMap((c) => collectConditionTargetReferences(c));
    case "NOT":
      return collectConditionTargetReferences(condition.condition);
    default:
      return [];
  }
}

export function conditionContainsTargetReferenceKind(
  condition: ConditionDefinition,
  kinds: ReadonlySet<string>,
): boolean {
  return collectConditionTargetReferences(condition).some((reference) => kinds.has(reference.kind));
}

/**
 * R-SKL-06/07（CAP_EFFECT_STEP_SET_CONDITION、Issue #227 RES-004集合条件）:
 * `condition`のどこかに`TARGET_SET_COUNT`が含まれるか。
 */
export function conditionContainsTargetSetCount(condition: ConditionDefinition): boolean {
  switch (condition.kind) {
    case "TARGET_SET_COUNT":
      return true;
    case "AND":
    case "OR":
      return condition.conditions.some((c) => conditionContainsTargetSetCount(c));
    case "NOT":
      return conditionContainsTargetSetCount(condition.condition);
    default:
      return false;
  }
}

/**
 * CAP_TRIGGER_PAYLOAD_IN_RESOLUTION（Issue #247 M7-001D）: `condition`のどこかに
 * `EVENT_PAYLOAD`が含まれるか。
 */
export function conditionContainsEventPayload(condition: ConditionDefinition): boolean {
  switch (condition.kind) {
    case "EVENT_PAYLOAD":
      return true;
    case "AND":
    case "OR":
      return condition.conditions.some((c) => conditionContainsEventPayload(c));
    case "NOT":
      return conditionContainsEventPayload(condition.condition);
    default:
      return false;
  }
}

/** `condition`のどこか（AND/OR/NOTの内側を含む）に指定kindが含まれるか。 */
export function conditionContainsKind(
  condition: ConditionDefinition,
  kind: ConditionDefinition["kind"],
): boolean {
  if (condition.kind === kind) {
    return true;
  }
  switch (condition.kind) {
    case "AND":
    case "OR":
      return condition.conditions.some((c) => conditionContainsKind(c, kind));
    case "NOT":
      return conditionContainsKind(condition.condition, kind);
    default:
      return false;
  }
}

/**
 * R-PS-01: trigger条件（`TriggerDefinition.condition`）専用のkind。どちらも発動契機の
 * イベントpayloadを最大HPと突き合わせる評価で、`EVENT_PAYLOAD`と違い
 * `effect-step-condition-evaluator.ts`が処理しない — PSのresolution stepに置かれても
 * Catalogロードは通るのに発動中の解決が例外で失敗するため、ロード時点で拒否する。
 */
export const TRIGGER_SCOPED_CONDITION_KINDS = ["DAMAGE_MAX_HP_RATIO", "HP_RATIO_CROSSED"] as const;
export type TriggerScopedConditionKind = (typeof TRIGGER_SCOPED_CONDITION_KINDS)[number];

/** `condition`が含むtrigger専用kindのうち最初の1つ（含まなければ`undefined`）。 */
export function triggerScopedConditionKindIn(
  condition: ConditionDefinition,
): TriggerScopedConditionKind | undefined {
  return TRIGGER_SCOPED_CONDITION_KINDS.find((kind) => conditionContainsKind(condition, kind));
}

/**
 * 行動選択時に評価できないkindのうち、専用の規則（`*_REQUIRES_TRIGGER`・
 * `SELECTED_TARGET_STATE_REQUIRES_PS_TRIGGER`・`TRIGGER_SKILL_USE_HIT_REQUIRES_PS_TRIGGER`・
 * `TRIGGER_SKILL_USE_DAMAGE_REQUIRES_PS_SKILL`・`EVENT_UNIT_REFERENCE_UNSUPPORTED`）が既に拒否するもの。同じ違反を二重に
 * 報告しないため、`ACTIVATION_CONDITION_UNEVALUABLE_KIND`はこれらを除いて報告する。
 */
const ACTION_SELECTION_KINDS_WITH_DEDICATED_RULE: ReadonlySet<ConditionDefinition["kind"]> =
  new Set([
    ...TRIGGER_SCOPED_CONDITION_KINDS,
    "SELECTED_TARGET_STATE",
    "TRIGGER_SKILL_USE_HIT",
    "TRIGGER_SKILL_USE_TARGET",
    "TRIGGER_SKILL_USE_DAMAGE",
    "EVENT_UNIT",
  ]);

/**
 * R-ACT-02: `condition`（AND/OR/NOTの内側を含む）が含む、行動選択時に評価できないkind
 * （`ACTION_SELECTION_UNEVALUABLE_CONDITION_KINDS`）のうち、専用の規則を持たないもの。
 */
export function actionSelectionUnevaluableKindsIn(
  condition: ConditionDefinition,
): ConditionDefinition["kind"][] {
  return ACTION_SELECTION_UNEVALUABLE_CONDITION_KINDS.filter(
    (kind) =>
      !ACTION_SELECTION_KINDS_WITH_DEDICATED_RULE.has(kind) &&
      conditionContainsKind(condition, kind),
  );
}

/**
 * `condition`のどこかに`TARGET_STATE`/`TARGET_HAS_MARKER`/`TARGET_HAS_EFFECT`/
 * `TARGET_EFFECT_COUNT`（Issue #649、`TARGET_HAS_EFFECT`の個数版）が含まれるか。
 * 参照先の`TargetReference`は問わない —
 * `effect-step-condition-evaluator.ts`の`evaluateEffectStepCondition`は
 * `TARGET_SET_COUNT`単独経路（`targetContext: undefined`）で呼ばれると、参照先が
 * `step.target`と一致するかどうかに関わらずこの4 kindへ到達した時点で例外を投げる
 * （`EffectStepTargetContext`が無ければ評価できないため）。一致する参照だけを
 * 対象にするとpreflightと実行時が食い違う。
 */
export function conditionContainsTargetStateOrMarker(condition: ConditionDefinition): boolean {
  switch (condition.kind) {
    case "TARGET_STATE":
    case "TARGET_HAS_MARKER":
    case "TARGET_HAS_EFFECT":
    case "TARGET_EFFECT_COUNT":
    case "ATTRIBUTE_ADVANTAGE":
      return true;
    case "AND":
    case "OR":
      return condition.conditions.some((c) => conditionContainsTargetStateOrMarker(c));
    case "NOT":
      return conditionContainsTargetStateOrMarker(condition.condition);
    default:
      return false;
  }
}

/** 対象ごとに真偽が変わるkind（`TARGET_STATE`/`TARGET_HAS_MARKER`/`TARGET_HAS_EFFECT`/`TARGET_EFFECT_COUNT`/`ATTRIBUTE_ADVANTAGE`）の参照をpath付きで集める。 */
export function collectTargetStateOrMarkerReferences(
  condition: ConditionDefinition,
  path: string,
): readonly ConditionTargetReferencePath[] {
  switch (condition.kind) {
    case "TARGET_STATE":
    case "TARGET_HAS_MARKER":
    case "TARGET_HAS_EFFECT":
    case "TARGET_EFFECT_COUNT":
    case "ATTRIBUTE_ADVANTAGE":
      return [{ reference: condition.target, path }];
    case "AND":
    case "OR":
      return condition.conditions.flatMap((c, i) =>
        collectTargetStateOrMarkerReferences(c, `${path}.conditions[${i}]`),
      );
    case "NOT":
      return collectTargetStateOrMarkerReferences(condition.condition, `${path}.condition`);
    default:
      return [];
  }
}

/**
 * 条件木内の全`TargetReference`を、パス付きで再帰的に収集する
 * （`collectConditionTargetReferences`のパス付き版）。cardinality検証は対象ごとの
 * 3 kindだけが対象だが、参照kindの検証は`TARGET_SET_COUNT`/`POSITION_RELATION`を
 * 含む全ての埋め込み参照へ及ぶ — どれも同じ評価器が解決するためである。
 */
export function collectConditionTargetReferencePaths(
  condition: ConditionDefinition,
  path: string,
): readonly ConditionTargetReferencePath[] {
  switch (condition.kind) {
    case "TARGET_STATE":
    case "TARGET_HAS_MARKER":
    case "TARGET_HAS_EFFECT":
    case "TARGET_EFFECT_COUNT":
    case "ATTRIBUTE_ADVANTAGE":
    case "POSITION_RELATION":
    case "TARGET_SET_COUNT":
    case "TRIGGER_SKILL_USE_HIT":
    case "TRIGGER_SKILL_USE_TARGET":
      return [{ reference: condition.target, path }];
    case "AND":
    case "OR":
      return condition.conditions.flatMap((c, i) =>
        collectConditionTargetReferencePaths(c, `${path}.conditions[${i}]`),
      );
    case "NOT":
      return collectConditionTargetReferencePaths(condition.condition, `${path}.condition`);
    default:
      return [];
  }
}

/**
 * DMG-007（Issue #187）: `TARGET_HAS_EFFECT.grantedBy: "SELF"`が指す「自身」は
 * **その条件を評価しているユニット**であり、実行時にそれを持っているのはPS/Memoryの
 * trigger条件evaluator（`trigger-condition-evaluator.ts`の`context.owner`）だけである。
 */
export function conditionUsesGrantedBy(condition: ConditionDefinition): boolean {
  switch (condition.kind) {
    case "TARGET_HAS_EFFECT":
    case "TARGET_EFFECT_COUNT":
      return condition.grantedBy !== undefined;
    case "AND":
    case "OR":
      return condition.conditions.some(conditionUsesGrantedBy);
    case "NOT":
      return conditionUsesGrantedBy(condition.condition);
    default:
      return false;
  }
}

/**
 * `TARGET_HAS_EFFECT.effectActionDefinitionIds`が指す参照を集める。条件木の中の
 * 参照はどこからも走査されておらず、ID体系だけ正しい存在しないIDを含むCatalogが
 * ロードに成功していた — その条件は実行時に一切一致しないsilent no-opになるため、
 * `EFFECT_IMMUNITY`/`REMOVE_EFFECTS`のpayload参照と同じ規則で拒否する。
 */
export function collectConditionEffectActionReferences(
  condition: ConditionDefinition,
): readonly EffectActionDefinitionId[] {
  switch (condition.kind) {
    case "TARGET_HAS_EFFECT":
    case "TARGET_EFFECT_COUNT":
      return condition.effectActionDefinitionIds ?? [];
    case "AND":
    case "OR":
      return condition.conditions.flatMap(collectConditionEffectActionReferences);
    case "NOT":
      return collectConditionEffectActionReferences(condition.condition);
    default:
      return [];
  }
}

/**
 * R-PS-09: `SELECTED_TARGET_STATE`を評価できるのはPSの発動判定（`triggering/`の
 * trigger条件評価器）だけで、EffectStep評価器・AS/EXの行動選択は処理しない。
 */
export function conditionContainsSelectedTargetState(condition: ConditionDefinition): boolean {
  return conditionContainsKind(condition, "SELECTED_TARGET_STATE");
}

/**
 * R-PS-04: `TRIGGER_SKILL_USE_HIT`・`TRIGGER_SKILL_USE_TARGET`を評価できるのはPSの
 * 候補検出・発動直前確認（trigger条件・PSの`activationCondition`）だけで、契機の
 * スキル使用の命中・処理対象を渡す経路は他に無い。
 */
export function conditionContainsTriggerSkillUseHit(condition: ConditionDefinition): boolean {
  return (
    conditionContainsKind(condition, "TRIGGER_SKILL_USE_HIT") ||
    conditionContainsKind(condition, "TRIGGER_SKILL_USE_TARGET")
  );
}

/**
 * R-SKL-08: `TRIGGER_SKILL_USE_DAMAGE`を評価できるのはPSのresolution stepだけで、
 * 契機スキル使用のダメージ合計を渡す経路は他に無い（trigger条件・`activationCondition`は
 * 元攻撃の効果処理中に評価され得るため、合計が確定していない）。
 */
export function conditionContainsTriggerSkillUseDamage(condition: ConditionDefinition): boolean {
  return conditionContainsKind(condition, "TRIGGER_SKILL_USE_DAMAGE");
}

/** R-SKL-08: conditionのどこかに`LAST_RESULT`が含まれるか。 */
export function conditionReferencesLastResult(condition: ConditionDefinition): boolean {
  switch (condition.kind) {
    case "LAST_RESULT":
      return true;
    case "AND":
    case "OR":
      return condition.conditions.some((c) => conditionReferencesLastResult(c));
    case "NOT":
      return conditionReferencesLastResult(condition.condition);
    default:
      return false;
  }
}

/**
 * 条件の評価に「使用者BattleUnit」が要るかどうか。`trigger-condition-evaluator.ts`が
 * `owner`不在で`DomainValidationError`にする条件種別と1対1で対応させる（R-MEM-04の
 * Memory検証が使う）。
 *
 * - `POSITION_RELATION`: 所有者の座標を基準にする。
 * - `RUNTIME_COUNTER`: `SkillRuntime`/`AppliedEffect`スコープのcounter保持者を要求する
 *   （Memoryはどちらも持たない）。
 * - `TARGET_STATE`の`SIDE`: 使用者から見た相対陣営を比べる。
 * - `ALIVE_UNIT_COUNT`の`excludeSelf`: 除外すべき「自身」が存在しない。
 * - 対象参照`SELF`・`TRIGGER_PRIMARY_TARGET`（`TARGET_STATE`/`TARGET_HAS_MARKER`/`TARGET_SET_COUNT`等）。
 */
export function conditionRequiresSourceUnit(condition: ConditionDefinition): boolean {
  switch (condition.kind) {
    // R-ATR-05: 攻撃側は評価しているユニット自身。R-PS-09: 選択の起点も同じ。
    // R-PS-04: 契機となったスキル使用の命中はPS所有者の発動判定でしか読めない。
    case "POSITION_RELATION":
    case "RUNTIME_COUNTER":
    case "ATTRIBUTE_ADVANTAGE":
    case "SELECTED_TARGET_STATE":
    case "TRIGGER_SKILL_USE_HIT":
    case "TRIGGER_SKILL_USE_TARGET":
    case "TRIGGER_SKILL_USE_DAMAGE":
      return true;
    case "ALIVE_UNIT_COUNT":
      return condition.excludeSelf === true;
    // `SIDE`は使用者から見た相対陣営なので、対象の参照先によらず使用者が要る。
    case "TARGET_STATE":
      return condition.field === "SIDE" || referencesSourceUnit(condition);
    // 本人を特定できるユニットがいなければ、本人・本人以外の味方は判定できない。
    case "EVENT_UNIT":
      return condition.relation === "SELF" || condition.relation === "OTHER_ALLY";
    case "AND":
    case "OR":
      return condition.conditions.some((child) => conditionRequiresSourceUnit(child));
    case "NOT":
      return conditionRequiresSourceUnit(condition.condition);
    default:
      return referencesSourceUnit(condition);
  }
}

/** `TRIGGER_PRIMARY_TARGET`は所有者から見た敵の先頭なので、`SELF`と同じく所有者が要る。 */
function referencesSourceUnit(condition: ConditionDefinition): boolean {
  return collectConditionTargetReferences(condition).some(
    (reference) => reference.kind === "SELF" || reference.kind === "TRIGGER_PRIMARY_TARGET",
  );
}

/**
 * R-TEX-03 #9（Issue #948）: `condition`のどこかが「対象が生存していない」を
 * `TARGET_STATE IS_ALIVE`の偽判定（`EQ false`・`NEQ true`、またはNOTで反転した
 * `EQ true`・`NEQ false`）で表しているか。戦術演習でブレイクを保留中の敵は生存として
 * 観測される（R-TEX-06 #4.3）ため、この形の「この攻撃で倒した場合」は演習で一度も
 * 成立しない。`IS_DEFEATED`で書く。
 */
export function conditionTestsIsAliveFalse(
  condition: ConditionDefinition,
  negated = false,
): boolean {
  switch (condition.kind) {
    case "TARGET_STATE": {
      if (condition.field !== "IS_ALIVE") {
        return false;
      }
      // NOTの内側では偽判定になる形を明示的に列挙する。`testsTrue`の単純な否定にすると、
      // 生存・戦闘不能のどちらでも真になる`NOT(GT false)`等まで撃破判定と誤認する。
      const testsFalse =
        (condition.op === "EQ" && condition.value === false) ||
        (condition.op === "NEQ" && condition.value === true);
      const testsTrue =
        (condition.op === "EQ" && condition.value === true) ||
        (condition.op === "NEQ" && condition.value === false);
      return negated ? testsTrue : testsFalse;
    }
    case "AND":
    case "OR":
      return condition.conditions.some((c) => conditionTestsIsAliveFalse(c, negated));
    case "NOT":
      return conditionTestsIsAliveFalse(condition.condition, !negated);
    default:
      return false;
  }
}
