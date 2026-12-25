import { createEncounterDefinition } from "../../domain/catalog/definitions/encounter-definition.js";
import { createEffectActionDefinition } from "../../domain/catalog/definitions/effect-action-definition-factory.js";
import {
  createSkillDefinition,
  type SkillDefinition,
} from "../../domain/catalog/definitions/skill-definition.js";
import { CatalogBuilder, type TestBattleCatalog } from "../scenario/catalog-builder.js";
import { damageEffectAction, unitDefinition } from "../scenario/definition-builders.js";
import { REGRANTING_TARGET } from "./regrant-during-removal.js";

/**
 * 解除・付与成功・付与拒否・効果によるリソース変化の公開契約（決定一覧 B177・B181・B182、
 * A3-3①補足）が3モードで共用する戦闘。
 *
 * 敵の1体が、味方の1体へ1度だけスキルを使ってケースの状況を作る。演習の敵は倒されると
 * 復活するため、「マーカーを所持したまま戦闘不能」を3モードで同じ形にするには対象を味方側に
 * 置く必要がある。もう1体の味方は、対象が倒れても戦闘を続けさせるためにいる。
 */
const MARKER_ID = "MARKER_LOG";
const PLAIN_TARGET = "UNIT_LOG_TARGET";
export const EFFECT_LOG_BYSTANDER = "UNIT_LOG_BYSTANDER";

const CONTINUOUS_DAMAGE_KINDS = ["BURN", "POISON", "FIXED"] as const;

const REMOVE_ALL = "ACT_LOG_REMOVE_ALL";
const REMOVE_ONE = "ACT_LOG_REMOVE_ONE";
const GRANT = "ACT_LOG_GRANT";
const IMMUNITY = "ACT_LOG_IMMUNITY";
const LETHAL = "ACT_LOG_LETHAL";

export interface EffectLogCase {
  readonly name: string;
  /** 状況を作るスキルを持つ敵。編成プールの区分ごとに、同じスキルを持つユニットを用意する。 */
  readonly casterId: string;
  readonly exerciseCasterId: string;
  /** 複合戦術演習の固定編成。同じスキルを持つ専用カテゴリの敵1体（ボス）だけが参加する。 */
  readonly encounterId: string;
  readonly targetUnitDefinitionId: string;
  /** スキルが対象へ順に適用する効果。最後の1つが検証対象のイベントを記録する。 */
  readonly actions: readonly string[];
  readonly type:
    | "EFFECT_APPLIED"
    | "EFFECT_APPLICATION_REJECTED"
    | "EFFECT_ACTION_COMPLETED"
    | "RESOURCE_CHANGED";
  /** 検証対象のイベントの`details`が必ず持つ値。 */
  readonly expected: Readonly<Record<string, unknown>>;
}

function effectLogCase(
  id: string,
  entry: Omit<
    EffectLogCase,
    "casterId" | "exerciseCasterId" | "encounterId" | "targetUnitDefinitionId"
  > & {
    readonly targetUnitDefinitionId?: string;
  },
): EffectLogCase {
  return {
    targetUnitDefinitionId: PLAIN_TARGET,
    ...entry,
    casterId: `UNIT_LOG_${id}`,
    exerciseCasterId: `UNIT_LOG_${id}_TEX`,
    encounterId: `ENC_LOG_${id}`,
  };
}

/** 炎上・毒・固定継続ダメージの付与成功と、免疫による拒否の6例。 */
export const CONTINUOUS_DAMAGE_LOG_CASES: readonly EffectLogCase[] =
  CONTINUOUS_DAMAGE_KINDS.flatMap((kind) => {
    const expected = {
      effectKind: "APPLY_CONTINUOUS_DAMAGE",
      // 炎上・毒は状態異常でもある。固定継続ダメージは弱体だけ（R-STS-01）。
      categories: kind === "FIXED" ? ["DEBUFF"] : ["DEBUFF", "STATUS"],
      continuousDamageKind: kind,
    };
    return [
      effectLogCase(`${kind}_APPLIED`, {
        name: `${kind} applied`,
        type: "EFFECT_APPLIED",
        actions: [`ACT_LOG_${kind}`],
        expected,
      }),
      effectLogCase(`${kind}_REJECTED`, {
        name: `${kind} rejected`,
        type: "EFFECT_APPLICATION_REJECTED",
        actions: [IMMUNITY, `ACT_LOG_${kind}`],
        expected,
      }),
    ];
  });

