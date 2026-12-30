// docs/ui-design/01_UI要求・画面設計.md §8.10「注目」/ 04_コンポーネント・状態管理設計.md
// `UI-CMP-027`: 効果インスタンス1件の一生（付与 → 消費 → 失効／解除）を、全イベント列から
// 取り出す純関数。行動トレースの注目はこの投影から一覧を作る（`UI-CMP-055`）。
//
// この投影は**総称的**である。特定の`effectActionDefinitionId`に対する分岐を一切持たず、
// ログに現れた全インスタンスを同じ規則で扱う。どれを画面へ出すかは選択（行動トレースの
// 注目で選んだ効果定義）が決めるため、選び方を変えてもこの module は変わらない。
//
// APIの契約は変更していない。`DETAILED`ログが返すイベントのエンベロープと`details`だけを読む。
import { SOURCE_FORMATION_ENDED_LABEL } from "../../entities/combined-exercise.js";
import { adoptedMergeGrantOf, type EffectGrantLabelInput } from "../../lib/effect-display-label.js";
import { isRecord, numberOf, stringOf } from "../../lib/unknown-narrowing.js";
import type { BattleLogEventResponse } from "../../shared/api/api-contract.js";

/**
 * 効果インスタンスの終わり方。バーの色はこれで分ける。
 *
 * - `ONGOING`: 戦闘終了時点で保持されたまま。終端を持たない。
 * - `BREAK_REMOVED`: ブレイク復活に連動した解除（R-TEX-05 #2）。
 * - `CONSUMED`: 消費上限に達して失効した（R-EFF-07）。
 * - `SOURCE_FORMATION_ENDED`: 付与した編成が終わった（R-CEX-05・R-TWR-05 #5）。編成の調整では
 *   潰せないため、消費条件を持つ効果でも「使い切れなかった」ロスには数えない。
 * - `UNUSED_EXPIRED`: 消費条件を持ちながら1度も消費されずに終わった。
 * - `PARTIALLY_CONSUMED_EXPIRED`: 消費を残したまま別の理由で終わった（時間制限・特殊失効のほか、
 *   ブレイク以外の明示解除も含む —— どれも「使い切れなかった」ロスである）。
 * - `ENDED`: 消費条件を持たない効果の時間失効・特殊失効・明示解除。
 *
 * 「消費を使い切ったか」の正本は`EffectExpired.reason === "CONSUMPTION"`であって、消費イベントを
 * 観測した回数ではない。R-EFF-07は消費条件と時間制限を別に保持し、両方が同じイベントで成立した
 * 場合だけ消費を先に評価すると定める —— したがって`consumptionMaxCount`が2以上の効果は、
 * 使い切る前に時間制限が先に効いて`TIME_LIMIT`で終わり得る（本番Catalogの
 * `ACT_KATE_PALADIN_AS2_SELF_EVASION`は`INCOMING_HIT maxCount:2`に対し寿命が`ACTION 1`であり、
 * これが例外ではなく普通の終わり方である）。消費回数が1以上であることを`CONSUMED`の根拠にすると、
 * この残量ロスが成功扱いの色に隠れる。`UNUSED_EXPIRED`と`PARTIALLY_CONSUMED_EXPIRED`は
 * どちらも「調整で潰せるロス」であり、同系色で並べて区別する。
 */
export type EffectTraceOutcome =
  | "ONGOING"
  | "BREAK_REMOVED"
  | "CONSUMED"
  | "SOURCE_FORMATION_ENDED"
  | "UNUSED_EXPIRED"
  | "PARTIALLY_CONSUMED_EXPIRED"
  | "ENDED";

