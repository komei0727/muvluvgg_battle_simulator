// docs/ui-design/01_UI要求・画面設計.md §8.10「ユニットの詳細」 / 03_API・データ連携設計.md §12.5
// 「ユニットの詳細」 / 04_コンポーネント・状態管理設計.md §3「TraceUnitDetail」（UI-CMP-047）。
//
// 範囲の後の状態・ステータスの系列（`combat-stat-timeline`）・演習の値・表示名の解決器から、
// ユニットの詳細パネルの表示用の値を作る純関数。部品は値を求め直さず、書式だけを持つ。
import { isRecord, numberOf, stringOf } from "../../lib/unknown-narrowing.js";
import type { RosterIndex } from "../details/event-presentation.js";
import type { EffectLabeler, EffectLabelEffectSummary } from "../../lib/effect-display-label.js";
import type { BattleLogResponse } from "../../shared/api/api-contract.js";
import type {
  CombatStatInstanceContribution,
  CombatStatTimeline,
} from "../effect-trace/combat-stat-timeline.js";
import type {
  TraceBoardRow,
  TraceBoardSide,
  TraceChargeStatus,
  TraceEffectRowView,
  TraceStatContributionView,
  TraceStatField,
  TraceStatView,
  TraceUnitDetailView,
} from "./trace-board-view.js";
import { chipEntriesOf, shieldTotal } from "./trace-chip-source.js";

/** 応答1件につき1回だけ作る、詳細の値の出所（03 §12.5「計算量」）。 */
export interface TraceUnitDetailSource {
  readonly timeline: CombatStatTimeline;
  /** 版`v`の値を問い合わせる`sequence`。版`v`以下の遷移が無ければ`undefined`。 */
  sequenceAt(stateVersion: number): number | undefined;
  /** 効果インスタンスの種類（要約、無ければ`EFFECT_APPLIED.details.effectKind`）。 */
  effectKindOf(effectInstanceId: string, effectDefinitionId: string): string | undefined;
  /** 定義IDの効果要約。要約一覧が無い・定義IDが無ければ`undefined`。 */
  effectSummaryOf(effectDefinitionId: string): EffectLabelEffectSummary | undefined;
  /** 戦術演習の画面から渡された応答のときだけ、版`v`のブレイク数（無ければ0）を返す。 */
  breakCountAt?: (stateVersion: number) => number;
}

export interface TraceUnitDetailSourceOptions {
  readonly timeline: CombatStatTimeline;
  /** Catalog効果要約の一覧。旧APIやCatalog未取得では無い。 */
  readonly effects?: readonly EffectLabelEffectSummary[];
  /** 戦術演習の画面からの応答のときだけ渡す。演習の値（`exerciseAt`）の読み口。 */
  readonly exercise?: {
    exerciseAt(stateVersion: number): { readonly breakCount?: number } | undefined;
  };
}

