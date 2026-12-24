import { OUTSIDE_ATTACK } from "../../../domain/battle/combat/damage-execution-record.js";
import { describe, expect, it } from "vitest";
import {
  createRuntimeCounterId,
  createSkillDefinitionId,
} from "../../../domain/catalog/definitions/catalog-ids.js";
import { loadProductionSnapshot, unitFrom } from "../../../testing/fixtures/index.js";
import {
  unexecutedEffectActionIds,
  unitEffectActionClosure,
} from "../../../testing/production-unit/definition-closure.js";
import {
  BOARD_COMBAT_STATS,
  PRODUCTION_CATALOG_DIR,
  SUBJECT_ID,
  applyPrecedingActions,
  collectedExecutedActionIds,
  observeSkillUse,
  productionBoard,
  resetExecutedActionIds,
  selectedActiveSkill,
  type BoardOverrides,
  type SkillBehaviourCase,
} from "../../../testing/production-unit/skill-behaviour.js";
import { createHitPoint } from "../../../domain/battle/model/resource-gauge.js";
import { computeCombatStats } from "../../../domain/battle/effects/combat-stat-recalculation-service.js";
import { applyDamageAction } from "../../../domain/battle/combat/damage-application-service.js";
import {
  skillUseCompleted,
  unitDefeated,
} from "../../../testing/production-unit/trigger-events.js";
import type { BattleDomainEvent } from "../../../domain/battle/events/domain-event.js";
import { EventRecorder } from "../../../domain/battle/events/event-recorder.js";
import { resolveSkillUse } from "../../../domain/battle/resolution/action-skill-use-resolver.js";
import { applyStateDelta } from "../../../domain/battle/events/state-delta-reducer.js";
import type { BattleDefinitions } from "../../../domain/battle/model/battle-definitions.js";
import type { BattleUnit } from "../../../domain/battle/model/battle-unit.js";
import {
  createEffectActionDefinitionId,
  createTargetBindingId,
} from "../../../domain/catalog/definitions/catalog-ids.js";
import type { EffectActionDefinition } from "../../../domain/catalog/definitions/effect-action-definition.js";
import type { SkillDefinition } from "../../../domain/catalog/definitions/skill-definition.js";
import type { TargetReference } from "../../../domain/catalog/definitions/references.js";
import type { TargetSelectorDefinition } from "../../../domain/catalog/definitions/target-selector-definition.js";
import { createActionId } from "../../../domain/shared/event-ids.js";
import { createBattleId } from "../../../domain/shared/ids.js";
import {
  definitionsWith,
  effectActionFrom,
  initialSnapshotFor,
  noMissNoCrit,
  skillFrom,
  testBattleUnit,
} from "../../../testing/fixtures/index.js";
import { observeDamageProbe } from "../../../testing/production-unit/damage-probe.js";
import { STAND_IN_UNIT_ID } from "../../../testing/production-unit/skill-behaviour.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";
import { observeHitPointRatioCritical } from "../../../testing/production-unit/hit-point-ratio-critical-probe.js";

/**
 * `UNIT_ELENA_MOODMAKER`（【心色見つめるムードメーカー】エレーナ・パステルコワ）のユニット単位production結合テスト
 * （`12_テスト戦略.md`「ユニット効果軸」）。
 *
 * 単位は**スキル使用1回**。実 `catalog/` の未改変定義を実経路へ通し、下表が
 * 「発動したか」「誰が対象になったか」「どの分岐の腕が選ばれたか」「何が起きたか」
 * を1行ずつ宣言する。`intent` は原文の該当句で、`raw/` がCIに存在しない以上、
 * 転記が正しいかをレビューできる唯一の接点になる。
 *
 * 変化しなかった観測項目はキーごと落ちるため、`toEqual` の完全一致が
 * 「宣言した振る舞いが起きること」と「余計なことを起こさないこと」を同時に固定する。
 */

const UNIT_DEFINITION_ID = "UNIT_ELENA_MOODMAKER";

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [UNIT_DEFINITION_ID]);

const EX_SKILL_ID = "SKL_ELENA_MOODMAKER_EX";
const EX_BONUS_DAMAGE_ID = "ACT_ELENA_MOODMAKER_EX_BONUS_DAMAGE";
const EX_ATK_UP_HIGH_ID = "ACT_ELENA_MOODMAKER_EX_ATK_UP_HIGH";
const EX_ATK_UP_LOW_ID = "ACT_ELENA_MOODMAKER_EX_ATK_UP_LOW";
const EX_DMGUP_HIGH_ID = "ACT_ELENA_MOODMAKER_EX_DMGUP_HIGH";
const EX_DMGUP_LOW_ID = "ACT_ELENA_MOODMAKER_EX_DMGUP_LOW";
const PS2_ATK_UP_ID = "ACT_ELENA_MOODMAKER_PS2_ATK_UP";
/**
 * 追加ダメージの加算を測る担ぎ手のヒット。エレーナ自身のDAMAGEは
 * `MIN(対象の現在HP12.5%, 攻撃力50%)` で上限に張り付き、加算が差分に出ないため、
 * 検証対象（追加ダメージ）ではない担ぎ手側は最小の合成DAMAGEにする。
 */
const BONUS_VEHICLE_DAMAGE_ID = "ACT_TEST_ELENA_BONUS_VEHICLE";
const AS1_SKILL_ID = "SKL_ELENA_MOODMAKER_AS1";
const AS1_HEAL_ID = "ACT_ELENA_MOODMAKER_AS1_HEAL";
const PS1_HEAL_ID = "ACT_ELENA_MOODMAKER_PS1_HEAL";
const AS1_HEALING_LINK_ID = "ACT_ELENA_MOODMAKER_AS1_HEALING_LINK";

/**
 * AS1の回復リンク（R-HEAL-04）を観測するための盤面。AS1自身の発動条件
 * （自身のHP割合が下限ちょうど・HP70%未満の味方が存在・自身以外の味方が生存）を
 * すべて満たす最小構成にする。
 */
const LINK_COMBAT_STATS = { maximumHp: 1000, attack: 100, defense: 0 };
const LINK_LIMITS = { maximumAp: 3, maximumPp: 3, maximumExtraGauge: 100 };

const LINK_TRAITS: SkillDefinition["traits"] = {
  priorityAttack: false,
  simultaneousActivationLimited: false,
  exclusiveActivationGroupId: null,
  accuracy: { guaranteedHit: false },
  piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
};

/**
 * 実production定義の単純な回復`ACT_ELENA_MOODMAKER_PS1_HEAL`（威力65）だけを、指定の
 * 相手へ単体で撃つ合成AS。リンクは「付与後に別の回復が保持者へ届いたとき」にしか観測
 * できないため、転送の検証にはAS1本体とは別の回復経路が要る。AS1の回復はHP消費量に
 * 依存し（消費分×235%）、回復元のHPまで動かすため、リンクの検証には使わない。
 */
function healSkill(id: string, target: TargetReference): SkillDefinition {
  const selector: TargetSelectorDefinition = {
    kind: "SELECT",
    side: "ENEMY",
    count: 1,
    filters: [],
    order: ["LOWEST_HP_RATIO"],
    includeDefeated: false,
  };
  return {
    skillDefinitionId: createSkillDefinitionId(id),
    skillType: "AS",
    cost: { resource: "AP", amount: 1 },
    activationCondition: { kind: "TRUE" },
    triggers: [],
    counterUpdates: [],
    resolution: {
      kind: "IMMEDIATE",
      targetBindings:
        target.kind === "SELF"
          ? []
          : [{ targetBindingId: createTargetBindingId("TGT_LOWEST_ENEMY"), selector }],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target,
          actions: [{ effectActionDefinitionId: createEffectActionDefinitionId(PS1_HEAL_ID) }],
        },
      ],
    },
    cooldown: { unit: "ACTION", count: 0 },
    traits: LINK_TRAITS,
    metadata: { displayName: id, tags: [] },
  };
}

