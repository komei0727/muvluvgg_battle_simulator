import {
  FOLLOW_UP_ON_HIT_EFFECT_KINDS,
  STATUS_AILMENT_KINDS,
} from "../definitions/effect-action-payload.js";
import {
  DAMAGE_GRANTED_EFFECT_FIELDS,
  damageGrantedEffects,
} from "../definitions/damage-granted-effects.js";
import type { EffectActionDefinitionId, SkillDefinitionId } from "../definitions/catalog-ids.js";
import {
  isPointAdditiveStat,
  STATUS_AILMENT_CONTINUOUS_DAMAGE_KINDS,
  type ActionKind,
} from "../definitions/catalog-enums.js";
import type { EffectActionDefinition } from "../definitions/effect-action-definition.js";
import type { SkillDefinition } from "../definitions/skill-definition.js";
import type { CatalogIntegrityViolation } from "./catalog-integrity-violation.js";
import {
  collectConditionEffectActionReferences,
  conditionContainsSelectedTargetState,
  conditionContainsTriggerSkillUseHit,
  conditionContainsTriggerSkillUseDamage,
  triggerScopedConditionKindIn,
} from "./condition-inspection.js";
import { durationOf } from "./effect-action-inspection.js";
import { validateConditionEffectActionReferences } from "./effect-sequence-integrity.js";

/**
 * 1つの`EffectActionDefinition`だけを見て判定できる検証。大別して2種類ある。
 *
 * - 参照の実在（`effectActionDefinitionIds`／`targetSkillDefinitionId`等）。
 * - 「schemaは受理するが実装が対応していない形」の拒否。どれも`EffectApplied`と
 *   しては成功するのに効果が一度も作用しないsilent partial implementationになるため、
 *   Catalogロード時点で拒否する。
 *
 * `validateEffectAction`はkind別の独立した節が並ぶ長い関数のままである。次の分割は
 * 「kind別ハンドラ表（`Record<kind, validator[]>`）へ展開する」形が候補だが、
 * `EffectActionDefinition`のkind別payload分解（`effect-action-group-resolver`側の
 * REF-015と同じ判断）と揃えるべきであり、そちらの結論が出るまで保留する。
 */
