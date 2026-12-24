/** 比較値がカタログ定義のIDを指すフィールドの参照先。 */
export type CatalogReferenceKind = "SKILL" | "EFFECT_ACTION" | "MEMORY" | "MARKER" | "COUNTER";

/**
 * 発動契機のpayloadフィールドが持つ値の種類。`EVENT_PAYLOAD`条件の読込検査と実行時の
 * 省略値の解釈が、同じ宣言を参照する。
 *
 * - `RUNTIME_ID`: 戦闘中に採番するID（ユニット・効果インスタンス・イベントなど）。カタログとは
 *   照合できないため、比較は文字列として扱う。
 * - `DIAGNOSTIC`: 実行順の番号など、記録を追うためだけの値。契機の条件で比較させると、定義が
 *   実行経路の偶然に依存するため、比較を許さない。
 * - `UNCOMPARABLE`: 入れ子の構造など、`EVENT_PAYLOAD`の演算子で比較できない値。
 */
export type EventPayloadFieldType =
  | { readonly kind: "BOOLEAN" }
  | { readonly kind: "NUMBER" }
  | { readonly kind: "TEXT" }
  | { readonly kind: "RUNTIME_ID" }
  | { readonly kind: "CATALOG_ID"; readonly reference: CatalogReferenceKind }
  | { readonly kind: "ENUM"; readonly values: readonly string[] }
  | { readonly kind: "ENUM_LIST"; readonly values: readonly string[] }
  | { readonly kind: "DIAGNOSTIC" }
  | { readonly kind: "UNCOMPARABLE" };

export type EventPayloadField = EventPayloadFieldType & {
  /** 実行時に省略され得る。`valueWhenAbsent`が無ければ、省略時の比較は判定不可になる。 */
  readonly optional?: true;
  readonly valueWhenAbsent?: false;
};

export const BOOLEAN = { kind: "BOOLEAN" } as const;
export const NUMBER = { kind: "NUMBER" } as const;
export const TEXT = { kind: "TEXT" } as const;
export const RUNTIME_ID = { kind: "RUNTIME_ID" } as const;
export const DIAGNOSTIC = { kind: "DIAGNOSTIC" } as const;
export const UNCOMPARABLE = { kind: "UNCOMPARABLE" } as const;

export function catalogId<const R extends CatalogReferenceKind>(reference: R) {
  return { kind: "CATALOG_ID", reference } as const;
}

export function enumOf<const V extends readonly string[]>(values: V) {
  return { kind: "ENUM", values } as const;
}

export function enumListOf<const V extends readonly string[]>(values: V) {
  return { kind: "ENUM_LIST", values } as const;
}

export function optional<const F extends EventPayloadFieldType>(field: F) {
  return { ...field, optional: true } as const;
}

export function optionalFlag() {
  return { kind: "BOOLEAN", optional: true, valueWhenAbsent: false } as const;
}
