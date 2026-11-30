import type { EffectActionDefinitionId, EffectKindKey } from "./catalog-ids.js";
import type {
  ApplyAttackDamageBonusPayload,
  ApplyFollowUpAttackPayload,
  ApplyContinuousDamagePayload,
  ApplyContinuousHealPayload,
  ApplyCoverPayload,
  ApplyDamageLinkPayload,
  ApplyDamageModPayload,
  ApplyPiercingModPayload,
  ApplyDeathSurvivalPayload,
  ApplyHealingLinkPayload,
  ApplyHealingModPayload,
  ApplyMarkerPayload,
  ApplyReflectPayload,
  ApplyResourceGainModPayload,
  ApplySkillPowerBonusPayload,
  ApplyShieldDamageModPayload,
  ApplySkillPowerModPayload,
  ApplyShieldPayload,
  ApplyStatModPayload,
  ApplyStatusPayload,
  ApplySubunitPayload,
  ApplyTargetRedirectPayload,
  CooldownManipulationPayload,
  DamagePayload,
  EffectImmunityPayload,
  HealPayload,
  ModifyResourceCapacityPayload,
  ModifyResourcePayload,
  RemoveEffectsPayload,
  RemoveMarkerPayload,
} from "./effect-action-payload.js";

/**
 * Kinds documented with a complete payload in `14_Catalog定義スキーマ.md`.
 * `APPLY_HEALING_MOD`, `MODIFY_RESOURCE_CAPACITY`, `APPLY_SHIELD`,
 * `REMOVE_EFFECTS` were unsupported pending payload design; Issue #44 adds
 * their payload shapes below. `APPLY_DAMAGE_LINK` was unsupported until
 * `DMG-006` (Issue #188) fixed Cover/Reflect/DamageLink ordering as
 * R-INT-01 #1〜#5 and `DMG-007` (Issue #187, R-LNK-01〜03) added the
 * payload below.
 */
export const EFFECT_ACTION_KINDS = [
  "DAMAGE",
  "HEAL",
  "APPLY_CONTINUOUS_HEAL",
  "APPLY_CONTINUOUS_DAMAGE",
  "APPLY_STAT_MOD",
  "APPLY_DAMAGE_MOD",
  "APPLY_PIERCING_MOD",
  "APPLY_HEALING_MOD",
  "APPLY_HEALING_LINK",
  "MODIFY_RESOURCE",
  "MODIFY_RESOURCE_CAPACITY",
  "APPLY_STATUS",
  "APPLY_SHIELD",
  "REMOVE_EFFECTS",
  "EFFECT_IMMUNITY",
  "APPLY_MARKER",
  "REMOVE_MARKER",
  "APPLY_DEATH_SURVIVAL",
  "APPLY_TARGET_REDIRECT",
  "APPLY_COVER",
  "APPLY_REFLECT",
  "APPLY_DAMAGE_LINK",
  "APPLY_SUBUNIT",
  "COOLDOWN_MANIPULATION",
  "APPLY_ATTACK_DAMAGE_BONUS",
  "APPLY_FOLLOW_UP_ATTACK",
  "APPLY_RESOURCE_GAIN_MOD",
  "APPLY_SKILL_POWER_MOD",
  "APPLY_SHIELD_DAMAGE_MOD",
  "APPLY_SKILL_POWER_BONUS",
] as const;
export type EffectActionKind = (typeof EFFECT_ACTION_KINDS)[number];

