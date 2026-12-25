// 複数編成のモード（総力戦・複合戦術演習）が共有する、1編成ぶんの送信前検証の部品。
//
// 1編成ぶんの規則は既存の`validateDraftWithRules`をそのまま各組へ当て、違反の`path`を
// 複数編成のリクエストの形（`/allyFormations/{i}/...`）へ読み替える。サーバーの422も同じ
// `path`で返るため、クライアント違反とサーバー違反を同じ入力欄へ対応づけられる。
import type { FormationIndex } from "./total-war-draft.js";
import { BATTLE_DRAFT_VALIDATION_RULES } from "../formation/draft-validation.js";
import type { DraftValidationRules } from "../formation/draft-validation.js";
import { memorySlotsForSide, memorySlotKeyOf, slotsForSide } from "../formation/types.js";
import type { BattleDraft, Side } from "../../entities/battle-draft.js";
import type { UiViolation } from "../../entities/violation.js";

/**
 * 規定ターン数は固定でリクエストにも入力にも現れない（R-TWR-01 #5、R-CEX-01 #4）。利用者が
 * 編成する側のプールはどのモードも`PLAYABLE`で、通常戦闘の規則と同じ。
 */
export const MULTI_FORMATION_VALIDATION_RULES: DraftValidationRules = {
  ...BATTLE_DRAFT_VALIDATION_RULES,
  validatesTurnLimit: false,
};

const SIDES: readonly Side[] = ["ally", "enemy"];

function formationPrefix(side: Side): string {
  return side === "ally" ? "/allyFormation" : "/enemyFormation";
}

function formationPath(side: Side, index: FormationIndex): string {
  return `${formationPrefix(side)}s/${String(index)}`;
}

/** `/allyFormation`または`/enemyFormation`で始まる違反の陣営。それ以外は陣営を持たない。 */
function sideOfPath(path: string): Side | undefined {
  return SIDES.find(
    (side) => path === formationPrefix(side) || path.startsWith(`${formationPrefix(side)}/`),
  );
}

/**
 * 組の違反から、`usesSide`が真を返す陣営の分だけを残して`path`を読み替える。組には両陣営が
 * 同居するため、編成数を超えた側（味方2編成なら組3の味方側）の違反はここで落とす。
 */
export function relocateFormationViolations(
  violations: readonly UiViolation[],
  index: FormationIndex,
  usesSide: (side: Side) => boolean,
): readonly UiViolation[] {
  return violations.flatMap((violation) => {
    const side = sideOfPath(violation.path);
    if (side === undefined || !usesSide(side)) {
      return [];
    }
    return [
      {
        ...violation,
        path: formationPath(side, index) + violation.path.slice(formationPrefix(side).length),
        formationIndex: index,
      },
    ];
  });
}

/**
 * R-TWR-01 #3・R-CEX-01 #3: 1つの編成に同じ`unitDefinitionId`は1体。違反は2体目以降の枠へ出す。
 * 1体目は正当な配置であり、どちらを外すかを利用者が選べるようにする。`slots`の並びは
 * 編成エディタの表示順（前衛column 0〜2、後衛column 0〜2）と一致する。衣装違いは別定義
 * なので違反にしない（キャラクターの同一性をUIで推定しない）。
 */
function duplicateUnits(
  formation: BattleDraft,
  side: Side,
  index: FormationIndex,
): readonly UiViolation[] {
  const seen = new Set<string>();
  return slotsForSide(formation, side).flatMap((slot) => {
    const id = slot.unitDefinitionId;
    if (id === undefined) {
      return [];
    }
    if (!seen.has(id)) {
      seen.add(id);
      return [];
    }
    return [
      {
        path: `${formationPath(side, index)}/units`,
        slotKey: slot.slotKey,
        formationIndex: index,
        code: "DUPLICATE_UNIT_IN_FORMATION",
        message: "1つの編成に同じユニットは1体までです。別の編成へ移してください。",
        severity: "error",
      },
    ];
  });
}

/** R-TWR-01 #4・R-CEX-01 #3: 1つの編成に同じメモリーは1件。違反は2件目以降のメモリー枠へ出す。 */
function duplicateMemories(
  formation: BattleDraft,
  side: Side,
  index: FormationIndex,
): readonly UiViolation[] {
  const seen = new Set<string>();
  return memorySlotsForSide(formation, side).flatMap((id, memoryIndex) => {
    if (id === undefined) {
      return [];
    }
    if (!seen.has(id)) {
      seen.add(id);
      return [];
    }
    return [
      {
        path: `${formationPath(side, index)}/memoryDefinitionIds`,
        slotKey: memorySlotKeyOf(side, memoryIndex),
        formationIndex: index,
        code: "DUPLICATE_MEMORY_IN_FORMATION",
        message: "1つの編成に同じメモリーは1件までです。",
        severity: "error",
      },
    ];
  });
}

/** 1編成の中の重複（ユニット・メモリー）の違反。 */
export function validateDuplicatesInFormation(
  formation: BattleDraft,
  side: Side,
  index: FormationIndex,
): readonly UiViolation[] {
  return [...duplicateUnits(formation, side, index), ...duplicateMemories(formation, side, index)];
}