export function validateEffectAction(
  effectAction: EffectActionDefinition,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  skills: ReadonlyMap<SkillDefinitionId, SkillDefinition>,
  violations: CatalogIntegrityViolation[],
): void {
  // `ConditionDefinition`はSkill/Memory側だけでなく`DurationDefinition`にも2か所ある
  // （R-EFF-08の`expiration.conditions`と、EFF-005の`counterUpdates[].trigger.condition`）。
  // どちらも同じ評価器（`trigger-condition-evaluator.ts`）で解決されるため、参照検証も
  // 同じ規則で行わないと、存在しないIDを指す条件が常に偽のままロードを通ってしまう。
  const duration = durationOf(effectAction);
  if (duration !== undefined) {
    validateConditionEffectActionReferences(
      [
        ...(duration.expiration?.conditions ?? []).flatMap(collectConditionEffectActionReferences),
        ...(duration.counterUpdates ?? []).flatMap((counterUpdate) =>
          collectConditionEffectActionReferences(counterUpdate.trigger.condition),
        ),
      ],
      effectActions,
      effectAction.effectActionDefinitionId,
      violations,
    );
    // R-PS-01: trigger専用kind（`TRIGGER_SCOPED_CONDITION_KINDS`）は
    // `TriggerDefinition.condition`専用。`expiration.conditions`は保持者スコープの
    // 特殊失効条件であり、この専用契約の対象外の配置としてロード時に拒否する
    // （`counterUpdates[].trigger.condition`はTriggerDefinitionそのものなので許可）。
    const scopedKind = (duration.expiration?.conditions ?? [])
      .map((condition) => triggerScopedConditionKindIn(condition))
      .find((kind) => kind !== undefined);
    if (scopedKind !== undefined) {
      violations.push({
        targetId: effectAction.effectActionDefinitionId,
        rule: `${scopedKind}_REQUIRES_TRIGGER`,
        message: `a ${scopedKind} condition is trigger-scoped (TriggerDefinition.condition only) — expiration.conditions of "${effectAction.effectActionDefinitionId}" cannot declare it`,
      });
    }
  }
  if (
    duration !== undefined &&
    [
      ...(duration.expiration?.conditions ?? []),
      ...(duration.counterUpdates ?? []).map((counterUpdate) => counterUpdate.trigger.condition),
    ].some(conditionContainsSelectedTargetState)
  ) {
    // R-PS-09: 保持者スコープの失効条件・AppliedEffectスコープのcounterはPSの発動判定
    // ではなく、評価経路もユニット一覧を渡さないため選択を解決できない。
    violations.push({
      targetId: effectAction.effectActionDefinitionId,
      rule: "SELECTED_TARGET_STATE_REQUIRES_PS_TRIGGER",
      message: `a SELECTED_TARGET_STATE condition is only evaluable in a PS trigger condition or a PS activationCondition — the duration (expiration.conditions / counterUpdates) of "${effectAction.effectActionDefinitionId}" cannot declare it`,
    });
  }
  if (
    duration !== undefined &&
    [
      ...(duration.expiration?.conditions ?? []),
      ...(duration.counterUpdates ?? []).map((counterUpdate) => counterUpdate.trigger.condition),
    ].some(conditionContainsTriggerSkillUseHit)
  ) {
    violations.push({
      targetId: effectAction.effectActionDefinitionId,
      rule: "TRIGGER_SKILL_USE_HIT_REQUIRES_PS_TRIGGER",
      message: `a TRIGGER_SKILL_USE_HIT / TRIGGER_SKILL_USE_TARGET condition is only evaluable in a PS trigger condition or a PS activationCondition — the duration (expiration.conditions / counterUpdates) of "${effectAction.effectActionDefinitionId}" cannot declare it`,
    });
  }
  if (
    duration !== undefined &&
    [
      ...(duration.expiration?.conditions ?? []),
      ...(duration.counterUpdates ?? []).map((counterUpdate) => counterUpdate.trigger.condition),
    ].some(conditionContainsTriggerSkillUseDamage)
  ) {
    violations.push({
      targetId: effectAction.effectActionDefinitionId,
      rule: "TRIGGER_SKILL_USE_DAMAGE_REQUIRES_PS_SKILL",
      message: `a TRIGGER_SKILL_USE_DAMAGE condition is only evaluable while a PS resolves its steps — the duration (expiration.conditions / counterUpdates) of "${effectAction.effectActionDefinitionId}" cannot declare it`,
    });
  }
  if (effectAction.kind === "EFFECT_IMMUNITY" || effectAction.kind === "REMOVE_EFFECTS") {
    for (const referencedId of effectAction.payload.effectActionDefinitionIds ?? []) {
      if (!effectActions.has(referencedId)) {
        violations.push({
          targetId: effectAction.effectActionDefinitionId,
          rule: "DANGLING_REFERENCE",
          message: `${effectAction.kind} payload.effectActionDefinitionIds references undefined EffectActionDefinition "${referencedId}"`,
        });
      }
    }
  }
  // `MARKER_STACK_DECAY_OVER_TIME.linkedEffects`（Issue #673レビュー対応）: 参照先が
  // 存在しない定義はロード時点で拒否する。EFFECT_IMMUNITY/REMOVE_EFFECTSの
  // `effectActionDefinitionIds`と同じ`DANGLING_REFERENCE`。
  if (effectAction.kind === "APPLY_MARKER") {
    for (const referencedId of effectAction.payload.decay?.linkedEffects ?? []) {
      if (!effectActions.has(referencedId)) {
        violations.push({
          targetId: effectAction.effectActionDefinitionId,
          rule: "DANGLING_REFERENCE",
          message: `APPLY_MARKER payload.decay.linkedEffects references undefined EffectActionDefinition "${referencedId}"`,
        });
      }
    }
  }
  // R-SUB-02第3項（DMG-005、Issue #190、`SUBUNIT_ADDITIONAL_DAMAGE_DEBUFF`）:
  // 追加デバフは別のEffectActionDefinitionへの参照として書く。参照先が存在しない
  // 定義はロード時点で拒否し（`EFFECT_IMMUNITY`/`REMOVE_EFFECTS`の
  // `effectActionDefinitionIds`と同じ`DANGLING_REFERENCE`）、`APPLY_STAT_MOD`以外を
  // 指す定義も拒否する — 追加デバフの付与を実装しているのは
  // `effect-action-group-resolver.ts`の`grantSubUnitAdditionalDamageDebuffSteps`
  // だけで、その経路が扱えるのは`APPLY_STAT_MOD`（付与＋CombatStat再計算）である。
  // 対応kindが増えたときはこの検証と同時に広げ、Catalogが受理する形と実行できる形を
  // ずらさない（`MARKER`カテゴリのREMOVE_EFFECTSと同じ「黙ってno-opにしない」方針）。
  if (effectAction.kind === "APPLY_SUBUNIT") {
    const debuff = effectAction.payload.additionalDamage.debuff;
    if (debuff !== undefined) {
      const referenced = effectActions.get(debuff.effectActionDefinitionId);
      if (referenced === undefined) {
        violations.push({
          targetId: effectAction.effectActionDefinitionId,
          rule: "DANGLING_REFERENCE",
          message: `APPLY_SUBUNIT payload.additionalDamage.debuff references undefined EffectActionDefinition "${debuff.effectActionDefinitionId}"`,
        });
      } else if (referenced.kind !== "APPLY_STAT_MOD") {
        violations.push({
          targetId: effectAction.effectActionDefinitionId,
          rule: "TYPE_MISMATCH",
          message: `APPLY_SUBUNIT payload.additionalDamage.debuff must reference an APPLY_STAT_MOD EffectActionDefinition, but "${debuff.effectActionDefinitionId}" is a ${referenced.kind}`,
        });
      }
    }
  }
  // R-FUP-01（Issue #474）: 追撃のonHitEffectsも`APPLY_SUBUNIT`のdebuffと同じ
  // 「参照として書き、ロード時点で存在とkindを検証する」規約に従う。実行経路
  // （`grantFollowUpOnHitEffectSteps`）が付与経路を持つkind
  // （`FOLLOW_UP_ON_HIT_EFFECT_KINDS`）以外は黙ってno-opにしない。
  if (effectAction.kind === "APPLY_FOLLOW_UP_ATTACK") {
    for (const onHitEffect of effectAction.payload.onHitEffects ?? []) {
      const referenced = effectActions.get(onHitEffect.effectActionDefinitionId);
      if (referenced === undefined) {
        violations.push({
          targetId: effectAction.effectActionDefinitionId,
          rule: "DANGLING_REFERENCE",
          message: `APPLY_FOLLOW_UP_ATTACK payload.onHitEffects references undefined EffectActionDefinition "${onHitEffect.effectActionDefinitionId}"`,
        });
      } else if (!(FOLLOW_UP_ON_HIT_EFFECT_KINDS as readonly string[]).includes(referenced.kind)) {
        violations.push({
          targetId: effectAction.effectActionDefinitionId,
          rule: "TYPE_MISMATCH",
          message: `APPLY_FOLLOW_UP_ATTACK payload.onHitEffects must reference one of ${FOLLOW_UP_ON_HIT_EFFECT_KINDS.join("/")}, but "${onHitEffect.effectActionDefinitionId}" is a ${referenced.kind}`,
        });
      }
    }
  }
  // DAMAGEが命中した対象へ付与する効果は、追撃のonHitEffectsと付与経路を共有するため、
  // 参照できるkindも同じ集合に限る。
  if (effectAction.kind === "DAMAGE") {
    for (const [field, read] of Object.entries(DAMAGE_GRANTED_EFFECT_FIELDS)) {
      for (const { effectActionDefinitionId } of read(effectAction.payload)) {
        const referenced = effectActions.get(effectActionDefinitionId);
        if (referenced === undefined) {
          violations.push({
            targetId: effectAction.effectActionDefinitionId,
            rule: "DANGLING_REFERENCE",
            message: `DAMAGE payload.${field} references undefined EffectActionDefinition "${effectActionDefinitionId}"`,
          });
        } else if (
          !(FOLLOW_UP_ON_HIT_EFFECT_KINDS as readonly string[]).includes(referenced.kind)
        ) {
          violations.push({
            targetId: effectAction.effectActionDefinitionId,
            rule: "TYPE_MISMATCH",
            message: `DAMAGE payload.${field} must reference one of ${FOLLOW_UP_ON_HIT_EFFECT_KINDS.join("/")}, but "${effectActionDefinitionId}" is a ${referenced.kind}`,
          });
        }
      }
    }
  }
  // R-EFF-09: 命中時付与（DAMAGEの`hitConfirmedEffects`と`selfMarkerHits.precedingEffects`・追撃の`onHitEffects`・
  // サブユニット追加ダメージのdebuff）はヒット・対象ごとに付与されるため、1回の
  // スキル使用で何体へ何回付与されるかを定義から限定できない。`SKILL_USE_ANY_HOLDER`の
  // `PARENT`は1スキル使用につき1体・1回でなければならず、同じ`SkillUseId`の親が2つ
  // 付くと一方の失効が他方とその子まで巻き込むため、これらの経路からの参照を拒否する。
  for (const referencedId of perHitGrantedEffectActionIds(effectAction)) {
    const referenced = effectActions.get(referencedId);
    const referencedDuration = referenced !== undefined ? durationOf(referenced) : undefined;
    if (
      referencedDuration?.linkedEffectGroupScope === "SKILL_USE_ANY_HOLDER" &&
      referencedDuration.linkedEffectGroupRole === "PARENT"
    ) {
      violations.push({
        targetId: effectAction.effectActionDefinitionId,
        rule: "AMBIGUOUS_SKILL_USE_ANY_HOLDER_PARENT",
        message: `grants "${referencedId}", a linkedEffectGroupScope "SKILL_USE_ANY_HOLDER" PARENT, per hit: one skill use may grant that PARENT to at most one unit once, since members are keyed only by the SkillUseId (R-EFF-09)`,
      });
    }
  }
  // R-EFF-04 `countTriggerSkillUse`: 追撃の命中時付与は、追撃バフを付与したPSの契機より
  // 後の別の攻撃で起きるため、その時点で進行中の契機のスキル使用を保証できない。
  if (effectAction.kind === "APPLY_FOLLOW_UP_ATTACK") {
    for (const onHitEffect of effectAction.payload.onHitEffects ?? []) {
      const referenced = effectActions.get(onHitEffect.effectActionDefinitionId);
      if (
        referenced !== undefined &&
        durationOf(referenced)?.timeLimit?.countTriggerSkillUse === true
      ) {
        violations.push({
          targetId: effectAction.effectActionDefinitionId,
          rule: "TRIGGER_SKILL_USE_BINDING_UNSUPPORTED_TRIGGER",
          message: `APPLY_FOLLOW_UP_ATTACK payload.onHitEffects grants "${onHitEffect.effectActionDefinitionId}", which declares timeLimit.countTriggerSkillUse — a follow-up hit happens in a later attack than the triggering skill use, so the effect would never be applied nor expire (R-EFF-04)`,
        });
      }
    }
  }
  // R-STA-01「パーセントポイント加算ステータス」／Q-STA-04（Issue #460）: 会心率・
  // 会心ダメージボーナス・属性相性ボーナスはそれ自体がパーセンテージで表される値であり、
  // 補正もパーセンテージの加減算としてだけ与えられる。`RATIO`（基本値への割合乗算）を
  // 宣言すると「会心率20%へ会心率5%上昇が乗って21%」という別の式で黙って解決され、
  // 重複可のデバフほど乖離が拡大する。分類の正本（`isPointAdditiveStat`）は
  // `calculateCombatStat`の式分岐と共有しており、ドメイン側で正しく分岐しても
  // Catalog側で再発できる余地を残さないため投入時点でも拒否する。
  //
  // `RATIO`をこの3ステータスでは加算と解釈する設計は採らない — 同じ語が対象ステータスに
  // よって別の式を意味すると、Catalog投入時に定義を読んだだけでは結果を推測できなくなる。
  if (
    effectAction.kind === "APPLY_STAT_MOD" &&
    effectAction.payload.valueType === "RATIO" &&
    isPointAdditiveStat(effectAction.payload.stat)
  ) {
    violations.push({
      targetId: effectAction.effectActionDefinitionId,
      rule: "UNSUPPORTED_POINT_ADDITIVE_STAT_RATIO",
      message: `APPLY_STAT_MOD stat "${effectAction.payload.stat}" is a percentage-point additive stat (R-STA-01, Q-STA-04): corrections are added as percentage points, so valueType must be "FIXED", not "RATIO"`,
    });
  }
  // Issue #129: COOLDOWN_MANIPULATIONの対象スキル存在チェック。所有者一致は
  // `checkCooldownManipulationOwnership`（Unit視点でのみ判定可能）が担う。
  if (effectAction.kind === "COOLDOWN_MANIPULATION") {
    if (!skills.has(effectAction.payload.targetSkillDefinitionId)) {
      violations.push({
        targetId: effectAction.effectActionDefinitionId,
        rule: "DANGLING_REFERENCE",
        message: `COOLDOWN_MANIPULATION payload.targetSkillDefinitionId references undefined SkillDefinition "${effectAction.payload.targetSkillDefinitionId}"`,
      });
    }
  }
  // R-HEAL-03（M7-005、Issue #184）: `continuous-heal-service.ts`は
  // `timing: {eventType: "ActionStarted", targetSelector: "EFFECT_OWNER"}`
  // （production Catalogの継続回復13件がすべて使う唯一の組み合わせ）だけを
  // 発火させる。`timing`はスキーマ上任意の文字列を取れるため、他の組み合わせを
  // 指定した定義は`CAP_CONTINUOUS_HEAL`（IMPLEMENTED）を宣言していても
  // 「`EffectApplied`として成功するが一度も回復しない」silent partial
  // implementationになる。`APPLY_MARKER`の未対応Duration
  // （`UNSUPPORTED_MARKER_DURATION`）と同じく、Catalogロード時点で拒否する。
  if (effectAction.kind === "APPLY_CONTINUOUS_HEAL") {
    const timing = effectAction.payload.timing;
    if (timing.eventType !== "ActionStarted" || timing.targetSelector !== "EFFECT_OWNER") {
      violations.push({
        targetId: effectAction.effectActionDefinitionId,
        rule: "UNSUPPORTED_CONTINUOUS_HEAL_TIMING",
        message: `APPLY_CONTINUOUS_HEAL only implements timing {eventType: "ActionStarted", targetSelector: "EFFECT_OWNER"} (R-HEAL-03, M7-005), received {eventType: "${timing.eventType}", targetSelector: "${timing.targetSelector}"}`,
      });
    }
  }
  // R-DOT-01（DMG-008、Issue #189）「付与対象の行動開始時に発生する」: 継続ダメージが
  // 発生するのは保持者自身の`ActionStarted`だけである。`timing`はスキーマ上任意の
  // 文字列を取れるため、他の組み合わせを指定した定義は`CAP_CONTINUOUS_DAMAGE`
  // （IMPLEMENTED）を宣言していても「`EffectApplied`として成功するが一度も
  // ダメージを与えない」silent partial implementationになる。
  if (effectAction.kind === "APPLY_CONTINUOUS_DAMAGE") {
    const timing = effectAction.payload.timing;
    if (timing.eventType !== "ActionStarted" || timing.targetSelector !== "EFFECT_OWNER") {
      violations.push({
        targetId: effectAction.effectActionDefinitionId,
        rule: "UNSUPPORTED_CONTINUOUS_DAMAGE_TIMING",
        message: `APPLY_CONTINUOUS_DAMAGE only implements timing {eventType: "ActionStarted", targetSelector: "EFFECT_OWNER"} (R-DOT-01, DMG-008), received {eventType: "${timing.eventType}", targetSelector: "${timing.targetSelector}"}`,
      });
    }
  }
  // R-HEAL-04（`M7-005-HEAL-LINK`、Issue #229）: 回復リンクの転送先は付与時点に
  // 解決して`AppliedEffect.healingLink`へ焼き込む。`heal-application-service.ts`は
  // 回復適用時にそのユニットIDしか参照しないため、付与時点で確定しない
  // `TargetReference`（`TRIGGER_*`/`BINDING`/`LAST_*`）は「`EffectApplied`として
  // 成功するが転送先が決まらない」silent partial implementationになる。
  if (effectAction.kind === "APPLY_HEALING_LINK") {
    if (effectAction.payload.transferTo.kind !== "SELF") {
      violations.push({
        targetId: effectAction.effectActionDefinitionId,
        rule: "UNSUPPORTED_HEALING_LINK_TRANSFER_TARGET",
        message: `APPLY_HEALING_LINK only implements transferTo {kind: "SELF"} (R-HEAL-04, M7-005-HEAL-LINK), received {kind: "${effectAction.payload.transferTo.kind}"}`,
      });
    }
  }
  collectDefensiveInterventionViolations(effectAction, violations);
  // `marker-duration.ts`はACTION/TURN単位のDuration減算だけを実装する（`BATTLE`は
  // 本来減算不要のため対象外扱いで問題ない）。`consumption`（消費条件）・
  // `expiration`（特殊失効条件）・`HIT`/`SKILL_USE`単位の`timeLimit`はschema上
  // `APPLY_MARKER`へ設定できてしまうが、実装が存在しないため、指定してもMarkerが
  // 消費・失効しないまま`CAP_MARKER`（`IMPLEMENTED`）がpreflightを素通りさせて
  // しまう。対応するまでCatalogロード時点で明示的に拒否する。
  if (effectAction.kind === "APPLY_MARKER") {
    const markerDuration = effectAction.payload.duration;
    if (markerDuration.consumption !== undefined) {
      violations.push({
        targetId: effectAction.effectActionDefinitionId,
        rule: "UNSUPPORTED_MARKER_DURATION",
        message:
          "APPLY_MARKER.duration.consumption is not yet supported: Marker consumption (R-EFF-07 equivalent) is not implemented (marker-duration.ts)",
      });
    }
    if (markerDuration.expiration !== undefined) {
      violations.push({
        targetId: effectAction.effectActionDefinitionId,
        rule: "UNSUPPORTED_MARKER_DURATION",
        message:
          "APPLY_MARKER.duration.expiration is not yet supported: Marker special expiration conditions (R-EFF-08 equivalent) are not implemented",
      });
    }
    if (
      markerDuration.timeLimit !== undefined &&
      markerDuration.timeLimit.unit !== "ACTION" &&
      markerDuration.timeLimit.unit !== "TURN" &&
      markerDuration.timeLimit.unit !== "BATTLE"
    ) {
      violations.push({
        targetId: effectAction.effectActionDefinitionId,
        rule: "UNSUPPORTED_MARKER_DURATION",
        message: `APPLY_MARKER.duration.timeLimit.unit "${markerDuration.timeLimit.unit}" is not yet supported: only ACTION/TURN decrement and BATTLE (no decrement) are implemented (marker-duration.ts)`,
      });
    }
    // EFF-005/Issue #162: `AppliedEffect`スコープのRuntimeCounter更新
    // （`counterUpdates`）はschema上`APPLY_MARKER`へも設定できてしまうが、
    // `MarkerState`の期間機構自体（consumption/expiration/HIT・SKILL_USE単位
    // timeLimit）が上と同じ理由で未実装のため、counterUpdatesだけを宣言しても
    // 更新もexpiration評価も行われない。
    if (markerDuration.counterUpdates !== undefined && markerDuration.counterUpdates.length > 0) {
      violations.push({
        targetId: effectAction.effectActionDefinitionId,
        rule: "UNSUPPORTED_MARKER_DURATION",
        message:
          "APPLY_MARKER.duration.counterUpdates is not yet supported: Marker RuntimeCounter (R-EFF-11 AppliedEffect scope) requires Marker expiration, which is not implemented",
      });
    }
  }
  // R-EFF-10（`MARKER_REMOVAL_ON_SOURCE_DEATH`、M7-020、Issue #279）: 付与者の
  // 戦闘不能による解除は、`APPLY_MARKER`なら`marker-source-defeat-service.ts`の
  // `findMarkersRemovedOnSourceDefeat`が`MarkerState.sourceUnitId`（付与分ごとの付与者）を
  // 見て判定する。`APPLY_SHIELD`（Issue #660）は同じファイルの
  // `findEffectsRemovedOnSourceDefeat`が`AppliedEffect.sourceUnitId`を見て判定し、
  // `expireEffects`（R-EFF-08と同じ`EffectExpired`経路）へ合流する。それ以外の
  // kindには同じ判定を行う失効機構が無いため（`expiration.conditions`にも
  // ユニットの戦闘不能を判定するkindが存在しない）、この2kind以外へ宣言すると
  // 「付与自体は成功するのに付与者が倒れても何も起きない」silent partial
  // implementationになる。
  if (
    duration?.removeOnSourceDefeated === true &&
    effectAction.kind !== "APPLY_MARKER" &&
    effectAction.kind !== "APPLY_SHIELD"
  ) {
    violations.push({
      targetId: effectAction.effectActionDefinitionId,
      rule: "UNSUPPORTED_SOURCE_DEFEATED_REMOVAL",
      message: `duration.removeOnSourceDefeated is only supported on APPLY_MARKER and APPLY_SHIELD (R-EFF-10, M7-020, Issue #660): this kind has no source-defeat expiration mechanism, received kind "${effectAction.kind}"`,
    });
  }
  // R-EFF-09: `SKILL_USE`／`SKILL_USE_ANY_HOLDER`範囲は付与分ごとのインスタンスが付与時の
  // `SkillUseId`を持つことを前提にする。REFRESH/REPLACEは既存の付与分をその場で作り直し、
  // 付与キーが新しいスキル使用へ移るため、前の付与で紐づけた子がどの親の解除でも消えなくなる。
  if (
    effectAction.kind === "APPLY_MARKER" &&
    (duration?.linkedEffectGroupScope === "SKILL_USE" ||
      duration?.linkedEffectGroupScope === "SKILL_USE_ANY_HOLDER") &&
    (effectAction.payload.stack.policy === "REFRESH" ||
      effectAction.payload.stack.policy === "REPLACE")
  ) {
    violations.push({
      targetId: effectAction.effectActionDefinitionId,
      rule: "UNSUPPORTED_SKILL_USE_LINKED_GROUP_SCOPE",
      message: `duration.linkedEffectGroupScope "${duration.linkedEffectGroupScope}" is not supported on APPLY_MARKER with stack.policy "${effectAction.payload.stack.policy}" (R-EFF-09): the grant is rebuilt in place under the new SkillUseId, orphaning the children linked to the previous grant`,
    });
  }
  // R-EFF-12（`DYNAMIC_DURATION_ON_REAPPLY`、M7-014、Issue #268）: 再付与時の動的
  // 期間を解決するのは`resolveDurationOnReapply`（`effect-grant-service.ts`）を
  // 通る付与経路だけである。`APPLY_MARKER`は`marker-apply-service.ts`が
  // `stack.policy`（R-EFF-10）で再付与を解決してこの経路を通らず、FREEZEは
  // R-STS-03「再付与時に期間延長や増幅率加算を行わない」により
  // `grantFreezeStatus`が既存インスタンスをそのまま返す。どちらも`reapply`を
  // 宣言できてしまうと「付与自体は成功するのに期間だけ差し替わらない」silent
  // partial implementationになる。
  if (duration?.reapply !== undefined) {
    if (effectAction.kind === "APPLY_MARKER") {
      violations.push({
        targetId: effectAction.effectActionDefinitionId,
        rule: "UNSUPPORTED_DYNAMIC_DURATION_REAPPLY",
        message:
          "APPLY_MARKER.duration.reapply is not supported: Marker re-application is resolved by stack.policy (R-EFF-10, marker-apply-service.ts), not by resolveDurationOnReapply",
      });
    }
    if (effectAction.kind === "APPLY_STATUS" && effectAction.payload.status === "FREEZE") {
      violations.push({
        targetId: effectAction.effectActionDefinitionId,
        rule: "UNSUPPORTED_DYNAMIC_DURATION_REAPPLY",
        message:
          'APPLY_STATUS status "FREEZE" duration.reapply is not supported: freeze re-application is a no-op (R-STS-03, freeze-grant-service.ts), so the dynamic duration would never be evaluated',
      });
    }
  }
}

