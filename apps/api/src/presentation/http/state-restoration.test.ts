import { Ajv } from "ajv";
import { describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  buildServer,
  type SimulateBattleUseCasePort,
  type SimulateCombinedExerciseUseCasePort,
} from "./build-server.js";
import { battleSimulationResponseDocSchema } from "./schemas/simulation/simulation-schema.js";
import type { BattleSimulationRequestBody } from "../../application/contracts/request.js";
import type {
  BattleSimulationResponseBody,
  BattleStateResponseBody,
  BattleUnitStateResponseBody,
  ChargeStateResponseBody,
  CombinedExerciseResponseBody,
  CooldownStateResponseBody,
  EffectStateResponseBody,
  FormationsDeltaResponseBody,
  FormationsStateResponseBody,
  MarkerStateResponseBody,
  StateTransitionResponseBody,
  UnitStateDeltaResponseBody,
  ValueChangeBody,
} from "../../application/contracts/response.js";
import { toSimulateBattleCommand } from "../../application/simulation/simulate-battle-request-mapper.js";
import { SimulateBattleUseCase } from "../../application/simulation/simulate-battle-use-case.js";
import { toSimulateCombinedExerciseCommand } from "../../application/simulation/simulate-combined-exercise-request-mapper.js";
import { SimulateCombinedExerciseUseCase } from "../../application/simulation/simulate-combined-exercise-use-case.js";
import type { SimulationExecutionContext } from "../../application/simulation/simulation-execution-context.js";
import {
  createEffectActionDefinitionId,
  createMarkerId,
  createRuntimeCounterId,
  createSkillDefinitionId,
  createTargetBindingId,
  createUnitDefinitionId,
} from "../../domain/catalog/definitions/catalog-ids.js";
import type { EffectActionDefinition } from "../../domain/catalog/definitions/effect-action-definition.js";
import type { SkillDefinition } from "../../domain/catalog/definitions/skill-definition.js";
import type { TargetSelectorDefinition } from "../../domain/catalog/definitions/target-selector-definition.js";
import type { UnitDefinition } from "../../domain/catalog/definitions/unit-definition.js";
import type { BattleCatalog, BattleCatalogSnapshot } from "../../domain/ports/battle-catalog.js";
import { ManualClock } from "../../testing/clock/manual-clock.js";
import { FixedBattleIdGenerator } from "../../testing/id/fixed-battle-id-generator.js";
import { SequenceRandomSourceFactory } from "../../testing/random/sequence-random-source-factory.js";
import {
  combinedExerciseCatalog,
  PASSIVE_ENCOUNTER,
} from "../../testing/scenario/combined-exercise-catalog.js";

/**
 * 意図的な横断テスト（`12_テスト戦略.md`の co-location 規約における `<module>.test.ts`
 * 命名の例外）。`10_API設計.md`「差分の適用」の「初期状態＋全差分＝最終状態」は
 * Domain・Response Mapper・Schema を通した実 HTTP レスポンスに対してしか成立を
 * 主張できないため、単一モジュールへ紐づけずレスポンス水準で固定する。
 */
function unitDefinition(id: string): UnitDefinition {
  return {
    unitDefinitionId: createUnitDefinitionId(id),
    category: "PLAYABLE",
    attribute: "AGGRESSIVE",
    unitType: "PHYSICAL",
    role: "PHYSICAL_ATTACKER",
    positionAptitudes: ["FRONT", "BACK"],
    baseStats: {
      maximumHp: 100,
      attack: 10,
      defense: 10,
      criticalRate: 0.1,
      criticalDamageBonus: 0.5,
      affinityBonus: 0.25,
      subAffinityBonus: 0.15,
      actionSpeed: 10,
      maximumAp: 3,
      maximumPp: 3,
    },
    extraGaugeMaximum: 100,
    activeSkillDefinitionIds: [],
    passiveSkillDefinitionIds: [],
    extraSkillDefinitionId: createSkillDefinitionId("SKL_EX"),
    metadata: { displayName: id, characterName: id, characterId: id, affiliations: [], tags: [] },
  };
}

const ENEMY_ALL: TargetSelectorDefinition = {
  kind: "SELECT",
  side: "ENEMY",
  count: "ALL",
  filters: [],
  order: ["DEFAULT"],
  includeDefeated: false,
};

function attackSkill(id: string, effectActionId: string): SkillDefinition {
  return {
    skillDefinitionId: createSkillDefinitionId(id),
    skillType: "AS",
    cost: { resource: "AP", amount: 1 },
    activationCondition: { kind: "TRUE" },
    triggers: [],
    counterUpdates: [],
    resolution: {
      kind: "IMMEDIATE",
      targetBindings: [{ targetBindingId: createTargetBindingId("TGT_1"), selector: ENEMY_ALL }],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_1") },
          actions: [{ effectActionDefinitionId: createEffectActionDefinitionId(effectActionId) }],
        },
      ],
    },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {
      priorityAttack: false,
      simultaneousActivationLimited: false,
      exclusiveActivationGroupId: null,
      accuracy: { guaranteedHit: false },
      piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
    },
    metadata: { displayName: "Attack", tags: [] },
  };
}

/** `unitDefinition`の`extraSkillDefinitionId`（"SKL_EX"）が参照するEXスキル。EXゲージは満タンにならないため実際には使用されない。 */
function exSkillDefinition(id: string): SkillDefinition {
  return {
    skillDefinitionId: createSkillDefinitionId(id),
    skillType: "EX",
    cost: { resource: "EX_GAUGE", amount: 100 },
    activationCondition: { kind: "TRUE" },
    triggers: [],
    counterUpdates: [],
    resolution: { kind: "IMMEDIATE", targetBindings: [], steps: [] },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {
      priorityAttack: false,
      simultaneousActivationLimited: false,
      exclusiveActivationGroupId: null,
      accuracy: { guaranteedHit: false },
      piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
    },
    metadata: { displayName: id, tags: [] },
  };
}

function damageEffectAction(id: string): EffectActionDefinition {
  return {
    kind: "DAMAGE",
    effectActionDefinitionId: createEffectActionDefinitionId(id),
    metadata: { tags: [] },
    payload: {
      damageType: "PHYSICAL",
      formula: { kind: "SKILL_POWER", power: 1 },
      hitCount: 1,
      critical: { mode: "NORMAL" },
      accuracy: { mode: "NORMAL" },
      piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
      damageModifiers: [],
      link: { enabled: false },
    },
  };
}

/** R-EFF-10 (EFF-004): `APPLY_MARKER`をACTION step経由で発行するEffectAction。 */
function markerEffectAction(id: string): EffectActionDefinition {
  return {
    kind: "APPLY_MARKER",
    effectActionDefinitionId: createEffectActionDefinitionId(id),
    metadata: { tags: [] },
    payload: {
      markerId: createMarkerId("MARKER_STATE_RESTORE_TEST"),
      stack: { policy: "ADD", max: 3 },
      duration: { dispellable: true, linkedEffectGroupId: null },
    },
  };
}

/**
 * G-09（M7-002A・Issue #255）: `resource: HP`の上限変更。
 * HPゲージの上限は`MAXIMUM_HP` CombatStatそのもののため、差分は
 * `stateDelta.combatStats.maximumHp`（公開レスポンスでは`hpMaximum`）として出る。
 * 自分自身へ`ADD +500`する形にして、`hp.maximum`だけが動くシナリオにする。
 */
function hpCapacityEffectAction(id: string): EffectActionDefinition {
  return {
    kind: "MODIFY_RESOURCE_CAPACITY",
    effectActionDefinitionId: createEffectActionDefinitionId(id),
    metadata: { tags: [] },
    payload: {
      resource: "HP",
      operation: "ADD",
      formula: { kind: "CONSTANT", value: 500 },
      duration: {
        dispellable: false,
        linkedEffectGroupId: null,
        timeLimit: { unit: "BATTLE", count: 1 },
      },
    },
  };
}

/** `attackSkill`のSELF版。上限変更を自分自身へ適用する。 */
function selfTargetedSkill(id: string, effectActionId: string): SkillDefinition {
  return {
    ...attackSkill(id, effectActionId),
    resolution: {
      kind: "IMMEDIATE",
      targetBindings: [],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "SELF" },
          actions: [{ effectActionDefinitionId: createEffectActionDefinitionId(effectActionId) }],
        },
      ],
    },
  };
}

class FakeBattleCatalog implements BattleCatalog {
  private readonly units: ReadonlyMap<ReturnType<typeof createUnitDefinitionId>, UnitDefinition>;
  private readonly skills: ReadonlyMap<ReturnType<typeof createSkillDefinitionId>, SkillDefinition>;
  private readonly effectActions: ReadonlyMap<
    ReturnType<typeof createEffectActionDefinitionId>,
    EffectActionDefinition
  >;

