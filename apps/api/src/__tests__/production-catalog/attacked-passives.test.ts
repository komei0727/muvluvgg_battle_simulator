import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  effectKindKeyFromDefinitionId,
  type AppliedEffect,
} from "../../domain/battle/model/applied-effect.js";
import type { BattleUnit } from "../../domain/battle/model/battle-unit.js";
import { EventRecorder } from "../../domain/battle/events/event-recorder.js";
import { createEffectActionDefinitionId } from "../../domain/catalog/definitions/catalog-ids.js";
import type { EffectActionDefinition } from "../../domain/catalog/definitions/effect-action-definition.js";
import { createEffectActionDefinition } from "../../domain/catalog/definitions/effect-action-definition-factory.js";
import type { SkillType } from "../../domain/catalog/definitions/catalog-enums.js";
import type { EffectSequenceInput } from "../../domain/catalog/definitions/effect-sequence.js";
import { createSkillDefinition } from "../../domain/catalog/definitions/skill-definition.js";
import { createActionId, createEffectInstanceId } from "../../domain/shared/event-ids.js";
import { createBattleId, createBattleUnitId } from "../../domain/shared/ids.js";
import { loadProductionSnapshot } from "../../testing/fixtures/index.js";
import { evasionOf } from "../../testing/production-unit/evasion.js";
import {
  PRODUCTION_CATALOG_DIR,
  SUBJECT_ID,
  productionBoard,
  type BoardUnitSpec,
} from "../../testing/production-unit/skill-behaviour.js";
import { SequenceRandomSource } from "../../testing/random/sequence-random-source.js";
import { resolveSkillUse } from "../../testing/fixtures/indexed-resolution.js";

/**
 * R-ATM-03: 本番PSの「攻撃された後」は、実際の被弾ではなく元の攻撃ターゲット1体への
 * `UnitAttacked`で成立する。「攻撃を受けた直後」は、ヒットがそのユニットへ届けば成立し、
 * 回避してもよい。肩代わりされてヒットが届かなければ成立しない。
 * 両者を、範囲の巻き込み・複数体の2体目・回避・肩代わり・ダメージ無効で対照する。
 */
const ATTACKER_ID = "enemy:attacker";
const FRONT_ID = "ally:front";
const BACK_ID = "ally:back";
const EVIE_ID = "ally:evie";

interface AttackedPassive {
  readonly skillDefinitionId: string;
  /** 攻撃されると契機が成立する味方。 */
  readonly attacked: string;
  /** 攻撃されても契機が成立しない味方。どの味方でも成立するPSでは省略する。 */
  readonly unrelated?: string;
  /** 反撃に使うDAMAGE。攻撃しないPSでは省略する。 */
  readonly counter?: string;
  readonly markers?: readonly string[];
}

