import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadProductionSnapshot } from "../../testing/fixtures/index.js";
import {
  PRODUCTION_CATALOG_DIR,
  productionBoard,
  type BoardUnitSpec,
} from "../../testing/production-unit/skill-behaviour.js";
import { chargeAndRelease } from "../../testing/production-unit/follow-up-ride.js";
import { attractionEffect, selfStealthEffect } from "../../testing/fixtures/attraction.js";
import type { BattleUnit } from "../../domain/battle/model/battle-unit.js";
import type { AppliedEffect } from "../../domain/battle/model/applied-effect.js";
import type { BattleDomainEvent } from "../../domain/battle/events/domain-event.js";
import type { BattleDefinitions } from "../../domain/battle/model/battle-definitions.js";
import { EventRecorder } from "../../domain/battle/events/event-recorder.js";
import { createEffectActionDefinition } from "../../domain/catalog/definitions/effect-action-definition-factory.js";
import type { TargetReference } from "../../domain/catalog/definitions/references.js";
import { collectStepTargets } from "../../domain/battle/skill/step-targets.js";
import {
  createSkillDefinition,
  type SkillDefinition,
} from "../../domain/catalog/definitions/skill-definition.js";
import { collectEffectActionReferences } from "../../domain/catalog/definitions/effect-step-walk.js";
import { createSkillDefinitionId } from "../../domain/catalog/definitions/catalog-ids.js";
import { createActionId } from "../../domain/shared/event-ids.js";
import { createBattleId } from "../../domain/shared/ids.js";
import { SequenceRandomSource } from "../../testing/random/sequence-random-source.js";
import { resolveSkillUse } from "../../testing/fixtures/indexed-resolution.js";

/**
 * R-TGT-14（誘引）を、実 `catalog/` の未改変のスキルと実`resolveSkillUse`経路で確かめる。
 * 誘引と連動効果の付与だけは、所持者の
 * スキルの他の効果（回復・前後列の分岐）を混ぜないためテスト用の定義を使う。実際の所持者の
 * 振る舞いは `UNIT_KARINA_SANTA.test.ts` で確かめる。
 */

const ATTACKERS = {
  UNIT_ANIS_SWEETDEVIL: "単体",
  UNIT_CLARA_TSUNDERE: "横一列",
  UNIT_CHIYURU_SKYWING: "ランダム",
  UNIT_CHIYURU_MAZE: "全体",
  UNIT_LUNA_HUNGRY: "隣接範囲",
  UNIT_YUI_HEIR: "反撃",
  UNIT_MERU_SIRIUS: "追撃",
  UNIT_MIRIAM_MAGE: "チャージ",
  UNIT_ELENA_SAUNA: "引き付けられないスキル",
} as const;

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, Object.keys(ATTACKERS));

const GROUP = {
  linkedEffectGroupId: "GROUP_TEST_ATTRACTION",
  linkedEffectGroupScope: "HOLDER",
} as const;

const TEST_ACTIONS = [
  createEffectActionDefinition(
    {
      kind: "APPLY_STATUS",
      effectActionDefinitionId: "ACT_TEST_ATTRACTION",
      payload: {
        status: "ATTRACTION",
        duration: {
          dispellable: true,
          consumption: { kind: "ATTRACTED_SKILL", maxCount: 2 },
          ...GROUP,
          linkedEffectGroupRole: "PARENT",
        },
      },
    },
    "action",
  ),
  createEffectActionDefinition(
    {
      kind: "APPLY_DAMAGE_MOD",
      effectActionDefinitionId: "ACT_TEST_ATTRACTION_GUARD",
      payload: {
        direction: "INCOMING",
        formula: { kind: "CONSTANT", value: -0.5 },
        stacking: { mode: "NON_STACKABLE" },
        duration: { dispellable: false, ...GROUP, linkedEffectGroupRole: "CHILD" },
      },
    },
    "action",
  ),
];

