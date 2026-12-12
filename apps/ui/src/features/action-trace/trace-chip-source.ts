// docs/ui-design/01_UI要求・画面設計.md §8.10「盤面」「ユニットの詳細」。
//
// 状態のユニット1体から、効果・マーカー・チャージの印とシールドの合計を読む。盤面の印と
// ユニットの詳細の効果の行が、同じ名前・区分・残り時間の規則を使うためにここへ置く。
import { isRecord, numberOf, stringOf } from "../../lib/unknown-narrowing.js";
import type { EffectLabeler } from "../../lib/effect-display-label.js";
import type { TraceChipKind } from "./trace-board-view.js";

type UnitRecord = Readonly<Record<string, unknown>>;

const EFFECT_CATEGORIES = new Set<TraceChipKind>(["BUFF", "DEBUFF", "STATUS_ABNORMALITY"]);

const DURATION_SUFFIX: Readonly<Record<string, string>> = {
  TURN: "T",
  ACTION: "行動",
  SKILL_USE: "回",
};

export function shieldTotal(unit: UnitRecord): number {
  const shields = unit["shields"];
  if (!isRecord(shields)) {
    return 0;
  }
  return (
    (numberOf(shields["physical"]) ?? 0) +
    (numberOf(shields["energy"]) ?? 0) +
    (numberOf(shields["untyped"]) ?? 0)
  );
}

/** 効果の印の`key`。行動トレースの注目（§8.10）が効果インスタンスから印を引くのにも使う。 */
export function effectChipKey(effectInstanceId: string): string {
  return `effect:${effectInstanceId}`;
}

export interface ChipSource {
  readonly key: string;
  readonly label: string;
  /** `label`を表示名にしたときの論理名（ツールチップ用）。 */
  readonly logicalName?: string;
  readonly kind: TraceChipKind;
  readonly remaining?: string;
  readonly ineffective: boolean;
}

function durationText(duration: unknown): string | undefined {
  if (!isRecord(duration)) {
    return undefined;
  }
  const unit = stringOf(duration["unit"]);
  const remaining = numberOf(duration["remaining"]);
  if (unit === undefined || remaining === undefined) {
    return undefined;
  }
  return `${remaining.toString()}${DURATION_SUFFIX[unit] ?? unit}`;
}

/**
 * 効果の印の名前。表示名の解決器があれば01_UI要求・画面設計.md §8.6「効果の表示名」で表し、
 * 定義IDは`logicalName`へ回す。
 */
function effectChipName(
  effect: Readonly<Record<string, unknown>>,
  effectInstanceId: string,
  effectDefinitionId: string,
  labeler: EffectLabeler | undefined,
): Pick<ChipSource, "label" | "logicalName"> {
  if (labeler === undefined) {
    return { label: effectDefinitionId };
  }
  const sourceUnitId = stringOf(effect["sourceUnitId"]);
  const sourceSide = stringOf(effect["sourceSide"]);
  return {
    label: labeler.instanceLabel(effectInstanceId, {
      effectActionDefinitionId: effectDefinitionId,
      ...(sourceUnitId !== undefined ? { originUnitId: sourceUnitId } : {}),
      ...(sourceUnitId === undefined && sourceSide !== undefined ? { originSide: sourceSide } : {}),
    }),
    logicalName: effectDefinitionId,
  };
}

/** 印1つと、その元になった状態の要素（効果・マーカー・チャージ）。 */
export interface ChipEntry {
  readonly chip: ChipSource;
  readonly record: Readonly<Record<string, unknown>>;
}

/**
 * 状態の`effects[]`・`markers[]`・`charge`から印を作る。盤面の印とユニットの詳細の効果の行が
 * 同じ名前・区分・残り時間の規則を使うよう、元の要素と組にして返す。
 */
export function chipEntriesOf(unit: UnitRecord, labeler?: EffectLabeler): readonly ChipEntry[] {
  const chips: ChipEntry[] = [];
  const effects = unit["effects"];
  for (const effect of Array.isArray(effects) ? effects : []) {
    if (!isRecord(effect)) {
      continue;
    }
    const id = stringOf(effect["effectInstanceId"]);
    const definitionId = stringOf(effect["effectDefinitionId"]);
    if (id === undefined || definitionId === undefined) {
      continue;
    }
    const category = stringOf(effect["category"]) as TraceChipKind | undefined;
    const remaining = durationText(effect["duration"]);
    chips.push({
      chip: {
        key: effectChipKey(id),
        ...effectChipName(effect, id, definitionId, labeler),
        kind: category !== undefined && EFFECT_CATEGORIES.has(category) ? category : "OTHER",
        ...(remaining !== undefined ? { remaining } : {}),
        ineffective: effect["isEffective"] === false,
      },
      record: effect,
    });
  }
  const markers = unit["markers"];
  for (const marker of Array.isArray(markers) ? markers : []) {
    if (!isRecord(marker)) {
      continue;
    }
    const id = stringOf(marker["markerInstanceId"]);
    const label = stringOf(marker["markerId"]);
    if (id === undefined || label === undefined) {
      continue;
    }
    const stackCount = numberOf(marker["stackCount"]);
    chips.push({
      chip: {
        key: `marker:${id}`,
        label,
        kind: "MARKER",
        ...(stackCount !== undefined ? { remaining: `×${stackCount.toString()}` } : {}),
        ineffective: false,
      },
      record: marker,
    });
  }
  const charge = unit["charge"];
  const chargeSkill = isRecord(charge) ? stringOf(charge["skillDefinitionId"]) : undefined;
  if (isRecord(charge) && chargeSkill !== undefined) {
    chips.push({
      chip: {
        key: "charge",
        ...(labeler !== undefined
          ? {
              label: labeler.skillLabel(stringOf(unit["battleUnitId"]), chargeSkill),
              logicalName: chargeSkill,
            }
          : { label: chargeSkill }),
        kind: "CHARGE",
        ineffective: false,
      },
      record: charge,
    });
  }
  return chips;
}

export function chipSourcesOf(unit: UnitRecord, labeler?: EffectLabeler): readonly ChipSource[] {
  return chipEntriesOf(unit, labeler).map((entry) => entry.chip);
}