/** 終了の分類の文言。行動トレースの注目の一覧と見出しが共有する。 */
export const EFFECT_TRACE_OUTCOME_LABELS: Readonly<Record<EffectTraceOutcome, string>> = {
  CONSUMED: "消費された",
  BREAK_REMOVED: "ブレイクで解除",
  SOURCE_FORMATION_ENDED: SOURCE_FORMATION_ENDED_LABEL,
  UNUSED_EXPIRED: "未消費で失効",
  PARTIALLY_CONSUMED_EXPIRED: "消費を残して終了",
  ONGOING: "継続中",
  ENDED: "失効・解除",
};

export interface EffectTraceConsumption {
  readonly sequence: number;
  readonly turnNumber: number;
  /** `EffectConsumptionChanged.kind`（`ConsumptionKind`）。 */
  readonly kind: string;
  readonly before: number;
  readonly after: number;
  /**
   * 消費を起こした側のユニット。`EffectConsumptionChanged`の`sourceUnitId`は**保持ユニット**
   * であり消費者ではないため、エンベロープを遡って求める。求まらない場合は`undefined`
   * （R-MEM-04のメモリー由来など、発生源がユニットでない経路）。
   */
  readonly consumerUnitId?: string;
}

/** 誘引の付け直し（R-TGT-14）で、同じインスタンスの残り回数が増えたこと。 */
export interface EffectTraceRefill {
  readonly sequence: number;
  readonly turnNumber: number;
  readonly before: number;
  readonly after: number;
}

/**
 * 毒の統合（R-DOT-04、`EFFECT_MERGED`）で新しい付与の効果量が採られ、同じインスタンスの定義・
 * 付与元が入れ替わったこと。採られなかった統合は定義を変えないため持たない。
 */
export interface EffectTraceAdoption {
  readonly sequence: number;
  readonly turnNumber: number;
  /** 入れ替わった後の付与（定義・付与元・量）。 */
  readonly grant: EffectGrantLabelInput;
  /** `EffectMerged.reason`（`POISON_REAPPLY`）。 */
  readonly reason?: string;
}

export interface EffectTraceInstance {
  readonly effectInstanceId: string;
  readonly effectActionDefinitionId: string;
  /** 効果を保持するユニット。デバフは敵が保持し、消費者は味方になる。 */
  readonly holderUnitId: string;
  /** 付与元ユニット。メモリー由来の付与は持たない（R-MEM-04）。 */
  readonly originUnitId?: string;
  /** `originUnitId`が無い付与の発生陣営。`effect-event-formatters.ts`の`resolveOrigin`と同じ規約。 */
  readonly originSide?: string;
  readonly appliedSequence: number;
  readonly appliedTurnNumber: number;
  /**
   * この付与を行ったスキル解決の起点`sequence`（同じ`skillUseId`を持つ最初のイベント）。
   * `targetBindings`の対象決定は解決の起点で1度だけ行われ、以降のstepは同じbindingを使い回す
   * ため、順位セレクタの対象決定を読み解くならこの時点で評価しなければならない。付与時点で
   * 比べると、同じ解決の前段が起こしたバフを織り込んでしまう。`skillUseId`を持たない付与では
   * 付与自身の`sequence`になる。
   */
  readonly resolutionStartSequence: number;
  /**
   * 付与したスキル・Memory解決の実行時ID。表示名の付与元スキルはここから引く
   * （効果IDからの逆引きは、複数スキルが同じ効果定義を共有するため使えない）。
   */
  readonly skillUseId?: string;
  /** 付与時点で評価された効果量（`EffectApplied.magnitude`）。表示名の実量に使う。 */
  readonly magnitude?: number;
  /** `DurationDefinition.consumption.maxCount`。消費条件を持つ付与だけが持つ。残量ロスの分母。 */
  readonly consumptionMaxCount?: number;
  readonly consumptions: readonly EffectTraceConsumption[];
  /** 残り回数が増えた履歴（`sequence`昇順）。無ければ持たない。 */
  readonly refills?: readonly EffectTraceRefill[];
  /** 統合で定義が入れ替わった履歴（`sequence`昇順）。入れ替わりが無ければ持たない。 */
  readonly adoptions?: readonly EffectTraceAdoption[];
  readonly endedSequence?: number;
  readonly endedTurnNumber?: number;
  /** `EffectExpired.reason`／`EffectRemoved.reason`をそのまま運ぶ。 */
  readonly endReason?: string;
  readonly outcome: EffectTraceOutcome;
}

