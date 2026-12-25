// docs/ui-design/01_UI要求・画面設計.md §8.10「ユニットの詳細」 / 03_API・データ連携設計.md §12.5
// 「ユニットの詳細」 / 04_コンポーネント・状態管理設計.md §3「TraceUnitDetail」（UI-CMP-047）。
//
// 範囲の後の状態・ステータスの系列（`combat-stat-timeline`）・演習の値・表示名の解決器から、
// ユニットの詳細パネルの表示用の値を作る純関数。部品は値を求め直さず、書式だけを持つ。
import { isCombinedExerciseRosterEntry } from "../../entities/roster.js";
import { isRecord, numberOf, stringOf } from "../../lib/unknown-narrowing.js";
import type { RosterIndex } from "../details/event-presentation.js";
import type { EffectLabeler, EffectLabelEffectSummary } from "../../lib/effect-display-label.js";
import type { BattleLogResponse } from "../../shared/api/api-contract.js";
import type { CombatStatInstanceContribution, CombatStatTimeline } from "./combat-stat-timeline.js";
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
  /**
   * 最大HPの固定に関わり、その増減を内訳へ帰属できないインスタンスか（03 §12.5「内訳不明」の5）。
   * 固定し得る効果自身と、最大HPの補正のうち付与・失効・解除・採用の切り替えが`sequence`より
   * 前に、同じユニットへ固定し得る効果が付いていた間に起きたものが当たる。
   */
  pinRelated(battleUnitId: string, effectInstanceId: string, sequence: number): boolean;
  /** 戦術演習の画面から渡された応答のときだけ、版`v`のブレイク数（無ければ0）を返す。 */
  breakCountAt?: (stateVersion: number) => number;
}

const CAPACITY_KIND = "MODIFY_RESOURCE_CAPACITY";

/**
 * 03 §12.5「内訳不明」の4: 最大HPを指定値に固定する効果か、その可能性を否定できない。
 * `resource`・`operation`は要約だけが持つため、引けなければ固定の可能性があるとみなす。
 */
function mayPinMaximumHp(
  kind: string | undefined,
  summary: EffectLabelEffectSummary | undefined,
): boolean {
  if (kind === undefined) {
    return true;
  }
  if (kind !== CAPACITY_KIND) {
    return false;
  }
  if (summary?.resource === undefined || summary.operation === undefined) {
    return true;
  }
  return summary.resource === "HP" && summary.operation === "SET";
}

/**
 * 固定が付いている間の増減がステータス変化として記録されない最大HPの補正か。種類・対象・
 * 操作が引けなければ記録されないとみなす。`ADD`は固定の結果に加算され、増減が記録される
 * （R-ACTN-03）ため当たらない。
 */
function mayBeHiddenByPin(
  kind: string | undefined,
  summary: EffectLabelEffectSummary | undefined,
): boolean {
  if (kind === undefined) {
    return true;
  }
  if (kind === "APPLY_STAT_MOD") {
    return summary?.stat === undefined || summary.stat === "MAXIMUM_HP";
  }
  if (kind === CAPACITY_KIND) {
    if (summary?.resource === undefined || summary.operation === undefined) {
      return true;
    }
    return summary.resource === "HP" && summary.operation !== "ADD";
  }
  return false;
}

interface Attachment {
  readonly battleUnitId: string;
  readonly effectDefinitionId: string;
  readonly grantSequence: number;
  endSequence?: number;
}

