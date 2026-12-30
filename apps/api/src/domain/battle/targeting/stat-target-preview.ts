import {
  createMemoryResolutionSource,
  firstStatOrderIndex,
  probeTargetSelection,
  statOrderValueOf,
  type ResolutionSource,
  type TargetSelectionDetail,
} from "./target-selection-policy.js";
import type { BattleDefinitions } from "../model/battle-definitions.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type {
  EffectActionDefinitionId,
  MemoryDefinitionId,
  SkillDefinitionId,
  TargetBindingId,
  UnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { SkillType } from "../../catalog/definitions/catalog-enums.js";
import type {
  EffectSequence,
  EffectStepDefinition,
} from "../../catalog/definitions/effect-sequence.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import type {
  TargetOrderEntry,
  TargetSelectorDefinition,
} from "../../catalog/definitions/target-selector-definition.js";
import { TRIGGER_TARGET_ORDER } from "../../catalog/definitions/trigger-context-needs.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { Side } from "../../shared/side.js";

/** 解決した束縛が属する`EffectSequence`。 */
export type StatTargetSequenceKind = "RESOLUTION" | "CHARGE_RELEASE" | "TRIGGERED_EFFECT";

/**
 * 能力値の順位で対象を選ぶ束縛1件を、その時点の盤面で解決した結果。
 * 契機の文脈に依存する束縛（`contextDependent`）は解決しないため、候補と選択を持たない。
 */
export interface StatTargetResolution {
  readonly ownerKind: "UNIT" | "MEMORY";
  readonly side: Side;
  readonly battleUnitId?: BattleUnitId;
  readonly unitDefinitionId?: UnitDefinitionId;
  readonly skillDefinitionId?: SkillDefinitionId;
  readonly skillType?: SkillType;
  readonly memoryDefinitionId?: MemoryDefinitionId;
  /** 陣営のメモリー指定の並び（0始まり）。 */
  readonly memoryIndex?: number;
  readonly sequence: StatTargetSequenceKind;
  /** メモリーの`triggeredEffects`の位置（0始まり）。 */
  readonly triggeredEffectIndex?: number;
  readonly targetBindingId: TargetBindingId;
  /** 元のselectorの`order`。パラメータ付きの要素は`kind`で表す。 */
  readonly orderKeys: readonly string[];
  readonly contextDependent: boolean;
  /** 選択を決めたselectorが絞り込んで並べた候補。 */
  readonly candidateUnitIds?: readonly BattleUnitId[];
  readonly selectedUnitIds?: readonly BattleUnitId[];
  /** 選択を決めたselectorのfallbackの深さ（元のselectorなら0）。 */
  readonly fallbackDepth?: number;
  /**
   * `candidateUnitIds`と同じ並びの、選択を決めたselectorの最初の能力値キー
   * （`candidateValueKey`）で比べた値。そのselectorが能力値で並べない場合は持たない。
   */
  readonly candidateValues?: readonly number[];
  /** `candidateValues`を比べたキー。`candidateValues`と同時に持つ。 */
  readonly candidateValueKey?: string;
  /**
   * 選択を決めたselectorが`candidateValueKey`より先に比べるキー（パラメータ付きは`kind`）。
   * 空でなければ候補の順はこれらが先に決めるため、`candidateValues`の差は選択の余裕にならない。
   * `candidateValues`と同時に持つ。
   */
  readonly precedingOrderKeys?: readonly string[];
  /** この束縛を対象にするACTION stepのEffectAction（定義順・重複なし）。 */
  readonly effectActionDefinitionIds: readonly EffectActionDefinitionId[];
  /**
   * 最初の行動までに、エンジンがこの束縛を実際に解決した結果（発生順）。
   * 開始時に発動していなければ空。観測を渡さずに求めた場合は持たない。
   */
  readonly openingSelections?: readonly OpeningTargetSelection[];
}

/** 開始時の処理で束縛1件を実際に解決した結果。 */
export interface OpeningTargetSelection {
  /** 戦闘開始時は0、1ターン目開始時は1。 */
  readonly turnNumber: number;
  readonly selectedUnitIds: readonly BattleUnitId[];
  readonly candidateUnitIds: readonly BattleUnitId[];
  /** `candidateUnitIds`と同じ並びの、解決した時点の値（{@link StatTargetResolution.candidateValues}と同じ規則）。 */
  readonly candidateValues?: readonly number[];
  readonly candidateValueKey?: string;
  readonly precedingOrderKeys?: readonly string[];
  readonly fallbackDepth: number;
}

