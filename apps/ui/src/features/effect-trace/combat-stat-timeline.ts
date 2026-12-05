// docs/ui-design/01_UI要求・画面設計.md §8.7（`UI-AC-046`）: 任意の`sequence`時点での
// 実効ステータスを復元する純関数。順位セレクタが「解決時点の実効値」で対象を選ぶため、
// 開始時ステータスの順位では代用できない（割合バフ1つがギア数十枚分を動かす）。
//
// **値の出所は`stateTransitions`であって`COMBAT_STAT_CHANGED`のdetailsではない。**
// R-NUM-01によりDomainは割合を`1.0 = 100%`で持ち、公開境界の`CombatStatsResponse`だけが
// パーセントポイントへ直す。`stateTransitions`の差分は同じ変換を通っている
// （`simulate-battle-response-mapper.ts`の`PERCENTAGE_POINT_COMBAT_STATS`。
// 「差分側も同じ単位で出さないとクライアントは`ValueChange.before`を現在値と
// 突き合わせられない」という契約）が、イベントの`details.before`/`after`は通っていない
// —— 実応答では同じ会心率が`initialState`で`20`、`COMBAT_STAT_CHANGED`で`0.2`になる。
// イベント側を折り畳むと桁違いの値になるため、値は差分から取り、イベントは
// 「その変化がどの効果によるものか」の帰属にだけ使う。
//
// 状態全体は復元しない（`delta-flattener.ts`／`StateTransitionTable`の担当）。ここが持つのは
// 必要なステータスの系列だけである。
import { isRecord, numberOf, stringOf } from "../../lib/unknown-narrowing.js";
import type { BattleLogEventResponse, BattleLogResponse } from "../../shared/api/api-contract.js";

/**
 * `CombatStatsResponse`のフィールド名。`maximumHp`だけは公開レスポンス上の置き場所が
 * `combatStats`ではなく`hp.maximum`／差分の`hpMaximum`である。
 */
export type CombatStatField =
  | "attack"
  | "defense"
  | "criticalRate"
  | "actionSpeed"
  | "affinityBonus"
  | "criticalDamageBonus"
  | "maximumHp";

/** 開始時の値からの純増減を、それを起こした効果（または帰属できない場合は理由）ごとに分けたもの。 */
export type CombatStatContribution =
  | { readonly effectActionDefinitionId: string; readonly amount: number }
  | { readonly reason: string; readonly amount: number };

/**
 * 効果インスタンス単位の内訳の1件（03_API・データ連携設計.md §12.5「採用の切り替え」）。
 * 効果に帰属しない変化はブレイク強化（R-TEX-04）か、それ以外（`OTHER`）に分ける。
 */
export type CombatStatInstanceContribution =
  | {
      readonly kind: "EFFECT";
      readonly effectInstanceId: string;
      /** 付与・失効・解除のイベントから引いた定義ID。引けなければ持たない。 */
      readonly effectActionDefinitionId?: string;
      readonly amount: number;
    }
  | { readonly kind: "BREAK_ENHANCEMENT"; readonly amount: number }
  | { readonly kind: "OTHER"; readonly reason?: string; readonly amount: number };

export interface CombatStatTimeline {
  /**
   * `sequence`**より前**の変化だけを畳んだ実効値。順位セレクタは対象の決定を付与より前に
   * 済ませているため、付与イベント自身が起こした変化を含めてはならない。
   * 初期値が読めない、または系列が信頼できない場合は`undefined`。
   */
  valueBefore(battleUnitId: string, field: CombatStatField, sequence: number): number | undefined;
  /** 開始時（`initialState`、途中から出撃したユニットは`addedUnits`の要素）の値。 */
  initialValue(battleUnitId: string, field: CombatStatField): number | undefined;
  /**
   * 総力戦で`addedUnits`により`sequence`以降に盤面へ加わったユニットか。開始時に居ない
   * だけのユニット（値が読めない候補）とは区別し、こちらは候補の母集団から外す。
   */
  isAbsentBefore(battleUnitId: string, sequence: number): boolean;
  /** 開始時からその時点までの内訳。打ち消しあって0になった効果は含めない。 */
  contributionsBefore(
    battleUnitId: string,
    field: CombatStatField,
    sequence: number,
  ): readonly CombatStatContribution[];
  /**
   * `contributionsBefore`の効果インスタンス単位版。重複なし効果の採用が切り替わると
   * （`EFFECTIVE_EFFECT_CHANGED`）内訳を採用された側へ移すため、次点に増加分が残らない。
   * 純増減が0のものは含めない。値を出せない時点では`undefined`。
   */
  instanceContributionsBefore(
    battleUnitId: string,
    field: CombatStatField,
    sequence: number,
  ): readonly CombatStatInstanceContribution[] | undefined;
}