const LOWEST_ENEMY_HEAL_ID = "SKL_TEST_ELENA_HEAL_LOWEST_ENEMY";
const SELF_HEAL_ID = "SKL_TEST_ELENA_HEAL_SELF";

interface LinkBoard {
  readonly elena: BattleUnit;
  readonly woundedAlly: BattleUnit;
  readonly woundedEnemy: BattleUnit;
  readonly healthyEnemy: BattleUnit;
  readonly units: readonly BattleUnit[];
  readonly definitions: BattleDefinitions;
}

function linkBoard(): LinkBoard {
  const member = (
    battleUnitId: string,
    unitDefinitionId: string,
    side: "ALLY" | "ENEMY",
    column: "LEFT" | "CENTER" | "RIGHT",
    row: "FRONT" | "BACK",
    currentHp: number,
    extra: Partial<BattleUnit> = {},
  ): BattleUnit =>
    testBattleUnit({
      battleUnitId,
      unitDefinitionId,
      side,
      position: { column, row },
      combatStats: LINK_COMBAT_STATS,
      limits: LINK_LIMITS,
      overrides: { currentHp, ...extra },
    });

  // Elena 400/1000（HP割合40% = 発動条件の下限ちょうど）、味方 100/1000（70%未満）、
  // 敵 300/1000 と 900/1000（最もHP割合の低い敵は前者）。
  const elena = member("ally:elena", UNIT_DEFINITION_ID, "ALLY", "CENTER", "BACK", 400, {
    currentAp: LINK_LIMITS.maximumAp,
  });
  const woundedAlly = member("ally:peer", STAND_IN_UNIT_ID, "ALLY", "LEFT", "FRONT", 100);
  const woundedEnemy = member("enemy:wounded", STAND_IN_UNIT_ID, "ENEMY", "LEFT", "FRONT", 300);
  const healthyEnemy = member("enemy:healthy", STAND_IN_UNIT_ID, "ENEMY", "RIGHT", "FRONT", 900);
  return {
    elena,
    woundedAlly,
    woundedEnemy,
    healthyEnemy,
    units: [elena, woundedAlly, woundedEnemy, healthyEnemy],
    definitions: definitionsWith(snapshot, {
      units: [STAND_IN_UNIT_ID],
      skills: [
        healSkill(LOWEST_ENEMY_HEAL_ID, {
          kind: "BINDING",
          targetBindingId: createTargetBindingId("TGT_LOWEST_ENEMY"),
        }),
        healSkill(SELF_HEAL_ID, { kind: "SELF" }),
      ],
    }),
  };
}

function unitOf(units: readonly BattleUnit[], battleUnitId: string): BattleUnit {
  const found = units.find((unit) => unit.battleUnitId === battleUnitId);
  if (found === undefined) {
    throw new Error(`unit "${battleUnitId}" is not on the board`);
  }
  return found;
}

/** 盤面へ1件のスキルを解決する。同じrecorderを使い回して因果の連続性を保つ。 */
function useSkill(
  board: LinkBoard,
  recorder: EventRecorder,
  actor: BattleUnit,
  skill: SkillDefinition,
  units: readonly BattleUnit[],
  actionIndex: number,
): ReturnType<typeof resolveSkillUse> {
  return resolveSkillUse(
    actor,
    skill,
    "AS",
    "AS",
    units,
    board.definitions,
    new SequenceRandomSource([]),
    recorder,
    1,
    0,
    createActionId(`B_ELENA:action:${actionIndex}`),
    recorder.nextResolutionScopeId(),
  );
}

/** 攻撃力が最も高い味方を一意にする盤面（EXの2つのbindingの解決先を分ける）。 */
const BONUS_BOARD: BoardOverrides = {
  subject: { position: { column: "CENTER", row: "BACK" } },
  allies: [
    {
      id: "ally:front",
      position: { column: "LEFT", row: "FRONT" },
      state: { combatStats: { ...BOARD_COMBAT_STATS, attack: 2000 } },
    },
    { id: "ally:back", position: { column: "CENTER", row: "BACK" } },
  ],
};