/**
 * R-STA-03／R-EFF-05（Issue #519）: 同じ`kindKey`を宣言した定義群は1つの同種
 * グループになる。グループは単一の規則で解決される（最強1件の選択、上限までの
 * インスタンス数）ため、鍵を共有しながら解決規則が食い違う定義群は
 * 「どの定義から付与されたか」で結果が変わってしまい、グループ鍵の意味を失う。
 * `validateEffectAction`と違い定義1件では判定できないため、全定義を見てから
 * `buildCatalogIndex`が一度だけ呼ぶ。
 *
 * 鍵を宣言しない定義は`EffectActionDefinitionId`が鍵になるが、そちらはIDの一意性
 * （`DUPLICATE_ID`）により常に1定義1グループであり、この検証の対象にならない。
 *
 * グループ内の代表は`effectActionDefinitionId`の辞書順で最初の1件とし、違反は
 * それ以外の定義側へ報告する — 検証結果を定義の入力順に依存させないためである。
 */
export function validateEffectKindKeyGroups(
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  violations: CatalogIntegrityViolation[],
): void {
  const groups = new Map<string, EffectActionDefinition[]>();
  for (const effectAction of effectActions.values()) {
    const kindKey = effectAction.kindKey;
    if (kindKey === undefined) {
      continue;
    }
    const group = groups.get(kindKey) ?? [];
    group.push(effectAction);
    groups.set(kindKey, group);
  }

  for (const [kindKey, group] of groups) {
    if (group.length < 2) {
      continue;
    }
    const [representative, ...rest] = [...group].sort((a, b) =>
      a.effectActionDefinitionId < b.effectActionDefinitionId ? -1 : 1,
    );
    for (const effectAction of rest) {
      const inconsistent = (message: string): void => {
        violations.push({
          targetId: effectAction.effectActionDefinitionId,
          rule: "INCONSISTENT_EFFECT_KIND_KEY_GROUP",
          message: `kindKey "${kindKey}" is shared with "${representative!.effectActionDefinitionId}", but ${message} (R-STA-03/R-EFF-05 resolve a kindKey group by a single rule, Issue #519)`,
        });
      };
      const a = stackingOf(representative!);
      const b = stackingOf(effectAction);
      // 片方が重複あり・片方が重複なしだと、同じグループの一部だけが最強選択に入る。
      if (a?.mode !== b?.mode) {
        inconsistent(
          `their stacking.mode differ ("${a?.mode ?? "none"}" vs "${b?.mode ?? "none"}")`,
        );
      }
      // 重複なしの最強選択はkindを問わず鍵で絞り込むが、合成は種別ごとに別の値
      // （能力値・シールド被ダメージ倍率など）へ掛かる。種別が混ざると、ある種別の
      // 補正が別種別の補正を非採用にしたと記録しつつ、計算側では非採用の補正が掛かる。
      if (
        representative!.kind !== effectAction.kind &&
        (a?.mode === "NON_STACKABLE" || b?.mode === "NON_STACKABLE")
      ) {
        inconsistent(
          `their kinds differ ("${representative!.kind}" vs "${effectAction.kind}") under NON_STACKABLE`,
        );
      }
      // `stacking.max`は`EffectKindKey`単位で数えるため、鍵を共有する定義が違う上限を
      // 宣言すると、同じ保持数でもどの定義で付与しようとしたかで判定が変わる。
      if (a?.max !== b?.max) {
        inconsistent(
          `their stacking.max differ (${String(a?.max ?? null)} vs ${String(b?.max ?? null)})`,
        );
      }
      // R-DMG-04/R-EFF-05: 重複なしの与/被ダメージ補正は、同じ鍵の最強1件を選んでから
      // そのヒットに効くかを判定する。向き・ダメージタイプ・動的条件が食い違うと、そのヒットに
      // 効かない補正が効く補正を押しのける（与ダメージ+25%が被ダメージ−40%に負けて消える）。
      if (
        representative!.kind === "APPLY_DAMAGE_MOD" &&
        effectAction.kind === "APPLY_DAMAGE_MOD" &&
        (a?.mode === "NON_STACKABLE" || b?.mode === "NON_STACKABLE")
      ) {
        const left = representative!.payload;
        const right = effectAction.payload;
        if (left.direction !== right.direction) {
          inconsistent(
            `their APPLY_DAMAGE_MOD direction differ ("${left.direction}" vs "${right.direction}") under NON_STACKABLE`,
          );
        }
        if (left.damageType !== right.damageType) {
          inconsistent(
            `their APPLY_DAMAGE_MOD damageType differ (${String(left.damageType)} vs ${String(right.damageType)}) under NON_STACKABLE`,
          );
        }
        if (JSON.stringify(left.condition ?? null) !== JSON.stringify(right.condition ?? null)) {
          inconsistent("their APPLY_DAMAGE_MOD condition differ under NON_STACKABLE");
        }
        // R-DMG-09: ガードは独立倍率、それ以外は加算合成へ入る。経路の違う補正を1件に絞ると、
        // 一方の経路の補正が他方の経路の補正を押しのける。
        if ((left.guard ?? false) !== (right.guard ?? false)) {
          inconsistent("their APPLY_DAMAGE_MOD guard differ under NON_STACKABLE");
        }
      }
      // 別ステータス・別valueTypeの補正を同種と宣言するのは定義ミスであり、
      // 受理すると攻撃力バフと防御力バフのうち強い1件だけが有効になる。
      if (representative!.kind === "APPLY_STAT_MOD" && effectAction.kind === "APPLY_STAT_MOD") {
        if (representative!.payload.stat !== effectAction.payload.stat) {
          inconsistent(
            `their APPLY_STAT_MOD stat differ ("${representative!.payload.stat}" vs "${effectAction.payload.stat}")`,
          );
        }
        if (representative!.payload.valueType !== effectAction.payload.valueType) {
          inconsistent(
            `their APPLY_STAT_MOD valueType differ ("${representative!.payload.valueType}" vs "${effectAction.payload.valueType}")`,
          );
        }
      }
    }
  }
}

