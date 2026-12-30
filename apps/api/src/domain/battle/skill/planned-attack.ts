import type { AttackDefinition } from "../../catalog/definitions/attack-definition.js";
import { attackReferences } from "../../catalog/definitions/attack-references.js";
import type { AttackKey, TargetBindingId } from "../../catalog/definitions/catalog-ids.js";
import type { EffectStepDefinition } from "../../catalog/definitions/effect-sequence.js";
import type { TargetReference } from "../../catalog/definitions/references.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { ConfirmedAttackTargets } from "../targeting/confirmed-targets.js";
import type { BattleUnit } from "../model/battle-unit.js";

/** 選択順のままの選択結果。束縛の解決結果をそのまま共有し、対象の配列は複製しない。 */
export interface AttackSelection {
  readonly units: readonly BattleUnit[];
}

/** 攻撃の起点。選択がまだ確定していない状態と、確定した結果が0体だった状態を区別する。 */
export type PlannedAttackOrigin =
  | { readonly status: "PENDING" }
  | { readonly status: "NONE" }
  | { readonly status: "RESOLVED"; readonly battleUnitId: BattleUnitId };

/** DAMAGE参照1件の確定対象。同じ効果定義IDを起点と隣接対象に使えるため、定義内の位置で区別する。 */
export interface PlannedAttackReference {
  readonly path: string;
  readonly target: TargetReference;
  /** 未確定（遅れて評価する束縛・契機の無い解決）なら`undefined`。 */
  readonly selection: AttackSelection | undefined;
}

/**
 * スキル使用1回の中で、攻撃1つについて確定した種別・起点・対象。効果の適用順や肩代わりとは
 * 独立した「元の対象」であり、確定した内容はその後変更しない。
 */
export interface PlannedAttack {
  readonly definition: AttackDefinition;
  readonly origin: PlannedAttackOrigin;
  readonly references: readonly PlannedAttackReference[];
  /**
   * R-TGT-12: 陣営を重みで選ぶ抽選の攻撃のうち、最初に抽選された敵以外へ向かうもの。
   * 引き寄せ・肩代わりを受けない（R-INT-02）。
   */
  readonly passesInterception?: true;
}

/** R-TGT-12: 陣営を重みで選ぶ抽選の束縛と、その中で最初に選ばれた敵。 */
export interface SideWeightedDraws {
  readonly targetBindingIds: ReadonlySet<TargetBindingId>;
  /** 使用者から見た敵が1体も選ばれなければ`undefined`。 */
  readonly firstEnemyUnitId: BattleUnitId | undefined;
}

/** 対象参照の選択結果を返す。未確定なら`undefined`。対象を選び直してはならない。 */
export type AttackSelectionLookup = (reference: TargetReference) => AttackSelection | undefined;

function originOf(
  { origin }: AttackDefinition,
  lookup: AttackSelectionLookup,
): PlannedAttackOrigin {
  const selection = lookup(
    "targetBindingId" in origin
      ? { kind: "BINDING", targetBindingId: origin.targetBindingId }
      : origin,
  );
  if (selection === undefined) {
    return { status: "PENDING" };
  }
  const [first] = selection.units;
  return first === undefined
    ? { status: "NONE" }
    : { status: "RESOLVED", battleUnitId: first.battleUnitId };
}

/** 未確定の部分だけを`lookup`の結果で埋める。確定済みの起点・対象には触れない。 */
export function settlePlannedAttack(
  attack: PlannedAttack,
  lookup: AttackSelectionLookup,
): PlannedAttack {
  return {
    ...attack,
    origin:
      attack.origin.status === "PENDING" ? originOf(attack.definition, lookup) : attack.origin,
    references: attack.references.map((reference) =>
      reference.selection === undefined
        ? { ...reference, selection: lookup(reference.target) }
        : reference,
    ),
  };
}

/** `before`から`after`までに新しく確定した起点・対象。何も確定していなければ空を返す。 */
export function newlyConfirmedTargets(
  before: PlannedAttack | undefined,
  after: PlannedAttack,
): readonly ConfirmedAttackTargets[] {
  const originConfirmed =
    after.origin.status !== "PENDING" && (before?.origin.status ?? "PENDING") === "PENDING";
  const references = after.references.flatMap(({ path, selection }, index) =>
    selection === undefined || before?.references[index]?.selection !== undefined
      ? []
      : [{ path, targetUnitIds: selection.units.map((unit) => unit.battleUnitId) }],
  );
  if (!originConfirmed && references.length === 0) {
    return [];
  }
  const { attackKey, attackType } = after.definition;
  return [
    {
      attackKey,
      attackType,
      ...(originConfirmed && after.origin.status === "RESOLVED"
        ? { originUnitId: after.origin.battleUnitId }
        : {}),
      references,
    },
  ];
}

function passesInterception(
  { definition, origin }: PlannedAttack,
  draws: SideWeightedDraws | undefined,
): boolean {
  return (
    draws !== undefined &&
    "targetBindingId" in definition.origin &&
    draws.targetBindingIds.has(definition.origin.targetBindingId) &&
    origin.status === "RESOLVED" &&
    origin.battleUnitId !== draws.firstEnemyUnitId
  );
}

/** 攻撃ごとの確定対象を`attackKey`で引けるようにする。 */
export function planAttacks(
  attacks: readonly AttackDefinition[],
  steps: readonly EffectStepDefinition[],
  lookup: AttackSelectionLookup,
  draws?: SideWeightedDraws,
): Map<AttackKey, PlannedAttack> {
  const locations = attackReferences(steps);
  return new Map(
    attacks.map((definition) => {
      const references = locations.get(definition.attackKey) ?? [];
      const unsettled: PlannedAttack = {
        definition,
        origin: { status: "PENDING" },
        references: references.map(({ path, target }) => ({ path, target, selection: undefined })),
      };
      const planned = settlePlannedAttack(unsettled, lookup);
      return [
        definition.attackKey,
        passesInterception(planned, draws) ? { ...planned, passesInterception: true } : planned,
      ];
    }),
  );
}
