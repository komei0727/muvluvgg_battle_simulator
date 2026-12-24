// 戦闘イベント移行で公開ログへ足す項目の新旧判別（決定一覧 B173・B174・B180）。
//
// 同じUIで、追加項目のない旧形式（旧サーバーの応答・保存済みログ）と、追加項目の揃った
// 新形式の両方を表示する。追加項目の一部だけが欠けた・該当しない効果に混入した・型が違う
// 不正な形式は、そのイベントだけを汎用表示にするため区別して返す。
//
// 新形式の受信データ全体の型はUIに持たない（API仕様の二重管理を避ける）。判別した結果には
// 表示に使う項目だけを持たせる。旧形式の欠落は0・空配列・固定継続ダメージとして補わない。
import { isRecord } from "../../lib/unknown-narrowing.js";

export type LogFormat<Current> =
  | { readonly format: "LEGACY" }
  | ({ readonly format: "CURRENT" } & Current)
  | { readonly format: "MALFORMED" };

const LEGACY = { format: "LEGACY" } as const;
const MALFORMED = { format: "MALFORMED" } as const;

const CONTINUOUS_DAMAGE_EFFECT_KIND = "APPLY_CONTINUOUS_DAMAGE";

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** 継続ダメージの種別。未知の値は受け取ったまま返し、ログ全体を拒否する理由にしない。 */
export interface EffectClassification {
  readonly continuousDamageKind?: string;
}

/**
 * `continuousDamageKind` は `APPLY_CONTINUOUS_DAMAGE` の場合だけ必須、それ以外では禁止。
 * `effectKind` が無い（旧形式の付与拒否）場合の判定は呼び出し側が行う。
 */
function classifyContinuousDamageKind(
  details: Record<string, unknown>,
  effectKind: string,
): LogFormat<EffectClassification> {
  const kind = details["continuousDamageKind"];
  if (effectKind !== CONTINUOUS_DAMAGE_EFFECT_KIND) {
    return kind === undefined ? { format: "CURRENT" } : MALFORMED;
  }
  return typeof kind === "string" && kind.length > 0
    ? { format: "CURRENT", continuousDamageKind: kind }
    : MALFORMED;
}

/**
 * `EFFECT_APPLIED` の分類。`effectKind` と `categories` は以前から公開している項目で、追加
 * されるのは継続ダメージの種別だけのため、判別もその項目に限る。種別が無ければ旧形式、
 * 継続ダメージの付与に種別があれば新形式、それ以外の効果に種別があれば不正とする。
 */
export function classifyEffectAppliedFormat(details: unknown): LogFormat<EffectClassification> {
  if (!isRecord(details)) {
    return MALFORMED;
  }
  if (details["continuousDamageKind"] === undefined) {
    return LEGACY;
  }
  const effectKind = details["effectKind"];
  return typeof effectKind === "string"
    ? classifyContinuousDamageKind(details, effectKind)
    : MALFORMED;
}

const REJECTION_CLASSIFICATION_KEYS = ["effectKind", "categories", "continuousDamageKind"] as const;

/**
 * `EFFECT_APPLICATION_REJECTED` の分類。旧形式は分類の項目を1つも持たない。新形式は
 * `effectKind` と `categories` をすべて持ち、継続ダメージの場合だけ種別も持つ。
 */
export function classifyEffectRejectionFormat(details: unknown): LogFormat<EffectClassification> {
  if (!isRecord(details)) {
    return MALFORMED;
  }
  if (REJECTION_CLASSIFICATION_KEYS.every((key) => details[key] === undefined)) {
    return LEGACY;
  }
  const effectKind = details["effectKind"];
  if (typeof effectKind !== "string" || !isStringArray(details["categories"])) {
    return MALFORMED;
  }
  return classifyContinuousDamageKind(details, effectKind);
}

/** 効果によるリソース変化の原因。未知の値も受け取ったまま返す。 */
export interface ResourceChangeOrigin {
  readonly effectChangeKind: string;
}