/** 種類キー。宣言しない定義は自身のIDが種類になる。 */
function kindKeyOf({ kindKey, effectActionDefinitionId }: EffectActionDefinition): string {
  return kindKey ?? effectActionDefinitionId;
}

/** 名指しの解除（`SPECIFIC_EFFECT`・`decay.linkedEffects`）で直接解除できる効果を生む定義か。 */
function grantsRemovableEffect(effectAction: EffectActionDefinition): boolean {
  // Markerは`AppliedEffect`ではなく、`REMOVE_MARKER`だけが解除する。
  return effectAction.kind !== "APPLY_MARKER" && durationOf(effectAction)?.dispellable === true;
}

/**
 * 効果を名指しする解除の検証。解除は指定IDだけでなく同じ種類の別定義由来の効果にも及ぶため、
 * 可否は種類ごとに全定義を見て判定する。
 *
 * - 1つの`decay.linkedEffects`に同じ種類を複数書くと、1スタックの逓減で同種の効果が指定の
 *   数だけ外れるため、同一IDも別IDも拒否する。
 * - 直接解除できる効果を生む定義が無い指定は一度も作用しない。`REMOVE_EFFECTS`では他の指定や
 *   カテゴリで解除できる場合も、作用しないIDごとに拒否する。
 *
 * 未定義のIDは`DANGLING_REFERENCE`が報告する。
 */