/** PS・メモリーの束縛をエンジンが確定させた1件と、その持ち主。 */
export interface ObservedTargetSelection {
  readonly ownerKind: "UNIT" | "MEMORY";
  readonly side: Side;
  readonly battleUnitId?: BattleUnitId;
  readonly skillDefinitionId?: SkillDefinitionId;
  readonly memoryIndex?: number;
  readonly triggeredEffectIndex?: number;
  readonly sequence: StatTargetSequenceKind;
  readonly targetBindingId: TargetBindingId;
  readonly turnNumber: number;
  readonly selectedUnitIds: readonly BattleUnitId[];
  readonly detail: TargetSelectionDetail;
}

/** {@link ObservedTargetSelection}を発生順に受け取る観測者。 */
export interface TargetSelectionObserver {
  record(selection: ObservedTargetSelection): void;
}

interface CandidateValues {
  readonly candidateValues: readonly number[];
  readonly candidateValueKey: string;
  readonly precedingOrderKeys: readonly string[];
}

/**
 * 選択を決めたselectorの最初の能力値キーで、候補の値を並べる。それより先に比べるキーも返し、
 * 値の差が選択の余裕として読めるか（先行キーが無いか）を利用者が判断できるようにする。
 */
function candidateValuesOf(
  selector: TargetSelectorDefinition,
  candidates: readonly BattleUnit[],
): Partial<CandidateValues> {
  const index = firstStatOrderIndex(selector);
  if (index < 0) {
    return {};
  }
  const key = selector.order[index] as string;
  return {
    candidateValues: candidates.map((unit) => statOrderValueOf(key, unit)!),
    candidateValueKey: key,
    precedingOrderKeys: selector.order.slice(0, index).map(orderKeyOf),
  };
}

/**
 * 観測した選択は、候補をその時点の`BattleUnit`のまま持つ。値もその時点のものを読むため、
 * 後から盤面を見て計算し直すことにはならない。
 */
export function toOpeningTargetSelection(
  observed: ObservedTargetSelection,
): OpeningTargetSelection {
  return {
    turnNumber: observed.turnNumber,
    selectedUnitIds: observed.selectedUnitIds,
    candidateUnitIds: observed.detail.candidates.map((unit) => unit.battleUnitId),
    ...candidateValuesOf(observed.detail.decidingSelector, observed.detail.candidates),
    fallbackDepth: observed.detail.fallbackDepth,
  };
}

/** `ACTION` stepのうち`targetBindingId`を対象にするものの、EffectActionを定義順に集める。 */
function collectBindingEffectActions(
  steps: readonly EffectStepDefinition[],
  targetBindingId: TargetBindingId,
  found: EffectActionDefinitionId[],
): void {
  for (const step of steps) {
    switch (step.kind) {
      case "ACTION":
        if (step.target.kind === "BINDING" && step.target.targetBindingId === targetBindingId) {
          for (const action of step.actions) {
            if (!found.includes(action.effectActionDefinitionId)) {
              found.push(action.effectActionDefinitionId);
            }
          }
        }
        break;
      case "BRANCH":
        collectBindingEffectActions(step.thenSteps, targetBindingId, found);
        collectBindingEffectActions(step.elseSteps, targetBindingId, found);
        break;
      case "RANDOM_BRANCH":
        for (const branch of step.branches) {
          collectBindingEffectActions(branch.steps, targetBindingId, found);
        }
        break;
      case "REPEAT":
        collectBindingEffectActions(step.steps, targetBindingId, found);
        break;
    }
  }
}

const STAT_ORDER_KEY = /^(HIGHEST_|LOWEST_)|^(FASTEST|SLOWEST)$/;

function orderKeyOf(entry: TargetOrderEntry): string {
  return typeof entry === "string" ? entry : entry.kind;
}

/** fallbackも含め、能力値の順位で並べる`order`を持つか。 */
function hasStatOrder(selector: TargetSelectorDefinition): boolean {
  for (
    let current: TargetSelectorDefinition | undefined = selector;
    current !== undefined;
    current = current.fallback
  ) {
    if (current.order.some((entry) => typeof entry === "string" && STAT_ORDER_KEY.test(entry))) {
      return true;
    }
  }
  return false;
}