/** (SKL_ID, 原文の該当句, 前提盤面, 期待する振る舞い)。 */
const BEHAVIOURS: readonly SkillBehaviourCase[] = [
  {
    skillDefinitionId: "SKL_ELENA_MOODMAKER_AS1",
    intent:
      "自身の現在HPの10%を消費し、最もHPの低い味方を回復。最もHP割合の低い敵と自身へ回復リンクを付与する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_ELENA_MOODMAKER_AS1" },
    board: {
      subject: { position: { column: "CENTER", row: "BACK" }, state: { currentHp: 5000 } },
      allies: [
        {
          id: "ally:front",
          position: { column: "LEFT", row: "FRONT" },
          state: { currentHp: 1000 },
        },
        { id: "ally:back", position: { column: "CENTER", row: "BACK" } },
      ],
      enemies: [
        {
          id: "enemy:front",
          position: { column: "CENTER", row: "FRONT" },
          state: { currentHp: 3000 },
        },
        { id: "enemy:left", position: { column: "LEFT", row: "FRONT" } },
        { id: "enemy:back", position: { column: "CENTER", row: "BACK" } },
      ],
    },
    expected: {
      // 先に現在HP5000の10%＝500を消費し、消費分×235%＝1175を最低HPの味方へ回復する。
      actions: [
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_AS1_HP_COST",
          targets: ["ally:subject"],
        },
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_AS1_HEAL",
          targets: ["ally:front"],
        },
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_AS1_HEALING_LINK",
          targets: ["enemy:front"],
        },
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_AS1_HEALING_LINK",
          targets: ["ally:subject"],
        },
      ],
      hpDeltas: {
        "ally:subject": -500,
        "ally:front": 1175,
      },
      effectsApplied: [
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_AS1_HEALING_LINK",
          magnitude: 1,
          timeLimit: {
            unit: "ACTION",
            count: 1,
            owner: "EFFECT_SOURCE",
          },
        },
        {
          unitId: "enemy:front",
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_AS1_HEALING_LINK",
          magnitude: 1,
          timeLimit: {
            unit: "ACTION",
            count: 1,
            owner: "EFFECT_SOURCE",
          },
        },
      ],
      resources: [
        {
          unitId: "ally:subject",
          resource: "AP",
          delta: -1,
        },
        {
          unitId: "ally:subject",
          resource: "EX_GAUGE",
          delta: 1,
        },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_MOODMAKER_AS1",
    intent:
      "(境界): 自身が最もHP割合の低い味方なら、先に消費してから消費分×235%で自身を回復する — HP5000→4500→5675",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_ELENA_MOODMAKER_AS1" },
    board: {
      subject: { position: { column: "CENTER", row: "BACK" }, state: { currentHp: 5000 } },
      allies: [
        {
          id: "ally:front",
          position: { column: "LEFT", row: "FRONT" },
          state: { currentHp: 6500 },
        },
        { id: "ally:back", position: { column: "CENTER", row: "BACK" } },
      ],
      enemies: [
        {
          id: "enemy:front",
          position: { column: "CENTER", row: "FRONT" },
          state: { currentHp: 3000 },
        },
        { id: "enemy:left", position: { column: "LEFT", row: "FRONT" } },
        { id: "enemy:back", position: { column: "CENTER", row: "BACK" } },
      ],
    },
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_AS1_HP_COST",
          targets: ["ally:subject"],
        },
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_AS1_HEAL",
          targets: ["ally:subject"],
        },
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_AS1_HEALING_LINK",
          targets: ["enemy:front"],
        },
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_AS1_HEALING_LINK",
          targets: ["ally:subject"],
        },
      ],
      hpDeltas: {
        "ally:subject": 675,
      },
      effectsApplied: [
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_AS1_HEALING_LINK",
          magnitude: 1,
          timeLimit: { unit: "ACTION", count: 1, owner: "EFFECT_SOURCE" },
        },
        {
          unitId: "enemy:front",
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_AS1_HEALING_LINK",
          magnitude: 1,
          timeLimit: { unit: "ACTION", count: 1, owner: "EFFECT_SOURCE" },
        },
      ],
      resources: [
        { unitId: "ally:subject", resource: "AP", delta: -1 },
        { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_MOODMAKER_AS1",
    intent:
      "(境界): 消費量は現在HPの10%を整数へ切り捨ててから減らす — HP5001なら500消費・1175回復（R-NUM-02）",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_ELENA_MOODMAKER_AS1" },
    board: {
      subject: { position: { column: "CENTER", row: "BACK" }, state: { currentHp: 5001 } },
      allies: [
        {
          id: "ally:front",
          position: { column: "LEFT", row: "FRONT" },
          state: { currentHp: 1000 },
        },
        { id: "ally:back", position: { column: "CENTER", row: "BACK" } },
      ],
      enemies: [
        {
          id: "enemy:front",
          position: { column: "CENTER", row: "FRONT" },
          state: { currentHp: 3000 },
        },
        { id: "enemy:left", position: { column: "LEFT", row: "FRONT" } },
        { id: "enemy:back", position: { column: "CENTER", row: "BACK" } },
      ],
    },
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_AS1_HP_COST",
          targets: ["ally:subject"],
        },
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_AS1_HEAL",
          targets: ["ally:front"],
        },
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_AS1_HEALING_LINK",
          targets: ["enemy:front"],
        },
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_AS1_HEALING_LINK",
          targets: ["ally:subject"],
        },
      ],
      hpDeltas: {
        "ally:subject": -500,
        "ally:front": 1175,
      },
      effectsApplied: [
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_AS1_HEALING_LINK",
          magnitude: 1,
          timeLimit: { unit: "ACTION", count: 1, owner: "EFFECT_SOURCE" },
        },
        {
          unitId: "enemy:front",
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_AS1_HEALING_LINK",
          magnitude: 1,
          timeLimit: { unit: "ACTION", count: 1, owner: "EFFECT_SOURCE" },
        },
      ],
      resources: [
        { unitId: "ally:subject", resource: "AP", delta: -1 },
        { unitId: "ally:subject", resource: "EX_GAUGE", delta: 1 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_MOODMAKER_AS1",
    intent: "(不成立): 自身のHPが40%未満の場合は発動しない",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_ELENA_MOODMAKER_AS1" },
    board: {
      subject: { position: { column: "CENTER", row: "BACK" }, state: { currentHp: 3000 } },
      allies: [
        {
          id: "ally:front",
          position: { column: "LEFT", row: "FRONT" },
          state: { currentHp: 1000 },
        },
        { id: "ally:back", position: { column: "CENTER", row: "BACK" } },
      ],
    },
    expected: {
      activated: false,
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_MOODMAKER_AS1",
    intent: "(不成立): HPが70%未満の味方がいない場合は発動しない",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_ELENA_MOODMAKER_AS1" },
    board: {
      subject: { position: { column: "CENTER", row: "BACK" }, state: { currentHp: 10000 } },
      allies: [
        {
          id: "ally:front",
          position: { column: "LEFT", row: "FRONT" },
          state: { currentHp: 10000 },
        },
        {
          id: "ally:back",
          position: { column: "CENTER", row: "BACK" },
          state: { currentHp: 10000 },
        },
      ],
    },
    expected: {
      activated: false,
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_MOODMAKER_AS2",
    intent: "敵単体へ対象の現在HP×12.5%のダメージ。ダメージは自身の攻撃力×50%を上限とする",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_ELENA_MOODMAKER_AS2" },
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_AS2_DAMAGE",
          targets: ["enemy:front"],
        },
      ],
      hpDeltas: {
        "enemy:front": -500,
      },
      resources: [
        {
          unitId: "ally:subject",
          resource: "AP",
          delta: -1,
        },
        {
          unitId: "ally:subject",
          resource: "EX_GAUGE",
          delta: 1,
        },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_MOODMAKER_PS1",
    intent: "アクティブスキルを4回使用するたびに発動し、自身のHPを威力65で回復する",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_ELENA_MOODMAKER_PS1",
      trigger: skillUseCompleted({
        actor: "ally:subject",
        targets: ["enemy:front"],
        skillType: "AS",
      }),
      triggeredBy: "ally:subject",
    },
    board: {
      subject: {
        state: {
          skillCounters: {
            [createSkillDefinitionId("SKL_ELENA_MOODMAKER_PS1")]: {
              [createRuntimeCounterId("SKL_ELENA_MOODMAKER_PS1_TRIGGER_COUNT")]: {
                value: 3,
                carry: 0,
              },
            },
          },
        },
      },
    },
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_PS1_HEAL",
          targets: ["ally:subject"],
        },
      ],
      hpDeltas: {
        "ally:subject": 650,
      },
      resources: [
        {
          unitId: "ally:subject",
          resource: "PP",
          delta: -1,
        },
        {
          unitId: "ally:subject",
          resource: "EX_GAUGE",
          delta: 1,
        },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_MOODMAKER_PS1",
    intent: "(不成立): 使用回数が4回に達していなければ発動しない",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_ELENA_MOODMAKER_PS1",
      trigger: skillUseCompleted({
        actor: "ally:subject",
        targets: ["enemy:front"],
        skillType: "AS",
      }),
      triggeredBy: "ally:subject",
    },
    expected: {
      activated: false,
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_MOODMAKER_PS2",
    intent: "他の味方が敵に倒された際に発動し、自身の攻撃力+60%と敵全体へ威力46.8の攻撃",
    use: {
      kind: "PASSIVE",
      skillDefinitionId: "SKL_ELENA_MOODMAKER_PS2",
      trigger: unitDefeated({ unit: "ally:front", defeatedBy: "enemy:front" }),
    },
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_PS2_ATK_UP",
          targets: ["ally:subject"],
        },
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_PS2_DAMAGE",
          targets: ["enemy:front"],
        },
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_PS2_DAMAGE",
          targets: ["enemy:left"],
        },
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_PS2_DAMAGE",
          targets: ["enemy:back"],
        },
      ],
      hpDeltas: {
        "enemy:front": -514,
        "enemy:left": -514,
        "enemy:back": -514,
      },
      resources: [
        {
          unitId: "ally:subject",
          resource: "PP",
          delta: -1,
        },
        {
          unitId: "ally:subject",
          resource: "EX_GAUGE",
          delta: 1,
        },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_MOODMAKER_EX",
    intent:
      "最も攻撃力が高い味方と最も低い味方へ、攻撃力+35%・与ダメージ+10%・攻撃時に攻撃力×15%の追加ダメージを付与する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_ELENA_MOODMAKER_EX" },
    board: {
      subject: { position: { column: "CENTER", row: "BACK" } },
      allies: [
        {
          id: "ally:front",
          position: { column: "LEFT", row: "FRONT" },
          state: { combatStats: { ...BOARD_COMBAT_STATS, attack: 2000 } },
        },
        { id: "ally:back", position: { column: "CENTER", row: "BACK" } },
      ],
    },
    expected: {
      actions: [
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_EX_ATK_UP_HIGH",
          targets: ["ally:front"],
        },
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_EX_DMGUP_HIGH",
          targets: ["ally:front"],
        },
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_EX_BONUS_DAMAGE",
          targets: ["ally:front"],
        },
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_EX_ATK_UP_LOW",
          targets: ["ally:subject"],
        },
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_EX_DMGUP_LOW",
          targets: ["ally:subject"],
        },
        {
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_EX_BONUS_DAMAGE",
          targets: ["ally:subject"],
        },
      ],
      effectsApplied: [
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_EX_ATK_UP_LOW",
          magnitude: 0.35,
          timeLimit: {
            unit: "BATTLE",
            count: 1,
          },
        },
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_EX_DMGUP_LOW",
          magnitude: 0.1,
          timeLimit: {
            unit: "BATTLE",
            count: 1,
          },
        },
        {
          unitId: "ally:subject",
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_EX_BONUS_DAMAGE",
          magnitude: 202.5,
          timeLimit: {
            unit: "BATTLE",
            count: 1,
          },
        },
        {
          unitId: "ally:front",
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_EX_ATK_UP_HIGH",
          magnitude: 0.35,
          timeLimit: {
            unit: "BATTLE",
            count: 1,
          },
        },
        {
          unitId: "ally:front",
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_EX_DMGUP_HIGH",
          magnitude: 0.1,
          timeLimit: {
            unit: "BATTLE",
            count: 1,
          },
        },
        {
          unitId: "ally:front",
          effectActionDefinitionId: "ACT_ELENA_MOODMAKER_EX_BONUS_DAMAGE",
          // R-DMG-06: 加算量は付与時点の**付与者（エレーナ）**の攻撃力×15%。この時点の
          // エレーナは素の1000（自身への攻撃力+35%は後続stepのため）で 150 になる。
          // `ally:subject`（エレーナ自身）の 202.5 は、直前stepの+35%込みの1350×15%。
          magnitude: 150,
          timeLimit: {
            unit: "BATTLE",
            count: 1,
          },
        },
      ],
    },
  },
];

