import type { MemoryDefinition } from "../../catalog/definitions/memory-definition.js";
import type { Side } from "../../shared/side.js";
import type { BattleDefinitions } from "../model/battle-definitions.js";
import type { BattleUnit } from "../model/battle-unit.js";
import {
  createTriggerIndex,
  EMPTY_TRIGGER_INDEX,
  type TriggerIndexBuilder,
  type TriggerIndexes,
} from "./trigger-index.js";

/**
 * 戦闘の定義情報と、出撃中の編成のメモリー・照合索引をまとめた読み取り専用の引数（決定B70）。
 * `Battle`だけが所有し、出撃中の編成が変わらない限り同じものをターン・行動をまたいで使う。
 *
 * メモリーと索引は必ず同じ編成のものを組にする。片方だけを差し替えると、交代後のメモリー定義と
 * 旧編成の索引が混ざる。盤面の値や発動可否は持たせない。
 */
export interface BattleResolutionInputs extends BattleDefinitions {
  /** 未装備・交代待ちの陣営は空配列（決定B73）。 */
  readonly memoriesBySide: Readonly<Record<Side, readonly MemoryDefinition[]>>;
  readonly triggerIndexes: TriggerIndexes;
  /** 出撃した編成の索引も、戦闘開始時と同じ方法で作るために保持する。 */
  readonly buildTriggerIndex: TriggerIndexBuilder;
  /**
   * 複合戦術演習だけが持つ、出撃中の味方編成が出撃した通算ターン。`TURN_NUMBER`条件を
   * 編成内ターン数で評価するために使う（{@link conditionTurnNumber}）。
   */
  readonly formationStartTurn?: number;
}

/**
 * `TURN_NUMBER`条件が比べるターン番号。複合戦術演習では、敵味方のどちらのスキルでも
 * 編成内ターン数（通算ターン数 − 出撃したターン + 1）で評価する（R-CEX-03 #2・#3）。
 * イベント・期間・クールタイムは通算ターン数のままなので、条件評価へ渡す値だけをこれで求める。
 */
export function conditionTurnNumber(inputs: BattleResolutionInputs, turnNumber: number): number {
  return inputs.formationStartTurn === undefined
    ? turnNumber
    : turnNumber - inputs.formationStartTurn + 1;
}

/** 陣営1つ分の、出撃中の編成。 */
export interface DeployedFormation {
  readonly units: readonly BattleUnit[];
  readonly memories: readonly MemoryDefinition[];
}

/** 戦闘開始前に、両陣営の先発の編成から組み立てる（決定B66・B71）。 */
export function createBattleResolutionInputs(
  definitions: BattleDefinitions,
  unitsBySide: Readonly<Record<Side, readonly BattleUnit[]>>,
  buildTriggerIndex: TriggerIndexBuilder = createTriggerIndex,
): BattleResolutionInputs {
  const memoriesBySide = {
    ALLY: definitions.memoriesBySide?.ALLY ?? [],
    ENEMY: definitions.memoriesBySide?.ENEMY ?? [],
  };
  const { unitDefinitions, skillDefinitions } = definitions;
  const indexOf = (side: Side) =>
    buildTriggerIndex({
      side,
      units: unitsBySide[side],
      unitDefinitions,
      skillDefinitions,
      memories: memoriesBySide[side],
    });
  return {
    ...definitions,
    memoriesBySide,
    triggerIndexes: { ALLY: indexOf("ALLY"), ENEMY: indexOf("ENEMY") },
    buildTriggerIndex,
  };
}

/**
 * `side`の出撃中の編成を差し替える。もう一方の陣営のメモリーと索引は作り直さず再利用する。
 * `deployed`が`undefined`なら全滅して交代を待つ陣営として両方を空にし、旧編成への参照を外す。
 */
export function replaceDeployedFormation(
  inputs: BattleResolutionInputs,
  side: Side,
  deployed: DeployedFormation | undefined,
): BattleResolutionInputs {
  const { unitDefinitions, skillDefinitions, buildTriggerIndex } = inputs;
  const index =
    deployed === undefined
      ? EMPTY_TRIGGER_INDEX
      : buildTriggerIndex({ side, ...deployed, unitDefinitions, skillDefinitions });
  return {
    ...inputs,
    memoriesBySide: { ...inputs.memoriesBySide, [side]: deployed?.memories ?? [] },
    triggerIndexes: { ...inputs.triggerIndexes, [side]: index },
  };
}
