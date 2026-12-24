import { describe, expect, it } from "vitest";
import { applyHealAction } from "./heal-application-service.js";
import { EventRecorder } from "../events/event-recorder.js";
import type { BattleDomainEvent } from "../events/domain-event.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { FormationPosition } from "../model/formation-input.js";
import { toGlobalCoordinate } from "../model/global-coordinate.js";
import { createBattleId, createBattleUnitId, type BattleUnitId } from "../../shared/ids.js";
import { DomainValidationError } from "../../shared/errors.js";
import type { Side } from "../../shared/side.js";
import {
  createEffectActionDefinitionId,
  createSkillDefinitionId,
  createUnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { ConditionDefinitionInput } from "../../catalog/definitions/condition-definition.js";
import { createEffectActionDefinition } from "../../catalog/definitions/effect-action-definition-factory.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { EffectSequenceInput } from "../../catalog/definitions/effect-sequence.js";
import { createMemoryDefinition } from "../../catalog/definitions/memory-definition.js";
import { createSkillDefinition } from "../../catalog/definitions/skill-definition.js";
import {
  contextOf,
  definitionsOf,
  recordTurnStarted,
  unit as buildUnit,
  unitDefinitionOf,
} from "../../../testing/fixtures/passive-activation-runtime.js";
import { PassiveActivationRuntime } from "../../../testing/fixtures/indexed-resolution.js";

/**
 * 回復リンクの転送（`HealingTransferred`）を契機とするPS・メモリーが、転送元を条件・対象・範囲の
 * 基準・計算式から参照する結合テスト。取り違えを検出できるよう、回復者A・リンク保持者B
 * （転送元）・転送先C・PS所有者D・リンクの付与者Eをすべて別のユニットにする。
 */
const A = createBattleUnitId("A_HEALER");
const B = createBattleUnitId("B_HOLDER");
const C = createBattleUnitId("C_DESTINATION");
const D = createBattleUnitId("D_OWNER");
const E = createBattleUnitId("E_GRANTER");
const NEAR_B = createBattleUnitId("N_NEAR_HOLDER");

const TRANSFER_FROM = { kind: "TRIGGER_UNIT", role: "TRANSFER_FROM" } as const;
const OWNER_DEFINITION = createUnitDefinitionId("UNIT_D_OWNER");
const PLAIN_DEFINITION = createUnitDefinitionId("UNIT_PLAIN");
const REACTION = createSkillDefinitionId("SKL_REACTION");
const PERMANENT = { dispellable: true, linkedEffectGroupId: null } as const;
const TENTH_OF_HOLDER = { kind: "MAX_HP_RATIO", source: TRANSFER_FROM, ratio: 0.1 } as const;

function effectAction(id: string, kind: string, payload: object): EffectActionDefinition {
  return createEffectActionDefinition(
    { effectActionDefinitionId: id, kind, payload } as never,
    "effectAction",
  );
}

const MARK = effectAction("ACT_MARK", "APPLY_MARKER", {
  markerId: "MARKER_REACTED",
  stack: { policy: "ADD", max: null },
  duration: { ...PERMANENT, dispellable: false },
});

function place(battleUnit: BattleUnit, position: FormationPosition): BattleUnit {
  return {
    ...battleUnit,
    position,
    globalCoordinate: toGlobalCoordinate(battleUnit.side, position),
  };
}

function appliedEffect(
  id: string,
  holder: BattleUnitId,
  grantedBy: BattleUnitId | undefined,
  overrides: Partial<AppliedEffect> = {},
): AppliedEffect {
  const definitionId = createEffectActionDefinitionId(`ACT_${id}`);
  return {
    effectInstanceId: `B_TRANSFER:effect:${id}` as AppliedEffect["effectInstanceId"],
    effectActionDefinitionId: definitionId,
    kindKey: effectKindKeyFromDefinitionId(definitionId),
    duplicate: true,
    ...(grantedBy === undefined ? {} : { sourceUnitId: grantedBy }),
    targetUnitId: holder,
    magnitude: 1,
    categories: ["BUFF"],
    duration: { definition: PERMANENT },
    appliedTurnNumber: 1,
    ...overrides,
  };
}

const linkTo = (holder: BattleUnitId, destination: BattleUnitId, rate = 1): AppliedEffect =>
  appliedEffect(`LINK_${destination}`, holder, E, {
    healingLink: { transferToUnitId: destination, transferRate: rate },
  });

interface Reaction {
  readonly condition?: ConditionDefinitionInput;
  readonly sequence?: Partial<EffectSequenceInput>;
  readonly effects?: readonly EffectActionDefinition[];
}

const act = (id: string, target: object): EffectSequenceInput["steps"][number] =>
  ({ kind: "ACTION", target, actions: [{ effectActionDefinitionId: id }] }) as never;

const markTargetsOf = (selector: object): Partial<EffectSequenceInput> =>
  ({
    targetBindings: [{ targetBindingId: "TGT_MAIN", selector }],
    steps: [act("ACT_MARK", { kind: "BINDING", targetBindingId: "TGT_MAIN" })],
  }) as never;

/** 戦場。BとE・N（Bの隣）は敵、CとDは味方。Aは敵だが、回復対象（リンク保持者）は`holder`で替えられる。 */
function board(options: { readonly holder?: BattleUnitId } = {}): readonly BattleUnit[] {
  const member = (id: BattleUnitId, side: Side, position: FormationPosition, maximumHp: number) =>
    place(
      buildUnit(id, side, {
        unitDefinitionId: id === D ? OWNER_DEFINITION : PLAIN_DEFINITION,
        maximumHp,
        currentHp: maximumHp / 2,
        currentPp: 3,
        maximumExtraGauge: 100_000,
        currentExtraGauge: 0,
      }),
      position,
    );
  const holder = options.holder ?? B;
  return [
    member(A, "ENEMY", { row: "BACK", column: "RIGHT" }, 2_000),
    member(B, "ENEMY", { row: "FRONT", column: "LEFT" }, 10_000),
    member(NEAR_B, "ENEMY", { row: "FRONT", column: "CENTER" }, 3_000),
    member(E, "ENEMY", { row: "FRONT", column: "RIGHT" }, 4_000),
    member(C, "ALLY", { row: "FRONT", column: "LEFT" }, 6_000),
    member(D, "ALLY", { row: "BACK", column: "RIGHT" }, 5_000),
  ].map((entry) =>
    entry.battleUnitId === holder ? { ...entry, appliedEffects: [linkTo(holder, C)] } : entry,
  );
}

const edit = (
  units: readonly BattleUnit[],
  id: BattleUnitId,
  changes: (unit: BattleUnit) => Partial<BattleUnit>,
): readonly BattleUnit[] =>
  units.map((entry) => (entry.battleUnitId === id ? { ...entry, ...changes(entry) } : entry));

const defeat = (units: readonly BattleUnit[], id: BattleUnitId) =>
  edit(units, id, () => ({ currentHp: 0 }));

const HEAL_TEN = effectAction("ACT_ORIGINAL_HEAL", "HEAL", {
  formula: { kind: "CONSTANT", value: 10 },
  overheal: "DISCARD",
  distribution: "NONE",
});

/** `healer`が`target`を回復し、記録した`HealingTransferred`を反応の持ち主へ通知する。 */
function transfer(
  reaction: Reaction,
  options: {
    readonly units?: readonly BattleUnit[];
    readonly holder?: BattleUnitId;
    readonly by?: "PS" | "ALLY_MEMORY" | "ENEMY_MEMORY";
    /** 検出から発動直前までの間に起きた盤面の変化。 */
    readonly beforeActivation?: (units: readonly BattleUnit[]) => readonly BattleUnit[];
    readonly tamper?: (event: BattleDomainEvent) => BattleDomainEvent;
  } = {},
) {
  const { holder = B, by = "PS" } = options;
  const trigger = {
    eventType: "HealingTransferred",
    category: "FACT",
    sourceSelector: "ANY",
    targetSelector: "ANY",
    condition: reaction.condition ?? { kind: "TRUE" },
  };
  const sequence = { steps: [act("ACT_MARK", { kind: "TRIGGER_TARGET" })], ...reaction.sequence };
  const skill = createSkillDefinition({
    skillDefinitionId: REACTION,
    skillType: "PS",
    cost: { resource: "PP", amount: 1 },
    triggers: [trigger],
    resolution: { kind: "IMMEDIATE", ...sequence },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {},
    metadata: { displayName: "REACTION" },
  });
  const memories =
    by === "PS"
      ? []
      : [
          createMemoryDefinition({
            memoryDefinitionId: "MEM_REACTION",
            triggeredEffects: [{ trigger, effectSequence: sequence }],
            metadata: { displayName: "REACTION" },
          }),
        ];
  const effectActions = new Map(
    [MARK, ...(reaction.effects ?? [])].map(
      (action) => [action.effectActionDefinitionId, action] as const,
    ),
  );
  const recorder = new EventRecorder(createBattleId("B_TRANSFER"));
  const root = recordTurnStarted(recorder);
  let units = options.units ?? board({ holder });
  const runtime = new PassiveActivationRuntime(
    contextOf(
      recorder,
      {
        ...definitionsOf(
          new Map([
            [OWNER_DEFINITION, unitDefinitionOf(OWNER_DEFINITION, by === "PS" ? [REACTION] : [])],
            [PLAIN_DEFINITION, unitDefinitionOf(PLAIN_DEFINITION, [])],
          ]),
          new Map([[REACTION, skill]]),
          effectActions,
        ),
        memoriesBySide: {
          ALLY: by === "ALLY_MEMORY" ? memories : [],
          ENEMY: by === "ENEMY_MEMORY" ? memories : [],
        },
      },
      root,
    ),
    units,
  );
  const healer = units.find(({ battleUnitId }) => battleUnitId === A)!;
  units = applyHealAction(
    [
      {
        targetUnitId: holder,
        effectActionDefinitionId: HEAL_TEN.effectActionDefinitionId,
        hitIndex: 0,
      },
    ],
    healer,
    HEAL_TEN as Extract<EffectActionDefinition, { kind: "HEAL" }>,
    units,
    {
      recorder,
      turnNumber: 1,
      cycleNumber: 1,
      resolutionScopeId: root.resolutionScopeId,
      rootEventId: root.eventId,
      parentEventId: root.eventId,
      sourceUnitId: A,
      effectActions,
    },
  ).units;
  const recorded = recorder
    .getEvents()
    .find(({ eventType }) => eventType === "HealingTransferred")!;
  const event = options.tamper?.(recorded) ?? recorded;
  runtime.beginEffectProcessingPhase();
  units = runtime.onFactEvent(event, units).units;
  units = options.beforeActivation?.(units) ?? units;
  const before = units;
  units = runtime.drainEffectProcessingPhase(event.eventId, units).units;
  const find = (from: readonly BattleUnit[], id: BattleUnitId) =>
    from.find(({ battleUnitId }) => battleUnitId === id)!;
  const events = recorder.getEvents();
  return {
    activated: events.some(
      ({ eventType }) => eventType === "PassiveActivated" || eventType === "MemoryTriggered",
    ),
    marked: units
      .filter(({ markers }) => markers.grants.length > 0)
      .map(({ battleUnitId }) => battleUnitId),
    gainedHp: (id: BattleUnitId) => find(units, id).currentHp - find(before, id).currentHp,
    unit: (id: BattleUnitId) => find(units, id),
    events,
  };
}

const relation = (value: string): ConditionDefinitionInput => ({
  kind: "EVENT_UNIT",
  role: "TRANSFER_FROM",
  relation: value,
});
const RELATIONS = ["SELF", "ALLY", "OTHER_ALLY", "ENEMY"] as const;

describe("回復リンクの転送元を参照するPS・メモリー（R-HEAL-04）", () => {
  it("UT-R-HEAL-04-024 [R-HEAL-04]: 転送元と所有者の関係を、回復者・転送先・リンクの付与者ではなくリンク保持者で判定する", () => {
    const holdingFor = (holder: BattleUnitId) =>
      RELATIONS.filter((value) => transfer({ condition: relation(value) }, { holder }).activated);
    // 所有者Dから見て、Bは敵・Cは他の味方・Dは本人。回復者Aと付与者Eは常に敵。
    expect(holdingFor(B)).toEqual(["ENEMY"]);
    expect(holdingFor(D)).toEqual(["SELF", "ALLY"]);
    const byAlly = board().map((entry) =>
      entry.battleUnitId === NEAR_B
        ? {
            ...place({ ...entry, side: "ALLY" as const }, { row: "FRONT", column: "CENTER" }),
            appliedEffects: [linkTo(NEAR_B, C)],
          }
        : entry,
    );
    expect(
      RELATIONS.filter(
        (value) =>
          transfer({ condition: relation(value) }, { holder: NEAR_B, units: byAlly }).activated,
      ),
    ).toEqual(["ALLY", "OTHER_ALLY"]);
  });

  it("UT-R-HEAL-04-025 [R-HEAL-04, R-MEM-04]: メモリーは、指定した陣営から見た転送元の味方・敵を判定する", () => {
    const heldBy = (by: "ALLY_MEMORY" | "ENEMY_MEMORY") =>
      ["ALLY", "ENEMY"].filter(
        (value) => transfer({ condition: relation(value) }, { by }).activated,
      );
    expect(heldBy("ALLY_MEMORY")).toEqual(["ENEMY"]);
    expect(heldBy("ENEMY_MEMORY")).toEqual(["ALLY"]);
  });

  it("UT-R-HEAL-04-026 [R-HEAL-04]: 転送元を効果の対象にでき、戦闘不能なら回復者・転送先で代替しない", () => {
    for (const sequence of [
      markTargetsOf(TRANSFER_FROM),
      { steps: [act("ACT_MARK", TRANSFER_FROM)] },
    ]) {
      for (const by of ["PS", "ALLY_MEMORY"] as const) {
        expect(transfer({ sequence }, { by }).marked).toEqual([B]);
        expect(
          transfer({ sequence }, { by, beforeActivation: (units) => defeat(units, B) }).marked,
        ).toEqual([]);
      }
    }
  });

  it("UT-R-HEAL-04-027 [R-HEAL-04, R-TGT-04]: 転送元の位置を範囲の基準にでき、戦闘不能でも基準に使うが、本人は対象から除く", () => {
    const adjacent = (includeBase: boolean) =>
      markTargetsOf({
        kind: "BINDING_DERIVED",
        side: "ENEMY",
        base: TRANSFER_FROM,
        area: { kind: "ADJACENT_ORTHOGONAL", includeBase },
        count: "ALL",
        order: ["DEFAULT"],
      });
    const down = { beforeActivation: (units: readonly BattleUnit[]) => defeat(units, B) };
    expect(transfer({ sequence: adjacent(false) }).marked).toEqual([NEAR_B]);
    expect(transfer({ sequence: adjacent(true) }).marked).toEqual([B, NEAR_B]);
    expect(transfer({ sequence: adjacent(false) }, down).marked).toEqual([NEAR_B]);
    expect(transfer({ sequence: adjacent(true) }, down).marked).toEqual([NEAR_B]);
  });

  it("UT-R-HEAL-04-028 [R-HEAL-04, R-NUM-04]: 追加回復の量を転送元の最大HPから計算し、計算だけなら戦闘不能でも使う", () => {
    const reaction: Reaction = {
      sequence: { steps: [act("ACT_EXTRA_HEAL", { kind: "TRIGGER_TARGET" })] },
      effects: [
        effectAction("ACT_EXTRA_HEAL", "HEAL", {
          formula: TENTH_OF_HOLDER,
          overheal: "DISCARD",
          distribution: "NONE",
        }),
      ],
    };
    // Bの最大HP10,000の10%。Cの6,000やAの2,000を基準にすると600・200になる。
    expect(transfer(reaction).gainedHp(C)).toBe(1_000);
    expect(transfer(reaction, { beforeActivation: (units) => defeat(units, B) }).gainedHp(C)).toBe(
      1_000,
    );
  });

  it("UT-R-HEAL-04-029 [R-HEAL-04, R-NUM-04]: ダメージ・命中時の付与・資源の増減・ステータス補正の計算式も、同じ転送元を参照する", () => {
    const attackUp = (id: string) =>
      effectAction(id, "APPLY_STAT_MOD", {
        stat: "ATTACK",
        valueType: "FIXED",
        stacking: { mode: "STACKABLE", max: null },
        formula: TENTH_OF_HOLDER,
        duration: PERMANENT,
      });
    const react = (id: string, target: object, ...effects: readonly EffectActionDefinition[]) =>
      transfer({ sequence: { steps: [act(id, target)] }, effects });
    const SELF = { kind: "SELF" };

    const damage = effectAction("ACT_HIT", "DAMAGE", {
      damageType: "PHYSICAL",
      formula: TENTH_OF_HOLDER,
      hitCount: 1,
      critical: { mode: "PREVENTED" },
      accuracy: { mode: "GUARANTEED" },
      piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
      damageModifiers: [],
      link: { enabled: false },
      hitConfirmedEffects: [{ effectActionDefinitionId: "ACT_ON_HIT" }],
    });
    const attacked = react("ACT_HIT", { kind: "TRIGGER_SOURCE" }, damage, attackUp("ACT_ON_HIT"));
    expect(attacked.gainedHp(A)).toBe(-1_000);
    expect(attacked.unit(A).combatStats.attack).toBe(10 + 1_000);

    const gauge = effectAction("ACT_GAUGE", "MODIFY_RESOURCE", {
      resource: "EX_GAUGE",
      operation: "ADD",
      formula: TENTH_OF_HOLDER,
    });
    // PSの発動そのものがPP消費と同量のEXを得る。
    expect(react("ACT_GAUGE", SELF, gauge).unit(D).currentExtraGauge).toBe(1_000 + 1);
    expect(react("ACT_UP", SELF, attackUp("ACT_UP")).unit(D).combatStats.attack).toBe(10 + 1_000);
  });

  it("UT-R-HEAL-04-030 [R-HEAL-04, R-PS-04]: 転送元の状態・効果の件数・マーカーを検出時と発動直前の両方で確認し、途中で崩れれば発動しない", () => {
    const debuffs = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        appliedEffect(`DEBUFF_${index}`, B, undefined, { categories: ["DEBUFF"] }),
      );
    const withDebuffs = (units: readonly BattleUnit[], count: number) =>
      edit(units, B, () => ({ appliedEffects: [linkTo(B, C), ...debuffs(count)] }));
    const alive: ConditionDefinitionInput = {
      kind: "TARGET_STATE",
      target: TRANSFER_FROM,
      field: "IS_ALIVE",
      op: "EQ",
      value: true,
    };
    const twoDebuffs = {
      kind: "TARGET_EFFECT_COUNT",
      target: TRANSFER_FROM,
      categories: ["DEBUFF"],
      op: "GTE",
      value: 2,
    } as ConditionDefinitionInput;
    const marked: ConditionDefinitionInput = {
      kind: "TARGET_HAS_MARKER",
      target: TRANSFER_FROM,
      markerId: "MARKER_UNHELD",
    };

    for (const by of ["PS", "ALLY_MEMORY"] as const) {
      expect(transfer({ condition: alive }, { by }).activated).toBe(true);
      expect(
        transfer({ condition: alive }, { by, beforeActivation: (units) => defeat(units, B) })
          .activated,
      ).toBe(false);
      const units = withDebuffs(board(), 2);
      expect(transfer({ condition: twoDebuffs }, { by, units }).activated).toBe(true);
      expect(
        transfer(
          { condition: twoDebuffs },
          { by, units, beforeActivation: (current) => withDebuffs(current, 1) },
        ).activated,
      ).toBe(false);
      expect(transfer({ condition: marked }, { by }).activated).toBe(false);
    }
  });

  it("UT-R-HEAL-04-031 [R-HEAL-04, R-PS-04]: 付与者を転送元に絞ると、転送元が付与した効果だけを数え、発動直前にも再判定する", () => {
    const held = (granters: readonly (BattleUnitId | undefined)[]) =>
      edit(board(), C, () => ({
        appliedEffects: granters.map((granter, index) =>
          appliedEffect(`BUFF_${index}`, C, granter),
        ),
      }));
    // B・D・メモリー由来（付与者のユニットなし）のバフを1件ずつ。
    const units = held([B, D, undefined]);
    const countIs = (value: number, grantedBy?: object | string): ConditionDefinitionInput =>
      ({
        kind: "TARGET_EFFECT_COUNT",
        target: { kind: "TRIGGER_TARGET" },
        categories: ["BUFF"],
        op: "EQ",
        value,
        ...(grantedBy === undefined ? {} : { grantedBy }),
      }) as ConditionDefinitionInput;
    expect(transfer({ condition: countIs(1, TRANSFER_FROM) }, { units }).activated).toBe(true);
    expect(transfer({ condition: countIs(1, "SELF") }, { units }).activated).toBe(true);
    expect(transfer({ condition: countIs(3) }, { units }).activated).toBe(true);

    const hasBuffFromHolder = {
      kind: "TARGET_HAS_EFFECT",
      target: { kind: "TRIGGER_TARGET" },
      categories: ["BUFF"],
      grantedBy: TRANSFER_FROM,
    } as ConditionDefinitionInput;
    expect(transfer({ condition: hasBuffFromHolder }, { units }).activated).toBe(true);
    expect(
      transfer({ condition: hasBuffFromHolder }, { units: held([D, undefined, A, E]) }).activated,
    ).toBe(false);
    expect(
      transfer(
        { condition: hasBuffFromHolder },
        {
          units,
          beforeActivation: (current) =>
            edit(current, C, ({ appliedEffects }) => ({
              appliedEffects: appliedEffects.filter(({ sourceUnitId }) => sourceUnitId !== B),
            })),
        },
      ).activated,
    ).toBe(false);
  });

  it("UT-R-HEAL-04-032 [R-HEAL-04, R-PS-01]: 転送元のIDが欠けた記録は、不発や条件の不成立にせず整合性違反として止める", () => {
    const withoutHolder = (event: BattleDomainEvent): BattleDomainEvent => {
      const payload: Record<string, unknown> = { ...event.payload };
      delete payload["fromUnitId"];
      return { ...event, payload } as unknown as BattleDomainEvent;
    };
    for (const reaction of [
      { condition: relation("ENEMY") },
      { sequence: markTargetsOf(TRANSFER_FROM) },
    ]) {
      expect(() => transfer(reaction, { tamper: withoutHolder })).toThrowError(
        DomainValidationError,
      );
    }
  });

  it("UT-R-HEAL-04-033 [R-HEAL-04]: 転送イベントは、自己回復でも転送先が複数でも、発生元を回復者・対象を転送先ごとの1体・親を元の回復とする", () => {
    const bothLinks = (holder: BattleUnitId) =>
      edit(board({ holder }), holder, () => ({
        appliedEffects: [linkTo(holder, C, 0.5), linkTo(holder, D, 0.5)],
      }));
    for (const holder of [A, B]) {
      const { events } = transfer({}, { holder, units: bothLinks(holder) });
      const healApplied = events.find(({ eventType }) => eventType === "HealApplied")!;
      expect(
        events
          .filter((event) => event.eventType === "HealingTransferred")
          .map(({ sourceUnitId, targetUnitIds, parentEventId, payload }) => ({
            sourceUnitId,
            targetUnitIds,
            parentEventId,
            from: payload.fromUnitId,
          })),
      ).toEqual(
        [C, D].map((destination) => ({
          sourceUnitId: A,
          targetUnitIds: [destination],
          parentEventId: healApplied.eventId,
          from: holder,
        })),
      );
    }
  });
});