  constructor(
    units: ReadonlyMap<ReturnType<typeof createUnitDefinitionId>, UnitDefinition>,
    skills: ReadonlyMap<ReturnType<typeof createSkillDefinitionId>, SkillDefinition>,
    effectActions: ReadonlyMap<
      ReturnType<typeof createEffectActionDefinitionId>,
      EffectActionDefinition
    >,
  ) {
    this.units = units;
    this.skills = skills;
    this.effectActions = effectActions;
  }

  loadSnapshot(): BattleCatalogSnapshot {
    return {
      catalogRevision: "rev-1",
      units: this.units,
      skills: this.skills,
      effectActions: this.effectActions,
      memories: new Map(),
    };
  }
}

/**
 * `12_テスト戦略.md`「独立した差分Reducer」: productionのBattleObservationや
 * ResultAssemblerを一切呼び出さず、HTTPレスポンスの`stateTransitions`だけを
 * 見て`initialState`から`finalState`を独自に再構築する。Response Mapperが
 * 行うネスト変換（`resources.{ap,pp,extraGauge}`）や`combatStatus`の導出に
 * 欠陥があっても、Application内部のReducerテストでは検出できないため、
 * この復元は必ず実際のHTTPレスポンスbodyへ対して行う。
 *
 * `12_テスト戦略.md`「差分を一件抜く、逆順にする、重複させると検証が失敗する」
 * 要求のため、単に`after`を上書きするだけでなく、以下を積極的に検証する:
 * 1. 各`stateTransitions[i].stateVersionBefore`が直前の`stateVersionAfter`
 *    （先頭は`initialState.stateVersion`）と連続する。
 * 2. 各`ValueChange.before`が、その時点でReducerが追跡している現在値と一致する
 *    （欠落・逆順・重複はどこかで`before`が現在値とずれて検出される）。
 */
/**
 * `10_API設計.md`「UnitStateDeltaResponse.cooldowns」(`EntityCollectionDelta`)を
 * `BattleUnitStateResponseBody.cooldowns`（残数>0のスキルだけの配列）へ適用する。
 */
function applyCooldownsDelta(
  current: readonly CooldownStateResponseBody[],
  delta: UnitStateDeltaResponseBody["cooldowns"],
): readonly CooldownStateResponseBody[] {
  if (delta === undefined) {
    return current;
  }
  let next = [...current];
  for (const entry of delta.added) {
    next = [...next, entry as CooldownStateResponseBody];
  }
  for (const entry of delta.updated) {
    next = next.map((cooldown) =>
      cooldown.skillDefinitionId === entry.id
        ? { ...cooldown, remaining: entry.after as number }
        : cooldown,
    );
  }
  for (const entry of delta.removed) {
    next = next.filter((cooldown) => cooldown.skillDefinitionId !== entry.id);
  }
  return next;
}

/**
 * `10_API設計.md`「UnitStateDeltaResponse.markers」(`EntityCollectionDelta`、
 * R-EFF-10)を`BattleUnitStateResponseBody.markers`へ
 * 適用する。`applyCooldownsDelta`と同じ`added`/`updated`/`removed`規約だが、
 * IDが`skillDefinitionId`ではなく`markerInstanceId`（`EntityCollectionDeltaResponseBody`
 * の`id`/`before`/`after`は`unknown`型のため、Markerの形へ実行時にキャストする）。
 */
function applyMarkersDelta(
  current: readonly MarkerStateResponseBody[] | undefined,
  delta: UnitStateDeltaResponseBody["markers"],
): readonly MarkerStateResponseBody[] {
  if (delta === undefined) {
    return current ?? [];
  }
  let next = [...(current ?? [])];
  for (const entry of delta.added) {
    next = [...next, entry as MarkerStateResponseBody];
  }
  for (const entry of delta.updated) {
    next = next.map((marker) =>
      marker.markerInstanceId === entry.id ? (entry.after as MarkerStateResponseBody) : marker,
    );
  }
  for (const entry of delta.removed) {
    next = next.filter((marker) => marker.markerInstanceId !== entry.id);
  }
  return next;
}

/**
 * `applyMarkersDelta`と同じ`EntityCollectionDelta`規約の`effects`版（R-EFF-01）。
 * `MODIFY_RESOURCE_CAPACITY`シナリオが、この復元経路を通る最初のHTTPシナリオ
 * である（MarkerとHP/リソースだけを動かすシナリオでは、`effects`差分が落ちて
 * いても復元一致検証を素通りしてしまう）。
 */
function applyEffectsDelta(
  current: readonly EffectStateResponseBody[] | undefined,
  delta: UnitStateDeltaResponseBody["effects"],
): readonly EffectStateResponseBody[] {
  if (delta === undefined) {
    return current ?? [];
  }
  let next = [...(current ?? [])];
  for (const entry of delta.added) {
    next = [...next, entry as EffectStateResponseBody];
  }
  for (const entry of delta.updated) {
    next = next.map((effect) =>
      effect.effectInstanceId === entry.id ? (entry.after as EffectStateResponseBody) : effect,
    );
  }
  for (const entry of delta.removed) {
    next = next.filter((effect) => effect.effectInstanceId !== entry.id);
  }
  return next;
}

/** `10_API設計.md`「UnitStateDeltaResponse.charge」(`ValueChange`)を適用する。`after: null`はチャージ終了(省略)を表す。 */
function applyChargeDelta(
  current: ChargeStateResponseBody | undefined,
  delta: UnitStateDeltaResponseBody["charge"],
): ChargeStateResponseBody | undefined {
  if (delta === undefined) {
    return current;
  }
  return delta.after === null ? undefined : (delta.after as ChargeStateResponseBody);
}

function applyValueChange<T>(current: T, change: ValueChangeBody<T>, path: string): T {
  if (change.before !== current) {
    throw new Error(
      `${path}: ValueChange.before (${JSON.stringify(change.before)}) does not match the Reducer's current value (${JSON.stringify(current)})`,
    );
  }
  return change.after;
}

/**
 * G-09（M7-002A／Issue #255）: 1つのリソースゲージは現在値（`resources.*`）と
 * 最大値（`resourceMaximums.*`）を独立した差分として受け取る。どちらも
 * `ValueChange.before`が現在の追跡値と一致することを要求するため、上限差分を
 * 落としたり順序を入れ替えたりすると復元が失敗する。
 */
function applyResourceDelta(
  current: { readonly current: number; readonly maximum: number },
  currentDelta: ValueChangeBody<number> | undefined,
  maximumDelta: ValueChangeBody<number> | undefined,
  path: string,
): { readonly current: number; readonly maximum: number } {
  return {
    current:
      currentDelta !== undefined
        ? applyValueChange(current.current, currentDelta, path)
        : current.current,
    maximum:
      maximumDelta !== undefined
        ? applyValueChange(current.maximum, maximumDelta, `${path}.maximum`)
        : current.maximum,
  };
}

/**
 * R-STA-04: `10_API設計.md`「UnitStateDeltaResponse.combatStats」を
 * `BattleUnitStateResponse.combatStats`へ適用する。`hp`/`resources`と同じ
 * 「`before`が現在値と一致すること」を要求し、キーごとに検証する。`maximumHp`は
 * このオブジェクトに現れない（`hpMaximum`が`hp.maximum`として運ぶ）。
 */
function applyCombatStatsDelta(
  current: BattleUnitStateResponseBody["combatStats"],
  delta: UnitStateDeltaResponseBody["combatStats"],
  path: string,
): BattleUnitStateResponseBody["combatStats"] {
  if (delta === undefined) {
    return current;
  }
  const next: Record<string, number> = { ...current };
  for (const [stat, change] of Object.entries(delta)) {
    next[stat] = applyValueChange(
      (current as unknown as Record<string, number>)[stat]!,
      change,
      `${path}.${stat}`,
    );
  }
  return next as unknown as BattleUnitStateResponseBody["combatStats"];
}

/** `10_API設計.md`「BattleStateDeltaResponse」の`addedUnits`を、`units`の並び（陣営、編成番号、配置順）へ加える。 */
function applyAddedUnits(
  units: readonly BattleUnitStateResponseBody[],
  addedUnits: readonly BattleUnitStateResponseBody[] | undefined,
): readonly BattleUnitStateResponseBody[] {
  const known = new Set(units.map((unit) => unit.battleUnitId));
  for (const { battleUnitId } of addedUnits ?? []) {
    if (known.has(battleUnitId)) {
      throw new Error(`addedUnits contains ${battleUnitId}, which is already on the board`);
    }
  }
  const sideOrder = ["ALLY", "ENEMY"];
  return [...units, ...(addedUnits ?? [])].sort(
    (a, b) =>
      sideOrder.indexOf(a.side) - sideOrder.indexOf(b.side) ||
      (a.formationNumber ?? 0) - (b.formationNumber ?? 0),
  );
}

