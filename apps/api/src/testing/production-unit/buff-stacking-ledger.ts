/**
 * 全ユニットのバフ（能力値・倍率・獲得量・上限の増加と被ダメージ減少）について、原文に
 * 「重複可」があるかを書き写した台帳（Q-CAT-EFF-16、R-STA-03）。
 *
 * 原文（`raw/`）はリポジトリに含まれず、定義だけを見ても重複の可否は確かめられない。
 * `buff-stacking-ledger.test.ts`がこの台帳とCatalogを突き合わせるため、ユニットを
 * 追加・変更したときは、定義の`stacking.mode`とは別に原文を読んでここへ書く。
 *
 * 書かないもの: デバフ、ガード（R-DMG-09）、メモリーの効果、増加量を持たない効果
 * （継続回復・回避・無効化・追撃など）。
 */
export interface BuffStacking {
  /** 原文に「重複可」がある。`STACKABLE`とし、保持した分だけ加算する。 */
  readonly stacks?: readonly string[];
  /** 原文に「重複可」が無い。`NON_STACKABLE`とし、付与元を問わず同種の最強1件だけが効く。 */
  readonly strongestOnly?: readonly string[];
  /**
   * 原文に「重複可」は無いが、最強選択を通らない種別のもの。同時に2件並ばない理由を書く。
   * 2件並び得るなら、ここへ書かずにその種別を最強選択へ対応させる。
   */
  readonly neverOverlaps?: Readonly<Record<string, string>>;
}

const THRESHOLD_REDUCTION =
  "閾値付きの軽減は独立倍率で掛かり、最強選択を通らない。自身へ付ける1回分なので2件目が並ばない";
const SKILL_POWER_BONUS =
  "スキル威力の加算は最強選択を通らない。自身へ付け、付与したターンの終わりに切れるので2件目が並ばない";
const SKILL_POWER_IN_OWN_SKILL =
  "スキル威力の倍率は最強選択を通らない。自身のスキルの始めに1回だけ付き、そのスキルの終わりに切れるので2件目が並ばない";
const DRAWN_PIERCING =
  "貫通は最強選択を通らない。おみくじの抽選で1つだけ付き、その攻撃で消費されるので2件目が並ばない";
const CAPACITY_ONCE = "上限の加算は最強選択を通らない。戦闘中に1回だけ発動するので2件目が並ばない";

