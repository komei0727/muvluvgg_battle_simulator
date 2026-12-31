import type { EventUnitRole } from "../../catalog/definitions/event-unit-role.js";
import {
  eventUnitIdOf,
  requireEventUnit,
  type TriggerEventPayload,
} from "./trigger-event-payload.js";
import {
  markerStackTotal,
  referencedMarkerStacks,
  satisfiesMarkerCondition,
} from "../model/marker-holdings.js";
import { compareNumbers } from "../../catalog/definitions/numeric-comparison.js";
import type { MarkerReference } from "../../catalog/definitions/marker-reference.js";
import {
  cumulativeDamageDealtOf,
  heldAttributes,
  hitPointRatio,
  isDefeated,
  isWithdrawn,
  type BattleUnit,
} from "../model/battle-unit.js";
import { toGlobalCoordinate } from "../model/global-coordinate.js";
import { frontDirectionStep, manhattanDistance } from "./position-policy.js";
import {
  availableAttractionOf,
  decideAttraction,
  moveAttractorToFront,
  replaceTriggeredTarget,
  UNDECIDED_ATTRACTION,
  type AttractionState,
} from "./attraction.js";
import { opponentOf, type Side } from "../../shared/side.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { EffectInstanceId, SkillUseId } from "../../shared/event-ids.js";
import type {
  Role,
  Side as SelectorSide,
  UnitType,
} from "../../catalog/definitions/catalog-enums.js";
import type {
  AreaDefinition,
  SideWeights,
  TargetFilterDefinition,
  TargetOrderEntry,
  TargetOrderKey,
  TargetSelectorDefinition,
} from "../../catalog/definitions/target-selector-definition.js";
import type { TargetReference } from "../../catalog/definitions/references.js";
import type { TargetBindingId, UnitDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { UnitDefinition } from "../../catalog/definitions/unit-definition.js";
import { DomainValidationError } from "../../shared/errors.js";
import type { RandomSource } from "../../ports/random-source.js";

const ROW_ORDER: Record<BattleUnit["position"]["row"], number> = { FRONT: 0, BACK: 1 };

/** R-TGT-09で`base: BINDING`が参照する、同じEffectSequence内で定義順に解決済みのtargetBinding。 */
export type ResolvedTargetBindings = ReadonlyMap<TargetBindingId, readonly BattleUnit[]>;

const EMPTY_RESOLVED_BINDINGS: ResolvedTargetBindings = new Map();

/**
 * R-TGT-09/CAP_TRIGGER_CONTEXT（RES-005、Issue #172）: `selector.kind`または
 * `BINDING_DERIVED.base`が参照する`TRIGGER_SOURCE`/`TRIGGER_TARGET`の解決先。
 * 呼び出し側（`passive-activation-service.ts`）が候補検出に使った
 * `TriggerCandidateEvent`の`sourceUnitId`/`targetUnitIds`をそのまま渡す
 * （`BattleUnit`をここで解決・保持すると、先行する
 * EffectActionや子PS連鎖が対象のHP・combatStatsを変更した後でも古いスナップ
 * ショットを読み続けてしまう。IDだけを保持し、実際に`BattleUnit`が必要な
 * 各呼び出し元が、その時点の最新`allUnits`/`box.units`/`working`から都度
 * 解決し直す）。`skill-resolution-service.ts`もこの同じ型を再利用する。
 */
export interface TriggerContext {
  readonly triggerSourceUnitId?: BattleUnitId;
  readonly triggerTargetUnitIds?: readonly BattleUnitId[];
  /**
   * R-PS-04（`TRIGGER_PRIMARY_TARGET`）: 契機のスキル使用が実際に処理した対象を処理順に
   * 並べたもの。契機がスキル使用に属さなければ持たず、契機イベントの対象では代用しない。
   */
  readonly triggerProcessedTargetUnitIds?: readonly BattleUnitId[];
  /**
   * CAP_TRIGGER_PAYLOAD_IN_RESOLUTION（Issue #247 M7-001D）: 候補検出に使った
   * トリガーイベント自身の`payload`。`resolution.steps`側の`EVENT_PAYLOAD`
   * 条件（`effect-step-condition-evaluator.ts`）がこれを参照できるよう、
   * `passive-activation-service.ts`が候補検出へ使ったイベントの`payload`を
   * そのまま伝搬する。
   */
  readonly triggerEventPayload?: TriggerEventPayload;
  /**
   * R-SKL-08（`TRIGGER_SKILL_USE_DAMAGE_*`）: このPSを発動させた原因イベントが属する
   * スキル使用の`SkillUseId`。元攻撃全体で与えた・受けたダメージの合計を引く鍵になる。
   * AS/EX使用・Memory由来の解決や、スキル使用に属さない契機では`undefined`。
   */
  readonly triggerSkillUseId?: SkillUseId;
  /**
   * R-TGT-14: 誘引で相手を読み替えた文脈が持つ、読み替える前の文脈。契機の相手を候補にする
   * 指定は、指定ごとの絞り込み条件で誘引を判定するため、こちらから本来の相手を読む。
   */
  readonly beforeAttraction?: TriggerContext;
}

/**
 * `05_ドメインモデル.md`「TargetBinding / TargetSelector」: Catalogの`side`は使用者から見た相対陣営を表す。
 * `battle/skill`の`FormulaEvaluator`（`ALIVE_UNIT_COUNT_SCALE`、RES-001/Issue #175）も
 * 同じ相対陣営解決を再利用する（`no-restricted-imports`は`battle/skill`→`battle/targeting`
 * を許可している）。
 */
export function matchesRelativeSide(
  unit: BattleUnit,
  actor: BattleUnit,
  side: SelectorSide,
): boolean {
  return matchesRelativeSideOf(unit, actor.side, side);
}

/**
 * R-MEM-04「使用者はMemoryを指定した陣営を source side とする」: Memory由来の
 * 解決には使用者BattleUnitが存在しないため、相対陣営の基準を`Side`だけで表す版。
 * `matchesRelativeSide`（使用者ユニットを持つ通常のSkill/PS経路）はこの関数へ
 * 委譲する — 相対陣営の解決規則自体は使用者の`side`しか使わないため、両者が
 * 分岐して食い違うことがない。
 */
export function matchesRelativeSideOf(
  unit: BattleUnit,
  actorSide: Side,
  side: SelectorSide,
): boolean {
  if (side === "ALL") {
    return true;
  }
  const opposite = opponentOf(actorSide);
  const absoluteSide = side === "ALLY" ? actorSide : opposite;
  return unit.side === absoluteSide;
}

/**
 * R-MEM-04「使用者はMemoryを指定した陣営を source side とし、対象参照の`SELF`は
 * 使用できない」: Memory の `triggeredEffects` 解決には使用者BattleUnitが存在
 * しないため、対象解決の基準を「陣営だけ」で表す発生源。`BattleUnit`は
 * `memorySource`フィールドを持たないため、両者は構造的に判別できる
 * （既存のSkill/PS経路は`BattleUnit`をそのまま渡し続けられる）。
 */
export interface MemoryResolutionSource {
  readonly side: Side;
  readonly memorySource: true;
}

/** 対象解決の基準（通常のSkill/PS使用者、またはMemoryのsource side）。 */
export type ResolutionSource = BattleUnit | MemoryResolutionSource;

export function createMemoryResolutionSource(side: Side): MemoryResolutionSource {
  return { side, memorySource: true };
}

export function isMemoryResolutionSource(
  source: ResolutionSource,
): source is MemoryResolutionSource {
  return "memorySource" in source;
}

/**
 * 使用者BattleUnitを必要とする対象解決（`SELF`、使用者からの距離順、
 * `SELF_LOWEST_PRIORITY`、areaのbase）から呼ぶ。Memory由来の解決では
 * 使用者が存在しないため、黙って候補0件にせず明確に拒否する
 * （R-MEM-04「具体的な発生源 BattleUnit が必要なEffectActionをMemoryから使用
 * する場合は、Catalog検証またはpreflightで拒否する」と同じ隔離方針で、
 * Catalog整合性検証／preflightが本来ここへ到達させない）。
 */
export function requireSourceUnit(source: ResolutionSource, feature: string): BattleUnit {
  if (isMemoryResolutionSource(source)) {
    throw new DomainValidationError(
      "selector",
      `${feature} requires a source BattleUnit, which Memory triggeredEffects do not have (R-MEM-04)`,
    );
  }
  return source;
}

const EMPTY_UNIT_DEFINITIONS: ReadonlyMap<UnitDefinitionId, UnitDefinition> = new Map();

/** TGT-002（CAP_TARGET_FILTER_ORDER）: UNIT_TYPE/ROLE/AFFILIATION/CHARACTERフィルタ・UNIT_TYPE_PRIORITY/ROLE_PRIORITY orderが要る静的Catalogデータ。 */
function lookupUnitDefinition(
  unit: BattleUnit,
  unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition>,
): UnitDefinition {
  const definition = unitDefinitions.get(unit.unitDefinitionId);
  if (definition === undefined) {
    throw new DomainValidationError(
      "unitDefinitions",
      `no UnitDefinition found for unitDefinitionId "${unit.unitDefinitionId}"`,
    );
  }
  return definition;
}

interface FilterContext {
  readonly source: ResolutionSource;
  readonly allUnits: readonly BattleUnit[];
  readonly resolvedBindings: ResolvedTargetBindings;
  readonly unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition>;
}

/** TARGET_EXCLUDE_RESOLVED_UNIT（TGT-002）: SELF/BINDINGのみ対応（TRIGGER_SOURCE/TRIGGER_TARGET/LAST_*はM7スコープ外）。 */
function resolveExcludeReferenceUnits(
  reference: TargetReference,
  source: ResolutionSource,
  resolvedBindings: ResolvedTargetBindings,
): readonly BattleUnit[] {
  if (reference.kind === "SELF") {
    return [requireSourceUnit(source, 'EXCLUDE_RESOLVED_UNIT with reference kind "SELF"')];
  }
  if (reference.kind === "BINDING") {
    const targetBindingId = reference.targetBindingId as TargetBindingId;
    const units = resolvedBindings.get(targetBindingId);
    if (units === undefined) {
      throw new DomainValidationError(
        "filter.reference.targetBindingId",
        `targetBindingId "${targetBindingId}" was not resolved from targetBindings`,
      );
    }
    return units;
  }
  throw new DomainValidationError(
    "filter.reference.kind",
    `kind "${reference.kind}" is not supported by EXCLUDE_RESOLVED_UNIT (only SELF/BINDING, M7 scope)`,
  );
}

/**
 * R-TGT-09 #3（TGT-002、CAP_TARGET_FILTER_ORDER）: `filters`を定義順にAND評価する
 * （複数filterは暗黙のAND、`AND`/`OR`/`NOT`は入れ子条件として評価する）。
 */
function matchesFilter(
  filter: TargetFilterDefinition,
  candidate: BattleUnit,
  ctx: FilterContext,
): boolean {
  switch (filter.kind) {
    case "POSITION_ROW":
      return candidate.position.row === filter.row;
    case "POSITION_COLUMN":
      return candidate.position.column === filter.column;
    case "POSITION_SLOT":
      return candidate.position.row === filter.row && candidate.position.column === filter.column;
    case "UNIT_TYPE":
      return lookupUnitDefinition(candidate, ctx.unitDefinitions).unitType === filter.unitType;
    case "ROLE":
      return lookupUnitDefinition(candidate, ctx.unitDefinitions).role === filter.role;
    case "ATTRIBUTE":
      // R-ATR-04（Issue #687）: メイン属性・サブ属性いずれかへの存在量化。
      return heldAttributes(candidate).includes(filter.attribute);
    case "AFFILIATION":
      return lookupUnitDefinition(candidate, ctx.unitDefinitions).metadata.affiliations.includes(
        filter.affiliationId,
      );
    case "CHARACTER":
      return (
        lookupUnitDefinition(candidate, ctx.unitDefinitions).metadata.characterId ===
        filter.characterId
      );
    case "UNIT_DEFINITION":
      return candidate.unitDefinitionId === filter.unitDefinitionId;
    case "HAS_MARKER":
      return satisfiesMarkerCondition(candidate.markers, filter);
    case "HP_RATIO":
      return compareNumbers(hitPointRatio(candidate), filter.op, filter.value);
    case "EXCLUDE_RESOLVED_UNIT": {
      const excluded = resolveExcludeReferenceUnits(
        filter.reference,
        ctx.source,
        ctx.resolvedBindings,
      );
      return !excluded.some((unit) => unit.battleUnitId === candidate.battleUnitId);
    }
    case "MARKER_IN_AREA": {
      // 戦闘不能者にもマーカーは残るため、明示的な
      // includeDefeated指定がない限り、所在判定の対象からも除外する
      // （候補自身の戦闘不能除外はR-TGT-01 #2/R-TGT-09 #2で既に済んでいる）。
      const areaPool = applyArea(filter.area, candidate, ctx.allUnits).filter(
        (unit) => !isDefeated(unit),
      );
      return areaPool.some((unit) => markerStackTotal(unit.markers, filter.markerId) !== undefined);
    }
    case "AND":
      return filter.conditions.every((condition) => matchesFilter(condition, candidate, ctx));
    case "OR":
      return filter.conditions.some((condition) => matchesFilter(condition, candidate, ctx));
    case "NOT":
      return !matchesFilter(filter.condition, candidate, ctx);
  }
}

/**
 * R-TGT-02: 使用者からのマンハッタン距離昇順→対象側の行（前列、後列）→対象の列
 * （絶対左、中央、右）。
 *
 * R-MEM-04: Memory由来の解決には使用者が存在しないため、Memoryを指定した陣営の前衛中央に
 * 使用者がいるものとして距離を数える。基準はこの順だけに使い、距離そのものを意味に持つ
 * `NEAREST`/`FARTHEST`は使用者を要求して拒否する。
 */
function compareDefaultOrder(source: ResolutionSource) {
  const origin = isMemoryResolutionSource(source)
    ? toGlobalCoordinate(source.side, { column: "CENTER", row: "FRONT" })
    : source.globalCoordinate;
  return (a: BattleUnit, b: BattleUnit): number => {
    const distanceA = manhattanDistance(origin, a.globalCoordinate);
    const distanceB = manhattanDistance(origin, b.globalCoordinate);
    if (distanceA !== distanceB) {
      return distanceA - distanceB;
    }
    if (ROW_ORDER[a.position.row] !== ROW_ORDER[b.position.row]) {
      return ROW_ORDER[a.position.row] - ROW_ORDER[b.position.row];
    }
    return a.globalCoordinate.x - b.globalCoordinate.x;
  };
}

/** R-TGT-03: R-TGT-02の並び全体を逆順にする（距離だけでなく行・列の同点判定も反転する）。 */
function compareFarthestOrder(source: ResolutionSource) {
  const base = compareDefaultOrder(requireSourceUnit(source, 'order key "FARTHEST"'));
  return (a: BattleUnit, b: BattleUnit): number => -base(a, b);
}

/**
 * R-TGT-06「列優先」の行(前後列)版: 指定した行を先に並べ、同じ優先度の候補は
 * `compareByOrder`側で付加される`compareDefaultOrder`フォールバックへ委ねる
 * （単独の比較キーとして`order`配列内の他キーと組み合わせられる、production
 * Catalogの`["FRONT_ROW", "DEFAULT"]`のような並びに対応するため）。
 */
function compareRowPriority(priorityRow: BattleUnit["position"]["row"]) {
  return (a: BattleUnit, b: BattleUnit): number => {
    const rankA = a.position.row === priorityRow ? 0 : 1;
    const rankB = b.position.row === priorityRow ? 0 : 1;
    return rankA - rankB;
  };
}

function exGaugeRatio(unit: BattleUnit): number {
  return unit.maximumExtraGauge === 0 ? 0 : unit.currentExtraGauge / unit.maximumExtraGauge;
}

/** TGT-002（CAP_TARGET_FILTER_ORDER）: R-TGT-02の距離部分のみを単独比較キーとして使う（`["FRONT_ROW", "NEAREST", "LEFT_TO_RIGHT"]`のような分解済み並びに対応）。 */
function compareNearestOrder(source: ResolutionSource) {
  const actor = requireSourceUnit(source, 'order key "NEAREST"');
  return (a: BattleUnit, b: BattleUnit): number =>
    manhattanDistance(actor.globalCoordinate, a.globalCoordinate) -
    manhattanDistance(actor.globalCoordinate, b.globalCoordinate);
}

function compareLeftToRight(a: BattleUnit, b: BattleUnit): number {
  return a.globalCoordinate.x - b.globalCoordinate.x;
}

function compareLowestHpRatio(a: BattleUnit, b: BattleUnit): number {
  return hitPointRatio(a) - hitPointRatio(b);
}

function compareHighestHpRatio(a: BattleUnit, b: BattleUnit): number {
  return hitPointRatio(b) - hitPointRatio(a);
}

function compareHighestAttack(a: BattleUnit, b: BattleUnit): number {
  return b.combatStats.attack - a.combatStats.attack;
}

function compareLowestAttack(a: BattleUnit, b: BattleUnit): number {
  return a.combatStats.attack - b.combatStats.attack;
}

function compareHighestDefense(a: BattleUnit, b: BattleUnit): number {
  return b.combatStats.defense - a.combatStats.defense;
}

function compareLowestDefense(a: BattleUnit, b: BattleUnit): number {
  return a.combatStats.defense - b.combatStats.defense;
}

function compareHighestCriticalRate(a: BattleUnit, b: BattleUnit): number {
  return b.combatStats.criticalRate - a.combatStats.criticalRate;
}

function compareLowestMaxHp(a: BattleUnit, b: BattleUnit): number {
  return a.combatStats.maximumHp - b.combatStats.maximumHp;
}

function compareHighestMaxHp(a: BattleUnit, b: BattleUnit): number {
  return b.combatStats.maximumHp - a.combatStats.maximumHp;
}

/** `LOWEST_HP_RATIO`と異なり現在HPの絶対値で比較する（Issue #674）。 */
function compareLowestCurrentHp(a: BattleUnit, b: BattleUnit): number {
  return a.currentHp - b.currentHp;
}

/** `compareLowestCurrentHp`と対（Issue #682）。「最もHPの多い敵」のような原文向け。 */
function compareHighestCurrentHp(a: BattleUnit, b: BattleUnit): number {
  return b.currentHp - a.currentHp;
}

/** 「最も累計ダメージの多い味方」向け（Issue #700）。一度も与ダメージが無いユニットは0として並ぶ。 */
function compareHighestCumulativeDamageDealt(a: BattleUnit, b: BattleUnit): number {
  return cumulativeDamageDealtOf(b) - cumulativeDamageDealtOf(a);
}

function compareHighestExGaugeRatio(a: BattleUnit, b: BattleUnit): number {
  return exGaugeRatio(b) - exGaugeRatio(a);
}

function compareFastest(a: BattleUnit, b: BattleUnit): number {
  return b.combatStats.actionSpeed - a.combatStats.actionSpeed;
}

function compareSlowest(a: BattleUnit, b: BattleUnit): number {
  return a.combatStats.actionSpeed - b.combatStats.actionSpeed;
}

/** TARGET_ORDER_UNITTYPE_OR_SELF_EXCLUDEテーマ:「自身以外を優先」— 自身をhard excludeせず末尾へ回す（自身しかいない場合は自身が残る）。 */
function compareSelfLowestPriority(source: ResolutionSource) {
  const actor = requireSourceUnit(source, 'order key "SELF_LOWEST_PRIORITY"');
  return (a: BattleUnit, b: BattleUnit): number => {
    const rankA = a.battleUnitId === actor.battleUnitId ? 1 : 0;
    const rankB = b.battleUnitId === actor.battleUnitId ? 1 : 0;
    return rankA - rankB;
  };
}

/**
 * R-TGT-04「隣接2体」: 基準対象から見た方向を、俯瞰図（共通座標）で上→左→右→下の
 * 順に並べる。上下は陣営の前後ではなく共通座標のy（小さいほど上）なので、敵盤面では
 * 後列、味方盤面では前列が基準の上になる。方向は基準との座標差だけで決まるため、
 * 隣接範囲（`ADJACENT_ORTHOGONAL`）で絞った候補にだけ意味を持つ。
 */
function compareAdjacentDirection(base: BattleUnit | undefined) {
  // 基準が不在なら範囲の候補も0件になり、並べる対象がない。
  if (base === undefined) {
    return (): number => 0;
  }
  const rank = (unit: BattleUnit): number => {
    const dy = unit.globalCoordinate.y - base.globalCoordinate.y;
    const dx = unit.globalCoordinate.x - base.globalCoordinate.x;
    if (dy < 0) return 0;
    if (dy > 0) return 3;
    return dx < 0 ? 1 : 2;
  };
  return (a: BattleUnit, b: BattleUnit): number => rank(a) - rank(b);
}

/** R-TGT-13: 契機の対象を先頭に置く。契機の対象どうし・それ以外どうしの順は後続の比較キーへ委ねる。 */
function compareTriggerTargetFirst(triggerContext: TriggerContext | undefined) {
  const triggerTargetUnitIds = triggerContext?.triggerTargetUnitIds;
  if (triggerTargetUnitIds === undefined) {
    throw new DomainValidationError(
      "selector.order",
      'order key "TRIGGER_TARGET_FIRST" requires a triggerContext.triggerTargetUnitIds (R-TGT-13)',
    );
  }
  const rank = (unit: BattleUnit): number =>
    triggerTargetUnitIds.includes(unit.battleUnitId) ? 0 : 1;
  return (a: BattleUnit, b: BattleUnit): number => rank(a) - rank(b);
}

const SINGLE_KEY_ORDER_COMPARATORS: Record<
  TargetOrderKey,
  (
    source: ResolutionSource,
    base: BattleUnit | undefined,
    triggerContext: TriggerContext | undefined,
  ) => (a: BattleUnit, b: BattleUnit) => number
> = {
  DEFAULT: compareDefaultOrder,
  NEAREST: compareNearestOrder,
  FARTHEST: compareFarthestOrder,
  FRONT_ROW: () => compareRowPriority("FRONT"),
  BACK_ROW: () => compareRowPriority("BACK"),
  LEFT_TO_RIGHT: () => compareLeftToRight,
  LOWEST_HP_RATIO: () => compareLowestHpRatio,
  HIGHEST_HP_RATIO: () => compareHighestHpRatio,
  HIGHEST_ATTACK: () => compareHighestAttack,
  LOWEST_ATTACK: () => compareLowestAttack,
  HIGHEST_DEFENSE: () => compareHighestDefense,
  LOWEST_DEFENSE: () => compareLowestDefense,
  HIGHEST_CRITICAL_RATE: () => compareHighestCriticalRate,
  LOWEST_MAX_HP: () => compareLowestMaxHp,
  HIGHEST_MAX_HP: () => compareHighestMaxHp,
  LOWEST_CURRENT_HP: () => compareLowestCurrentHp,
  HIGHEST_CURRENT_HP: () => compareHighestCurrentHp,
  HIGHEST_CUMULATIVE_DAMAGE_DEALT: () => compareHighestCumulativeDamageDealt,
  HIGHEST_EX_GAUGE_RATIO: () => compareHighestExGaugeRatio,
  FASTEST: () => compareFastest,
  SLOWEST: () => compareSlowest,
  SELF_LOWEST_PRIORITY: compareSelfLowestPriority,
  ADJACENT_DIRECTION: (_source, base) => compareAdjacentDirection(base),
  TRIGGER_TARGET_FIRST: (_source, _base, triggerContext) =>
    compareTriggerTargetFirst(triggerContext),
  // R-TGT-11: 抽選は比較では表せないため、ここでは既定順（fallback）へ委ね、
  // 並べ替えた後の候補を`drawRandomOrder`が並べ直す。
  RANDOM: () => () => 0,
};

/** TARGET_ORDER_MARKER_COUNTテーマ: Marker所持数（`markerIds`指定時は合計）を比較キーにする。 */
function compareMarkerCount(reference: MarkerReference, direction: "ASC" | "DESC") {
  const sign = direction === "ASC" ? 1 : -1;
  return (a: BattleUnit, b: BattleUnit): number =>
    sign *
    (referencedMarkerStacks(a.markers, reference) - referencedMarkerStacks(b.markers, reference));
}

/** TARGET_ORDER_UNITTYPE_OR_SELF_EXCLUDEテーマ: 指定unitTypeを優先する。 */
function compareUnitTypePriority(
  unitType: UnitType,
  unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition>,
) {
  const rank = (unit: BattleUnit): number =>
    lookupUnitDefinition(unit, unitDefinitions).unitType === unitType ? 0 : 1;
  return (a: BattleUnit, b: BattleUnit): number => rank(a) - rank(b);
}

/** 指定ロールを優先する。同じロール同士・その他同士の順は後続の比較キーへ委ねる。 */
function compareRolePriority(
  role: Role,
  unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition>,
) {
  const rank = (unit: BattleUnit): number =>
    lookupUnitDefinition(unit, unitDefinitions).role === role ? 0 : 1;
  return (a: BattleUnit, b: BattleUnit): number => rank(a) - rank(b);
}

/** パラメータ付き`order`要素の比較関数。 */
function parameterizedOrderComparator(
  entry: Exclude<TargetOrderEntry, string>,
  unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition>,
) {
  switch (entry.kind) {
    case "MARKER_COUNT":
      return compareMarkerCount(entry, entry.direction);
    case "UNIT_TYPE_PRIORITY":
      return compareUnitTypePriority(entry.unitType, unitDefinitions);
    case "ROLE_PRIORITY":
      return compareRolePriority(entry.role, unitDefinitions);
  }
}

/**
 * R-TGT-09 #5: `order`を上から順に比較キーとして適用し、候補順を一意にする。
 * 各キーは単独の比較（同点なら0を返す）で、production Catalogの
 * `["FRONT_ROW", "DEFAULT"]`のように配列内で組み合わせられることを前提とする
 * （`FARTHEST`は例外的にR-TGT-03の全体反転そのものであり単独で一意な順序になる）。
 * 指定された全キーが同点の場合も、盤面上の位置は一意なため`compareDefaultOrder`
 * で必ず順序を確定する。`MARKER_COUNT`/`UNIT_TYPE_PRIORITY`/`ROLE_PRIORITY`はパラメータ付き
 * オブジェクト形式の`TargetOrderEntry`（TGT-002）。
 */
function compareByOrder(
  orderEntries: readonly TargetOrderEntry[],
  source: ResolutionSource,
  unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition>,
  base: BattleUnit | undefined,
  triggerContext: TriggerContext | undefined,
) {
  const comparators = orderEntries.map((entry) => {
    if (typeof entry !== "string") {
      return parameterizedOrderComparator(entry, unitDefinitions);
    }
    const factory = SINGLE_KEY_ORDER_COMPARATORS[entry];
    if (factory === undefined) {
      throw new DomainValidationError(
        "selector.order",
        `order key "${entry}" is not supported by this TargetSelectionPolicy (TGT-002/CAP_TARGET_FILTER_ORDER scope)`,
      );
    }
    return factory(source, base, triggerContext);
  });
  const fallback = compareDefaultOrder(source);
  return (a: BattleUnit, b: BattleUnit): number => {
    for (const compare of comparators) {
      const result = compare(a, b);
      if (result !== 0) {
        return result;
      }
    }
    return fallback(a, b);
  };
}

/**
 * R-TGT-09 #1 `BINDING_DERIVED`の`base`解決。`kind: BINDING_DERIVED`以外は
 * 常に使用者(`actor`)を暗黙のbaseとする（`UT-CAT-TSEL-007`: `kind: SELF`と
 * `area: SAME_ROW_AS_BASE`のような組み合わせもCatalog上は許容されるため）。
 */
function findUnit(allUnits: readonly BattleUnit[], id: BattleUnitId): BattleUnit | undefined {
  return allUnits.find((candidate) => candidate.battleUnitId === id);
}

function resolveBase(
  selector: TargetSelectorDefinition,
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  resolvedBindings: ResolvedTargetBindings,
  triggerContext?: TriggerContext,
): BattleUnit | undefined {
  if (selector.kind !== "BINDING_DERIVED") {
    return requireSourceUnit(source, "an area whose base is the implicit source unit");
  }
  const reference = selector.base as TargetReference;
  if (reference.kind === "SELF") {
    return requireSourceUnit(source, 'an area base of kind "SELF"');
  }
  if (reference.kind === "BINDING") {
    const targetBindingId = reference.targetBindingId as TargetBindingId;
    const units = resolvedBindings.get(targetBindingId);
    if (units === undefined) {
      throw new DomainValidationError(
        "selector.base.targetBindingId",
        `targetBindingId "${targetBindingId}" was not resolved from targetBindings`,
      );
    }
    return units[0];
  }
  if (reference.kind === "TRIGGER_SOURCE") {
    const unit =
      triggerContext?.triggerSourceUnitId !== undefined
        ? findUnit(allUnits, triggerContext.triggerSourceUnitId)
        : undefined;
    if (unit === undefined) {
      throw new DomainValidationError(
        "selector.base.kind",
        'kind "TRIGGER_SOURCE" requires a triggerContext.triggerSourceUnitId resolvable in allUnits (CAP_TRIGGER_CONTEXT/RES-005)',
      );
    }
    return unit;
  }
  if (reference.kind === "TRIGGER_TARGET") {
    // R-TGT-10「先頭の1体を基準対象とする」と同じ規約: `TRIGGER_TARGET`が複数
    // ユニットを指す場合も、areaの基準は先頭の1体とする。
    const firstId = triggerContext?.triggerTargetUnitIds?.[0];
    const unit = firstId !== undefined ? findUnit(allUnits, firstId) : undefined;
    if (unit === undefined) {
      throw new DomainValidationError(
        "selector.base.kind",
        'kind "TRIGGER_TARGET" requires a triggerContext.triggerTargetUnitIds resolvable in allUnits (CAP_TRIGGER_CONTEXT/RES-005)',
      );
    }
    return unit;
  }
  if (reference.kind === "TRIGGER_UNIT") {
    // 位置を読むだけなので、戦闘不能でも基準に使う。
    return requireEventUnit(
      triggerContext?.triggerEventPayload,
      reference.role as EventUnitRole,
      allUnits,
    );
  }
  throw new DomainValidationError(
    "selector.base.kind",
    `kind "${reference.kind}" is not supported by this TargetSelectionPolicy (M7 scope, see CAP_TRIGGER_CONTEXT/RES-005)`,
  );
}

/** R-TGT-04/05/09: baseを基準にした範囲。baseが存在しない場合は候補0件とする。 */
function applyArea(
  area: AreaDefinition,
  base: BattleUnit | undefined,
  pool: readonly BattleUnit[],
): readonly BattleUnit[] {
  if (base === undefined) {
    return [];
  }
  switch (area.kind) {
    // R-TGT-04: 基準対象と同じ陣営の盤面内で、上下左右1マス（陣営境界は越えない、斜めは含めない）。
    // `includeBase`なら基準対象自身も同じ集合に含める。
    case "ADJACENT_ORTHOGONAL":
      return pool.filter(
        (u) =>
          u.side === base.side &&
          (manhattanDistance(u.globalCoordinate, base.globalCoordinate) === 1 ||
            (area.includeBase === true && u.battleUnitId === base.battleUnitId)),
      );
    // R-TGT-05: 基準対象と同じ陣営の盤面内で、同じ列の1マス前。前列が基準なら候補なし。
    case "DIRECTLY_AHEAD_OF_BASE": {
      const targetY = base.globalCoordinate.y + frontDirectionStep(base.side);
      return pool.filter(
        (u) =>
          u.side === base.side &&
          u.globalCoordinate.x === base.globalCoordinate.x &&
          u.globalCoordinate.y === targetY,
      );
    }
    case "BEHIND_BASE": {
      const targetY = base.globalCoordinate.y - frontDirectionStep(base.side);
      return pool.filter(
        (u) =>
          u.side === base.side &&
          u.globalCoordinate.x === base.globalCoordinate.x &&
          u.globalCoordinate.y === targetY,
      );
    }
    case "SAME_ROW_AS_BASE":
      return pool.filter(
        (u) =>
          u.side === base.side &&
          u.globalCoordinate.y === base.globalCoordinate.y &&
          (area.includeBase || u.battleUnitId !== base.battleUnitId),
      );
    case "SAME_COLUMN_AS_BASE":
      return pool.filter(
        (u) =>
          u.side === base.side &&
          u.globalCoordinate.x === base.globalCoordinate.x &&
          (area.includeBase || u.battleUnitId !== base.battleUnitId),
      );
    default:
      throw new DomainValidationError(
        "selector.area.kind",
        `area kind "${area.kind}" is not supported by this TargetSelectionPolicy (M7 scope)`,
      );
  }
}

function triggerPoolIds(
  kind: "TRIGGER_SOURCE" | "TRIGGER_TARGET" | "TRIGGER_UNIT",
  selector: TargetSelectorDefinition,
  triggerContext: TriggerContext | undefined,
): readonly BattleUnitId[] | undefined {
  switch (kind) {
    case "TRIGGER_SOURCE":
      return triggerContext?.triggerSourceUnitId === undefined
        ? undefined
        : [triggerContext.triggerSourceUnitId];
    case "TRIGGER_TARGET":
      return triggerContext?.triggerTargetUnitIds;
    case "TRIGGER_UNIT":
      return [eventUnitIdOf(triggerContext?.triggerEventPayload, selector.role as EventUnitRole)];
  }
}

/**
 * `TargetSelectionPolicy` (`05_ドメインモデル.md`)。R-TGT-01（候補生成、自分自身のみ
 * 対象の特例、候補0体）、R-TGT-02（デフォルト順）、R-TGT-03（最も遠い）、R-TGT-04
 * （隣接）、R-TGT-05（目の前）、R-TGT-06（前後列優先順）、R-TGT-07（対象数不足）、
 * R-TGT-09（`kind`→戦闘不能除外→`filters`→`area`→`order`→`count`→`fallback`の評価順、
 * `BINDING_DERIVED`の`base`解決）、R-TGT-10/CAP_TARGET_BINDING_FALLBACK（Issue #168/
 * TGT-003: `count`適用後の候補が0件かつ`fallback`があれば、`fallback`自身を同じ
 * `resolveTargets`で再帰的に評価する）を実装する。`filters`（非空）と`order`の
 * 残り全キー・パラメータ付きエントリ（TGT-002、`CAP_TARGET_FILTER_ORDER`、
 * Issue #169）は`matchesFilter`/`compareByOrder`が評価する。`filter.reference`の
 * `EXCLUDE_RESOLVED_UNIT`はSELF/BINDINGのみ対応し、`selector.kind`/`base`の
 * `TRIGGER_SOURCE`/`TRIGGER_TARGET`/`TRIGGER_UNIT`は`triggerContext`（`CAP_TRIGGER_CONTEXT`、
 * RES-005、Issue #172）から解決する。`base`の`LAST_ACTION_TARGETS`/
 * `LAST_DAMAGED_TARGETS`参照は引き続き未対応のため例外を投げる。
 */
function resolveTriggerPool(
  kind: "TRIGGER_SOURCE" | "TRIGGER_TARGET" | "TRIGGER_UNIT",
  source: ResolutionSource,
  selector: TargetSelectorDefinition,
  allUnits: readonly BattleUnit[],
  triggerContext: TriggerContext | undefined,
): readonly BattleUnit[] {
  const ids = triggerPoolIds(kind, selector, triggerContext);
  if (ids === undefined) {
    throw new DomainValidationError(
      "selector.kind",
      `kind "${kind}" requires a matching triggerContext (CAP_TRIGGER_CONTEXT/RES-005)`,
    );
  }
  const units = ids.map((id) => {
    const unit = findUnit(allUnits, id);
    if (unit === undefined) {
      throw new DomainValidationError(
        "selector.kind",
        `kind "${kind}" referenced battleUnitId "${id}" that is not present in allUnits`,
      );
    }
    return unit;
  });
  return selector.side === undefined
    ? units
    : units.filter((u) => matchesRelativeSideOf(u, source.side, selector.side as SelectorSide));
}

/** R-TGT-08（TGT-004、Issue #167）: 消費された（第一優先対象として移動された）Stealth AppliedEffectインスタンス。 */
export interface StealthConsumption {
  readonly battleUnitId: BattleUnitId;
  readonly effectInstanceId: EffectInstanceId;
}

/**
 * R-TGT-11: `RANDOM`をどう扱うか。`PROBE`は選択を確定させない判定（行動選択の
 * 実行可否・`activationCondition`・PS発動条件）で、乱数を消費せず既定順のまま返す
 * — 判定のたびに乱数を引くと、同じseedでも判定の回数で以後の乱数列がずれる。
 * `COMMIT`は実際の解決で、`random`が無ければ抽選できないため拒否する。
 */
type TargetDraw =
  | { readonly mode: "PROBE" }
  | { readonly mode: "COMMIT"; readonly random: RandomSource | undefined };

const PROBE_DRAW: TargetDraw = { mode: "PROBE" };

/**
 * R-TGT-11: 既定順に並べた候補をFisher–Yatesで一様に並べ替える。先頭から順に
 * 「残りの候補からどれを置くか」を1回ずつ引くので、消費する乱数は候補数−1回
 * （候補が1体以下なら引かない）。
 */
function drawRandomOrder(ordered: readonly BattleUnit[], draw: TargetDraw): readonly BattleUnit[] {
  if (draw.mode === "PROBE") {
    return ordered;
  }
  if (draw.random === undefined) {
    throw new DomainValidationError(
      "selector.order",
      'order key "RANDOM" requires a random source when the selection is committed (R-TGT-11)',
    );
  }
  const shuffled = [...ordered];
  for (let i = 0; i < shuffled.length - 1; i += 1) {
    const j = i + Math.floor(draw.random.next() * (shuffled.length - i));
    [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
  }
  return shuffled;
}

/**
 * R-TGT-12: 陣営を重みで選び、その陣営の候補だけを残す。候補のいる陣営が1つだけなら選ぶ余地が
 * ないため、乱数を消費せずその陣営に決める。重みは味方→敵の順の累積で引く。
 */
function drawSide(
  ordered: readonly BattleUnit[],
  weights: SideWeights,
  actorSide: Side,
  draw: TargetDraw,
): readonly BattleUnit[] {
  const allies = ordered.filter((unit) => unit.side === actorSide);
  if (
    draw.mode === "PROBE" ||
    draw.random === undefined ||
    allies.length === 0 ||
    allies.length === ordered.length
  ) {
    return ordered;
  }
  const roll = draw.random.next() * (weights.ally + weights.enemy);
  return roll < weights.ally ? allies : ordered.filter((unit) => unit.side !== actorSide);
}

interface ResolveTargetsCoreResult {
  readonly selected: readonly BattleUnit[];
  readonly stealthConsumption?: StealthConsumption;
  /** 選択を決めたselector（fallbackを使った場合はそのfallback）が絞り込んで並べた候補。 */
  readonly candidates: readonly BattleUnit[];
  /** 選択を決めたselector。 */
  readonly decidingSelector: TargetSelectorDefinition;
  /** 選択を決めたselectorのfallbackの深さ（元のselectorなら0）。 */
  readonly fallbackDepth: number;
  /** R-TGT-14: この選択まで終えた時点の、スキル使用での誘引の成否。 */
  readonly attraction: AttractionState;
  /** R-TGT-14: 所持者へ置き換えた、契機の本来の相手。 */
  readonly attractedFrom?: BattleUnitId;
}

const EMPTY_CONSUMED_STEALTH_EFFECT_INSTANCE_IDS: ReadonlySet<EffectInstanceId> = new Set();

/**
 * `filters`（`POSITION_SLOT`、`AND`で組み合わされた
 * 場合も含む）が候補集合を定義上最大1体へ限定するかどうか。`POSITION_SLOT`は
 * row+columnの組で一意なスロットを指すため、選択対象が単一の陣営
 * （`side: "ALLY"`/`"ENEMY"`）に絞られている限り、そのスロットに存在しうる
 * ユニットは最大1体になる（呼び出し側`isStructurallySingleCandidateSelector`が
 * `side`側の絞り込みを別途確認する）。
 */
function filterStructurallyLimitsToSingleCandidate(filter: TargetFilterDefinition): boolean {
  switch (filter.kind) {
    case "POSITION_SLOT":
      return true;
    case "AND":
      // ANDは条件を狭める方向にしか働かないため、いずれか1つが単一候補への
      // 限定を保証すれば全体も保証される。
      return filter.conditions.some((condition) =>
        filterStructurallyLimitsToSingleCandidate(condition),
      );
    default:
      // OR/NOTを含むその他のkindは候補数の上限を一般に保証できないため、
      // 構造的な限定とはみなさない（安全側: Q-TGT-05の通常経路へ進める）。
      return false;
  }
}

/**
 * `area`が候補集合を定義上最大1体へ限定するかどうか。
 * `DIRECTLY_AHEAD_OF_BASE`/`BEHIND_BASE`は`applyArea`内部で`u.side === base.side`
 * かつ単一の(x, y)座標に絞り込むため、`selector.side`の値に関わらず常に最大1体
 * （その座標を占有できるユニットは高々1体）。他のarea kindは複数座標に及びうる
 * ため対象外。
 */
function areaStructurallyLimitsToSingleCandidate(area: AreaDefinition): boolean {
  return area.kind === "DIRECTLY_AHEAD_OF_BASE" || area.kind === "BEHIND_BASE";
}

/**
 * R-TGT-08 #6（自身を対象とする自身の
 * スキル）と#7（イベント／条件によって対象範囲が構造的に1体へ限定されている
 * 場合）が指す「構造的に1体」のselector。`kind`が`SELF`/`TRIGGER_SOURCE`/
 * `TRIGGER_TARGET`の場合は候補集合が使用者自身またはtrigger eventが渡した
 * 固定集合から構造的に導かれる。`SELECT`/`BINDING_DERIVED`は候補が盤面の
 * 生存状況に依存するため原則対象外だが（たとえ現在1件しかなくても、それは
 * Q-TGT-05の「代替対象なし」であり#7の「構造的な限定」ではない）、`filters`に
 * `POSITION_SLOT`（単一陣営に絞られている場合）や`area`に`DIRECTLY_AHEAD_OF_BASE`/
 * `BEHIND_BASE`を持つ場合は、盤面の生存状況とは無関係に候補が定義上1体以下へ
 * 限定されるため、これらも#7の「構造的な限定」として扱う。
 */
function isStructurallySingleCandidateSelector(selector: TargetSelectorDefinition): boolean {
  if (
    selector.kind === "SELF" ||
    selector.kind === "TRIGGER_SOURCE" ||
    selector.kind === "TRIGGER_TARGET" ||
    selector.kind === "TRIGGER_UNIT"
  ) {
    return true;
  }
  const isSingleSideSelector = selector.side === "ALLY" || selector.side === "ENEMY";
  if (
    isSingleSideSelector &&
    selector.filters.some((filter) => filterStructurallyLimitsToSingleCandidate(filter))
  ) {
    return true;
  }
  if (selector.area !== undefined && areaStructurallyLimitsToSingleCandidate(selector.area)) {
    return true;
  }
  return false;
}

/**
 * R-TGT-08「ステルス」#1〜#5: `order`適用後・`count`適用前の候補順に対し、
 * 第一優先対象（先頭）がStealth状態（`APPLY_STATUS`由来の`AppliedEffect`、
 * `statusKind === "STEALTH"`、R-ACTN-03）を持つ場合に限りそれを候補順の末尾へ
 * 移動する（非先頭のStealth所持者は順序を変更しない、#5）。TGT-004フェーズ2
 * （Issue #167。フェーズ1でMarkerState経由の
 * 予約IDアプローチから`AppliedEffect.statusKind`ベースへ設計変更——`APPLY_STATUS`は
 * `MarkerState`ではなく`AppliedEffect`として保持するR-ACTN-03に合わせた）。#6/#7
 * は`isStructurallySingleCandidateSelector`が真になるselectorで、かつ候補が1件
 * しかない場合だけ適用しない。それ以外（候補2件以上、またはSELECT/BINDING_DERIVEDで
 * 候補1件かつ構造的な限定なし）は#2〜#4（Q-TGT-05「移動後に代替対象が存在しない
 * 場合は、ステルスを消費したうえで元の対象へ発動する」を含む）へ進む（候補0件は
 * `selected.length === 0`のfallback判定へ委ねるため、ここでは扱わない）。移動は
 * Stealthの消費（`resolveEffectSequence`の呼び出し元が`EffectExpired`/
 * reason:"CONSUMPTION"として実際に失効させる、`expireEffects`）を伴うが、
 * この関数自体は純粋関数のため、消費対象（`StealthConsumption`）を返すだけで
 * `appliedEffects`を変更しない。
 */
function applyStealthRedirect(
  ordered: readonly BattleUnit[],
  selector: TargetSelectorDefinition,
  alreadyConsumedEffectInstanceIds: ReadonlySet<EffectInstanceId>,
): {
  readonly ordered: readonly BattleUnit[];
  readonly consumption?: StealthConsumption;
} {
  if (ordered.length === 0) {
    return { ordered };
  }
  // R-TGT-08 #6/#7: 候補が1件だけで、かつそれがselector自体によって構造的に
  // 導かれた候補集合（SELF/TRIGGER_SOURCE/TRIGGER_TARGET、または
  // POSITION_SLOT filter・DIRECTLY_AHEAD_OF_BASE/BEHIND_BASE areaによる
  // 定義上の1体限定）の場合は適用しない。候補が2件以上ある場合や、候補が1件
  // でもそのような構造的限定を持たないSELECT/BINDING_DERIVED（盤面の生存状況
  // 依存）の場合は、以降の通常処理（#2〜#4、Q-TGT-05の「代替対象なし」を含む）
  // へ進む。
  if (ordered.length === 1 && isStructurallySingleCandidateSelector(selector)) {
    return { ordered };
  }
  const [firstPriority, ...rest] = ordered as [BattleUnit, ...BattleUnit[]];
  const stealthEffect = firstPriority.appliedEffects.find(
    (effect) =>
      effect.statusKind === "STEALTH" &&
      !alreadyConsumedEffectInstanceIds.has(effect.effectInstanceId),
  );
  if (stealthEffect === undefined) {
    return { ordered };
  }
  return {
    // R-TGT-08 #3: 第一優先対象を候補順の最後へ移動する。
    ordered: [...rest, firstPriority],
    consumption: {
      battleUnitId: firstPriority.battleUnitId,
      effectInstanceId: stealthEffect.effectInstanceId,
    },
  };
}

/**
 * R-TGT-09 #1〜#5（と R-TGT-11 の抽選）: kind→戦闘不能除外→filters→area→order の順に
 * 候補を絞り込んで並べる。Stealth（R-TGT-08）・count・fallback は呼び出し側が適用する。
 * `triggerPool`は、契機の相手の代わりに同じ条件で絞り込む候補（R-TGT-14）。
 */
function orderCandidates(
  selector: TargetSelectorDefinition,
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  resolvedBindings: ResolvedTargetBindings,
  triggerContext: TriggerContext | undefined,
  unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition>,
  draw: TargetDraw,
  triggerPool?: readonly BattleUnit[],
): readonly BattleUnit[] {
  if (
    selector.order.includes("ADJACENT_DIRECTION") &&
    selector.area?.kind !== "ADJACENT_ORTHOGONAL"
  ) {
    throw new DomainValidationError(
      "selector.order",
      'order key "ADJACENT_DIRECTION" requires area "ADJACENT_ORTHOGONAL" (R-TGT-04)',
    );
  }
  // R-TGT-09 #4のbaseは候補に依存しないため先に解決し、基準対象を要するorder
  // （`ADJACENT_DIRECTION`）にも渡す。
  const base =
    selector.area !== undefined
      ? resolveBase(selector, source, allUnits, resolvedBindings, triggerContext)
      : undefined;
  // R-TGT-09 #5相当の事前検証: orderは並べ替え前に検証する（候補0/1件でも不正なorderは拒否する）。
  const compare = compareByOrder(selector.order, source, unitDefinitions, base, triggerContext);

  // R-TGT-09 #1: kindに基づき初期候補を作る。
  let pool: readonly BattleUnit[];
  switch (selector.kind) {
    case "SELF":
      // R-MEM-04「対象参照の`SELF`は使用できない」: Memory由来の解決では使用者が
      // 存在しないため、`requireSourceUnit`が明確に拒否する。
      pool = [requireSourceUnit(source, 'selector kind "SELF"')];
      break;
    case "SELECT":
      pool = allUnits.filter((u) =>
        matchesRelativeSideOf(u, source.side, selector.side as SelectorSide),
      );
      break;
    case "BINDING_DERIVED":
      pool =
        selector.side === undefined
          ? allUnits
          : allUnits.filter((u) =>
              matchesRelativeSideOf(u, source.side, selector.side as SelectorSide),
            );
      break;
    case "TRIGGER_SOURCE":
    case "TRIGGER_TARGET":
    case "TRIGGER_UNIT":
      pool =
        triggerPool ??
        resolveTriggerPool(
          selector.kind,
          source,
          selector,
          allUnits,
          triggerContext?.beforeAttraction ?? triggerContext,
        );
      break;
  }

  // R-TGT-01 #2 / R-TGT-09 #2: 戦闘不能者を明示的に含める指定がない限り除く。
  // R-CEX-04 #5: 撤退したユニットは戦闘不能ではないため、その指定があっても対象にしない。
  pool = pool.filter((u) => (selector.includeDefeated ? !isWithdrawn(u) : !isDefeated(u)));

  // R-TGT-09 #3（TGT-002、CAP_TARGET_FILTER_ORDER）: filtersを定義順（AND）に適用する。
  if (selector.filters.length > 0) {
    const filterContext: FilterContext = { source, allUnits, resolvedBindings, unitDefinitions };
    pool = pool.filter((candidate) =>
      selector.filters.every((filter) => matchesFilter(filter, candidate, filterContext)),
    );
  }

  // R-TGT-09 #4: areaが指定されている場合、baseを基準に候補を範囲で絞る。
  if (selector.area !== undefined) {
    pool = applyArea(selector.area, base, pool);
  }

  // R-TGT-09 #5: orderを比較キーとして適用し、候補順を一意にする。
  const sorted = [...pool].sort(compare);
  // R-TGT-11: 抽選は既定順を起点にし、ステルス（R-TGT-08）より前に行う。
  if (!selector.order.includes("RANDOM")) {
    return sorted;
  }
  return drawRandomOrder(
    selector.sideWeights === undefined
      ? sorted
      : drawSide(sorted, selector.sideWeights, source.side, draw),
    draw,
  );
}

function isLedByTriggerTarget(
  ordered: readonly BattleUnit[],
  selector: TargetSelectorDefinition,
  triggerContext: TriggerContext | undefined,
): boolean {
  const [first] = ordered;
  return (
    first !== undefined &&
    selector.order[0] === "TRIGGER_TARGET_FIRST" &&
    triggerContext?.triggerTargetUnitIds?.includes(first.battleUnitId) === true
  );
}

/**
 * R-TGT-14: 誘引で対象を移せる指定か。ほかの指定・契機の相手を基準にする範囲は、基準が所持者へ
 * 移ることで範囲ごと移るため、範囲の候補を単独では並べ替えない。メモリーは引き付けられない。
 */
function isAttractable(selector: TargetSelectorDefinition, source: ResolutionSource): boolean {
  return (
    !isMemoryResolutionSource(source) &&
    (selector.kind !== "BINDING_DERIVED" || selector.base?.kind === "SELF")
  );
}

/**
 * R-TGT-08のステルスとR-TGT-14の誘引を、`order`適用後・`count`適用前の候補順へ適用する。
 * `outsiders`は、契機の相手でなくても引き付けられる所持者（{@link attractorsOutsideTrigger}）。
 */
function applyPriorityRedirects(
  ordered: readonly BattleUnit[],
  selector: TargetSelectorDefinition,
  source: ResolutionSource,
  triggerContext: TriggerContext | undefined,
  consumedStealth: ReadonlySet<EffectInstanceId>,
  attraction: AttractionState,
  outsiders: readonly BattleUnit[] = [],
): {
  readonly ordered: readonly BattleUnit[];
  readonly consumption?: StealthConsumption;
  readonly attraction: AttractionState;
  readonly attractedFrom?: BattleUnitId;
} {
  // R-TGT-13: 先頭が契機の対象なら、優先順位ではなく契機が対象を決めているためステルスは働かない。
  const stealth: ReturnType<typeof applyStealthRedirect> = isLedByTriggerTarget(
    ordered,
    selector,
    triggerContext,
  )
    ? { ordered }
    : applyStealthRedirect(ordered, selector, consumedStealth);
  if (!isAttractable(selector, source)) {
    return { ...stealth, attraction };
  }
  // 成否はステルスで動かす前の優先順で決める。第一優先がステルス所持者なら両方を消費する。
  const decided = decideAttraction([...ordered, ...outsiders], source.side, attraction);
  const replacement = replaceTriggeredTarget(stealth.ordered, ordered, outsiders, decided);
  if (replacement !== undefined) {
    return {
      ...stealth,
      ordered: replacement.units,
      attraction: decided,
      attractedFrom: replacement.replaced,
    };
  }
  return {
    ...stealth,
    ordered: moveAttractorToFront(stealth.ordered, ordered, source.side, decided),
    attraction: decided,
  };
}

/**
 * R-TGT-14: 契機の相手を対象にする指定で、契機の相手でなくても引き付けられる所持者を、指定と
 * 同じ絞り込み条件・優先順で並べる。契機の相手がいない（条件に合わない）、倒れている、または
 * 使用者側なら空を返す。
 */
function attractorsOutsideTrigger(
  ordered: readonly BattleUnit[],
  selector: TargetSelectorDefinition,
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  resolvedBindings: ResolvedTargetBindings,
  triggerContext: TriggerContext | undefined,
  unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition>,
  attraction: AttractionState,
): readonly BattleUnit[] {
  const [first] = ordered;
  if (
    (selector.kind !== "TRIGGER_SOURCE" && selector.kind !== "TRIGGER_TARGET") ||
    attraction.kind === "INACTIVE" ||
    first === undefined ||
    first.side === source.side ||
    isDefeated(first)
  ) {
    return [];
  }
  const attractors = allUnits.filter(
    (unit) =>
      unit.side !== source.side &&
      !ordered.includes(unit) &&
      availableAttractionOf(unit) !== undefined,
  );
  return attractors.length === 0
    ? []
    : orderCandidates(
        selector,
        source,
        allUnits,
        resolvedBindings,
        triggerContext,
        unitDefinitions,
        PROBE_DRAW,
        attractors,
      );
}

function resolveTargetsCore(
  selector: TargetSelectorDefinition,
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  resolvedBindings: ResolvedTargetBindings,
  triggerContext: TriggerContext | undefined,
  unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition>,
  alreadyConsumedStealthEffectInstanceIds: ReadonlySet<EffectInstanceId>,
  draw: TargetDraw,
  attraction: AttractionState,
): ResolveTargetsCoreResult {
  const ordered = orderCandidates(
    selector,
    source,
    allUnits,
    resolvedBindings,
    triggerContext,
    unitDefinitions,
    draw,
  );

  // R-TGT-08 / R-TGT-14: 並べ替えるだけで候補の集合・件数は変えないため、直後のcount適用・
  // fallback判定（#6/#7）には影響しない。
  const redirected = applyPriorityRedirects(
    ordered,
    selector,
    source,
    triggerContext,
    alreadyConsumedStealthEffectInstanceIds,
    attraction,
    attractorsOutsideTrigger(
      ordered,
      selector,
      source,
      allUnits,
      resolvedBindings,
      triggerContext,
      unitDefinitions,
      attraction,
    ),
  );

  // R-TGT-01 #4 / R-TGT-07 / R-TGT-09 #6: countが未指定またはALLなら全件、そうでなければ
  // 先頭からcount件（不足時はそのまま存在する候補だけになる）。orderはcount適用前後で
  // 候補数を変えないため、fallback判定（#7）は0/1件の場合と同じ結果になるここで行う。
  const selected =
    selector.count === undefined || selector.count === "ALL"
      ? redirected.ordered
      : redirected.ordered.slice(0, selector.count);

  // R-TGT-09 #7/R-TGT-10（CAP_TARGET_BINDING_FALLBACK、Issue #168/TGT-003）:
  // 候補が0件かつfallbackがあれば、fallback自身を独立したTargetSelectorDefinition
  // として同じ評価順（kind→戦闘不能除外→filters→area→order→Stealth→count→fallback）で
  // 評価する。fallbackが自身のfallbackを持つ場合も同じ規約で連鎖する。
  if (selected.length === 0 && selector.fallback !== undefined) {
    const viaFallback = resolveTargetsCore(
      selector.fallback,
      source,
      allUnits,
      resolvedBindings,
      triggerContext,
      unitDefinitions,
      alreadyConsumedStealthEffectInstanceIds,
      draw,
      attraction,
    );
    return { ...viaFallback, fallbackDepth: viaFallback.fallbackDepth + 1 };
  }
  return {
    selected,
    candidates: ordered,
    decidingSelector: selector,
    fallbackDepth: 0,
    attraction: redirected.attraction,
    ...(redirected.attractedFrom !== undefined ? { attractedFrom: redirected.attractedFrom } : {}),
    ...(redirected.consumption !== undefined ? { stealthConsumption: redirected.consumption } : {}),
  };
}

/** 乱数もステルスも誘引も消費しない仮解決。誘引の成否は、同じスキルの次の指定へ引き継ぐ。 */
export function probeTargets(
  selector: TargetSelectorDefinition,
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  resolvedBindings: ResolvedTargetBindings = EMPTY_RESOLVED_BINDINGS,
  triggerContext?: TriggerContext,
  unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition> = EMPTY_UNIT_DEFINITIONS,
  attraction: AttractionState = UNDECIDED_ATTRACTION,
): Pick<ResolveTargetsCoreResult, "attraction" | "attractedFrom"> & {
  readonly units: readonly BattleUnit[];
} {
  const result = resolveTargetsCore(
    selector,
    source,
    allUnits,
    resolvedBindings,
    triggerContext,
    unitDefinitions,
    EMPTY_CONSUMED_STEALTH_EFFECT_INSTANCE_IDS,
    PROBE_DRAW,
    attraction,
  );
  return {
    units: result.selected,
    attraction: result.attraction,
    ...(result.attractedFrom !== undefined ? { attractedFrom: result.attractedFrom } : {}),
  };
}

/** 指定1件だけを独立に仮解決する（{@link probeTargets}）。 */
export function resolveTargets(
  selector: TargetSelectorDefinition,
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  resolvedBindings: ResolvedTargetBindings = EMPTY_RESOLVED_BINDINGS,
  triggerContext?: TriggerContext,
  unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition> = EMPTY_UNIT_DEFINITIONS,
): readonly BattleUnit[] {
  return probeTargets(selector, source, allUnits, resolvedBindings, triggerContext, unitDefinitions)
    .units;
}

/**
 * `resolveTargets`と同じ解決を行うが、R-TGT-08で発生したStealthの消費
 * （あれば）も返す。実際の失効・`EffectExpired`（reason:"CONSUMPTION"）発行は
 * 呼び出し側（`resolveEffectSequence`が集約し、`resolveEffectSequencePlan`が
 * `expireEffects`で適用する）の責務であり、この関数自身は`appliedEffects`を
 * 変更しない。AS選択時のフィージビリティ判定（`hasResolvableTargets`）は
 * 消費を確定させてはならないため、引き続き`resolveTargets`を使う。
 * `random`はR-TGT-11の抽選に使う。`RANDOM`を含むセレクタで省略すると拒否する
 * （選択を確定させる解決で抽選を黙って既定順へ落とさないため）。
 * `alreadyConsumedStealthEffectInstanceIds`（フェーズ2で
 * `EffectInstanceId`ベースへ移行）: 呼び出し元（`resolveEffectSequence`）が
 * 同じ`EffectSequence`内で先行する`targetBindings`から検出済みの消費を渡す
 * ことで、複数のbindingが同じStealth所持者を第一優先対象に選ぶ場合でも
 * 移動・消費が1回だけ成立するようにする。
 * R-TGT-14: `attraction`も同じく先行する指定から引き継ぎ、この選択まで進めた成否を返す。
 */
export function resolveTargetsWithStealthConsumption(
  selector: TargetSelectorDefinition,
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  resolvedBindings: ResolvedTargetBindings = EMPTY_RESOLVED_BINDINGS,
  triggerContext?: TriggerContext,
  unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition> = EMPTY_UNIT_DEFINITIONS,
  alreadyConsumedStealthEffectInstanceIds: ReadonlySet<EffectInstanceId> = EMPTY_CONSUMED_STEALTH_EFFECT_INSTANCE_IDS,
  random?: RandomSource,
  attraction: AttractionState = UNDECIDED_ATTRACTION,
): Pick<ResolveTargetsCoreResult, "stealthConsumption" | "attraction" | "attractedFrom"> & {
  readonly units: readonly BattleUnit[];
  readonly selection: TargetSelectionDetail;
} {
  const result = resolveTargetsCore(
    selector,
    source,
    allUnits,
    resolvedBindings,
    triggerContext,
    unitDefinitions,
    alreadyConsumedStealthEffectInstanceIds,
    { mode: "COMMIT", random },
    attraction,
  );
  return {
    units: result.selected,
    attraction: result.attraction,
    ...(result.attractedFrom !== undefined ? { attractedFrom: result.attractedFrom } : {}),
    ...(result.stealthConsumption !== undefined
      ? { stealthConsumption: result.stealthConsumption }
      : {}),
    selection: {
      candidates: result.candidates,
      decidingSelector: result.decidingSelector,
      fallbackDepth: result.fallbackDepth,
    },
  };
}

/** 予備選出であり得る選択結果1通り。 */
export interface TargetOutcome {
  /** 2体以上の候補からの抽選で決まった結果か。 */
  readonly drawn: boolean;
  readonly selected: readonly BattleUnit[];
  readonly stealthConsumption?: StealthConsumption;
  readonly attraction: AttractionState;
}

/** `units`から`size`体を選ぶ組み合わせ。並びは元の順を保つ。 */
function* combinations(
  units: readonly BattleUnit[],
  size: number,
): Generator<readonly BattleUnit[], void> {
  if (size === 0) {
    yield [];
    return;
  }
  for (let i = 0; i + size <= units.length; i += 1) {
    for (const rest of combinations(units.slice(i + 1), size - 1)) {
      yield [units[i]!, ...rest];
    }
  }
}

/**
 * 抽選（R-TGT-11）で並べた候補からあり得る選択結果。後続の指定が参照するのは選択の先頭（範囲の
 * 基準）と集合（除外）だけのため、先頭でない対象の順序違いは区別しない。
 */
function* drawnOutcomes(
  ordered: readonly BattleUnit[],
  selector: TargetSelectorDefinition,
  source: ResolutionSource,
  consumed: ReadonlySet<EffectInstanceId>,
  attraction: AttractionState,
): Generator<TargetOutcome, void> {
  const size =
    selector.count === undefined || selector.count === "ALL"
      ? ordered.length
      : Math.min(selector.count, ordered.length);
  const without = (units: readonly BattleUnit[], unit: BattleUnit) =>
    units.filter((candidate) => candidate !== unit);
  const holders =
    attraction.kind === "UNDECIDED"
      ? ordered.filter((unit) => availableAttractionOf(unit) !== undefined)
      : [];
  for (const first of ordered) {
    const others = without(ordered, first);
    // 引き付ける所持者は抽選順で決まるため、2体以上いれば誰が先に並ぶかも分けて列挙する。
    const sequences =
      holders.includes(first) || holders.length < 2
        ? [[first, ...others]]
        : holders.map((holder) => [first, holder, ...without(others, holder)]);
    for (const sequence of sequences) {
      const redirected = applyPriorityRedirects(
        sequence,
        selector,
        source,
        undefined,
        consumed,
        attraction,
      );
      const outcome = {
        drawn: true,
        attraction: redirected.attraction,
        ...(redirected.consumption !== undefined
          ? { stealthConsumption: redirected.consumption }
          : {}),
      };
      const [head, ...following] = redirected.ordered as [BattleUnit, ...BattleUnit[]];
      const attractor = moveAttractorToFront(
        sequence,
        sequence,
        source.side,
        redirected.attraction,
      )[0]!;
      const isAttracted = isAttractable(selector, source) && attractor !== first;
      if (redirected.consumption === undefined || following.length === 0) {
        // 抽選で先頭だった候補は、所持者に先頭を譲っても2番目に残る。
        const fixed = isAttracted ? [head, first].slice(0, size) : [head];
        const pool = following.filter((unit) => !fixed.includes(unit));
        for (const chosen of combinations(pool, size - fixed.length)) {
          yield { ...outcome, selected: [...fixed, ...chosen] };
        }
        continue;
      }
      // 抽選で先頭に来たステルス所持者は末尾へ回る。
      const tail = size === ordered.length ? [first] : [];
      if (isAttracted) {
        for (const chosen of combinations(without(following, first), size - 1 - tail.length)) {
          yield { ...outcome, selected: [head, ...chosen, ...tail] };
        }
        continue;
      }
      // 残りの候補の誰かが先頭になる。
      for (const chosen of combinations(others, size - tail.length)) {
        for (const next of chosen) {
          yield { ...outcome, selected: [next, ...without(chosen, next), ...tail] };
        }
      }
    }
  }
}

/**
 * 乱数もステルスも誘引も消費せずに、`resolveTargetsWithStealthConsumption`が選び得る結果を列挙する。
 * 抽選が無い、または候補が1体以下なら結果は1通りに定まる。
 */
export function previewTargetOutcomes(
  selector: TargetSelectorDefinition,
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  resolvedBindings: ResolvedTargetBindings,
  unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition> = EMPTY_UNIT_DEFINITIONS,
  consumed: ReadonlySet<EffectInstanceId> = EMPTY_CONSUMED_STEALTH_EFFECT_INSTANCE_IDS,
  attraction: AttractionState = UNDECIDED_ATTRACTION,
): readonly TargetOutcome[] {
  const result = resolveTargetsCore(
    selector,
    source,
    allUnits,
    resolvedBindings,
    undefined,
    unitDefinitions,
    consumed,
    PROBE_DRAW,
    attraction,
  );
  const { selected, stealthConsumption, candidates, decidingSelector } = result;
  if (decidingSelector.order.includes("RANDOM") && candidates.length > 1) {
    // R-TGT-12: 選ばれた陣営の中だけで抽選するため、陣営ごとに分けて列挙する。
    const pools =
      decidingSelector.sideWeights === undefined
        ? [candidates]
        : (["ALLY", "ENEMY"] as const).map((side) =>
            candidates.filter((unit) => unit.side === side),
          );
    return pools
      .filter((pool) => pool.length > 0)
      .flatMap((pool) => [...drawnOutcomes(pool, decidingSelector, source, consumed, attraction)]);
  }
  return [
    {
      drawn: false,
      selected,
      attraction: result.attraction,
      ...(stealthConsumption !== undefined ? { stealthConsumption } : {}),
    },
  ];
}

/** 解決済みの束縛を当てはめた後に残る条件。真偽が決まれば`boolean`、未解決の束縛次第なら式になる。 */
type ResidualFilter = boolean | string;

function residualFilter(
  filter: TargetFilterDefinition,
  candidate: BattleUnit,
  ctx: FilterContext,
): ResidualFilter {
  switch (filter.kind) {
    case "EXCLUDE_RESOLVED_UNIT":
      return filter.reference.kind === "BINDING" &&
        !ctx.resolvedBindings.has(filter.reference.targetBindingId as TargetBindingId)
        ? `-${filter.reference.targetBindingId}`
        : matchesFilter(filter, candidate, ctx);
    case "AND":
    case "OR": {
      // ANDは偽、ORは真が1つでもあれば残りに関係なく決まる。
      const deciding = filter.kind === "OR";
      const residuals = filter.conditions.map((condition) =>
        residualFilter(condition, candidate, ctx),
      );
      if (residuals.includes(deciding)) {
        return deciding;
      }
      const open = [...new Set(residuals.filter((residual) => typeof residual === "string"))];
      return open.length === 0 ? !deciding : `${filter.kind}(${open.sort().join()})`;
    }
    case "NOT": {
      const residual = residualFilter(filter.condition, candidate, ctx);
      return typeof residual === "boolean" ? !residual : `NOT(${residual})`;
    }
    default:
      return matchesFilter(filter, candidate, ctx);
  }
}

/**
 * `resolvedBindings`のうち`selector`（代替の指定を含む）の結果を左右する情報だけを表すキー。
 * キーが同じなら、未解決の束縛が何に決まってもこの指定の結果は同じになる。
 */
export function targetDependencyKey(
  selector: TargetSelectorDefinition,
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  resolvedBindings: ResolvedTargetBindings,
  unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition> = EMPTY_UNIT_DEFINITIONS,
): string {
  const ctx: FilterContext = { source, allUnits, resolvedBindings, unitDefinitions };
  const { side, base, filters, fallback } = selector;
  const candidates = allUnits
    .filter((unit) => side === undefined || matchesRelativeSideOf(unit, source.side, side))
    .map((unit) => residualFilter({ kind: "AND", conditions: filters }, unit, ctx));
  let baseKey: string | null = null;
  if (base?.kind === "BINDING") {
    const units = resolvedBindings.get(base.targetBindingId as TargetBindingId);
    baseKey = units === undefined ? "?" : `=${units[0]?.battleUnitId ?? ""}`;
  }
  return JSON.stringify([
    baseKey,
    candidates,
    fallback === undefined
      ? null
      : targetDependencyKey(fallback, source, allUnits, resolvedBindings, unitDefinitions),
  ]);
}

/** 確定した対象選択の過程。選択を決めたselectorと、それが絞り込んで並べた候補。 */
export interface TargetSelectionDetail {
  readonly candidates: readonly BattleUnit[];
  readonly decidingSelector: TargetSelectorDefinition;
  /** 元のselectorなら0、fallbackを1段たどるごとに1増える。 */
  readonly fallbackDepth: number;
}

const STAT_ORDER_VALUES: Readonly<Record<string, (unit: BattleUnit) => number>> = {
  LOWEST_HP_RATIO: hitPointRatio,
  HIGHEST_HP_RATIO: hitPointRatio,
  HIGHEST_ATTACK: (unit) => unit.combatStats.attack,
  LOWEST_ATTACK: (unit) => unit.combatStats.attack,
  HIGHEST_DEFENSE: (unit) => unit.combatStats.defense,
  LOWEST_DEFENSE: (unit) => unit.combatStats.defense,
  HIGHEST_CRITICAL_RATE: (unit) => unit.combatStats.criticalRate,
  LOWEST_MAX_HP: (unit) => unit.combatStats.maximumHp,
  HIGHEST_MAX_HP: (unit) => unit.combatStats.maximumHp,
  LOWEST_CURRENT_HP: (unit) => unit.currentHp,
  HIGHEST_CURRENT_HP: (unit) => unit.currentHp,
  HIGHEST_CUMULATIVE_DAMAGE_DEALT: cumulativeDamageDealtOf,
  HIGHEST_EX_GAUGE_RATIO: exGaugeRatio,
  FASTEST: (unit) => unit.combatStats.actionSpeed,
  SLOWEST: (unit) => unit.combatStats.actionSpeed,
};

/**
 * 能力値の順位で並べる`order`キーについて、比較関数が比べる値を返す。
 * 能力値で並べないキーには`undefined`を返す。
 */
export function statOrderValueOf(key: string, unit: BattleUnit): number | undefined {
  return Object.hasOwn(STAT_ORDER_VALUES, key) ? STAT_ORDER_VALUES[key]!(unit) : undefined;
}

/** selectorの`order`のうち、能力値で並べる最初のキーの位置。無ければ-1。 */
export function firstStatOrderIndex(selector: TargetSelectorDefinition): number {
  return selector.order.findIndex(
    (entry) => typeof entry === "string" && Object.hasOwn(STAT_ORDER_VALUES, entry),
  );
}

/** {@link probeTargetSelection}の結果。 */
export interface TargetSelectionProbe {
  /** 選択を決めたselector（fallbackを使った場合はそのfallback）が絞り込んで並べた候補。 */
  readonly candidates: readonly BattleUnit[];
  /** `resolveTargets`と同じ選択結果。 */
  readonly selected: readonly BattleUnit[];
  /** 選択を決めたselectorのfallbackの深さ（元のselectorなら0）。 */
  readonly fallbackDepth: number;
}

/**
 * `resolveTargets`と同じ解決を、絞り込み後の候補順と併せて返す。乱数（R-TGT-11）も
 * Stealth（R-TGT-08）も消費しない仮解決（AS の予備対象と同じ扱い）であり、盤面を変えない。
 */
export function probeTargetSelection(
  selector: TargetSelectorDefinition,
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  resolvedBindings: ResolvedTargetBindings = EMPTY_RESOLVED_BINDINGS,
  triggerContext?: TriggerContext,
  unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition> = EMPTY_UNIT_DEFINITIONS,
): TargetSelectionProbe {
  let current = selector;
  let fallbackDepth = 0;
  for (;;) {
    const candidates = orderCandidates(
      current,
      source,
      allUnits,
      resolvedBindings,
      triggerContext,
      unitDefinitions,
      PROBE_DRAW,
    );
    // `resolveTargetsCore`がfallbackへ進むのは、count適用後の選択が0件のときだけである。
    // Stealthは候補の集合を変えないため、候補0件と選択0件は一致する。
    if (candidates.length > 0 || current.fallback === undefined) {
      return {
        candidates,
        selected: resolveTargets(
          current,
          source,
          allUnits,
          resolvedBindings,
          triggerContext,
          unitDefinitions,
        ),
        fallbackDepth,
      };
    }
    current = current.fallback;
    fallbackDepth += 1;
  }
}