export function validateSpecificEffectRemovals(
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  violations: CatalogIntegrityViolation[],
): void {
  const removableKinds = new Set(
    [...effectActions.values()].filter(grantsRemovableEffect).map(kindKeyOf),
  );
  for (const effectAction of effectActions.values()) {
    const { effectActionDefinitionId: targetId } = effectAction;
    let path: string;
    let referencedIds: readonly EffectActionDefinitionId[];
    if (effectAction.kind === "APPLY_MARKER") {
      path = "decay.linkedEffects";
      referencedIds = effectAction.payload.decay?.linkedEffects ?? [];
    } else if (
      effectAction.kind === "REMOVE_EFFECTS" &&
      effectAction.payload.categories.includes("SPECIFIC_EFFECT")
    ) {
      path = "effectActionDefinitionIds";
      referencedIds = effectAction.payload.effectActionDefinitionIds ?? [];
    } else {
      continue;
    }
    const seenKinds = new Map<string, EffectActionDefinitionId>();
    for (const referencedId of referencedIds) {
      const referenced = effectActions.get(referencedId);
      if (referenced === undefined) {
        continue;
      }
      const kindKey = kindKeyOf(referenced);
      if (!removableKinds.has(kindKey)) {
        violations.push({
          targetId,
          rule: "SPECIFIC_EFFECT_NEVER_REMOVABLE",
          message: `${effectAction.kind} payload.${path} names "${referencedId}", but no EffectActionDefinition of its kind "${kindKey}" grants a dispellable effect`,
        });
      }
      const duplicated = seenKinds.get(kindKey);
      if (effectAction.kind === "APPLY_MARKER" && duplicated !== undefined) {
        violations.push({
          targetId,
          rule: "DUPLICATE_DECAY_LINKED_EFFECT_KIND",
          message: `APPLY_MARKER payload.${path} names "${referencedId}", but "${duplicated}" of the same kind "${kindKey}" is already listed`,
        });
      }
      seenKinds.set(kindKey, referencedId);
    }
  }
}

