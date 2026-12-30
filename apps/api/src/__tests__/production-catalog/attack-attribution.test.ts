import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { locateActionReferences } from "../../domain/catalog/definitions/attack-references.js";
import type { EffectSequence } from "../../domain/catalog/definitions/effect-sequence.js";
import type { SkillDefinition } from "../../domain/catalog/definitions/skill-definition.js";
import {
  buildCatalogIndex,
  CatalogIntegrityError,
} from "../../domain/catalog/integrity/catalog-integrity.js";
import {
  mapEffectActionDefinition,
  mapMemoryDefinition,
  mapSkillDefinition,
  mapUnitDefinition,
} from "../../infrastructure/catalog/runtime/catalog-definition-mapper.js";
import { PRODUCTION_CATALOG_DIR } from "../../testing/production-unit/skill-behaviour.js";

/**
 * 全DAMAGE参照の攻撃への帰属（決定一覧 B33〜B34）。構造の矛盾は読込時の検証が拒否するが、
 * 「どの参照が同じ攻撃か」は原文からしか決まらない。複数の参照を持つスキルを1件ずつ
 * 台帳へ載せ、新しい定義が帰属を確認しないまま入ることを防ぐ。
 */

/** 定義順に並べた各DAMAGE参照の`attackKey`と、その並びを持つスキル（`SKL_`・`_TEX`を省略）。 */
const MULTI_REFERENCE_SKILLS: readonly (readonly [keys: string, skills: string])[] = [
  // 同上。
  ["MAIN MAIN MAIN", "AOI_ELEGANT_AS2 OLGA_ONSEN_AS1 SAYA_BUNNY_AS1"],
  // 縦列ごとの攻撃。各列に、敵が1体だけの場合の排他分岐がある。
  ["LEFT LEFT CENTER CENTER RIGHT RIGHT", "AYA_WARRIOR_EX"],
  // 「さらに隣接する敵に攻撃する」。
  [
    "MAIN ADJACENT",
    "AYA_WARRIOR_PS3 ELENA_SAUNA_AS2 FLUTE_INFLUENCER_AS2 KEI_JACKKNIFE_AS1 LUCIE_MAID_AS2 OLGA_NADYA_BOND_EX",
  ],
  // 排他の分岐、または起点と隣接対象・固定ダメージを1つの「攻撃する」で述べる。
  [
    "MAIN MAIN",
    "CHIYURU_SKYWING_EX DOROTHEA_PIONEER_EX FEE_ACTOR_AS1 FEE_BATH_EX HARRIET_SAGE_AS1 INIA_CRYSKA_AS1 KARINA_DOWNER_EX KATE_PALADIN_AS3 KOKORO_SPORTSDAY_PS2 KOTOHA_DAILY_AS1 KOTOHA_REBEL_EX LAYLA_NURSE_AS1 MAO_COMMITTEE_EX MERU_SIRIUS_PS1 MIHIME_SNIPER_AS2 MIKOTO_SURVIVOR_AS1 NADYA_SUCCESSOR_AS1 NOEL_RUMBLE_AS1 RAMI_NEWYEAR_EX RAMI_SKYWING_AS3 RATOROWA_ICEWITCH_EX SHIRANA_SORA_PS1 SHOUKA_SCHEMER_AS3 STELLA_STATUE_AS2 URUU_SUMMER_EX YIFEI_STORM_EX YUI_HEIR_AS2 YURIA_WILDCARD_EX",
  ],
  ["MAIN LOWEST", "CLARA_SANTA_AS1"],
  // 排他の分岐で種別が変わる。
  ["MAIN_SINGLE MAIN_RANGE", "FEE_ORGANIZER_EX FEE_ORGANIZER_AS2"],
  ["MAIN COLUMN", "FEE_ORGANIZER_AS1 KOTOHA_REBEL_AS1"],
  // 「さらに」「続けて」で述べる独立した攻撃。
  [
    "MAIN EXTRA",
    "FLUTE_VAMPIRE_EX GRAN_GARDON_PS2 HIIRO_FREEWOLF_EX INIA_CRYSKA_PS2 JULIE_SNOW_EX JULIE_SNOW_AS2 KATE_PALADIN_AS1 LAYLA_ENTREPRENEUR_AS1 LAYLA_ENTREPRENEUR_PS2 LYDIA_GENIUS_AS2 MERU_FLATSPIN_EX MERU_FLATSPIN_AS2 MERU_SIRIUS_AS1 MIHIME_SNIPER_AS1 MIRIAM_MAGE_AS1 ROSIE_ARTIST_AS1 ROSIE_CAMPAIGN_AS1 SAYA_BUNNY_EX SENKA_SCHEMER_EX SIENA_DIVA_AS2 SIENA_OFFSTAGE_EX TATIANA_SAGE_AS1 TATIANA_SAGE_AS2 URUU_TIMID_EX",
  ],
  ["MAIN EXTRA FRONT", "HIIRO_FREEWOLF_AS2"],
  // 前半2参照で1つの攻撃、最後は独立した追加攻撃。
  ["MAIN MAIN EXTRA", "JUNKA_CHILDHOOD_AS1 MAO_SUMMER_AS1 NOEL_RUMBLE_EX"],
  // 同上。
  ["MAIN_MULTIPLE MAIN_SINGLE", "KEI_JACKKNIFE_AS2 SUIRAN_CASINO_AS1"],
  ["MAIN BACK_ROW", "KOKORO_SPORTSDAY_AS1"],
  // 同上。
  ["MAIN MAIN MAIN MAIN", "KOTOHA_REBEL_AS2 LYDIA_SUMMER_AS1 RAVEL_MODEL_AS1"],
  ["MAIN ROW", "LAYLA_NURSE_EX"],
  // 起点と隣接へのHP割合攻撃と、同じ範囲への固定ダメージの攻撃。
  ["MAIN EXTRA MAIN EXTRA", "LILY_HERO_AS1"],
  // 排他の分岐で共通の主攻撃と、片方だけの隣接攻撃。
  ["MAIN ADJACENT MAIN", "LUNA_HUNGRY_AS1"],
  ["FALLBACK MAIN BACK_ROW", "LYDIA_GENIUS_EX"],
  ["MAIN OTHERS", "LYDIA_SUMMER_AS2"],
  ["MAIN ALLY_FRONT", "FLUTE_SANTA_AS1 OLGA_VETERAN_AS1"],
  // 1回の抽選につき1つの攻撃。各回に、敵が出た場合と味方が出た場合の排他分岐がある。
  ["DRAW_1 DRAW_1 DRAW_2 DRAW_2 DRAW_3 DRAW_3 DRAW_4 DRAW_4 DRAW_5 DRAW_5", "FLUTE_SANTA_EX"],
  // 敵への攻撃と、契機になった味方への攻撃。
  ["MAIN ALLY", "FLUTE_SANTA_PS2"],
];

