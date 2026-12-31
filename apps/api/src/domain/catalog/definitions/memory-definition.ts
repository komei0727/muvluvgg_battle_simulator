import {
  createMemoryAcquisition,
  type MemoryAcquisition,
  type MemoryAcquisitionInput,
} from "./acquisition.js";
import { createMemoryDefinitionId, type MemoryDefinitionId } from "./catalog-ids.js";
import {
  createEffectSequence,
  type EffectSequence,
  type EffectSequenceInput,
} from "./effect-sequence.js";
import {
  createTriggerDefinition,
  type TriggerDefinition,
  type TriggerDefinitionInput,
} from "./trigger-definition.js";
import { deepFreeze } from "../../shared/deep-freeze.js";
import { DomainValidationError } from "../../shared/errors.js";
import {
  assertArray,
  assertBoolean,
  assertInteger,
  assertKnownKeys,
  assertString,
} from "../../shared/validate.js";

const TRIGGERED_EFFECT_ALLOWED_KEYS = ["trigger", "activationLimit", "effectSequence"] as const;
const ACTIVATION_LIMIT_ALLOWED_KEYS = [
  "maxPerBattle",
  "oncePerTriggerSkillUse",
  "sharedGroupId",
] as const;

/** R-MEM-06: 発動回数の制限。回数か、契機のスキル使用ごとの1回制限の少なくとも一方を持つ。 */
export interface MemoryActivationLimit {
  /** 1戦闘（総力戦・複合戦術演習では1編成の出撃）で発動できる回数。 */
  readonly maxPerBattle?: number;
  /** 契機のイベントが属するスキル使用1回につき、最初に成立した1回だけ発動する。 */
  readonly oncePerTriggerSkillUse: boolean;
  /** 同じメモリーの中で同じ値を持つ効果は、発動の実績を1つにまとめて数える。 */
  readonly sharedGroupId?: string;
}

export interface MemoryActivationLimitInput {
  readonly maxPerBattle?: number;
  readonly oncePerTriggerSkillUse?: boolean;
  readonly sharedGroupId?: string;
}

export interface TriggeredEffect {
  readonly trigger: TriggerDefinition;
  readonly activationLimit?: MemoryActivationLimit;
  readonly effectSequence: EffectSequence;
}

export interface TriggeredEffectInput {
  readonly trigger: TriggerDefinitionInput;
  readonly activationLimit?: MemoryActivationLimitInput;
  readonly effectSequence: EffectSequenceInput;
}

export interface MemoryDefinition {
  readonly memoryDefinitionId: MemoryDefinitionId;
  readonly triggeredEffects: readonly TriggeredEffect[];
  readonly metadata: {
    readonly displayName: string;
    readonly tags: readonly string[];
    readonly acquisition?: MemoryAcquisition;
  };
}

export interface MemoryDefinitionInput {
  readonly memoryDefinitionId: string;
  readonly triggeredEffects?: readonly TriggeredEffectInput[];
  readonly metadata: {
    readonly displayName: string;
    readonly tags?: readonly string[];
    readonly acquisition?: MemoryAcquisitionInput;
  };
}

function createActivationLimit(
  input: MemoryActivationLimitInput,
  path: string,
): MemoryActivationLimit {
  assertKnownKeys(input, ACTIVATION_LIMIT_ALLOWED_KEYS, path);
  const { maxPerBattle, oncePerTriggerSkillUse = false, sharedGroupId } = input;
  assertBoolean(oncePerTriggerSkillUse, `${path}.oncePerTriggerSkillUse`);
  if (maxPerBattle !== undefined) {
    assertInteger(maxPerBattle, `${path}.maxPerBattle`, { min: 1 });
  }
  if (maxPerBattle === undefined && !oncePerTriggerSkillUse) {
    throw new DomainValidationError(path, "must declare maxPerBattle or oncePerTriggerSkillUse");
  }
  if (sharedGroupId !== undefined) {
    assertString(sharedGroupId, `${path}.sharedGroupId`);
    if (sharedGroupId === "") {
      throw new DomainValidationError(`${path}.sharedGroupId`, "must not be empty");
    }
  }
  return {
    ...(maxPerBattle !== undefined ? { maxPerBattle } : {}),
    oncePerTriggerSkillUse,
    ...(sharedGroupId !== undefined ? { sharedGroupId } : {}),
  };
}

/** 1つの実績を共有する効果どうしで制限が違うと、どちらの回数で止まるかが定まらない。 */
function assertConsistentSharedGroups(
  triggeredEffects: readonly TriggeredEffect[],
  path: string,
): void {
  const byGroup = new Map<string, MemoryActivationLimit[]>();
  for (const { activationLimit } of triggeredEffects) {
    if (activationLimit?.sharedGroupId !== undefined) {
      const { sharedGroupId } = activationLimit;
      byGroup.set(sharedGroupId, [...(byGroup.get(sharedGroupId) ?? []), activationLimit]);
    }
  }
  for (const [sharedGroupId, limits] of byGroup) {
    const [first, ...rest] = limits;
    if (rest.length === 0) {
      throw new DomainValidationError(
        path,
        `sharedGroupId "${sharedGroupId}" must be shared by at least two triggeredEffects`,
      );
    }
    if (
      rest.some(
        (limit) =>
          limit.maxPerBattle !== first!.maxPerBattle ||
          limit.oncePerTriggerSkillUse !== first!.oncePerTriggerSkillUse,
      )
    ) {
      throw new DomainValidationError(
        path,
        `triggeredEffects sharing sharedGroupId "${sharedGroupId}" must declare the same limits`,
      );
    }
  }
}

export function createMemoryDefinition(
  input: MemoryDefinitionInput,
  path = "memory",
): MemoryDefinition {
  const memoryDefinitionId = createMemoryDefinitionId(
    input.memoryDefinitionId,
    `${path}.memoryDefinitionId`,
  );

  if (input.triggeredEffects !== undefined) {
    assertArray(input.triggeredEffects, `${path}.triggeredEffects`);
  }
  const triggeredEffects = (input.triggeredEffects ?? []).map((te, i) => {
    assertKnownKeys(te, TRIGGERED_EFFECT_ALLOWED_KEYS, `${path}.triggeredEffects[${i}]`);
    return {
      trigger: createTriggerDefinition(te.trigger, `${path}.triggeredEffects[${i}].trigger`),
      ...(te.activationLimit !== undefined
        ? {
            activationLimit: createActivationLimit(
              te.activationLimit,
              `${path}.triggeredEffects[${i}].activationLimit`,
            ),
          }
        : {}),
      effectSequence: createEffectSequence(
        te.effectSequence,
        `${path}.triggeredEffects[${i}].effectSequence`,
      ),
    };
  });
  if (triggeredEffects.length === 0) {
    throw new DomainValidationError(path, "must declare at least one triggeredEffect");
  }
  assertConsistentSharedGroups(triggeredEffects, `${path}.triggeredEffects`);

  const { acquisition } = input.metadata;
  return deepFreeze({
    memoryDefinitionId,
    triggeredEffects,
    metadata: {
      displayName: input.metadata.displayName,
      tags: input.metadata.tags ?? [],
      ...(acquisition === undefined
        ? {}
        : { acquisition: createMemoryAcquisition(acquisition, `${path}.metadata.acquisition`) }),
    },
  });
}