/** R-STS-01の状態異常（気絶・凍結・暗闇・炎上・毒）を付与する定義か。 */
function grantsStatusAilment(effectAction: EffectActionDefinition | undefined): boolean {
  switch (effectAction?.kind) {
    case "APPLY_STATUS": {
      const { status } = effectAction.payload;
      return STATUS_AILMENT_KINDS.some((ailment) => ailment === status);
    }
    case "APPLY_CONTINUOUS_DAMAGE": {
      const { continuousDamageKind } = effectAction.payload;
      return STATUS_AILMENT_CONTINUOUS_DAMAGE_KINDS.some(
        (ailment) => ailment === continuousDamageKind,
      );
    }
    default:
      return false;
  }
}

/**
 * 免疫の指定のうち、一度も作用しないものを拒否する。
 *
 * - `SPECIFIC_EFFECT`は定義IDごとに判定する。継続効果もマーカーも付与しない定義は免疫と
 *   照合されないため、他の指定やカテゴリが有効でもそのIDを拒否する。
 * - `STATUS_BLOCKED`（R-EFF-07）は免疫自身が状態異常を防いだ時だけ消費する。防げる回数
 *   （`maxBlocks`）より多い消費回数は使い切れず、状態異常を防げない免疫では一度も消費しない。
 *
 * 未定義のIDは`DANGLING_REFERENCE`が報告する。
 */