/** 契機が指す1体を起点にするスキル。束縛へ置き換えると契機の情報を失うもの（B34）。 */
const TRIGGER_ORIGIN_SKILLS: Readonly<Record<string, string>> = {
  TRIGGER_SOURCE:
    "AOI_ELEGANT_PS1 AOI_GUARDIAN_PS2 AYA_WARRIOR_PS3 CHIYURU_SKYWING_PS1 EVIE_ORGANIZER_PS2 FLUTE_VAMPIRE_PS2 HIIRO_FREEWOLF_PS1 KOTOHA_DAILY_PS1 LAYLA_NURSE_PS2 MIHIME_SNIPER_PS2 OLGA_ONSEN_PS2 RAVEL_MODEL_PS1 STELLA_STATUE_PS2 YUI_HEIR_PS1 YURIA_WILDCARD_PS2",
  TRIGGER_PRIMARY_TARGET:
    "AYA_WARRIOR_PS2 CHIYURU_MAZE_PS1 LAURA_MOUNTAIN_PS3 MAO_COMMITTEE_PS1 MERU_SIRIUS_PS1",
  TRIGGER_TARGET_SINGLE:
    "FLUTE_SANTA_PS2 KATE_PALADIN_PS1 KEI_JACKKNIFE_PS2 LAYLA_ENTREPRENEUR_PS2 NADYA_SUCCESSOR_PS2 SIENA_DIVA_PS1 STELLA_STATUE_PS1",
};

const readJson = (file: string): readonly unknown[] =>
  JSON.parse(readFileSync(`${PRODUCTION_CATALOG_DIR}/${file}`, "utf8")) as readonly unknown[];