/** ユニット定義IDごとの台帳。効果はIDから`ACT_<ユニット名>_`を除いた部分で書く。 */
export const BUFF_STACKING_LEDGER: Readonly<Record<string, BuffStacking>> = {
  UNIT_ANIS_SWEETDEVIL: {
    stacks: ["EX_ATK_UP", "PS1_EX_GAIN_UP"],
    neverOverlaps: { PS3_THRESHOLD_DMG_DOWN: THRESHOLD_REDUCTION },
  },
  UNIT_ANIS_SWEETDEVIL_TEX: {
    stacks: ["EX_ATK_UP", "PS1_EX_GAIN_UP"],
    neverOverlaps: { PS3_THRESHOLD_DMG_DOWN: THRESHOLD_REDUCTION },
  },
  UNIT_ANIS_TROUBLEMAKER: {
    stacks: ["AS1_ATK_UP", "AS1_CRIT_UP"],
  },
  UNIT_AOI_ELEGANT: {
    strongestOnly: ["PS2_SELF_DAMAGE_MOD"],
  },
  UNIT_AOI_GUARDIAN: {
    stacks: ["EX_ATK_UP"],
  },
  UNIT_AOI_GUARDIAN_TEX: {
    stacks: ["EX_ATK_UP"],
  },
  UNIT_AYA_WARRIOR: {
    stacks: ["PS2_CRIT_UP"],
  },
  UNIT_CHIYURU_NEWYEAR: {
    stacks: ["AS1_ATK_UP", "AS1_DEF_UP", "PS1_MAX_HP_UP"],
  },
  UNIT_CHIYURU_SKYWING: {
    neverOverlaps: { PS2_SKILL_POWER_UP: SKILL_POWER_BONUS },
  },
  UNIT_CHIYURU_SKYWING_TEX: {
    neverOverlaps: { PS2_SKILL_POWER_UP: SKILL_POWER_BONUS },
  },
  UNIT_CHIZURU_DOMESTIC: {
    strongestOnly: ["PS2_MAXHP_UP"],
  },
  UNIT_CLARA_SANTA: {
    stacks: ["PS1_ATK_UP"],
  },
  UNIT_CLARA_TSUNDERE: {
    stacks: ["PS2_SPEED_UP"],
  },
  UNIT_DOROTHEA_GRACE: {
    stacks: ["PS2_ATK_UP", "PS2_DEF_UP", "PS3_ATK_UP", "PS3_DEF_UP"],
  },
  UNIT_DOROTHEA_PIONEER: {
    stacks: ["PS2_SPEED_UP"],
  },
  UNIT_DOROTHEA_PIONEER_CEX: {
    stacks: ["PS2_SPEED_UP"],
  },
  UNIT_ELENA_MOODMAKER: {
    stacks: ["PS2_ATK_UP"],
    strongestOnly: ["EX_ATK_UP_HIGH", "EX_ATK_UP_LOW", "EX_DMGUP_HIGH", "EX_DMGUP_LOW"],
  },
  UNIT_ELENA_SAUNA: {
    strongestOnly: ["EX_GUARD", "PS1_ROW_GUARD", "PS1_SELF_GUARD"],
  },
  UNIT_ELENA_SAUNA_TEX: {
    strongestOnly: ["EX_GUARD", "PS1_ROW_GUARD", "PS1_SELF_GUARD"],
  },
  UNIT_EVIE_ECO: {
    stacks: ["PS2_DEF_UP_ROW", "PS2_DEF_UP_SELF"],
  },
  UNIT_EVIE_KYONSHI: {
    stacks: ["EX_SELF_BUFF", "PS2_CRIT_UP"],
  },
  UNIT_EVIE_ORGANIZER: {
    stacks: ["PS1_CRIT_UP", "PS3_DMG_DOWN"],
  },
  UNIT_EVIE_ORGANIZER_TEX: {
    stacks: ["PS1_CRIT_UP", "PS3_DMG_DOWN"],
  },
  UNIT_FEE_ACTOR: {
    stacks: ["PS1_CRIT_UP"],
    strongestOnly: ["PS2_ATK_UP", "PS3_ATK_UP"],
  },
  UNIT_FEE_ORGANIZER: {
    strongestOnly: ["PS1_ATK_UP", "PS1_DMG_DOWN", "PS2_EX_GAIN_UP"],
  },
  UNIT_FEE_ORGANIZER_TEX: {
    strongestOnly: ["PS1_ATK_UP", "PS1_DMG_DOWN", "PS2_EX_GAIN_UP"],
  },
  UNIT_FLUTE_SANTA: {
    stacks: ["EX_ATK_UP", "EX_ATK_UP_GAINED"],
  },
  UNIT_FLUTE_VAMPIRE: {
    strongestOnly: ["PS1_DMG_UP"],
    neverOverlaps: { PS1_MAX_AP_UP: CAPACITY_ONCE },
  },
  UNIT_FLUTE_VAMPIRE_TEX: {
    strongestOnly: ["PS1_DMG_UP"],
    neverOverlaps: { PS1_MAX_AP_UP: CAPACITY_ONCE },
  },
  UNIT_GRAN_GARDON_CEX: {
    stacks: ["PS1_ATK_UP", "PS1_DEF_UP"],
  },
  UNIT_HARRIET_SAGE: {
    stacks: ["PS2_SPEED_UP"],
  },
  UNIT_HIIRO_FREEWOLF: {
    stacks: ["AS1_ATK_UP", "AS1_CRIT_DMG_UP", "AS1_DMG_REDUCE"],
  },
  UNIT_HIIRO_FREEWOLF_TEX: {
    stacks: ["AS1_ATK_UP", "AS1_CRIT_DMG_UP", "AS1_DMG_REDUCE"],
  },
  UNIT_INIA_CRYSKA: {
    strongestOnly: ["PS3_AFFINITY_UP"],
  },
  UNIT_JULIE_SNOW: {
    stacks: ["AS1_DMG_DOWN", "PS1_DMG_DOWN"],
  },
  UNIT_JUNKA_CHILDHOOD: {
    stacks: [
      "EX_DMG_UP",
      "PS1_ATK_UP_OTHERS",
      "PS1_ATK_UP_SELF",
      "PS1_DEF_UP_OTHERS",
      "PS1_DEF_UP_SELF",
    ],
  },
  UNIT_KARINA_DOWNER: {
    strongestOnly: ["PS2_EX_GAIN_UP"],
  },
  UNIT_KARINA_SANTA: {
    strongestOnly: ["PS2_DMG_DOWN"],
    neverOverlaps: { EX_POWER_UP: SKILL_POWER_IN_OWN_SKILL },
  },
  UNIT_KATE_PALADIN: {
    strongestOnly: ["AS2_SELF_DMG_DOWN"],
  },
  UNIT_KEI_JACKKNIFE: {
    strongestOnly: ["PS1_DMG_DOWN", "PS1_MAXHP_UP"],
  },
  UNIT_KOKORO_SPORTSDAY: {
    stacks: ["PS3_DMG_DOWN"],
  },
  UNIT_KOTOHA_REBEL: {
    stacks: ["AS2_ATK_UP", "PS1_ATK_UP", "PS2_DMG_UP"],
  },
  UNIT_LAURA_MOUNTAIN: {
    stacks: ["PS2_CRIT_DMG", "PS2_CRIT_RATE"],
    strongestOnly: ["PS1_ATK_BUFF"],
  },
  UNIT_LAYLA_ENTREPRENEUR: {
    stacks: ["AS1_CRIT_UP", "PS1_CRIT_UP"],
  },
  UNIT_LAYLA_NURSE: {
    neverOverlaps: { PS3_THRESHOLD_DMG_DOWN: THRESHOLD_REDUCTION },
  },
  UNIT_LAYLA_NURSE_TEX: {
    neverOverlaps: { PS3_THRESHOLD_DMG_DOWN: THRESHOLD_REDUCTION },
  },
  UNIT_LILY_HERO: {
    stacks: ["EX_DAMAGE_UP", "PS1_DAMAGE_REDUCTION"],
    strongestOnly: ["EX_SPEED_UP"],
  },
  UNIT_LILY_SINGER: {
    stacks: ["PS1_EN_DAMAGE_DOWN", "PS2_ATK_UP"],
  },
  UNIT_LILYA_SAINT: {
    stacks: ["AS2_CRIT_UP", "EX_DMG_UP", "PS2_ATK_UP", "PS2_DEF_UP"],
    strongestOnly: ["AS1_ATK_UP", "AS1_DEF_UP", "AS1_DMG_DOWN", "EX_MAX_HP_UP"],
  },
  UNIT_LUCIE_COMPANION: {
    stacks: ["AS3_HEAL_UP"],
    strongestOnly: ["EX_ATK_UP"],
  },
  UNIT_LUCIE_MAID: {
    stacks: ["EX_ATK_UP"],
  },
  UNIT_LYDIA_GENIUS: {
    stacks: ["AS1_SELF_BUFF", "PS1_SHIELD_BUFF"],
  },
  UNIT_MAIA_LAZY: {
    stacks: ["AS3_ATK_UP", "EX_ATK_UP"],
  },
  UNIT_MAIA_SALON: {
    stacks: ["EX_ALLY_SPEED_UP", "PS1_MAX_HP_UP"],
  },
  UNIT_MAO_COMMITTEE: {
    stacks: ["PS1_DMG_UP", "PS2_DMG_DOWN"],
  },
  UNIT_MAO_SUMMER: {
    stacks: [
      "EX_ATK_UP",
      "EX_DMG_UP",
      "PS1_CRIT_DAMAGE_UP",
      "PS1_CRIT_RATE_UP",
      "PS2_DMG_DOWN",
      "PS2_DMG_UP",
    ],
  },
  UNIT_MAO_SUMMER_TEX: {
    stacks: [
      "EX_ATK_UP",
      "EX_DMG_UP",
      "PS1_CRIT_DAMAGE_UP",
      "PS1_CRIT_RATE_UP",
      "PS2_DMG_DOWN",
      "PS2_DMG_UP",
    ],
  },
  UNIT_MEIYA_FATED: {
    stacks: ["AS2_ATK_UP", "EX_DMG_REDUCTION"],
    strongestOnly: ["PS1_ATK_UP", "PS2_CRIT_DMG_UP", "PS2_CRIT_UP"],
  },
  UNIT_MERU_BESIDE: {
    stacks: [
      "MAGOKORO_BACK_CRIT_DMG_UP",
      "MAGOKORO_BACK_DMG_UP",
      "MAGOKORO_FRONT_DMG_DOWN",
      "MAGOKORO_FRONT_HEAL_UP",
      "MAGOKORO_TIMED_BACK_CRIT_DMG_UP",
      "MAGOKORO_TIMED_BACK_DMG_UP",
      "MAGOKORO_TIMED_FRONT_DMG_DOWN",
      "MAGOKORO_TIMED_FRONT_HEAL_UP",
      "PS1_ATK_UP",
    ],
  },
  UNIT_MERU_BESIDE_TEX: {
    stacks: [
      "MAGOKORO_DMG_DOWN",
      "MAGOKORO_HEAL_UP",
      "MAGOKORO_TIMED_DMG_DOWN",
      "MAGOKORO_TIMED_HEAL_UP",
      "PS1_ATK_UP",
    ],
  },
  UNIT_MERU_FLATSPIN: {
    stacks: ["PS1_DMG_UP"],
    strongestOnly: ["PS1_ATK_UP"],
  },
  UNIT_MIHIME_SNIPER: {
    stacks: ["EX_DMG_UP", "PS1_CRIT_UP", "PS1_DMG_DOWN"],
  },
  UNIT_MIKOTO_SURVIVOR: {
    stacks: ["AS2_CRIT_UP", "PS2_DMG_UP"],
    strongestOnly: ["PS1_ATK_UP"],
  },
  UNIT_NADYA_SUCCESSOR: {
    stacks: ["PS3_ATK_UP", "PS3_CRIT_DMG_UP", "PS3_SPEED_UP"],
  },
  UNIT_NANAE_COMMANDER: {
    strongestOnly: ["PS1_DMG_DOWN"],
  },
  UNIT_NANAE_SOVEREIGN: {
    stacks: ["EX_ATK_UP", "EX_KOUSEI_DMG_REDUCE", "PS3_AGILE_CRIT_UP", "PS3_PHYSICAL_DMG_DOWN"],
  },
  UNIT_NANAE_SOVEREIGN_TEX: {
    stacks: ["EX_ATK_UP", "EX_KOUSEI_DMG_REDUCE"],
  },
  UNIT_NOEL_RUMBLE: {
    stacks: ["PS1_ATK_UP", "PS1_DMG_DOWN"],
  },
  UNIT_OLGA_NADYA_BOND: {
    stacks: ["AS2_ATK_UP", "AS2_DMG_UP"],
    strongestOnly: ["PS1_ATK_UP"],
  },
  UNIT_OLGA_NADYA_BOND_TEX: {
    stacks: ["AS2_ATK_UP", "AS2_DMG_UP"],
    strongestOnly: ["PS1_ATK_UP"],
  },
  UNIT_OLGA_ONSEN: {
    strongestOnly: ["AS1_SHIELD_GUARD", "AS2_ALLY_GUARD", "AS2_SELF_GUARD"],
  },
  UNIT_OLGA_ONSEN_TEX: {
    strongestOnly: ["AS2_SELF_GUARD"],
  },
  UNIT_OLGA_VETERAN: {
    stacks: ["AS1_ALLY_DMG_UP", "PS1_ATK_UP"],
    strongestOnly: ["AS2_DMG_DOWN"],
  },
  UNIT_PLANENO_CEX: {
    stacks: ["AS1_ATK_UP", "AS1_DEF_UP", "AS1_DMG_DEALT_UP", "AS1_DMG_TAKEN_DOWN"],
  },
  UNIT_RAMI_NEWYEAR: {
    stacks: ["PS1_ATK_UP_10", "PS1_ATK_UP_5", "PS1_DMG_UP"],
    neverOverlaps: { PS1_PIERCE_CHUKICHI: DRAWN_PIERCING, PS1_PIERCE_DAIKICHI: DRAWN_PIERCING },
  },
  UNIT_RAMI_SKYWING: {
    stacks: ["AS2_DMG_CUT"],
  },
  UNIT_RAMI_UNYIELDING: {
    stacks: ["PS2_ATK_UP", "PS2_SPEED_UP", "PS3_DMG_UP"],
  },
  UNIT_RATOROWA_ICEWITCH: {
    stacks: ["PS1_ATK_UP"],
    strongestOnly: [
      "PS2_ATK_UP_1",
      "PS2_ATK_UP_2",
      "PS2_ATK_UP_3",
      "PS2_DEF_UP_1",
      "PS2_DEF_UP_2",
      "PS2_DEF_UP_3",
    ],
  },
  UNIT_ROSIE_ARTIST: {
    stacks: [
      "AS1_DMG_UP",
      "EX_DMG_DOWN",
      "PS1_DMG_UP",
      "PS2_HEALING_UP",
      "PS2_HEALING_UP_PHYSICAL",
    ],
  },
  UNIT_ROSIE_CAMPAIGN: {
    stacks: ["PS2_ATK_UP", "PS2_DEF_UP"],
    strongestOnly: ["PS3_DMG_DOWN"],
  },
  UNIT_ROSIE_CAMPAIGN_TEX: {
    stacks: ["PS2_ATK_UP", "PS2_DEF_UP"],
    strongestOnly: ["PS3_DMG_DOWN"],
  },
  UNIT_SAYA_BUNNY: {
    stacks: ["PS1_CRIT_DMG_UP", "PS1_CRIT_UP"],
    strongestOnly: ["AS2_CRIT_UP"],
  },
  UNIT_SAYA_LONGING: {
    stacks: ["PS1_DMG_UP"],
    strongestOnly: ["PS2_ATK_UP", "PS2_CRIT_UP"],
  },
  UNIT_SENKA_CHRISTMAS: {
    stacks: ["AS1_DMG_DOWN", "PS1_ALLY_DMG_DOWN"],
    strongestOnly: ["AS2_DEF_UP"],
  },
  UNIT_SENKA_SCHEMER: {
    stacks: ["PS1_ATK_UP", "PS1_SPD_UP", "PS2_ATK_UP", "PS2_DMG_DOWN", "PS2_HEALING_UP"],
  },
  UNIT_SHIRANA_LUCKY: {
    stacks: ["PS1_DAMAGE_DOWN", "PS2_GUARD"],
  },
  UNIT_SHIRANA_LUCKY_TEX: {
    stacks: ["PS1_DAMAGE_DOWN", "PS2_GUARD"],
  },
  UNIT_SHIRANA_SORA: {
    stacks: ["AS1_ATK_UP"],
    strongestOnly: ["EX_DEF_UP"],
  },
  UNIT_SHOUKA_BEACH: {
    strongestOnly: ["AS1_ATK_UP", "PS1_DEF_UP", "PS2_MAX_HP_UP"],
  },
  UNIT_SHOUKA_BEACH_TEX: {
    strongestOnly: ["AS1_ATK_UP", "PS1_DEF_UP", "PS2_MAX_HP_UP"],
  },
  UNIT_SHOUKA_SCHEMER: {
    stacks: ["AS2_DEF_UP"],
  },
  UNIT_SIENA_DIVA: {
    stacks: ["PS1_ATK_UP"],
    strongestOnly: ["PS2_ALLY_CRIT_UP"],
  },
  UNIT_SIENA_OFFSTAGE: {
    stacks: ["EX_DMG_UP", "PS2_DMG_UP", "PS2_SPEED_UP"],
  },
  UNIT_STELLA_STATUE: {
    stacks: ["AS1_CRIT_UP"],
  },
  UNIT_SUIRAN_CHAOS: {
    stacks: ["PS2_ATK_UP", "PS2_DEF_UP", "PS3_CRIT_UP"],
  },
  UNIT_TARISA_TROUBLEMAKER: {
    stacks: ["EX_ATK_UP", "PS1_ATK_UP"],
  },
  UNIT_URUU_SUMMER: {
    stacks: ["PS1_SELF_DMG_DOWN", "PS2_ATK_UP", "PS2_DMG_UP", "PS3_DMG_UP"],
    strongestOnly: ["AS1_DMG_DOWN", "PS3_CRIT_DAMAGE_UP"],
  },
  UNIT_URUU_TIMID: {
    stacks: ["PS1_ALLY_CRIT_UP", "PS1_SELF_CRIT_UP", "PS2_ATK_UP", "PS2_CRIT_UP"],
    strongestOnly: ["PS3_CRIT_UP"],
  },
  UNIT_YIFEI_STORM: {
    stacks: ["AS2_CRIT_DMG_UP", "AS2_CRIT_UP", "PS2_CRIT_UP", "PS2_DEF_UP"],
  },
  UNIT_YUI_HEIR: {
    stacks: ["AS2_CRIT_UP"],
  },
  UNIT_YURIA_JOKER: {
    stacks: ["PS1_ATK_UP", "PS2_ATK_UP"],
  },
  UNIT_YURIA_WILDCARD: {
    stacks: ["PS1_DEF_UP"],
  },
  UNIT_YURIA_YUKATA: {
    stacks: ["AS2_DMG_DOWN", "AS2_DMG_UP", "PS1_ATK_UP"],
  },
};