export function validateEffectImmunities(
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  violations: CatalogIntegrityViolation[],
): void {
  for (const effectAction of effectActions.values()) {
    if (effectAction.kind !== "EFFECT_IMMUNITY") {
      continue;
    }
    const { effectActionDefinitionId: targetId, payload } = effectAction;
    const { categories, maxBlocks, statKinds } = payload;
    const referencedIds = categories.includes("SPECIFIC_EFFECT")
      ? (payload.effectActionDefinitionIds ?? [])
      : [];
    for (const referencedId of referencedIds) {
      const referenced = effectActions.get(referencedId);
      if (referenced !== undefined && durationOf(referenced) === undefined) {
        violations.push({
          targetId,
          rule: "SPECIFIC_EFFECT_NEVER_BLOCKABLE",
          message: `EFFECT_IMMUNITY payload.effectActionDefinitionIds names "${referencedId}", but ${referenced.kind} grants no effect that an immunity could reject`,
        });
      }
    }
    const { consumption } = payload.duration;
    if (consumption?.kind !== "STATUS_BLOCKED") {
      continue;
    }
    if (maxBlocks !== null && consumption.maxCount > maxBlocks) {
      violations.push({
        targetId,
        rule: "STATUS_BLOCKED_EXCEEDS_MAX_BLOCKS",
        message: `EFFECT_IMMUNITY payload.duration.consumption.maxCount (${consumption.maxCount}) exceeds payload.maxBlocks (${maxBlocks}), so STATUS_BLOCKED can never use it up`,
      });
    }
    const canBlockAilment =
      categories.includes("STATUS") ||
      (categories.includes("DEBUFF") && statKinds === undefined) ||
      referencedIds.some((referencedId) => grantsStatusAilment(effectActions.get(referencedId)));
    if (!canBlockAilment) {
      violations.push({
        targetId,
        rule: "STATUS_BLOCKED_NEVER_CONSUMED",
        message: `EFFECT_IMMUNITY payload.duration.consumption is STATUS_BLOCKED, but its targets (categories: ${categories.join(", ")}${
          statKinds !== undefined ? `; statKinds: ${statKinds.join(", ")}` : ""
        }${
          referencedIds.length > 0 ? `; effectActionDefinitionIds: ${referencedIds.join(", ")}` : ""
        }) include no status ailment`,
      });
    }
  }
}

/**
 * R-EFF-09: 同じ`linkedEffectGroupId`を共有する定義群は、カスケード範囲
 * （`linkedEffectGroupScope`、省略時`BATTLE`）を揃えなければならない。食い違うと、
 * 保持ユニット内に閉じるメンバーと横断するメンバーが混在し、どの範囲で連動するかが
 * どのメンバーから辿ったかで変わってしまう。代表の選び方と報告先は
 * `validateEffectKindKeyGroups`と同じ（辞書順の先頭を代表にし、残りへ報告する）。
 */
export function validateLinkedEffectGroupScopes(
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  violations: CatalogIntegrityViolation[],
): void {
  const groups = new Map<string, EffectActionDefinition[]>();
  for (const effectAction of effectActions.values()) {
    const groupId = durationOf(effectAction)?.linkedEffectGroupId;
    if (groupId === undefined || groupId === null) {
      continue;
    }
    const group = groups.get(groupId) ?? [];
    group.push(effectAction);
    groups.set(groupId, group);
  }
  const scopeOf = (effectAction: EffectActionDefinition): string =>
    durationOf(effectAction)?.linkedEffectGroupScope ?? "BATTLE";
  for (const [groupId, group] of groups) {
    const [representative, ...rest] = [...group].sort((a, b) =>
      a.effectActionDefinitionId.localeCompare(b.effectActionDefinitionId),
    );
    for (const effectAction of rest) {
      if (scopeOf(effectAction) !== scopeOf(representative!)) {
        violations.push({
          targetId: effectAction.effectActionDefinitionId,
          rule: "INCONSISTENT_LINKED_EFFECT_GROUP_SCOPE",
          message: `linkedEffectGroupId "${groupId}" is shared with "${representative!.effectActionDefinitionId}", but their linkedEffectGroupScope differ ("${scopeOf(representative!)}" vs "${scopeOf(effectAction)}")`,
        });
      }
    }
  }
}

/**
 * R-EFF-10: `ADD`は同じ`markerId`の付与分を複数保持するが、`REFRESH`／`REPLACE`は
 * 保持する1つの付与分を作り直す前提で、どの付与分を更新するかを決められない。
 * 同じ`markerId`をADDとREFRESH/REPLACEの両方で付与する定義は拒否し、REFRESH/REPLACE
 * 側へ報告する。
 */
export function validateMarkerStackPolicies(
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  violations: CatalogIntegrityViolation[],
): void {
  const byMarkerId = new Map<string, EffectActionDefinition[]>();
  for (const effectAction of effectActions.values()) {
    if (effectAction.kind !== "APPLY_MARKER") {
      continue;
    }
    const group = byMarkerId.get(effectAction.payload.markerId) ?? [];
    group.push(effectAction);
    byMarkerId.set(effectAction.payload.markerId, group);
  }
  const policyOf = (effectAction: EffectActionDefinition): string =>
    effectAction.kind === "APPLY_MARKER" ? effectAction.payload.stack.policy : "";
  for (const [markerId, group] of byMarkerId) {
    const additive = group.find((effectAction) => policyOf(effectAction) === "ADD");
    if (additive === undefined) {
      continue;
    }
    for (const effectAction of group) {
      const policy = policyOf(effectAction);
      if (policy === "REFRESH" || policy === "REPLACE") {
        violations.push({
          targetId: effectAction.effectActionDefinitionId,
          rule: "MIXED_MARKER_STACK_POLICY",
          message: `markerId "${markerId}" is granted with stack.policy "${policy}" here and "ADD" by "${additive.effectActionDefinitionId}" (R-EFF-10): ADD keeps several grants, so ${policy} cannot tell which grant to rebuild`,
        });
      }
    }
  }
}

/** `stacking`を持つkindだけが宣言できる合成規則。持たないkindは`undefined`。 */
function stackingOf(
  effectAction: EffectActionDefinition,
): { readonly mode: string; readonly max: number | null } | undefined {
  switch (effectAction.kind) {
    case "APPLY_STAT_MOD":
      return effectAction.payload.stacking;
    case "APPLY_DAMAGE_MOD":
    case "APPLY_HEALING_MOD":
    case "APPLY_RESOURCE_GAIN_MOD":
    case "APPLY_SKILL_POWER_MOD":
    case "APPLY_SKILL_POWER_BONUS":
    case "APPLY_SHIELD_DAMAGE_MOD":
      return { mode: effectAction.payload.stacking.mode, max: null };
    default:
      return undefined;
  }
}