export interface EffectTraceView {
  /** 付与順（`sequence`昇順）。 */
  readonly instances: readonly EffectTraceInstance[];
  /** スイムレーンの列。イベントが観測された範囲を隙間なく並べる。 */
  readonly turnNumbers: readonly number[];
  /** ログに現れた効果の定義ID（昇順・重複なし）。選択層の一覧の元になる。 */
  readonly effectActionDefinitionIds: readonly string[];
}

interface MutableInstance {
  readonly effectInstanceId: string;
  readonly effectActionDefinitionId: string;
  readonly holderUnitId: string;
  readonly originUnitId?: string;
  readonly originSide?: string;
  readonly appliedSequence: number;
  readonly appliedTurnNumber: number;
  readonly resolutionStartSequence: number;
  readonly skillUseId?: string;
  readonly magnitude?: number;
  /**
   * 消費条件（`DurationDefinition.consumption`）を宣言した付与かどうか。「未消費で失効」を
   * 「そもそも消費条件を持たない効果の自然な終わり」と区別するために要る。
   */
  readonly hasConsumptionCondition: boolean;
  readonly consumptionMaxCount?: number;
  readonly consumptions: EffectTraceConsumption[];
  readonly refills: EffectTraceRefill[];
  readonly adoptions: EffectTraceAdoption[];
  endedSequence?: number;
  endedTurnNumber?: number;
  endReason?: string;
  endEventType?: string;
  brokenAncestor?: boolean;
}

const GRANT_EVENT_TYPE = "EFFECT_APPLIED";
const CONSUMPTION_EVENT_TYPE = "EFFECT_CONSUMPTION_CHANGED";
const EXPIRY_EVENT_TYPE = "EFFECT_EXPIRED";
const REMOVAL_EVENT_TYPE = "EFFECT_REMOVED";
const MERGE_EVENT_TYPE = "EFFECT_MERGED";
const BREAK_EVENT_TYPE = "UNIT_BROKEN";

function detailsOf(event: BattleLogEventResponse): Record<string, unknown> {
  const details = event["details"];
  return isRecord(details) ? details : {};
}

function sequenceOf(event: BattleLogEventResponse): number {
  return numberOf(event["sequence"]) ?? 0;
}

function turnNumberOf(event: BattleLogEventResponse): number {
  return numberOf(event["turnNumber"]) ?? 0;
}

/**
 * `parentSequence`を根へ向かって辿る。親が現在のイベント列に居ない（公開レベルで
 * 間引かれた等）場合はそこで打ち切る —— 欠番をエラーにしない。同じsequenceを二度訪れないことで、壊れたログでも停止する。
 */
function* ancestorsOf(
  event: BattleLogEventResponse,
  eventBySequence: ReadonlyMap<number, BattleLogEventResponse>,
): Generator<BattleLogEventResponse> {
  const visited = new Set<number>([sequenceOf(event)]);
  let current = event;
  for (;;) {
    const parentSequence = numberOf(current["parentSequence"]);
    if (parentSequence === undefined || visited.has(parentSequence)) {
      return;
    }
    const parent = eventBySequence.get(parentSequence);
    if (parent === undefined) {
      return;
    }
    visited.add(parentSequence);
    yield parent;
    current = parent;
  }
}

