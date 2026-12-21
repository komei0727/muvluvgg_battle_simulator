import {
  createMemoryResolutionSource,
  probeTargetSelection,
  type ResolutionSource,
} from "./target-selection-policy.js";
import type { BattleDefinitions } from "../model/battle-definitions.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type {
  MemoryDefinitionId,
  SkillDefinitionId,
  TargetBindingId,
  UnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { SkillType } from "../../catalog/definitions/catalog-enums.js";
import type { EffectSequence } from "../../catalog/definitions/effect-sequence.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import type {
  TargetOrderEntry,
  TargetSelectorDefinition,
} from "../../catalog/definitions/target-selector-definition.js";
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

/** selectorの中（kind・filters・area・fallback）に現れる`TRIGGER_*`参照と束縛参照を集める。 */
function collectReferences(value: unknown): { trigger: boolean; bindings: Set<string> } {
  const found = { trigger: false, bindings: new Set<string>() };
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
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
  >;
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
): StatTargetResolution[] {
  const resolved = new Map<TargetBindingId, readonly BattleUnit[]>();
  const contextDependentBindings = new Set<string>();
  const results: StatTargetResolution[] = [];
  for (const binding of sequence.targetBindings) {
    const references = collectReferences(binding.selector);
    const contextDependent =
      references.trigger || [...references.bindings].some((id) => contextDependentBindings.has(id));
    const base = {
      ownerKind: owner.ownerKind,
      side: owner.side,
      ...owner.fields,
      sequence: kind,
      targetBindingId: binding.targetBindingId,
      orderKeys: binding.selector.order.map(orderKeyOf),
      contextDependent,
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

/**
 * 両陣営のスキル（AS・EX・PS）とメモリーのうち、能力値の順位（`HIGHEST_*`・`LOWEST_*`・
 * `FASTEST`・`SLOWEST`）で対象を選ぶ束縛を、`allUnits`の盤面で解決したら誰が選ばれるかを返す。
 * 対象選択は`resolveTargets`と同じ規則（同値の決め方を含む）で行い、乱数もStealthも消費しない。
 * 並びはユニット（`allUnits`の順、各ユニットはAS→EX→PSの定義順）、続いて味方・敵のメモリー。
 */
export function previewStatTargetResolutions(
  allUnits: readonly BattleUnit[],
  definitions: BattleDefinitions,
): readonly StatTargetResolution[] {
  const results: StatTargetResolution[] = [];
  for (const unit of allUnits) {
    const unitDefinition = definitions.unitDefinitions.get(unit.unitDefinitionId);
    if (unitDefinition === undefined) {
      continue;
    }
    const skillIds = [
      ...unitDefinition.activeSkillDefinitionIds,
      unitDefinition.extraSkillDefinitionId,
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
        results.push(...resolveSequence(sequence, kind, owner, allUnits, definitions));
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
          ),
        );
      });
    });
  }
  return results;
}
