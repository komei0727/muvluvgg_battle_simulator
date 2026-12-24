import { isWithdrawn, type BattleUnit } from "./battle-unit.js";
import type { AppliedEffect } from "./applied-effect.js";
import type { MarkerState } from "./marker-state.js";
import type { EffectInstanceId, MarkerInstanceId, SkillUseId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { EffectDurationState } from "./applied-effect.js";
import type {
  DurationDefinition,
  LinkedEffectGroupRole,
} from "../../catalog/definitions/duration-definition.js";

/**
 * 連動グループの構成メンバー。`AppliedEffect`と`MarkerState`を同じ並びで
 * 扱うための判別可能unionで、種別ごとのID空間を型のまま保つ。
 */
export type LinkedGroupMember =
  | { readonly kind: "EFFECT"; readonly effectInstanceId: EffectInstanceId }
  | { readonly kind: "MARKER"; readonly markerInstanceId: MarkerInstanceId };

/** メンバーの一意キー。`EffectInstanceId`と`MarkerInstanceId`の値衝突を防ぐため種別で接頭辞を付ける。 */
export type LinkedGroupMemberKey = string;

/** `LinkedGroupMember`を`Map`/`Set`のキーへ落とす（種別ごとのID空間を混ぜないため接頭辞を付ける）。 */
export function linkedGroupMemberKey(member: LinkedGroupMember): LinkedGroupMemberKey {
  return member.kind === "EFFECT" ? `E:${member.effectInstanceId}` : `M:${member.markerInstanceId}`;
}

/**
 * R-EFF-09: 連動グループを識別するキー。`linkedEffectGroupScope: HOLDER`のメンバーは
 * 保持ユニットごとに別のグループとして扱う（同じ`linkedEffectGroupId`でも他ユニットの
 * メンバーとは連動しない）。`SKILL_USE`はさらに付与時の`SkillUseId`ごとに分ける。
 * `SKILL_USE_ANY_HOLDER`は保持ユニットを含めず、付与時の`SkillUseId`ごとに分ける。
 * 連動しない（`linkedEffectGroupId: null`）なら`null`。
 *
 * キーは要素数の違うJSON配列で表す。区切り文字で連結すると、`HOLDER`の
 * 「GROUP_A」＋保持者「ally:1」と、`BATTLE`でIDがたまたま「GROUP_A@ally:1」のグループが
 * 同じ文字列になり、無関係な効果まで連動してしまう（どちらの文字列もスキーマ上許される）。
 */
export function linkedGroupKeyOf(
  duration: EffectDurationState,
  holderUnitId: BattleUnitId,
): string | null {
  const definition = duration.definition;
  const groupId = definition.linkedEffectGroupId;
  if (groupId === null) {
    return null;
  }
  switch (definition.linkedEffectGroupScope) {
    case "HOLDER":
      return JSON.stringify([groupId, holderUnitId]);
    case "SKILL_USE":
      return JSON.stringify([
        groupId,
        holderUnitId,
        duration.linkedGroupSkillUseId ?? null,
        duration.linkedGroupAnchor ?? null,
      ]);
    case "SKILL_USE_ANY_HOLDER":
      // 範囲名を要素に含め、要素数が同じ`HOLDER`のキー（ID＋保持者）と衝突させない。
      return JSON.stringify([
        groupId,
        "SKILL_USE_ANY_HOLDER",
        duration.linkedGroupSkillUseId ?? null,
      ]);
    default:
      return JSON.stringify([groupId]);
  }
}

/** R-EFF-09: `SKILL_USE`範囲の`PARENT`が自身の付与分を表す識別子。 */
export function ownLinkedGroupAnchor(
  definition: DurationDefinition,
  member: LinkedGroupMember,
): string | undefined {
  return definition.linkedEffectGroupScope === "SKILL_USE" &&
    definition.linkedEffectGroupRole === "PARENT"
    ? linkedGroupMemberKey(member)
    : undefined;
}

/** R-EFF-09: `linkedGroupGrants`のキー（`SKILL_USE`範囲のグループと保持ユニット）。 */
export function linkedGroupGrantKey(groupId: string, holderUnitId: BattleUnitId): string {
  return JSON.stringify([groupId, holderUnitId]);
}

/**
 * R-EFF-09: 同じ保持ユニットへ同じスキル使用で付与された同じグループの`PARENT`のうち、
 * 最も新しいものの付与分を返す。親が`MarkerState`と`AppliedEffect`の両方にあっても
 * 付与順（`linkedGroupGrantOrder`）で比べる。無ければ`undefined`。
 */
export function latestLinkedParentAnchor(
  holder: BattleUnit,
  groupId: string,
  skillUseId: SkillUseId,
): string | undefined {
  const isParentOfGrant = (duration: EffectDurationState): boolean =>
    duration.definition.linkedEffectGroupScope === "SKILL_USE" &&
    duration.definition.linkedEffectGroupRole === "PARENT" &&
    duration.definition.linkedEffectGroupId === groupId &&
    duration.linkedGroupSkillUseId === skillUseId;
  let latest: EffectDurationState | undefined;
  for (const duration of [
    ...holder.markers.grants.map((marker) => marker.duration),
    ...holder.appliedEffects.map((effect) => effect.duration),
  ]) {
    if (
      isParentOfGrant(duration) &&
      (latest === undefined ||
        (duration.linkedGroupGrantOrder ?? -1) >= (latest.linkedGroupGrantOrder ?? -1))
    ) {
      latest = duration;
    }
  }
  return latest?.linkedGroupAnchor;
}

/**
 * R-EFF-09: `SKILL_USE`範囲の`PARENT`を付与しようとした結果を`grants`へ記録する。
 * 付与できた場合はその付与分、できなかった場合（上限・既存維持・免疫など）は`null`。
 * 後続の`CHILD`はこの記録で、付与されなかった付与分の子を先の付与分へ紐づけない。
 */
export function recordLinkedParentGrant(
  grants: Map<string, string | null> | undefined,
  definition: DurationDefinition | undefined,
  holder: BattleUnit | undefined,
  holderUnitId: BattleUnitId,
  granted: boolean,
  skillUseId: SkillUseId,
): void {
  const groupId = definition?.linkedEffectGroupId;
  if (
    grants === undefined ||
    definition?.linkedEffectGroupScope !== "SKILL_USE" ||
    definition.linkedEffectGroupRole !== "PARENT" ||
    groupId === undefined ||
    groupId === null
  ) {
    return;
  }
  const anchor =
    granted && holder !== undefined
      ? latestLinkedParentAnchor(holder, groupId, skillUseId)
      : undefined;
  grants.set(linkedGroupGrantKey(groupId, holderUnitId), anchor ?? null);
}

/**
 * R-EFF-09: `SKILL_USE`範囲の`CHILD`が紐づく付与分。同じ保持ユニットへ同じスキル使用で
 * 付与された同じグループの`PARENT`のうち、最も新しいものの付与分を返す。`grants`
 * （EffectSequence内の直近の親付与結果）に記録があればそれを優先し、直近の親が
 * 付与されなかった場合や、記録した付与分が既に解除・失効している場合は`undefined`
 * （先の付与分へ紐づけない）。`SKILL_USE`以外や
 * `CHILD`以外では常に`undefined`。
 */
export function findLinkedGroupAnchor(
  holder: BattleUnit,
  definition: DurationDefinition,
  skillUseId: SkillUseId | undefined,
  grants?: ReadonlyMap<string, string | null>,
): string | undefined {
  const groupId = definition.linkedEffectGroupId;
  if (
    definition.linkedEffectGroupScope !== "SKILL_USE" ||
    definition.linkedEffectGroupRole !== "CHILD" ||
    groupId === null ||
    skillUseId === undefined
  ) {
    return undefined;
  }
  const recorded = grants?.get(linkedGroupGrantKey(groupId, holder.battleUnitId));
  if (recorded === undefined) {
    return latestLinkedParentAnchor(holder, groupId, skillUseId);
  }
  // 記録した直近の付与分が、その後の解除・失効で既に無ければ子は紐づけない。
  // 古い付与分へ付け替えると、付与されなかった付与分の子が別の親へ紐づいてしまう。
  return recorded !== null && holdsLinkedParent(holder, recorded) ? recorded : undefined;
}

/** R-EFF-09: 保持ユニットが、指定した付与分の`PARENT`を現在も保持しているか。 */
function holdsLinkedParent(holder: BattleUnit, anchor: string): boolean {
  const isParent = (duration: EffectDurationState): boolean =>
    duration.definition.linkedEffectGroupRole === "PARENT" && duration.linkedGroupAnchor === anchor;
  return (
    holder.markers.grants.some((marker) => isParent(marker.duration)) ||
    holder.appliedEffects.some((effect) => isParent(effect.duration))
  );
}

/**
 * R-EFF-09: `SKILL_USE`範囲の`CHILD`は、同じ保持ユニットへ同じスキル使用で付与された
 * `PARENT`（付与分）に紐づく。親が上限・既存維持で付与されなかった付与分の子だけが
 * 残ると、親の個数と子の個数が食い違い、どの親の解除でも消えない子になるため、
 * 紐づく親が無ければ`false`を返し、呼び出し側はその子を付与しない。
 */
export function hasLinkedParentForGrant(
  holder: BattleUnit,
  definition: DurationDefinition,
  skillUseId: SkillUseId,
  grants?: ReadonlyMap<string, string | null>,
): boolean {
  if (
    definition.linkedEffectGroupScope !== "SKILL_USE" ||
    definition.linkedEffectGroupRole !== "CHILD"
  ) {
    return true;
  }
  return findLinkedGroupAnchor(holder, definition, skillUseId, grants) !== undefined;
}

/** 除去対象のメンバーと、除去の直前に確認する保持ユニット。 */
export interface HeldGroupMember {
  readonly member: LinkedGroupMember;
  readonly holderUnitId: BattleUnitId;
}

/** 収集時に分かる、除去順を決める情報を添えたメンバー。順序は今回の除去にだけ使う。 */
export interface LocatedGroupMember extends HeldGroupMember {
  readonly role: LinkedEffectGroupRole | undefined;
  readonly unitIndex: number;
  /** 保持ユニットの、種別ごとの一覧（付与順）での位置。 */
  readonly listIndex: number;
}

export interface LinkedGroupMembers<Seed extends HeldGroupMember> {
  /** 盤面に見つかったseed。渡された順。 */
  readonly seeds: readonly (LocatedGroupMember & { readonly seed: Seed })[];
  /** seedの連動だけで加わったメンバー。 */
  readonly cascaded: readonly LocatedGroupMember[];
}

function locateSeed<Seed extends HeldGroupMember>(
  units: readonly BattleUnit[],
  seed: Seed,
): (LocatedGroupMember & { readonly seed: Seed; readonly groupKey: string | null }) | undefined {
  const { member, holderUnitId } = seed;
  const unitIndex = units.findIndex((unit) => unit.battleUnitId === holderUnitId);
  const holder = units[unitIndex];
  if (holder === undefined) {
    return undefined;
  }
  const listIndex =
    member.kind === "EFFECT"
      ? holder.appliedEffects.findIndex(
          (effect) => effect.effectInstanceId === member.effectInstanceId,
        )
      : holder.markers.grants.findIndex(
          (marker) => marker.markerInstanceId === member.markerInstanceId,
        );
  const instance: AppliedEffect | MarkerState | undefined =
    member.kind === "EFFECT" ? holder.appliedEffects[listIndex] : holder.markers.grants[listIndex];
  return instance === undefined
    ? undefined
    : {
        seed,
        member,
        holderUnitId,
        role: instance.duration.definition.linkedEffectGroupRole,
        unitIndex,
        listIndex,
        groupKey: linkedGroupKeyOf(instance.duration, holderUnitId),
      };
}

/**
 * R-EFF-09: 除去が確定した`seeds`と、それに連動して除去されるメンバーを集める。同じグループ
 * （{@link linkedGroupKeyOf}）に属する`AppliedEffect`と`MarkerState`は種別・保持ユニットを
 * 問わず1つの連動グループとして扱う。
 *
 * `CHILD`のseedは連動を起こさない（子だけが消費などで失効しても親は維持する）。`PARENT`と
 * 役割なしのseedは、理由を問わず同じグループ全体を巻き込む。1つの付与分が属するグループは
 * 高々1つなので、連動先からさらに別のグループへは広がらない。連動を起こすseedが無ければ、
 * 他ユニットを走査しない。
 */
export function collectLinkedGroupMembers<Seed extends HeldGroupMember>(
  units: readonly BattleUnit[],
  seeds: readonly Seed[],
): LinkedGroupMembers<Seed> {
  const located: NonNullable<ReturnType<typeof locateSeed<Seed>>>[] = [];
  const cascadingKeys = new Set<string>();
  for (const seed of seeds) {
    const found = locateSeed(units, seed);
    if (found === undefined) {
      continue;
    }
    located.push(found);
    if (found.groupKey !== null && found.role !== "CHILD") {
      cascadingKeys.add(found.groupKey);
    }
  }
  if (cascadingKeys.size === 0) {
    return { seeds: located, cascaded: [] };
  }

  const seedKeys = new Set(located.map(({ member }) => linkedGroupMemberKey(member)));
  const cascaded: LocatedGroupMember[] = [];
  const visit = (
    member: LinkedGroupMember,
    duration: EffectDurationState,
    holderUnitId: BattleUnitId,
    unitIndex: number,
    listIndex: number,
  ): void => {
    const groupKey = linkedGroupKeyOf(duration, holderUnitId);
    if (
      groupKey !== null &&
      cascadingKeys.has(groupKey) &&
      !seedKeys.has(linkedGroupMemberKey(member))
    ) {
      cascaded.push({
        member,
        holderUnitId,
        role: duration.definition.linkedEffectGroupRole,
        unitIndex,
        listIndex,
      });
    }
  };
  units.forEach((holder, unitIndex) => {
    if (isWithdrawn(holder)) {
      return;
    }
    const { battleUnitId, appliedEffects, markers } = holder;
    appliedEffects.forEach(({ effectInstanceId, duration }, listIndex) =>
      visit({ kind: "EFFECT", effectInstanceId }, duration, battleUnitId, unitIndex, listIndex),
    );
    markers.grants.forEach(({ markerInstanceId, duration }, listIndex) =>
      visit({ kind: "MARKER", markerInstanceId }, duration, battleUnitId, unitIndex, listIndex),
    );
  });
  return { seeds: located, cascaded };
}