/** selectorの中（kind・filters・order・area・fallback）に現れる`TRIGGER_*`参照と束縛参照を集める。 */
function collectReferences(value: unknown): { trigger: boolean; bindings: Set<string> } {
  const found = { trigger: false, bindings: new Set<string>() };
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (node === TRIGGER_TARGET_ORDER) {
      found.trigger = true;
    }
    if (node === null || typeof node !== "object") {
      return;
    }
    const record = node as Record<string, unknown>;
    if (typeof record["kind"] === "string" && record["kind"].startsWith("TRIGGER_")) {
      found.trigger = true;
    }
    if (typeof record["targetBindingId"] === "string") {
      found.bindings.add(record["targetBindingId"]);
    }
    Object.values(record).forEach(walk);
  };
  walk(value);
  return found;
}

interface SequenceOwner {
  readonly ownerKind: "UNIT" | "MEMORY";
  readonly side: Side;
  readonly source: ResolutionSource;
  readonly fields: Omit<
    StatTargetResolution,
    | "ownerKind"
    | "side"
    | "sequence"
    | "targetBindingId"
    | "orderKeys"
    | "contextDependent"
    | "candidateUnitIds"
    | "selectedUnitIds"
    | "fallbackDepth"
    | "candidateValues"
    | "candidateValueKey"
    | "precedingOrderKeys"
    | "effectActionDefinitionIds"
    | "openingSelections"
  >;
}

/** `fallbackDepth`段たどったfallback（選択を決めたselector）。 */
function selectorAtDepth(
  selector: TargetSelectorDefinition,
  fallbackDepth: number,
): TargetSelectorDefinition {
  let current = selector;
  for (let depth = 0; depth < fallbackDepth && current.fallback !== undefined; depth += 1) {
    current = current.fallback;
  }
  return current;
}

/** 束縛1件の観測を、持ち主・`EffectSequence`・束縛の組で照合する。 */
function observationKey(
  entry: Pick<
    StatTargetResolution,
    | "ownerKind"
    | "side"
    | "battleUnitId"
    | "skillDefinitionId"
    | "memoryIndex"
    | "triggeredEffectIndex"
    | "sequence"
    | "targetBindingId"
  >,
): string {
  return entry.ownerKind === "UNIT"
    ? [
        "UNIT",
        entry.battleUnitId,
        entry.skillDefinitionId,
        entry.sequence,
        entry.targetBindingId,
      ].join("|")
    : [
        "MEMORY",
        entry.side,
        entry.memoryIndex,
        entry.triggeredEffectIndex,
        entry.sequence,
        entry.targetBindingId,
      ].join("|");
}

/**
 * 1つの`EffectSequence`の束縛を定義順に仮解決し、能力値の順位で選ぶものだけを返す。
 * 束縛は後続の束縛から参照されうるため、能力値順でないものも解決して引き継ぐ。
 */
function resolveSequence(
  sequence: EffectSequence,
  kind: StatTargetSequenceKind,
  owner: SequenceOwner,
  allUnits: readonly BattleUnit[],
  definitions: BattleDefinitions,
  observed: ReadonlyMap<string, readonly OpeningTargetSelection[]> | undefined,
): StatTargetResolution[] {
  const resolved = new Map<TargetBindingId, readonly BattleUnit[]>();
  const contextDependentBindings = new Set<string>();
  const results: StatTargetResolution[] = [];
  for (const binding of sequence.targetBindings) {
    const references = collectReferences(binding.selector);
    const contextDependent =
      references.trigger || [...references.bindings].some((id) => contextDependentBindings.has(id));
    const effectActionDefinitionIds: EffectActionDefinitionId[] = [];
    collectBindingEffectActions(sequence.steps, binding.targetBindingId, effectActionDefinitionIds);
    const identity = {
      ownerKind: owner.ownerKind,
      side: owner.side,
      ...owner.fields,
      sequence: kind,
      targetBindingId: binding.targetBindingId,
    };
    const base = {
      ...identity,
      orderKeys: binding.selector.order.map(orderKeyOf),
      contextDependent,
      effectActionDefinitionIds,
      ...(observed !== undefined
        ? { openingSelections: observed.get(observationKey(identity)) ?? [] }
        : {}),
    };
    if (contextDependent) {
      contextDependentBindings.add(binding.targetBindingId);
      if (hasStatOrder(binding.selector)) {
        results.push(base);
      }
      continue;
    }
    const probe = probeTargetSelection(
      binding.selector,
      owner.source,
      allUnits,
      resolved,
      undefined,
      definitions.unitDefinitions,
    );
    resolved.set(binding.targetBindingId, probe.selected);
    if (hasStatOrder(binding.selector)) {
      results.push({
        ...base,
        candidateUnitIds: probe.candidates.map((unit) => unit.battleUnitId),
        selectedUnitIds: probe.selected.map((unit) => unit.battleUnitId),
        fallbackDepth: probe.fallbackDepth,
        ...candidateValuesOf(
          selectorAtDepth(binding.selector, probe.fallbackDepth),
          probe.candidates,
        ),
      });
    }
  }
  return results;
}