/** `10_API設計.md`「BattleStateDeltaResponse」の`formations`を陣営ごと・項目ごとに適用する。 */
function applyFormationsDelta(
  current: FormationsStateResponseBody,
  delta: FormationsDeltaResponseBody,
  path: string,
): FormationsStateResponseBody {
  const next = { ally: { ...current.ally }, enemy: { ...current.enemy } };
  for (const side of ["ally", "enemy"] as const) {
    for (const field of ["activeFormationNumber", "defeatedCount"] as const) {
      const change = delta[side]?.[field];
      if (change !== undefined) {
        next[side][field] = applyValueChange(next[side][field], change, `${path}.${side}.${field}`);
      }
    }
  }
  return next;
}

function applyDelta(
  state: BattleStateResponseBody,
  transition: StateTransitionResponseBody,
  index: number,
): BattleStateResponseBody {
  if (transition.stateVersionBefore !== state.stateVersion) {
    throw new Error(
      `stateTransitions[${index}].stateVersionBefore (${transition.stateVersionBefore}) does not continue from the current stateVersion (${state.stateVersion})`,
    );
  }
  if (transition.stateVersionAfter !== transition.stateVersionBefore + 1) {
    throw new Error(
      `stateTransitions[${index}].stateVersionAfter (${transition.stateVersionAfter}) is not stateVersionBefore + 1`,
    );
  }

  const { delta } = transition;
  const boardUnits = applyAddedUnits(state.units, delta.addedUnits);
  const units: readonly BattleUnitStateResponseBody[] = boardUnits.map((unit) => {
    const unitDelta = delta.units?.[unit.battleUnitId];
    if (unitDelta === undefined) {
      return unit;
    }
    const path = `stateTransitions[${index}].delta.units[${unit.battleUnitId}]`;
    const charge = applyChargeDelta(unit.charge, unitDelta.charge);
    // `unit.charge` (spread via `...rest`) must not leak through when `charge`
    // was cleared to `undefined` — plain object spread only adds/overwrites
    // keys, it never deletes a key already present on the spread source.
    const { charge: _staleCharge, ...rest } = unit;
    return {
      ...rest,
      combatStatus:
        unitDelta.combatStatus !== undefined
          ? applyValueChange(unit.combatStatus, unitDelta.combatStatus, `${path}.combatStatus`)
          : unit.combatStatus,
      // R-STA-04: HPは現在値（`hp`）と上限（`hpMaximum` —
      // Domain側では`MAXIMUM_HP` CombatStatの差分）を独立した`ValueChange`として
      // 受け取る。AP/PP/EXの`resources`/`resourceMaximums`と同じ規約。
      hp: applyResourceDelta(unit.hp, unitDelta.hp, unitDelta.hpMaximum, `${path}.hp`),
      combatStats: applyCombatStatsDelta(
        unit.combatStats,
        unitDelta.combatStats,
        `${path}.combatStats`,
      ),
      resources: {
        ap: applyResourceDelta(
          unit.resources.ap,
          unitDelta.resources?.ap,
          unitDelta.resourceMaximums?.ap,
          `${path}.resources.ap`,
        ),
        pp: applyResourceDelta(
          unit.resources.pp,
          unitDelta.resources?.pp,
          unitDelta.resourceMaximums?.pp,
          `${path}.resources.pp`,
        ),
        extraGauge: applyResourceDelta(
          unit.resources.extraGauge,
          unitDelta.resources?.extraGauge,
          unitDelta.resourceMaximums?.extraGauge,
          `${path}.resources.extraGauge`,
        ),
      },
      cooldowns: applyCooldownsDelta(unit.cooldowns, unitDelta.cooldowns),
      markers: applyMarkersDelta(unit.markers, unitDelta.markers),
      effects: applyEffectsDelta(unit.effects, unitDelta.effects),
      ...(charge !== undefined ? { charge } : {}),
    };
  });

  const transitionPath = `stateTransitions[${index}].delta.battle`;
  return {
    ...state,
    stateVersion: transition.stateVersionAfter,
    battleStatus:
      delta.battle?.battleStatus !== undefined
        ? applyValueChange(
            state.battleStatus,
            delta.battle.battleStatus,
            `${transitionPath}.battleStatus`,
          )
        : state.battleStatus,
    turnNumber:
      delta.battle?.turnNumber !== undefined
        ? applyValueChange(
            state.turnNumber,
            delta.battle.turnNumber,
            `${transitionPath}.turnNumber`,
          )
        : state.turnNumber,
    cycleNumber:
      delta.battle?.cycleNumber !== undefined
        ? applyValueChange(
            state.cycleNumber,
            delta.battle.cycleNumber,
            `${transitionPath}.cycleNumber`,
          )
        : state.cycleNumber,
    units,
    ...(state.formations !== undefined && delta.formations !== undefined
      ? {
          formations: applyFormationsDelta(
            state.formations,
            delta.formations,
            `stateTransitions[${index}].delta.formations`,
          ),
        }
      : {}),
  };
}

/**
 * `12_テスト戦略.md`「イベントのstateTransitionIndexが対応差分を指す」:
 * `events[].stateTransitionIndex`と`stateTransitions[].causedBySequence`の
 * 対応を双方向に検証する。
 *
 * 1. 順方向 — `event.stateTransitionIndex`が指す`stateTransitions`要素の
 *    `causedBySequence`が、参照元イベント自身の`sequence`と一致する。
 * 2. 逆方向 — `stateTransitions[i].causedBySequence`と同じ`sequence`を持つ
 *    イベントが`events`に公開されている場合（SUMMARYなどで原因イベントが
 *    非公開になることは許容する）、そのイベントの`stateTransitionIndex`が
 *    `i`を指す。順方向だけの検証では、「原因イベントは公開されているのに
 *    `stateTransitionIndex`が欠落・別indexを指す」壊れ方を見逃す
 *    （`stateTransitionIndex`を持たないイベントは単に読み飛ばすだけなので）。
 */
/** どのモードのレスポンスも、復元に使う部分は同じ形を持つ。 */
type RestorableResponse = Pick<
  BattleSimulationResponseBody,
  "initialState" | "events" | "stateTransitions"
>;

function requireEventTransitionIndexConsistency(body: RestorableResponse): void {
  for (const event of body.events) {
    if (event.stateTransitionIndex === undefined) {
      continue;
    }
    const transition = body.stateTransitions[event.stateTransitionIndex];
    if (transition === undefined) {
      throw new Error(
        `event(sequence=${event.sequence}).stateTransitionIndex (${event.stateTransitionIndex}) is out of range for stateTransitions (length ${body.stateTransitions.length})`,
      );
    }
    if (transition.causedBySequence !== event.sequence) {
      throw new Error(
        `event(sequence=${event.sequence}).stateTransitionIndex points to a transition caused by sequence ${transition.causedBySequence}, not itself`,
      );
    }
  }

  const eventsBySequence = new Map(body.events.map((event) => [event.sequence, event]));
  body.stateTransitions.forEach((transition, index) => {
    const causingEvent = eventsBySequence.get(transition.causedBySequence);
    if (causingEvent === undefined) {
      // The causing event is not published at this logLevel — allowed
      // (`10_API設計.md`「SUMMARYで原因イベントが非公開でも、causedBySequenceは
      // 元のイベント連番を保持する」）。
      return;
    }
    if (causingEvent.stateTransitionIndex !== index) {
      throw new Error(
        `stateTransitions[${index}] is caused by sequence ${transition.causedBySequence}, but that published event's stateTransitionIndex is ${String(causingEvent.stateTransitionIndex)}, not ${index}`,
      );
    }
  });
}

function reconstructFinalState(body: RestorableResponse): BattleStateResponseBody {
  requireEventTransitionIndexConsistency(body);
  return body.stateTransitions.reduce(applyDelta, body.initialState);
}

/**
 * `SCN-BTL-001`のlethal-damageシナリオ(#10 acceptance相当)をHTTP経由で
 * 実行する。攻撃側が1撃で防御側を撃破するため、HP/AP変化と撃破の両方を含む
 * `stateTransitions`が得られる。
 */
