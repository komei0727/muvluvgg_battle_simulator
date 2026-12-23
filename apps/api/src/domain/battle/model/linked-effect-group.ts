import type { BattleUnit } from "./battle-unit.js";
import type { EffectInstanceId, MarkerInstanceId, SkillUseId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { EffectDurationState } from "./applied-effect.js";
import type {
  DurationDefinition,
  LinkedEffectGroupRole,
} from "../../catalog/definitions/duration-definition.js";

/** `LinkedGroupInstances`の片側だけをseedにする呼び出し向けの共有空集合。 */
export const NO_EFFECT_INSTANCE_IDS: ReadonlySet<EffectInstanceId> = new Set();
export const NO_MARKER_INSTANCE_IDS: ReadonlySet<MarkerInstanceId> = new Set();

/**
 * R-EFF-09の連動グループが同時に含み得る2種のインスタンス集合。`AppliedEffect`と
 * `MarkerState`は`EffectInstanceId`/`MarkerInstanceId`という別のID空間を持つため、
 * 単一の`Set`へ混ぜず種別ごとに分けて表す。
 */
export interface LinkedGroupInstances {
  readonly effectInstanceIds: ReadonlySet<EffectInstanceId>;
  readonly markerInstanceIds: ReadonlySet<MarkerInstanceId>;
}

/**
 * 連動グループの構成メンバー。`AppliedEffect`と`MarkerState`を同じBFSキューへ
 * 載せるための判別可能unionで、種別ごとのID空間を型のまま保つ。
 */
export type LinkedGroupMember =
  | { readonly kind: "EFFECT"; readonly effectInstanceId: EffectInstanceId }
  | { readonly kind: "MARKER"; readonly markerInstanceId: MarkerInstanceId };

/** BFSの訪問済み判定キー。`EffectInstanceId`と`MarkerInstanceId`の値衝突を防ぐため種別で接頭辞を付ける。 */
export type LinkedGroupMemberKey = string;

/** `LinkedGroupMember`を`Map`/`Set`のキーへ落とす（種別ごとのID空間を混ぜないため接頭辞を付ける）。 */
export function linkedGroupMemberKey(member: LinkedGroupMember): LinkedGroupMemberKey {
  return member.kind === "EFFECT" ? `E:${member.effectInstanceId}` : `M:${member.markerInstanceId}`;
}

/**
 * R-EFF-09「linkedEffectGroup」: 同じ`linkedEffectGroupId`を持つ`AppliedEffect`と
 * `MarkerState`は**ひとつの**親子連動グループとして扱う（第1項）。
 * `seeds`（既に失効・解除が確定したインスタンス）から、同じグループへ属する
 * 未失効インスタンスを種別を問わずすべて収集する（BFS）。グループは
 * `linkedEffectGroupId`という値だけで識別され、どのユニットの`appliedEffects`／
 * `markers`に保持されているかは問わない — グループは特定ユニットへ閉じない
 * （`14_Catalog定義スキーマ.md`のスキーマ自体にユニット単位の制約がない）。
 * 呼び出し側（`linked-group-cascade.ts`経由の`duration-expiry-service.ts`／
 * `marker-removal-service.ts`／`effect-removal-service.ts`／
 * `freeze-removal-service.ts`）が、この結果集合から「子を先に、親を最後に」
 * 失効イベントを順序付けて発行する。
 *
 * `linkedEffectGroupRole`（`PARENT`/`CHILD`）を
 * 明示するメンバーがいるグループでは、カスケードの起点を`CHILD`ロールの
 * seedからは起こさない（R-EFF-09「子効果だけが消費条件で失効した場合、親効果は
 * 維持する」— 失効理由ではなく明示的な親子関係で判定する）。`PARENT`ロールの
 * seed（または`linkedEffectGroupId`のみでロールを持たないレガシーな
 * seed）は、理由を問わず同グループ全体へカスケードする。一度カスケードが
 * 到達したグループ内では、そこから先の（`CHILD`経由の）伝播はグループが
 * 既に完全に閉じているため実質no-opであり、追加のロール判定は不要。
 *
 * M7-013（Issue #267）: EFF-003（`applied-effect-linked-group.ts`、
 * `AppliedEffect`同士）とEFF-004（`marker-linked-group.ts`、`MarkerState`同士）が
 * 種別ごとに分かれて持っていた同一アルゴリズムを、R-EFF-09第1項が規定する
 * cross-typeカスケードのためにこの1関数へ統合した。
 */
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

export function collectLinkedGroupCascade(
  units: readonly BattleUnit[],
  seeds: LinkedGroupInstances,
): LinkedGroupInstances {
  const groupIdByKey = new Map<LinkedGroupMemberKey, string>();
  const roleByKey = new Map<LinkedGroupMemberKey, LinkedEffectGroupRole | undefined>();
  const membersByGroupId = new Map<string, LinkedGroupMember[]>();

  const register = (
    member: LinkedGroupMember,
    duration: EffectDurationState,
    holderUnitId: BattleUnitId,
  ): void => {
    const groupId = linkedGroupKeyOf(duration, holderUnitId);
    if (groupId === null) {
      return;
    }
    groupIdByKey.set(linkedGroupMemberKey(member), groupId);
    roleByKey.set(linkedGroupMemberKey(member), duration.definition.linkedEffectGroupRole);
    const bucket = membersByGroupId.get(groupId);
    if (bucket === undefined) {
      membersByGroupId.set(groupId, [member]);
    } else {
      bucket.push(member);
    }
  };

  for (const unit of units) {
    for (const effect of unit.appliedEffects) {
      register(
        { kind: "EFFECT", effectInstanceId: effect.effectInstanceId },
        effect.duration,
        unit.battleUnitId,
      );
    }
    for (const marker of unit.markers.grants) {
      register(
        { kind: "MARKER", markerInstanceId: marker.markerInstanceId },
        marker.duration,
        unit.battleUnitId,
      );
    }
  }

  const effectInstanceIds = new Set(seeds.effectInstanceIds);
  const markerInstanceIds = new Set(seeds.markerInstanceIds);
  const seedMembers: LinkedGroupMember[] = [
    ...[...seeds.effectInstanceIds].map(
      (effectInstanceId): LinkedGroupMember => ({ kind: "EFFECT", effectInstanceId }),
    ),
    ...[...seeds.markerInstanceIds].map(
      (markerInstanceId): LinkedGroupMember => ({ kind: "MARKER", markerInstanceId }),
    ),
  ];
  const visited = new Set<LinkedGroupMemberKey>(seedMembers.map(linkedGroupMemberKey));
  const queue = seedMembers.filter(
    (member) => roleByKey.get(linkedGroupMemberKey(member)) !== "CHILD",
  );

  while (queue.length > 0) {
    const member = queue.shift()!;
    const groupId = groupIdByKey.get(linkedGroupMemberKey(member));
    if (groupId === undefined) {
      continue;
    }
    for (const sibling of membersByGroupId.get(groupId) ?? []) {
      const key = linkedGroupMemberKey(sibling);
      if (visited.has(key)) {
        continue;
      }
      visited.add(key);
      queue.push(sibling);
      if (sibling.kind === "EFFECT") {
        effectInstanceIds.add(sibling.effectInstanceId);
      } else {
        markerInstanceIds.add(sibling.markerInstanceId);
      }
    }
  }

  return { effectInstanceIds, markerInstanceIds };
}