/** 自身に誘引と、連動する被ダメージ50%減を付ける。 */
const ATTRACT = createSkillDefinition({
  skillDefinitionId: "SKL_TEST_ATTRACT",
  skillType: "AS",
  cost: { resource: "AP", amount: 1 },
  resolution: {
    kind: "IMMEDIATE",
    steps: [
      {
        kind: "ACTION",
        target: { kind: "SELF" },
        actions: TEST_ACTIONS.map(({ effectActionDefinitionId }) => ({ effectActionDefinitionId })),
      },
    ],
  },
  cooldown: { unit: "ACTION", count: 0 },
  traits: {},
  metadata: { displayName: "誘引", tags: [] },
});

const FRONT: BoardUnitSpec = { id: "enemy:front", position: { column: "CENTER", row: "FRONT" } };
const LEFT: BoardUnitSpec = { id: "enemy:left", position: { column: "LEFT", row: "FRONT" } };
const BACK: BoardUnitSpec = { id: "enemy:back", position: { column: "LEFT", row: "BACK" } };
const HOLDER: BoardUnitSpec = { id: "enemy:holder", position: { column: "CENTER", row: "BACK" } };
const DEFAULT_ENEMIES = [FRONT, LEFT, BACK, HOLDER];

const holding = (spec: BoardUnitSpec, ...appliedEffects: readonly AppliedEffect[]) => ({
  ...spec,
  state: { currentHp: 10000, appliedEffects },
});

const unitOf = (units: readonly BattleUnit[], id: string): BattleUnit =>
  units.find((candidate) => candidate.battleUnitId === id)!;

function attractionOf(units: readonly BattleUnit[], id: string): number | undefined {
  return unitOf(units, id).appliedEffects.find((effect) => effect.statusKind === "ATTRACTION")
    ?.duration.consumptionRemaining;
}

interface StageOptions {
  readonly allies?: readonly BoardUnitSpec[];
  readonly position?: BoardUnitSpec["position"];
  readonly skills?: readonly SkillDefinition[];
}

/** 1つの盤面でスキルを順に使わせ、使用ごとのイベントを返す。 */
class Stage {
  units: readonly BattleUnit[];
  private readonly definitions: BattleDefinitions;
  private readonly recorder = new EventRecorder(createBattleId("B_ATTRACTION"));

  constructor(
    attacker: keyof typeof ATTACKERS,
    enemies: readonly BoardUnitSpec[],
    { allies = [], position = { column: "CENTER", row: "FRONT" }, skills = [] }: StageOptions = {},
  ) {
    const board = productionBoard(snapshot, attacker, { subject: { position }, allies, enemies });
    this.units = board.units;
    this.definitions = {
      ...board.definitions,
      effectActions: new Map([
        ...board.definitions.effectActions,
        ...TEST_ACTIONS.map((action) => [action.effectActionDefinitionId, action] as const),
      ]),
      skillDefinitions: new Map([
        ...board.definitions.skillDefinitions,
        ...[ATTRACT, ...skills].map((skill) => [skill.skillDefinitionId, skill] as const),
      ]),
    };
  }

  use(actorUnitId: string, skillDefinitionId: string, random = 0.5) {
    const skill = this.definitions.skillDefinitions.get(
      createSkillDefinitionId(skillDefinitionId),
    )!;
    const kind = skill.skillType as "AS" | "EX";
    const start = this.recorder.getEvents().length;
    // コストの収支は検証対象でないため、使用のたびに満たしておく。
    const units = this.units.map((unit) =>
      unit.battleUnitId === actorUnitId ? { ...unit, currentAp: 4, currentExtraGauge: 10 } : unit,
    );
    this.units = resolveSkillUse(
      unitOf(units, actorUnitId),
      skill,
      kind,
      kind,
      units,
      this.definitions,
      new SequenceRandomSource(new Array<number>(200).fill(random)),
      this.recorder,
      1,
      0,
      createActionId(`B_ATTRACTION:action:${start}`),
      this.recorder.nextResolutionScopeId(),
    ).units;
    const events = this.recorder.getEvents().slice(start);
    return {
      events,
      /** 本確定ごとの、束縛別の対象。 */
      selected: events
        .filter((event) => event.eventType === "TargetsSelected")
        .map((event) =>
          event.payload.bindings.map(({ selectedTargetUnitIds }) =>
            selectedTargetUnitIds.map(String),
          ),
        ),
      consumed: consumptionsIn(events),
    };
  }
}