export function createTraceUnitDetailSource(
  response: BattleLogResponse,
  options: TraceUnitDetailSourceOptions,
): TraceUnitDetailSource {
  // 版→問い合わせ`sequence`: 版`v`以下の遷移の`causedBySequence`の最大に1を足す。
  const ordered = response.stateTransitions
    .flatMap((transition) => {
      const version = numberOf(transition["stateVersionAfter"]);
      const causedBy = numberOf(transition["causedBySequence"]);
      return version === undefined || causedBy === undefined ? [] : [{ version, causedBy }];
    })
    .sort((a, b) => a.version - b.version);
  const prefixMaximum: number[] = [];
  for (const [index, entry] of ordered.entries()) {
    prefixMaximum.push(Math.max(entry.causedBy, prefixMaximum[index - 1] ?? -Infinity));
  }

  const appliedKinds = new Map<string, string>();
  for (const event of response.events) {
    if (event.type !== "EFFECT_APPLIED" || !isRecord(event["details"])) {
      continue;
    }
    const instanceId = stringOf(event["details"]["effectInstanceId"]);
    const effectKind = stringOf(event["details"]["effectKind"]);
    if (instanceId !== undefined && effectKind !== undefined) {
      appliedKinds.set(instanceId, effectKind);
    }
  }
  const summaries =
    options.effects === undefined
      ? undefined
      : new Map(options.effects.map((summary) => [summary.effectActionDefinitionId, summary]));

  const exercise = options.exercise;
  return {
    timeline: options.timeline,
    sequenceAt(stateVersion) {
      // `stateVersionAfter`が`stateVersion`以下の遷移の数を二分探索で求める
      let low = 0;
      let high = ordered.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if ((ordered[middle]?.version ?? Infinity) <= stateVersion) {
          low = middle + 1;
        } else {
          high = middle;
        }
      }
      const maximum = prefixMaximum[low - 1];
      return maximum === undefined ? undefined : maximum + 1;
    },
    effectKindOf(effectInstanceId, effectDefinitionId) {
      return summaries?.get(effectDefinitionId)?.kind ?? appliedKinds.get(effectInstanceId);
    },
    effectSummaryOf(effectDefinitionId) {
      return summaries?.get(effectDefinitionId);
    },
    ...(exercise !== undefined
      ? {
          // 一度もブレイクしていない演習では`breakCount`（または演習の値そのもの）が無い
          breakCountAt: (stateVersion: number) =>
            exercise.exerciseAt(stateVersion)?.breakCount ?? 0,
        }
      : {}),
  };
}

export interface TraceUnitDetailInput {
  /** 範囲の後の状態のユニット（`BattleUnitStateResponse`の形）。 */
  readonly unit: Readonly<Record<string, unknown>> & { readonly battleUnitId: string };
  readonly side: TraceBoardSide;
  readonly column: number;
  readonly row: TraceBoardRow;
  readonly displayName: string;
  /** 範囲の後の版。 */
  readonly stateVersion: number;
  readonly source: TraceUnitDetailSource;
  readonly roster: RosterIndex;
  readonly labeler?: EffectLabeler;
}

const STAT_FIELDS: readonly TraceStatField[] = [
  "attack",
  "defense",
  "criticalRate",
  "actionSpeed",
  "affinityBonus",
  "criticalDamageBonus",
  "maximumHp",
];

/** 浮動小数の丸め誤差（実応答に`27957.300000000003`のような値が出る）を跨いで比較する。 */
const EPSILON = 1e-6;

const CAPACITY_KIND = "MODIFY_RESOURCE_CAPACITY";

const SIDE_LABELS: Readonly<Record<string, string>> = { ALLY: "味方", ENEMY: "敵" };

const CHARGE_STATUSES: ReadonlySet<string> = new Set([
  "CHARGING",
  "RELEASE_READY",
  "HELD_BY_FREEZE",
]);

type UnitRecord = TraceUnitDetailInput["unit"];

interface AdoptedEffect {
  readonly effectInstanceId: string;
  readonly effectDefinitionId: string;
}

function adoptedEffectsOf(unit: UnitRecord): readonly AdoptedEffect[] {
  const effects = unit["effects"];
  return (Array.isArray(effects) ? effects : []).flatMap((effect) => {
    if (!isRecord(effect) || effect["isEffective"] === false) {
      return [];
    }
    const effectInstanceId = stringOf(effect["effectInstanceId"]);
    const effectDefinitionId = stringOf(effect["effectDefinitionId"]);
    return effectInstanceId === undefined || effectDefinitionId === undefined
      ? []
      : [{ effectInstanceId, effectDefinitionId }];
  });
}

function effectiveValueOf(unit: UnitRecord, field: TraceStatField): number | undefined {
  if (field === "maximumHp") {
    const hp = unit["hp"];
    return isRecord(hp) ? numberOf(hp["maximum"]) : undefined;
  }
  const combatStats = unit["combatStats"];
  return isRecord(combatStats) ? numberOf(combatStats[field]) : undefined;
}

/**
 * 03 §12.5「内訳不明」の4: 最大HPを指定値に固定する効果が採用中か、その可能性を否定できない。
 * `SET`は他の補正を上書きするため、上書きされた補正の付与・失効ではステータス変化が出ない。
 */