/** 原文が「攻撃された後」のPS。 */
const ATTACKED: readonly AttackedPassive[] = [
  {
    skillDefinitionId: "SKL_AOI_ELEGANT_PS1",
    attacked: SUBJECT_ID,
    unrelated: FRONT_ID,
    counter: "ACT_AOI_ELEGANT_PS1_DAMAGE",
  },
  {
    skillDefinitionId: "SKL_AOI_GUARDIAN_PS2",
    attacked: SUBJECT_ID,
    unrelated: FRONT_ID,
    counter: "ACT_AOI_GUARDIAN_PS2_COUNTER",
  },
  {
    skillDefinitionId: "SKL_AOI_GUARDIAN_TEX_PS2",
    attacked: SUBJECT_ID,
    unrelated: FRONT_ID,
    counter: "ACT_AOI_GUARDIAN_TEX_PS2_COUNTER",
  },
  {
    skillDefinitionId: "SKL_CHIYURU_SKYWING_PS1",
    attacked: FRONT_ID,
    unrelated: SUBJECT_ID,
    counter: "ACT_CHIYURU_SKYWING_PS1_DAMAGE",
  },
  {
    skillDefinitionId: "SKL_CHIYURU_SKYWING_TEX_PS1",
    attacked: SUBJECT_ID,
    unrelated: FRONT_ID,
    counter: "ACT_CHIYURU_SKYWING_TEX_PS1_DAMAGE",
  },
  { skillDefinitionId: "SKL_FEE_ACTOR_PS3", attacked: BACK_ID, unrelated: FRONT_ID },
  { skillDefinitionId: "SKL_FEE_BATH_PS1", attacked: SUBJECT_ID, unrelated: FRONT_ID },
  {
    skillDefinitionId: "SKL_FLUTE_VAMPIRE_PS2",
    attacked: SUBJECT_ID,
    unrelated: FRONT_ID,
    counter: "ACT_FLUTE_VAMPIRE_PS2_COUNTER",
  },
  {
    skillDefinitionId: "SKL_FLUTE_VAMPIRE_TEX_PS2",
    attacked: SUBJECT_ID,
    unrelated: FRONT_ID,
    counter: "ACT_FLUTE_VAMPIRE_TEX_PS2_COUNTER",
  },
  {
    skillDefinitionId: "SKL_KOKORO_SPORTSDAY_PS1",
    attacked: SUBJECT_ID,
    unrelated: FRONT_ID,
    counter: "ACT_KOKORO_SPORTSDAY_PS1_COUNTER",
    markers: ["MARKER_KOKORO_SPORTSDAY_STOIC"],
  },
  {
    skillDefinitionId: "SKL_KOTOHA_DAILY_PS1",
    attacked: FRONT_ID,
    unrelated: SUBJECT_ID,
    counter: "ACT_KOTOHA_DAILY_PS1_DAMAGE",
  },
  {
    skillDefinitionId: "SKL_MIHIME_SNIPER_PS2",
    attacked: BACK_ID,
    unrelated: FRONT_ID,
    counter: "ACT_MIHIME_SNIPER_PS2_DAMAGE",
  },
  {
    skillDefinitionId: "SKL_YUI_HEIR_PS1",
    attacked: FRONT_ID,
    counter: "ACT_YUI_HEIR_PS1_DAMAGE",
  },
  {
    skillDefinitionId: "SKL_YURIA_WILDCARD_PS2",
    attacked: SUBJECT_ID,
    unrelated: FRONT_ID,
    counter: "ACT_YURIA_WILDCARD_PS2_COUNTER",
  },
];

/** 原文が「攻撃を受けた直後」のPS。ダメージを受けるか、回避したユニットで成立させる。 */
const STRUCK: readonly AttackedPassive[] = [
  { skillDefinitionId: "SKL_FLUTE_INFLUENCER_PS2", attacked: FRONT_ID },
  { skillDefinitionId: "SKL_KARINA_SANTA_PS1", attacked: SUBJECT_ID, unrelated: FRONT_ID },
  { skillDefinitionId: "SKL_LAYLA_NURSE_PS1", attacked: SUBJECT_ID, unrelated: FRONT_ID },
  { skillDefinitionId: "SKL_LAYLA_NURSE_TEX_PS1", attacked: SUBJECT_ID, unrelated: FRONT_ID },
  { skillDefinitionId: "SKL_NANAE_COMMANDER_PS2", attacked: FRONT_ID },
  { skillDefinitionId: "SKL_OLGA_ONSEN_PS2", attacked: SUBJECT_ID, unrelated: FRONT_ID },
  { skillDefinitionId: "SKL_OLGA_ONSEN_TEX_PS2", attacked: SUBJECT_ID, unrelated: FRONT_ID },
  { skillDefinitionId: "SKL_SENKA_SCHEMER_PS1", attacked: SUBJECT_ID, unrelated: FRONT_ID },
  { skillDefinitionId: "SKL_STELLA_STATUE_PS2", attacked: SUBJECT_ID, unrelated: FRONT_ID },
  { skillDefinitionId: "SKL_SUIRAN_CASINO_PS1", attacked: SUBJECT_ID, unrelated: FRONT_ID },
];

/** 攻撃した側の実績、または実ダメージ・HPを条件にするPS。 */
const OTHER_DAMAGE_PASSIVES = [
  "SKL_AYA_WARRIOR_PS3",
  "SKL_EVIE_ORGANIZER_PS1",
  "SKL_EVIE_ORGANIZER_TEX_PS1",
  "SKL_MERU_BESIDE_PS1",
  "SKL_MERU_BESIDE_TEX_PS1",
  "SKL_OLGA_NADYA_BOND_PS1",
  "SKL_OLGA_NADYA_BOND_TEX_PS1",
  "SKL_ROSIE_ARTIST_PS1",
  "SKL_TARISA_TROUBLEMAKER_PS1",
];

const unitOf = (skillDefinitionId: string): string =>
  skillDefinitionId.replace(/^SKL_/u, "UNIT_").replace(/_PS\d$/u, "");

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [
  ...new Set([...ATTACKED, ...STRUCK].map((row) => unitOf(row.skillDefinitionId))),
  "UNIT_EVIE_ECO",
]);

