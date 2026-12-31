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
import { assertArray, assertKnownKeys } from "../../shared/validate.js";

const TRIGGERED_EFFECT_ALLOWED_KEYS = ["trigger", "effectSequence"] as const;

export interface TriggeredEffect {
  readonly trigger: TriggerDefinition;
  readonly effectSequence: EffectSequence;
}

export interface TriggeredEffectInput {
  readonly trigger: TriggerDefinitionInput;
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
      effectSequence: createEffectSequence(
        te.effectSequence,
        `${path}.triggeredEffects[${i}].effectSequence`,
      ),
    };
  });
  if (triggeredEffects.length === 0) {
    throw new DomainValidationError(path, "must declare at least one triggeredEffect");
  }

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