function maximumHpMayBePinned(
  adopted: readonly AdoptedEffect[],
  source: TraceUnitDetailSource,
): boolean {
  return adopted.some(({ effectInstanceId, effectDefinitionId }) => {
    const kind = source.effectKindOf(effectInstanceId, effectDefinitionId);
    if (kind === undefined) {
      return true;
    }
    if (kind !== CAPACITY_KIND) {
      return false;
    }
    // `resource`・`operation`は要約だけが持つ。引けなければ固定の可能性を否定できない
    const summary = source.effectSummaryOf(effectDefinitionId);
    if (summary?.resource === undefined || summary.operation === undefined) {
      return true;
    }
    return summary.resource === "HP" && summary.operation === "SET";
  });
}

function contributionView(
  contribution: CombatStatInstanceContribution,
  unit: UnitRecord,
  labeler: EffectLabeler | undefined,
): TraceStatContributionView {
  switch (contribution.kind) {
    case "EFFECT": {
      const definitionId = contribution.effectActionDefinitionId;
      if (labeler === undefined) {
        return {
          kind: "EFFECT",
          key: contribution.effectInstanceId,
          label: definitionId ?? contribution.effectInstanceId,
          amount: contribution.amount,
        };
      }
      const effects = unit["effects"];
      const snapshot: unknown = (Array.isArray(effects) ? (effects as unknown[]) : []).find(
        (effect) =>
          isRecord(effect) && effect["effectInstanceId"] === contribution.effectInstanceId,
      );
      const sourceUnitId = isRecord(snapshot) ? stringOf(snapshot["sourceUnitId"]) : undefined;
      const sourceSide = isRecord(snapshot) ? stringOf(snapshot["sourceSide"]) : undefined;
      const logicalName =
        definitionId ?? labeler.instanceDefinitionId(contribution.effectInstanceId);
      return {
        kind: "EFFECT",
        key: contribution.effectInstanceId,
        label: labeler.instanceLabel(
          contribution.effectInstanceId,
          definitionId === undefined
            ? undefined
            : {
                effectActionDefinitionId: definitionId,
                ...(sourceUnitId !== undefined ? { originUnitId: sourceUnitId } : {}),
                ...(sourceUnitId === undefined && sourceSide !== undefined
                  ? { originSide: sourceSide }
                  : {}),
              },
        ),
        ...(logicalName !== undefined ? { logicalName } : {}),
        amount: contribution.amount,
      };
    }
    case "BREAK_ENHANCEMENT":
      return { kind: "BREAK_ENHANCEMENT", key: "break", amount: contribution.amount };
    case "OTHER":
      return {
        kind: "OTHER",
        key: `other:${contribution.reason ?? "-"}`,
        ...(contribution.reason !== undefined ? { reason: contribution.reason } : {}),
        amount: contribution.amount,
      };
  }
}

function statOf(
  field: TraceStatField,
  input: TraceUnitDetailInput,
  sequence: number | undefined,
  adoptedIds: ReadonlySet<string>,
  pinnedMaximumHp: boolean,
): TraceStatView {
  const { unit, source, labeler } = input;
  const battleUnitId = unit.battleUnitId;
  const base = source.timeline.initialValue(battleUnitId, field);
  const effective = effectiveValueOf(unit, field);
  const values = {
    field,
    ...(base !== undefined ? { base } : {}),
    ...(effective !== undefined ? { effective } : {}),
  };
  const unknown: TraceStatView = { ...values, breakdownUnknown: true, contributions: [] };
  if (base === undefined || effective === undefined) {
    return unknown;
  }
  // 版`v`以下に遷移が無ければ、開始時の値のまま変化は無い
  const contributions =
    sequence === undefined
      ? []
      : source.timeline.instanceContributionsBefore(battleUnitId, field, sequence);
  if (contributions === undefined || (field === "maximumHp" && pinnedMaximumHp)) {
    return unknown;
  }
  const total = contributions.reduce((sum, entry) => sum + entry.amount, base);
  if (Math.abs(total - effective) > EPSILON) {
    return unknown;
  }
  // 失効・解除しても実効値が変わらず相殺されなかった増加分が残っている
  if (
    contributions.some(
      (entry) => entry.kind === "EFFECT" && !adoptedIds.has(entry.effectInstanceId),
    )
  ) {
    return unknown;
  }
  return {
    ...values,
    breakdownUnknown: false,
    delta: effective - base,
    contributions: contributions.map((entry) => contributionView(entry, unit, labeler)),
  };
}