const HP_MAXIMUM_FIELD: CombatStatField = "maximumHp";

/** 浮動小数の丸め誤差（実応答に`27957.300000000003`のような値が出る）を跨いで比較する。 */
const EPSILON = 1e-6;

/** 効果インスタンス単位の帰属。`OTHER`は効果にもブレイク強化にも帰属しない変化。 */
type InstanceAttribution =
  | { readonly kind: "EFFECT"; readonly effectInstanceId: string }
  | { readonly kind: "BREAK_ENHANCEMENT" }
  | { readonly kind: "OTHER"; readonly reason?: string };

interface AppliedChange {
  readonly sequence: number;
  readonly amount: number;
  readonly effectActionDefinitionId?: string;
  readonly reason?: string;
  readonly attribution: InstanceAttribution;
}

/** `EFFECTIVE_EFFECT_CHANGED`による、ユニットの内訳の`from`から`to`への移し。 */
interface EffectiveMove {
  readonly sequence: number;
  readonly from: string;
  readonly to: string;
}

const BREAK_ENHANCEMENT_REASON = "BREAK_ENHANCEMENT";

interface Series {
  readonly initialValue: number | undefined;
  /** `sequence`昇順。 */
  readonly changes: AppliedChange[];
  /**
   * 差分の`before`が手元の値と食い違った位置。ここ以降の値は信用できない。
   * 値を出さない代わりに、黙って誤った数値を出すことを避ける。
   */
  brokenFromSequence?: number;
}

const EFFECT_LIFECYCLE_TYPES: ReadonlySet<string> = new Set([
  "EFFECT_APPLIED",
  "EFFECT_EXPIRED",
  "EFFECT_REMOVED",
]);

function seriesKey(battleUnitId: string, field: CombatStatField): string {
  return `${battleUnitId}|${field}`;
}

/**
 * `COMBAT_STAT_CHANGED`を起こした効果を、`parentSequence`の祖先を遡って求める。実応答では
 * この経路で全件（124/124）が効果へ帰属した。`effect-trace-projector.ts`の祖先探索と同じ
 * 規約で、親が居ない場合はそこで打ち切る。
 */
function resolveCausingEffect(
  event: BattleLogEventResponse,
  eventBySequence: ReadonlyMap<number, BattleLogEventResponse>,
): string | undefined {
  const visited = new Set<number>([numberOf(event["sequence"]) ?? 0]);
  let current = event;
  for (;;) {
    const parentSequence = numberOf(current["parentSequence"]);
    if (parentSequence === undefined || visited.has(parentSequence)) {
      return undefined;
    }
    const parent = eventBySequence.get(parentSequence);
    if (parent === undefined) {
      return undefined;
    }
    visited.add(parentSequence);
    const type = stringOf(parent["type"]);
    if (type !== undefined && EFFECT_LIFECYCLE_TYPES.has(type)) {
      const details = parent["details"];
      return isRecord(details) ? stringOf(details["effectActionDefinitionId"]) : undefined;
    }
    current = parent;
  }
}

function detailsOf(event: BattleLogEventResponse): Readonly<Record<string, unknown>> {
  const details = event["details"];
  return isRecord(details) ? details : {};
}

/**
 * 03_API・データ連携設計.md §12.5「採用の切り替え」3: 祖先を遡り、最初に出会う効果の付与・
 * 失効・解除のインスタンスへ帰属させる。ただし途中でそのインスタンスを`before`に持ち`after`を
 * 持つ`EFFECTIVE_EFFECT_CHANGED`に出会っていれば、繰り上がった`after`へ帰属させる。
 */
function resolveCausingInstance(
  event: BattleLogEventResponse,
  eventBySequence: ReadonlyMap<number, BattleLogEventResponse>,
): string | undefined {
  const promotedTo = new Map<string, string>();
  const visited = new Set<number>([numberOf(event["sequence"]) ?? 0]);
  let current = event;
  for (;;) {
    const parentSequence = numberOf(current["parentSequence"]);
    if (parentSequence === undefined || visited.has(parentSequence)) {
      return undefined;
    }
    const parent = eventBySequence.get(parentSequence);
    if (parent === undefined) {
      return undefined;
    }
    visited.add(parentSequence);
    const type = stringOf(parent["type"]);
    const details = detailsOf(parent);
    if (type === "EFFECTIVE_EFFECT_CHANGED") {
      const before = stringOf(details["before"]);
      const after = stringOf(details["after"]);
      if (before !== undefined && after !== undefined && !promotedTo.has(before)) {
        promotedTo.set(before, after);
      }
    } else if (type !== undefined && EFFECT_LIFECYCLE_TYPES.has(type)) {
      const instanceId = stringOf(details["effectInstanceId"]);
      return instanceId === undefined ? undefined : (promotedTo.get(instanceId) ?? instanceId);
    }
    current = parent;
  }
}