/**
 * 消費を起こした側のユニットを求める。
 *
 * 1. 同じ`skillUseId`を持つ**先行**イベントのうち、最初に`sourceUnitId`を持つもの。1つの
 *    AS/PS/EX解決の起点（`SkillUseStarted`・`PassiveActivated`）が行動主体を名指しするため、
 *    ダメージ処理の途中で発行される消費イベントからでも攻撃側へ届く。
 * 2. `skillUseId`が無い経路では`parentSequence`の祖先を遡り、最初に`sourceUnitId`を持つもの。
 * 3. どちらも無ければ帰属不能（`undefined`）。R-MEM-04のメモリー由来のように`sourceSide`しか
 *    持たない発生源がこれにあたる。
 */
function resolveConsumerUnitId(
  event: BattleLogEventResponse,
  eventBySequence: ReadonlyMap<number, BattleLogEventResponse>,
  eventsBySkillUseId: ReadonlyMap<string, readonly BattleLogEventResponse[]>,
): string | undefined {
  const skillUseId = stringOf(event["skillUseId"]);
  if (skillUseId !== undefined) {
    const sequence = sequenceOf(event);
    for (const sibling of eventsBySkillUseId.get(skillUseId) ?? []) {
      if (sequenceOf(sibling) >= sequence) {
        break;
      }
      const sourceUnitId = stringOf(sibling["sourceUnitId"]);
      if (sourceUnitId !== undefined) {
        return sourceUnitId;
      }
    }
  }
  for (const ancestor of ancestorsOf(event, eventBySequence)) {
    const sourceUnitId = stringOf(ancestor["sourceUnitId"]);
    if (sourceUnitId !== undefined) {
      return sourceUnitId;
    }
  }
  return undefined;
}

/**
 * この付与を行ったスキル解決の起点。同じ`skillUseId`を持つイベントのうち最小の`sequence`で、
 * `targetBindings`が解決された時点にあたる。`skillUseId`が無い付与（Memory由来など）は
 * 付与自身を起点とする。
 */
function resolutionStartSequenceOf(
  event: BattleLogEventResponse,
  eventsBySkillUseId: ReadonlyMap<string, readonly BattleLogEventResponse[]>,
): number {
  const sequence = sequenceOf(event);
  const skillUseId = stringOf(event["skillUseId"]);
  if (skillUseId === undefined) {
    return sequence;
  }
  // `eventsBySkillUseId`は`sequence`昇順に積んであるので先頭が起点になる。
  const first = eventsBySkillUseId.get(skillUseId)?.[0];
  return first === undefined ? sequence : Math.min(sequenceOf(first), sequence);
}

/**
 * ブレイク復活による解除かどうか。`EffectRemovalReason`は`REMOVED`／`LINKED_GROUP_CASCADE`
 * しか持たず、ブレイク由来をreasonの語彙で名指しできない（`break-resolution-service.ts`）。
 * 解除は`UnitBroken`から**直列に**連なる（`linked-group-cascade.ts`は直前の解除を親にする）
 * ため、直接の親だけでは判定できず祖先を遡る。
 */
function hasBrokenAncestor(
  event: BattleLogEventResponse,
  eventBySequence: ReadonlyMap<number, BattleLogEventResponse>,
): boolean {
  for (const ancestor of ancestorsOf(event, eventBySequence)) {
    if (ancestor["type"] === BREAK_EVENT_TYPE) {
      return true;
    }
  }
  return false;
}

/** R-EFF-04/06/07/08: 消費を使い切ったことによる失効の理由。 */
const CONSUMPTION_EXHAUSTED_REASON = "CONSUMPTION";

function outcomeOf(instance: MutableInstance): EffectTraceOutcome {
  if (instance.endedSequence === undefined) {
    return "ONGOING";
  }
  if (instance.endEventType === REMOVAL_EVENT_TYPE && instance.brokenAncestor === true) {
    return "BREAK_REMOVED";
  }
  // 使い切りの判定はreasonで行う。消費イベント自体が公開レベルで間引かれていても、
  // `EffectExpired.reason`は残る。
  if (instance.endReason === CONSUMPTION_EXHAUSTED_REASON) {
    return "CONSUMED";
  }
  if (instance.endReason === "SOURCE_FORMATION_ENDED") {
    return "SOURCE_FORMATION_ENDED";
  }
  if (!instance.hasConsumptionCondition) {
    return "ENDED";
  }
  return instance.consumptions.length > 0 ? "PARTIALLY_CONSUMED_EXPIRED" : "UNUSED_EXPIRED";
}