function removalCase(
  id: string,
  name: string,
  actions: readonly string[],
  [resultKind, before, after, removedStackCount]: readonly [string, number, number, number],
  targetUnitDefinitionId = PLAIN_TARGET,
): EffectLogCase {
  return effectLogCase(id, {
    name,
    type: "EFFECT_ACTION_COMPLETED",
    actions,
    targetUnitDefinitionId,
    expected: {
      effectActionKind: "REMOVE_MARKER",
      resultKind,
      markerId: MARKER_ID,
      totalStackBefore: before,
      totalStackAfter: after,
      stackDelta: after - before,
      removedStackCount,
    },
  });
}

/**
 * 通常解除・解除中の別PSによる再付与・未所持・所持したままの戦闘不能の4例。再付与のケースは
 * `withRegrantDuringRemoval`で解除処理を包んだ戦闘でだけ成立する。
 */
export const MARKER_REMOVAL_LOG_CASES: readonly EffectLogCase[] = [
  removalCase("REMOVED", "marker removed", [GRANT, GRANT, REMOVE_ALL], ["APPLIED", 2, 0, 2]),
  removalCase(
    "REGRANTED",
    "marker granted again during the removal",
    [GRANT, GRANT, REMOVE_ONE],
    ["APPLIED", 2, 2, 1],
    REGRANTING_TARGET,
  ),
  removalCase("NOT_HELD", "marker not held", [REMOVE_ALL], ["SKIPPED", 0, 0, 0]),
  removalCase(
    "DEFEATED",
    "defeated target still holding the marker",
    [GRANT, GRANT, LETHAL, REMOVE_ALL],
    ["SKIPPED", 2, 2, 0],
  ),
];

const EX_UP = "ACT_LOG_EX_UP";
const MAX_PP_ZERO = "ACT_LOG_MAX_PP_ZERO";
const MAX_AP_UP = "ACT_LOG_MAX_AP_UP";
const MAX_HP_UP = "ACT_LOG_MAX_HP_UP";

/** 効果によるリソース変化の4つの原因。どの戦闘でも、効果による変化は1件だけ起こる。 */
export const RESOURCE_CHANGE_LOG_CASES: readonly EffectLogCase[] = (
  [
    ["DIRECT_MODIFICATION", EX_UP, "EX_GAUGE"],
    ["CAPACITY_CLAMP", MAX_PP_ZERO, "PP"],
    ["CAPACITY_INCREASE", MAX_AP_UP, "AP"],
    ["HP_RATIO_PRESERVATION", MAX_HP_UP, "HP"],
  ] as const
).map(([effectChangeKind, action, resource]) =>
  effectLogCase(effectChangeKind, {
    name: effectChangeKind,
    type: "RESOURCE_CHANGED",
    actions: [action],
    expected: { reason: "EFFECT_ACTION", effectChangeKind, resource },
  }),
);

function casterSkill(id: string, actions: readonly string[]): SkillDefinition {
  return createSkillDefinition({
    skillDefinitionId: id,
    skillType: "AS",
    cost: { resource: "AP", amount: 1 },
    resolution: {
      kind: "IMMEDIATE",
      targetBindings: [
        {
          targetBindingId: "TGT_1",
          selector: { kind: "SELECT", side: "ENEMY", count: 1, order: ["DEFAULT"] },
        },
      ],
      steps: actions.map((effectActionDefinitionId) => ({
        kind: "ACTION",
        target: { kind: "BINDING", targetBindingId: "TGT_1" },
        actions: [{ effectActionDefinitionId }],
      })),
    },
    // 検証対象のイベントを1戦闘に1件へ絞るため、再使用させない。
    cooldown: { unit: "TURN", count: 99 },
    traits: {},
    metadata: { displayName: id },
  });
}