function originOf(
  record: Readonly<Record<string, unknown>>,
  roster: RosterIndex,
): string | undefined {
  const sourceUnitId = stringOf(record["sourceUnitId"]);
  if (sourceUnitId !== undefined) {
    return roster.get(sourceUnitId)?.displayName ?? sourceUnitId;
  }
  // 付与元ユニットを持たない付与はメモリー由来（R-MEM-04）で、発生陣営だけを持つ
  const sourceSide = stringOf(record["sourceSide"]);
  return sourceSide === undefined
    ? undefined
    : `メモリー（${SIDE_LABELS[sourceSide] ?? sourceSide}）`;
}

function effectRowsOf(
  input: TraceUnitDetailInput,
  statEffectIds: ReadonlySet<string> | undefined,
): readonly TraceEffectRowView[] {
  return chipEntriesOf(input.unit, input.labeler).map(({ chip, record }) => {
    if (chip.kind === "CHARGE") {
      const status = stringOf(record["status"]);
      return {
        key: chip.key,
        kind: chip.kind,
        label: chip.label,
        ...(chip.logicalName !== undefined ? { logicalName: chip.logicalName } : {}),
        ...(status !== undefined && CHARGE_STATUSES.has(status)
          ? { chargeStatus: status as TraceChargeStatus }
          : {}),
        ineffective: false,
        nonStat: false,
      };
    }
    const origin = originOf(record, input.roster);
    const effectInstanceId = stringOf(record["effectInstanceId"]);
    return {
      key: chip.key,
      kind: chip.kind,
      label: chip.label,
      ...(chip.logicalName !== undefined ? { logicalName: chip.logicalName } : {}),
      ...(origin !== undefined ? { source: origin } : {}),
      ...(chip.remaining !== undefined ? { remaining: chip.remaining } : {}),
      ineffective: chip.ineffective,
      nonStat:
        statEffectIds !== undefined &&
        effectInstanceId !== undefined &&
        !chip.ineffective &&
        !statEffectIds.has(effectInstanceId),
    };
  });
}

export function projectTraceUnitDetail(input: TraceUnitDetailInput): TraceUnitDetailView {
  const { unit, source, stateVersion } = input;
  const sequence = source.sequenceAt(stateVersion);
  const adopted = adoptedEffectsOf(unit);
  const adoptedIds = new Set(adopted.map((effect) => effect.effectInstanceId));
  const pinnedMaximumHp = maximumHpMayBePinned(adopted, source);
  const stats = STAT_FIELDS.map((field) =>
    statOf(field, input, sequence, adoptedIds, pinnedMaximumHp),
  );
  // 内訳不明の項目が1つでもあれば、どの効果がステータスに効いているかを決められない
  const statEffectIds = stats.some((stat) => stat.breakdownUnknown)
    ? undefined
    : new Set(
        stats.flatMap((stat) =>
          stat.contributions.flatMap((entry) => (entry.kind === "EFFECT" ? [entry.key] : [])),
        ),
      );
  const hp = unit["hp"];
  const breakCount =
    input.side === "ENEMY" && source.breakCountAt !== undefined
      ? source.breakCountAt(stateVersion)
      : undefined;
  return {
    battleUnitId: unit.battleUnitId,
    displayName: input.displayName,
    side: input.side,
    column: input.column,
    row: input.row,
    hp: {
      current: isRecord(hp) ? (numberOf(hp["current"]) ?? 0) : 0,
      maximum: isRecord(hp) ? (numberOf(hp["maximum"]) ?? 0) : 0,
    },
    shield: shieldTotal(unit),
    ...(breakCount !== undefined ? { breakCount } : {}),
    stats,
    effects: effectRowsOf(input, statEffectIds),
  };
}
