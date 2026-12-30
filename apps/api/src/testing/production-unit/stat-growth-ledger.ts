/**
 * 全プレイアブルユニットの、SSR・レベル1の能力値の台帳（R-ENH-05・R-ENH-07）。
 *
 * レベルとランクの上昇量はこの値から計算できる。値の出典はWikiの**個別ページ**とする。
 * 一覧表（「ステータス」ページ）は、初期の物理タイプの一部にタイプ装備の補正が残っており、
 * HPが14、攻撃力が20だけ高い。
 *
 * 原文（`raw/`）はリポジトリに含まれないため、ユニットを追加したときはここへ書く。
 * `stat-growth-ledger.test.ts`がこの台帳とCatalogを突き合わせ、上昇量の計算違いと
 * 基本値の転記ミスを検出する。
 */
export const GROWTH_STATS = ["hp", "attack", "defense"] as const;
export type GrowthStat = (typeof GROWTH_STATS)[number];
export type GrowthStats = Readonly<Record<GrowthStat, number>>;

export interface StatGrowthEntry {
  /** SSR・レベル1の表示値。 */
  readonly initial: GrowthStats;
  /**
   * レベルによる上昇の基準を、表示値の何倍とみなすか。配布ユニットには、レベル1の値だけが
   * 2/3に下げられ、レベルによる上昇は元の値を基準にするものがある。ランクによる上昇は
   * 表示値を基準にするため、この倍率を掛けない。
   */
  readonly levelScale?: Partial<GrowthStats>;
  /** 計算値と異なる、実機で確かめた1レベルの上昇量。 */
  readonly levelGrowth?: Partial<GrowthStats>;
  /** 計算値と異なる、実機で確かめた1ランクの上昇量。 */
  readonly rankGrowth?: Partial<GrowthStats>;
  /** ゲーム内の値として正しいが、レベル1の値との関係を説明できていない基本値。 */
  readonly unexplainedBaseStats?: readonly GrowthStat[];
}

/**
 * 攻撃力819は、表示で丸められる前の値が上昇量の境目（819.45）のすぐ近くにある。表示値からの
 * 計算では200になるが、同じ値を持つ`UNIT_SIENA_DIVA`は実機で206ずつ上がる。
 */
const ROUNDED_INITIAL_ATTACK_819: Partial<GrowthStats> = { attack: 206 };

/** R-ENH-05: レベル200以降の、1レベルあたりの上昇量。 */
export function levelGrowthFrom(initial: number): number {
  const step = Math.floor(initial / 23.48 + 0.1);
  return Math.floor((step * 59) / 10);
}

/** R-ENH-07: `LR`から`LR+5`までの、1ランクあたりの上昇量。 */
export function rankGrowthFrom(initial: number): number {
  return Math.round((initial * 4) / 10);
}

