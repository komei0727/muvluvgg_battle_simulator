import {
  createAttackKey,
  createTargetBindingId,
  type AttackKey,
  type TargetBindingId,
} from "./catalog-ids.js";
import type { TargetBindingScope } from "./references.js";
import { DomainValidationError } from "../../shared/errors.js";
import { assertArray, assertEnumValue, assertKnownKeys } from "../../shared/validate.js";

/**
 * 攻撃の種別。実際に選ばれた人数からは推定しない — 範囲攻撃が1体にしか当たらない場合も
 * 範囲攻撃のままであり、複数体指定とは起点の決まり方が異なるため。
 */
export const ATTACK_TYPES = ["SINGLE", "MULTIPLE", "RANGE"] as const;
export type AttackType = (typeof ATTACK_TYPES)[number];

const BINDING_ORIGIN_KINDS = ["BINDING", "FIRST_OF_BINDING"] as const;
/**
 * 契機が指す1体をそのまま起点にする参照。束縛へ置き換えると、解決する時点・戦闘不能の扱い・
 * 元スキルの対象順という契機の情報が失われるため、DAMAGE参照と同じ語彙で指す。
 * 複数体になり得る`TRIGGER_TARGET`は起点にできない。
 */
const TRIGGER_ORIGIN_KINDS = [
  "TRIGGER_SOURCE",
  "TRIGGER_TARGET_SINGLE",
  "TRIGGER_PRIMARY_TARGET",
] as const;
const ATTACK_ORIGIN_KINDS = [...BINDING_ORIGIN_KINDS, ...TRIGGER_ORIGIN_KINDS] as const;

/** 攻撃の起点となる1体の指定。`FIRST_OF_BINDING`は選択順（適用順ではない）の先頭を指す。 */
export type AttackOrigin =
  | {
      readonly kind: (typeof BINDING_ORIGIN_KINDS)[number];
      readonly targetBindingId: TargetBindingId;
    }
  | { readonly kind: (typeof TRIGGER_ORIGIN_KINDS)[number] };

export interface AttackDefinition {
  readonly attackKey: AttackKey;
  readonly attackType: AttackType;
  readonly origin: AttackOrigin;
}

export interface AttackDefinitionInput {
  readonly attackKey: string;
  readonly attackType: string;
  readonly origin: { readonly kind: string; readonly targetBindingId?: string };
}

const ATTACK_DEFINITION_ALLOWED_KEYS = ["attackKey", "attackType", "origin"] as const;
const ATTACK_ORIGIN_ALLOWED_KEYS = ["kind", "targetBindingId"] as const;

function requireField<T>(value: T | undefined, path: string): T {
  if (value === undefined) {
    throw new DomainValidationError(path, "is required");
  }
  return value;
}

function createAttackOrigin(
  input: AttackDefinitionInput["origin"],
  path: string,
  bindings: TargetBindingScope,
): AttackOrigin {
  assertKnownKeys(input, ATTACK_ORIGIN_ALLOWED_KEYS, path);
  const kind = requireField(input.kind, `${path}.kind`);
  assertEnumValue(kind, ATTACK_ORIGIN_KINDS, `${path}.kind`);
  const idPath = `${path}.targetBindingId`;
  if (kind !== "BINDING" && kind !== "FIRST_OF_BINDING") {
    if (input.targetBindingId !== undefined) {
      throw new DomainValidationError(idPath, `must not be set when kind is "${kind}"`);
    }
    return { kind };
  }
  const targetBindingId = createTargetBindingId(
    requireField(input.targetBindingId, idPath),
    idPath,
  );
  if (!bindings.has(targetBindingId)) {
    throw new DomainValidationError(
      idPath,
      `targetBindingId "${targetBindingId}" is not declared in this EffectSequence`,
    );
  }
  return { kind, targetBindingId };
}

/** `EffectSequence.attacks`。種別・起点と実際の対象との整合は、カタログ全体の検証で確かめる。 */
export function createAttackDefinitions(
  inputs: readonly AttackDefinitionInput[],
  path: string,
  bindings: TargetBindingScope,
): readonly AttackDefinition[] {
  assertArray(inputs, path);
  const seen = new Set<AttackKey>();
  return inputs.map((input, index) => {
    const attackPath = `${path}[${index}]`;
    assertKnownKeys(input, ATTACK_DEFINITION_ALLOWED_KEYS, attackPath);
    const attackKey = createAttackKey(
      requireField(input.attackKey, `${attackPath}.attackKey`),
      `${attackPath}.attackKey`,
    );
    if (seen.has(attackKey)) {
      throw new DomainValidationError(
        `${attackPath}.attackKey`,
        `duplicate attackKey "${attackKey}" within this EffectSequence`,
      );
    }
    seen.add(attackKey);
    const attackType = requireField(input.attackType, `${attackPath}.attackType`);
    assertEnumValue(attackType, ATTACK_TYPES, `${attackPath}.attackType`);
    return {
      attackKey,
      attackType,
      origin: createAttackOrigin(
        requireField(input.origin, `${attackPath}.origin`),
        `${attackPath}.origin`,
        bindings,
      ),
    };
  });
}