describe("production Catalog UNIT_ELENA_MOODMAKER (【心色見つめるムードメーカー】エレーナ・パステルコワ)", () => {
  it.each(BEHAVIOURS)(
    "IT-UNIT-ELENA-MOODMAKER-001: $skillDefinitionId — $intent",
    ({ use, board, precedingActions, expected }) => {
      expect(
        observeSkillUse({
          snapshot,
          unitDefinitionId: UNIT_DEFINITION_ID,
          use,
          ...(board === undefined ? {} : { board }),
          ...(precedingActions === undefined ? {} : { precedingActions }),
        }),
      ).toEqual(expected);
    },
  );

  it("IT-UNIT-ELENA-MOODMAKER-002: the table covers exactly the Skills the production UnitDefinition declares", () => {
    const unit = unitFrom(snapshot, UNIT_DEFINITION_ID);
    const declared = [
      ...unit.activeSkillDefinitionIds,
      ...unit.passiveSkillDefinitionIds,
      unit.extraSkillDefinitionId,
    ];
    expect([...new Set(BEHAVIOURS.map((entry) => entry.skillDefinitionId))].sort()).toEqual(
      [...declared].sort(),
    );
  });

  it("IT-UNIT-ELENA-MOODMAKER-003: every EffectAction reachable from this unit was actually executed by the table above", () => {
    // 全ID網羅監査（`UT-AUDIT-UNITCOV-001`）は「IDが文字列として書かれているか」しか
    // 見ないため、表に載っているだけで一度も実行されない定義を見逃す。実行された
    // 集合そのものを閉包と突き合わせる。表をこのテスト内で回し直すのは、
    // 収集器がモジュール全域の状態であり、テストファイル間の isolation 設定に
    // 結果を依存させないため。
    resetExecutedActionIds();
    for (const { use, board, precedingActions } of BEHAVIOURS) {
      observeSkillUse({
        snapshot,
        unitDefinitionId: UNIT_DEFINITION_ID,
        use,
        ...(board === undefined ? {} : { board }),
        ...(precedingActions === undefined ? {} : { precedingActions }),
      });
    }
    expect(
      unexecutedEffectActionIds(
        unitEffectActionClosure(snapshot, UNIT_DEFINITION_ID),
        collectedExecutedActionIds(),
      ),
    ).toEqual([]);
  });

  // -004〜-006: 表で表現できない機構 — 回復リンク（R-HEAL-04）は「付与」と
  // 「以後の回復の転送」が別の時点で起こるため、単発のEffectAction観測では
  // 転送そのものが現れない。実スキルの対象選択と、リンク保持後の別経路の回復を通す。

  it("IT-UNIT-ELENA-MOODMAKER-004 [R-HEAL-04] (R-HEAL-04): the real SKL_ELENA_MOODMAKER_AS1 heals the lowest-HP ally and grants ACT_ELENA_MOODMAKER_AS1_HEALING_LINK to both the lowest-HP-ratio enemy and Elena herself, each resolving transferTo: SELF to Elena at grant time", () => {
    const board = linkBoard();
    // Catalog自身に対して、回復リンクが近似なしで表現されていることも確かめる。
    expect(effectActionFrom(snapshot, AS1_HEALING_LINK_ID)).toMatchObject({
      kind: "APPLY_HEALING_LINK",
      payload: {
        transferTo: { kind: "SELF" },
        transferRate: 1,
        duration: { timeLimit: { unit: "ACTION", count: 1, owner: "EFFECT_SOURCE" } },
      },
    });

    const recorder = new EventRecorder(createBattleId("B_ELENA"));
    const result = useSkill(
      board,
      recorder,
      board.elena,
      skillFrom(snapshot, AS1_SKILL_ID),
      board.units,
      1,
    );

    // Elenaの現在HP400の10%＝40を消費し、消費分×235%＝94を最もHPの低い味方へ。
    const healApplied = recorder.getEvents().find((event) => event.eventType === "HealApplied")!;
    expect(healApplied.payload).toMatchObject({
      effectActionDefinitionId: createEffectActionDefinitionId(AS1_HEAL_ID),
      targetUnitId: board.woundedAlly.battleUnitId,
      healAmount: 94,
      transferredAmount: 0,
      appliedAmount: 94,
    });
    expect(unitOf(result.units, board.woundedAlly.battleUnitId).currentHp).toBe(194);
    // 付与時点では転送は起こらない（リンクは以後の回復にだけ作用する）。
    expect(recorder.getEvents().some((event) => event.eventType === "HealingTransferred")).toBe(
      false,
    );

    const linkGrants = recorder
      .getEvents()
      .filter(
        (event): event is Extract<BattleDomainEvent, { eventType: "EffectApplied" }> =>
          event.eventType === "EffectApplied" &&
          event.payload.effectActionDefinitionId === AS1_HEALING_LINK_ID,
      );
    expect(linkGrants.map((event) => event.payload.targetUnitId)).toEqual([
      board.woundedEnemy.battleUnitId,
      board.elena.battleUnitId,
    ]);
    for (const grant of linkGrants) {
      expect(grant.payload).toMatchObject({
        sourceUnitId: board.elena.battleUnitId,
        durationUnit: "ACTION",
        initialRemaining: 1,
        durationOwner: "EFFECT_SOURCE",
      });
    }
    // 最もHP割合の低い敵1体だけがリンクを受ける（900/1000の敵は対象外）。
    expect(unitOf(result.units, board.healthyEnemy.battleUnitId).appliedEffects).toHaveLength(0);
    for (const holderId of [board.woundedEnemy.battleUnitId, board.elena.battleUnitId]) {
      const holder = unitOf(result.units, holderId);
      expect(holder.appliedEffects).toHaveLength(1);
      expect(holder.appliedEffects[0]).toMatchObject({
        effectActionDefinitionId: AS1_HEALING_LINK_ID,
        healingLink: { transferToUnitId: board.elena.battleUnitId, transferRate: 1 },
      });
    }

    // 独立Reducer: `EffectApplied`のStateDeltaだけから同じリンク（転送先・転送率を
    // 含む）を復元できる。
    let restored = initialSnapshotFor(board.units, { status: "READY" });
    for (const grant of linkGrants) {
      restored = applyStateDelta(restored, grant.stateDelta!);
    }
    expect(restored.units[board.woundedEnemy.battleUnitId]!.effects).toMatchObject([
      {
        effectDefinitionId: AS1_HEALING_LINK_ID,
        healingLink: { transferToUnitId: board.elena.battleUnitId, transferRate: 1 },
        duration: { unit: "ACTION", remaining: 1 },
      },
    ]);
    expect(restored.units[board.elena.battleUnitId]!.effects).toMatchObject([
      { healingLink: { transferToUnitId: board.elena.battleUnitId, transferRate: 1 } },
    ]);
  });

  it("IT-UNIT-ELENA-MOODMAKER-005 [R-HEAL-04] (R-HEAL-04): once the enemy holds the AS1 link, healing that enemy transfers 100% to Elena — the enemy's HP does not move, HealingTransferred carries the causality and the HP StateDelta, and the independent Reducer restores the same HP", () => {
    const board = linkBoard();
    const recorder = new EventRecorder(createBattleId("B_ELENA"));
    const granted = useSkill(
      board,
      recorder,
      board.elena,
      skillFrom(snapshot, AS1_SKILL_ID),
      board.units,
      1,
    );

    const elenaBefore = unitOf(granted.units, board.elena.battleUnitId);
    // AS1でHP400の10%＝40を消費済み。
    expect(elenaBefore.currentHp).toBe(360);
    const eventsBefore = recorder.getEvents().length;

    const healSkillDefinition = board.definitions.skillDefinitions.get(
      createSkillDefinitionId(LOWEST_ENEMY_HEAL_ID),
    )!;
    const healed = useSkill(board, recorder, elenaBefore, healSkillDefinition, granted.units, 2);

    const newEvents = recorder.getEvents().slice(eventsBefore);
    const healApplied = newEvents.find((event) => event.eventType === "HealApplied")!;
    expect(healApplied.payload).toMatchObject({
      targetUnitId: board.woundedEnemy.battleUnitId,
      healAmount: 65,
      transferredAmount: 65,
      appliedAmount: 0,
      discardedAmount: 0,
    });
    // 転送された分は保持者のHP変化ではないため、`HealApplied`はStateDeltaを持たない。
    expect(healApplied.stateDelta).toBeUndefined();

    const transferred = newEvents.find(
      (event): event is Extract<BattleDomainEvent, { eventType: "HealingTransferred" }> =>
        event.eventType === "HealingTransferred",
    )!;
    expect(transferred.category).toBe("FACT");
    expect(transferred.parentEventId).toBe(healApplied.eventId);
    expect(transferred.rootEventId).toBe(healApplied.rootEventId);
    expect(transferred.payload).toMatchObject({
      effectActionDefinitionId: createEffectActionDefinitionId(AS1_HEALING_LINK_ID),
      fromUnitId: board.woundedEnemy.battleUnitId,
      toUnitId: board.elena.battleUnitId,
      transferRate: 1,
      transferredAmount: 65,
      appliedAmount: 65,
      discardedAmount: 0,
      hpBefore: 360,
      hpAfter: 425,
    });
    // 転送は1回だけ（Elena自身も同じリンクを持つが、転送によって生じた回復から
    // さらに転送は起こらない — R-HEAL-04の再リンク禁止）。
    expect(newEvents.filter((event) => event.eventType === "HealingTransferred")).toHaveLength(1);

    expect(unitOf(healed.units, board.woundedEnemy.battleUnitId).currentHp).toBe(300);
    expect(unitOf(healed.units, board.elena.battleUnitId).currentHp).toBe(425);

    const restored = applyStateDelta(
      initialSnapshotFor(granted.units, { status: "READY" }),
      transferred.stateDelta!,
    );
    expect(restored.units[board.elena.battleUnitId]!.hp).toBe(425);
    expect(restored.units[board.woundedEnemy.battleUnitId]!.hp).toBe(300);
  });

  it("IT-UNIT-ELENA-MOODMAKER-018 [R-HEAL-04] (BOUNDARY, R-HEAL-04): the 100% transfer from the linked enemy is capped by that enemy's missing HP — 30 missing transfers 30 of the 65 heal, a full-HP enemy transfers 0, and the enemy's HP stays where it was (SR-215)", () => {
    const board = linkBoard();
    const recorder = new EventRecorder(createBattleId("B_ELENA_CAP"));
    const granted = useSkill(
      board,
      recorder,
      board.elena,
      skillFrom(snapshot, AS1_SKILL_ID),
      board.units,
      1,
    );
    const healSkillDefinition = board.definitions.skillDefinitions.get(
      createSkillDefinitionId(LOWEST_ENEMY_HEAL_ID),
    )!;
    // 回復先をリンク保持者へ固定するため、もう1体の敵は倒れた扱いにする。
    const withEnemyHp = (hp: number): readonly BattleUnit[] =>
      granted.units.map((unit) => {
        if (unit.battleUnitId === board.healthyEnemy.battleUnitId) {
          return { ...unit, currentHp: createHitPoint(0, unit.combatStats.maximumHp) };
        }
        return unit.battleUnitId === board.woundedEnemy.battleUnitId
          ? { ...unit, currentHp: createHitPoint(hp, unit.combatStats.maximumHp) }
          : unit;
      });
    const elenaHp = unitOf(granted.units, board.elena.battleUnitId).currentHp;

    for (const [enemyHp, transferred] of [
      [970, 30],
      [1000, 0],
    ] as const) {
      const eventsBefore = recorder.getEvents().length;
      const healed = useSkill(
        board,
        recorder,
        unitOf(granted.units, board.elena.battleUnitId),
        healSkillDefinition,
        withEnemyHp(enemyHp),
        2,
      );
      const healApplied = recorder
        .getEvents()
        .slice(eventsBefore)
        .find((event) => event.eventType === "HealApplied")!;
      expect(healApplied.payload).toMatchObject({
        targetUnitId: board.woundedEnemy.battleUnitId,
        healAmount: 65,
        transferredAmount: transferred,
        appliedAmount: 0,
      });
      expect(unitOf(healed.units, board.woundedEnemy.battleUnitId).currentHp).toBe(enemyHp);
      expect(unitOf(healed.units, board.elena.battleUnitId).currentHp).toBe(elenaHp + transferred);
    }
  });

  it("IT-UNIT-ELENA-MOODMAKER-006 [R-HEAL-04] (BOUNDARY, R-HEAL-04):the link AS1 also grants to Elena herself is the identity — healing Elena keeps the whole amount with her and emits no HealingTransferred", () => {
    const board = linkBoard();
    const recorder = new EventRecorder(createBattleId("B_ELENA"));
    const granted = useSkill(
      board,
      recorder,
      board.elena,
      skillFrom(snapshot, AS1_SKILL_ID),
      board.units,
      1,
    );
    const elenaBefore = unitOf(granted.units, board.elena.battleUnitId);
    expect(elenaBefore.appliedEffects[0]!.healingLink).toMatchObject({
      transferToUnitId: board.elena.battleUnitId,
    });
    const eventsBefore = recorder.getEvents().length;

    const selfHeal = board.definitions.skillDefinitions.get(createSkillDefinitionId(SELF_HEAL_ID))!;
    const healed = useSkill(board, recorder, elenaBefore, selfHeal, granted.units, 2);

    const newEvents = recorder.getEvents().slice(eventsBefore);
    expect(newEvents.find((event) => event.eventType === "HealApplied")!.payload).toMatchObject({
      targetUnitId: board.elena.battleUnitId,
      healAmount: 65,
      transferredAmount: 0,
      appliedAmount: 65,
    });
    expect(newEvents.some((event) => event.eventType === "HealingTransferred")).toBe(false);
    expect(unitOf(healed.units, board.elena.battleUnitId).currentHp).toBe(425);
  });

  // -007〜-008: 追加ダメージ（`APPLY_ATTACK_DAMAGE_BONUS`）は「付与」と「以後の
  // 攻撃への加算」が別のスキル使用で起きるため、表の1行では加算そのものが現れない。
  // 機能軸の `attack-damage-bonus-production-catalog.test.ts` が持っていた検証を
  // ここへ移した（付与そのものと`magnitude`の観測は `-001` のEX行が持つ）。

  /** 保持者が実AS2のDAMAGEを1ヒット当てたときの、切り捨て前ダメージ。 */
  function damageCalculatedPayloadsOf(
    attacker: BattleUnit,
    target: BattleUnit,
  ): readonly Extract<BattleDomainEvent, { eventType: "DamageCalculated" }>["payload"][] {
    const damageAction: Extract<EffectActionDefinition, { kind: "DAMAGE" }> = {
      kind: "DAMAGE",
      effectActionDefinitionId: createEffectActionDefinitionId(BONUS_VEHICLE_DAMAGE_ID),
      metadata: { tags: [] },
      payload: {
        damageType: "PHYSICAL",
        formula: { kind: "SKILL_POWER", power: 1 },
        hitCount: 1,
        critical: { mode: "PREVENTED" },
        accuracy: { mode: "GUARANTEED" },
        piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
        damageModifiers: [],
        link: { enabled: false },
      },
    };
    const recorder = new EventRecorder(createBattleId("B_ELENA_BONUS_HIT"));
    const resolutionScopeId = recorder.nextResolutionScopeId();
    const seed = recorder.record({
      eventType: "TurnStarted",
      category: "FACT",
      turnNumber: 1,
      cycleNumber: 0,
      resolutionScopeId,
      payload: { turnNumber: 1 },
    });
    applyDamageAction(
      attacker,
      [
        {
          targetUnitId: target.battleUnitId,
          effectActionDefinitionId: damageAction.effectActionDefinitionId,
          hitIndex: 1,
        },
      ],
      damageAction,
      [attacker, target],
      noMissNoCrit(),
      {
        recorder,
        turnNumber: 1,
        cycleNumber: 1,
        actionId: recorder.nextActionId(),
        skillUseId: recorder.nextSkillUseId(),
        resolutionScopeId,
        rootEventId: seed.eventId,
        attackStartHitPoints: OUTSIDE_ATTACK,
        parentEventId: seed.eventId,
        skillDefinitionId: createSkillDefinitionId(EX_SKILL_ID),
      },
    );
    return recorder
      .getEvents()
      .filter(
        (event): event is Extract<BattleDomainEvent, { eventType: "DamageCalculated" }> =>
          event.eventType === "DamageCalculated",
      )
      .map((event) => event.payload);
  }

  /**
   * 実EXを実ライフサイクルへ通し、追加ダメージを受け取ったエレーナ自身を返す。
   * 盤面は `-001` のEX行と同じ「攻撃力が最も高い味方が一意」な形にする — 全員同値だと
   * `HIGHEST_ATTACK`/`LOWEST_ATTACK` の双方がエレーナへ解決し、追加ダメージを2つ
   * 受け取ってしまうため。
   */
  function grantBonusToElena(): {
    readonly holder: BattleUnit;
    readonly enemy: BattleUnit;
    readonly units: readonly BattleUnit[];
  } {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, BONUS_BOARD);
    const recorder = new EventRecorder(createBattleId("B_ELENA_BONUS"));
    const resolved = resolveSkillUse(
      board.subject,
      skillFrom(snapshot, EX_SKILL_ID),
      "EX",
      "EX",
      board.units,
      board.definitions,
      noMissNoCrit(),
      recorder,
      1,
      0,
      createActionId("B_ELENA_BONUS:action:1"),
      recorder.nextResolutionScopeId(),
    );
    return {
      holder: unitOf(resolved.units, board.subject.battleUnitId),
      enemy: unitOf(resolved.units, "enemy:front"),
      units: resolved.units,
    };
  }

  it("IT-UNIT-ELENA-MOODMAKER-007 [R-DMG-06] (R-DMG-06): the granted buff reaches a real DAMAGE hit as its own additional attack — an extra DamageCalculated whose base damage is the granted magnitude, undiminished by the target's defense", () => {
    const { holder, enemy } = grantBonusToElena();
    const bonus = holder.appliedEffects.find((effect) => effect.isAttackDamageBonus === true);
    expect(bonus?.effectActionDefinitionId).toBe(EX_BONUS_DAMAGE_ID);
    // エレーナ自身が `LOWEST_ATTACK` の対象になり、直前stepの攻撃力+35%込みで
    // 1000 × 1.35 × 15% = 202.5 が焼き込まれる。
    expect(bonus!.magnitude).toBeCloseTo(202.5, 6);

    // 対照実行は追加攻撃バフ**だけ**を外した同じ攻撃側にする（攻撃力バフ・与ダメージ
    // 補正は残すため、差分は追加攻撃の寄与だけになる）。
    const withoutBonus: BattleUnit = {
      ...holder,
      appliedEffects: holder.appliedEffects.filter((effect) => effect.isAttackDamageBonus !== true),
    };
    expect(
      holder.appliedEffects.filter((effect) => effect.isAttackDamageBonus === true),
    ).toHaveLength(1);

    const withBonus = damageCalculatedPayloadsOf(holder, enemy);
    expect(damageCalculatedPayloadsOf(withoutBonus, enemy)).toHaveLength(1);
    // 追加攻撃は担ぎ手のヒットへ加算されるのではなく、それ自身の`DamageCalculated`を
    // 発行する独立ヒットである。
    expect(withBonus).toHaveLength(2);
    expect(withBonus[0]!.effectActionDefinitionId).toBe(
      createEffectActionDefinitionId(BONUS_VEHICLE_DAMAGE_ID),
    );
    expect(withBonus[1]).toMatchObject({
      effectActionDefinitionId: createEffectActionDefinitionId(EX_BONUS_DAMAGE_ID),
      // `CONSTANT` Formulaのため基礎ダメージは焼き込んだ加算量そのもの。敵の防御力500は
      // 差し引かれない（R-DMG-01「`SKILL_POWER`以外は評価結果そのものが基礎ダメージ」）。
      baseDamage: 202.5,
      skillPowerFormulaKind: "CONSTANT",
      damageType: withBonus[0]!.damageType,
    });
    // 与ダメージ+10%（同じEXが配る `..._DMGUP_LOW`）は追加攻撃には乗らない（R-DMG-06 #5）。
    expect(withBonus[1]).toMatchObject({
      outgoingDamageMultiplier: 1,
      attributeMultiplier: 1,
      finalDamage: Math.floor(202.5),
    });
  });

  it("IT-UNIT-ELENA-MOODMAKER-008 [R-DMG-06] (BOUNDARY, R-DMG-06 #1): the bonus is a grant-time snapshot — raising the holder's ATTACK afterwards does not change the additional attack's base damage", () => {
    const { holder, enemy } = grantBonusToElena();
    const magnitude = holder.appliedEffects.find(
      (effect) => effect.isAttackDamageBonus === true,
    )!.magnitude;
    // 倍率は、担ぎ手のヒットだけで敵を倒さない範囲にする（倒すと対象不在で追加攻撃が
    // 起こらず、snapshotかどうか以前に観測できなくなる）。
    const strengthened: BattleUnit = {
      ...holder,
      combatStats: { ...holder.combatStats, attack: holder.combatStats.attack * 2 },
    };

    const [vehicle, bonusHit] = damageCalculatedPayloadsOf(strengthened, enemy);
    // 担ぎ手のヒットは2倍の攻撃力で計算される一方、追加攻撃の基礎ダメージは付与時点の
    // snapshotのままである。
    expect(vehicle!.attackerAttack).toBe(holder.combatStats.attack * 2);
    expect(bonusHit!.baseDamage).toBeCloseTo(magnitude, 6);
  });

  it("IT-UNIT-ELENA-MOODMAKER-009 [R-ACT-02] (R-ACT-02): AS1の実 AND(TARGET_SET_COUNT×2, TARGET_STATE) は行動選択層で評価され、いずれか1つでも崩れるとAS1は候補から外れて宣言順の次のAS2が選ばれる", () => {
    // 既定盤面は3つの条件がすべて成立する（味方は全員HP半減＝70%未満、自身以外の
    // 味方が2体、自身のHP割合50%≧40%）。
    expect(selectedActiveSkill({ snapshot, unitDefinitionId: UNIT_DEFINITION_ID })).toBe(
      "SKL_ELENA_MOODMAKER_AS1",
    );

    // HPが70%未満の味方がいない（自身もALLY側の母数に入るため満タンにする）。
    // 2つの `TARGET_SET_COUNT` はどちらもこのスキル自身のbindingを見るため、
    // 集合が空になる不成立はR-TGT-01 #4（空bindingは常に発動不能）とも重なる。
    // 条件評価パイプラインがそこでスローせず候補除外として扱われることの証跡。
    expect(
      selectedActiveSkill({
        snapshot,
        unitDefinitionId: UNIT_DEFINITION_ID,
        board: {
          subject: { state: { currentHp: 10000 } },
          allies: [
            {
              id: "ally:front",
              position: { column: "LEFT", row: "FRONT" },
              state: { currentHp: 10000 },
            },
            {
              id: "ally:back",
              position: { column: "CENTER", row: "BACK" },
              state: { currentHp: 10000 },
            },
          ],
        },
      }),
    ).toBe("SKL_ELENA_MOODMAKER_AS2");

    // 自身のHP割合が40%未満。
    expect(
      selectedActiveSkill({
        snapshot,
        unitDefinitionId: UNIT_DEFINITION_ID,
        board: { subject: { state: { currentHp: 3000 } } },
      }),
    ).toBe("SKL_ELENA_MOODMAKER_AS2");

    // 自身以外に生存している味方がいない（`TGT_OTHER_ALLIES` が空になる）。
    expect(
      selectedActiveSkill({
        snapshot,
        unitDefinitionId: UNIT_DEFINITION_ID,
        board: { allies: [] },
      }),
    ).toBe("SKL_ELENA_MOODMAKER_AS2");
  });

  it("IT-UNIT-ELENA-MOODMAKER-010 [R-DMG-04] (R-DMG-04, R-DMG-03): EXが配る実 与ダメージ補正は、以後のヒットの `DamageCalculated` へ与ダメージ倍率として現れる。被ダメージ倍率・貫通2割合も同じpayloadが実値で運ぶ", () => {
    // `-001` のEX行は付与そのものと `magnitude`（+0.1）を持つが、集計結果を運ぶ
    // `DamageCalculated` payload（R-DMG-04）はスキル使用1回の観測の外にある。
    const { holder, units } = grantBonusToElena();
    const withoutDamageMod: BattleUnit = {
      ...holder,
      appliedEffects: holder.appliedEffects.filter(
        (effect) => effect.effectActionDefinitionId !== "ACT_ELENA_MOODMAKER_EX_DMGUP_LOW",
      ),
    };
    const probe = (attacker: BattleUnit) =>
      observeDamageProbe({
        units: units.map((unit) => (unit.battleUnitId === attacker.battleUnitId ? attacker : unit)),
        attackerUnitId: holder.battleUnitId,
        targetUnitId: "enemy:front",
        // 0でない貫通を宣言して、payloadの2欄が定数ではなく宣言を運ぶことを見る。
        piercing: { shieldIgnoreRate: 0.25, damageReductionIgnoreRate: 0.5 },
        battleId: "B_ELENA_DMG_MOD",
      }).calculated;

    // 与ダメージ補正を持つのはこの1件だけ。追加攻撃（R-DMG-06）はこのヒットではなく
    // 独立した別ヒットとして解決される — その配線は `-007`／`-008` が持つ。
    const boosted = probe(holder);
    const plain = probe(withoutDamageMod);
    expect(boosted.outgoingDamageMultiplier).toBeCloseTo(1.1);
    expect(plain.outgoingDamageMultiplier).toBe(1);
    // 敵側は被ダメージ補正を1つも持たないため被ダメージ倍率は1。
    expect(boosted.incomingDamageMultiplier).toBe(1);
    expect(boosted.shieldIgnoreRate).toBe(0.25);
    expect(boosted.damageReductionIgnoreRate).toBe(0.5);
    // 与ダメージ倍率が掛かるのは攻撃力由来の850（1000×1.35 - 500）であり、この
    // payloadは追加攻撃の分を含まない（追加攻撃は自分の`DamageCalculated`を持つ）。
    expect(plain.preTruncationDamage).toBe(850);
    expect(boosted.preTruncationDamage).toBe(850 * 1.1);
    expect(boosted.finalDamage).toBe(935);
  });

  /**
   * 実EXを実ライフサイクルへ`times`回通し、最後の盤面を返す。EXゲージの消費は
   * 行動選択層の責務であり`resolveSkillUse`は見ないため、そのまま連続で撃てる。
   */
  function useExRepeatedly(times: number, overrides: BoardOverrides = BONUS_BOARD) {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, overrides);
    const recorder = new EventRecorder(createBattleId("B_ELENA_EX_REPEAT"));
    let units = board.units;
    for (let index = 1; index <= times; index += 1) {
      units = resolveSkillUse(
        unitOf(units, board.subject.battleUnitId),
        skillFrom(snapshot, EX_SKILL_ID),
        "EX",
        "EX",
        units,
        board.definitions,
        noMissNoCrit(),
        recorder,
        1,
        0,
        createActionId(`B_ELENA_EX_REPEAT:action:${index}`),
        recorder.nextResolutionScopeId(),
      ).units;
    }
    return { units, definitions: board.definitions };
  }

  /**
   * R-STA-03の同種選択を通した実効攻撃力の、基準値（`baseCombatStats`）に対する倍率。
   * `computeCombatStats`は純粋関数で、常に`baseCombatStats`から合成し直す。
   */
  function attackMultiplier(
    units: readonly BattleUnit[],
    definitions: BattleDefinitions,
    battleUnitId: string,
  ): number {
    const holder = unitOf(units, battleUnitId);
    return (
      computeCombatStats(holder, definitions.effectActions, undefined).combatStats.attack /
      holder.baseCombatStats.attack
    );
  }

  it("IT-UNIT-ELENA-MOODMAKER-011 [R-STA-03] (Q-CAT-EFF-16, R-STA-03): 原文に「重複可」の無いEXの攻撃力35%増加は重複しない — EXを3回使っても対象の実効攻撃力は基準値の1.35倍にとどまる", () => {
    const { units, definitions } = useExRepeatedly(3);

    // `ally:front` は攻撃力2000で `HIGHEST_ATTACK` に固定、`ally:back` は1000で
    // `LOWEST_ATTACK`。どちらも毎回同じ定義を受け取り続ける。
    expect(attackMultiplier(units, definitions, "ally:front")).toBeCloseTo(1.35, 10);
    expect(attackMultiplier(units, definitions, "ally:back")).toBeCloseTo(1.35, 10);
  });

  it("IT-UNIT-ELENA-MOODMAKER-012 [R-STA-03] (BOUNDARY, Q-CAT-EFF-23): 同一ユニットが HIGH / LOW 両方の対象になっても、共有`kindKey`が2定義を1グループへ括るため1.35倍にとどまる", () => {
    // 味方がエレーナ1体だけの盤面では `HIGHEST_ATTACK` と `LOWEST_ATTACK` が
    // どちらも自身へ解決し、`..._HIGH` と `..._LOW` を同時に保持する。
    const { units, definitions } = useExRepeatedly(1, {
      subject: { position: { column: "CENTER", row: "BACK" } },
      allies: [],
    });
    const holder = unitOf(units, SUBJECT_ID);
    expect(
      holder.appliedEffects
        .map((effect) => effect.effectActionDefinitionId)
        .filter((id) => id === EX_ATK_UP_HIGH_ID || id === EX_ATK_UP_LOW_ID),
    ).toEqual([EX_ATK_UP_HIGH_ID, EX_ATK_UP_LOW_ID]);

    expect(attackMultiplier(units, definitions, SUBJECT_ID)).toBeCloseTo(1.35, 10);

    // 与ダメージ補正のガードは「対象が既に保持しているか」で判定するため、同じ使用の
    // 中で LOW 側のstepへ来たときにも2件目を作らない。
    expect(
      holder.appliedEffects.filter(
        (effect) =>
          effect.effectActionDefinitionId === EX_DMGUP_HIGH_ID ||
          effect.effectActionDefinitionId === EX_DMGUP_LOW_ID,
      ),
    ).toHaveLength(1);
    // 追加攻撃バフはガードを持たない（R-DMG-06「重複可」。保持数がそのまま追加攻撃の
    // 回数になる）ため、HIGH/LOW の両stepぶん積み増す。
    expect(
      holder.appliedEffects.filter((effect) => effect.isAttackDamageBonus === true),
    ).toHaveLength(2);
  });

  it("IT-UNIT-ELENA-MOODMAKER-013 [R-SKL-06] (Q-CAT-EFF-16): 与ダメージ10%増加は付与側でガードされる — EXを3回使っても対象は1件しか保持しない", () => {
    const { units } = useExRepeatedly(3);

    for (const battleUnitId of ["ally:front", "ally:back"]) {
      const holder = unitOf(units, battleUnitId);
      // `APPLY_DAMAGE_MOD` は `STABLE` な最強選択の経路を持たず `STACKABLE` しか
      // 受理しないため、2件目を作らないことで「重複しない」へ揃える。
      expect(
        holder.appliedEffects.filter(
          (effect) =>
            effect.effectActionDefinitionId === EX_DMGUP_HIGH_ID ||
            effect.effectActionDefinitionId === EX_DMGUP_LOW_ID,
        ),
      ).toHaveLength(1);
    }
  });

  it("IT-UNIT-ELENA-MOODMAKER-017 [R-DMG-06] (R-DMG-06, Q-CAT-EFF-16の例外): 追加攻撃バフは重複する — 2件保持すればその数だけ追加攻撃が発生する", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, BONUS_BOARD);
    // 実定義を同じ対象へ2回配る。原文に「重複可」は無いが、保持数がそのまま追加攻撃の
    // 回数になるという効果の性質から重複させる（R-FUP-01の追撃バフと同じ立場）。
    const units = applyPrecedingActions(board, [
      { effectActionDefinitionId: EX_BONUS_DAMAGE_ID, target: "SELF" },
      { effectActionDefinitionId: EX_BONUS_DAMAGE_ID, target: "SELF" },
    ]);
    const holder = unitOf(units, SUBJECT_ID);
    const bonuses = holder.appliedEffects.filter((effect) => effect.isAttackDamageBonus === true);
    expect(bonuses).toHaveLength(2);

    // 保持した2件がそれぞれ1ヒットずつ、担ぎ手のヒットとは別に発行する。
    const bonusHits = damageCalculatedPayloadsOf(holder, unitOf(units, "enemy:front")).filter(
      (payload) =>
        payload.effectActionDefinitionId === createEffectActionDefinitionId(EX_BONUS_DAMAGE_ID),
    );
    expect(bonusHits).toHaveLength(2);
    expect(bonusHits.map((payload) => payload.baseDamage)).toEqual(
      bonuses.map((effect) => effect.magnitude),
    );
  });

  it("IT-UNIT-ELENA-MOODMAKER-014 [R-STA-03] (REGRESSION, Q-CAT-EFF-16): 原文に「重複可」があるPS2の攻撃力60%上昇は従来どおり積み増す", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, BONUS_BOARD);
    const units = applyPrecedingActions(board, [
      { effectActionDefinitionId: PS2_ATK_UP_ID, target: "SELF" },
      { effectActionDefinitionId: PS2_ATK_UP_ID, target: "SELF" },
    ]);

    expect(attackMultiplier(units, board.definitions, SUBJECT_ID)).toBeCloseTo(1 + 0.6 + 0.6, 10);
  });

  it("IT-UNIT-ELENA-MOODMAKER-015 [R-CRT-04] (R-CRT-04): AS2の実「対象の現在HP×12.5%分のダメージ」は会心判定を行わない — 会心率100%かつ会心保証を保持していても非会心で、会心の抽選も消費しない", () => {
    const observed = observeHitPointRatioCritical({
      snapshot,
      unitDefinitionId: UNIT_DEFINITION_ID,
      effectActionDefinitionId: "ACT_ELENA_MOODMAKER_AS2_DAMAGE",
      skillDefinitionId: "SKL_ELENA_MOODMAKER_AS2",
      battleId: "B_ELENA_CRT04",
    });

    expect(observed.criticalMode).toBe("PREVENTED");
    expect(observed.isCritical).toBe(false);
    expect(observed.criticalMultiplier).toBe(1);

    // 対照は同じ盤面・同じ会心保証で撃つ実 `SKILL_POWER` 攻撃（PS2のDAMAGE）。
    // こちらは会心するため、非会心がこの盤面の性質ではなくAS2の宣言で決まっている
    // ことが分かる。宣言の`PREVENTED`は使用者の会心保証より強い（R-CRT-03 #1）。
    const control = observeHitPointRatioCritical({
      snapshot,
      unitDefinitionId: UNIT_DEFINITION_ID,
      effectActionDefinitionId: "ACT_ELENA_MOODMAKER_PS2_DAMAGE",
      skillDefinitionId: "SKL_ELENA_MOODMAKER_PS2",
      battleId: "B_ELENA_CRT04_CONTROL",
    });

    expect(control.criticalMode).toBe("GUARANTEED");
    expect(control.isCritical).toBe(true);
    expect(control.criticalMultiplier).toBeGreaterThan(1);
  });

  it("IT-UNIT-ELENA-MOODMAKER-016 [R-CRT-04] (R-CRT-04 boundary): 会心保証を持たない使用者でもAS2は会心判定へ進まない — 会心率100%の同じ盤面で、PS2のDAMAGEより抽選を1本少なく消費する", () => {
    const probe = (effectActionDefinitionId: string, skillDefinitionId: string) =>
      observeHitPointRatioCritical({
        snapshot,
        unitDefinitionId: UNIT_DEFINITION_ID,
        effectActionDefinitionId,
        skillDefinitionId,
        attackerHoldsCriticalGuarantee: false,
        battleId: `B_ELENA_CRT04_${skillDefinitionId}`,
      });

    const as2 = probe("ACT_ELENA_MOODMAKER_AS2_DAMAGE", "SKL_ELENA_MOODMAKER_AS2");
    const ps2 = probe("ACT_ELENA_MOODMAKER_PS2_DAMAGE", "SKL_ELENA_MOODMAKER_PS2");

    expect(as2.criticalMode).toBe("PREVENTED");
    expect(as2.isCritical).toBe(false);
    expect(ps2.criticalMode).toBe("NORMAL");
    expect(ps2.isCritical).toBe(true);
    expect(ps2.randomDraws - as2.randomDraws).toBe(1);
  });
});