async function runLethalScenario(): Promise<BattleSimulationResponseBody> {
  const skillId = "SKL_LETHAL";
  const effectActionId = "ACT_LETHAL";
  const attackerUnit: UnitDefinition = {
    ...unitDefinition("UNIT_ATK"),
    baseStats: { ...unitDefinition("UNIT_ATK").baseStats, maximumAp: 1, attack: 999 },
    activeSkillDefinitionIds: [createSkillDefinitionId(skillId)],
  };
  const defenderUnit: UnitDefinition = {
    ...unitDefinition("UNIT_DEF"),
    baseStats: { ...unitDefinition("UNIT_DEF").baseStats, maximumHp: 10, defense: 0 },
  };
  const units = new Map([
    [createUnitDefinitionId("UNIT_ATK"), attackerUnit],
    [createUnitDefinitionId("UNIT_DEF"), defenderUnit],
  ]);
  const skills = new Map([
    [createSkillDefinitionId(skillId), attackSkill(skillId, effectActionId)],
    [createSkillDefinitionId("SKL_EX"), exSkillDefinition("SKL_EX")],
  ]);
  const effectActions = new Map([
    [createEffectActionDefinitionId(effectActionId), damageEffectAction(effectActionId)],
  ]);

  const useCase: SimulateBattleUseCasePort = {
    execute: (request: BattleSimulationRequestBody, context: SimulationExecutionContext) =>
      Promise.resolve(
        new SimulateBattleUseCase({
          battleCatalog: new FakeBattleCatalog(units, skills, effectActions),
          battleIdGenerator: new FixedBattleIdGenerator(["B_1"]),
          randomSourceFactory: new SequenceRandomSourceFactory([0.99]),
          clock: new ManualClock(Date.now()),
        }).execute(toSimulateBattleCommand(request), context),
      ),
  };
  const app: FastifyInstance = await buildServer(useCase);

  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/battle-simulations",
      payload: {
        allyFormation: {
          units: [{ unitDefinitionId: "UNIT_ATK", position: { column: 0, row: "FRONT" } }],
          memoryDefinitionIds: [],
        },
        enemyFormation: {
          units: [{ unitDefinitionId: "UNIT_DEF", position: { column: 0, row: "FRONT" } }],
          memoryDefinitionIds: [],
        },
        turnLimit: 5,
        options: { logLevel: "DETAILED" },
      },
    });
    if (response.statusCode !== 200) {
      throw new Error(`expected 200, got ${response.statusCode}: ${response.body}`);
    }
    return response.json<BattleSimulationResponseBody>();
  } finally {
    await app.close();
  }
}

/** 撤退・編成終了時の解除・ブレイク・出撃をすべて含む複合戦術演習を、HTTP経由で実行する。 */
async function runCombinedExerciseScenario(): Promise<CombinedExerciseResponseBody> {
  const useCase = new SimulateCombinedExerciseUseCase({
    battleCatalog: combinedExerciseCatalog(),
    battleIdGenerator: new FixedBattleIdGenerator(["B_1"]),
    randomSourceFactory: new SequenceRandomSourceFactory(Array.from({ length: 500 }, () => 0.5)),
    clock: new ManualClock(0),
  });
  const combinedExerciseUseCase: SimulateCombinedExerciseUseCasePort = {
    executeCombinedExercise: (request, context) =>
      Promise.resolve(useCase.execute(toSimulateCombinedExerciseCommand(request), context)),
  };
  const app = await buildServer(
    { execute: () => Promise.reject(new Error("not used in this scenario")) },
    { combinedExerciseUseCase },
  );
  const formation = (...unitIds: readonly string[]) => ({
    units: unitIds.map((unitDefinitionId, column) => ({
      unitDefinitionId,
      position: { column, row: "FRONT" },
    })),
    memoryDefinitionIds: [],
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/combined-exercise-simulations",
      payload: {
        allyFormations: [
          formation("UNIT_DEBUFFER", "UNIT_STRIKER"),
          formation("UNIT_STRIKER"),
          formation("UNIT_ALLY", "UNIT_STRIKER"),
        ],
        encounterId: PASSIVE_ENCOUNTER,
        options: { logLevel: "DETAILED" },
      },
    });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<CombinedExerciseResponseBody>();
  } finally {
    await app.close();
  }
}

/**
 * R-EFF-10 (EFF-004): 「実際のEffectSequence
 * → HTTP応答 → 独立Reducer復元を通すシナリオ」として、`APPLY_MARKER`を持つ
 * ACTION stepを実HTTPパイプライン（`SimulateBattleUseCase` → Response Mapper →
 * `stateTransitions`）経由で発行し、`finalState.units[].markers`と
 * `stateTransitions[].delta.units[].markers`の両方を実際に埋めるシナリオ。
 */
async function runMarkerScenario(): Promise<BattleSimulationResponseBody> {
  const skillId = "SKL_MARK";
  const effectActionId = "ACT_MARK";
  const attackerUnit: UnitDefinition = {
    ...unitDefinition("UNIT_MARKER_ATK"),
    baseStats: { ...unitDefinition("UNIT_MARKER_ATK").baseStats, maximumAp: 1 },
    activeSkillDefinitionIds: [createSkillDefinitionId(skillId)],
  };
  const defenderUnit: UnitDefinition = unitDefinition("UNIT_MARKER_DEF");
  const units = new Map([
    [createUnitDefinitionId("UNIT_MARKER_ATK"), attackerUnit],
    [createUnitDefinitionId("UNIT_MARKER_DEF"), defenderUnit],
  ]);
  const skills = new Map([
    [createSkillDefinitionId(skillId), attackSkill(skillId, effectActionId)],
    [createSkillDefinitionId("SKL_EX"), exSkillDefinition("SKL_EX")],
  ]);
  const effectActions = new Map([
    [createEffectActionDefinitionId(effectActionId), markerEffectAction(effectActionId)],
  ]);

  const useCase: SimulateBattleUseCasePort = {
    execute: (request: BattleSimulationRequestBody, context: SimulationExecutionContext) =>
      Promise.resolve(
        new SimulateBattleUseCase({
          battleCatalog: new FakeBattleCatalog(units, skills, effectActions),
          battleIdGenerator: new FixedBattleIdGenerator(["B_1"]),
          randomSourceFactory: new SequenceRandomSourceFactory([0.99]),
          clock: new ManualClock(Date.now()),
        }).execute(toSimulateBattleCommand(request), context),
      ),
  };
  const app: FastifyInstance = await buildServer(useCase);

  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/battle-simulations",
      payload: {
        allyFormation: {
          units: [{ unitDefinitionId: "UNIT_MARKER_ATK", position: { column: 0, row: "FRONT" } }],
          memoryDefinitionIds: [],
        },
        enemyFormation: {
          units: [{ unitDefinitionId: "UNIT_MARKER_DEF", position: { column: 0, row: "FRONT" } }],
          memoryDefinitionIds: [],
        },
        turnLimit: 1,
        options: { logLevel: "DETAILED" },
      },
    });
    if (response.statusCode !== 200) {
      throw new Error(`expected 200, got ${response.statusCode}: ${response.body}`);
    }
    return response.json<BattleSimulationResponseBody>();
  } finally {
    await app.close();
  }
}

/**
 * Issue #230: `UT-R-SKL-06-040`〜`051`はDomain層（`resolveSkillOrder`/
 * `applyEffectActionGroups`）だけを検証しており、ACTIONのcombined
 * `stepCondition`（step-wide gate）/`targetCondition`（per-target filter）が
 * 実HTTPパイプライン（`SimulateBattleUseCase` → Response Mapper →
 * `stateTransitions`）を経由してもHP/Markerの`StateDelta`を正しく生成し、
 * `stateTransitions`だけからの独立Reducer復元（`reconstructFinalState`）が
 * `finalState`と一致することを検証するシナリオ。2体の敵のうち先頭の1体にだけ
 * Markerを付与した後、`stepCondition: TARGET_SET_COUNT`（両者生存、gate true）
 * と`targetCondition: TARGET_HAS_MARKER`（Markerを持つ対象だけ、filter）を
 * 併用するACTIONでダメージを与える — Markerを持つ敵だけがHPダメージを受け、
 * 持たない敵は無傷のままであることまで確認する。
 */