function attributionOf(
  causingEvent: BattleLogEventResponse | undefined,
  eventBySequence: ReadonlyMap<number, BattleLogEventResponse>,
): InstanceAttribution {
  if (causingEvent === undefined) {
    return { kind: "OTHER" };
  }
  const reason = stringOf(detailsOf(causingEvent)["reason"]);
  // 継続ダメージによるブレイクなど、祖先に効果の付与・失効を持つブレイク強化も効果へ
  // 帰属させない（03 §12.5「ブレイク強化」）。
  if (reason === BREAK_ENHANCEMENT_REASON) {
    return { kind: "BREAK_ENHANCEMENT" };
  }
  const effectInstanceId = resolveCausingInstance(causingEvent, eventBySequence);
  if (effectInstanceId !== undefined) {
    return { kind: "EFFECT", effectInstanceId };
  }
  return { kind: "OTHER", ...(reason !== undefined ? { reason } : {}) };
}

/** 1つの状態遷移が運ぶ、ユニット×フィールドごとの前後値。 */
interface DeltaEntry {
  readonly battleUnitId: string;
  readonly field: CombatStatField;
  readonly before: number;
  readonly after: number;
}

function readDeltaEntries(transition: unknown): readonly DeltaEntry[] {
  if (!isRecord(transition)) {
    return [];
  }
  const delta = transition["delta"];
  if (!isRecord(delta)) {
    return [];
  }
  const units = delta["units"];
  if (!isRecord(units)) {
    return [];
  }
  const entries: DeltaEntry[] = [];
  for (const [battleUnitId, unitDelta] of Object.entries(units)) {
    if (!isRecord(unitDelta)) {
      continue;
    }
    const combatStats = unitDelta["combatStats"];
    if (isRecord(combatStats)) {
      for (const [field, change] of Object.entries(combatStats)) {
        if (!isRecord(change)) {
          continue;
        }
        const before = numberOf(change["before"]);
        const after = numberOf(change["after"]);
        if (before !== undefined && after !== undefined) {
          entries.push({ battleUnitId, field: field as CombatStatField, before, after });
        }
      }
    }
    const hpMaximum = unitDelta["hpMaximum"];
    if (isRecord(hpMaximum)) {
      const before = numberOf(hpMaximum["before"]);
      const after = numberOf(hpMaximum["after"]);
      if (before !== undefined && after !== undefined) {
        entries.push({ battleUnitId, field: HP_MAXIMUM_FIELD, before, after });
      }
    }
  }
  return entries;
}

/** ユニットの状態スナップショット（`BattleUnitStateResponse`の形）から系列の開始値を置く。 */
function seedUnitSeries(
  series: Map<string, Series>,
  running: Map<string, number>,
  unit: unknown,
): string | undefined {
  if (!isRecord(unit)) {
    return undefined;
  }
  const battleUnitId = stringOf(unit["battleUnitId"]);
  if (battleUnitId === undefined) {
    return undefined;
  }
  const seed = (key: string, initialValue: number) => {
    series.set(key, { initialValue, changes: [] });
    running.set(key, initialValue);
  };
  const combatStats = unit["combatStats"];
  if (isRecord(combatStats)) {
    for (const [field, value] of Object.entries(combatStats)) {
      const initialValue = numberOf(value);
      if (initialValue !== undefined) {
        seed(seriesKey(battleUnitId, field as CombatStatField), initialValue);
      }
    }
  }
  const hp = unit["hp"];
  if (isRecord(hp)) {
    const maximum = numberOf(hp["maximum"]);
    if (maximum !== undefined) {
      seed(seriesKey(battleUnitId, HP_MAXIMUM_FIELD), maximum);
    }
  }
  return battleUnitId;
}

function readAddedUnits(transition: unknown): readonly unknown[] {
  if (!isRecord(transition)) {
    return [];
  }
  const delta = transition["delta"];
  if (!isRecord(delta)) {
    return [];
  }
  const addedUnits = delta["addedUnits"];
  return Array.isArray(addedUnits) ? addedUnits : [];
}