const HIT = "ACT_TEST_ATTACK";
const damageOf = (hitCount: number) =>
  createEffectActionDefinition(
    {
      effectActionDefinitionId: HIT,
      kind: "DAMAGE",
      payload: {
        damageType: "PHYSICAL",
        formula: { kind: "SKILL_POWER", power: 1 },
        hitCount,
        critical: { mode: "PREVENTED" },
      },
    },
    "effectAction",
  );

function immunityOf(holderId: string): AppliedEffect {
  const definitionId = createEffectActionDefinitionId("ACT_TEST_DAMAGE_IMMUNITY");
  return {
    effectInstanceId: createEffectInstanceId(`TEST_DAMAGE_IMMUNITY_${holderId}`),
    effectActionDefinitionId: definitionId,
    kindKey: effectKindKeyFromDefinitionId(definitionId),
    duplicate: true,
    targetUnitId: createBattleUnitId(holderId),
    magnitude: 0,
    categories: ["BUFF"],
    statusKind: "DAMAGE_IMMUNITY",
    duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
    appliedTurnNumber: 1,
  };
}

/** 攻撃は現在HPが最も高い味方を起点にする。`RANGE`は全体、`MULTIPLE`は上位2体。 */
function attackSequence(attackType: "SINGLE" | "MULTIPLE" | "RANGE"): EffectSequenceInput {
  const select = (targetBindingId: string, count: number | "ALL") => ({
    targetBindingId,
    selector: {
      kind: "SELECT",
      side: "ENEMY",
      count,
      order: ["HIGHEST_CURRENT_HP", "DEFAULT"],
    },
  });
  const targets = attackType === "SINGLE" ? "TGT_ORIGIN" : "TGT_MANY";
  return {
    targetBindings: [
      select("TGT_ORIGIN", 1),
      ...(attackType === "SINGLE"
        ? []
        : [select("TGT_MANY", attackType === "MULTIPLE" ? 2 : "ALL")]),
    ],
    attacks: [
      {
        attackKey: "MAIN",
        attackType,
        origin:
          attackType === "MULTIPLE"
            ? { kind: "FIRST_OF_BINDING", targetBindingId: targets }
            : { kind: "BINDING", targetBindingId: "TGT_ORIGIN" },
      },
    ],
    steps: [
      {
        kind: "ACTION",
        target: { kind: "BINDING", targetBindingId: targets },
        actions: [{ effectActionDefinitionId: HIT, attackKey: "MAIN" }],
      },
    ],
  };
}

interface Attack {
  readonly attackType: "SINGLE" | "MULTIPLE" | "RANGE";
  readonly origin: string;
  /** `MULTIPLE`の2体目。 */
  readonly second?: string;
  readonly skillType?: Extract<SkillType, "AS" | "EX">;
  readonly effects?: Readonly<Record<string, (holderId: string) => AppliedEffect>>;
  readonly hitCount?: number;
  /** 味方への攻撃を引き受けるエヴィを加える。 */
  readonly covered?: true;
}

const YUZAME = ["MARKER_OLGA_ONSEN_YUZAME", "MARKER_OLGA_ONSEN_TEX_YUZAME"];