async function runCombinedConditionScenario(): Promise<BattleSimulationResponseBody> {
  const skillId = "SKL_COMBINED_COND";
  const markerActionId = "ACT_COMBINED_MARK";
  const damageActionId = "ACT_COMBINED_DAMAGE";
  const attackerUnit: UnitDefinition = {
    ...unitDefinition("UNIT_COMBINED_ATK"),
    baseStats: { ...unitDefinition("UNIT_COMBINED_ATK").baseStats, maximumAp: 1 },
    activeSkillDefinitionIds: [createSkillDefinitionId(skillId)],
  };
  const enemy1: UnitDefinition = {
    ...unitDefinition("UNIT_COMBINED_ENEMY_1"),
    baseStats: { ...unitDefinition("UNIT_COMBINED_ENEMY_1").baseStats, maximumHp: 100, defense: 0 },
  };
  const enemy2: UnitDefinition = {
    ...unitDefinition("UNIT_COMBINED_ENEMY_2"),
    baseStats: { ...unitDefinition("UNIT_COMBINED_ENEMY_2").baseStats, maximumHp: 100, defense: 0 },
  };
  const units = new Map([
    [createUnitDefinitionId("UNIT_COMBINED_ATK"), attackerUnit],
    [createUnitDefinitionId("UNIT_COMBINED_ENEMY_1"), enemy1],
    [createUnitDefinitionId("UNIT_COMBINED_ENEMY_2"), enemy2],
  ]);
  const oneBindingId = createTargetBindingId("TGT_ONE");
  const allBindingId = createTargetBindingId("TGT_ALL");
  const allTarget = { kind: "BINDING" as const, targetBindingId: allBindingId };
  const combinedSkill: SkillDefinition = {
    skillDefinitionId: createSkillDefinitionId(skillId),
    skillType: "AS",
    cost: { resource: "AP", amount: 1 },
    activationCondition: { kind: "TRUE" },
    triggers: [],
    counterUpdates: [],
    resolution: {
      kind: "IMMEDIATE",
      targetBindings: [
        {
          targetBindingId: oneBindingId,
          selector: {
            kind: "SELECT",
            side: "ENEMY",
            count: 1,
            filters: [],
            order: ["DEFAULT"],
            includeDefeated: false,
          },
        },
        {
          targetBindingId: allBindingId,
          selector: {
            kind: "SELECT",
            side: "ENEMY",
            count: "ALL",
            filters: [],
            order: ["DEFAULT"],
            includeDefeated: false,
          },
        },
      ],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: oneBindingId },
          actions: [{ effectActionDefinitionId: createEffectActionDefinitionId(markerActionId) }],
        },
        {
          kind: "ACTION",
          // step-wide gate（CAP_EFFECT_STEP_SET_CONDITION）: 両者生存していなければstep全体をskipする。
          stepCondition: {
            kind: "TARGET_SET_COUNT",
            target: allTarget,
            countOf: "ALIVE",
            op: "GTE",
            value: 2,
          },
          // per-target filter（CAP_EFFECT_STEP_CONDITION）: Markerを持つ対象だけへダメージを適用する。
          targetCondition: {
            kind: "TARGET_HAS_MARKER",
            target: allTarget,
            markerId: createMarkerId("MARKER_STATE_RESTORE_TEST"),
          },
          target: allTarget,
          actions: [{ effectActionDefinitionId: createEffectActionDefinitionId(damageActionId) }],
        },
      ],
    },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {
      priorityAttack: false,
      simultaneousActivationLimited: false,
      exclusiveActivationGroupId: null,
      accuracy: { guaranteedHit: false },
      piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
    },
    metadata: { displayName: "CombinedCond", tags: [] },
  };
  const skills = new Map([
    [createSkillDefinitionId(skillId), combinedSkill],
    [createSkillDefinitionId("SKL_EX"), exSkillDefinition("SKL_EX")],
  ]);
  const effectActions = new Map([
    [createEffectActionDefinitionId(markerActionId), markerEffectAction(markerActionId)],
    [createEffectActionDefinitionId(damageActionId), damageEffectAction(damageActionId)],
  ]);

  const useCase: SimulateBattleUseCasePort = {
    execute: (request: BattleSimulationRequestBody, context: SimulationExecutionContext) =>
      Promise.resolve(
        new SimulateBattleUseCase({
          battleCatalog: new FakeBattleCatalog(units, skills, effectActions),
          battleIdGenerator: new FixedBattleIdGenerator(["B_1"]),
          randomSourceFactory: new SequenceRandomSourceFactory([0.99]),
          clock: new ManualClock(Date.now()),
        }).execute(toSimulateBattleCommand(request), context),
      ),
  };
  const app: FastifyInstance = await buildServer(useCase);

  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/battle-simulations",
      payload: {
        allyFormation: {
          units: [{ unitDefinitionId: "UNIT_COMBINED_ATK", position: { column: 0, row: "FRONT" } }],
          memoryDefinitionIds: [],
        },
        enemyFormation: {
          units: [
            { unitDefinitionId: "UNIT_COMBINED_ENEMY_1", position: { column: 0, row: "FRONT" } },
            { unitDefinitionId: "UNIT_COMBINED_ENEMY_2", position: { column: 1, row: "FRONT" } },
          ],
          memoryDefinitionIds: [],
        },
        turnLimit: 1,
        options: { logLevel: "DETAILED" },
      },
    });
    if (response.statusCode !== 200) {
      throw new Error(`expected 200, got ${response.statusCode}: ${response.body}`);
    }
    return response.json<BattleSimulationResponseBody>();
  } finally {
    await app.close();
  }
}

/**
 * Issue #143: 防御側の`CUMULATIVE_DAMAGE_THRESHOLD`
 * counterUpdates PSが実際に閾値を跨ぐ一撃を受け、`RuntimeCounterChanged`を
 * 発行するシナリオ。実HTTPレスポンスの`details.valueChanged`が公開
 * OpenAPI schema（`valueChanged`必須）を満たすことを検証するために使う。
 */
async function runRuntimeCounterThresholdScenario(): Promise<BattleSimulationResponseBody> {
  const skillId = "SKL_THRESHOLD_ATTACK";
  const effectActionId = "ACT_THRESHOLD_ATTACK";
  const passiveSkillId = "SKL_THRESHOLD_PS";
  const counterId = createRuntimeCounterId("CNT_THRESHOLD_TEST");
  const attackerUnit: UnitDefinition = {
    ...unitDefinition("UNIT_THRESHOLD_ATK"),
    baseStats: { ...unitDefinition("UNIT_THRESHOLD_ATK").baseStats, maximumAp: 1, attack: 500 },
    activeSkillDefinitionIds: [createSkillDefinitionId(skillId)],
  };
  const passiveSkill: SkillDefinition = {
    skillDefinitionId: createSkillDefinitionId(passiveSkillId),
    skillType: "PS",
    cost: { resource: "PP", amount: 1 },
    activationCondition: { kind: "TRUE" },
    triggers: [
      {
        eventType: "RuntimeCounterChanged",
        category: "FACT",
        sourceSelector: "SELF",
        targetSelector: "ANY",
        condition: {
          kind: "AND",
          conditions: [
            { kind: "EVENT_PAYLOAD", field: "counter", op: "EQ", value: counterId },
            { kind: "EVENT_PAYLOAD", field: "valueChanged", op: "EQ", value: true },
          ],
        },
      },
    ],
    counterUpdates: [
      {
        kind: "CUMULATIVE_DAMAGE_THRESHOLD",
        counter: counterId,
        scope: "SKILL_RUNTIME",
        trigger: {
          eventType: "DamageApplied",
          category: "FACT",
          sourceSelector: "ENEMY",
          targetSelector: "SELF",
          condition: { kind: "TRUE" },
        },
        maxHpRatio: 0.1,
      },
    ],
    resolution: { kind: "IMMEDIATE", targetBindings: [], steps: [] },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {
      priorityAttack: false,
      simultaneousActivationLimited: false,
      exclusiveActivationGroupId: null,
      accuracy: { guaranteedHit: false },
      piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
    },
    metadata: { displayName: "ThresholdPS", tags: [] },
  };
  const defenderUnit: UnitDefinition = {
    ...unitDefinition("UNIT_THRESHOLD_DEF"),
    baseStats: { ...unitDefinition("UNIT_THRESHOLD_DEF").baseStats, maximumHp: 1000, defense: 0 },
    passiveSkillDefinitionIds: [createSkillDefinitionId(passiveSkillId)],
  };
  const units = new Map([
    [createUnitDefinitionId("UNIT_THRESHOLD_ATK"), attackerUnit],
    [createUnitDefinitionId("UNIT_THRESHOLD_DEF"), defenderUnit],
  ]);
  const skills = new Map([
    [createSkillDefinitionId(skillId), attackSkill(skillId, effectActionId)],
    [createSkillDefinitionId("SKL_EX"), exSkillDefinition("SKL_EX")],
    [createSkillDefinitionId(passiveSkillId), passiveSkill],
  ]);
  const effectActions = new Map([
    [createEffectActionDefinitionId(effectActionId), damageEffectAction(effectActionId)],
  ]);

  const useCase: SimulateBattleUseCasePort = {
    execute: (request: BattleSimulationRequestBody, context: SimulationExecutionContext) =>
      Promise.resolve(
        new SimulateBattleUseCase({
          battleCatalog: new FakeBattleCatalog(units, skills, effectActions),
          battleIdGenerator: new FixedBattleIdGenerator(["B_1"]),
          randomSourceFactory: new SequenceRandomSourceFactory([0.99]),
          clock: new ManualClock(Date.now()),
        }).execute(toSimulateBattleCommand(request), context),
      ),
  };
  const app: FastifyInstance = await buildServer(useCase);

  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/battle-simulations",
      payload: {
        allyFormation: {
          units: [
            { unitDefinitionId: "UNIT_THRESHOLD_ATK", position: { column: 0, row: "FRONT" } },
          ],
          memoryDefinitionIds: [],
        },
        enemyFormation: {
          units: [
            { unitDefinitionId: "UNIT_THRESHOLD_DEF", position: { column: 0, row: "FRONT" } },
          ],
          memoryDefinitionIds: [],
        },
        turnLimit: 1,
        options: { logLevel: "DETAILED" },
      },
    });
    if (response.statusCode !== 200) {
      throw new Error(`expected 200, got ${response.statusCode}: ${response.body}`);
    }
    return response.json<BattleSimulationResponseBody>();
  } finally {
    await app.close();
  }
}

