import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadCatalogFromDirectory } from "./catalog-file-loader.js";
import { allProductionUnitIds } from "../../../testing/scenario/run-production-battle.js";

/**
 * Issue #46: promotes the retired Issue #41/#44 pilot fixture to the
 * production Catalog candidate at `catalog/`
 * (apps/api package root, per `docs/ddd/14_Catalog定義スキーマ.md`). These tests lock in
 * the conversion-mistake fixes found while re-checking raw/units/ against
 * the pilot fixture, so a future edit to `catalog/` cannot silently
 * reintroduce them.
 */

function catalogPath(): string {
  return fileURLToPath(new URL("../../../../catalog", import.meta.url));
}

describe("Catalog v2 production candidate: 10-unit promotion (Issue #46)", () => {
  it("IT-CAT-PROD-001: loads all 10 units from catalog/ without an integrity violation", () => {
    const catalog = loadCatalogFromDirectory(catalogPath());
    // Issue #159 (EFF-003): `CAP_STAT_MOD`/`CAP_COMPLEX_EXPIRATION` flipped to
    // IMPLEMENTED once ACTION/TURN duration decrement, consumption, special
    // expiration, and linkedEffectGroup cascade (R-EFF-04/06/07/08/09) wired
    // the real lifecycle (`capabilities.json`; 実データ経路は
    // `IT-UNIT-DOROTHEA-PIONEER-005`／`IT-UNIT-CLARA-TSUNDERE-004`／
    // `IT-UNIT-KARINA-DOWNER-006`／`IT-UNIT-SIENA-DIVA-006`／`IT-UNIT-FEE-ACTOR-005`／
    // `IT-UNIT-HARRIET-SAGE-004`〜`005`。当時の証跡だった
    // `IT-CAP-COMPLEX-EXPIRATION-PROD-001〜003` は REF-041／Issue #388 で retire した).
    // Issue #160 (EFF-004):
    // `CAP_MARKER` flipped to IMPLEMENTED once MarkerState stack policies and
    // ACTION/TURN duration expiration (R-EFF-10) wired the real lifecycle
    // (`UT-R-EFF-10-*`; 実データ経路は `IT-UNIT-AOI-ELEGANT-004`。当時の証跡だった
    // `IT-MARKER-PROD-001〜002` は REF-025／Issue #354 で retire した).
    // RES-001 (Issue #175):
    // `CAP_FORMULA` flipped to IMPLEMENTED once the general FormulaEvaluator
    // wired the real lifecycle (当時の証跡だった `IT-CAP-FORMULA-PROD-001〜004` は
    // REF-039／Issue #386 でユニット効果軸へ移送して retire した。実データ経路は
    // `IT-UNIT-FLUTE-VAMPIRE-001`・`IT-UNIT-AOI-ELEGANT-001`・
    // `IT-UNIT-LAURA-MOUNTAIN-001`・`IT-UNIT-AOI-GUARDIAN-001`・
    // `IT-UNIT-STELLA-STATUE-001`). Issue #217:
    // `SKL_JULIE_SNOW_PS2`/`SKL_MAO_COMMITTEE_PS1` corrected from a misused
    // `LAST_ACTION_TARGETS` (no preceding EffectAction result in their own
    // EffectSequence, R-SKL-08) to `TRIGGER_TARGET` (the actually-intended
    // "the AS/EX that triggered me" target, per raw/units/ design source).
    // RES-005 (Issue #172): `CAP_TRIGGER_CONTEXT` flipped to IMPLEMENTED once
    // `TRIGGER_SOURCE`/`TRIGGER_TARGET` effect-target resolution
    // (`skill-resolution-service.ts`/`target-selection-policy.ts`) and the
    // `HitPointReduced` basic pipeline event wired the real lifecycle
    // (`IT-UNIT-SUIRAN-CHAOS-004`, `SKL_SUIRAN_CHAOS_PS3`). Both of
    // `SKL_JULIE_SNOW_PS2`/`SKL_MAO_COMMITTEE_PS1` still require other
    // not-yet-implemented capabilities of their own before they fully
    // activate. Issue #170 (TGT-001):
    // `CAP_TARGET_DERIVED_AREA` flipped to IMPLEMENTED once `TargetSelectorDefinition`
    // `kind: BINDING_DERIVED` (`base`: SELF/BINDING) and `area` (ADJACENT_ORTHOGONAL,
    // DIRECTLY_AHEAD_OF_BASE, BEHIND_BASE, SAME_ROW_AS_BASE, SAME_COLUMN_AS_BASE,
    // R-TGT-04/05) plus `order` FARTHEST (R-TGT-03) and FRONT_ROW/BACK_ROW (R-TGT-06)
    // wired the real lifecycle (`IT-UNIT-LUCIE-MAID-004`).
    // RES-004 (Issue #171後半): `CAP_EFFECT_STEP_CONDITION` flipped to IMPLEMENTED
    // once ACTION step conditions referencing their own `target` (TARGET_STATE/
    // TARGET_HAS_MARKER) are evaluated per-target, always deferred to JIT
    // resolution time (`isEagerActionStep`) so a self-referencing condition sees
    // the state left by earlier steps and by this step's own `EffectStepStarting`
    // chain, not a stale pre-sequence/pre-timing-event snapshot
    // (`effect-step-condition-evaluator.ts`'s `EffectStepTargetContext`,
    // `skill-resolution-service.ts`'s `buildEffectStepPerTargetFilter`), wiring
    // the real lifecycle for `SKL_AOI_ELEGANT_EX`/`SKL_LUCIE_MAID_AS1`/
    // `SKL_LUCIE_MAID_PS2`/`SKL_ROSIE_ARTIST_PS2` (originally `IT-CAP-EFFSTEP-001〜004`,
    // migrated to the unit-effect axis by REF-036/Issue #383 —
    // `IT-UNIT-AOI-ELEGANT-005`/`IT-UNIT-LUCIE-MAID-006`/`007`, and the
    // `SKL_ROSIE_ARTIST_PS2` split is carried by `IT-UNIT-ROSIE-ARTIST-001`).
    // This capability's completion boundary is
    // narrowed to exclude "集合条件" (set-threshold) — no ConditionKind exists
    // for it yet, so it isn't part of what `IMPLEMENTED` claims here. It becomes
    // its own Capability entry once a concrete schema-supported design exists.
    // RES-004集合条件 (Issue #227): added that Capability, `CAP_EFFECT_STEP_SET_CONDITION`,
    // backed by the new `ConditionDefinition.kind: TARGET_SET_COUNT` and its
    // wiring into the EffectStep condition evaluator (ACTION/BRANCH). No
    // production Skill uses it yet (`SKL_LYDIA_GENIUS_AS1`/`SKL_ELENA_MOODMAKER_AS1`
    // need it in their AS `activationCondition`, `CAP_ACTION_ACTIVATION_CONDITION`
    // scope, handed off to #180/M7-003), so it stays `runtimeStatus: PLANNED`.
    // Mixing TARGET_SET_COUNT with a TARGET_STATE/TARGET_HAS_MARKER
    // that references an ACTION step's own target is now rejected outright
    // (`MIXED_STEP_TARGET_SET_CONDITION`) rather than runtime-quantified, since no
    // single-boolean reduction satisfied both the per-target and set-wide contracts.
    // Broadened to reject regardless of which TargetReference the TARGET_STATE/
    // TARGET_HAS_MARKER names (the TARGET_SET_COUNT-only runtime path has no
    // per-target context either way) and to cover BRANCH's own condition too.
    // Bumped again by Issue #225's unrelated catalog-src change (SKL_TATIANA_SAGE_EX).
    // Bumped again by TGT-002 (Issue #169): filter/order runtime evaluation lands,
    // resolving the 18 approximated catalog-src rows across 14 units that needed it.
    // Bumped again by M7-001B (Issue #243, EFFECT_IMMUNITY_STATUS_GRANULARITY):
    // `EFFECT_IMMUNITY.statusKinds` lands, resolving the UNIT_AOI_GUARDIAN/
    // UNIT_HIIRO_LONEWOLF approximated STUN-immunity rows to their precise form
    // and flipping `CAP_SPECIFIC_IMMUNITY` to IMPLEMENTED. The new
    // `CAP_STATUS_EFFECT_KIND` capability (still PLANNED) now gates
    // UNIT_LAYLA_ENTREPRENEUR's APPLY_STATUS(DAMAGE_IMMUNITY/GUARANTEED_HIT)
    // rows — previously mistagged with `CAP_SPECIFIC_IMMUNITY`, which kept the
    // unit unselectable only by accident; completing that capability would
    // otherwise have made it newly `selectable` while its APPLY_STATUS kinds
    // beyond STEALTH are still unimplemented (E2E-GOLDEN regression).
    // Bumped again by M7-001C (Issue #244): the remaining REMOVE_BUFF_CATEGORY
    // rows (UNIT_NOEL_RUMBLE PS2, UNIT_SHOUKA_SCHEMER EX/AS3, UNIT_SENKA_CHRISTMAS
    // PS2) convert to REMOVE_EFFECTS(categories:["BUFF"]); none of these units are
    // among the 10 promoted here, so `unitCount`/violation expectations are unaffected.
    // Bumped again by the same PR's re-review fix: CAP_REMOVE_EFFECTS's
    // verification.testCaseIds gained IT-REMOVE-EFFECTS-PROD-006/007.
    // Bumped again by M7-001D (Issue #247): new CAP_TRIGGER_PAYLOAD_IN_RESOLUTION
    // capability and UNIT_TARISA_TROUBLEMAKER's SKL_TARISA_TROUBLEMAKER_PS1
    // conversion; Tarisa is not among the 10 units promoted here either.
    // Bumped again by the same PR's re-review fix: CAP_TRIGGER_PAYLOAD_IN_RESOLUTION's
    // description/verification.testCaseIds gained targetCondition support and
    // UT-R-SKL-06-055/UT-CAT-IDX-080.
    // Bumped again by the same PR's second re-review fix: verification.testCaseIds
    // gained IT-CAP-TRIGGER-PAYLOAD-TARGETCOND-001/002 (real
    // PassiveActivationRuntime/buildEffectStepPerTargetFilter wiring proof).
    // Bumped again by Issue #180 (M7-003, CAP_ACTION_ACTIVATION_CONDITION):
    // AS/EX activationCondition evaluation lands in `action-selection-policy.ts`
    // (isUsable/isExUsable no longer throw on a non-TRUE kind). SKL_ELENA_MOODMAKER_AS1's
    // activationCondition is corrected from an unevaluable ALIVE_UNIT_COUNT
    // approximation to real TARGET_SET_COUNT/TARGET_STATE clauses (two new
    // targetBindings, TGT_LOW_HP_ALLIES/TGT_OTHER_ALLIES); SKL_LYDIA_GENIUS_AS1
    // gains a TARGET_SET_COUNT activationCondition against its existing TGT_COLUMNS
    // binding. Neither of the two promoted units here (Elena/Lydia aren't among
    // the 10) is affected, so `unitCount`/violation expectations are unchanged.
    // Bumped again by M7-004 (Issue #183): `capabilities.json`'s `CAP_HIT_COUNT_
    // EVASION`/`CAP_STATUS_EFFECT_KIND` descriptions were updated to record that
    // EVASION(R-HIT-02)/BLIND(R-HIT-03/R-STS-04)/FREEZE(R-STS-03)/DAMAGE_IMMUNITY
    // (R-DMG-02) now have real resolver support; both Capabilities stay PLANNED
    // (HIT_EVASION/CRITICAL_GUARANTEE/CRITICAL_PREVENTION/GUARANTEED_HIT remain
    // unimplemented and undocumented by any R-* rule). Neither of the 10 promoted
    // units here references these two Capabilities, so `unitCount`/violation
    // expectations are unchanged.
    // Bumped again by the same PR: new `CAP_ATTACK_DAMAGE_BONUS` (IMPLEMENTED,
    // ON_ATTACK_BONUS_DAMAGE_BUFF) and a new `LOWEST_ATTACK` `TargetOrderKey`
    // value on `CAP_TARGET_FILTER_ORDER` (already IMPLEMENTED). Both back
    // `SKL_ELENA_MOODMAKER_EX`'s de-approximated "lowest attack ally"
    // selection and its new attack-triggered bonus-damage buff
    // (`ACT_ELENA_MOODMAKER_EX_BONUS_DAMAGE`) — Elena is not among the 10
    // promoted units (still blocked separately by `CAP_DAMAGE_MOD`/DMG-002),
    // so `unitCount`/violation expectations here are unchanged.
    // Bumped again by M7-002 (Issue #185): `CAP_RESOURCE_MUTATION` (MODIFY_RESOURCE,
    // now including `resource: HP` for HP_DIRECT_COST) flipped to IMPLEMENTED, and
    // the new `CAP_RESOURCE_GAIN_MOD` (APPLY_RESOURCE_GAIN_MOD) was added as
    // IMPLEMENTED. `MODIFY_RESOURCE_CAPACITY`'s `CAP_RESOURCE_CAPACITY_MOD` stays
    // PLANNED (no production Catalog definition references it; see its updated
    // description). None of the 10 promoted units here references any of these
    // three Capabilities, so `unitCount`/violation expectations are unchanged.
    // Bumped again by RES-003A (Issue #257): `CAP_SUM_DAMAGE_RESULT` flipped to
    // IMPLEMENTED now that `SUM_DAMAGE_DEALT`/`SUM_DAMAGE_RECEIVED` accumulate per
    // EffectSequence resolution (`SkillUseId`). Only the 10 definitions that
    // reference `SUM_*` declare it, and none belongs to the 10 promoted units here
    // (Flute/Chizuru/Suiran etc. stay blocked by `CAP_DAMAGE_MOD`/`CAP_SHIELD`/
    // `CAP_CONTINUOUS_DAMAGE`), so `unitCount`/violation expectations are unchanged.
    // Bumped again by M7-007 (Issue #178): 6 static-stat-mod Memories were added
    // to `catalog-src/memories/`. Memories are not part of the 10 promoted units
    // here, so `unitCount`/violation expectations are unchanged.
    // Bumped again by M7-008 (Issue #176): the last 20 Memories (affiliation /
    // damage-mod / TurnStarted / Marker / enemy-side) were added, completing
    // `raw/memories/`. Same reasoning — units here are unchanged.
    // Bumped again by M7-010 (Issue #177, M7完了監査): `capabilities.json` only —
    // 9 orphaned `implementationTaskId`s were reassigned to the newly created
    // owner Issues (M7-002A / M7-015〜M7-019) and three descriptions corrected.
    // No `runtimeStatus` flipped and no Unit/Skill/EffectAction definition
    // changed, so `unitCount`/violation/`selectable` expectations are unchanged.
    // Bumped again for description wording: three of those descriptions
    // claimed the Capability was the *exclusive* blocker of some Units; measured
    // against the real Catalog none of the three is, so the wording was corrected.
    // Descriptions only — still no definition or `runtimeStatus` change.
    // Bumped again by M7-018 (Issue #272): `CAP_HIT_COUNT_EVASION` (R-HIT-04,
    // N-hit evasion) and `CAP_STATUS_EFFECT_KIND` (R-HIT-05, guaranteed hit)
    // flipped to IMPLEMENTED, and `UNIT_JUNKA_CHILDHOOD`'s shield rows dropped
    // their mis-classified `CAP_HIT_COUNT_EVASION` declaration (an
    // `APPLY_SHIELD` consumed by N incoming hits is `CAP_SHIELD`/DMG-004, not
    // evasion). Junka is not among the 10 promoted units here and stays blocked
    // by `CAP_DAMAGE_MOD`/`CAP_SHIELD`, so `unitCount`/violation/`selectable`
    // expectations here are unchanged.
    // Bumped again by M7-011 (Issue #265, EFFECT_APPLIED_CLASSIFICATION_PAYLOAD):
    // eight PS trigger conditions now filter `EffectApplied` by the effect
    // classification payload (`categories`/`effectKind`/`statusKind`) instead of
    // firing on any effect application (or, for the three that already declared
    // a condition, instead of never firing at all against a payload field that
    // did not exist). No `runtimeStatus` flipped — the Capability those skills
    // declare (`CAP_TRIGGER_CONTEXT`) was already IMPLEMENTED — so
    // `unitCount`/violation/`selectable` expectations here are unchanged.
    // Bumped again by M7-014 (Issue #268, DYNAMIC_DURATION_ON_REAPPLY):
    // `ACT_SIENA_DIVA_PS1_STUN` now declares `duration.reapply` (R-EFF-12), so
    // re-applying it onto a 1-action stun overwrites it with 2 actions instead
    // of being a no-op. Siena is not among the 10 promoted units here and no
    // `runtimeStatus` flipped, so `unitCount`/violation/`selectable`
    // expectations here are unchanged.
    // Bumped again by M7-012 (Issue #266, STACK_LIMIT_ON_STAT_MOD):
    // `ACT_TARISA_TROUBLEMAKER_PS1_ATK_UP` now declares `stacking.max: 14`
    // (R-EFF-05), matching the 「負けん気」 Marker's `stack.max`, so that buff stops
    // stacking past 14 instances. Tarisa is not among the 10 promoted units here
    // and no `runtimeStatus` flipped, so `unitCount`/violation/`selectable`
    // expectations here are unchanged.
    // Bumped again by M7-013 (Issue #267, LINKED_EFFECT_GROUP_CROSS_TYPE):
    // `ACT_TARISA_TROUBLEMAKER_PS1_MARKER`/`ACT_AOI_ELEGANT_AS1_MARKER_KOUYOU`
    // now declare `linkedEffectGroupId` + `linkedEffectGroupRole: PARENT`, and
    // the `AppliedEffect` children they gate (`..._PS1_ATK_UP`,
    // `..._AS1_KOUYOU_CRIT_DOWN`, `..._AS1_KOUYOU_DOT`) declare the same group
    // as `CHILD`, so removing the Marker now cascades to them (R-EFF-09 第1項).
    // Neither Tarisa nor Aoi is among the 10 promoted units here and no
    // `runtimeStatus` flipped, so `unitCount`/violation/`selectable`
    // expectations here are unchanged.
    // Bumped again by M7-020 (Issue #279, MARKER_REMOVAL_ON_SOURCE_DEATH):
    // `ACT_AOI_ELEGANT_AS1_MARKER_KOUYOU` now declares
    // `duration.removeOnSourceDefeated: true` (R-EFF-10), so 「高揚」 is released
    // the moment its granter is defeated and R-EFF-09 cascades its CHILD
    // effects away. Aoi is not among the 10 promoted units here and no
    // `runtimeStatus` flipped, so `unitCount`/violation/`selectable`
    // expectations here are unchanged.
    // Bumped again by M7-017 (Issue #271, CAP_RESOURCE_DISTRIBUTE): the
    // Capability flipped to `IMPLEMENTED`, but its only production declarer
    // (`UNIT_SUIRAN_CHAOS`) is not among the 10 promoted units here and stays
    // non-selectable through `CAP_DAMAGE_MOD`, so `unitCount`/violation/
    // `selectable` expectations here are unchanged.
    // Bumped again by DMG-002 (Issue #192, R-DMG-03/R-DMG-04): `CAP_DAMAGE_MOD`
    // flipped to IMPLEMENTED and 14 Catalog rows dropped their approximations
    // (`HP_RATIO_SCALE` formulas, `APPLY_DAMAGE_MOD` dynamic conditions). The
    // same PR added `CAP_TARGET_STATE_EXTENDED_FIELD` (M7-001E) and the missing
    // `CAP_SUBUNIT` declarations so the Units that `CAP_DAMAGE_MOD` had been
    // gating only by accident stay blocked by their real blocker. None of the
    // 10 units promoted here changed definition, so `unitCount`/violation/
    // `selectable` expectations here are unchanged.
    // Bumped again by M7-001E (Issue #248, TARGET_STATE_QUERY_BUFF_DEBUFF):
    // `CAP_TARGET_STATE_EXTENDED_FIELD`が`IMPLEMENTED`になり、新設の
    // `CAP_TARGET_EFFECT_QUERY`と対象5行（CHIYURU/FLUTE/MAIA/NOEL/SHOUKA）の
    // 近似解消が入った。ここで昇格した10 Unitの定義は変わらないため
    // `unitCount`/violation/`selectable`の期待値は据え置き。
    // Bumped again by RES-004-STATUS-CONDITION (Issue #224, AOE_PER_TARGET_CONDITION):
    // 炎上・毒を`STATUS`へ分類し、`SKL_CHIYURU_MAZE_EX`のAOE対象別条件と
    // MERU/NANAEの総称「状態異常」照会を`TARGET_HAS_EFFECT`へ統一した。
    // ここで昇格した10 Unitの定義は変わらないため期待値は据え置き。
    // Bumped again by DMG-005 (Issue #190, SUBUNIT_DURATION/
    // SUBUNIT_ADDITIONAL_DAMAGE_DEBUFF): `APPLY_SUBUNIT`へ`duration`と
    // `additionalDamage.damageType`/`debuff`を追加し、SHIRANA_SORA/OLGA_VETERAN/
    // NADYA_SUCCESSORの各サブユニット定義を近似なしへ更新した。ここで昇格した
    // 10 Unitの定義は変わらないため期待値は据え置き。
    // Bumped again by M7-001A (Issue #242, REMOVE_EFFECTS_CATEGORY_GAP):
    // `REMOVE_EFFECTS`のSHIELD/SUBUNITカテゴリを実行時に有効化し、YUI_HEIR EX
    // （敵単体のシールド全解除）とOLGA_VETERAN PS1（自身のシールド・サブユニット
    // 全解除）を近似なしへ更新した。ここで昇格した10 Unitの定義は変わらないため
    // 期待値は据え置き。
    // Bumped again by RES-004-TATIANA-EX (Issue #225): `CAP_DAMAGE_MOD`と
    // `CAP_EFFECT_STEP_CONDITION`の`verification.testCaseIds`へ
    // `IT-CAP-TATIANA-OMEN-PROD-001`〜`005`（`SKL_TATIANA_SAGE_EX`の「凶兆」
    // しきい値分岐の実ライフサイクル検証。REF-031／Issue #361 でユニット効果軸
    // `IT-UNIT-TATIANA-SAGE-004`〜`006` へ移送済み）を追加した。Unit・Skill・Effectの
    // 定義自体は変えていないため期待値は据え置き。
    // Bumped again by M7-015 (Issue #269): `CAP_MARKER_STACK_FORMULA`を
    // `IMPLEMENTED`へ更新し、`verification`へ`MARKER_COUNT_SCALE`の実ライフ
    // サイクル検証（`IT-CAP-MARKER-STACK-PROD-001`〜`006`。REF-043／Issue #390 で
    // ユニット効果軸 `IT-UNIT-CHIYURU-NEWYEAR-005`・`IT-UNIT-KARINA-DOWNER-007`・
    // `IT-UNIT-FEE-BATH-004` ほかへ移送済み）を登録した。
    // `.11`は同Capabilityの説明のselectable記述を
    // 監査時点の値から本PR後の実測（`UNIT_CHIYURU_NEWYEAR`・`UNIT_FEE_BATH`が
    // selectable）へ訂正した分。Unit・Skill・Effectの定義自体は変えていない
    // ため期待値は据え置き。
    // Bumped again by M7-016 (Issue #270): `CAP_CHARGE_RESTRICTION`を
    // `IMPLEMENTED`へ更新し、`verification`へチャージ中の回避・PS制限の実ライフ
    // サイクル検証（`IT-CAP-CHARGE-RESTRICTION-PROD-001`〜`005`）を登録した。
    // ここで昇格した10 Unitの定義は変わらないため期待値は据え置き
    // （新たにselectableになるのは`UNIT_MIRIAM_MAGE`・`UNIT_SIENA_OFFSTAGE`）。
    // Bumped again by M7-002A (Issue #255): `CAP_RESOURCE_CAPACITY_MOD`を
    // `IMPLEMENTED`へ更新し、`verification`へ`ACT_FLUTE_VAMPIRE_PS1_MAX_AP_UP`の
    // 実ライフサイクル検証（`IT-CAP-RESOURCE-CAPACITY-MOD-PROD-001`〜`003`）を
    // 登録した。`UNIT_FLUTE_VAMPIRE`は`CAP_DEATH_SURVIVAL`（#188）で非selectableの
    // ままであり、昇格10 Unitの定義・selectable集合はどちらも変わらない。
    // Bumped again by DMG-003A (Issue #295, R-CRT-03): `CAP_CRITICAL_CONTROL`
    // flipped to `IMPLEMENTED` once `APPLY_STATUS`'s CRITICAL_GUARANTEE/
    // CRITICAL_PREVENTION reached the real lifecycle (`resolveEffectiveCriticalMode`
    // + the resolver allow list), and `CAP_STATUS_EFFECT_KIND`'s description /
    // `verification.testCaseIds` dropped the retired UT-R-HIT-05-009 boundary.
    // Capability metadata only — no Unit/Skill/EffectAction definition changed,
    // so the 10 promoted units' `unitCount`/violation expectations are unchanged
    // (5 other production units do become newly `selectable`: 55 → 60,
    // recorded by the M7 audit, Issue #177).
    // `.5`: `CRITICAL_PREVENTION` is classified
    // as `DEBUFF` (not `BUFF`) by `effect-category-classifier.ts`, recorded in
    // `CAP_CRITICAL_CONTROL`'s description plus two more `verification.testCaseIds`.
    // Capability metadata only — no definition changed.
    // Bumped again by DMG-006 (Issue #188, R-INT-01〜03): `CAP_TARGET_REDIRECT` /
    // `CAP_COVER_DAMAGE` / `CAP_DEATH_SURVIVAL` flipped to `IMPLEMENTED` and the
    // missing `CAP_REFLECT_DAMAGE` was registered (47 → 48 capabilities), which
    // also let `SKL_LUNA_HUNGRY_PS1` convert its reflect without approximation
    // (`ACT_LUNA_HUNGRY_PS1_REDIRECT` / `ACT_LUNA_HUNGRY_PS1_REFLECT` added, its
    // cover moved onto the attacker like Karina's and Evie's). The 10 promoted
    // units' definitions are unchanged, but every remaining production unit
    // becomes `selectable` (60 → 69, recorded by the M7 audit, Issue #177).
    // `.7`: `appliesTo.actionKinds` beyond
    // `["DAMAGE"]` is rejected at Catalog load time
    // (`UNSUPPORTED_DEFENSIVE_INTERVENTION`) because `R-INT-01` only evaluates
    // defensive interventions after `DamageWillBeApplied`, recorded in
    // `CAP_TARGET_REDIRECT`'s and `CAP_COVER_DAMAGE`'s descriptions. Capability
    // metadata only — no definition changed (every production row already
    // declares `["DAMAGE"]`).
    // `.8` is DMG-007 (Issue #187, R-LNK-01〜03): `APPLY_DAMAGE_LINK` and
    // `CAP_DAMAGE_LINK_STATE` were added (48 → 49 capabilities), converting the
    // four `DAMAGE_LINK` ledger rows without approximation —
    // `ACT_SUIRAN_CASINO_AS1_DAMAGE_LINK`,
    // `ACT_DOROTHEA_PIONEER_PS1_LINK_TO_FARTHEST` /
    // `ACT_DOROTHEA_PIONEER_PS1_LINK_TO_NEAREST` (replacing the +35% incoming
    // damage approximation), `ACT_CHIZURU_DOMESTIC_PS1_DAMAGE_LINK`, and
    // `SKL_DOROTHEA_PIONEER_PS2`'s trigger narrowed to the links it granted.
    // None of the 10 promoted units is involved, so their definitions are
    // unchanged and `selectable` stays at 69.
    // `.9`: `ACT_SUIRAN_CASINO_AS1_DAMAGE_LINK`
    // now declares `timeLimit.owner: EFFECT_SOURCE` so the ally-held link shares
    // 劉翠蘭's clock with its parent shield, and every `APPLY_DAMAGE_LINK`
    // declares `polarity` because the same kind is used in both directions.
    // Capability metadata and the four DMG-007 rows only.
    // `.10` is DMG-009 (Issue #193, R-CFS-01/R-CFS-02/R-DTH-01): `APPLY_STATUS`
    // gained the `CONFUSION` and `DAMAGE_TO_HEAL` statuses, plus `CAP_CONFUSION`
    // and `CAP_DAMAGE_TO_HEAL` (49 → 51 capabilities). `SKL_OLGA_VETERAN_EX`'s
    // identifying marker became `ACT_OLGA_VETERAN_EX_CONFUSION` and
    // `SKL_TATIANA_SAGE_AS1` regained the omitted 幻惑 as
    // `ACT_TATIANA_SAGE_AS1_DAZZLE`, converting the last two
    // `CONFUSION_OR_DAMAGE_TO_HEAL` ledger rows without approximation. Neither
    // unit is one of the 10 promoted units, so `selectable` stays at 69.
    // `.11`: R-CFS-01's inversion is `ALLY`↔`ENEMY`
    // only, so `CAP_CONFUSION`'s description now spells out that `side: ALL` is
    // left alone. Capability metadata only — no definition changed.
    // `.12` (REF-021, Issue #324): review-provenance prefixes were stripped from
    // `capabilities.json` descriptions to match CLAUDE.md's comment convention.
    // Wording only — no definition, `runtimeStatus`, or `verification` changed,
    // so every expectation in this file stays the same.
    // `2026-08-05.1` is REL-008 (Issue #263, R-MEM-04): `CAP_MEMORY_GRANTED_MARKER`
    // flipped to `IMPLEMENTED` now that `MarkerStateResponse` /
    // `MarkerApplied` / `MarkerUpdated` publish the same `sourceUnitId`-or-
    // `sourceSide` union the Effect side already published, which unblocks
    // `MEM_ALWAYS_PICO_BESIDE_YOU` (the last non-selectable Memory). Capability
    // metadata only — no Unit/Skill/EffectAction definition changed, so
    // `unitCount`/violation/`selectable` expectations here stay the same.
    // `2026-08-06.1` is REL-001 (Issue #202): `CAP_EFFECT_STEP_SET_CONDITION`'s
    // `implementationTaskId` was repointed from the still-open waiting task
    // `M7-019` to `DMG-003`, the task that actually flipped it to
    // `IMPLEMENTED`, and four Capabilities that had only Domain-unit or
    // Schema/Mapper evidence gained production-path `verification.testCaseIds`.
    // Capability metadata only — no Unit/Skill/EffectAction definition changed,
    // and no `runtimeStatus` moved, so every expectation here stays the same.
    // `2026-08-07.1` is REL-002 (Issue #199): the synthetic
    // `UNIT_CI_SMOKE_TEST` (1 unit, 3 skills, 1 effect action) was removed now
    // that every converted character unit is `selectable` on `IMPLEMENTED`
    // capabilities alone. It is not one of the 10 promoted units, so the
    // `unitCount`/violation/`selectable` expectations here stay the same.
    // `2026-08-08.1` は REF-024（Issue #353）のユニット効果軸テストが、原文と実挙動の
    // 不一致を3件検出したことによる定義修正。いずれも EffectAction 定義自体は変えず、
    // 条件・判定順・付与先だけを直しているため `unitCount`/violation/`selectable` の
    // 期待値はそのまま。
    // (1) `SKL_SAYA_BUNNY_PS1`（ジャックポット、原文「自身の攻撃が会心攻撃になるたびに
    // 発動」）は `CriticalCheckResolved` に条件を持たず、会心しなかった攻撃でも発動して
    // いた。同じイベントを使う `SKL_LAYLA_ENTREPRENEUR_PS2` と揃えて
    // `EVENT_PAYLOAD.result EQ true` を課した。
    // (2) `SKL_ELENA_MOODMAKER_EX`（原文は最も攻撃力が高い味方と低い味方の**双方**へ
    // 「攻撃時に攻撃力×15%のダメージを追加するバフ」を付与する）は
    // `ACT_ELENA_MOODMAKER_EX_BONUS_DAMAGE` を `TGT_LOW` step にしか持たず、高攻撃側が
    // 取りこぼされていた。`TGT_HIGH` step へも追加した。
    // (3) `SKL_KOTOHA_REBEL_AS2` の憤怒分岐を
    // 組み替えたもの。`TARGET_HAS_MARKER` はマーカーを1つも保持しない対象に対して
    // `countCondition` の演算子によらず false を返すため、原文「1個以下：威力187.2で
    // 1ヒット」を `LTE 1` で表すと憤怒0個が漏れて「3個以上」の腕へ落ちていた
    // （憤怒を配るのはAS1だけなので、0個は戦闘開始直後に必ず到達する）。上の閾値から
    // 順に判定し最後のelseで0個・1個を受ける形へ変更した。EffectActionの定義自体は
    // 変わらず、判定順だけが変わるため `unitCount`/violation/`selectable` の期待値は
    // そのまま。
    // `2026-08-08.2` は REF-026（Issue #356）の第2バッチが検出した原文との不一致。
    // いずれも EffectAction の種別・対象構造は変えず、trigger の selector・Formula
    // 種別・参照する DAMAGE 結果だけを直しているため、`unitCount`/violation/
    // `selectable` の期待値はそのまま。
    // (1) 「自身がアクティブスキルを使用／攻撃した後」を `targetSelector: SELF` で
    // 表していた3件（`SKL_AOI_GUARDIAN_PS1`／`SKL_URUU_TIMID_PS1`／
    // `SKL_ROSIE_ARTIST_PS2`）は、`SkillUseStarting`/`SkillUseCompleted` が
    // **スキルの対象**を `targetUnitIds` に載せるため、自分自身を対象に取る使用でしか
    // 候補化されなかった。原文に対象の限定がないものは `ANY`、「攻撃した」ものは
    // `ENEMY` へ直した。
    // (2) `SKL_FLUTE_INFLUENCER_PS1`（原文「味方が攻撃され」）と
    // `SKL_EVIE_ECO_PS2`（原文「自身のHPが40%以下になった際」）は
    // `HitPointReduced` の **発生源**（＝攻撃側）へ `ALLY`／`SELF` を課しており、
    // 敵からの攻撃では一度も発動しなかった。`ENEMY`／`ANY` へ直した。
    // (3) `UNIT_SAYA_LONGING` の3件は「HPが多いほど高い効果」を `CURRENT_HP_RATIO`
    // （＝現在HP×係数の絶対値を返すFormula）で表していたため、倍率のはずの値が
    // 現在HPそのもののオーダーになっていた。同じ表現の先例に合わせ
    // `HP_RATIO_SCALE`（`HIGHER_HP_IS_MAX`）へ直した。
    // (4) `ACT_CLARA_TSUNDERE_AS1_HEAL`（原文「与えたダメージの40%」）は
    // `LAST_DAMAGE_DEALT` を読んでおり、4ヒット攻撃の最終ヒット分だけを回復していた。
    // 同じ表現の `ACT_SAYA_LONGING_EX_HEAL` に合わせ `SUM_DAMAGE_DEALT` へ直した。
    // `2026-08-08.3` は REF-027（Issue #357）の第3バッチが検出した原文との不一致。
    // (1) `SKL_EVIE_KYONSHI_PS1`（原文「会心攻撃になるたびに」）は
    // `CriticalCheckResolved` に `result` 条件を持たず、会心しなかった判定でも毎回
    // 発動していた。先例の `SKL_SAYA_BUNNY_PS1` に合わせ `result: true` を課した。
    // (2) 「自身がアクティブスキルで攻撃した後／する前に発動」を表す6件
    // （`SKL_EVIE_KYONSHI_PS2`・`SKL_YURIA_YUKATA_PS1`・`SKL_LYDIA_GENIUS_PS1`・
    // `SKL_MIKOTO_SURVIVOR_PS2`・`SKL_MEIYA_FATED_PS2`・`SKL_MERU_FLATSPIN_PS1`）は
    // `targetSelector: SELF` を課していた。`SkillUseStarting`/`SkillUseCompleted` は
    // 攻撃対象を `targetUnitIds` に持つため、この条件では一度も候補化されない。
    // 陣営で絞ると今度は混乱（R-CFS-01）で対象が味方側へ反転した攻撃を取りこぼす
    // ため、`targetSelector: ANY` と「攻撃を含むAS」のIDリストで判定する。
    // (3) `SKL_MIKOTO_SURVIVOR_PS1` の `TGT_OTHER_ALLIES`（原文「他の味方の」）は
    // 自身を除外しておらず、名前と原文に反して自分自身も対象へ含めていた。
    // `2026-08-08.4` は REF-028（Issue #358）の第4バッチが検出した原文との不一致。
    // (1) 「**他の**味方が〜した際に発動」を `sourceSelector: ALLY` で表していた3件
    // （`SKL_CHIYURU_MAZE_PS1`／`PS2`・`SKL_HARRIET_SAGE_PS2`）は、`ALLY` が所有者
    // 自身を含むため自分の行動で自分のPSを呼んでいた。新設した `OTHER_ALLY` へ直した。
    // (2) 発生源・対象の帰属が実イベントと噛み合わない3件
    // （`SKL_DOROTHEA_PIONEER_PS2` の `sourceSelector: ENEMY`、
    // `SKL_FLUTE_VAMPIRE_PS1` の `HitPointReduced`＋`sourceSelector: SELF`、
    // `SKL_JULIE_SNOW_PS2` の `SkillUseCompleted`＋`targetSelector: SELF`）は
    // いずれも実戦闘で一度も候補化されなかった。
    // (3) `SKL_AOI_ELEGANT_AS2` の追加ダメージ分岐は、自分が付けた「浮足」で条件が
    // 必ず成立する位置に置かれており恒真だった。付与をBRANCHの後ろへ回した。
    // (4) `SKL_FEE_BATH_AS1`（原文「「ほてり」を2つ付与する」）は `APPLY_MARKER` を
    // 1件しか撃っておらず1つしか付いていなかった。
    // `2026-08-08.5` は REF-029（Issue #359）の第5バッチが検出した原文との不一致。
    // (1) 「**他の**味方が〜」を `ALLY` selector で表していた4件（`SKL_KARINA_DOWNER_PS1`・
    // `SKL_LAURA_MOUNTAIN_PS3`・`SKL_LILY_SINGER_PS1`・`SKL_MERU_SIRIUS_PS1`）。
    // (2) 「自身がアクティブスキルを使用した後／するたびに」を `targetSelector: SELF`
    // で表し一度も候補化されない2件（`SKL_LUCIE_COMPANION_PS1`・`SKL_MAIA_SALON_PS1`）は
    // `ANY` へ直した。
    // (3) `SKL_LAURA_MOUNTAIN_PS1`（原文「自身がアクティブスキルで攻撃する前」）は
    // `targetSelector: ENEMY` で、通常の攻撃では候補化されるが混乱（R-CFS-01）で
    // 対象が味方へ反転した攻撃を取りこぼしていた。`ANY` ＋ 攻撃ASのIDリストへ直した。
    // (4) `SKL_MAIA_SALON_PS2` の `HitPointReduced`＋`sourceSelector: ENEMY` は、
    // HPを削るのが通常こちら側であるため味方の攻撃では成立しなかった。
    // (5) `SKL_KARINA_DOWNER_PS1` は「アクティブスキルで攻撃される」の `skillType`
    // 条件が無く、EXの攻撃でも発動していた。
    // (6) `ACT_KARINA_DOWNER_PS2_DEBUFF`（原文「最高30%低下…HPが多いほど高い効果」）は
    // 絶対値Formula（`CURRENT_HP_RATIO`）で、実測値が割合ではなく -3000 だった。
    // (7) `ACT_KATE_PALADIN_AS1_SELF_HEAL_100`（原文「与えたダメージの100%分」）は
    // 4ヒット攻撃の最終ヒット分（`LAST_DAMAGE_DEALT`）だけを読んでいた。
    // `2026-08-09.1` は REF-030（Issue #360）の第6バッチが検出した原文との不一致。
    // (1) 「自身がアクティブスキルで攻撃する前／した直後に発動」を `targetSelector: SELF`
    // で表し一度も候補化されない3件（`SKL_NOEL_RUMBLE_PS1`・`SKL_RAMI_NEWYEAR_PS1`・
    // `SKL_RAMI_UNYIELDING_PS3`）は `ANY` へ直した（`2026-08-08.5` の(2)と同型）。
    // (2) `SKL_RAMI_UNYIELDING_PS1`（原文「自身のHPが30%以下になった際」）は
    // `HitPointReduced`＋`sourceSelector: SELF` で、HPを削るのは通常敵であるため
    // 被弾では成立しなかった。発生源を問わない `ANY` へ直した。
    // (3) `SKL_SENKA_CHRISTMAS_PS2`（原文「自身の攻撃が会心攻撃になるたびに発動」）は
    // `CriticalCheckResolved` の条件が `TRUE` で、会心しなかった攻撃でも発動していた。
    // 他の会心契機PSと同じ `EVENT_PAYLOAD result EQ true` へ直した。
    // `2026-08-09.2` は同じ `SKL_SENKA_CHRISTMAS_PS2` の `targetSelector: ENEMY`。
    // 原文は解除先を「自身が攻撃した対象」としか言わず陣営を限定しないため、混乱
    // （R-CFS-01）で対象が味方側へ反転した会心攻撃を取りこぼしていた。`ANY` へ直した。
    // `2026-08-09.3` は REF-031（Issue #361）の第7バッチが検出した原文との不一致3件。
    // (1) `SKL_SHIRANA_LUCKY_PS1`（原文「自身のHPが50%以下になった際」）の
    // `HitPointReduced`＋`sourceSelector: SELF`（`2026-08-09.1` の(2)と同型）は `ANY` へ。
    // (2) `SKL_SIENA_OFFSTAGE_PS2`（原文「自身がアクティブスキルで攻撃した後に発動」）の
    // `targetSelector: SELF` は `ANY` ＋ 攻撃ASのIDリストへ。
    // (3) `SKL_STELLA_STATUE_PS1`（原文「「惑光」を所持している敵のHPが50%以下に
    // なった際」）の `sourceSelector: ENEMY` は、HPを削るのがこちら側であるため味方の
    // 攻撃では成立しなかった。`ANY` へ直した。
    // `2026-08-11.1` は ENH-004（Issue #413）の仮 `levelGrowth` 全69Unit投入。
    // 挙動の是正ではなくフィールドの追加であり、強化指定のないリクエストの結果は
    // 変わらない（R-ENH-01。`levelGrowth` は現在レベル指定時にだけ読まれる）。
    // `2026-08-11.2` は仮 `levelGrowth` の実測値への差し替え（64Unit）。
    // 併せて `UNIT_ELENA_MOODMAKER` の `baseStats`（`maximumHp`・`attack`・`defense`）も
    // 実測値へ直した。仮値は `baseStats` から算出していたため、誤った `baseStats` が
    // そのまま `levelGrowth` の桁違いを生んでいた。
    // `2026-08-11.3` は同じ実測値差し替えの継続で、5Unit（`UNIT_ELENA_MOODMAKER`・
    // `UNIT_KEI_JACKKNIFE`・`UNIT_MIKOTO_SURVIVOR`・`UNIT_SAYA_BUNNY`・
    // `UNIT_SAYA_LONGING`）の `levelGrowth` を±1だけ寄せ直した。
    // `2026-08-12.1` は戦術演習専用ユニット `UNIT_AOI_GUARDIAN_TEX` の追加
    // （TEX-010／Issue #447、R-TEX-11）。既存69Unitの定義は変えていない。
    // `2026-08-12.2` は新規Memory 4件（`MEM_KOI`・`MEM_LIKE_FRIENDS`・
    // `MEM_GIDDY_CIRCUMSTANCES`・`MEM_FANTASY_SCULPTOR_ROSIE`）の追加。
    // Unit・Skillは1件も変えておらず、差分は `memories.json`・`effects.json` だけ。
    // `2026-08-12.3` は夏バリアント3ユニット（`UNIT_URUU_SUMMER`・`UNIT_MAO_SUMMER`・
    // `UNIT_SHOUKA_BEACH`、Issue #453）の追加。既存69Unitの定義は変えていない。
    // `2026-08-12.4` は夏バリアント4体目 `UNIT_ANIS_SWEETDEVIL` の追加
    // （Issue #454）。`DMG-012`（Issue #452）が追加した `DAMAGE_MAX_HP_RATIO` と
    // `APPLY_DAMAGE_MOD.damageThreshold` の production 初使用である。
    // `2026-08-14.1` は会心率・会心ダメージボーナスへの `APPLY_STAT_MOD` 46件を
    // `valueType: RATIO` から `FIXED` へ正規化した（Issue #460、R-STA-01の
    // パーセントポイント加算ステータス）。Unit・Skill・Memoryの構成は変えていない。
    // `2026-08-15.1` は戦術演習専用ユニット3体（`UNIT_ANIS_SWEETDEVIL_TEX`・
    // `UNIT_SHOUKA_BEACH_TEX`・`UNIT_MAO_SUMMER_TEX`、Issue #470〜#472）の追加。
    // 既存Unitの定義は変えていない。
    // `2026-08-15.2` は追撃（攻撃ライダー、R-FUP-01／Issue #474）への載せ替え。
    // `SKL_SUIRAN_CHAOS_PS3`・`SKL_CHIYURU_MAZE_PS2`・`SKL_FEE_ACTOR_PS1` の3スキル
    // （と`SKL_FEE_ACTOR_PS1`の`OTHER_ALLY`修正）だけを変え、他ユニットは変えていない。
    // `2026-08-15.3` は新規Memory 1件（`MEM_YOUR_SECRET_I_WANT_TO_KNOW`）の追加。
    // Unit・Skillは1件も変えておらず、差分は `memories.json`・`effects.json` だけ。
    // `2026-08-16.1` は隣接splashのtargetBindingへ `optional: true` を18件付けた
    // （Issue #495）。補助対象が0件でもAS/EXを発動不能にしないための印であり、
    // Unit・Memoryの構成と対象選択そのものは変えていない。差分は `skills.json` だけ。
    // `2026-08-16.2` は同じ印を行・列filter由来の補助binding 6件へ付けた（Issue #495）。
    // 後列・同列・敵前列といった範囲が空でもスキルを発動不能にしないためのもの。
    // あわせて`SKL_LYDIA_GENIUS_EX`の代替攻撃を、selector単体の`fallback`から
    // 両範囲の空を見るBRANCHへ移し、威力100の`ACT_LYDIA_GENIUS_EX_DAMAGE_FALLBACK`を
    // 追加した（原文の「上記の対象範囲に敵が存在しない場合」に合わせる是正）。
    // `2026-08-16.3` は除外filter由来の補助binding 6件へ同じ印を付けた（Issue #495）。
    // 「自身以外の味方」「対象を除く敵」のように条件で絞った先が空になる場合が対象で、
    // `SKL_ELENA_MOODMAKER_AS1`だけは原文が「自身以外の味方が生存していない場合は
    // 発動しない」と定めるため必須のまま据え置いている。
    // `2026-08-17.1` は既存Unit 4件の数値是正。`UNIT_DOROTHEA_GRACE`・
    // `UNIT_HIIRO_LONEWOLF`・`UNIT_KOTOHA_REBEL` の基礎ステータス（最大HP・
    // 攻撃力・防御力・会心率20%→15%）と、`UNIT_CHIYURU_MAZE` の
    // `levelGrowth.hp`。Unit・Skill・Memoryの構成は変えておらず、差分は
    // `units.json` の数値だけである。
    // `2026-08-19.1` は非`SKILL_POWER`の`DAMAGE` 17件へ `critical.mode` を明示した
    // （R-CRT-04）。HP由来Formulaの14件は宣言必須になったためで、うち8件は原文が
    // 「HP×N%分のダメージ」型のため `PREVENTED`（既定の`NORMAL`からの挙動変更）、
    // 5件は「消費分HP×N%」型のため `NORMAL`。反撃3件は族の外だが決定を記録するため
    // 併せて明示した。Unit・Skill・Memoryの構成は変えておらず、差分は
    // `effects.json` の `critical` だけである。
    // `2026-08-19.2` は会心ヒットを数える3スキル（`SKL_LAYLA_ENTREPRENEUR_PS2`・
    // `SKL_MAO_SUMMER_PS1`・`SKL_MAO_SUMMER_TEX_PS1`）を`modulo`ゲートから
    // `RESET`＋閾値比較へ移した（Issue #554）。ヒット単位で進む契機では1回の効果処理中に
    // 周期を通り越し、到達後の余剰会心が次回へ繰り越されてしまうため。Unit・Skill・
    // Memoryの構成は変えておらず、差分は`skills.json`の trigger条件と`counterUpdates`だけである。
    // `2026-08-19.3` はエレーナEXの追加攻撃バフ（`ACT_ELENA_MOODMAKER_EX_BONUS_DAMAGE`）
    // の是正（Issue #560）。加算量の基準を対象自身（`TARGET`）から付与者
    // （`SKILL_SOURCE`）へ移し、重複を防いでいた`BRANCH`ガード2件を外して素の`ACTION`
    // にした（R-DMG-06の追加攻撃は保持数がそのまま回数になるため重複させる）。
    // Unit・Memoryの構成は変えておらず、差分は`effects.json`の`formula.source`と
    // `skills.json`のstep構造だけである。
    // `2026-08-22.1` は `UNIT_LYDIA_SUMMER`（【おたすけさんぽ・イン・サマー】
    // リディア・エルドリッジ）の新規投入。既存の`APPLY_SUBUNIT`（R-SUB-01/02）
    // ・`REMOVE_EFFECTS`・`targetCondition`のみで全スキルを表現でき、
    // ドメイン層（`src/domain/**`）の変更は伴わない。
    // `2026-08-23.1` は既存Unit 33件の数値是正（`baseStats`/`levelGrowth`のHP・
    // 攻撃力・防御力）。Unit・Skill・Memoryの構成は変えておらず、差分は
    // `units.json` の数値だけである。
    // `2026-08-24.1` は既存Unit 3件（`UNIT_EVIE_ECO`・`UNIT_KOTOHA_REBEL`・
    // `UNIT_YURIA_WILDCARD`）の`baseStats`（最大HP・攻撃力・防御力）是正。
    // Unit・Skill・Memoryの構成は変えておらず、差分は`units.json`の数値だけである。
    // `2026-08-25.1` は `UNIT_YURIA_WILDCARD` の `baseStats.attack` 是正。
    // Unit・Skill・Memoryの構成は変えておらず、差分は
    // `units.json` の数値だけである。
    // `2026-08-30.1` はENH-007（Issue #636）のコミカル・クレバー7Unit
    // （`UNIT_DOROTHEA_GRACE`・`UNIT_HIIRO_LONEWOLF`・`UNIT_KOTOHA_REBEL`・
    // `UNIT_LYDIA_GENIUS`・`UNIT_MERU_FLATSPIN`・`UNIT_OLGA_VETERAN`・
    // `UNIT_URUU_SUMMER`）への`rankGrowth`投入。前者3件は併せて`baseStats`
    // （最大HP・攻撃力・防御力・会心率）も実測値へ是正した。`rankGrowth`は
    // フィールドの追加であり、既定ランク（`LR+5`）ではリクエスト結果が変わらない
    // （R-ENH-07。`levelGrowth`と同じ性格、`2026-08-11.1`参照）。Unit・Skill・
    // Memoryの構成は変えておらず、差分は`units.json`の数値だけである。
    // `2026-09-01.1` は `UNIT_YURIA_JOKER`（【自由に煌めくジョーカーカード】
    // ユリア・バーンズ、Issue #650）の新規投入。`LOWEST_DEFENSE`ターゲット順序・
    // `TARGET_EFFECT_COUNT`条件種別（いずれも#649で追加）のproduction初使用。
    // `2026-09-03.1` は戦術演習敵ユニットのアクティブ入替。`UNIT_SHIRANA_LUCKY_TEX`
    // （【純白のラッキーガール】一条白奈・戦術演習版）を新規投入し、既存の
    // `UNIT_ANIS_SWEETDEVIL_TEX`・`UNIT_AOI_GUARDIAN_TEX`・`UNIT_MAO_SUMMER_TEX`・
    // `UNIT_SHOUKA_BEACH_TEX`の`exerciseActive`を`false`へ変更した（R-TEX-11 #4、
    // 表示専用フラグでシミュレーションの受理条件には影響しない）。新ユニットは
    // 既存の`UNIT_SHIRANA_LUCKY`（プレイアブル版）と威力・消費値が完全一致する
    // 「+」版で、エンジン拡張は伴わない。
    // `2026-09-03.2` は `UNIT_ROSIE_CAMPAIGN`（【蠱惑のキャンペーンガール】
    // ロージー・ヒューズ）の新規投入。既存キャラクター`CHAR_ROSIE_HUGHES`
    // （既存バリアント`UNIT_ROSIE_ARTIST`）の新衣装違いで、既存effect action
    // kind・trigger・conditionのみで表現でき、エンジン拡張は伴わない。
    // `2026-09-03.3` は `UNIT_LAYLA_NURSE`（【商売上手のエンジェルナース】
    // レイラ・ジェンキンス）の新規投入。既存キャラクター`CHAR_LAYLA_JENKINS`
    // （既存バリアント`UNIT_LAYLA_ENTREPRENEUR`）の新衣装違い。Linked Effect
    // Group（`linkedEffectGroupRole`）・`timeLimit.owner: EFFECT_SOURCE`・
    // `APPLY_HEALING_LINK`・`removeOnSourceDefeated`・`damageThreshold`付き
    // `APPLY_DAMAGE_MOD`のこのユニットでの初使用を含むが、いずれも既存
    // effect action kind・trigger・conditionの組み合わせで表現でき、エンジン
    // 拡張は伴わない。
    // `2026-09-04.1` は戦術演習敵ユニット `UNIT_LAYLA_NURSE_TEX`（破壊：レイラ・
    // ジェンキンス、Issue #665）の新規投入。`UNIT_LAYLA_NURSE`と同キャラクター・
    // 同スキル構成で、威力・閾値の数値も変更なし。差分はLv200固定のステータス
    // （`category: EXERCISE_ENEMY`）のみ。エンジン拡張は伴わない。
    // `2026-09-04.2` は戦術演習敵ユニット `UNIT_ROSIE_CAMPAIGN_TEX`（破壊：
    // ロージー・ヒューズ、Issue #667）の新規投入。`UNIT_ROSIE_CAMPAIGN`と同
    // キャラクター・同スキル構成だが、`UNIT_LAYLA_NURSE_TEX`と異なりHP割合系の
    // 効果値（シールド・回復・累計ダメージ閾値）がプレイアブル版の約1/20に縮小
    // されている（威力・ライフスティール率・ステータス上昇率・被ダメ減少率は
    // 据え置き）。差分はLv200固定のステータス（`category: EXERCISE_ENEMY`）と
    // この数値縮小のみ。エンジン拡張は伴わない。
    // `2026-09-05.1` は戦術演習敵ユニット `UNIT_LYDIA_SUMMER_TEX`（破壊：
    // リディア・エルドリッジ）の新規投入。`UNIT_LYDIA_SUMMER`と同キャラクター・
    // 同スキル構成だが、`UNIT_ROSIE_CAMPAIGN_TEX`と同じくサブユニット
    // （うみのともだちⅠ〜Ⅲ）の耐久HP割合が約1/20に縮小されている
    // （Ⅰ・Ⅱ: 50%→2.5%、Ⅲ: 15%→0.75%）。攻撃威力・追加ダメージ倍率(25%/8.5%)・
    // 攻撃力デバフ率(7.5%/2.5%)は据え置き。加えてPS2「いっしょにがんばる+」は
    // プレイアブル版が持つ1戦闘1回制限（`RUNTIME_COUNTER`）を演習版では撤廃し、
    // 毎ターン開始時に発動する（ユーザー確認済み）。差分はLv200固定のステータス
    // （`category: EXERCISE_ENEMY`）、このサブユニット耐久HP縮小、PS2の回数制限
    // 撤廃の3点。エンジン拡張は伴わない。
    // `2026-09-08.1` は新ユニット `UNIT_HIIRO_FREEWOLF`（【疾走する自由の孤狼】
    // 榊野ヒイロ、既存`CHAR_HIIRO_SAKAKINO`の2バリアント目）とメモリー
    // `MEM_FATHERS_AND_MY_WISH`（父さんの、そして私の願い）の新規投入（Issue
    // #673）。#674で追加した`LOWEST_CURRENT_HP`/`UNIT_DEFINITION`フィルタ/
    // `APPLY_MARKER.decay`/`SELF_MEMORY_EQUIPPED`を初めて production Catalog で
    // 使用する。
    // `2026-09-14.1` は新ユニット `UNIT_NANAE_SOVEREIGN`（【穹を統べる虹色の号令】
    // 鳴滝七彩、既存`CHAR_NANAE_NARUTAKI`の2バリアント目）の新規投入（Issue
    // #661）。PS3「リベンジスタンス」が新しいTargetReference kind
    // `TRIGGER_TARGET_SINGLE`（Issue #661/Q-CAT-EFF-24）を初めて production Catalog
    // で使用する — `CUMULATIVE_DAMAGE_THRESHOLD`が発行する`RuntimeCounterChanged`
    // から、その閾値を跨がせた被弾ユニット1体を直接読む。
    // `2026-09-21.1` は `UNIT_HIIRO_FREEWOLF` の displayName 誤字修正（【疾走する
    // 自由の狐狼】→【疾走する自由の孤狼】。「孤狼（一匹狼）」が正しい表記）。
    // データの typo 修正のみで、エンジン拡張・新規ユニット投入は伴わない。
    // `2026-09-22.1` は新ユニット `UNIT_OLGA_NADYA_BOND`（【繋がり合う母娘の絆】
    // オルガ＆ナージャ、既存`UNIT_OLGA_VETERAN`/`UNIT_NADYA_SUCCESSOR`2キャラクター
    // の合体ユニット、Issue #683）の新規投入。EXスキルが#682で追加した
    // `HIGHEST_CURRENT_HP`ターゲットセレクタを初めて production Catalog で使用する。
    // `2026-09-25.1` は新規Memory 1件（`MEM_GREATEST_FORTUNE`、最大の幸運は）の追加。
    // Unit・Skillは1件も変えておらず、差分は `memories.json`・`effects.json` だけ。
    // `2026-09-26.1` は新規Memory 2件（`MEM_FIRST_FEELINGS`・`MEM_NEW_POWER`）の追加。
    // Unit・Skillは1件も変えておらず、差分は `memories.json`・`effects.json` だけ。
    // `2026-09-26.2` は `UNIT_OLGA_NADYA_BOND` の基礎ステータス調整（HP・攻撃力の
    // baseStats と levelGrowth）。Skill・Effect・Memory は変えておらず、差分は
    // `units.json` だけ。
    // `2026-09-29.3` は `UNIT_YURIA_JOKER` のステータス調整（baseStats の HP と
    // rankGrowth の攻撃力）。Skill・Effect・Memory は変えておらず、差分は
    // `units.json` だけ。
    // `2026-10-06.1` は新ユニット `UNIT_MERU_BESIDE`（【隣歩む想い】桃園める、Issue #701）の
    // 新規投入。AS2が#700で追加した`HIGHEST_CUMULATIVE_DAMAGE_DEALT`ターゲットセレクタと、
    // `GUARANTEED_HIT`の`OUTGOING_HIT`消費を初めて production Catalog で使用する。
    // `2026-10-09.1` は `UNIT_MERU_BESIDE` のステータス調整（positionAptitudes へ BACK を
    // 追加、baseStats の HP・防御力と levelGrowth の HP・攻撃力・防御力）。Skill・Effect・
    // Memory は変えておらず、差分は `units.json` だけ。
    // `2026-10-10.1` は新しい戦術演習敵 `UNIT_HIIRO_FREEWOLF_TEX`（破壊：榊野ヒイロ、
    // Issue #719）の新規投入と、開催中を表す `exerciseActive` の付け替え（従来 true
    // だった4件を false へ倒し、新ユニットだけを true にする）。
    // `2026-10-10.2` は新しい戦術演習敵 `UNIT_OLGA_NADYA_BOND_TEX`（破壊：オルガ＆
    // ナージャ、Issue #721）の新規投入と、`exerciseActive` の付け替え
    // （`UNIT_HIIRO_FREEWOLF_TEX` を false へ倒し、新ユニットだけを true にする）。
    // `2026-10-10.3` は新しい戦術演習敵 `UNIT_NANAE_SOVEREIGN_TEX`（破壊：鳴滝七彩、
    // Issue #725）の新規投入と、`exerciseActive` の付け替え
    // （`UNIT_OLGA_NADYA_BOND_TEX` を false へ倒し、新ユニットだけを true にする）。
    // `2026-10-10.4` は `UNIT_OLGA_NADYA_BOND_TEX`・`UNIT_HIIRO_FREEWOLF_TEX` を開催中
    // （`exerciseActive: true`）へ戻す（Issue #727）。開催中は七彩と合わせて3件になる。
    // 差分は `units.json` だけ。
    // `2026-10-10.5` は新ユニット `UNIT_NINA_ZINA_FRONTRUNNER`（【双翼のフロントランナー】
    // ニーナ／ジーナ・ミーシナ、Issue #736）の新規投入。#730〜#735で追加した
    // `EFFECT_IMMUNITY.statKinds`/`polarity`・`markerIds`・追撃の`onHitEffects`・
    // 継続回復の`evaluation: ON_APPLY`・`HP_RATIO_CROSSED`・`DAMAGE.bonusHits`を
    // 初めて production Catalog で使用する。
    // `2026-10-10.6` は「アクティブスキルで攻撃する前に発動」のPS8件（ニーナPS2ほか）の
    // `SkillUseStarting` trigger へ `isAttack EQ true` を足し、攻撃を含まないASで
    // 発動しないようにする（Issue #746）。差分は `skills.json` だけ。
    // `2026-10-10.7` は新しい戦術演習敵 `UNIT_NINA_ZINA_FRONTRUNNER_TEX`（破壊：ニーナ／
    // ジーナ・ミーシナ、Issue #749）の新規投入。開催中（`exerciseActive: true`）は既存の
    // 3件を倒さず4件へ増やす。
    // `2026-10-11.1` は `UNIT_NINA_ZINA_FRONTRUNNER`（TEX含む）のEXの攻撃力低下・攻撃力バフ
    // 無効デバフを自身から攻撃した敵全体へ付け替え、期間を付与者の行動で数える
    // （`owner: EFFECT_SOURCE`、Issue #751）。
    // `2026-10-16.1` は新規Memory 1件（`MEM_RECLAIMED_SCHOOL_LIFE`、取り返した学園生活）の
    // 追加。Unit・Skillは1件も変えておらず、差分は `memories.json`・`effects.json` だけ。
    // `2026-10-16.2` は新規Memory 3件（`MEM_WANT_TO_BE_PRAISED`・`MEM_BRIEF_RESPITE`・
    // `MEM_WHAT_I_REALLY_WANT`）の追加。差分は `memories.json`・`effects.json` だけ。
    // `2026-11-03.1` は新規Unit 1件（`UNIT_YIFEI_STORM`、【暴風小隊長】崔亦菲）の追加
    // （Issue #756）。既存のUnit・Skill・EffectActionは変えていない。
    // `2026-11-03.2` は新規Unit 1件（`UNIT_KOTOHA_DAILY`、【歩む先に新たな日常を】コトハ）の
    // 追加（Issue #760）。既存のUnit・Skill・EffectActionは変えていない。
    // `2026-11-03.3` は新規Unit 1件（`UNIT_INIA_CRYSKA`、【スカーレット・ツイン】
    // イーニァ＆クリスカ）の追加（Issue #763）。既存のUnit・Skill・EffectActionは変えていない。
    // `2026-11-18.1` は新規Memory 1件（`MEM_NEW_PATH_FOR_THE_WORLD`、世界は今、新たな道を
    // 描いて、Issue #820）の追加。対象順 `SLOWEST` を初めて production Catalog で使用する。
    // 差分は `memories.json`・`effects.json` だけ。
    // `2026-11-18.2` は一般ASの攻撃後効果を対象別の命中条件（`hitCondition`）へ移行し、
    // `ACT_YIFEI_STORM_AS1_DAMAGE` のご指名を命中確定時付与へ移した（Issue #825）。
    // 新規・削除したUnit・Skill・EffectActionはない。
    // `2026-11-18.3` はPS・EXの攻撃後効果を、そのPS／EX自身の攻撃の命中条件へ移行し
    // （`SKL_CLARA_TSUNDERE_PS1`は契機ASの命中を参照）、`SKL_MIRIAM_MAGE_EX`の凍結対象を
    // 攻撃後のHPで選び直す形へ変えた（Issue #826）。新規・削除したUnit・Skill・
    // EffectActionはない。
    // `2026-11-18.4` は初撃・追加攻撃・範囲連動など、スキル固有の命中参照範囲を持つ
    // 攻撃後効果とBUFF解除を命中条件へ移行し、`SKL_SAYA_BUNNY_AS1`の低下を第2撃の後へ、
    // `SKL_MAIA_SALON_EX`の敵全体の速度低下を単体攻撃の命中分岐の中へ移した（Issue #827）。
    // 新規・削除したUnit・Skill・EffectActionはない。
    // `2026-11-18.6` は効果の期間を宣言した時計（戦闘中永続・付与ターン末・契機の敵行動末・
    // 付与したスキル使用の末・受け手の次行動末）へ揃えた（Issue #829、戦術演習版の同じスキルを含む）。差分は`effects.json`だけで、
    // 新規・削除したUnit・Skill・EffectActionはない。
    // `2026-11-19.1` はマーカーを付与分ごとに独立管理し、紐づく補正を付与分単位の連動
    // （`linkedEffectGroupScope: SKILL_USE`）へ揃えた（Issue #830、戦術演習版の同じスキルを
    // 含む）。闘志の補正は親の解除へ連動させ、`SKL_HIIRO_FREEWOLF_PS1`（戦術演習版を含む）の
    // 補正を個別に外す`REMOVE_EFFECTS`4件を削除した。新規・削除したUnit・Skillはない。
    // `2026-11-19.3` は隣接2体を上→左→右→下の最大2体へ絞り、追撃PSを元スキルの先頭敵1体へ
    // 向けてその生存（ジュリーPS2は命中も）を発動条件にし、被弾者・最初の追撃対象が倒れた
    // 緋色PS1・オルガPS1を不発にした（Issue #831、戦術演習版の同じスキルを含む）。壬姫AS1の
    // 2体目・白奈AS2のシールド先・緋色AS1の横列解除も直した。新規・削除したUnit・Skill・
    // EffectActionはない。
    // `2026-11-19.5` は吸収・反撃・低ダメージ条件を元の攻撃全体の計算ダメージ合計へ揃えた
    // （Issue #832）。ステラPS2・葵PS2・ココロPS1の反撃は契機のスキル使用で受けた合計、
    // オルガAS2・唯依AS1・冥夜AS2・沙耶AS1・タリサAS3・ルーシーAS1の吸収は当該スキルで与えた
    // 合計（追撃はDAMAGE区間の終わりで解決するため、追撃分も含む）、タリサPS1の「10以下」は契機の
    // スキル使用で与えた合計で判定し、クララAS1は撃破後も4ヒットを計算する。新規・削除した
    // Unit・Skill・EffectActionはない。
    // `2026-11-20.1` はHP消費・継続回復・対象選択・HP割合補正を確定した時点で評価する（Issue #838）。
    // フルート（吸血鬼）AS1のHP消費を補正なしの`MODIFY_RESOURCE(HP)`へ、エレーナAS1へ現在HP10%の
    // 消費（新規EffectAction `ACT_ELENA_MOODMAKER_AS1_HP_COST`）と消費分×235%の回復を、ハリエットEXの
    // 継続回復を付与時固定に、フルート（配信者）EXの追加回復先を全体回復後の再選択に、ロージー
    // （アーティスト）EXの敵数補正を戦闘開始時の敵数比に、ジュリーPS1の軽減条件を攻撃開始時の
    // HP割合比較にした。
    // `2026-11-20.2` は新Unit `UNIT_RAMI_SKYWING`（【穹を駆ける不屈の翼】朽葉ラミ）を追加した
    // （Issue #869）。既存のUnit・Skill・EffectActionは変更していない。
    // `2026-11-20.3` は新Unit `UNIT_RATOROWA_ICEWITCH`（【氷の魔女】フィカーツィア・ラトロワ）を
    // 追加した（Issue #870）。既存のUnit・Skill・EffectActionは変更していない。
    // `2026-11-20.4` は新Memory `MEM_PEACEFUL_DAYS`（穏やかな日々）と `MEM_SURPRISE_OPERATION`
    // （サプライズ大作戦！？）を追加した（Issue #876）。既存の定義は変更していない。
    // `2026-11-25.1` は既存Memoryの効果78件を解除不可（`dispellable: false`）へ是正した
    // （R-MEM-05、Issue #693）。Unit・Skillは変更していない。
    // `2026-11-27.1` は新しい戦術演習敵 `UNIT_FLUTE_VAMPIRE_TEX`（【＃激カワ吸血鬼配信者♪】
    // フルート・メルヴィル）の新規投入。開催中（`exerciseActive: true`）はこの1件だけにし、
    // それまで開催中だった4件を false へ戻した。
    // `2026-11-28.1` は新しい戦術演習敵 `UNIT_MERU_BESIDE_TEX`（【隣歩む想い】桃園める）の
    // 新規投入。開催中として追加し、`UNIT_FLUTE_VAMPIRE_TEX` も開催中のまま残した。
    // `2026-11-28.2` は新しいUnit `UNIT_CHIYURU_SKYWING`（【穹に閃く探求の学識】月ヶ瀬ちゆる）の
    // 新規投入（Issue #905）。既存の定義は変更していない。
    // `2026-11-28.3` は新しい戦術演習敵 `UNIT_CHIYURU_SKYWING_TEX`（【穹に閃く探求の学識】
    // 月ヶ瀬ちゆる）の新規投入。開催中として追加し、既存の開催中2件もそのまま残した。
    // `2026-11-30.1` は新しいUnit `UNIT_FEE_ORGANIZER`（【心弾む運営委員】フィー・ドレーゼ）の
    // 新規投入。既存の定義は変更していない。
    // `2026-11-30.2` は新しいUnit `UNIT_EVIE_ORGANIZER`（【理想求める運営委員】エヴィ・レーナルト）の
    // 新規投入。既存の定義は変更していない。
    // `2026-12-01.1` は新しいUnit `UNIT_OLGA_ONSEN`（【湯けむりの慈母】オルガ・ヴォルコワ）の
    // 新規投入。既存の定義は変更していない。
    // `2026-12-01.2` は新しいUnit `UNIT_ELENA_SAUNA`（【ととのう頑張り屋】エレーナ・パステルコワ）の
    // 新規投入。既存の定義は変更していない。
    // `2026-12-01.3` は新しい戦術演習敵 `UNIT_ELENA_SAUNA_TEX`（【ととのう頑張り屋】
    // エレーナ・パステルコワ）の新規投入。開催中をこの1件にし、既存の開催中3件
    // （`UNIT_FLUTE_VAMPIRE_TEX`・`UNIT_MERU_BESIDE_TEX`・`UNIT_CHIYURU_SKYWING_TEX`）を開催終了にした。
    // `2026-12-02.1` は新しい戦術演習敵 `UNIT_FEE_ORGANIZER_TEX`（【心弾む運営委員】
    // フィー・ドレーゼ）の新規投入。`UNIT_ELENA_SAUNA_TEX` と並んで開催中にした。
    // `2026-12-03.1` は新しい戦術演習敵 `UNIT_EVIE_ORGANIZER_TEX`（【理想求める運営委員】
    // エヴィ・レーナルト）の新規投入。既存の開催中2件と並んで開催中にした。
    // `2026-12-04.1` は原文「攻撃をX%ガードする」の自身へのガード9定義を独立倍率の
    // ガード（`guard: true`、R-DMG-09）かつ重複なし（`NON_STACKABLE`）へ移行。
    // `2026-12-04.2` は新しい戦術演習敵 `UNIT_OLGA_ONSEN_TEX`（【湯けむりの慈母】
    // オルガ・ヴォルコワ）の新規投入。既存の開催中3件と並んで開催中にした。
    // `2026-12-10.1` は新Memory `MEM_DONT_SCORCH_ME`（あたしを焦がさないで）を追加した。
    // 既存の定義は変更していない。
    // `2026-12-12.1` はスキル内の「この攻撃で倒した場合」8件を `IS_ALIVE EQ false` から
    // `IS_DEFEATED EQ true` へ移した（R-TEX-03 #9）。戦術演習のブレイクで成立する。
    // `2026-12-14.1` は新ユニット `UNIT_AYA_WARRIOR`（【辺境軍国の武人】アヤ・モノヴェ）の
    // 新規投入。既存の定義は変更していない。
    // `2026-12-22.1` は全スキルのDAMAGE参照を攻撃定義（`attacks`・`attackKey`）へ帰属させた。
    // 対象・効果・数値は変更していない。
    // `2026-12-24.1` は「攻撃された」ことを契機にするPS14件を `DamageApplied` から
    // `UnitAttacked` へ移した。回避・肩代わりでも発動し、範囲攻撃の巻き込みでは発動しない。
    // `2026-12-25.1` は複合戦術演習（2026年12月）の敵5体と固定編成 `ENC_COMBINED_202612` の
    // 新規投入。既存の定義は変更していない。
    // `2026-12-26.1` は原文に「重複可」の無いユニットのバフ51定義を `NON_STACKABLE` へ直し、
    // それを付与側で補っていたガード（エレーナ・葵・オルガ）を外した。数値は変更していない。
    // `2026-12-26.2` はめるの「願い星」（通常版・演習版）の追加ダメージをENと明示した。
    // `2026-12-30.1` はレベル・ランクの上昇量をSSR・レベル1の値から求めた値へ揃えた。
    // `levelGrowth` 14項目と `rankGrowth` 1項目を直し、`rankGrowth` の無かった85体へ追加した。
    // `baseStats` の転記ミスも12体・18項目直した。Skill・Effect・Memoryは変更していない。
    // `2026-12-30.2` は新ユニット `UNIT_LILYA_SAINT`（【聖導神国の聖女】リーリヤ・オリエンス）の
    // 新規投入。既存の定義は変更していない。
    // `2026-12-30.4` は新ユニット `UNIT_FLUTE_SANTA`（【＃聖夜のアゲぽよサンタギャル】
    // フルート・メルヴィル）の新規投入。既存の定義は変更していない。
    // `2026-12-30.5` は、誘引（R-TGT-14）に引き付けられないスキルへの `ignoresAttraction` の
    // 宣言（25件）。誘引を付与する定義はまだ無く、戦闘の結果は変わらない。
    // `2026-12-30.6` は新ユニット `UNIT_KARINA_SANTA`（【ダウナー系サンタギャル】
    // カリナ・ジェンティーレ）の新規投入。既存の定義は変更していない。
    // `2026-12-30.7` は `SKL_LUNA_HUNGRY_AS1` の隣接攻撃を、原文どおり2体まで
    // （R-TGT-04 の順）に制限する。
    // `2026-12-30.8` は、味方の累計被ダメージで発動するPS（`SKL_NANAE_SOVEREIGN_PS3`・
    // `SKL_ANIS_SWEETDEVIL_PS2`・`SKL_ANIS_SWEETDEVIL_TEX_PS2`）の累計を味方ごとに分け、
    // その味方の最大HPで測る（Q-CAT-EFF-21）。
    // `2026-12-31.1` は、原文が「攻撃を受けた直後」のPS9件の契機に `EvasionActivated` を加え、
    // 攻撃を回避したときにも発動させる（R-ATM-03）。
    // `2026-12-31.2` は新Memory 6件（`MEM_SEIZE_THE_FUTURE`・`MEM_KRASNA`・`MEM_PRECIOUS_PROMISE`・
    // `MEM_BLESSING_ON_JOURNEY`・`MEM_TRUE_TO_MYSELF`・`MEM_SWEAT_ON_HOLY_NIGHT`）の新規投入。
    // 既存の定義は変更していない。
    // `2026-12-31.3` は新Memory 2件（`MEM_SHAPE_OF_WOVEN_BONDS`・`MEM_STRATEGIST_ONE_STEP_AHEAD`）の
    // 新規投入。発動回数の制限（`activationLimit`、R-MEM-06）を初めて使う。既存の定義は変更していない。
    // `2026-12-31.4` は、プレイアブル全件とメモリー全件へ実装日と入手区分
    // （`metadata.acquisition`）を付ける。戦闘の結果は変わらない。
    expect(catalog.catalogRevision).toBe("2026-12-31.4");
  });

  it("IT-CAT-PROD-002: Evie's デコイプロトコル (PS1) triggers on another ally being attacked by an enemy, not on self being attacked", () => {
    const catalog = loadCatalogFromDirectory(catalogPath());
    const snapshot = catalog.loadSnapshot(["UNIT_EVIE_ECO"] as never[], []);
    const ps1 = snapshot.skills.get("SKL_EVIE_ECO_PS1" as never);
    expect(ps1?.triggers[0]?.sourceSelector).toBe("ENEMY");
    // 本人が狙われた攻撃では発動しない（SR-216）。
    expect(ps1?.triggers[0]?.targetSelector).toBe("OTHER_ALLY");
  });

  it("IT-CAT-PROD-003: Karina's とりしまり～ (AS1) reduces EX gauge on all enemies, not a single target", () => {
    const catalog = loadCatalogFromDirectory(catalogPath());
    const snapshot = catalog.loadSnapshot(["UNIT_KARINA_DOWNER"] as never[], []);
    const as1 = snapshot.skills.get("SKL_KARINA_DOWNER_AS1" as never);
    const binding = as1?.resolution.targetBindings.find(
      (b) => b.targetBindingId === "TGT_ALL_ENEMIES",
    );
    expect(binding?.selector.side).toBe("ENEMY");
    expect(binding?.selector.count).toBe("ALL");
    const step = as1?.resolution.steps[0];
    expect(step?.kind).toBe("ACTION");
    if (step?.kind === "ACTION") {
      const actionIds = step.actions.map((a) => a.effectActionDefinitionId);
      expect(actionIds).toContain("ACT_KARINA_DOWNER_AS1_EX_DOWN");
      expect(step.target).toEqual({ kind: "BINDING", targetBindingId: "TGT_ALL_ENEMIES" });
    }
  });

  it("IT-CAT-PROD-004: Flute's ＃ぽよ・オア・トリート (EX) self-heal references the summed damage dealt, not only the last hit", () => {
    const catalog = loadCatalogFromDirectory(catalogPath());
    const snapshot = catalog.loadSnapshot(["UNIT_FLUTE_VAMPIRE"] as never[], []);
    const heal = snapshot.effectActions.get("ACT_FLUTE_VAMPIRE_EX_SELF_HEAL" as never);
    expect(heal?.kind).toBe("HEAL");
    if (heal?.kind === "HEAL") {
      expect(heal.payload.formula.kind).toBe("DAMAGE_DEALT_RATIO");
      if (heal.payload.formula.kind === "DAMAGE_DEALT_RATIO") {
        expect(heal.payload.formula.sourceResult).toBe("SUM_DAMAGE_DEALT");
      }
    }
  });

  it("IT-CAT-PROD-005: Flute's HP cost (AS1 かぷっとファンサ) is a direct MODIFY_RESOURCE(HP) on her own current HP, so damage modifiers, shields and evasion never touch it", () => {
    const catalog = loadCatalogFromDirectory(catalogPath());
    const snapshot = catalog.loadSnapshot(["UNIT_FLUTE_VAMPIRE"] as never[], []);
    const hpCost = snapshot.effectActions.get("ACT_FLUTE_VAMPIRE_AS1_HP_COST" as never);
    expect(hpCost?.kind).toBe("MODIFY_RESOURCE");
    if (hpCost?.kind === "MODIFY_RESOURCE") {
      expect(hpCost.payload.resource).toBe("HP");
      expect(hpCost.payload.operation).toBe("ADD");
      expect(hpCost.payload.formula).toEqual({
        kind: "CURRENT_HP_RATIO",
        source: { kind: "SKILL_SOURCE" },
        ratio: -0.25,
      });
    }
  });

  it("IT-CAT-PROD-006: every declared targetBindingId is referenced by a resolution step or another binding's base (no orphaned bindings, e.g. Lydia's EX fallback)", () => {
    const catalog = loadCatalogFromDirectory(catalogPath());
    const unitIds = [
      "UNIT_EVIE_ECO",
      "UNIT_LYDIA_GENIUS",
      "UNIT_LAURA_MOUNTAIN",
      "UNIT_STELLA_STATUE",
      "UNIT_KARINA_DOWNER",
      "UNIT_HARRIET_SAGE",
      "UNIT_KOTOHA_REBEL",
      "UNIT_MIKOTO_SURVIVOR",
      "UNIT_KATE_PALADIN",
      "UNIT_FLUTE_VAMPIRE",
    ];
    const snapshot = catalog.loadSnapshot(unitIds as never[], []);

    // Any `{ kind: "BINDING", targetBindingId: "..." }` occurring anywhere inside
    // resolution.steps (step targets, BRANCH/RANDOM_BRANCH conditions and nested
    // branches) or inside another binding's selector (e.g. BINDING_DERIVED.base)
    // counts as a usage. Declaration sites (`{ targetBindingId, selector }`) never
    // match this shape, since `kind` lives one level deeper inside `selector`.
    function collectBindingReferences(node: unknown, into: Set<string>): void {
      if (Array.isArray(node)) {
        for (const item of node) collectBindingReferences(item, into);
        return;
      }
      if (node !== null && typeof node === "object") {
        const record = node as Record<string, unknown>;
        if (record.kind === "BINDING" && typeof record.targetBindingId === "string") {
          into.add(record.targetBindingId);
        }
        for (const value of Object.values(record)) collectBindingReferences(value, into);
      }
    }

    for (const skill of snapshot.skills.values()) {
      const referenced = new Set<string>();
      collectBindingReferences(skill.resolution.steps, referenced);
      for (const binding of skill.resolution.targetBindings) {
        collectBindingReferences(binding.selector, referenced);
      }
      const declared = skill.resolution.targetBindings.map((b) => b.targetBindingId);
      for (const bindingId of declared) {
        expect(referenced.has(bindingId), `${skill.skillDefinitionId}: ${bindingId} unused`).toBe(
          true,
        );
      }
    }
  });

  it.each([
    { unitId: "UNIT_DOROTHEA_GRACE", skillId: "SKL_DOROTHEA_GRACE_PS3", sourceSelector: "ANY" },
    { unitId: "UNIT_KOTOHA_REBEL", skillId: "SKL_KOTOHA_REBEL_PS1", sourceSelector: "ANY" },
    { unitId: "UNIT_ELENA_MOODMAKER", skillId: "SKL_ELENA_MOODMAKER_PS2", sourceSelector: "ENEMY" },
    { unitId: "UNIT_RAVEL_MODEL", skillId: "SKL_RAVEL_MODEL_PS1", sourceSelector: "ENEMY" },
  ])(
    "IT-CAT-PROD-007: $skillId's UnitDefeated trigger targets the defeated ally, not the skill owner ($unitId)",
    ({ unitId, skillId, sourceSelector }) => {
      const catalog = loadCatalogFromDirectory(catalogPath());
      const snapshot = catalog.loadSnapshot([unitId] as never[], []);
      const skill = snapshot.skills.get(skillId as never);
      const trigger = skill?.triggers[0];
      expect(trigger?.eventType).toBe("UnitDefeated");
      expect(trigger?.targetSelector).toBe("ALLY");
      expect(trigger?.sourceSelector).toBe(sourceSelector);
    },
  );

  /**
   * Issue #143: `RUNTIME_COUNTER`のCondition木からRUNTIME_COUNTER kindだけを
   * 再帰的に探す（`AND`でラップされている場合があるため）。
   */
  function findRuntimeCounterCondition(condition: unknown):
    | {
        readonly counter?: string;
        readonly modulo?: number | undefined;
        readonly op?: string;
        readonly value?: number;
      }
    | undefined {
    if (condition === null || typeof condition !== "object") {
      return undefined;
    }
    const c = condition as Record<string, unknown>;
    if (c.kind === "RUNTIME_COUNTER") {
      return {
        counter: c.counter as string,
        modulo: c.modulo as number | undefined,
        op: c.op as string,
        value: c.value as number,
      };
    }
    if ((c.kind === "AND" || c.kind === "OR") && Array.isArray(c.conditions)) {
      for (const sub of c.conditions) {
        const found = findRuntimeCounterCondition(sub);
        if (found !== undefined) {
          return found;
        }
      }
    }
    if (c.kind === "NOT") {
      return findRuntimeCounterCondition(c.condition);
    }
    return undefined;
  }

  it.each([
    { unitId: "UNIT_JUNKA_CHILDHOOD", skillId: "SKL_JUNKA_CHILDHOOD_PS2", modulo: 3 },
    { unitId: "UNIT_SHIRANA_SORA", skillId: "SKL_SHIRANA_SORA_PS1", modulo: 2 },
    { unitId: "UNIT_CLARA_SANTA", skillId: "SKL_CLARA_SANTA_PS1", modulo: 3 },
    { unitId: "UNIT_OLGA_VETERAN", skillId: "SKL_OLGA_VETERAN_PS1", modulo: 4 },
    { unitId: "UNIT_MAO_COMMITTEE", skillId: "SKL_MAO_COMMITTEE_PS1", modulo: 3 },
    { unitId: "UNIT_MIRIAM_MAGE", skillId: "SKL_MIRIAM_MAGE_PS1", modulo: 3 },
    { unitId: "UNIT_ELENA_MOODMAKER", skillId: "SKL_ELENA_MOODMAKER_PS1", modulo: 4 },
  ])(
    "IT-CAT-PROD-008 (Issue #143, RUNTIME_COUNTER_MODULO): $skillId declares a matching counterUpdates INCREMENT entry and a RUNTIME_COUNTER trigger condition with modulo=$modulo ($unitId)",
    ({ unitId, skillId, modulo }) => {
      const catalog = loadCatalogFromDirectory(catalogPath());
      const snapshot = catalog.loadSnapshot([unitId] as never[], []);
      const skill = snapshot.skills.get(skillId as never);
      expect(skill?.counterUpdates).toHaveLength(1);
      const update = skill?.counterUpdates[0];
      expect(update?.kind).toBe("INCREMENT");
      expect(update?.scope).toBe("SKILL_RUNTIME");
      if (update?.kind === "INCREMENT") {
        expect(update.amount).toBe(1);
      }

      const found = findRuntimeCounterCondition(skill?.triggers[0]?.condition);
      expect(found).toBeDefined();
      expect(found?.counter).toBe(update?.counter);
      expect(found?.modulo).toBe(modulo);
    },
  );

  /**
   * Issue #554: 会心ヒットのように**1回の効果処理中に周期を通り越す**契機は`modulo`で
   * 表せない（保留された発動より先にcounter更新が確定するため、到達後の余剰が次回へ
   * 繰り越される）。この3スキルは閾値そのものの比較（`modulo`なし）と、自身の
   * `PassiveActivated`を契機とする`RESET`の組で「発動のたびに0から数え直す」を表す。
   * `op`が`EQ`ではなく`GTE`なのは、R-PS-04の発動直前確認で候補が正当に破棄された場合
   * （所有者の戦闘不能・PP不足など）にリセットが走らず閾値を超えたまま残るため —
   * `EQ`だと以後二度と成立しないが、`GTE`なら次の会心で復帰する。
   */
  it.each([
    { unitId: "UNIT_LAYLA_ENTREPRENEUR", skillId: "SKL_LAYLA_ENTREPRENEUR_PS2", threshold: 4 },
    { unitId: "UNIT_MAO_SUMMER", skillId: "SKL_MAO_SUMMER_PS1", threshold: 2 },
    { unitId: "UNIT_MAO_SUMMER_TEX", skillId: "SKL_MAO_SUMMER_TEX_PS1", threshold: 2 },
  ])(
    "IT-CAT-PROD-015 (Issue #554, R-EFF-11 RESET): $skillId counts critical hits with an INCREMENT + a RESET keyed off its own PassiveActivated, and gates on GTE $threshold without modulo ($unitId)",
    ({ unitId, skillId, threshold }) => {
      const catalog = loadCatalogFromDirectory(catalogPath());
      const snapshot = catalog.loadSnapshot([unitId] as never[], []);
      const skill = snapshot.skills.get(skillId as never);
      expect(skill?.counterUpdates.map((update) => update.kind)).toEqual(["INCREMENT", "RESET"]);

      const increment = skill?.counterUpdates[0];
      expect(increment?.scope).toBe("SKILL_RUNTIME");
      expect(increment?.trigger.eventType).toBe("CriticalCheckResolved");

      const reset = skill?.counterUpdates[1];
      expect(reset?.scope).toBe("SKILL_RUNTIME");
      expect(reset?.counter).toBe(increment?.counter);
      expect(reset?.trigger.eventType).toBe("PassiveActivated");
      expect(reset?.trigger.sourceSelector).toBe("SELF");
      expect(reset?.trigger.condition).toEqual({
        kind: "EVENT_PAYLOAD",
        field: "skillDefinitionId",
        op: "EQ",
        value: skillId,
      });

      const found = findRuntimeCounterCondition(skill?.triggers[0]?.condition);
      expect(found).toBeDefined();
      expect(found?.counter).toBe(increment?.counter);
      expect(found?.modulo).toBeUndefined();
      expect(found?.op).toBe("GTE");
      expect(found?.value).toBe(threshold);
    },
  );

  /**
   * SR-357: 「自身がパッシブスキルを3回使用するたびに」のPS3は、自身の発動を数えず、
   * 効果の終了後（自身の`PassiveResolved`）にカウンターを0へ戻す。`modulo`で周期を
   * 表すとPS3自身の発動まで数えてしまい、2回目以降の周期が2回で成立してしまう。
   */
  it("IT-CAT-PROD-017 (SR-357, R-EFF-11 RESET): SKL_NADYA_SUCCESSOR_PS3 counts only its owner's other PS activations and resets on its own PassiveResolved, gating on GTE 3 without modulo", () => {
    const catalog = loadCatalogFromDirectory(catalogPath());
    const snapshot = catalog.loadSnapshot(["UNIT_NADYA_SUCCESSOR"] as never[], []);
    const skill = snapshot.skills.get("SKL_NADYA_SUCCESSOR_PS3" as never);
    expect(skill?.counterUpdates.map((update) => update.kind)).toEqual(["INCREMENT", "RESET"]);

    const increment = skill?.counterUpdates[0];
    expect(increment?.trigger.eventType).toBe("PassiveActivated");
    expect(increment?.trigger.condition).toEqual({
      kind: "EVENT_PAYLOAD",
      field: "skillDefinitionId",
      op: "NEQ",
      value: "SKL_NADYA_SUCCESSOR_PS3",
    });

    const reset = skill?.counterUpdates[1];
    expect(reset?.counter).toBe(increment?.counter);
    expect(reset?.trigger.eventType).toBe("PassiveResolved");
    expect(reset?.trigger.sourceSelector).toBe("SELF");
    expect(reset?.trigger.condition).toEqual({
      kind: "EVENT_PAYLOAD",
      field: "skillDefinitionId",
      op: "EQ",
      value: "SKL_NADYA_SUCCESSOR_PS3",
    });

    const found = findRuntimeCounterCondition(skill?.triggers[0]?.condition);
    expect(found?.counter).toBe(increment?.counter);
    expect(found?.modulo).toBeUndefined();
    expect(found?.op).toBe("GTE");
    expect(found?.value).toBe(3);
  });

  it.each([
    { unitId: "UNIT_CHIYURU_NEWYEAR", skillId: "SKL_CHIYURU_NEWYEAR_PS2", maxHpRatio: 0.4 },
    { unitId: "UNIT_CHIZURU_DOMESTIC", skillId: "SKL_CHIZURU_DOMESTIC_PS3", maxHpRatio: 0.85 },
    { unitId: "UNIT_TATIANA_SAGE", skillId: "SKL_TATIANA_SAGE_PS1", maxHpRatio: 0.2 },
  ])(
    "IT-CAT-PROD-009 (Issue #143, CUMULATIVE_DAMAGE_THRESHOLD_TRIGGER): $skillId declares a matching counterUpdates CUMULATIVE_DAMAGE_THRESHOLD entry (maxHpRatio=$maxHpRatio) and triggers on its own RuntimeCounterChanged only when valueChanged is true ($unitId)",
    ({ unitId, skillId, maxHpRatio }) => {
      const catalog = loadCatalogFromDirectory(catalogPath());
      const snapshot = catalog.loadSnapshot([unitId] as never[], []);
      const skill = snapshot.skills.get(skillId as never);
      expect(skill?.counterUpdates).toHaveLength(1);
      const update = skill?.counterUpdates[0];
      expect(update?.kind).toBe("CUMULATIVE_DAMAGE_THRESHOLD");
      expect(update?.scope).toBe("SKILL_RUNTIME");
      if (update?.kind === "CUMULATIVE_DAMAGE_THRESHOLD") {
        expect(update.maxHpRatio).toBe(maxHpRatio);
      }
      expect(update?.trigger.eventType).toBe("DamageApplied");

      const trigger = skill?.triggers[0];
      expect(trigger?.eventType).toBe("RuntimeCounterChanged");
      expect(trigger?.sourceSelector).toBe("SELF");
      // carryのみの変化でも`RuntimeCounterChanged`が
      // 発行されるようになったため、閾値到達時（`valueChanged: true`）だけに
      // 絞り込む条件をANDで持つ（さもないと閾値未到達の被弾ごとに誤発動する）。
      expect(trigger?.condition).toEqual({
        kind: "AND",
        conditions: [
          { kind: "EVENT_PAYLOAD", field: "counter", op: "EQ", value: update?.counter },
          { kind: "EVENT_PAYLOAD", field: "valueChanged", op: "EQ", value: true },
        ],
      });
    },
  );

  /**
   * Issue #144: `POSITION_RELATION`/`RESOLUTION_PHASE` ConditionのCondition木
   * からそのkindだけを再帰的に探す（`AND`でラップされている場合があるため、
   * `findRuntimeCounterCondition`と同じ形）。
   */
  function findConditionsOfKind<K extends string>(
    condition: unknown,
    kind: K,
  ): readonly Record<string, unknown>[] {
    if (condition === null || typeof condition !== "object") {
      return [];
    }
    const c = condition as Record<string, unknown>;
    if (c.kind === kind) {
      return [c];
    }
    if ((c.kind === "AND" || c.kind === "OR") && Array.isArray(c.conditions)) {
      return c.conditions.flatMap((sub) => findConditionsOfKind(sub, kind));
    }
    if (c.kind === "NOT") {
      return findConditionsOfKind(c.condition, kind);
    }
    return [];
  }

  it.each([
    {
      unitId: "UNIT_SUIRAN_CHAOS",
      skillId: "SKL_SUIRAN_CHAOS_PS1",
      target: { kind: "TRIGGER_TARGET" },
    },
    {
      unitId: "UNIT_SUIRAN_CHAOS",
      skillId: "SKL_SUIRAN_CHAOS_PS2",
      target: { kind: "TRIGGER_TARGET" },
    },
    {
      unitId: "UNIT_SUIRAN_CHAOS",
      skillId: "SKL_SUIRAN_CHAOS_PS3",
      target: { kind: "TRIGGER_SOURCE" },
    },
  ])(
    "IT-CAT-PROD-010 (Issue #144, TRIGGER_POSITION_RELATION): $skillId's trigger condition requires the target to be IN_FRONT_OF the PS owner, not an approximated 任意の味方 ($unitId)",
    ({ unitId, skillId, target }) => {
      const catalog = loadCatalogFromDirectory(catalogPath());
      const snapshot = catalog.loadSnapshot([unitId] as never[], []);
      const skill = snapshot.skills.get(skillId as never);
      const trigger = skill?.triggers[0];
      const positionConditions = findConditionsOfKind(trigger?.condition, "POSITION_RELATION");
      expect(positionConditions).toHaveLength(1);
      expect(positionConditions[0]).toEqual({
        kind: "POSITION_RELATION",
        target,
        relation: "IN_FRONT_OF",
      });
    },
  );

  it.each([
    { unitId: "UNIT_KEI_JACKKNIFE", skillId: "SKL_KEI_JACKKNIFE_PS2" },
    { unitId: "UNIT_LILY_SINGER", skillId: "SKL_LILY_SINGER_PS1" },
    { unitId: "UNIT_SIENA_DIVA", skillId: "SKL_SIENA_DIVA_PS1" },
    // M7-011（Issue #265）: rawの「このスキルは戦闘開始時・ターン開始時・
    // ターン終了時には発動しない」は`SKL_NADYA_SUCCESSOR_PS1`/`PS2`にも併記
    // されているが、分類payload待ちで trigger condition 自体が未宣言だった。
    { unitId: "UNIT_NADYA_SUCCESSOR", skillId: "SKL_NADYA_SUCCESSOR_PS1" },
    { unitId: "UNIT_NADYA_SUCCESSOR", skillId: "SKL_NADYA_SUCCESSOR_PS2" },
  ])(
    "IT-CAT-PROD-011 (Issue #144, TRIGGER_EXCLUSION_TIMING): $skillId's trigger condition excludes BATTLE_START/TURN_START/TURN_END resolution phases ($unitId)",
    ({ unitId, skillId }) => {
      const catalog = loadCatalogFromDirectory(catalogPath());
      const snapshot = catalog.loadSnapshot([unitId] as never[], []);
      const skill = snapshot.skills.get(skillId as never);
      const trigger = skill?.triggers[0];
      const phaseConditions = findConditionsOfKind(trigger?.condition, "RESOLUTION_PHASE");
      const phases = phaseConditions.map((c) => c.phase).sort();
      expect(phases).toEqual(["BATTLE_START", "TURN_END", "TURN_START"]);
      for (const c of phaseConditions) {
        expect(c.negate).toBe(true);
      }
    },
  );

  it.each([
    // `raw/units/`の凍結解除ダメージ増幅フレーバーテキスト（例:
    // 「その際の被ダメージが150%増加する」）は加算率であり、
    // `damage-application-service.ts`は`1 + damageAmplificationOnBreak`を実効
    // 倍率として計算する（Issue #183）。
    {
      unitId: "UNIT_KATE_PALADIN",
      effectActionId: "ACT_KATE_PALADIN_EX_FREEZE",
      expectedRate: 1.5,
      expectedMultiplier: 2.5,
    },
    {
      unitId: "UNIT_MIRIAM_MAGE",
      effectActionId: "ACT_MIRIAM_MAGE_EX_FREEZE",
      expectedRate: 1.0,
      expectedMultiplier: 2.0,
    },
    {
      unitId: "UNIT_MIRIAM_MAGE",
      effectActionId: "ACT_MIRIAM_MAGE_AS2_FREEZE",
      expectedRate: 1.0,
      expectedMultiplier: 2.0,
    },
    {
      unitId: "UNIT_NANAE_COMMANDER",
      effectActionId: "ACT_NANAE_COMMANDER_EX_FREEZE",
      expectedRate: 1.5,
      expectedMultiplier: 2.5,
    },
    {
      unitId: "UNIT_RAMI_NEWYEAR",
      effectActionId: "ACT_RAMI_NEWYEAR_EX_FREEZE",
      expectedRate: 1.0,
      expectedMultiplier: 2.0,
    },
  ])(
    "IT-CAT-PROD-012 (Issue #183): $effectActionId's damageAmplificationOnBreak ($expectedRate) is an additive rate producing an effective $expectedMultiplier x multiplier, matching the raw flavor text ($unitId)",
    ({ unitId, effectActionId, expectedRate, expectedMultiplier }) => {
      const catalog = loadCatalogFromDirectory(catalogPath());
      const snapshot = catalog.loadSnapshot([unitId] as never[], []);
      const freeze = snapshot.effectActions.get(effectActionId as never);
      expect(freeze?.kind).toBe("APPLY_STATUS");
      if (freeze?.kind === "APPLY_STATUS") {
        expect(freeze.payload.status).toBe("FREEZE");
        expect(freeze.payload.damageAmplificationOnBreak).toBe(expectedRate);
        expect(1 + (freeze.payload.damageAmplificationOnBreak ?? 0)).toBe(expectedMultiplier);
      }
    },
  );

  it.each([
    // 「敵にデバフが付与された際に発動」。R-STS-01「状態異常はデバフの一種」に
    // より、状態異常の付与も`categories`に`DEBUFF`を含むため同じ条件で拾える。
    {
      unitId: "UNIT_KEI_JACKKNIFE",
      skillId: "SKL_KEI_JACKKNIFE_PS2",
      raw: "敵にデバフが付与された際",
      expected: [{ kind: "EVENT_PAYLOAD", field: "categories", op: "CONTAINS", value: "DEBUFF" }],
    },
    // 「他の味方がデバフを付与された際に発動」。
    {
      unitId: "UNIT_LILY_SINGER",
      skillId: "SKL_LILY_SINGER_PS1",
      raw: "味方がデバフを付与された際",
      expected: [{ kind: "EVENT_PAYLOAD", field: "categories", op: "CONTAINS", value: "DEBUFF" }],
    },
    // 「敵に状態異常が付与された際に発動」。`effectKind: APPLY_STATUS`では
    // STEALTH/EVASION等の対象に有利な状態まで拾ってしまうため、
    // `effect-category-classifier.ts`が気絶・凍結・暗闇にだけ与える`STATUS`
    // カテゴリで判定する（R-STS-01）。
    {
      unitId: "UNIT_SIENA_DIVA",
      skillId: "SKL_SIENA_DIVA_PS1",
      raw: "敵に状態異常が付与された際",
      expected: [{ kind: "EVENT_PAYLOAD", field: "categories", op: "CONTAINS", value: "STATUS" }],
    },
    // 「自身にデバフが付与された際に発動」。
    {
      unitId: "UNIT_URUU_TIMID",
      skillId: "SKL_URUU_TIMID_PS3",
      raw: "自身にデバフが付与された際",
      expected: [{ kind: "EVENT_PAYLOAD", field: "categories", op: "CONTAINS", value: "DEBUFF" }],
    },
    // 「自身に状態異常が付与された際に発動」。
    {
      unitId: "UNIT_NADYA_SUCCESSOR",
      skillId: "SKL_NADYA_SUCCESSOR_PS1",
      raw: "自身に状態異常が付与された際",
      expected: [{ kind: "EVENT_PAYLOAD", field: "categories", op: "CONTAINS", value: "STATUS" }],
    },
    // 「敵に気絶が付与された際に発動」。種別まで指定するため`statusKind`
    // （TGT-004フェーズ3で既にpayloadにある）で絞り込む。
    {
      unitId: "UNIT_NADYA_SUCCESSOR",
      skillId: "SKL_NADYA_SUCCESSOR_PS2",
      raw: "敵に気絶が付与された際",
      expected: [{ kind: "EVENT_PAYLOAD", field: "statusKind", op: "EQ", value: "STUN" }],
    },
    // 「敵に凍結が付与された際に発動」。M7-011以前は`field: "status"`という
    // payloadに存在しないフィールドを参照しており、条件が恒常的に不成立だった。
    {
      unitId: "UNIT_KATE_PALADIN",
      skillId: "SKL_KATE_PALADIN_PS1",
      raw: "敵に凍結が付与された際",
      expected: [
        { kind: "EVENT_PAYLOAD", field: "effectKind", op: "EQ", value: "APPLY_STATUS" },
        { kind: "EVENT_PAYLOAD", field: "statusKind", op: "EQ", value: "FREEZE" },
      ],
    },
    // 「自身にデバフが付与された際に発動」。
    {
      unitId: "UNIT_MEIYA_FATED",
      skillId: "SKL_MEIYA_FATED_PS1",
      raw: "自身にデバフが付与された際",
      expected: [{ kind: "EVENT_PAYLOAD", field: "categories", op: "CONTAINS", value: "DEBUFF" }],
    },
  ])(
    "IT-CAT-PROD-013 [R-PS-01] (M7-011, Issue #265, EFFECT_APPLIED_CLASSIFICATION_PAYLOAD): $skillId filters its EffectApplied trigger by the effect classification the raw text names ($raw), instead of firing on any effect application ($unitId)",
    ({ unitId, skillId, expected }) => {
      const catalog = loadCatalogFromDirectory(catalogPath());
      const snapshot = catalog.loadSnapshot([unitId] as never[], []);
      const skill = snapshot.skills.get(skillId as never);
      const trigger = skill?.triggers[0];
      expect(trigger?.eventType).toBe("EffectApplied");
      expect(findConditionsOfKind(trigger?.condition, "EVENT_PAYLOAD")).toEqual(expected);
    },
  );
  it("IT-CAT-PROD-014 (ENH-004, Issue #413, R-ENH-05 #2/Q-ENH-07): every playable production Unit declares a levelGrowth, so a current level other than 200 is usable for all of them", () => {
    const catalog = loadCatalogFromDirectory(catalogPath());
    const unitDefinitionIds = allProductionUnitIds(catalogPath());
    expect(unitDefinitionIds.length).toBeGreaterThan(0);

    const snapshot = catalog.loadSnapshot(unitDefinitionIds as never[], []);
    const violations: string[] = [];
    for (const unitDefinitionId of unitDefinitionIds) {
      const growth = snapshot.units.get(unitDefinitionId as never)?.levelGrowth;
      if (growth === undefined) {
        violations.push(`${unitDefinitionId}: no levelGrowth`);
        continue;
      }
      // 値そのものは`stat-growth-ledger.test.ts`が検査する。ここでは4ステータスが
      // 非負整数で揃っていることだけを見る。
      for (const [stat, value] of Object.entries(growth)) {
        if (!Number.isInteger(value) || value < 0) {
          violations.push(`${unitDefinitionId}.${stat}: ${String(value)}`);
        }
      }
    }

    expect(violations, `Units without a usable levelGrowth: ${violations.join(", ")}`).toEqual([]);
  });

  it("IT-CAT-PROD-016 [R-ENH-07] (ENH-007, Issue #636, R-ENH-07 #2): every playable production Unit declares a rankGrowth, so a rank other than 5 is usable for all of them", () => {
    const catalog = loadCatalogFromDirectory(catalogPath());
    const unitDefinitionIds = allProductionUnitIds(catalogPath());
    expect(unitDefinitionIds.length).toBeGreaterThan(0);

    const snapshot = catalog.loadSnapshot(unitDefinitionIds as never[], []);
    const violations: string[] = [];
    for (const unitDefinitionId of unitDefinitionIds) {
      const growth = snapshot.units.get(unitDefinitionId as never)?.rankGrowth;
      if (growth === undefined) {
        violations.push(`${unitDefinitionId}: no rankGrowth`);
        continue;
      }
      for (const [stat, value] of Object.entries(growth)) {
        if (!Number.isFinite(value) || value < 0) {
          violations.push(`${unitDefinitionId}.${stat}: ${String(value)}`);
        }
      }
    }

    expect(violations, `Units without a usable rankGrowth: ${violations.join(", ")}`).toEqual([]);
  });
});