/** 敵1体の攻撃を実際のスキル使用として解決し、対象PSの発動と契機を返す。 */
function attack(passive: AttackedPassive, options: Attack) {
  const { origin, second, effects = {} } = options;
  const stateOf = (id: string): Partial<BattleUnit> => ({
    currentHp: id === origin ? 9000 : id === second ? 8000 : 7000,
    appliedEffects: effects[id] === undefined ? [] : [effects[id](id)],
  });
  const ally = (id: string, position: BoardUnitSpec["position"]): BoardUnitSpec => ({
    id,
    position,
    state: stateOf(id),
  });
  const board = productionBoard(snapshot, unitOf(passive.skillDefinitionId), {
    subject: {
      state: stateOf(SUBJECT_ID),
      markers: (passive.markers ?? []).map((markerId) => ({ markerId })),
    },
    allies: [
      ally(FRONT_ID, { column: "LEFT", row: "FRONT" }),
      ally(BACK_ID, { column: "CENTER", row: "BACK" }),
      ...(options.covered === true
        ? [
            {
              ...ally(EVIE_ID, { column: "RIGHT", row: "BACK" } as const),
              unitDefinitionId: "UNIT_EVIE_ECO",
            },
          ]
        : []),
    ],
    enemies: [
      {
        // 唯PS1が後列の敵からの攻撃だけに反応するため、全行で後列から攻撃する。
        id: ATTACKER_ID,
        position: { column: "CENTER", row: "BACK" },
        markers: YUZAME.map((markerId) => ({ markerId })),
      },
    ],
  });
  const skillType = options.skillType ?? "AS";
  const skill = createSkillDefinition({
    skillDefinitionId: "SKL_TEST_ATTACK",
    skillType,
    cost: skillType === "AS" ? { resource: "AP", amount: 1 } : { resource: "EX_GAUGE", amount: 1 },
    resolution: { kind: "IMMEDIATE", ...attackSequence(options.attackType) },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {},
    metadata: { displayName: "被攻撃の契機" },
  });
  const units = board.units.map((unit) =>
    unit.battleUnitId === ATTACKER_ID ? { ...unit, currentExtraGauge: 1 } : unit,
  );
  const damage = damageOf(options.hitCount ?? 1);
  const recorder = new EventRecorder(createBattleId("B_ATTACKED"));
  resolveSkillUse(
    units.find((unit) => unit.battleUnitId === ATTACKER_ID)!,
    skill,
    skillType,
    skillType,
    units,
    {
      ...board.definitions,
      skillDefinitions: new Map([
        ...board.definitions.skillDefinitions,
        [skill.skillDefinitionId, skill],
      ]),
      effectActions: new Map<
        EffectActionDefinition["effectActionDefinitionId"],
        EffectActionDefinition
      >([...board.definitions.effectActions, [damage.effectActionDefinitionId, damage]]),
    },
    new SequenceRandomSource(new Array<number>(200).fill(0.5)),
    recorder,
    1,
    0,
    createActionId("B_ATTACKED:action:1"),
    recorder.nextResolutionScopeId(),
  );
  const events = recorder.getEvents();
  const attackUse = events.find((event) => event.eventType === "SkillUseStarting")!.skillUseId;
  const activations = events.flatMap((event) => {
    if (
      event.eventType !== "PassiveActivated" ||
      event.payload.skillDefinitionId !== passive.skillDefinitionId
    ) {
      return [];
    }
    const trigger = events.find(({ eventId }) => eventId === event.payload.triggerEventId)!;
    return [
      {
        eventType: trigger.eventType,
        targets: trigger.targetUnitIds,
        fromAttack: trigger.skillUseId === attackUse,
      },
    ];
  });
  const struck = new Set(
    events.flatMap((event) =>
      event.eventType === "DamageApplied" && event.skillUseId === attackUse
        ? [event.payload.targetUnitId]
        : [],
    ),
  );
  /** 反撃1ヒットごとの計算ダメージ。 */
  const counterDamages = events.flatMap((event) =>
    event.eventType === "DamageApplied" && event.sourceUnitId === SUBJECT_ID
      ? [event.payload.calculatedDamage]
      : [],
  );
  return { activations, struck, counterDamages };
}

const byAttack = (
  eventType: "UnitAttacked" | "DamageApplied" | "EvasionActivated",
  target: string,
) => [{ eventType, targets: [target], fromAttack: true }];
const named = (rows: readonly AttackedPassive[]) =>
  rows.map((row) => [row.skillDefinitionId, row] as const);
const withUnrelated = (rows: readonly AttackedPassive[]) =>
  rows.flatMap((row) =>
    row.unrelated === undefined
      ? []
      : [[row.skillDefinitionId, { ...row, unrelated: row.unrelated }] as const],
  );