const RAW_SKILLS = readJson("skills.json");
const OTHERS = {
  units: readJson("units.json").map(mapUnitDefinition),
  effectActions: readJson("effects.json").map(mapEffectActionDefinition),
  memories: readJson("memories.json").map(mapMemoryDefinition),
};
const INDEX = buildCatalogIndex({ ...OTHERS, skills: RAW_SKILLS.map(mapSkillDefinition) });

const damageSequence = ({ resolution }: SkillDefinition): EffectSequence =>
  resolution.kind === "CHARGE" ? resolution.chargeRelease : resolution;

/** 演習版は同じスキルの別数値版なので、帰属もプレイアブル版と一致しなければならない。 */
const shortName = (skillDefinitionId: string): string =>
  skillDefinitionId.replace(/^SKL_/u, "").replace(/_(?:TEX|CEX)_/u, "_");

const attributed = [...INDEX.skills.values()].flatMap((skill) => {
  const { steps, attacks = [] } = damageSequence(skill);
  const keys = locateActionReferences(steps).flatMap(({ reference }) => reference.attackKey ?? []);
  return keys.length === 0 ? [] : [{ skill, attacks, keys }];
});

const wordsOf = (text: string): readonly string[] => text.split(" ");

describe("本番カタログのDAMAGE参照と攻撃定義 (B33, B34)", () => {
  it("IT-CAT-ATK-002: 複数の参照を持つスキルの帰属が、原文と照合した台帳と一致する", () => {
    const actual = new Map<string, Set<string>>();
    for (const { skill, keys } of attributed.filter((entry) => entry.keys.length > 1)) {
      const name = shortName(skill.skillDefinitionId);
      actual.set(name, (actual.get(name) ?? new Set()).add(keys.join(" ")));
    }
    const expected = new Map(
      MULTI_REFERENCE_SKILLS.flatMap(([keys, skills]) =>
        wordsOf(skills).map((name) => [name, new Set([keys])] as const),
      ),
    );
    expect(actual).toEqual(expected);
  });

  it("IT-CAT-ATK-003: 契機の1体を起点にするスキルを、種類ごとに限定する", () => {
    const actual: Record<string, Set<string>> = {};
    for (const { skill, attacks } of attributed) {
      for (const { origin } of attacks) {
        if (!("targetBindingId" in origin)) {
          (actual[origin.kind] ??= new Set()).add(shortName(skill.skillDefinitionId));
        }
      }
    }
    expect(actual).toEqual(
      Object.fromEntries(
        Object.entries(TRIGGER_ORIGIN_SKILLS).map(([kind, names]) => [
          kind,
          new Set(wordsOf(names)),
        ]),
      ),
    );
  });

  it("IT-CAT-ATK-004: 攻撃定義を取り除いたカタログは、全スキルの全DAMAGE参照を示して拒否する", () => {
    const withoutAttacks = JSON.parse(
      JSON.stringify(RAW_SKILLS, (key, value: unknown) =>
        key === "attacks" || key === "attackKey" ? undefined : value,
      ),
    ) as readonly unknown[];
    let violations: CatalogIntegrityError["violations"] = [];
    try {
      buildCatalogIndex({ ...OTHERS, skills: withoutAttacks.map(mapSkillDefinition) });
    } catch (error) {
      expect(error).toBeInstanceOf(CatalogIntegrityError);
      violations = (error as CatalogIntegrityError).violations;
    }
    // 自身のマーカーを消費する追加ヒットは単体攻撃だけが宣言できるため、攻撃定義が無いと別の違反も重なる。
    const missingKeys = violations.filter(({ rule }) => rule === "DAMAGE_WITHOUT_ATTACK_KEY");
    expect(
      new Set(violations.filter((entry) => !missingKeys.includes(entry)).map(({ rule }) => rule)),
    ).toEqual(new Set(["SELF_MARKER_HITS_ON_MULTIPLE_TARGETS"]));
    expect(missingKeys).toHaveLength(
      attributed.reduce((total, { keys }) => total + keys.length, 0),
    );
    expect(new Set(missingKeys.map(({ targetId }) => targetId))).toEqual(
      new Set(attributed.map(({ skill }) => skill.skillDefinitionId)),
    );
  });
});