export function buildCombatStatTimeline(response: BattleLogResponse): CombatStatTimeline {
  const series = new Map<string, Series>();
  // 手元の折り畳み値。`before`との突き合わせに使う。
  const running = new Map<string, number>();
  for (const unit of response.initialState.units) {
    seedUnitSeries(series, running, unit);
  }
  // 総力戦で途中から盤面へ加わったユニットと、加わった状態遷移の`causedBySequence`。
  const joinedAtSequence = new Map<string, number>();

  const eventBySequence = new Map<number, BattleLogEventResponse>();
  // 効果インスタンスの定義ID（付与・失効・解除のイベントから）と、ユニットごとの採用の移し。
  const definitionByInstance = new Map<string, string>();
  const movesByUnit = new Map<string, EffectiveMove[]>();
  for (const event of response.events) {
    const sequence = numberOf(event["sequence"]);
    if (sequence !== undefined) {
      eventBySequence.set(sequence, event);
    }
    const type = stringOf(event["type"]);
    const details = detailsOf(event);
    if (type !== undefined && EFFECT_LIFECYCLE_TYPES.has(type)) {
      const instanceId = stringOf(details["effectInstanceId"]);
      const definitionId = stringOf(details["effectActionDefinitionId"]);
      if (instanceId !== undefined && definitionId !== undefined) {
        definitionByInstance.set(instanceId, definitionId);
      }
    }
    if (type === "EFFECTIVE_EFFECT_CHANGED" && sequence !== undefined) {
      const battleUnitId = stringOf(details["battleUnitId"]);
      const from = stringOf(details["before"]);
      const to = stringOf(details["after"]);
      if (battleUnitId !== undefined && from !== undefined && to !== undefined) {
        const moves = movesByUnit.get(battleUnitId) ?? [];
        moves.push({ sequence, from, to });
        movesByUnit.set(battleUnitId, moves);
      }
    }
  }
  for (const moves of movesByUnit.values()) {
    moves.sort((a, b) => a.sequence - b.sequence);
  }

  const sortedTransitions = [...response.stateTransitions].sort(
    (a, b) => (numberOf(a["causedBySequence"]) ?? 0) - (numberOf(b["causedBySequence"]) ?? 0),
  );

  for (const transition of sortedTransitions) {
    const causedBySequence = numberOf(transition["causedBySequence"]);
    if (causedBySequence === undefined) {
      continue;
    }
    // 08_ドメインイベント.md「addedUnits」: 出撃は同じ状態遷移の他の差分より先に適用する。
    // 開始値はRosterから作り直さず要素から取る（HP・ステータスは要素だけが持つ）。
    for (const added of readAddedUnits(transition)) {
      const battleUnitId = seedUnitSeries(series, running, added);
      if (battleUnitId !== undefined) {
        joinedAtSequence.set(battleUnitId, causedBySequence);
      }
    }
    const causingEvent = eventBySequence.get(causedBySequence);
    for (const entry of readDeltaEntries(transition)) {
      const key = seriesKey(entry.battleUnitId, entry.field);
      const found = series.get(key);
      if (found === undefined || found.brokenFromSequence !== undefined) {
        continue;
      }
      const current = running.get(key);
      if (current === undefined || Math.abs(current - entry.before) > EPSILON) {
        found.brokenFromSequence = causedBySequence;
        continue;
      }
      running.set(key, entry.after);
      const effectActionDefinitionId =
        causingEvent !== undefined
          ? resolveCausingEffect(causingEvent, eventBySequence)
          : undefined;
      const causingDetails = causingEvent?.["details"];
      const reason = isRecord(causingDetails) ? stringOf(causingDetails["reason"]) : undefined;
      found.changes.push({
        sequence: causedBySequence,
        amount: entry.after - entry.before,
        ...(effectActionDefinitionId !== undefined ? { effectActionDefinitionId } : {}),
        ...(effectActionDefinitionId === undefined && reason !== undefined ? { reason } : {}),
        attribution: attributionOf(causingEvent, eventBySequence),
      });
    }
  }

  function readableSeries(
    battleUnitId: string,
    field: CombatStatField,
    sequence: number,
  ): Series | undefined {
    const found = series.get(seriesKey(battleUnitId, field));
    if (found === undefined || found.initialValue === undefined) {
      return undefined;
    }
    // 盤面へ加わる前の時点には値が無い。
    const joinedAt = joinedAtSequence.get(battleUnitId);
    if (joinedAt !== undefined && sequence <= joinedAt) {
      return undefined;
    }
    // 不整合を跨いだ時点より後は、値も内訳も出さない。
    if (found.brokenFromSequence !== undefined && sequence > found.brokenFromSequence) {
      return undefined;
    }
    return found;
  }

  return {
    valueBefore(battleUnitId, field, sequence) {
      const found = readableSeries(battleUnitId, field, sequence);
      if (found === undefined) {
        return undefined;
      }
      return found.changes
        .filter((change) => change.sequence < sequence)
        .reduce((value, change) => value + change.amount, found.initialValue ?? 0);
    },
    initialValue(battleUnitId, field) {
      return series.get(seriesKey(battleUnitId, field))?.initialValue;
    },
    isAbsentBefore(battleUnitId, sequence) {
      const joinedAt = joinedAtSequence.get(battleUnitId);
      return joinedAt !== undefined && sequence <= joinedAt;
    },
    contributionsBefore(battleUnitId, field, sequence) {
      const found = readableSeries(battleUnitId, field, sequence);
      if (found === undefined) {
        return [];
      }
      // 付与と失効が打ち消しあった効果は「適用中」ではないので、純増減が0のものは落とす。
      const netByKey = new Map<string, { readonly label: AppliedChange; total: number }>();
      for (const change of found.changes) {
        if (change.sequence >= sequence) {
          continue;
        }
        const key = change.effectActionDefinitionId ?? `reason:${change.reason ?? "-"}`;
        const existing = netByKey.get(key);
        if (existing === undefined) {
          netByKey.set(key, { label: change, total: change.amount });
        } else {
          existing.total += change.amount;
        }
      }
      return [...netByKey.values()]
        .filter((entry) => Math.abs(entry.total) > EPSILON)
        .map((entry) =>
          entry.label.effectActionDefinitionId !== undefined
            ? {
                effectActionDefinitionId: entry.label.effectActionDefinitionId,
                amount: entry.total,
              }
            : { reason: entry.label.reason ?? "-", amount: entry.total },
        );
    },
    instanceContributionsBefore(battleUnitId, field, sequence) {
      const found = readableSeries(battleUnitId, field, sequence);
      if (found === undefined) {
        return undefined;
      }
      const effectTotals = new Map<string, number>();
      let breakEnhancement = 0;
      const otherTotals = new Map<string, { readonly reason?: string; total: number }>();
      const moves = movesByUnit.get(battleUnitId) ?? [];
      let moveIndex = 0;
      // 移しは`sequence`順に、その時点までの内訳へ適用する。同じ再計算では移しが先に記録される。
      const applyMovesBefore = (limit: number) => {
        for (; moveIndex < moves.length; moveIndex += 1) {
          const move = moves[moveIndex];
          if (move === undefined || move.sequence >= limit) {
            return;
          }
          const moved = effectTotals.get(move.from);
          if (moved !== undefined) {
            effectTotals.delete(move.from);
            effectTotals.set(move.to, (effectTotals.get(move.to) ?? 0) + moved);
          }
        }
      };
      for (const change of found.changes) {
        if (change.sequence >= sequence) {
          break;
        }
        applyMovesBefore(change.sequence);
        const attribution = change.attribution;
        if (attribution.kind === "EFFECT") {
          effectTotals.set(
            attribution.effectInstanceId,
            (effectTotals.get(attribution.effectInstanceId) ?? 0) + change.amount,
          );
        } else if (attribution.kind === "BREAK_ENHANCEMENT") {
          breakEnhancement += change.amount;
        } else {
          const key = attribution.reason ?? "";
          const existing = otherTotals.get(key);
          if (existing === undefined) {
            otherTotals.set(key, {
              ...(attribution.reason !== undefined ? { reason: attribution.reason } : {}),
              total: change.amount,
            });
          } else {
            existing.total += change.amount;
          }
        }
      }
      applyMovesBefore(sequence);
      const contributions: CombatStatInstanceContribution[] = [];
      for (const [effectInstanceId, amount] of effectTotals) {
        if (Math.abs(amount) > EPSILON) {
          const effectActionDefinitionId = definitionByInstance.get(effectInstanceId);
          contributions.push({
            kind: "EFFECT",
            effectInstanceId,
            ...(effectActionDefinitionId !== undefined ? { effectActionDefinitionId } : {}),
            amount,
          });
        }
      }
      if (Math.abs(breakEnhancement) > EPSILON) {
        contributions.push({ kind: "BREAK_ENHANCEMENT", amount: breakEnhancement });
      }
      for (const other of otherTotals.values()) {
        if (Math.abs(other.total) > EPSILON) {
          contributions.push({
            kind: "OTHER",
            ...(other.reason !== undefined ? { reason: other.reason } : {}),
            amount: other.total,
          });
        }
      }
      return contributions;
    },
  };
}