describe("攻撃された後のPS (R-ATM-03)", () => {
  it.each(named(ATTACKED))(
    "IT-CAT-ATKED-001 [R-ATM-03]: %s は複数体攻撃の先頭が契機の対象なら、UnitAttackedから1回だけ発動する",
    (_, passive) => {
      const second = passive.unrelated ?? BACK_ID;
      const result = attack(passive, {
        attackType: "MULTIPLE",
        origin: passive.attacked,
        second,
      });
      expect(result.struck).toEqual(new Set([passive.attacked, second]));
      expect(result.activations).toEqual(byAttack("UnitAttacked", passive.attacked));
    },
  );

  it.each(withUnrelated(ATTACKED))(
    "IT-CAT-ATKED-002 [R-ATM-03]: %s は複数体攻撃の2体目としてダメージを受けても発動しない",
    (_, passive) => {
      const result = attack(passive, {
        attackType: "MULTIPLE",
        origin: passive.unrelated,
        second: passive.attacked,
      });
      expect(result.struck).toContain(passive.attacked);
      expect(result.activations).toEqual([]);
    },
  );

  it.each(withUnrelated(ATTACKED))(
    "IT-CAT-ATKED-003 [R-ATM-03]: %s は範囲攻撃の起点なら発動し、巻き込まれただけなら発動しない",
    (_, passive) => {
      const origin = attack(passive, { attackType: "RANGE", origin: passive.attacked });
      expect(origin.activations).toEqual(byAttack("UnitAttacked", passive.attacked));

      const caught = attack(passive, { attackType: "RANGE", origin: passive.unrelated });
      expect(caught.struck).toContain(passive.attacked);
      expect(caught.activations).toEqual([]);
    },
  );

  it.each(named(ATTACKED))(
    "IT-CAT-ATKED-004 [R-ATM-03]: %s は攻撃を回避しても発動し、反撃する",
    (_, passive) => {
      const result = attack(passive, {
        attackType: "SINGLE",
        origin: passive.attacked,
        effects: { [passive.attacked]: evasionOf },
      });
      expect(result.struck).toEqual(new Set());
      expect(result.activations).toEqual(byAttack("UnitAttacked", passive.attacked));
      expect(result.counterDamages).toHaveLength(passive.counter === undefined ? 0 : 1);
    },
  );

  it.each(named(ATTACKED))(
    "IT-CAT-ATKED-005 [R-ATM-03, R-INT-02]: %s は攻撃を肩代わりされても、元の対象への攻撃として発動する",
    (_, passive) => {
      const result = attack(passive, {
        attackType: "SINGLE",
        origin: passive.attacked,
        covered: true,
      });
      expect(result.struck).toEqual(new Set([EVIE_ID]));
      expect(result.activations).toEqual(byAttack("UnitAttacked", passive.attacked));
    },
  );

  it.each(named(ATTACKED))(
    "IT-CAT-ATKED-006 [R-ATM-03]: %s はダメージを無効にしても1回だけ発動する",
    (_, passive) => {
      const result = attack(passive, {
        attackType: "SINGLE",
        origin: passive.attacked,
        effects: { [passive.attacked]: immunityOf },
      });
      expect(result.activations).toEqual(byAttack("UnitAttacked", passive.attacked));
    },
  );

  it.each([
    { name: "被弾", options: {}, received: 500 },
    { name: "回避", options: { effects: { [SUBJECT_ID]: evasionOf } }, received: 0 },
    { name: "ダメージ無効", options: { effects: { [SUBJECT_ID]: immunityOf } }, received: 0 },
    { name: "肩代わり", options: { covered: true as const }, received: 0 },
  ])(
    "IT-CAT-ATKED-007 [R-SKL-08, R-DMG-01]: 受けたダメージに比例する反撃は、$nameで受けた$receivedから計算し、0でも最低1になる",
    ({ options, received }) => {
      const counterOf = (skillDefinitionId: string) =>
        attack(ATTACKED.find((row) => row.skillDefinitionId === skillDefinitionId)!, {
          attackType: "SINGLE",
          origin: SUBJECT_ID,
          ...options,
        }).counterDamages;
      expect(counterOf("SKL_AOI_GUARDIAN_PS2")).toEqual([Math.max(1, received)]);
      expect(counterOf("SKL_KOKORO_SPORTSDAY_PS1")).toEqual([Math.max(1, received * 1.2)]);
    },
  );

  it.each(named(ATTACKED.filter((row) => row.skillDefinitionId !== "SKL_MIHIME_SNIPER_PS2")))(
    "IT-CAT-ATKED-008 [R-PS-01]: %s はEXスキルで攻撃された後には発動しない",
    (_, passive) => {
      const result = attack(passive, {
        attackType: "SINGLE",
        origin: passive.attacked,
        skillType: "EX",
      });
      expect(result.struck).toEqual(new Set([passive.attacked]));
      expect(result.activations).toEqual([]);
    },
  );
});