function consumptionsIn(events: readonly BattleDomainEvent[]) {
  return events
    .filter(
      (event): event is Extract<BattleDomainEvent, { eventType: "EffectConsumptionChanged" }> =>
        event.eventType === "EffectConsumptionChanged" && event.payload.kind === "ATTRACTED_SKILL",
    )
    .map(({ payload }) => [String(payload.battleUnitId), payload.before, payload.after]);
}

const SUBJECT = "ally:subject";

describe("R-TGT-14 誘引: 実スキルの使用", () => {
  const attracted = [...DEFAULT_ENEMIES.slice(0, 3), holding(HOLDER, attractionEffect(HOLDER.id))];

  it("IT-CAT-ATTRACT-001 [R-TGT-14, R-EFF-07]: 単体攻撃は所持者へ移り、対象の記録に続けて1回分を減らす", () => {
    const stage = new Stage("UNIT_ANIS_SWEETDEVIL", attracted);
    const { selected, consumed, events } = stage.use(SUBJECT, "SKL_ANIS_SWEETDEVIL_AS1");

    expect(selected[0]).toEqual([["enemy:holder"]]);
    expect(consumed).toEqual([["enemy:holder", 2, 1]]);
    expect(attractionOf(stage.units, "enemy:holder")).toBe(1);
    const kinds = events.map(({ eventType }) => eventType);
    expect(kinds.indexOf("EffectConsumptionChanged")).toBe(kinds.indexOf("TargetsSelected") + 1);
    expect(unitOf(stage.units, "enemy:holder").currentHp).toBeLessThan(10000);
    expect(unitOf(stage.units, "enemy:front").currentHp).toBe(5000);
  });

  it("IT-CAT-ATTRACT-002 [R-TGT-14]: 横一列・隣接範囲は、所持者を基準に選び直す", () => {
    const row = new Stage("UNIT_CLARA_TSUNDERE", attracted).use(SUBJECT, "SKL_CLARA_TSUNDERE_EX");
    expect(row.selected[0]![0]).toEqual(["enemy:holder"]);
    expect(new Set(row.selected[0]![1])).toEqual(new Set(["enemy:holder", "enemy:back"]));

    const adjacent = new Stage("UNIT_LUNA_HUNGRY", attracted).use(SUBJECT, "SKL_LUNA_HUNGRY_AS1");
    expect(adjacent.selected[0]![0]).toEqual(["enemy:holder"]);
    expect(new Set(adjacent.selected[0]![1])).toEqual(new Set(["enemy:front", "enemy:back"]));
    expect([row.consumed, adjacent.consumed]).toEqual([
      [["enemy:holder", 2, 1]],
      [["enemy:holder", 2, 1]],
    ]);
  });

  it("IT-CAT-ATTRACT-003 [R-TGT-14]: 全体攻撃は対象を変えずに1回分を減らす", () => {
    const stage = new Stage("UNIT_CHIYURU_MAZE", attracted);
    const { selected, consumed } = stage.use(SUBJECT, "SKL_CHIYURU_MAZE_EX");
    expect(new Set(selected[0]![0])).toEqual(new Set(attracted.map(({ id }) => id)));
    expect(consumed).toEqual([["enemy:holder", 2, 1]]);
  });

  it("IT-CAT-ATTRACT-004 [R-TGT-14, R-TGT-11]: ランダムは、抽選結果が所持者のときだけ残り回数が減らない", () => {
    const outcomes = [0, 0.99].map((random) => {
      const stage = new Stage("UNIT_CHIYURU_SKYWING", [FRONT, attracted[3]!]);
      const { selected, consumed } = stage.use(SUBJECT, "SKL_CHIYURU_SKYWING_EX", random);
      expect(selected[0]).toEqual([["enemy:holder"]]);
      return consumed.length;
    });
    expect(outcomes.sort()).toEqual([0, 1]);
  });

  it("IT-CAT-ATTRACT-005 [R-TGT-14]: 所持者が元から第一優先なら、残り回数は減らない", () => {
    const stage = new Stage("UNIT_ANIS_SWEETDEVIL", [
      holding(FRONT, attractionEffect(FRONT.id)),
      LEFT,
      BACK,
    ]);
    const { selected, consumed } = stage.use(SUBJECT, "SKL_ANIS_SWEETDEVIL_AS1");
    expect(selected[0]).toEqual([["enemy:front"]]);
    expect(consumed).toEqual([]);
    expect(attractionOf(stage.units, "enemy:front")).toBe(2);
  });

  it("IT-CAT-ATTRACT-006 [R-TGT-14]: 所持者が2体いても、1体だけが1回分を減らす", () => {
    const stage = new Stage("UNIT_CHIYURU_MAZE", [
      FRONT,
      holding(LEFT, attractionEffect(LEFT.id)),
      holding(HOLDER, attractionEffect(HOLDER.id)),
    ]);
    expect(stage.use(SUBJECT, "SKL_CHIYURU_MAZE_EX").consumed).toHaveLength(1);
    const remaining = ["enemy:left", "enemy:holder"].map((id) => attractionOf(stage.units, id));
    expect(remaining.sort()).toEqual([1, 2]);
  });

  it("IT-CAT-ATTRACT-007 [R-TGT-14, R-TGT-08]: 第一優先のステルスと誘引を両方消費する", () => {
    const stage = new Stage("UNIT_ANIS_SWEETDEVIL", [
      holding(FRONT, selfStealthEffect(FRONT.id)),
      LEFT,
      holding(HOLDER, attractionEffect(HOLDER.id)),
    ]);
    const { selected, consumed } = stage.use(SUBJECT, "SKL_ANIS_SWEETDEVIL_AS1");
    expect(selected[0]).toEqual([["enemy:holder"]]);
    expect(consumed).toEqual([["enemy:holder", 2, 1]]);
    expect(unitOf(stage.units, "enemy:front").appliedEffects).toEqual([]);
  });

  it("IT-CAT-ATTRACT-008 [R-TGT-14, R-EFF-09]: 最後の1回を消費したスキルのダメージにも連動効果が効き、その解決の終わりに揃って失効する", () => {
    const stage = new Stage("UNIT_ANIS_SWEETDEVIL", DEFAULT_ENEMIES);
    stage.use("enemy:holder", "SKL_TEST_ATTRACT");
    const damageOf = (events: readonly BattleDomainEvent[]) =>
      events
        .filter((event) => event.eventType === "DamageApplied")
        .map((event) => (event.payload as { calculatedDamage: number }).calculatedDamage);

    const first = stage.use(SUBJECT, "SKL_ANIS_SWEETDEVIL_AS1");
    const last = stage.use(SUBJECT, "SKL_ANIS_SWEETDEVIL_AS1");
    const after = stage.use(SUBJECT, "SKL_ANIS_SWEETDEVIL_AS1");

    expect([first.consumed, last.consumed, after.consumed]).toEqual([
      [["enemy:holder", 2, 1]],
      [["enemy:holder", 1, 0]],
      [],
    ]);
    expect(damageOf(last.events)[0]).toBe(damageOf(first.events)[0]);
    expect(damageOf(after.events)[0]).toBeGreaterThan(damageOf(last.events)[0]!);
    expect(after.selected[0]).toEqual([["enemy:front"]]);

    const expired = last.events.flatMap((event) =>
      event.eventType === "EffectExpired" ? [event.payload.reason] : [],
    );
    expect(expired).toEqual(["LINKED_GROUP_CASCADE", "CONSUMPTION"]);
    const kinds = last.events.map(({ eventType }) => eventType);
    expect(kinds.indexOf("EffectExpired")).toBeGreaterThan(kinds.lastIndexOf("DamageApplied"));
    expect(kinds.indexOf("EffectExpired")).toBeLessThan(kinds.indexOf("SkillUseCompleted"));
    expect(unitOf(stage.units, "enemy:holder").appliedEffects).toEqual([]);
  });

  it("IT-CAT-ATTRACT-009 [R-TGT-14, R-EFF-12]: 残っている間の付け直しは、同じ効果の残り回数を2回へ戻す", () => {
    const stage = new Stage("UNIT_ANIS_SWEETDEVIL", DEFAULT_ENEMIES);
    stage.use("enemy:holder", "SKL_TEST_ATTRACT");
    const instanceIds = () =>
      unitOf(stage.units, "enemy:holder")
        .appliedEffects.filter((effect) => effect.statusKind === "ATTRACTION")
        .map(({ effectInstanceId }) => effectInstanceId);
    const before = instanceIds();

    expect(stage.use("enemy:holder", "SKL_TEST_ATTRACT").consumed).toEqual([]);
    stage.use(SUBJECT, "SKL_ANIS_SWEETDEVIL_AS1");
    expect(stage.use("enemy:holder", "SKL_TEST_ATTRACT").consumed).toEqual([
      ["enemy:holder", 1, 2],
    ]);
    expect(instanceIds()).toEqual(before);
  });

  it("IT-CAT-ATTRACT-010 [R-TGT-14]: 引き付けられないと宣言したスキルは対象を変えず、残り回数も減らさない", () => {
    const stage = new Stage("UNIT_ELENA_SAUNA", attracted);
    const { consumed } = stage.use(SUBJECT, "SKL_ELENA_SAUNA_EX");
    expect(consumed).toEqual([]);
    expect(attractionOf(stage.units, "enemy:holder")).toBe(2);
  });

  it("IT-CAT-ATTRACT-011 [R-TGT-14, R-TGT-13]: 攻撃してきた相手への反撃PSも、1回分を減らして所持者へ移る", () => {
    // 唯のPS1は後列の敵から攻撃された後に反撃するため、攻撃側を後列に置く。
    const stage = new Stage(
      "UNIT_ANIS_SWEETDEVIL",
      [{ ...FRONT, unitDefinitionId: "UNIT_YUI_HEIR", state: { currentHp: 10000 } }],
      {
        allies: [
          holding(
            { id: "ally:holder", position: { column: "LEFT", row: "FRONT" } },
            attractionEffect("ally:holder"),
          ),
        ],
        position: { column: "CENTER", row: "BACK" },
      },
    );

    const { events, consumed } = stage.use(SUBJECT, "SKL_ANIS_SWEETDEVIL_AS1");
    const activated = events.flatMap((event) =>
      event.eventType === "PassiveActivated" ? [String(event.payload.skillDefinitionId)] : [],
    );
    expect(activated).toContain("SKL_YUI_HEIR_PS1");
    expect(consumed).toEqual([["ally:holder", 2, 1]]);
    expect(unitOf(stage.units, "ally:holder").currentHp).toBeLessThan(10000);
    expect(unitOf(stage.units, SUBJECT).currentHp).toBe(5000);
  });

  it("IT-CAT-ATTRACT-013 [R-TGT-14, R-SKL-06]: 「攻撃した敵」を対象にするPSは、本来の相手が命中していれば、攻撃を受けていない所持者にも効果が付く", () => {
    const stage = new Stage("UNIT_CLARA_TSUNDERE", [
      FRONT,
      holding(LEFT, attractionEffect(LEFT.id, 1)),
      holding(HOLDER, attractionEffect(HOLDER.id)),
    ]);
    const { consumed } = stage.use(SUBJECT, "SKL_CLARA_TSUNDERE_AS1");
    expect(consumed).toEqual([
      ["enemy:left", 1, 0],
      ["enemy:holder", 2, 1],
    ]);
    const lowered = stage.units.filter(({ appliedEffects }) =>
      appliedEffects.some(
        (effect) => effect.effectActionDefinitionId === "ACT_CLARA_TSUNDERE_PS1_DEF_DOWN",
      ),
    );
    expect(lowered.map(({ battleUnitId }) => battleUnitId)).toEqual(["enemy:holder"]);
  });

  it("IT-CAT-ATTRACT-016 [R-TGT-14, R-SKL-06]: 追撃PSの「対象のHP割合」の条件は、引き付けた所持者で判定する", () => {
    const stage = new Stage(
      "UNIT_ANIS_SWEETDEVIL",
      [
        FRONT,
        holding(LEFT, attractionEffect(LEFT.id, 1)),
        { ...HOLDER, state: { currentHp: 2500, appliedEffects: [attractionEffect(HOLDER.id)] } },
      ],
      {
        allies: [
          {
            id: "ally:meru",
            position: { column: "LEFT", row: "FRONT" },
            unitDefinitionId: "UNIT_MERU_SIRIUS",
          },
        ],
      },
    );
    const { events } = stage.use(SUBJECT, "SKL_ANIS_SWEETDEVIL_AS1");
    const followUps = events.flatMap((event) =>
      event.eventType === "DamageApplied" && event.sourceUnitId === "ally:meru"
        ? [[String(event.payload.effectActionDefinitionId), String(event.payload.targetUnitId)]]
        : [],
    );
    expect(new Set(followUps.map((entry) => entry.join(" → ")))).toEqual(
      new Set(["ACT_MERU_SIRIUS_PS1_DAMAGE_BOOSTED → enemy:holder"]),
    );
  });

  it("IT-CAT-ATTRACT-014 [R-TGT-14, R-SKL-05]: チャージの開始では減らず、解放の本確定で1回分を減らす", () => {
    const board = productionBoard(snapshot, "UNIT_MIRIAM_MAGE", { allies: [], enemies: attracted });
    const { startEvents, releaseEvents, units } = chargeAndRelease({
      battleId: "B_ATTRACTION_CHARGE",
      units: board.units,
      definitions: board.definitions,
      attackerUnitId: SUBJECT,
      chargeSkill: board.definitions.skillDefinitions.get(
        createSkillDefinitionId("SKL_MIRIAM_MAGE_AS2"),
      )!,
      random: new Array<number>(64).fill(0.5),
    });
    expect(consumptionsIn(startEvents)).toEqual([]);
    expect(consumptionsIn(releaseEvents)).toEqual([["enemy:holder", 2, 1]]);
    expect(attractionOf(units, "enemy:holder")).toBe(1);
  });

  it("IT-CAT-ATTRACT-015 [R-TGT-14, R-SKL-01]: 遅れて評価する指定も同じ1回で引き付け、最初の指定なら評価した時点で減らす", () => {
    const enemy = { kind: "SELECT", side: "ENEMY", count: 1, order: ["DEFAULT"] };
    const weaken = (targetBindingId: string) => ({
      kind: "ACTION",
      target: { kind: "BINDING", targetBindingId },
      actions: [{ effectActionDefinitionId: "ACT_TEST_ATTRACTION_GUARD" }],
    });
    const late = {
      targetBindingId: "TGT_LATE",
      selector: enemy,
      evaluation: "ON_FIRST_REFERENCE",
    };
    const skillWith = (id: string, isLateOnly: boolean) =>
      createSkillDefinition({
        skillDefinitionId: id,
        skillType: "AS",
        cost: { resource: "AP", amount: 1 },
        resolution: {
          kind: "IMMEDIATE",
          targetBindings: isLateOnly
            ? [late]
            : [{ targetBindingId: "TGT_FIRST", selector: enemy }, late],
          steps: [...(isLateOnly ? [] : [weaken("TGT_FIRST")]), weaken("TGT_LATE")],
        },
        cooldown: { unit: "ACTION", count: 0 },
        traits: {},
        metadata: { displayName: id, tags: [] },
      });
    const both = skillWith("SKL_TEST_BOTH", false);
    const lateOnly = skillWith("SKL_TEST_LATE", true);
    for (const skill of [both, lateOnly]) {
      const stage = new Stage("UNIT_ANIS_SWEETDEVIL", attracted, { skills: [skill] });
      const { selected, consumed } = stage.use(SUBJECT, skill.skillDefinitionId);
      expect(new Set(selected.flat(2))).toEqual(new Set(["enemy:holder"]));
      expect(consumed).toEqual([["enemy:holder", 2, 1]]);
    }
  });
});

