import type {
  EVENT_DEFINITIONS,
  NOTICE_DEFINITIONS,
  DefinedEventType,
} from "../../catalog/definitions/catalog-event-types.js";
import type {
  AttackKey,
  BlindnessGroupKey,
  EffectActionDefinitionId,
  MarkerId,
  MemoryDefinitionId,
  RuntimeCounterId,
  SkillDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { EventPayloadField } from "../../catalog/definitions/event-payload-field.js";
import type { BattleDomainEventPayloadMap, BattleDomainEventType } from "../events/domain-event.js";
import type { MarkerReductionNotice } from "../events/marker-reduction-notice.js";

/**
 * イベント定義表と、実際に発行するイベントの型との照合。定義表は`domain/battle`へ依存できない
 * `domain/catalog`にあるため、食い違いの検出はイベントの型を持つこちら側の型検査が担う。
 *
 * - 種別の過不足（発行するのに定義がない／定義にあるのに発行しない）
 * - payloadのフィールドの過不足、値の種類、省略の可否、列挙値の過不足
 *
 * 一致しない場合は、下の代入が型エラーになる。
 */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

type EnumType<K extends "ENUM" | "ENUM_LIST", V extends string> = {
  readonly kind: K;
  readonly values: readonly V[];
};
/** 列挙値の過不足がない`F`だけを通す。 */
type ExactEnum<F, V extends string> = F extends { readonly values: readonly (infer D)[] }
  ? Same<D, V>
  : false;

type IsBrandedId<V, B extends string> = [V] extends [B] ? ([B] extends [V] ? true : false) : false;

/** payloadの値の型`V`に対する、定義表のフィールド宣言`F`の正しさ。 */
type FieldConforms<V, F> = F extends { readonly kind: "DIAGNOSTIC" }
  ? true
  : [V] extends [boolean]
    ? F extends { readonly kind: "BOOLEAN" }
      ? true
      : false
    : [V] extends [number]
      ? F extends { readonly kind: "NUMBER" }
        ? true
        : false
      : [V] extends [string]
        ? string extends V
          ? F extends { readonly kind: "TEXT" }
            ? true
            : false
          : [V] extends [AttackKey | BlindnessGroupKey]
            ? F extends { readonly kind: "TEXT" }
              ? true
              : false
            : IsBrandedId<V, SkillDefinitionId> extends true
              ? ReferenceTo<F, "SKILL">
              : IsBrandedId<V, EffectActionDefinitionId> extends true
                ? ReferenceTo<F, "EFFECT_ACTION">
                : IsBrandedId<V, MemoryDefinitionId> extends true
                  ? ReferenceTo<F, "MEMORY">
                  : IsBrandedId<V, MarkerId> extends true
                    ? ReferenceTo<F, "MARKER">
                    : IsBrandedId<V, RuntimeCounterId> extends true
                      ? ReferenceTo<F, "COUNTER">
                      : V extends { readonly length: number } & object
                        ? F extends { readonly kind: "RUNTIME_ID" }
                          ? true
                          : false
                        : F extends EnumType<"ENUM", string>
                          ? ExactEnum<F, V>
                          : false
        : [V] extends [readonly (infer E extends string)[]]
          ? F extends EnumType<"ENUM_LIST", string>
            ? ExactEnum<F, E>
            : F extends { readonly kind: "UNCOMPARABLE" }
              ? // 列挙値の配列はCONTAINSで比較できるため、比較不可として宣言させない。
                E extends { readonly length: number } & object
                ? true
                : false
              : false
          : F extends { readonly kind: "UNCOMPARABLE" }
            ? true
            : false;

type ReferenceTo<F, R extends string> = F extends {
  readonly kind: "CATALOG_ID";
  readonly reference: R;
}
  ? true
  : false;

type IsOptional<T, K extends keyof T> = object extends Pick<T, K> ? true : false;
type DeclaredOptional<F> = F extends { readonly optional: true } ? true : false;

/** 食い違うフィールド名の共用体。過不足が無ければ`never`になる。 */
type MismatchedFields<P, D> =
  | Exclude<keyof P, keyof D>
  | Exclude<keyof D, keyof P>
  | {
      [K in keyof P & keyof D]: FieldConforms<NonNullable<P[K]>, D[K]> extends true
        ? Same<IsOptional<P, K>, DeclaredOptional<D[K]>> extends true
          ? never
          : K
        : K;
    }[keyof P & keyof D];

type Definitions = typeof EVENT_DEFINITIONS;
type Mismatches = {
  [T in BattleDomainEventType & DefinedEventType]: Definitions[T] extends {
    readonly payload: infer D extends Readonly<Record<string, EventPayloadField>>;
  }
    ? [MismatchedFields<BattleDomainEventPayloadMap[T], D>] extends [never]
      ? never
      : readonly [T, MismatchedFields<BattleDomainEventPayloadMap[T], D>]
    : Definitions[T] extends { readonly trigger: { readonly kind: "ALLOWED" } }
      ? readonly [T, "payload"]
      : never;
}[BattleDomainEventType & DefinedEventType];

type UndefinedEvents = Exclude<BattleDomainEventType, DefinedEventType>;
type UnpublishedDefinitions = Exclude<DefinedEventType, BattleDomainEventType>;

type AssertNever<T extends never> = T;
export type EventDefinitionConformance = [
  AssertNever<UndefinedEvents>,
  AssertNever<UnpublishedDefinitions>,
  AssertNever<Mismatches>,
  AssertNever<Exclude<MarkerReductionNotice["eventType"], keyof typeof NOTICE_DEFINITIONS>>,
  AssertNever<Exclude<keyof typeof NOTICE_DEFINITIONS, MarkerReductionNotice["eventType"]>>,
  AssertNever<
    MismatchedFields<
      MarkerReductionNotice["payload"],
      (typeof NOTICE_DEFINITIONS)["MarkerReductionSettled"]["payload"]
    >
  >,
];