/**
 * `RESOURCE_CHANGED` の原因の種類。`effectChangeKind` は効果による変化だけが持つ。項目が無ければ
 * 旧形式か、効果によらない変化で、どちらも従来の表示になる。
 */
export function classifyResourceChangeFormat(details: unknown): LogFormat<ResourceChangeOrigin> {
  if (!isRecord(details)) {
    return MALFORMED;
  }
  const { reason, effectChangeKind } = details;
  if (effectChangeKind === undefined) {
    return LEGACY;
  }
  return reason === "EFFECT_ACTION" &&
    typeof effectChangeKind === "string" &&
    effectChangeKind.length > 0
    ? { format: "CURRENT", effectChangeKind }
    : MALFORMED;
}

/** `REMOVE_MARKER` の解除操作1回の集計（決定一覧 B171）。 */
export interface MarkerRemovalTotals {
  /** 完了イベントは解除対象ごとに発行されるため、対象は常に1体。 */
  readonly targetUnitId: string;
  readonly effectActionDefinitionId: string;
  readonly markerId: string;
  readonly totalStackBefore: number;
  readonly totalStackAfter: number;
  readonly stackDelta: number;
  readonly removedStackCount: number;
}

const MARKER_REMOVAL_KEYS = [
  "markerId",
  "totalStackBefore",
  "totalStackAfter",
  "stackDelta",
  "removedStackCount",
] as const;

/**
 * `EFFECT_ACTION_COMPLETED` のマーカー解除集計。`REMOVE_MARKER` 以外は集計を1項目も
 * 持たなければ旧形式と同じ扱い（追加項目なし）、1項目でもあれば不正。`REMOVE_MARKER` は
 * 5項目すべて無ければ旧形式、すべて揃い値が整合すれば新形式、それ以外は不正とする。
 * `REMOVE_MARKER` は、従来の必須情報（効果アクションID・結果種別・対象1体）が欠けていれば
 * 集計の有無にかかわらず不正とする（決定一覧 B174）。複数対象を先頭の1体へ帰属させない。
 *
 * 単一の完了イベント内で確かめられる関係（差分＝終了値−開始値、見送りなら合計が変わらず
 * 解除数0）が崩れていれば不正とする（決定一覧 B175）。値を補正して表示しない。
 */
export function classifyMarkerRemovalFormat(details: unknown): LogFormat<MarkerRemovalTotals> {
  if (!isRecord(details)) {
    return MALFORMED;
  }
  const present = MARKER_REMOVAL_KEYS.filter((key) => details[key] !== undefined);
  if (details["effectActionKind"] !== "REMOVE_MARKER") {
    return present.length === 0 ? LEGACY : MALFORMED;
  }
  const { effectActionDefinitionId, resultKind, targetUnitIds } = details;
  if (
    typeof effectActionDefinitionId !== "string" ||
    typeof resultKind !== "string" ||
    !Array.isArray(targetUnitIds) ||
    targetUnitIds.length !== 1 ||
    typeof targetUnitIds[0] !== "string"
  ) {
    return MALFORMED;
  }
  const targetUnitId: string = targetUnitIds[0];
  if (present.length === 0) {
    return LEGACY;
  }
  const { markerId, totalStackBefore, totalStackAfter, stackDelta, removedStackCount } = details;
  if (
    typeof markerId !== "string" ||
    markerId.length === 0 ||
    !isNonNegativeInteger(totalStackBefore) ||
    !isNonNegativeInteger(totalStackAfter) ||
    typeof stackDelta !== "number" ||
    !isNonNegativeInteger(removedStackCount) ||
    stackDelta !== totalStackAfter - totalStackBefore
  ) {
    return MALFORMED;
  }
  if (
    resultKind === "SKIPPED" &&
    (totalStackBefore !== totalStackAfter || removedStackCount !== 0)
  ) {
    return MALFORMED;
  }
  return {
    format: "CURRENT",
    targetUnitId,
    effectActionDefinitionId,
    markerId,
    totalStackBefore,
    totalStackAfter,
    stackDelta,
    removedStackCount,
  };
}