describe("攻撃を受けた直後のPS (R-ATM-03)", () => {
  it.each(withUnrelated(STRUCK))(
    "IT-CAT-ATKED-009 [R-ATM-03]: %s は巻き込まれた攻撃でも、実際に受けたダメージから1回だけ発動する",
    (_, passive) => {
      const second = attack(passive, {
        attackType: "MULTIPLE",
        origin: passive.unrelated,
        second: passive.attacked,
      });
      expect(second.activations).toEqual(byAttack("DamageApplied", passive.attacked));

      const caught = attack(passive, { attackType: "RANGE", origin: passive.unrelated });
      expect(caught.activations).toEqual(byAttack("DamageApplied", passive.attacked));
    },
  );

  it.each(named(STRUCK))(
    "IT-CAT-ATKED-010 [R-ATM-03]: %s は攻撃をすべて回避しても、回避から1回だけ発動する",
    (_, passive) => {
      const result = attack(passive, {
        attackType: "SINGLE",
        origin: passive.attacked,
        effects: { [passive.attacked]: evasionOf },
      });
      expect(result.struck).toEqual(new Set());
      expect(result.activations).toEqual(byAttack("EvasionActivated", passive.attacked));
    },
  );

  it.each(named(STRUCK))(
    "IT-CAT-ATKED-011 [R-ATM-03, R-INT-02]: %s の契機は、肩代わりされると元の対象ではなく被弾者になる",
    (_, passive) => {
      const result = attack(passive, {
        attackType: "SINGLE",
        origin: passive.attacked,
        covered: true,
      });
      expect(result.activations).toEqual(
        passive.unrelated === undefined ? byAttack("DamageApplied", EVIE_ID) : [],
      );
    },
  );
});

describe("攻撃を受けた直後のPSと、一部だけの回避 (R-ATM-03)", () => {
  const evadeFirst = (holderId: string) => evasionOf(holderId, 1);

  it.each(named(STRUCK))(
    "IT-CAT-ATKED-013 [R-ATM-03, R-PS-07]: %s は複数ヒットの一部だけを回避しても、1回だけ発動する",
    (_, passive) => {
      const result = attack(passive, {
        attackType: "SINGLE",
        origin: passive.attacked,
        hitCount: 3,
        effects: { [passive.attacked]: evadeFirst },
      });
      expect(result.struck).toEqual(new Set([passive.attacked]));
      expect(result.activations).toHaveLength(1);
    },
  );

  it.each([
    { name: "すべて受けた", hitCount: 1, effects: {}, received: 500 },
    { name: "すべて回避した", hitCount: 1, effects: { [SUBJECT_ID]: evasionOf }, received: 0 },
    {
      name: "3ヒットの1ヒット目だけ回避した",
      hitCount: 3,
      effects: { [SUBJECT_ID]: evadeFirst },
      received: 1000,
    },
  ])(
    "IT-CAT-ATKED-014 [R-SKL-08, R-DMG-01]: ステラPS2の反撃は、$name攻撃で受けた$receivedの50%になり、0でも最低1になる",
    ({ hitCount, effects, received }) => {
      const result = attack(
        STRUCK.find((row) => row.skillDefinitionId === "SKL_STELLA_STATUE_PS2")!,
        { attackType: "SINGLE", origin: SUBJECT_ID, hitCount, effects },
      );
      expect(result.counterDamages).toEqual([Math.max(1, received * 0.5)]);
    },
  );
});

describe("被攻撃と実ダメージの契機の台帳", () => {
  it("IT-CAT-ATKED-012: UnitAttacked・DamageApplied・EvasionActivatedを契機にするPSが、分類した台帳と一致する", () => {
    const skills = JSON.parse(
      readFileSync(`${PRODUCTION_CATALOG_DIR}/skills.json`, "utf8"),
    ) as readonly {
      readonly skillDefinitionId: string;
      readonly triggers?: readonly { readonly eventType: string }[];
    }[];
    const triggeredBy = (eventType: string) =>
      skills
        .filter(({ triggers = [] }) => triggers.some((trigger) => trigger.eventType === eventType))
        .map(({ skillDefinitionId }) => skillDefinitionId)
        .sort();
    expect(triggeredBy("UnitAttacked")).toEqual(
      ATTACKED.map((row) => row.skillDefinitionId).sort(),
    );
    expect(triggeredBy("DamageApplied")).toEqual(
      [...STRUCK.map((row) => row.skillDefinitionId), ...OTHER_DAMAGE_PASSIVES].sort(),
    );
    expect(triggeredBy("EvasionActivated")).toEqual(
      STRUCK.map((row) => row.skillDefinitionId).sort(),
    );
  });
});
