// 01_UI要求・画面設計.md §5.10「編成内の重複と再登場」（R-TWR-02 #1）と
// §5.12の再登場（R-CEX-02 #1）。
//
// 送信前検証（`total-war-draft-validation.ts`）とは分ける。再登場は送信を止めない
// 予告表示であり、検証の結果に含めると違反として数えられてしまう。
import { FORMATION_INDICES } from "./total-war-draft.js";
import type {
  FormationCount,
  FormationIndex,
  TotalWarDraft,
  TotalWarFormations,
} from "./total-war-draft.js";
import { slotsForSide } from "../formation/types.js";
import type { Side } from "../../entities/battle-draft.js";

const SIDES: readonly Side[] = ["ally", "enemy"];

/** `selectReappearanceSlots`が返す集合の要素。`slotKey`は組の間で同じ文字列になる。 */
export function reappearanceSlotId(index: FormationIndex, slotKey: string): string {
  return `${String(index)}:${slotKey}`;
}

/**
 * 1陣営の使う編成（先頭から`count`件）について、ユニットを置いた枠ごとの登場回数（1〜3）を
 * 返す。より前の編成にいる同じユニット定義の編成数に1を足した値で、同じ編成内の2体目
 * （`DUPLICATE_UNIT_IN_FORMATION`）は数えない。補正はサーバーが適用するため、これは予告表示の
 * ための派生値であり、回数ごとの補正率と文言は各モードが決める。
 */
export function selectAppearanceNumbers(
  formations: TotalWarFormations,
  count: FormationCount,
  side: Side,
): ReadonlyMap<string, number> {
  const appearances = new Map<string, number>();
  const earlierFormations = new Map<string, number>();
  for (const index of FORMATION_INDICES.slice(0, count)) {
    const filled = slotsForSide(formations[index], side).flatMap((slot) =>
      slot.unitDefinitionId === undefined
        ? []
        : [{ slotKey: slot.slotKey, unitDefinitionId: slot.unitDefinitionId }],
    );
    for (const { slotKey, unitDefinitionId } of filled) {
      appearances.set(
        reappearanceSlotId(index, slotKey),
        (earlierFormations.get(unitDefinitionId) ?? 0) + 1,
      );
    }
    for (const unitDefinitionId of new Set(filled.map((slot) => slot.unitDefinitionId))) {
      earlierFormations.set(unitDefinitionId, (earlierFormations.get(unitDefinitionId) ?? 0) + 1);
    }
  }
  return appearances;
}

/**
 * R-TWR-02 #1: 同じ陣営のより前の編成に同じユニット定義がいる枠（再登場 −99%）。
 * 相手陣営は数えない。
 */
export function selectReappearanceSlots(draft: TotalWarDraft): ReadonlySet<string> {
  return new Set(
    SIDES.flatMap((side) =>
      [...selectAppearanceNumbers(draft.formations, draft.formationCounts[side], side)]
        .filter(([, appearanceNumber]) => appearanceNumber > 1)
        .map(([slotId]) => slotId),
    ),
  );
}
