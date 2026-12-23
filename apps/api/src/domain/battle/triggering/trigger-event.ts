import type { EventCategory } from "../../catalog/definitions/catalog-enums.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { Side } from "../../shared/side.js";
import type { DomainEventId, SkillUseId } from "../../shared/event-ids.js";
import type { UndeterminedTargets } from "../targeting/target-preview.js";

/**
 * `PassiveTriggerMatcher`が照合する任意のDomain Eventの最小形。M6時点で本番の
 * `BattleDomainEvent`(`battle/events`)へは依存しない — `payload: unknown`が
 * 任意の具体的payload型を構造的に受け付けるため、`EffectApplied`のようにM7で
 * 初めて本番発行される種別も、`eventType`ごとの分岐なしにテストで直接構築できる
 * (R-PS-01「イベント種別の固定タイミング分岐なしで候補検出できる」)。
 */
export interface TriggerCandidateEvent {
  readonly eventType: string;
  readonly category: EventCategory;
  readonly sourceUnitId?: BattleUnitId;
  readonly sourceSide?: Side;
  /** 分かっている対象だけを持つ。予備選出で未確定の指定は`undeterminedTargets`が表す。 */
  readonly targetUnitIds?: readonly BattleUnitId[];
  /**
   * 予備選出で全員または順序を決められなかった対象指定ごとの対象数。空・省略なら
   * `targetUnitIds`が対象の全員を表す。
   */
  readonly undeterminedTargets?: readonly UndeterminedTargets[] | undefined;
  readonly payload: Readonly<Record<string, unknown>>;
  /**
   * 対象ごとの、イベント発生時点の最大HP。最大HP比の条件（R-PS-01）はこの値だけで判定する —
   * 照合・発動までに特殊失効（R-EFF-08）と再計算（R-STA-04）、ブレイク強化で最大HPが変わると、
   * 被弾時に成立した事実が取り消されるため。
   */
  readonly targetMaximumHp?: Readonly<Record<BattleUnitId, number>>;
}

/** `targetUnitIds`のほかにも対象があり得るか。 */
export function mayHaveUnknownTargets(
  event: Pick<TriggerCandidateEvent, "undeterminedTargets">,
): boolean {
  return (event.undeterminedTargets ?? []).some(
    ({ allyCount, enemyCount }) => allyCount.maximum + enemyCount.maximum > 0,
  );
}

/**
 * 記録済みイベントから作った発動契機。候補の親イベントと、参照する使用実績をここから引き継ぐ。
 * `skillUseId`はイベントが持つ場合だけ設定し、他のイベントや所有者から補わない。
 */
export interface RecordedTriggerEvent extends TriggerCandidateEvent {
  readonly eventId: DomainEventId;
  readonly sequence: number;
  readonly skillUseId?: SkillUseId;
}