/**
 * R-TGT-14: 所持者から見て「敵が自分の味方を対象にするスキル」に付く、相手陣営への効果は引き付け
 * ない。宣言が無ければ引き付けてしまうため、自陣営を先に対象にするスキルとかばうスキルへの
 * 付け漏れをCatalog全体で検出する。
 */
describe("R-TGT-14 誘引: 引き付けられないスキルの宣言", () => {
  /** 自陣営を先に対象にするが、引き付けられるスキル。 */
  const ATTRACTABLE = new Set([
    // 敵味方を抽選で選び分けており、敵への効果が付随ではない。
    "SKL_ANIS_SWEETDEVIL_EX",
    "SKL_ANIS_SWEETDEVIL_TEX_EX",
    // 最も遠い敵を選ぶことが主な内容になっている。
    "SKL_INIA_CRYSKA_PS3",
  ]);

  /**
   * 演習版だけ味方への効果・かばうが無く、自身と契機の相手だけを対象にするスキル。通常版と
   * 同じスキルなので、扱いを通常版へそろえる。
   */
  const SAME_AS_PLAYABLE = ["SKL_EVIE_ORGANIZER_TEX_PS1", "SKL_OLGA_ONSEN_TEX_PS1"];

  type Own = "OWN" | "OPPONENT" | "SELF";

  function sidesOf(skill: SkillDefinition): readonly Own[] {
    const sequence =
      skill.resolution.kind === "IMMEDIATE" ? skill.resolution : skill.resolution.chargeRelease;
    const bySelector = new Map(
      sequence.targetBindings.map(({ targetBindingId, selector }) => [targetBindingId, selector]),
    );
    const [trigger] = skill.triggers;
    const ofTrigger = (side: string | undefined): Own =>
      side === "SELF" ? "SELF" : side === "ALLY" || side === "OTHER_ALLY" ? "OWN" : "OPPONENT";
    const ofReference = (reference: TargetReference): Own => {
      switch (reference.kind) {
        case "SELF":
          return "SELF";
        case "TRIGGER_SOURCE":
          return ofTrigger(trigger?.sourceSelector);
        case "BINDING": {
          const selector = bySelector.get(reference.targetBindingId!)!;
          if (selector.side !== undefined) {
            return selector.side === "ALLY" ? "OWN" : "OPPONENT";
          }
          return selector.base === undefined ? "OPPONENT" : ofReference(selector.base);
        }
        case "TRIGGER_PRIMARY_TARGET":
          return "OPPONENT";
        default:
          return ofTrigger(trigger?.targetSelector);
      }
    };
    return sequence.steps.flatMap(collectStepTargets).map(ofReference);
  }

  it("IT-CAT-ATTRACT-012 [R-TGT-14]: 自陣営を先に対象にして相手陣営にも効果が及ぶスキルと、かばうスキルは、すべて宣言を持つ", () => {
    const unitIds = (
      JSON.parse(readFileSync(`${PRODUCTION_CATALOG_DIR}/units.json`, "utf8")) as {
        readonly unitDefinitionId: string;
      }[]
    ).map(({ unitDefinitionId }) => unitDefinitionId);
    const { skills, effectActions } = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, unitIds);
    const expected: string[] = [...SAME_AS_PLAYABLE];
    const declared: string[] = [];
    for (const skill of skills.values()) {
      const sequence =
        skill.resolution.kind === "IMMEDIATE" ? skill.resolution : skill.resolution.chargeRelease;
      const sides = sidesOf(skill).filter((side) => side !== "SELF");
      const covers = collectEffectActionReferences(sequence.steps).some(
        ({ effectActionDefinitionId }) =>
          effectActions.get(effectActionDefinitionId)?.kind === "APPLY_TARGET_REDIRECT",
      );
      const isIncidental = sides[0] === "OWN" && sides.includes("OPPONENT");
      if ((covers || isIncidental) && !ATTRACTABLE.has(skill.skillDefinitionId)) {
        expected.push(skill.skillDefinitionId);
      }
      if (sequence.ignoresAttraction === true) {
        declared.push(skill.skillDefinitionId);
      }
    }
    expect(declared.sort()).toEqual(expected.sort());
    expect(declared).toHaveLength(25);
  });
});
