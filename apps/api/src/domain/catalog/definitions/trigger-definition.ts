import type { EventCategory } from "./catalog-enums.js";
import { findEventDefinition } from "./catalog-event-types.js";
import {
  createConditionDefinition,
  type ConditionDefinition,
  type ConditionDefinitionInput,
} from "./condition-definition.js";
import { DomainValidationError } from "../../shared/errors.js";
import { assertEnumValue, assertKnownKeys } from "../../shared/validate.js";

const EVENT_CATEGORIES = ["FACT", "TIMING"] as const;
const TRIGGER_ALLOWED_KEYS = [
  "eventType",
  "category",
  "sourceSelector",
  "targetSelector",
  "condition",
] as const;

/**
 * Attested across `08_ドメインイベント.md`/`14_Catalog定義スキーマ.md` examples
 * (自身=SELF, 味方=ALLY, 敵=ENEMY, ANY, EFFECT_OWNER). `eventType` が契機に使えるかは
 * Catalog全体の整合性検査（`trigger-integrity.ts`）が`catalog-event-types.ts`と照合する。
 *
 * `OTHER_ALLY` は「**他の**味方が〜した際に発動」（production 原文14件）を表す。
 * `ALLY` は所有者自身を含む陣営判定なので、これを使うと自分の行動が自分のPSを
 * 呼び、原文が明示的に除いている自己発動が起きる。
 */
const EVENT_SELECTORS = ["SELF", "ALLY", "OTHER_ALLY", "ENEMY", "ANY", "EFFECT_OWNER"] as const;

export interface TriggerDefinition {
  readonly eventType: string;
  readonly category: EventCategory;
  readonly sourceSelector: (typeof EVENT_SELECTORS)[number];
  readonly targetSelector: (typeof EVENT_SELECTORS)[number];
  readonly condition: ConditionDefinition;
}

export interface TriggerDefinitionInput {
  readonly eventType: string;
  /** 省略時はイベント定義から補う。宣言した値の食い違いは整合性検査が拒否する。 */
  readonly category?: string;
  readonly sourceSelector: string;
  readonly targetSelector: string;
  readonly condition?: ConditionDefinitionInput;
}

export function createTriggerDefinition(
  input: TriggerDefinitionInput,
  path: string,
): TriggerDefinition {
  assertKnownKeys(input, TRIGGER_ALLOWED_KEYS, path);
  if (input.eventType.length === 0) {
    throw new DomainValidationError(`${path}.eventType`, "must not be empty");
  }
  const category = input.category ?? definedCategory(input.eventType, path);
  assertEnumValue(category, EVENT_CATEGORIES, `${path}.category`);
  assertEnumValue(input.sourceSelector, EVENT_SELECTORS, `${path}.sourceSelector`);
  assertEnumValue(input.targetSelector, EVENT_SELECTORS, `${path}.targetSelector`);

  return {
    eventType: input.eventType,
    category,
    sourceSelector: input.sourceSelector,
    targetSelector: input.targetSelector,
    condition:
      input.condition === undefined
        ? { kind: "TRUE" }
        : createConditionDefinition(input.condition, `${path}.condition`, undefined),
  };
}

function definedCategory(eventType: string, path: string): EventCategory {
  const category = findEventDefinition(eventType)?.category;
  if (category === undefined || category === "DIAGNOSTIC") {
    throw new DomainValidationError(
      `${path}.eventType`,
      `"${eventType}" has no trigger category to infer; it is not an event a trigger can reference`,
    );
  }
  return category;
}