export type EffectActionPayload =
  | { readonly kind: "DAMAGE"; readonly payload: DamagePayload }
  | { readonly kind: "HEAL"; readonly payload: HealPayload }
  | { readonly kind: "APPLY_CONTINUOUS_HEAL"; readonly payload: ApplyContinuousHealPayload }
  | { readonly kind: "APPLY_CONTINUOUS_DAMAGE"; readonly payload: ApplyContinuousDamagePayload }
  | { readonly kind: "APPLY_STAT_MOD"; readonly payload: ApplyStatModPayload }
  | { readonly kind: "APPLY_DAMAGE_MOD"; readonly payload: ApplyDamageModPayload }
  | { readonly kind: "APPLY_PIERCING_MOD"; readonly payload: ApplyPiercingModPayload }
  | { readonly kind: "APPLY_HEALING_MOD"; readonly payload: ApplyHealingModPayload }
  | { readonly kind: "APPLY_HEALING_LINK"; readonly payload: ApplyHealingLinkPayload }
  | { readonly kind: "MODIFY_RESOURCE"; readonly payload: ModifyResourcePayload }
  | { readonly kind: "MODIFY_RESOURCE_CAPACITY"; readonly payload: ModifyResourceCapacityPayload }
  | { readonly kind: "APPLY_STATUS"; readonly payload: ApplyStatusPayload }
  | { readonly kind: "APPLY_SHIELD"; readonly payload: ApplyShieldPayload }
  | { readonly kind: "REMOVE_EFFECTS"; readonly payload: RemoveEffectsPayload }
  | { readonly kind: "EFFECT_IMMUNITY"; readonly payload: EffectImmunityPayload }
  | { readonly kind: "APPLY_MARKER"; readonly payload: ApplyMarkerPayload }
  | { readonly kind: "REMOVE_MARKER"; readonly payload: RemoveMarkerPayload }
  | { readonly kind: "APPLY_DEATH_SURVIVAL"; readonly payload: ApplyDeathSurvivalPayload }
  | { readonly kind: "APPLY_TARGET_REDIRECT"; readonly payload: ApplyTargetRedirectPayload }
  | { readonly kind: "APPLY_COVER"; readonly payload: ApplyCoverPayload }
  | { readonly kind: "APPLY_REFLECT"; readonly payload: ApplyReflectPayload }
  | { readonly kind: "APPLY_DAMAGE_LINK"; readonly payload: ApplyDamageLinkPayload }
  | { readonly kind: "APPLY_SUBUNIT"; readonly payload: ApplySubunitPayload }
  | { readonly kind: "COOLDOWN_MANIPULATION"; readonly payload: CooldownManipulationPayload }
  | {
      readonly kind: "APPLY_ATTACK_DAMAGE_BONUS";
      readonly payload: ApplyAttackDamageBonusPayload;
    }
  | { readonly kind: "APPLY_FOLLOW_UP_ATTACK"; readonly payload: ApplyFollowUpAttackPayload }
  | { readonly kind: "APPLY_RESOURCE_GAIN_MOD"; readonly payload: ApplyResourceGainModPayload }
  | { readonly kind: "APPLY_SKILL_POWER_MOD"; readonly payload: ApplySkillPowerModPayload }
  | { readonly kind: "APPLY_SHIELD_DAMAGE_MOD"; readonly payload: ApplyShieldDamageModPayload }
  | { readonly kind: "APPLY_SKILL_POWER_BONUS"; readonly payload: ApplySkillPowerBonusPayload };

export type EffectActionDefinition = EffectActionPayload & {
  readonly effectActionDefinitionId: EffectActionDefinitionId;
  /**
   * R-STA-03／R-EFF-05（Issue #519）: この定義から付与された効果を「同種」として
   * 括る鍵。1つのスキルが同じバフを実装都合で複数の定義へ分けている場合や、
   * 別スキル由来の効果を同種として1グループへまとめたい場合に宣言する。
   * 省略した定義は`EffectActionDefinitionId`そのものが鍵になる
   * （`applied-effect.ts`の`effectKindKeyOf`が正本）ため、宣言しない限り
   * 「同じ定義からの付与だけが同種」という従来の粒度のままである。
   *
   * 定義の識別子ではない — 同じ鍵を宣言した複数の定義が1グループになるのが
   * この field の目的であり、定義を名指ししたい用途には
   * `effectActionDefinitionId`を使う。
   */
  readonly kindKey?: EffectKindKey;
  readonly metadata: { readonly tags: readonly string[] };
};

// ---- input types ----

export interface EffectActionDefinitionInput {
  readonly effectActionDefinitionId: string;
  readonly kind: string;
  readonly kindKey?: string;
  readonly payload: Record<string, unknown>;
  readonly metadata?: { readonly tags?: readonly string[] };
}