/**
 * G-09（M7-002A・Issue #255）: `MODIFY_RESOURCE_CAPACITY`
 * （`resource: HP`）を実HTTPパイプライン（`SimulateBattleUseCase` → Response Mapper →
 * `stateTransitions`）経由で解決し、`finalState.units[].hp.maximum`と
 * `stateTransitions[].delta.units[].hpMaximum`の両方を実際に埋めるシナリオ。
 */
async function runHpCapacityScenario(): Promise<BattleSimulationResponseBody> {
  const skillId = "SKL_MAX_HP_UP";
  const effectActionId = "ACT_MAX_HP_UP";
  const actorUnit: UnitDefinition = {
    ...unitDefinition("UNIT_CAPACITY_ACTOR"),
    baseStats: {
      ...unitDefinition("UNIT_CAPACITY_ACTOR").baseStats,
      maximumAp: 1,
      maximumHp: 1000,
    },
    activeSkillDefinitionIds: [createSkillDefinitionId(skillId)],
  };
  const enemyUnit: UnitDefinition = unitDefinition("UNIT_CAPACITY_ENEMY");
  const units = new Map([
    [createUnitDefinitionId("UNIT_CAPACITY_ACTOR"), actorUnit],
    [createUnitDefinitionId("UNIT_CAPACITY_ENEMY"), enemyUnit],
  ]);
  const skills = new Map([
    [createSkillDefinitionId(skillId), selfTargetedSkill(skillId, effectActionId)],
    [createSkillDefinitionId("SKL_EX"), exSkillDefinition("SKL_EX")],
  ]);
  const effectActions = new Map([
    [createEffectActionDefinitionId(effectActionId), hpCapacityEffectAction(effectActionId)],
  ]);

  const useCase: SimulateBattleUseCasePort = {
    execute: (request: BattleSimulationRequestBody, context: SimulationExecutionContext) =>
      Promise.resolve(
        new SimulateBattleUseCase({
          battleCatalog: new FakeBattleCatalog(units, skills, effectActions),
          battleIdGenerator: new FixedBattleIdGenerator(["B_1"]),
          randomSourceFactory: new SequenceRandomSourceFactory([0.99]),
          clock: new ManualClock(Date.now()),
        }).execute(toSimulateBattleCommand(request), context),
      ),
  };
  const app: FastifyInstance = await buildServer(useCase);

  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/battle-simulations",
      payload: {
        allyFormation: {
          units: [
            { unitDefinitionId: "UNIT_CAPACITY_ACTOR", position: { column: 0, row: "FRONT" } },
          ],
          memoryDefinitionIds: [],
        },
        enemyFormation: {
          units: [
            { unitDefinitionId: "UNIT_CAPACITY_ENEMY", position: { column: 0, row: "FRONT" } },
          ],
          memoryDefinitionIds: [],
        },
        turnLimit: 1,
        options: { logLevel: "DETAILED" },
      },
    });
    if (response.statusCode !== 200) {
      throw new Error(`expected 200, got ${response.statusCode}: ${response.body}`);
    }
    return response.json<BattleSimulationResponseBody>();
  } finally {
    await app.close();
  }
}

/** `action-phase-resolver.test.ts`のchargeSkillと同形（R-SKL-05）: 発動はチャージ開始とは別行動、`cooldown`は開始行動へ設定される。 */
function chargeSkill(id: string, effectActionId: string): SkillDefinition {
  return {
    skillDefinitionId: createSkillDefinitionId(id),
    skillType: "AS",
    cost: { resource: "AP", amount: 1 },
    activationCondition: { kind: "TRUE" },
    triggers: [],
    counterUpdates: [],
    resolution: {
      kind: "CHARGE",
      targetBindings: [],
      steps: [],
      chargeRelease: {
        targetBindings: [{ targetBindingId: createTargetBindingId("TGT_1"), selector: ENEMY_ALL }],
        steps: [
          {
            kind: "ACTION",
            stepCondition: { kind: "TRUE" },
            targetCondition: { kind: "TRUE" },
            target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_1") },
            actions: [{ effectActionDefinitionId: createEffectActionDefinitionId(effectActionId) }],
          },
        ],
      },
    },
    cooldown: { unit: "ACTION", count: 2 },
    traits: {
      priorityAttack: false,
      simultaneousActivationLimited: false,
      exclusiveActivationGroupId: null,
      accuracy: { guaranteedHit: false },
      piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
    },
    metadata: { displayName: "Charge", tags: [] },
  };
}

/**
 * `action-phase-resolver.test.ts`のUT-ACTION-PHASE-013と同じ配置(`maximumAp: 1`、
 * cooldown count 2)をHTTP経由で実行する。ChargeStarted→ChargeReleasedで
 * cooldown/chargeの両方が動くため、`stateTransitions`のcooldowns
 * (`EntityCollectionDelta`)とcharge(`ValueChange`)の両方を一度に検証できる。
 * charge解放行動自体がACTION単位クールタイムを1減らすため(R-SKL-04
 * COMPLETING)、finalStateには`remaining: 1`のcooldownが残る
 * （`setAtTurnNumber`が必須のままだと直列化に失敗しうるケース）。
 */
async function runChargeAndCooldownScenario(): Promise<BattleSimulationResponseBody> {
  const skillId = "SKL_CHARGE_CD";
  const effectActionId = "ACT_CHARGE_CD";
  const attackerUnit: UnitDefinition = {
    ...unitDefinition("UNIT_CHARGER"),
    baseStats: { ...unitDefinition("UNIT_CHARGER").baseStats, maximumAp: 1, attack: 30 },
    activeSkillDefinitionIds: [createSkillDefinitionId(skillId)],
  };
  const defenderUnit: UnitDefinition = {
    ...unitDefinition("UNIT_DEF"),
    baseStats: { ...unitDefinition("UNIT_DEF").baseStats, maximumHp: 1000, defense: 0 },
  };
  const units = new Map([
    [createUnitDefinitionId("UNIT_CHARGER"), attackerUnit],
    [createUnitDefinitionId("UNIT_DEF"), defenderUnit],
  ]);
  const skills = new Map([
    [createSkillDefinitionId(skillId), chargeSkill(skillId, effectActionId)],
    [createSkillDefinitionId("SKL_EX"), exSkillDefinition("SKL_EX")],
  ]);
  const effectActions = new Map([
    [createEffectActionDefinitionId(effectActionId), damageEffectAction(effectActionId)],
  ]);

  const useCase: SimulateBattleUseCasePort = {
    execute: (request: BattleSimulationRequestBody, context: SimulationExecutionContext) =>
      Promise.resolve(
        new SimulateBattleUseCase({
          battleCatalog: new FakeBattleCatalog(units, skills, effectActions),
          battleIdGenerator: new FixedBattleIdGenerator(["B_1"]),
          // AP recovers each turn, so the actor runs a charge-start/release
          // cycle in every one of the 3 turns — each release hit draws once
          // for its critical check (NORMAL mode). A few extra values are
          // supplied as headroom.
          randomSourceFactory: new SequenceRandomSourceFactory([0.99, 0.99, 0.99, 0.99, 0.99]),
          clock: new ManualClock(Date.now()),
        }).execute(toSimulateBattleCommand(request), context),
      ),
  };
  const app: FastifyInstance = await buildServer(useCase);

  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/battle-simulations",
      payload: {
        allyFormation: {
          units: [{ unitDefinitionId: "UNIT_CHARGER", position: { column: 0, row: "FRONT" } }],
          memoryDefinitionIds: [],
        },
        enemyFormation: {
          units: [{ unitDefinitionId: "UNIT_DEF", position: { column: 0, row: "FRONT" } }],
          memoryDefinitionIds: [],
        },
        turnLimit: 3,
        options: { logLevel: "DETAILED" },
      },
    });
    if (response.statusCode !== 200) {
      throw new Error(`expected 200, got ${response.statusCode}: ${response.body}`);
    }
    return response.json<BattleSimulationResponseBody>();
  } finally {
    await app.close();
  }
}