function turnRangeOf(events: readonly BattleLogEventResponse[]): readonly number[] {
  if (events.length === 0) {
    return [];
  }
  const turnNumbers = events.map(turnNumberOf);
  // 戦闘開始前のイベントだけが`turnNumber: 0`を取り得る（`08_ドメインイベント.md`
  // エンベロープ）。列としては意味を持たないのでターン1から並べる。
  const first = Math.max(1, Math.min(...turnNumbers));
  const last = Math.max(...turnNumbers);
  if (last < first) {
    return [];
  }
  return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}

export function projectEffectTrace(events: readonly BattleLogEventResponse[]): EffectTraceView {
  const sorted = [...events].sort((a, b) => sequenceOf(a) - sequenceOf(b));
  const eventBySequence = new Map(sorted.map((event) => [sequenceOf(event), event] as const));
  const eventsBySkillUseId = new Map<string, BattleLogEventResponse[]>();
  for (const event of sorted) {
    const skillUseId = stringOf(event["skillUseId"]);
    if (skillUseId === undefined) {
      continue;
    }
    const siblings = eventsBySkillUseId.get(skillUseId);
    if (siblings === undefined) {
      eventsBySkillUseId.set(skillUseId, [event]);
    } else {
      siblings.push(event);
    }
  }

  const instances = new Map<string, MutableInstance>();

  for (const event of sorted) {
    const details = detailsOf(event);
    const effectInstanceId = stringOf(details["effectInstanceId"]);
    if (effectInstanceId === undefined) {
      continue;
    }

    if (event["type"] === GRANT_EVENT_TYPE) {
      const effectActionDefinitionId = stringOf(details["effectActionDefinitionId"]);
      const holderUnitId = stringOf(details["targetUnitId"]);
      if (effectActionDefinitionId === undefined || holderUnitId === undefined) {
        continue;
      }
      const originUnitId = stringOf(details["sourceUnitId"]) ?? stringOf(event["sourceUnitId"]);
      const originSide = stringOf(details["sourceSide"]) ?? stringOf(event["sourceSide"]);
      const skillUseId = stringOf(event["skillUseId"]);
      const magnitude = numberOf(details["magnitude"]);
      instances.set(effectInstanceId, {
        effectInstanceId,
        effectActionDefinitionId,
        holderUnitId,
        ...(originUnitId !== undefined ? { originUnitId } : {}),
        ...(originUnitId === undefined && originSide !== undefined ? { originSide } : {}),
        appliedSequence: sequenceOf(event),
        appliedTurnNumber: turnNumberOf(event),
        resolutionStartSequence: resolutionStartSequenceOf(event, eventsBySkillUseId),
        ...(skillUseId !== undefined ? { skillUseId } : {}),
        ...(magnitude !== undefined ? { magnitude } : {}),
        hasConsumptionCondition: stringOf(details["consumptionKind"]) !== undefined,
        ...(numberOf(details["consumptionMaxCount"]) !== undefined
          ? { consumptionMaxCount: numberOf(details["consumptionMaxCount"])! }
          : {}),
        consumptions: [],
        refills: [],
        adoptions: [],
      });
      continue;
    }

    // 付与を観測していないインスタンスの消費・失効は、そのインスタンスの一生を組み立て
    // られない（保持者も定義IDも消費イベントからは読めない）ため落とす。
    const instance = instances.get(effectInstanceId);
    if (instance === undefined) {
      continue;
    }

    if (event["type"] === MERGE_EVENT_TYPE) {
      const current = instance.adoptions.at(-1)?.grant ?? {
        effectActionDefinitionId: instance.effectActionDefinitionId,
        ...(instance.originUnitId !== undefined ? { originUnitId: instance.originUnitId } : {}),
        ...(instance.originSide !== undefined ? { originSide: instance.originSide } : {}),
      };
      const grant = adoptedMergeGrantOf(event, current);
      if (grant !== undefined) {
        const reason = stringOf(details["reason"]);
        instance.adoptions.push({
          sequence: sequenceOf(event),
          turnNumber: turnNumberOf(event),
          grant,
          ...(reason !== undefined ? { reason } : {}),
        });
      }
      continue;
    }

    if (event["type"] === CONSUMPTION_EVENT_TYPE) {
      const kind = stringOf(details["kind"]);
      const before = numberOf(details["before"]);
      const after = numberOf(details["after"]);
      if (kind === undefined || before === undefined || after === undefined) {
        continue;
      }
      if (after > before) {
        instance.refills.push({
          sequence: sequenceOf(event),
          turnNumber: turnNumberOf(event),
          before,
          after,
        });
        continue;
      }
      const consumerUnitId = resolveConsumerUnitId(event, eventBySequence, eventsBySkillUseId);
      instance.consumptions.push({
        sequence: sequenceOf(event),
        turnNumber: turnNumberOf(event),
        kind,
        before,
        after,
        ...(consumerUnitId !== undefined ? { consumerUnitId } : {}),
      });
      continue;
    }

    const endEventType =
      event["type"] === EXPIRY_EVENT_TYPE || event["type"] === REMOVAL_EVENT_TYPE
        ? event["type"]
        : undefined;
    if (endEventType !== undefined) {
      const reason = stringOf(details["reason"]);
      instance.endedSequence = sequenceOf(event);
      instance.endedTurnNumber = turnNumberOf(event);
      instance.endEventType = endEventType;
      if (reason !== undefined) {
        instance.endReason = reason;
      }
      if (endEventType === REMOVAL_EVENT_TYPE) {
        instance.brokenAncestor = hasBrokenAncestor(event, eventBySequence);
      }
    }
  }

  const projected = [...instances.values()]
    .sort((a, b) => a.appliedSequence - b.appliedSequence)
    .map((instance) => ({
      effectInstanceId: instance.effectInstanceId,
      effectActionDefinitionId: instance.effectActionDefinitionId,
      holderUnitId: instance.holderUnitId,
      ...(instance.originUnitId !== undefined ? { originUnitId: instance.originUnitId } : {}),
      ...(instance.originSide !== undefined ? { originSide: instance.originSide } : {}),
      appliedSequence: instance.appliedSequence,
      appliedTurnNumber: instance.appliedTurnNumber,
      resolutionStartSequence: instance.resolutionStartSequence,
      ...(instance.skillUseId !== undefined ? { skillUseId: instance.skillUseId } : {}),
      ...(instance.magnitude !== undefined ? { magnitude: instance.magnitude } : {}),
      ...(instance.consumptionMaxCount !== undefined
        ? { consumptionMaxCount: instance.consumptionMaxCount }
        : {}),
      consumptions: [...instance.consumptions],
      ...(instance.refills.length > 0 ? { refills: [...instance.refills] } : {}),
      ...(instance.adoptions.length > 0 ? { adoptions: [...instance.adoptions] } : {}),
      ...(instance.endedSequence !== undefined ? { endedSequence: instance.endedSequence } : {}),
      ...(instance.endedTurnNumber !== undefined
        ? { endedTurnNumber: instance.endedTurnNumber }
        : {}),
      ...(instance.endReason !== undefined ? { endReason: instance.endReason } : {}),
      outcome: outcomeOf(instance),
    }));

  return {
    instances: projected,
    turnNumbers: turnRangeOf(sorted),
    effectActionDefinitionIds: [
      ...new Set(projected.map((instance) => instance.effectActionDefinitionId)),
    ].sort(),
  };
}