export const STAT_GROWTH_LEDGER: Readonly<Record<string, StatGrowthEntry>> = {
  UNIT_ANIS_SWEETDEVIL: { initial: { hp: 1103, attack: 793, defense: 549 } },
  UNIT_ANIS_TROUBLEMAKER: { initial: { hp: 851, attack: 806, defense: 420 } },
  UNIT_AOI_ELEGANT: {
    initial: { hp: 1049, attack: 819, defense: 429 },
    levelGrowth: ROUNDED_INITIAL_ATTACK_819,
  },
  UNIT_AOI_GUARDIAN: { initial: { hp: 1128, attack: 717, defense: 435 } },
  UNIT_AYA_WARRIOR: { initial: { hp: 1003, attack: 834, defense: 416 } },
  UNIT_CHIYURU_MAZE: { initial: { hp: 886, attack: 866, defense: 386 } },
  UNIT_CHIYURU_NEWYEAR: { initial: { hp: 1251, attack: 750, defense: 418 } },
  UNIT_CHIYURU_SKYWING: {
    initial: { hp: 801, attack: 463, defense: 226 },
    levelScale: { attack: 1.5, defense: 1.5 },
  },
  UNIT_CHIZURU_DOMESTIC: { initial: { hp: 1211, attack: 730, defense: 544 } },
  UNIT_CLARA_SANTA: { initial: { hp: 993, attack: 787, defense: 413 } },
  UNIT_CLARA_TSUNDERE: { initial: { hp: 762, attack: 979, defense: 380 } },
  UNIT_DOROTHEA_GRACE: { initial: { hp: 1019, attack: 887, defense: 439 } },
  UNIT_DOROTHEA_PIONEER: { initial: { hp: 1112, attack: 816, defense: 391 } },
  UNIT_ELENA_MOODMAKER: { initial: { hp: 1360, attack: 627, defense: 487 } },
  UNIT_ELENA_SAUNA: { initial: { hp: 1517, attack: 574, defense: 457 } },
  UNIT_EVIE_ECO: { initial: { hp: 1360, attack: 577, defense: 657 } },
  UNIT_EVIE_KYONSHI: { initial: { hp: 1099, attack: 742, defense: 457 } },
  UNIT_EVIE_ORGANIZER: { initial: { hp: 1205, attack: 661, defense: 537 } },
  UNIT_FEE_ACTOR: { initial: { hp: 957, attack: 871, defense: 424 } },
  UNIT_FEE_BATH: { initial: { hp: 1050, attack: 781, defense: 413 } },
  UNIT_FEE_ORGANIZER: { initial: { hp: 1059, attack: 749, defense: 413 } },
  UNIT_FLUTE_INFLUENCER: { initial: { hp: 1203, attack: 695, defense: 418 } },
  UNIT_FLUTE_SANTA: { initial: { hp: 1135, attack: 721, defense: 415 } },
  UNIT_FLUTE_VAMPIRE: { initial: { hp: 819, attack: 986, defense: 402 } },
  UNIT_HARRIET_SAGE: { initial: { hp: 1063, attack: 800, defense: 388 } },
  UNIT_HIIRO_FREEWOLF: { initial: { hp: 1198, attack: 806, defense: 489 } },
  UNIT_HIIRO_LONEWOLF: {
    initial: { hp: 1073, attack: 789, defense: 430 },
    rankGrowth: { hp: 430 },
  },
  UNIT_INIA_CRYSKA: { initial: { hp: 1013, attack: 921, defense: 380 } },
  UNIT_JULIE_SNOW: { initial: { hp: 1050, attack: 717, defense: 413 } },
  UNIT_JUNKA_CHILDHOOD: { initial: { hp: 1257, attack: 723, defense: 428 } },
  UNIT_KARINA_DOWNER: { initial: { hp: 1204, attack: 728, defense: 500 } },
  UNIT_KARINA_SANTA: { initial: { hp: 1463, attack: 595, defense: 464 } },
  UNIT_KATE_PALADIN: { initial: { hp: 979, attack: 913, defense: 394 } },
  UNIT_KEI_JACKKNIFE: { initial: { hp: 1270, attack: 638, defense: 478 } },
  UNIT_KOKORO_SPORTSDAY: { initial: { hp: 979, attack: 832, defense: 409 } },
  UNIT_KOTOHA_DAILY: { initial: { hp: 1084, attack: 784, defense: 432 } },
  UNIT_KOTOHA_REBEL: {
    initial: { hp: 1051, attack: 782, defense: 473 },
    rankGrowth: { hp: 421, defense: 190 },
  },
  UNIT_LAURA_MOUNTAIN: { initial: { hp: 801, attack: 930, defense: 370 } },
  UNIT_LAYLA_ENTREPRENEUR: { initial: { hp: 957, attack: 735, defense: 446 } },
  UNIT_LAYLA_NURSE: {
    initial: { hp: 1128, attack: 819, defense: 413 },
    levelGrowth: ROUNDED_INITIAL_ATTACK_819,
  },
  UNIT_LILY_HERO: { initial: { hp: 1117, attack: 677, defense: 424 } },
  UNIT_LILY_SINGER: { initial: { hp: 1249, attack: 750, defense: 408 } },
  UNIT_LILYA_SAINT: { initial: { hp: 1139, attack: 793, defense: 573 } },
  UNIT_LUCIE_COMPANION: { initial: { hp: 1038, attack: 801, defense: 402 } },
  UNIT_LUCIE_MAID: { initial: { hp: 1203, attack: 744, defense: 380 } },
  UNIT_LUNA_HUNGRY: { initial: { hp: 1263, attack: 663, defense: 455 } },
  UNIT_LYDIA_GENIUS: { initial: { hp: 1052, attack: 869, defense: 437 }, rankGrowth: { hp: 420 } },
  UNIT_LYDIA_SUMMER: { initial: { hp: 1037, attack: 815, defense: 413 } },
  UNIT_MAIA_LAZY: { initial: { hp: 1128, attack: 801, defense: 408 } },
  UNIT_MAIA_SALON: { initial: { hp: 1245, attack: 727, defense: 631 } },
  UNIT_MAO_COMMITTEE: { initial: { hp: 1152, attack: 870, defense: 410 } },
  UNIT_MAO_SUMMER: {
    initial: { hp: 1052, attack: 819, defense: 380 },
    levelGrowth: ROUNDED_INITIAL_ATTACK_819,
  },
  UNIT_MEIYA_FATED: { initial: { hp: 968, attack: 735, defense: 413 } },
  UNIT_MERU_BESIDE: {
    initial: { hp: 1059, attack: 819, defense: 440 },
    levelGrowth: ROUNDED_INITIAL_ATTACK_819,
  },
  UNIT_MERU_FLATSPIN: { initial: { hp: 1024, attack: 919, defense: 380 } },
  UNIT_MERU_SIRIUS: { initial: { hp: 886, attack: 866, defense: 380 } },
  UNIT_MIHIME_SNIPER: { initial: { hp: 1071, attack: 833, defense: 413 } },
  UNIT_MIKOTO_SURVIVOR: { initial: { hp: 1019, attack: 748, defense: 422 } },
  UNIT_MIRIAM_MAGE: { initial: { hp: 1020, attack: 913, defense: 351 } },
  UNIT_NADYA_SUCCESSOR: {
    initial: { hp: 1010, attack: 819, defense: 394 },
    levelGrowth: ROUNDED_INITIAL_ATTACK_819,
  },
  UNIT_NANAE_COMMANDER: { initial: { hp: 1012, attack: 846, defense: 516 } },
  UNIT_NANAE_SOVEREIGN: { initial: { hp: 1233, attack: 782, defense: 451 } },
  UNIT_NINA_ZINA_FRONTRUNNER: { initial: { hp: 1259, attack: 702, defense: 426 } },
  UNIT_NOEL_RUMBLE: { initial: { hp: 1263, attack: 663, defense: 612 } },
  UNIT_OLGA_NADYA_BOND: { initial: { hp: 1481, attack: 584, defense: 457 } },
  UNIT_OLGA_ONSEN: { initial: { hp: 1070, attack: 751, defense: 408 } },
  UNIT_OLGA_VETERAN: { initial: { hp: 1179, attack: 760, defense: 460 } },
  UNIT_RAMI_NEWYEAR: { initial: { hp: 1128, attack: 807, defense: 429 } },
  UNIT_RAMI_SKYWING: { initial: { hp: 1038, attack: 823, defense: 402 } },
  UNIT_RAMI_UNYIELDING: { initial: { hp: 904, attack: 840, defense: 380 } },
  UNIT_RATOROWA_ICEWITCH: { initial: { hp: 1320, attack: 735, defense: 610 } },
  UNIT_RAVEL_MODEL: { initial: { hp: 815, attack: 972, defense: 391 } },
  UNIT_ROSIE_ARTIST: { initial: { hp: 904, attack: 850, defense: 380 } },
  UNIT_ROSIE_CAMPAIGN: { initial: { hp: 1065, attack: 855, defense: 409 } },
  UNIT_SAYA_BUNNY: { initial: { hp: 1214, attack: 699, defense: 627 } },
  UNIT_SAYA_LONGING: { initial: { hp: 993, attack: 887, defense: 391 } },
  UNIT_SENKA_CHRISTMAS: { initial: { hp: 1239, attack: 652, defense: 557 } },
  UNIT_SENKA_SCHEMER: { initial: { hp: 1057, attack: 781, defense: 402 } },
  UNIT_SHIRANA_LUCKY: { initial: { hp: 1223, attack: 663, defense: 567 } },
  UNIT_SHIRANA_SORA: { initial: { hp: 1210, attack: 827, defense: 326 } },
  UNIT_SHOUKA_BEACH: { initial: { hp: 1456, attack: 588, defense: 592 } },
  UNIT_SHOUKA_SCHEMER: { initial: { hp: 851, attack: 806, defense: 391 } },
  UNIT_SIENA_DIVA: {
    initial: { hp: 1128, attack: 819, defense: 413 },
    levelGrowth: ROUNDED_INITIAL_ATTACK_819,
  },
  UNIT_SIENA_OFFSTAGE: { initial: { hp: 869, attack: 930, defense: 413 } },
  UNIT_STELLA_STATUE: { initial: { hp: 1129, attack: 693, defense: 413 } },
  UNIT_SUIRAN_CASINO: { initial: { hp: 1259, attack: 699, defense: 526 } },
  UNIT_SUIRAN_CHAOS: { initial: { hp: 1213, attack: 681, defense: 675 } },
  UNIT_TARISA_TROUBLEMAKER: {
    initial: { hp: 1130, attack: 692, defense: 422 },
    unexplainedBaseStats: ["attack"],
  },
  UNIT_TATIANA_SAGE: { initial: { hp: 1318, attack: 734, defense: 413 } },
  UNIT_URUU_SUMMER: { initial: { hp: 1056, attack: 830, defense: 426 } },
  UNIT_URUU_TIMID: { initial: { hp: 780, attack: 979, defense: 391 } },
  UNIT_YIFEI_STORM: { initial: { hp: 1209, attack: 772, defense: 424 } },
  UNIT_YUI_HEIR: { initial: { hp: 1238, attack: 717, defense: 435 } },
  UNIT_YURIA_JOKER: {
    initial: { hp: 1070, attack: 811, defense: 437 },
    rankGrowth: { attack: 325 },
  },
  UNIT_YURIA_WILDCARD: { initial: { hp: 1214, attack: 664, defense: 472 } },
  UNIT_YURIA_YUKATA: { initial: { hp: 1219, attack: 695, defense: 424 } },
};