describe("HTTP response state restoration (independent Reducer)", () => {
  it("API-STATE-RESTORE-001 (10_API設計.md「差分の適用」/12_テスト戦略.md「独立した差分Reducer」): reconstructedFinalState built from the actual HTTP response's initialState + stateTransitions equals its finalState, for a battle with HP/AP/resource changes and a unit defeat", async () => {
    const body = await runLethalScenario();

    // Sanity: this scenario actually changes HP/AP and defeats the enemy —
    // otherwise the restoration below would trivially pass with no deltas.
    expect(body.result.outcome).toBe("ALLY_WIN");
    expect(body.stateTransitions.length).toBeGreaterThan(0);
    const enemyFinal = body.finalState!.units.find((u) => u.unitDefinitionId === "UNIT_DEF");
    expect(enemyFinal?.combatStatus).toBe("DEFEATED");
    expect(enemyFinal?.hp.current).toBe(0);

    const reconstructed = reconstructFinalState(body);
    expect(reconstructed).toEqual(body.finalState);

    // This lethal scenario exercises HitConfirmed/CriticalCheckResolved/
    // DamageCalculated/DamageApplied/UnitDefeated — event types the
    // turn-limit scenario in openapi.test.ts's API-OPENAPI-002 never
    // reaches — against the OpenAPI-published per-event `details` schema.
    const ajv = new Ajv({ strict: false });
    const validateDoc = ajv.compile(battleSimulationResponseDocSchema);
    expect(validateDoc(body), JSON.stringify(validateDoc.errors)).toBe(true);
  });

  it("API-STATE-RESTORE-007: a real RuntimeCounterChanged event's details include valueChanged and pass the published OpenAPI schema", async () => {
    const body = await runRuntimeCounterThresholdScenario();

    // Sanity: the hit actually crossed the threshold — otherwise this would
    // trivially pass without ever emitting RuntimeCounterChanged at all.
    const runtimeCounterChanged = body.events.find((e) => e.type === "RUNTIME_COUNTER_CHANGED");
    expect(runtimeCounterChanged).toBeDefined();
    expect(runtimeCounterChanged?.details).toMatchObject({ valueChanged: true, before: 0 });
    expect((runtimeCounterChanged?.details as { after: number }).after).toBeGreaterThan(0);

    const ajv = new Ajv({ strict: false });
    const validateDoc = ajv.compile(battleSimulationResponseDocSchema);
    expect(validateDoc(body), JSON.stringify(validateDoc.errors)).toBe(true);
  });

  it("API-STATE-RESTORE-006: a ChargeStarted->ChargeReleased scenario serializes successfully (an ACTION-unit cooldown surviving into finalState would otherwise violate the response schema's unconditional setAtTurnNumber requirement), and reconstructedFinalState built from stateTransitions alone (cooldowns/charge included) equals finalState", async () => {
    const body = await runChargeAndCooldownScenario();

    // Sanity: this scenario actually leaves an active ACTION-unit cooldown
    // and completes the charge lifecycle — otherwise the restoration below
    // would trivially pass with no cooldowns/charge deltas at all.
    const chargerFinal = body.finalState!.units.find((u) => u.unitDefinitionId === "UNIT_CHARGER");
    expect(chargerFinal?.cooldowns).toHaveLength(1);
    const cooldown = chargerFinal!.cooldowns[0]!;
    expect(cooldown.unit).toBe("ACTION");
    expect(cooldown.remaining).toBe(1);
    if (cooldown.unit !== "ACTION") {
      throw new Error("expected an ACTION-unit cooldown");
    }
    expect(typeof cooldown.setAtActionId).toBe("string");
    expect(chargerFinal?.charge).toBeUndefined(); // released by the end of the battle.
    const defenderFinal = body.finalState!.units.find((u) => u.unitDefinitionId === "UNIT_DEF");
    expect(defenderFinal?.hp.current).toBeLessThan(1000); // the charge release actually hit.

    const reconstructed = reconstructFinalState(body);
    expect(reconstructed).toEqual(body.finalState);

    // Also exercises COOLDOWN_STARTED/REDUCED and CHARGE_STARTED/RELEASED
    // against the OpenAPI-published per-event `details` schema.
    const ajv = new Ajv({ strict: false });
    const validateDoc = ajv.compile(battleSimulationResponseDocSchema);
    expect(validateDoc(body), JSON.stringify(validateDoc.errors)).toBe(true);
  });

  it("API-STATE-RESTORE-008 (R-EFF-10, EFF-004): a real APPLY_MARKER EffectAction produces MarkerApplied through the full HTTP pipeline, finalState.units[].markers is populated (not the always-empty array from before the Response Mapper mapped snapshot.markers), and reconstructedFinalState built from stateTransitions alone (markers included) equals finalState", async () => {
    const body = await runMarkerScenario();

    // Sanity: this scenario actually grants a Marker — otherwise the
    // restoration below would trivially pass with no markers deltas at all.
    const defenderFinal = body.finalState!.units.find(
      (u) => u.unitDefinitionId === "UNIT_MARKER_DEF",
    );
    expect(defenderFinal?.markers).toHaveLength(1);
    const marker = defenderFinal!.markers![0]!;
    expect(marker.markerId).toBe("MARKER_STATE_RESTORE_TEST");
    expect(marker.stackCount).toBe(1);
    expect(marker.stackMax).toBe(3);
    expect(typeof marker.markerInstanceId).toBe("string");

    const markerApplied = body.events.find((e) => e.type === "MARKER_APPLIED");
    expect(markerApplied).toBeDefined();

    const reconstructed = reconstructFinalState(body);
    expect(reconstructed).toEqual(body.finalState);

    const ajv = new Ajv({ strict: false });
    const validateDoc = ajv.compile(battleSimulationResponseDocSchema);
    expect(validateDoc(body), JSON.stringify(validateDoc.errors)).toBe(true);
  });

  it("API-STATE-RESTORE-009 (Issue #230 RES-004-CONDITION-SCOPE): an ACTION combining stepCondition (TARGET_SET_COUNT gate) with targetCondition (TARGET_HAS_MARKER filter) applies damage only to the marked enemy through the full HTTP pipeline, and reconstructedFinalState built from stateTransitions alone (HP + markers) equals finalState", async () => {
    const body = await runCombinedConditionScenario();

    const markedEnemy = body.finalState!.units.find(
      (u) => u.unitDefinitionId === "UNIT_COMBINED_ENEMY_1",
    );
    const unmarkedEnemy = body.finalState!.units.find(
      (u) => u.unitDefinitionId === "UNIT_COMBINED_ENEMY_2",
    );
    // Sanity: the gate was satisfied (both enemies alive) and the filter
    // actually discriminated between them — otherwise the restoration below
    // would trivially pass with no meaningful HP/markers deltas at all.
    expect(markedEnemy?.markers).toHaveLength(1);
    expect(markedEnemy!.markers![0]!.markerId).toBe("MARKER_STATE_RESTORE_TEST");
    expect(markedEnemy?.hp.current).toBeLessThan(markedEnemy!.hp.maximum);
    expect(unmarkedEnemy?.markers ?? []).toHaveLength(0);
    expect(unmarkedEnemy?.hp.current).toBe(unmarkedEnemy!.hp.maximum);

    const reconstructed = reconstructFinalState(body);
    expect(reconstructed).toEqual(body.finalState);

    const ajv = new Ajv({ strict: false });
    const validateDoc = ajv.compile(battleSimulationResponseDocSchema);
    expect(validateDoc(body), JSON.stringify(validateDoc.errors)).toBe(true);
  });

  it("API-STATE-RESTORE-010 (G-09, M7-002A Issue #255): a real MODIFY_RESOURCE_CAPACITY(resource: HP) raises hp.maximum through the full HTTP pipeline, and reconstructedFinalState built from stateTransitions alone (hpMaximum included) equals finalState", async () => {
    const body = await runHpCapacityScenario();

    // Sanity: この経路が本当にHP上限を動かしている — 動いていなければ、下の復元は
    // 差分が1件も無いまま自明に成功してしまう。
    const actorFinal = body.finalState!.units.find(
      (u) => u.unitDefinitionId === "UNIT_CAPACITY_ACTOR",
    );
    const actorInitial = body.initialState.units.find(
      (u) => u.unitDefinitionId === "UNIT_CAPACITY_ACTOR",
    );
    expect(actorInitial?.hp.maximum).toBe(1000);
    expect(actorFinal?.hp.maximum).toBe(1500);
    // 最大HPの上昇は変更直前のHP割合を保って現在HPも増やす（R-ACTN-03）。満タンの
    // 1000/1000は1500/1500になり、その増加もstateTransitionsから復元できる。
    expect(actorFinal?.hp.current).toBe(1500);

    const combatStatChanged = body.events.find((e) => e.type === "COMBAT_STAT_CHANGED");
    expect(combatStatChanged).toBeDefined();
    // AP/PP/EXと違い、HP上限は`ResourceCapacityChanged`ではなく`CombatStatChanged`が
    // 差分を所有する（`08_ドメインイベント.md`「複合処理と状態差分の所有」）。
    expect(body.events.some((e) => e.type === "RESOURCE_CAPACITY_CHANGED")).toBe(false);
    expect(
      body.stateTransitions.some((t) =>
        Object.values(t.delta.units ?? {}).some((u) => u.hpMaximum !== undefined),
      ),
    ).toBe(true);

    const reconstructed = reconstructFinalState(body);
    expect(reconstructed).toEqual(body.finalState);

    const ajv = new Ajv({ strict: false });
    const validateDoc = ajv.compile(battleSimulationResponseDocSchema);
    expect(validateDoc(body), JSON.stringify(validateDoc.errors)).toBe(true);
  });

  it("API-STATE-RESTORE-002 (12_テスト戦略.md「差分を...抜く...と検証が失敗する」): rejects a stateTransitions array with a transition removed from the middle (breaks stateVersion continuity)", async () => {
    const body = await runLethalScenario();
    expect(body.stateTransitions.length).toBeGreaterThan(2);
    const withGap = {
      ...body,
      // `events` is cleared so this test isolates the stateVersion-continuity
      // check specifically; otherwise the now-mismatched
      // events[].stateTransitionIndex references would be rejected first
      // (also a correct rejection — API-STATE-RESTORE-005 exercises that
      // event/transition cross-reference invariant on its own).
      events: [],
      stateTransitions: [
        body.stateTransitions[0]!,
        // Drop index 1 — the next transition's stateVersionBefore no longer
        // continues from the reducer's current stateVersion.
        ...body.stateTransitions.slice(2),
      ],
    };

    expect(() => reconstructFinalState(withGap)).toThrow(/does not continue from/);
  });

  it("API-STATE-RESTORE-003 (12_テスト戦略.md「...逆順にする...と検証が失敗する」): rejects a reversed stateTransitions array", async () => {
    const body = await runLethalScenario();
    expect(body.stateTransitions.length).toBeGreaterThan(1);
    const reversed = {
      ...body,
      events: [],
      stateTransitions: [...body.stateTransitions].reverse(),
    };

    expect(() => reconstructFinalState(reversed)).toThrow(/does not continue from/);
  });

  it("API-STATE-RESTORE-004 (12_テスト戦略.md「...重複させると検証が失敗する」): rejects a stateTransitions array with a transition duplicated", async () => {
    const body = await runLethalScenario();
    expect(body.stateTransitions.length).toBeGreaterThan(0);
    const duplicated = {
      ...body,
      events: [],
      stateTransitions: [
        body.stateTransitions[0]!,
        body.stateTransitions[0]!,
        ...body.stateTransitions.slice(1),
      ],
    };

    expect(() => reconstructFinalState(duplicated)).toThrow(/does not continue from/);
  });

  it("API-STATE-RESTORE-013 [R-CEX-04, R-CEX-05, R-CEX-06]: a combined exercise response restores every moment from initialState and stateTransitions — withdrawals, removals at a formation's end, breaks and deployments — and its final state and score", async () => {
    const body = await runCombinedExerciseScenario();
    /** 指定した連番のイベントまでを適用した状態。 */
    const stateAfter = (sequence: number): BattleStateResponseBody =>
      body.stateTransitions
        .filter((transition) => transition.causedBySequence <= sequence)
        .reduce(applyDelta, body.initialState);
    const eventsOf = (type: string) => body.events.filter((event) => event.type === type);
    const unitIn = (state: BattleStateResponseBody, id: string): BattleUnitStateResponseBody =>
      state.units.find((unit) => unit.battleUnitId === id)!;
    const bossId = body.unitRoster.find((entry) => entry.boss)!.battleUnitId;
    const debuffsOn = (state: BattleStateResponseBody, id: string) =>
      unitIn(state, id).effects.filter((e) => e.effectDefinitionId === "ACT_DEBUFF");

    expect(reconstructFinalState(body)).toEqual(body.finalState);

    // 1編成目の終了: 撤退し、その編成が自分の行動で数えるデバフだけが敵から消える。
    const firstEnd = eventsOf("FORMATION_ENDED")[0]!;
    const beforeEnd = stateAfter(firstEnd.sequence - 1);
    const removals = eventsOf("EFFECT_EXPIRED").filter(
      (event) => (event.details as { reason: string }).reason === "SOURCE_FORMATION_ENDED",
    );
    expect(unitIn(beforeEnd, "ally:1").combatStatus).toBe("ACTIVE");
    // ボスは4ターン目のブレイクで効果を失うため、残っているのは5ターン目に付いた1件。
    expect(debuffsOn(beforeEnd, bossId)).toHaveLength(1);
    expect(unitIn(stateAfter(firstEnd.sequence), "ally:1").combatStatus).toBe("WITHDRAWN");
    expect(removals.length).toBeGreaterThan(0);
    expect(debuffsOn(stateAfter(removals.at(-1)!.sequence), bossId)).toEqual([]);

    // 2編成目の出撃: 盤面へ加わり、撤退した1編成目も状態に残る。
    const secondDeployment = eventsOf("FORMATION_DEPLOYED").find(
      (event) => (event.details as { formationNumber: number }).formationNumber === 2,
    )!;
    const deployed = stateAfter(secondDeployment.sequence);
    expect(deployed.formations?.ally.activeFormationNumber).toBe(2);
    expect(
      deployed.units.filter((unit) => unit.side === "ALLY").map((unit) => unit.formationNumber),
    ).toEqual([1, 1, 2]);

    // ブレイク: 復活の直後、ボスのHPは満タンに戻る。
    expect(body.result.breakCount).toBeGreaterThan(0);
    for (const revived of eventsOf("UNIT_REVIVED")) {
      const { hp } = unitIn(stateAfter(revived.sequence), bossId);
      expect(hp.current).toBe(hp.maximum);
    }

    // スコアとブレイク回数も、差分だけから結果の値に至る。
    const exercise = body.stateTransitions.reduce(
      (current, { delta }, index) => ({
        totalScore:
          delta.exercise?.totalScore === undefined
            ? current.totalScore
            : applyValueChange(current.totalScore, delta.exercise.totalScore, `${index}.score`),
        breakCount:
          delta.exercise?.breakCount === undefined
            ? current.breakCount
            : applyValueChange(current.breakCount, delta.exercise.breakCount, `${index}.breaks`),
      }),
      { totalScore: 0, breakCount: 0 },
    );
    expect(exercise).toEqual({
      totalScore: body.result.totalScore,
      breakCount: body.result.breakCount,
    });
  });

  it("API-STATE-RESTORE-011: rejects stateTransitions whose events[].stateTransitionIndex no longer points back to the transition it claims to have caused (12_テスト戦略.md「イベントのstateTransitionIndexが対応差分を指す」)", async () => {
    const body = await runLethalScenario();
    expect(body.stateTransitions.length).toBeGreaterThan(2);
    // Removing a middle transition, without also fixing up events[], leaves
    // later events' stateTransitionIndex pointing at the wrong transition.
    const withGap = {
      ...body,
      stateTransitions: [body.stateTransitions[0]!, ...body.stateTransitions.slice(2)],
    };

    expect(() => reconstructFinalState(withGap)).toThrow(/stateTransitionIndex/);
  });

  it("API-STATE-RESTORE-012: rejects a stateTransitions array where a transition's causedBySequence names a *published* event, but that event's own stateTransitionIndex was dropped (the reverse direction of the event<->transition cross-reference — a forward-only check misses this)", async () => {
    const body = await runLethalScenario();
    const ownerIndex = body.events.findIndex((event) => event.stateTransitionIndex !== undefined);
    expect(ownerIndex).toBeGreaterThanOrEqual(0);
    const owner = body.events[ownerIndex]!;
    // The transition still claims `causedBySequence: owner.sequence`, and
    // `owner` is still present in `events` (not hidden by logLevel) — but its
    // own `stateTransitionIndex` no longer points back. A reducer that only
    // walks events[] forward (event -> transition) never notices this,
    // because it simply skips events with no stateTransitionIndex to follow.
    const { stateTransitionIndex: _dropped, ...ownerWithoutIndex } = owner;
    const corrupted = {
      ...body,
      events: body.events.map((event, i) => (i === ownerIndex ? ownerWithoutIndex : event)),
    };

    expect(() => reconstructFinalState(corrupted)).toThrow(/stateTransitionIndex/);
  });

  it("API-STATE-RESTORE-005: rejects a transition whose ValueChange.before does not match the Reducer's tracked current value (a corrupted/out-of-order delta that version-continuity alone would not catch)", async () => {
    const body = await runLethalScenario();
    const hpTransitionIndex = body.stateTransitions.findIndex((t) =>
      Object.values(t.delta.units ?? {}).some((u) => u.hp !== undefined),
    );
    expect(hpTransitionIndex).toBeGreaterThanOrEqual(0);
    const original = body.stateTransitions[hpTransitionIndex]!;
    const [battleUnitId, unitDelta] = Object.entries(original.delta.units!).find(
      ([, u]) => u.hp !== undefined,
    )!;
    const corrupted = {
      ...body,
      stateTransitions: body.stateTransitions.map((t, i) =>
        i === hpTransitionIndex
          ? {
              ...t,
              delta: {
                ...t.delta,
                units: {
                  ...t.delta.units,
                  [battleUnitId]: {
                    ...unitDelta,
                    hp: { before: unitDelta.hp!.before + 999, after: unitDelta.hp!.after },
                  },
                },
              },
            }
          : t,
      ),
    };

    expect(() => reconstructFinalState(corrupted)).toThrow(/ValueChange\.before/);
  });
});