/** 全ケースの敵・味方・スキル・効果を持つCatalog。 */
export function effectLogBattleCatalog(): TestBattleCatalog {
  const duration = { dispellable: true };
  const builder = new CatalogBuilder()
    .withUnit(
      unitDefinition(PLAIN_TARGET),
      unitDefinition(EFFECT_LOG_BYSTANDER),
      unitDefinition(REGRANTING_TARGET),
    )
    .withEffectAction(
      damageEffectAction(LETHAL, 1000, "PREVENTED"),
      ...[
        {
          effectActionDefinitionId: GRANT,
          kind: "APPLY_MARKER",
          payload: { markerId: MARKER_ID, stack: { policy: "ADD", max: null }, duration },
        },
        {
          effectActionDefinitionId: REMOVE_ALL,
          kind: "REMOVE_MARKER",
          payload: { markerId: MARKER_ID },
        },
        {
          effectActionDefinitionId: REMOVE_ONE,
          kind: "REMOVE_MARKER",
          payload: { markerId: MARKER_ID, count: 1 },
        },
        {
          effectActionDefinitionId: IMMUNITY,
          kind: "EFFECT_IMMUNITY",
          payload: { categories: ["DEBUFF"], maxBlocks: null, duration },
        },
        {
          effectActionDefinitionId: EX_UP,
          kind: "MODIFY_RESOURCE",
          payload: {
            resource: "EX_GAUGE",
            operation: "ADD",
            formula: { kind: "CONSTANT", value: 1 },
          },
        },
        {
          effectActionDefinitionId: MAX_PP_ZERO,
          kind: "MODIFY_RESOURCE_CAPACITY",
          payload: {
            resource: "PP",
            operation: "SET",
            formula: { kind: "CONSTANT", value: 0 },
            duration,
          },
        },
        {
          effectActionDefinitionId: MAX_AP_UP,
          kind: "MODIFY_RESOURCE_CAPACITY",
          payload: {
            resource: "AP",
            operation: "ADD",
            formula: { kind: "CONSTANT", value: 1 },
            raiseCurrent: true,
            duration,
          },
        },
        {
          effectActionDefinitionId: MAX_HP_UP,
          kind: "APPLY_STAT_MOD",
          payload: {
            stat: "MAXIMUM_HP",
            valueType: "RATIO",
            formula: { kind: "CONSTANT", value: 0.5 },
            stacking: { mode: "STACKABLE", max: null },
            duration,
          },
        },
        ...CONTINUOUS_DAMAGE_KINDS.map((kind) => ({
          effectActionDefinitionId: `ACT_LOG_${kind}`,
          kind: "APPLY_CONTINUOUS_DAMAGE",
          payload: {
            continuousDamageKind: kind,
            damageType: "PHYSICAL",
            formula:
              kind === "POISON"
                ? { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.1 }
                : {
                    kind: "STAT_RATIO",
                    source: { kind: "SKILL_SOURCE" },
                    stat: "ATTACK",
                    ratio: 0.1,
                  },
            timing: { eventType: "ActionStarted", targetSelector: "EFFECT_OWNER" },
            duration: { ...duration, timeLimit: { unit: "ACTION", count: 2 } },
          },
        })),
      ].map((input) => createEffectActionDefinition(input, input.effectActionDefinitionId)),
    );
  for (const entry of [
    ...CONTINUOUS_DAMAGE_LOG_CASES,
    ...MARKER_REMOVAL_LOG_CASES,
    ...RESOURCE_CHANGE_LOG_CASES,
  ]) {
    const active = casterSkill(`SKL_${entry.casterId}`, entry.actions);
    const caster = {
      activeSkillDefinitionIds: [active.skillDefinitionId],
      // 対象の防御力を上回らないと、致死のケースで対象を倒せない。
      baseStats: { attack: 100 },
    };
    builder.withSkill(active).withUnit(
      unitDefinition(entry.casterId, caster),
      unitDefinition(entry.exerciseCasterId, {
        ...caster,
        category: "EXERCISE_ENEMY",
        exerciseActive: true,
      }),
      unitDefinition(`${entry.casterId}_CEX`, { ...caster, category: "COMBINED_EXERCISE_ENEMY" }),
    );
    builder.withEncounter(
      createEncounterDefinition({
        encounterId: entry.encounterId,
        displayName: entry.name,
        active: true,
        units: [
          {
            unitDefinitionId: `${entry.casterId}_CEX`,
            position: { column: 0, row: "FRONT" },
            boss: true,
          },
        ],
      }),
    );
  }
  return builder.build();
}