const EFFECT_END_TYPES: ReadonlySet<string> = new Set(["EFFECT_EXPIRED", "EFFECT_REMOVED"]);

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
  // 効果インスタンスが付いていた区間と、付与・失効・解除・採用の切り替えの位置
  const attachments = new Map<string, Attachment>();
  const touches = new Map<string, number[]>();
  const recordTouch = (effectInstanceId: string, sequence: number) => {
    const sequences = touches.get(effectInstanceId) ?? [];
    sequences.push(sequence);
    touches.set(effectInstanceId, sequences);
  };
  for (const event of response.events) {
    const details = event["details"];
    const sequence = numberOf(event["sequence"]);
    if (!isRecord(details) || sequence === undefined) {
      continue;
    }
    const instanceId = stringOf(details["effectInstanceId"]);
    if (event.type === "EFFECT_APPLIED" && instanceId !== undefined) {
      const effectKind = stringOf(details["effectKind"]);
      if (effectKind !== undefined) {
        appliedKinds.set(instanceId, effectKind);
      }
      const battleUnitId = stringOf(details["targetUnitId"]);
      const effectDefinitionId = stringOf(details["effectActionDefinitionId"]);
      if (battleUnitId !== undefined && effectDefinitionId !== undefined) {
        attachments.set(instanceId, {
          battleUnitId,
          effectDefinitionId,
          grantSequence: sequence,
        });
      }
      recordTouch(instanceId, sequence);
    } else if (EFFECT_END_TYPES.has(event.type) && instanceId !== undefined) {
      const attachment = attachments.get(instanceId);
      if (attachment !== undefined && attachment.endSequence === undefined) {
        attachment.endSequence = sequence;
      }
      recordTouch(instanceId, sequence);
    } else if (event.type === "EFFECTIVE_EFFECT_CHANGED") {
      for (const key of ["before", "after"]) {
        const switched = stringOf(details[key]);
        if (switched !== undefined) {
          recordTouch(switched, sequence);
        }
      }
    }
  }
  const summaries =
    options.effects === undefined
      ? undefined
      : new Map(options.effects.map((summary) => [summary.effectActionDefinitionId, summary]));
  const kindOf = (effectInstanceId: string, effectDefinitionId: string) =>
    summaries?.get(effectDefinitionId)?.kind ?? appliedKinds.get(effectInstanceId);

  // 最大HPを固定し得る効果が付いていた区間（付与から失効・解除まで）をユニットごとに持つ
  const pinsByUnit = new Map<
    string,
    { readonly instanceId: string; readonly attachment: Attachment }[]
  >();
  for (const [instanceId, attachment] of attachments) {
    const definitionId = attachment.effectDefinitionId;
    if (mayPinMaximumHp(kindOf(instanceId, definitionId), summaries?.get(definitionId))) {
      const pins = pinsByUnit.get(attachment.battleUnitId) ?? [];
      pins.push({ instanceId, attachment });
      pinsByUnit.set(attachment.battleUnitId, pins);
    }
  }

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
    effectKindOf: kindOf,
    effectSummaryOf(effectDefinitionId) {
      return summaries?.get(effectDefinitionId);
    },
    pinRelated(battleUnitId, effectInstanceId, sequence) {
      const pins = pinsByUnit.get(battleUnitId) ?? [];
      if (pins.some(({ instanceId }) => instanceId === effectInstanceId)) {
        return true;
      }
      const attachment = attachments.get(effectInstanceId);
      const definitionId = attachment?.effectDefinitionId;
      if (
        definitionId === undefined ||
        !mayBeHiddenByPin(kindOf(effectInstanceId, definitionId), summaries?.get(definitionId))
      ) {
        return false;
      }
      return (touches.get(effectInstanceId) ?? []).some(
        (touchedAt) =>
          touchedAt < sequence &&
          pins.some(
            ({ attachment: pin }) =>
              pin.grantSequence < touchedAt &&
              (pin.endSequence === undefined || pin.endSequence > touchedAt),
          ),
      );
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
 * 最大HPの内訳を確定できない（03 §12.5「内訳不明」の4・5）。
 *
 * 4: 固定（`SET`）は他の補正を上書きするため、固定が採用中の間は付与順で内訳が変わる。
 * 5: 固定が付いていた間に付与・採用された最大HPの補正は、その時点でステータス変化を
 * 起こさない。固定が外れた後も、その補正が採用中の間は増減を内訳へ帰属できない
 * （打ち消しあう補正の組では合計が一致するため、合計の検査でも見つからない）。
 * 外れた後の残差は`statOf`が固定に関わるインスタンスの組で相殺を確かめる。
 */
function maximumHpBreakdownUnknown(
  battleUnitId: string,
  adopted: readonly AdoptedEffect[],
  source: TraceUnitDetailSource,
  sequence: number | undefined,
): boolean {
  return adopted.some(({ effectInstanceId, effectDefinitionId }) => {
    const kind = source.effectKindOf(effectInstanceId, effectDefinitionId);
    const summary = source.effectSummaryOf(effectDefinitionId);
    if (mayPinMaximumHp(kind, summary)) {
      return true;
    }
    return sequence !== undefined && source.pinRelated(battleUnitId, effectInstanceId, sequence);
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
  // 採用中でないインスタンスに残った増減。失効・解除しても実効値が変わらず相殺されなかった
  // 増加分であり、内訳へは出せない
  const residual = contributions.filter(
    (entry) => entry.kind === "EFFECT" && !adoptedIds.has(entry.effectInstanceId),
  );
  if (residual.length > 0) {
    // 最大HPの固定に関わるインスタンスは、増減が固定と補正の間で付け替わって残る。それらが
    // すべて外れて残差が打ち消しあっていれば、採用中の内訳は実効値を説明している
    // （03 §12.5「内訳不明」の5）
    const cancelsOut =
      field === "maximumHp" &&
      sequence !== undefined &&
      residual.every(
        (entry) =>
          entry.kind === "EFFECT" &&
          source.pinRelated(battleUnitId, entry.effectInstanceId, sequence),
      ) &&
      Math.abs(residual.reduce((sum, entry) => sum + entry.amount, 0)) <= EPSILON;
    if (!cancelsOut) {
      return unknown;
    }
  }
  return {
    ...values,
    breakdownUnknown: false,
    delta: effective - base,
    contributions: contributions
      .filter((entry) => !residual.includes(entry))
      .map((entry) => contributionView(entry, unit, labeler)),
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
  const pinnedMaximumHp = maximumHpBreakdownUnknown(unit.battleUnitId, adopted, source, sequence);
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
  // 複合戦術演習でブレイクするのはボスだけで、取り巻きは回数を持たない（R-CEX-06）
  const rosterEntry = input.roster.get(unit.battleUnitId);
  const breakable =
    input.side === "ENEMY" &&
    (rosterEntry === undefined || !isCombinedExerciseRosterEntry(rosterEntry) || rosterEntry.boss);
  const breakCount =
    breakable && source.breakCountAt !== undefined ? source.breakCountAt(stateVersion) : undefined;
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