/**
 * R-INT-01〜03（DMG-006、Issue #188）: 防御介入系4kindが実装済みの形だけを宣言している
 * ことを検証する。実装は次に限られ、いずれもproduction Catalogの全行がこの形である。
 *
 * - `APPLY_TARGET_REDIRECT.redirectTo` / `APPLY_COVER.coverer`: `SELF`（付与時点で
 *   解決してインスタンスへ焼き込む、`APPLY_HEALING_LINK.transferTo`と同じ制限）
 * - `APPLY_TARGET_REDIRECT.appliesTo.actionKinds` / `APPLY_COVER.appliesTo.actionKinds`:
 *   `["DAMAGE"]`。R-INT-01が介入の評価点として定めるのは`DamageWillBeApplied`の後だけで
 *   あり、`damage-application-service.ts`も`"DAMAGE"`でしか介入解決を呼ばない。
 *   `DEBUFF`を含む宣言は「`EffectApplied`として成功するがデバフ付与には一度も作用
 *   しない」silent no-opになり、`ANY`も同じ理由でDAMAGE以外には作用しない
 * - `APPLY_COVER.damageShareRate`: `1`（R-INT-02第1項「防御側を肩代わり者へ変更する」。
 *   1未満は1ヒットを2体へ分割適用することになり、R-INT-02が規定しない）
 * - `APPLY_REFLECT.reflectTo`: `TRIGGER_SOURCE`（R-INT-03の反射先＝元ダメージの攻撃者）
 * - `APPLY_REFLECT.allowRecursiveReflect`: `false`（R-INT-03第2項「反射からさらに
 *   反射を発生させない」）
 * - `APPLY_DEATH_SURVIVAL.trigger.lethalDamageOnly`: `true`（R-INT-01 #5の致死耐えは
 *   HPが0へ落ちる量が確定した時点でだけ成立する）
 */
function collectDefensiveInterventionViolations(
  effectAction: EffectActionDefinition,
  violations: CatalogIntegrityViolation[],
): void {
  const targetId = effectAction.effectActionDefinitionId;
  const unsupported = (message: string): void => {
    violations.push({ targetId, rule: "UNSUPPORTED_DEFENSIVE_INTERVENTION", message });
  };
  const requireDamageOnlyAppliesTo = (actionKinds: readonly ActionKind[]): void => {
    if (actionKinds.some((kind) => kind !== "DAMAGE")) {
      unsupported(
        `${effectAction.kind} only implements appliesTo.actionKinds ["DAMAGE"] (R-INT-01 evaluates defensive interventions after DamageWillBeApplied only, DMG-006), received [${actionKinds.join(", ")}]`,
      );
    }
  };

  switch (effectAction.kind) {
    case "APPLY_TARGET_REDIRECT": {
      if (effectAction.payload.redirectTo.kind !== "SELF") {
        unsupported(
          `APPLY_TARGET_REDIRECT only implements redirectTo {kind: "SELF"} (R-INT-01, DMG-006), received {kind: "${effectAction.payload.redirectTo.kind}"}`,
        );
      }
      requireDamageOnlyAppliesTo(effectAction.payload.appliesTo.actionKinds);
      return;
    }
    case "APPLY_COVER": {
      requireDamageOnlyAppliesTo(effectAction.payload.appliesTo.actionKinds);
      if (effectAction.payload.coverer.kind !== "SELF") {
        unsupported(
          `APPLY_COVER only implements coverer {kind: "SELF"} (R-INT-02, DMG-006), received {kind: "${effectAction.payload.coverer.kind}"}`,
        );
      }
      if (effectAction.payload.damageShareRate !== 1) {
        unsupported(
          `APPLY_COVER only implements damageShareRate 1 (R-INT-02 replaces the defender itself; a partial share would split one hit across two defenders, which R-INT-02 does not define), received ${effectAction.payload.damageShareRate}`,
        );
      }
      return;
    }
    case "APPLY_REFLECT": {
      if (effectAction.payload.reflectTo.kind !== "TRIGGER_SOURCE") {
        unsupported(
          `APPLY_REFLECT only implements reflectTo {kind: "TRIGGER_SOURCE"} (R-INT-03, DMG-006), received {kind: "${effectAction.payload.reflectTo.kind}"}`,
        );
      }
      if (effectAction.payload.allowRecursiveReflect) {
        unsupported(
          'APPLY_REFLECT only implements allowRecursiveReflect false (R-INT-03 "反射からさらに反射を発生させない")',
        );
      }
      return;
    }
    case "APPLY_DAMAGE_LINK": {
      // R-INT-01 #3／R-LNK-01〜03（DMG-007、Issue #187）。`linkTo`は付与時点で
      // `AppliedEffect.damageLink.linkToUnitId`（単一ユニット）へ焼き込むため、
      // その時点で高々1体へ解決できる参照だけを実装する。`SELF`は付与者、
      // `BINDING`は同じEffectSequenceが解決済みのTargetBindingであり、どちらも
      // 付与時点に確定している。`TRIGGER_SOURCE`/`TRIGGER_TARGET`/`LAST_*`は
      // 付与時点のcontextに残っていないか複数体になりうるため受け付けない
      // （`APPLY_HEALING_LINK.transferTo`が`SELF`だけなのと同じ理由）。
      if (
        effectAction.payload.linkTo.kind !== "SELF" &&
        effectAction.payload.linkTo.kind !== "BINDING"
      ) {
        unsupported(
          `APPLY_DAMAGE_LINK only implements linkTo {kind: "SELF"} and {kind: "BINDING"} (R-LNK-01/02 resolve the destination at grant time, DMG-007), received {kind: "${effectAction.payload.linkTo.kind}"}`,
        );
      }
      return;
    }
    case "APPLY_DEATH_SURVIVAL": {
      if (!effectAction.payload.trigger.lethalDamageOnly) {
        unsupported(
          "APPLY_DEATH_SURVIVAL only implements trigger.lethalDamageOnly true (R-INT-01 #5 resolves the survival at the moment HP would reach 0)",
        );
      }
      return;
    }
    default:
      return;
  }
}

/**
 * 命中時付与として参照する`EffectActionDefinitionId`（DAMAGEの`hitConfirmedEffects`と
 * `selfMarkerHits.precedingEffects`、
 * 追撃の`onHitEffects`、サブユニット追加ダメージのdebuff）。いずれもヒット・対象ごとに
 * 付与されるため、1回のスキル使用での付与先・回数を定義から限定できない。
 */
function perHitGrantedEffectActionIds(
  effectAction: EffectActionDefinition,
): readonly EffectActionDefinitionId[] {
  switch (effectAction.kind) {
    case "DAMAGE":
      return damageGrantedEffects(effectAction.payload).map(
        (effect) => effect.effectActionDefinitionId,
      );
    case "APPLY_FOLLOW_UP_ATTACK":
      return (effectAction.payload.onHitEffects ?? []).map(
        (effect) => effect.effectActionDefinitionId,
      );
    case "APPLY_SUBUNIT": {
      const debuff = effectAction.payload.additionalDamage.debuff;
      return debuff !== undefined ? [debuff.effectActionDefinitionId] : [];
    }
    default:
      return [];
  }
}