function skillSequences(
  skill: SkillDefinition,
): readonly { readonly kind: StatTargetSequenceKind; readonly sequence: EffectSequence }[] {
  const resolution = skill.resolution;
  return resolution.kind === "CHARGE"
    ? [
        { kind: "RESOLUTION", sequence: resolution },
        { kind: "CHARGE_RELEASE", sequence: resolution.chargeRelease },
      ]
    : [{ kind: "RESOLUTION", sequence: resolution }];
}

function groupObservations(
  observed: readonly ObservedTargetSelection[],
): ReadonlyMap<string, readonly OpeningTargetSelection[]> {
  const grouped = new Map<string, OpeningTargetSelection[]>();
  for (const selection of observed) {
    const key = observationKey(selection);
    const list = grouped.get(key) ?? [];
    list.push(toOpeningTargetSelection(selection));
    grouped.set(key, list);
  }
  return grouped;
}

/**
 * 両陣営のスキル（AS・EX・PS）とメモリーのうち、能力値の順位（`HIGHEST_*`・`LOWEST_*`・
 * `FASTEST`・`SLOWEST`）で対象を選ぶ束縛を、`allUnits`の盤面で解決したら誰が選ばれるかを返す。
 * 対象選択は`resolveTargets`と同じ規則（同値の決め方を含む）で行い、乱数もStealthも消費しない。
 * 並びはユニット（`allUnits`の順、各ユニットはAS→EX→PSの定義順）、続いて味方・敵のメモリー。
 * `observed`（開始時の処理でエンジンが確定させた選択、発生順）を渡すと、各束縛に
 * `openingSelections`を添える。
 */
export function previewStatTargetResolutions(
  allUnits: readonly BattleUnit[],
  definitions: BattleDefinitions,
  observed?: readonly ObservedTargetSelection[],
): readonly StatTargetResolution[] {
  const observedByKey = observed === undefined ? undefined : groupObservations(observed);
  const results: StatTargetResolution[] = [];
  for (const unit of allUnits) {
    const unitDefinition = definitions.unitDefinitions.get(unit.unitDefinitionId);
    if (unitDefinition === undefined) {
      continue;
    }
    const skillIds = [
      ...unitDefinition.activeSkillDefinitionIds,
      ...(unitDefinition.extraSkillDefinitionId === undefined
        ? []
        : [unitDefinition.extraSkillDefinitionId]),
      ...unitDefinition.passiveSkillDefinitionIds,
    ];
    for (const skillId of skillIds) {
      const skill = definitions.skillDefinitions.get(skillId);
      if (skill === undefined) {
        continue;
      }
      const owner: SequenceOwner = {
        ownerKind: "UNIT",
        side: unit.side,
        source: unit,
        fields: {
          battleUnitId: unit.battleUnitId,
          unitDefinitionId: unit.unitDefinitionId,
          skillDefinitionId: skill.skillDefinitionId,
          skillType: skill.skillType,
        },
      };
      for (const { kind, sequence } of skillSequences(skill)) {
        results.push(
          ...resolveSequence(sequence, kind, owner, allUnits, definitions, observedByKey),
        );
      }
    }
  }
  for (const side of ["ALLY", "ENEMY"] as const) {
    const memories = definitions.memoriesBySide?.[side] ?? [];
    memories.forEach((memory, memoryIndex) => {
      memory.triggeredEffects.forEach((triggered, triggeredEffectIndex) => {
        const owner: SequenceOwner = {
          ownerKind: "MEMORY",
          side,
          source: createMemoryResolutionSource(side),
          fields: {
            memoryDefinitionId: memory.memoryDefinitionId,
            memoryIndex,
            triggeredEffectIndex,
          },
        };
        results.push(
          ...resolveSequence(
            triggered.effectSequence,
            "TRIGGERED_EFFECT",
            owner,
            allUnits,
            definitions,
            observedByKey,
          ),
        );
      });
    });
  }
  return results;
}
