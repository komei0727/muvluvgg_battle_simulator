import type {
  CombinedExerciseStage,
  FormationEndReason,
} from "../model/combined-exercise-stages.js";
import type {
  ActionId,
  AttackId,
  DomainEventId,
  EffectInstanceId,
  MarkerInstanceId,
  ResolutionScopeId,
  SkillUseId,
} from "../../shared/event-ids.js";
import type { StateDelta } from "./state-delta.js";
import type { TotalWarOutcome } from "../outcome/total-war-end-policy.js";
import type { CombatStats } from "../model/starting-combat-stats.js";
import type { ExerciseCompletionReason } from "../outcome/exercise-end-policy.js";
import type { BattleOutcome, CompletionReason } from "../outcome/victory-policy.js";
import type { ReservedActionKind } from "../action/action-queue.js";
import type { CooldownUnit } from "../../catalog/definitions/skill-definition.js";
import type { Side } from "../../shared/side.js";
import type {
  Attribute,
  ConsumptionKind,
  CriticalMode,
  DamageType,
  DurationOwner,
  DurationTimeUnit,
  EffectImmunityCategory,
  GaugeCapacityResource,
  MarkerStackPolicy,
  ResourceKind,
  SkillType,
  StatKind,
} from "../../catalog/definitions/catalog-enums.js";
import type {
  AttackKey,
  BlindnessGroupKey,
  EffectActionDefinitionId,
  MarkerId,
  MemoryDefinitionId,
  RuntimeCounterId,
  SkillDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { RuntimeCounterScope } from "../../catalog/definitions/runtime-counter-update-definition.js";
import type { AttackType } from "../../catalog/definitions/attack-definition.js";
import type { BattleId, BattleUnitId } from "../../shared/ids.js";
import type {
  ConfirmedAttackTargets,
  ConfirmedTargetBinding,
} from "../targeting/confirmed-targets.js";
import type { PreviewedTargetSelection } from "../targeting/target-preview.js";
import type {
  ConditionDefinition,
  ConditionKind,
} from "../../catalog/definitions/condition-definition.js";
import type { EffectActionKind } from "../../catalog/definitions/effect-action-definition.js";
import type { FormulaKind } from "../../catalog/definitions/formula-definition.js";
import type {
  EffectStepDefinition,
  RandomBranchMode,
} from "../../catalog/definitions/effect-sequence.js";
import type {
  ContinuousDamageKind,
  StatusKind,
} from "../../catalog/definitions/effect-action-payload.js";

/**
 * `08_ドメインイベント.md`「イベントの分類」。M3〜M5はFACT/TIMINGだけを使い、
 * M6で`ExtraGaugeOverflowDiscarded`等のDIAGNOSTICイベントが加わる。
 * `TriggerDefinition.category`（`catalog/definitions/catalog-enums.ts`の別の
 * `EventCategory`）はDIAGNOSTICを含まない — DIAGNOSTICイベントはPS/Memoryの
 * 発動契機になり得ないため、意図的に別の狭い型として保つ。
 */
export type EventCategory = "FACT" | "TIMING" | "DIAGNOSTIC";

/** `08_ドメインイベント.md`「イベントエンベロープ」の共通フィールド。M3実装では`effectSequenceId`は未使用（EffectSequenceイベント自体がM7範囲）。 */
export interface DomainEventEnvelope {
  readonly schemaVersion: number;
  readonly eventId: DomainEventId;
  readonly sequence: number;
  readonly category: EventCategory;
  readonly battleId: BattleId;
  readonly turnNumber: number;
  readonly cycleNumber: number;
  readonly actionId?: ActionId;
  readonly skillUseId?: SkillUseId;
  /**
   * このイベントが属する攻撃。肩代わり・追撃・サブユニットの追加ヒットは元の攻撃と共有し、
   * 反射・リンクのダメージには付けない（元のダメージのイベントIDからたどる）。
   */
  readonly attackId?: AttackId;
  readonly resolutionScopeId: ResolutionScopeId;
  readonly parentEventId?: DomainEventId;
  readonly rootEventId: DomainEventId;
  readonly sourceUnitId?: BattleUnitId;
  readonly sourceSide?: Side;
  readonly targetUnitIds?: readonly BattleUnitId[];
  /** Battle Observationの状態バージョン（`08_ドメインイベント.md`「状態バージョン」）。状態変更を伴わないイベントではBefore/Afterが一致する。 */
  readonly stateVersionBefore: number;
  readonly stateVersionAfter: number;
  /** このイベントが所有する状態差分。子イベントとして内訳を表すだけの場合は`undefined`（「複合処理と状態差分の所有」）。 */
  readonly stateDelta?: StateDelta;
}

export interface ResourceRecoveryEntry {
  readonly battleUnitId: BattleUnitId;
  readonly apBefore: number;
  readonly apAfter: number;
  readonly ppBefore: number;
  readonly ppAfter: number;
}

export interface ActionReservationEntry {
  readonly battleUnitId: BattleUnitId;
  readonly reservedActionKind: ReservedActionKind;
  readonly actionSpeed: number;
}

export type EffectiveActionType = "AS" | "EX" | "WAIT" | "CHARGE_RELEASE";

/**
 * `06_戦闘状態遷移.md`「戦闘不能者の除去」/「R-ORD-01適格性の喪失」。`INELIGIBLE`
 * （Issue #180）: キュー生成後、実行前に先行ユニットの行動
 * （気絶付与によるチャージキャンセル、凍結付与によるチャージ阻害など）で
 * R-ORD-01の全条件を失った予約を除去する。
 */
export type ActionReservationRemovalReason = "DEFEATED" | "INELIGIBLE";

/** 対象を確定した効果列の持ち主。メモリーは所有スキルを持たない（R-MEM-04）。 */
export type TargetSelectionOwner =
  | { readonly skillDefinitionId: SkillDefinitionId }
  | { readonly memoryDefinitionId: MemoryDefinitionId; readonly triggeredEffectIndex: number };

export interface ActionOrderEntry {
  readonly battleUnitId: BattleUnitId;
  readonly actionSpeed: number;
}

/**
 * 対象1体への`REMOVE_MARKER` 1回の集計。`stackDelta`は開始前と完了後の実測差で、途中の別PSの
 * 増減も含む。この操作自身が減らした数は`removedStackCount`だけが表すため、減少への反応は
 * `removedStackCount > 0`で判定する。
 */
export type MarkerRemovalSummary = {
  readonly markerId: MarkerId;
  readonly totalStackBefore: number;
  readonly totalStackAfter: number;
  readonly stackDelta: number;
  readonly removedStackCount: number;
};

type EffectActionCompletedCommon = {
  readonly effectActionDefinitionId: EffectActionDefinitionId;
  readonly targetUnitIds: readonly BattleUnitId[];
  readonly resultKind: EffectActionResultKind;
};

/** 集計は`REMOVE_MARKER`だけが、適用を見送ったときも必ず持つ。 */
export type EffectActionCompletedPayload =
  | (EffectActionCompletedCommon &
      MarkerRemovalSummary & { readonly effectActionKind: "REMOVE_MARKER" })
  | (EffectActionCompletedCommon & {
      readonly effectActionKind: Exclude<EffectActionKind, "REMOVE_MARKER">;
    } & { readonly [Field in keyof MarkerRemovalSummary]?: never });

/** 付与した・防いだ効果の種類。`continuousDamageKind`は継続ダメージだけが、必ず持つ。 */
export type GrantedEffectKindPayload =
  | {
      readonly effectKind: "APPLY_CONTINUOUS_DAMAGE";
      readonly continuousDamageKind: ContinuousDamageKind;
    }
  | {
      readonly effectKind: Exclude<EffectActionKind, "APPLY_CONTINUOUS_DAMAGE">;
      readonly continuousDamageKind?: never;
    };

/** eventTypeごとのpayload定義。`08_ドメインイベント.md`の各イベント表「主なpayload」に対応する。 */
export interface BattleDomainEventPayloadMap {
  readonly BattleStarted: {
    readonly turnLimit: number;
    readonly allySlotCount: number;
    readonly enemySlotCount: number;
  };
  readonly TurnStarted: { readonly turnNumber: number };
  readonly ResourcesRecovered: { readonly units: readonly ResourceRecoveryEntry[] };
  readonly ActionQueueCreated: {
    readonly cycleNumber: number;
    readonly reservations: readonly ActionReservationEntry[];
  };
  readonly ActionReservationRemoved: {
    readonly battleUnitId: BattleUnitId;
    readonly reason: ActionReservationRemovalReason;
  };
  /** R-ORD-04: 未行動者だけを新しい行動速度順に並べ直す。予約種別(AS/EX)は変更しない。 */
  readonly ActionQueueReordered: {
    readonly before: readonly ActionOrderEntry[];
    readonly after: readonly ActionOrderEntry[];
  };
  readonly ActionStarted: {
    readonly actorUnitId: BattleUnitId;
    readonly reservedActionType: ReservedActionKind;
    readonly effectiveActionType: EffectiveActionType;
    readonly apBefore: number;
    readonly apAfter: number;
    readonly exBefore: number;
    readonly exAfter: number;
    readonly waitReason?: string;
  };
  readonly ActionWaited: {
    readonly actorUnitId: BattleUnitId;
    readonly waitReason: string;
    readonly consumedResource: ResourceKind;
    readonly consumedAmount: number;
  };
  /** 本確定のたびに、新しく確定した分だけを記録する。遅れて評価する束縛は初回参照の直前に加える。 */
  readonly TargetsSelected:
    | {
        readonly skillDefinitionId: SkillDefinitionId;
        readonly bindings: readonly ConfirmedTargetBinding[];
        readonly attacks: readonly ConfirmedAttackTargets[];
      }
    | {
        readonly memoryDefinitionId: MemoryDefinitionId;
        readonly triggeredEffectIndex: number;
        readonly bindings: readonly ConfirmedTargetBinding[];
        readonly attacks: readonly ConfirmedAttackTargets[];
      };
  readonly SkillUseStarting: {
    readonly skillDefinitionId: SkillDefinitionId;
    /**
     * Issue #144 follow-up: `EVENT_PAYLOAD field: "skillType"`を`SkillUseStarting`
     * eventType（`TRIGGER_POSITION_RELATION`対象のSKL_SUIRAN_CHAOS_PS3等）へ
     * 条件付けるproduction Catalog行が、`SkillUseCompleted`（Issue #143）と
     * 同じ理由でこのフィールドを必要とする。
     */
    readonly skillType: SkillType;
    /**
     * R-ATM-02: このスキルが攻撃を含むか（`containsAttack`）。「アクティブスキルで
     * 攻撃する前」のPSを、攻撃を含まないAS（自己バフ・回復だけ等）で発動させない
     * ための`EVENT_PAYLOAD`条件が参照する。
     */
    readonly isAttack: boolean;
    readonly actorUnitId: BattleUnitId;
    /** 予備選出で全員と順序が分かった対象だけを持つ。残りは`targetSelections`が表す。 */
    readonly targetUnitIds: readonly BattleUnitId[];
    readonly targetSelections: readonly PreviewedTargetSelection[];
    readonly costResource: ResourceKind;
    readonly costAmount: number;
  };
  readonly SkillUseStarted: {
    readonly skillDefinitionId: SkillDefinitionId;
    readonly costResource: ResourceKind;
    readonly costAmount: number;
  };
  readonly SkillUseCompleted: {
    readonly skillDefinitionId: SkillDefinitionId;
    /**
     * Issue #143: `RUNTIME_COUNTER_MODULO`対象skillが「AS/EX/PSをN回使用する
     * たびに発動」を`EVENT_PAYLOAD`で判定できるよう追加した。
     */
    readonly skillType: SkillType;
    /**
     * R-ATM-02: `SkillUseStarting.isAttack`と同じ値。「アクティブスキルで攻撃した後」の
     * PSを、攻撃を含まないASの完了で発動させないための`EVENT_PAYLOAD`条件が参照する。
     */
    readonly isAttack: boolean;
    readonly resolvedStepCount: number;
    readonly targetUnitIds: readonly BattleUnitId[];
  };
  /** R-SKL-01/06/07 #1〜#2: stepのcondition評価前（`08_ドメインイベント.md`「EffectStepStarting」）。`RANDOM_BRANCH`/`REPEAT`は自身のconditionを持たないため`conditionKind`は常に"TRUE"。 */
  readonly EffectStepStarting: {
    readonly stepIndex: number;
    readonly stepKind: EffectStepDefinition["kind"];
    readonly conditionKind: ConditionKind;
  };
  /** R-SKL-06 #2: conditionがfalseと評価され、step全体をスキップした時。 */
  readonly EffectStepSkipped: {
    readonly stepIndex: number;
    readonly conditionKind: ConditionKind;
    readonly result: false;
  };
  /** R-SKL-06: stepの解決完了後（`08_ドメインイベント.md`「EffectStepCompleted」）。使用者戦闘不能で中断したstepでは発行しない。 */
  readonly EffectStepCompleted: {
    readonly stepIndex: number;
    readonly resolvedActionCount: number;
  };
  /**
   * R-SKL-07（RES-003、Issue #173/#217）: `RANDOM_BRANCH`の分岐決定後
   * （`08_ドメインイベント.md`「RandomBranchSelected」）。`FACT`イベントとして
   * PS/Memory即時連鎖の契機になり得る。`WEIGHTED_ONE`は必ず1件、
   * `INDEPENDENT`は成立したbranchごとに1件ずつ発行する。
   */
  readonly RandomBranchSelected: {
    readonly stepIndex: number;
    readonly mode: RandomBranchMode;
    readonly branchIndex: number;
    readonly label?: string;
  };
  /** R-SKL-06 #4: 対象へEffectAction適用前（`08_ドメインイベント.md`「EffectActionStarting」）。PS/Memory連鎖による対象生存の再検証はこの直前に行う。 */
  readonly EffectActionStarting: {
    readonly effectActionDefinitionId: EffectActionDefinitionId;
    readonly kind: EffectActionKind;
    readonly targetUnitIds: readonly BattleUnitId[];
  };
  /** R-SKL-06 #5: EffectAction適用完了後（`08_ドメインイベント.md`「EffectActionCompleted」）。`lastResultReference`(R-SKL-08 直前結果)はM7スコープのため未対応。 */
  readonly EffectActionCompleted: EffectActionCompletedPayload;
  /**
   * `08_ドメインイベント.md`「UnitBeingAttacked payload」／R-ATM-03（攻撃前観測）:
   * 対象束縛の解決後・効果処理フェーズの開始前に、DAMAGEの対象として解決された
   * 各ユニットへ1回ずつ発行する（`TIMING`）。ヒット単位では発行しないため、
   * ヒット番号・EffectAction・命中・会心・ダメージ量は持たない（観測時点では
   * どれも未確定であり、ヒット結果に依存する条件はFACTイベント側で表現する）。
   * R-EFF-07の`NEXT_INCOMING_ATTACK`消費は各ヒットの命中判定前のまま変わらない
   * （観測イベントの移動は消費タイミングを変えない、R-DMG-05 #1）。
   */
  readonly UnitBeingAttacked: {
    readonly skillDefinitionId: SkillDefinitionId;
    readonly targetUnitId: BattleUnitId;
    /**
     * この攻撃を発生させたスキルの種別。production Catalogは「自身がアクティブ
     * スキルで攻撃される直前」を`EVENT_PAYLOAD field: "skillType"`で表現するため
     * （`SKL_CHIZURU_DOMESTIC_PS2`等）、この欄が無いと当該triggerが一度も候補化
     * されない（`DamageApplied`／`SkillUseStarting`の同じ欠落と同じ理由）。
     * スキル種別へ帰属しない経路では省略する。
     */
    readonly skillType?: SkillType;
    /**
     * R-ATM-03 #7: この対象へ向き得る全DAMAGE定義の`damageType`と、前段フェーズ
     * までに捕捉済みの追撃ライダー（R-FUP-01）が追加するダメージ型の集合。
     * `EVENT_PAYLOAD field: "damageType"`を参照するtrigger条件は、この集合の
     * いずれかの要素で比較が成立すれば真になる（`14_Catalog定義スキーマ.md`
     * 「EVENT_PAYLOAD」の別名規約）。
     */
    readonly damageTypes: readonly DamageType[];
  };
  /**
   * 開始した攻撃1回につき、攻撃の完了・中断時に元の攻撃ターゲット1体へ1回だけ発行する。
   * 回避・肩代わり・MISSでも対象を変えず、範囲の巻き込みや複数体の2体目以降には発行しない。
   * 命中・被害の結果は持たず、同じ`attackId`のイベントから参照する。
   */
  readonly UnitAttacked: {
    readonly skillDefinitionId: SkillDefinitionId;
    readonly targetUnitId: BattleUnitId;
    /** スキル種別へ帰属しない経路では省略する。 */
    readonly skillType?: SkillType;
    readonly attackId: AttackId;
    readonly attackType: AttackType;
  };
  readonly HitConfirmed: {
    readonly skillDefinitionId: SkillDefinitionId;
    readonly effectActionDefinitionId: EffectActionDefinitionId;
    readonly hitIndex: number;
    readonly targetUnitId: BattleUnitId;
  };
  /**
   * `08_ドメインイベント.md`「命中・会心イベント」「EvasionActivated」: R-HIT-02の
   * 特別な回避効果が成功した後（`UnitBeingAttacked`と`HitConfirmed`の間、hit
   * 判定に相当する位置）に発行する。MISSと同じくこのヒットには`HitConfirmed`
   * 以降のイベントを発行しない。
   */
  readonly EvasionActivated: {
    readonly effectActionDefinitionId: EffectActionDefinitionId;
    readonly effectInstanceId: EffectInstanceId;
    readonly hitIndex: number;
    readonly targetUnitId: BattleUnitId;
  };
  /**
   * `08_ドメインイベント.md`「命中・会心イベント」「BlindnessCheckResolved」:
   * R-HIT-03の、効果1つに対する暗闇1件ごとの判定結果。`effectActionDefinitionId`・
   * `effectInstanceId`は原因の暗闇、`checkedEffectActionDefinitionId`は判定された効果を指す。
   */
  readonly BlindnessCheckResolved: {
    readonly effectActionDefinitionId: EffectActionDefinitionId;
    readonly effectInstanceId: EffectInstanceId;
    readonly probability: number;
    readonly missed: boolean;
    readonly checkedEffectActionDefinitionId: EffectActionDefinitionId;
    /** `skillUseId`内で暗闇を判定した効果の番号。判定結果とMISSの記録を結び付ける。 */
    readonly blindnessCheckGroupIndex: number;
    readonly attackId?: AttackId;
    readonly attackKey?: AttackKey;
    /** 判定結果を共有する組。共有を明示した参照の判定だけが持つ。 */
    readonly blindnessGroupKey?: BlindnessGroupKey;
  };
  /**
   * R-HIT-03: 暗闇で効果1つがMISSした事実。効果の対象すべてに対して1回だけ記録し、対象IDは
   * 持たない。判定を共有する組（`blindnessGroupKey`）では、個別の`effectActionDefinitionId`の
   * 代わりに組そのものが効果を識別し、`checkedEffectActionDefinitionId`は判定を始めた参照を
   * 調査用に残す。
   */
  readonly EffectMissed: {
    readonly skillDefinitionId: SkillDefinitionId;
    readonly skillType?: SkillType;
    readonly effectActionDefinitionId?: EffectActionDefinitionId;
    readonly checkedEffectActionDefinitionId?: EffectActionDefinitionId;
    readonly missedByEffectInstanceIds: readonly EffectInstanceId[];
    /** `skillUseId`内で暗闇を判定した効果の番号。判定結果とMISSの記録を結び付ける。 */
    readonly blindnessCheckGroupIndex: number;
    readonly attackId?: AttackId;
    readonly attackKey?: AttackKey;
    /** 判定結果を共有する組。共有を明示した参照の判定だけが持つ。 */
    readonly blindnessGroupKey?: BlindnessGroupKey;
  };
  readonly CriticalCheckResolved: {
    readonly mode: CriticalMode;
    /** 元会心率（クランプ前）。 */
    readonly baseCriticalRate: number;
    /** 実効会心率（R-CRT-01: `min(100%, max(0%, 元会心率))`）。 */
    readonly effectiveCriticalRate: number;
    readonly result: boolean;
  };
  /**
   * `08_ドメインイベント.md`「ダメージイベント」「DamageWillBeApplied」（R-DMG-05 #4、
   * DMG-001／Issue #195）: 命中・会心が確定した後、ダメージ計算より前に、ヒットごとに
   * 発行する`TIMING`イベント。まだ何も適用していないため`stateDelta`を持たない。
   *
   * 同表の「主なpayload」は「発生源、対象、会心、貫通、補正」であり、発生源・対象は
   * イベント封筒の`sourceUnitId`/`targetUnitIds`が、会心（このヒットの確定した会心
   * 結果と倍率）と貫通（`piercing`の3割合）はこのpayloadが持つ。「補正」＝R-DMG-04の
   * 集計済みDamageModifier倍率は`DMG-002`（Issue #192）が
   * `outgoingDamageMultiplier`/`incomingDamageMultiplier`として追加した。ただし
   * これは**このイベントの発行時点のsnapshot**であり、下の「TIMINGイベント後の再検証」
   * のとおり連鎖が軽減効果を付け外しし得るため、確定値は`DamageCalculated`側が持つ。
   *
   * `08_ドメインイベント.md`「TIMINGイベント後の再検証」: このイベントに反応した
   * PS/Memoryは対象を戦闘不能にしたり、ダメージ無効・軽減効果を付与したりし得る。
   * `applyDamageActionSteps`は連鎖の解決後に発生源・対象の生存を再検証し、ダメージ
   * 計算の入力（`combatStats`・`AppliedEffect`）も連鎖後の最新状態から取り直す。
   */
  readonly DamageWillBeApplied: {
    readonly skillDefinitionId: SkillDefinitionId;
    readonly effectActionDefinitionId: EffectActionDefinitionId;
    readonly hitIndex: number;
    readonly targetUnitId: BattleUnitId;
    readonly damageType: DamageType;
    /** R-CRT-*: このヒットで確定した会心結果（`CriticalCheckResolved.result`と同じ）。 */
    readonly isCritical: boolean;
    readonly criticalMultiplier: number;
    /** R-DMG-03の貫通3割合（EffectAction定義の`payload.piercing`）。 */
    readonly defenseIgnoreRate: number;
    readonly shieldIgnoreRate: number;
    readonly damageReductionIgnoreRate: number;
    /**
     * R-DMG-04（DMG-002、Issue #192）: このイベント発行時点で集計した与/被
     * ダメージ倍率のsnapshot。このイベントを契機とする連鎖が補正を付け外しし得る
     * ため、実際に計算へ使う確定値は`DamageCalculated`が持つ。
     */
    readonly outgoingDamageMultiplier: number;
    readonly incomingDamageMultiplier: number;
    /** R-DMG-09: 同じ時点で集計したガード倍率のsnapshot（ガードが無ければ`1`）。 */
    readonly guardMultiplier: number;
  };
  readonly DamageCalculated: {
    readonly skillDefinitionId: SkillDefinitionId;
    readonly effectActionDefinitionId: EffectActionDefinitionId;
    readonly hitIndex: number;
    readonly targetUnitId: BattleUnitId;
    readonly attackerAttack: number;
    readonly defenderDefense: number;
    /** R-DMG-01の実効防御力（`defenderDefense * (1 - defenseIgnoreRate)`）。 */
    readonly effectiveDefense: number;
    /** R-DMG-03の貫通3割合（DMG-002／Issue #192が3つとも揃えた）。 */
    readonly defenseIgnoreRate: number;
    readonly shieldIgnoreRate: number;
    readonly damageReductionIgnoreRate: number;
    /**
     * R-DMG-01の基礎ダメージ（DMG-012）。全倍率が掛かる元の値であり、
     * `max(0, 攻撃力 - 実効防御力)`とFormula直値（`CURRENT_HP_RATIO`等）のどちらで
     * 求まったのかを`skillPowerFormulaKind`と併せて表す。R-CFS-02の低攻撃力差し替えは
     * `attackerAttack <= effectiveDefense`かつ`baseDamage > 0`として現れるため、
     * 専用のフラグは持たない。
     *
     * 追加ダメージ（R-DMG-10）では特殊減衰後の基本ダメージで、0以下もそのまま載る。
     */
    readonly baseDamage?: number;
    readonly skillPower: number;
    /**
     * `skillPowerFormula.kind`（DMG-012）。非`SKILL_POWER`のFormulaでは`skillPower`が
     * 常に`1`になるため、この欄が無いと「`SKILL_POWER`で威力1」と区別できない。
     */
    readonly skillPowerFormulaKind: FormulaKind;
    /**
     * R-DMG-08: スキル威力へ掛けた攻撃側の`APPLY_SKILL_POWER_MOD`の倍率。`skillPower`は
     * Catalogの威力のまま残すため、補正後の威力は両者の積である。`SKILL_POWER`以外の
     * Formulaでは常に1。
     */
    readonly skillPowerMultiplier: number;
    /**
     * R-DMG-08: スキル威力へ足した攻撃側の`APPLY_SKILL_POWER_BONUS`の合計（内訳表示用）。
     * `SKILL_POWER`以外のFormulaでは常に0。
     */
    readonly skillPowerBonus: number;
    /**
     * R-DMG-08 #10: 威力と全加算値を10進で合計し0下限を適用した直後、`skillPowerMultiplier`を
     * 掛ける前の威力。恒等式はこの値を使う。加算が無ければ`max(0, skillPower)`。
     */
    readonly skillPowerAfterBonus: number;
    readonly attributeMultiplier: number;
    /**
     * R-ATR-01／R-ATR-02の内訳（DMG-012）。`attributeMultiplier === 1`は「有利でない」と
     * 「有利だが属性相性ボーナスが0」の2通りあり、`isFavorableAttribute`だけが
     * 両者を分ける。`attackerAffinityBonus`は攻撃側の戦闘中`affinityBonus`
     * （既定値25%＝Q-CAT-05を含む、R-ATR-02）そのものである。
     */
    readonly attackerAttribute?: Attribute;
    readonly defenderAttribute?: Attribute;
    readonly isFavorableAttribute?: boolean;
    /**
     * R-ATR-03（DMG-012）: メイン属性が有利でなく、攻撃側のサブ属性（サブ属性付き
     * ユニットのみ）が代わりに有利判定になった場合だけ`true`。`isFavorableAttribute`
     * と同時に`true`にはならない。
     */
    readonly isSubAttributeFavorable?: boolean;
    /**
     * R-ATR-02: 有利属性の倍率が乗らない攻撃（R-CRT-04の「HP×N%分のダメージ」型）だけ`true`。
     * 無いと、有利属性なのに`attributeMultiplier`が1である理由をログから読めない。
     */
    readonly attributeAffinityExcluded?: true;
    readonly attackerAffinityBonus?: number;
    /**
     * R-ATR-03: 攻撃側のサブ属性と、それが有利なときに使うサブ属性相性ボーナス。サブ属性を
     * 持つ攻撃側だけが、有利・不利によらず2つとも持つ。
     */
    readonly attackerSubAttribute?: Attribute;
    readonly attackerSubAffinityBonus?: number;
    readonly criticalMultiplier: number;
    /**
     * R-DMG-01の与ダメージ倍率・被ダメージ倍率（R-DMG-04の集計結果、
     * DMG-002／Issue #192）。被ダメージ側は`damageReductionIgnoreRate`
     * （R-DMG-03）を負の補正へ適用した後の値であり、ガード（R-DMG-09）を含まない。
     */
    readonly outgoingDamageMultiplier: number;
    readonly incomingDamageMultiplier: number;
    /** R-DMG-01のAction内追加ダメージ倍率。 */
    readonly actionDamageMultiplier: number;
    /**
     * R-CFS-02（DMG-009、Issue #193）の混乱倍率（`1 - damageReductionRate`）。
     * 混乱を保持しない攻撃、およびAS以外の攻撃では常に`1`。与ダメージ倍率とは
     * 別枠で公開するのは、`APPLY_DAMAGE_MOD`由来ではない減少を与ダメージ補正の
     * snapshotに紛れ込ませないためである。
     */
    readonly confusionDamageMultiplier: number;
    /**
     * R-DMG-01の計算ダメージ（DMG-012）。上の倍率群だけを`baseDamage`へ掛けた積であり、
     * 次の`preTruncationDamage`とは別の値である。この欄が無いと、記録済みの倍率を
     * 掛け合わせても記録済みの`preTruncationDamage`に届かず、ログを電卓で追えない。
     */
    readonly rawPreTruncationDamage: number;
    /**
     * 最終切り捨て・最低1ダメージ（R-DMG-02）を適用する前の値。`rawPreTruncationDamage`
     * へ凍結解除増幅（R-STS-03）・肩代わり軽減（R-INT-02第2項）・ガード（R-DMG-09）を
     * 適用した後の値であり、その3段はそれぞれ次の欄が表す。
     */
    readonly preTruncationDamage: number;
    /** R-STS-03の凍結解除増幅（`1 + damageAmplificationOnBreak`）。凍結していなければ`1`。 */
    readonly freezeMultiplier: number;
    /**
     * R-INT-02第2項の肩代わり軽減率。肩代わりが成立していなければ0。同じ値を
     * `DamageRedirected`（`reason: COVER`）も持つが、このイベント単体で
     * `preTruncationDamage`を再現できることを優先して重複して持つ。
     */
    readonly guardRate: number;
    /**
     * R-DMG-09の自身へのガード倍率（有効なガードごとの`1 + 値`の積）。ガードが無ければ`1`。
     * 被ダメージ軽減無視（R-DMG-03）は掛からない。記録用に`number`へ丸めた値であり、
     * 計算に使った正確な倍率は`guardMultiplierDecimal`が持つ。
     */
    readonly guardMultiplier: number;
    /**
     * R-DMG-09: 計算に使ったガード倍率を桁を落とさず書いた10進の文字列（ガードが無ければ`"1"`）。
     * `number`へ丸めると整数境界で再現がずれる（`-0.2`と`-1e-17`の積`0.799999999999999992`は
     * `0.8`に丸められ、基礎ダメージ10000の結果7999を8000と読んでしまう）ため併せて持つ。
     */
    readonly guardMultiplierDecimal: string;
    /** R-DMG-07の閾値付き被ダメージ軽減の独立倍率。成立が0件なら`1`。 */
    readonly thresholdReductionMultiplier: number;
    /**
     * R-DMG-02 #5の最終ダメージの上限（切り捨て・最低1を適用した整数）。上限を宣言した
     * 攻撃だけが持つ。
     */
    readonly damageCap?: number;
    /** 上限がダメージを実際に下げたか。`damageCap`と同時に持つ。 */
    readonly damageCapApplied?: boolean;
    /**
     * R-DMG-02 #2のダメージ無効が成立したか。成立時は`finalDamage`が1へ上書きされる
     * ため、この欄が無いと最終ダメージが計算過程から導けない。
     */
    readonly damageImmunityNullified: boolean;
    readonly finalDamage: number;
    readonly damageType: DamageType;
  };
  /**
   * `08_ドメインイベント.md`「ダメージイベント」ShieldConsumed（DMG-004、
   * Issue #194、R-SHD-01〜03）: シールド値を減らした直後に、減らしたプール単位で
   * 発行する`FACT`。1ヒットが物理/ENのタイプありプールとタイプなしプールの
   * 両方を消費した場合は2件発行する（R-SHD-02の適用順のまま）。
   *
   * `reason`はこの減少の契機を区別する。
   * - `DAMAGE_ABSORPTION`: R-SHD-02のダメージ吸収。`hitIndex`を持つ
   * - `CONTINUOUS_DAMAGE_ABSORPTION`: R-DOT-02の固定継続ダメージ吸収（DMG-008、
   *   Issue #189）。特定のヒットに属さないため`hitIndex`を持たない。炎上・毒は
   *   そもそもシールドで受けないため（R-SUB-01）この理由では発行されない
   * - `DECAY`: `SHIELD_DECAY_OVER_TIME`（`APPLY_SHIELD.decay`）による行動ごとの
   *   漸減。特定のヒットに属さないため`hitIndex`を持たない
   *
   * `stateDelta`は減少した各`AppliedEffect.shield.remaining`の変化を持つ
   * （プール自体はインスタンス集合からの導出値であり、独立Reducerが復元するのは
   * インスタンス側である）。残量が0になったインスタンスの失効自体は、続く
   * `EffectExpired`（`reason: SHIELD_DEPLETED`）が別途表す。
   */
  readonly ShieldConsumed: {
    readonly effectActionDefinitionId?: EffectActionDefinitionId;
    readonly hitIndex?: number;
    readonly battleUnitId: BattleUnitId;
    readonly reason: ShieldConsumptionReason;
    /** `null`はタイプなしシールドプール。 */
    readonly shieldType: DamageType | null;
    /** プール残量の前後値（シールドの単位）。 */
    readonly before: number;
    readonly after: number;
    /**
     * 受け止めたダメージ量（ダメージの単位）。シールド被ダメージ補正（R-SHD-04）が
     * 無ければ`before - after`と一致する。
     */
    readonly absorbed: number;
    /**
     * R-SHD-04: このプールの減少に掛けた倍率。補正が効いた（倍率が1でない）場合だけ載せる。
     * 載っていなければ倍率1（`before - after === absorbed`）。
     */
    readonly shieldDamageMultiplier?: number;
  };
  /**
   * `08_ドメインイベント.md`「ダメージイベント」SubUnitDamaged（DMG-005、
   * Issue #190、R-SUB-01）: サブユニットの耐久力を減らした直後に、減らした
   * **インスタンス単位**で発行する`FACT`。1ヒットが複数のサブユニットを削った
   * 場合はその数だけ発行する（付与順のまま）。
   *
   * インスタンス単位なのは`ShieldConsumed`（プール単位）との意図的な違いである —
   * シールドはR-SHD-01でプール合計として振る舞うが、サブユニットはR-SUB-01第3項
   * 「内部状態は通常シールドと分ける」と`10_API設計.md`「SubUnitStateResponse」の
   * とおり、消費順と固有効果を持つ個別の状態だからである。
   *
   * `reason`はこの減少の契機を区別する。
   * - `DAMAGE_ABSORPTION`: R-SUB-01のダメージ吸収。`hitIndex`を持つ
   * - `CONTINUOUS_DAMAGE_ABSORPTION`: R-DOT-02の固定継続ダメージ吸収。特定の
   *   ヒットに属さないため`hitIndex`を持たない。炎上・毒はR-SUB-01第2項により
   *   そもそもサブユニットで受けないため、この理由では発行されない
   *
   * `stateDelta`は減った`AppliedEffect.subUnit.durability`の変化を持つ。耐久力が
   * 0になったインスタンスの失効自体は、続く`EffectExpired`
   * （`reason: SUBUNIT_DEPLETED`）が別途表す。
   */
  readonly SubUnitDamaged: {
    readonly effectActionDefinitionId?: EffectActionDefinitionId;
    readonly hitIndex?: number;
    readonly battleUnitId: BattleUnitId;
    readonly effectInstanceId: EffectInstanceId;
    /** このサブユニットを付与した`APPLY_SUBUNIT`の定義ID（`10_API設計.md`の`subUnitDefinitionId`）。 */
    readonly subUnitDefinitionId: EffectActionDefinitionId;
    readonly reason: SubUnitDamageReason;
    readonly before: number;
    readonly after: number;
    readonly absorbed: number;
  };
  /**
   * `08_ドメインイベント.md`「HitPointReduced」: HPを減らした後に発行する
   * `FACT`（RES-005、Issue #172）。R-DMG-05の並び上は`DamageCalculated`と
   * `DamageApplied`の間 — シールド吸収（`ShieldConsumed`、DMG-004／Issue #194）と
   * サブユニット吸収（`SubUnitDamaged`、DMG-005／Issue #190）を経てHPが確定した
   * 直後を表す。HP変化の
   * StateDeltaはこのイベントが持つ（`DamageApplied`はもう持たない — 同じdeltaを
   * 両方のイベントへ付けると独立Reducer復元が二重適用でエラーになるため）。
   */
  readonly HitPointReduced: {
    readonly effectActionDefinitionId: EffectActionDefinitionId;
    readonly hitIndex: number;
    readonly targetUnitId: BattleUnitId;
    readonly hitPointDamage: number;
    readonly hpBefore: number;
    readonly hpAfter: number;
  };
  readonly DamageApplied: {
    readonly effectActionDefinitionId: EffectActionDefinitionId;
    readonly hitIndex: number;
    readonly targetUnitId: BattleUnitId;
    /**
     * このダメージを発生させたスキルの種別。production Catalogは「自身がアクティブ
     * スキルで攻撃された後」を`EVENT_PAYLOAD field: "skillType"`で表現するため
     * （`SKL_AOI_GUARDIAN_PS2`等）、この欄が無いと当該triggerが一度も候補化されない
     * （`SkillUseStarting`で同じ欠落を修正したのと同じ理由、Issue #144 follow-up）。
     * 継続ダメージ・リンク・反射のようにスキル種別へ帰属しない経路では省略する。
     */
    readonly skillType?: SkillType;
    readonly calculatedDamage: number;
    /**
     * R-DMG-03／R-SHD-02 #1（Q-SRV-01）: HPへ通った量のうち、`shieldIgnoreRate`が
     * なければシールド・サブユニットが受け止めていた量。`hitPointDamage`の内訳であり、
     * 独立した適用先ではない（`damage-absorption.ts`）。
     */
    readonly hpDirectDamage: number;
    /** DMG-004（R-SHD-02 #2）: ダメージタイプに対応するタイプありシールドの吸収量。 */
    readonly typedShieldAbsorbed: number;
    /** DMG-004（R-SHD-02 #3）: タイプなしシールドの吸収量。 */
    readonly untypedShieldAbsorbed: number;
    /** DMG-005（Issue #190、R-SHD-02 #4／R-SUB-01）: サブユニットの吸収量。 */
    readonly subUnitAbsorbed: number;
    /**
     * DMG-004（R-SHD-03第2項）: HPを0未満にしないために破棄した超過分。
     * `08_ドメインイベント.md`の不変条件#6は
     * `typedShieldAbsorbed + untypedShieldAbsorbed + subUnitAbsorbed + hitPointDamage
     * + discardedDamage === calculatedDamage`として成立する（HPクランプで消えた分を
     * この項が説明する）。
     */
    readonly discardedDamage: number;
    readonly hitPointDamage: number;
    readonly hpBefore: number;
    readonly hpAfter: number;
    readonly defeated: boolean;
    /**
     * R-INT-03第3項「反射ダメージは`isReflectedDamage=true`を持つ」（DMG-006、
     * Issue #188）。反射で生じたダメージの適用だけが`true`を持ち、通常のヒットでは
     * 省略する。反射ダメージは命中判定・会心判定・防御介入をどれも通らないため、
     * `DamageCalculated`／`DamageWillBeApplied`も伴わない（`hitIndex`は常に0）。
     */
    readonly isReflectedDamage?: true;
    /**
     * R-LNK-03第1項「リンクダメージに`isLinkedDamage=true`を付ける」（DMG-007、
     * Issue #187）。リンクで生じたダメージの適用だけが`true`を持ち、通常のヒットでは
     * 省略する（`isReflectedDamage`と同じ規約）。リンクダメージは命中判定・会心判定・
     * 防御介入をどれも通らないため`DamageWillBeApplied`/`DamageCalculated`も伴わず、
     * `hitIndex`は常に0である。第2項「`isLinkedDamage=true`のダメージから新たな
     * リンクを発生させない」は、この適用が介入解決を通らないことで満たす。
     */
    readonly isLinkedDamage?: true;
  };
  /**
   * `08_ドメインイベント.md`「ダメージイベント」DamageRedirected（DMG-006、
   * Issue #188、R-INT-01 #1/#2・R-INT-02）: 引き寄せ（挑発）または肩代わりが成立し、
   * このヒットの防御側が変わった直後に発行する`FACT`。`DamageWillBeApplied`の後、
   * `DamageCalculated`より前（R-INT-01「`DamageWillBeApplied`後、ダメージ確定前に
   * 防御介入系状態を…評価する」）。
   *
   * `reason`は成立した介入を区別する。
   * - `TARGET_REDIRECT`: R-INT-01 #1。以後の命中済みヒットは`newTargetUnitId`へ向かう
   * - `COVER`: R-INT-01 #2／R-INT-02。`damageShareRate`（実装済みは1＝防御側そのものを
   *   差し替える）と`guardRate`（肩代わり時の軽減率）を併せて運ぶ。肩代わり者が
   *   引き寄せ後の対象自身の場合は`originalTargetUnitId === newTargetUnitId`になり、
   *   このイベントは`guardRate`の適用だけを表す
   *
   * 状態を変えないため`stateDelta`を持たない（実際のHP・シールド変化は差し替え後の
   * 防御側に対する`ShieldConsumed`/`HitPointReduced`が表す）。
   */
  readonly DamageRedirected: {
    readonly effectActionDefinitionId: EffectActionDefinitionId;
    readonly hitIndex: number;
    readonly reason: DamageRedirectReason;
    readonly originalTargetUnitId: BattleUnitId;
    readonly newTargetUnitId: BattleUnitId;
    /** 介入を成立させた`AppliedEffect`（保持者は攻撃側）。 */
    readonly effectInstanceId: EffectInstanceId;
    readonly causeEffectActionDefinitionId: EffectActionDefinitionId;
    /** `reason: COVER`だけが持つR-INT-02の2率。 */
    readonly damageShareRate?: number;
    readonly guardRate?: number;
    /**
     * R-INT-02（攻撃しない分岐）: ヒットではなく効果1件の付与先を引き寄せで変えた。
     * `effectActionDefinitionId`は移った効果、`hitIndex`は常に0（ヒットを持たない）。
     * `reason`は常に`TARGET_REDIRECT`で、向け直した適用の直前に1件ずつ発行する。
     */
    readonly isEffectRedirect?: true;
  };
  /**
   * `08_ドメインイベント.md`「ダメージイベント」ReflectedDamageGenerated（DMG-006、
   * Issue #188、R-INT-01 #4・R-INT-03）: 反射ダメージを生成した時に発行する`FACT`。
   * R-INT-03第1項「反射は元ダメージの確定後、元ダメージの適用結果を巻き戻さずに
   * 発生する」のとおり、元ダメージの`DamageApplied`（`sourceDamageEventId`）の後に
   * 発行し、続けて反射先への適用（`HitPointReduced`→`DamageApplied`）が起きる。
   *
   * このイベント自身は量の確定だけを表すため`stateDelta`を持たない。
   */
  readonly ReflectedDamageGenerated: {
    /** 反射の契機になった元ダメージの`DamageApplied`。 */
    readonly sourceDamageEventId: DomainEventId;
    readonly effectInstanceId: EffectInstanceId;
    readonly effectActionDefinitionId: EffectActionDefinitionId;
    /** 反射元（元ダメージを受けた側＝反射効果の保持者）。 */
    readonly reflectedByUnitId: BattleUnitId;
    /** 反射先（`reflectTo: TRIGGER_SOURCE`＝元ダメージの攻撃者）。 */
    readonly reflectToUnitId: BattleUnitId;
    /** 元ダメージ量（`DamageApplied.calculatedDamage`）。 */
    readonly sourceDamage: number;
    /** Formula評価結果（切り捨て・最低1ダメージの適用前）。 */
    readonly formulaResult: number;
    /** R-DMG-02の切り捨て・最低1ダメージを適用した反射ダメージ量。 */
    readonly reflectedDamage: number;
    readonly damageType: DamageType;
  };
  /**
   * `08_ドメインイベント.md`「ダメージイベント」LinkedDamageGenerated（DMG-007、
   * Issue #187、R-INT-01 #3・R-LNK-01〜03）: リンク先ダメージを生成した時に発行する
   * `FACT`。R-LNK-01「対象へ算出された最終ダメージをリンク元の量とする。シールド・
   * HPへの振り分け前の量を使用する」のとおり、元ダメージの`DamageApplied`
   * （`sourceDamageEventId`）の後に、その`calculatedDamage`を基準として発行し、
   * 続けてリンク先への適用（`ShieldConsumed`→`HitPointReduced`→`DamageApplied`）が
   * 起きる。R-INT-01の評価順どおり反射（`ReflectedDamageGenerated`）より前である。
   *
   * このイベント自身は量の確定だけを表すため`stateDelta`を持たない。
   */
  readonly LinkedDamageGenerated: {
    /** リンクの契機になった元ダメージの`DamageApplied`。 */
    readonly sourceDamageEventId: DomainEventId;
    readonly effectInstanceId: EffectInstanceId;
    readonly effectActionDefinitionId: EffectActionDefinitionId;
    /** リンク元（元ダメージを受けた側＝リンク効果の保持者）。 */
    readonly linkedFromUnitId: BattleUnitId;
    /** リンク先（`linkTo`を付与時点で解決した`AppliedEffect.damageLink.linkToUnitId`）。 */
    readonly linkToUnitId: BattleUnitId;
    /** R-LNK-01: リンク元の量＝元ダメージの`calculatedDamage`（シールド・HPへの振り分け前）。 */
    readonly sourceDamage: number;
    /** R-LNK-02: この1リンクが発生させる割合（`AppliedEffect.damageLink.linkRate`）。 */
    readonly linkRate: number;
    /** R-DMG-02の切り捨て・最低1ダメージを適用したリンクダメージ量。 */
    readonly linkedDamage: number;
    /** R-LNK-01第3項: 元ダメージから引き継いだ物理／ENタイプ。 */
    readonly damageType: DamageType;
    /**
     * R-LNK-01第3項／R-LNK-02第5項: 元ダメージから引き継いだシールド適用可否。
     * `false`ならリンク先でもシールド・サブユニットで受けずHPへ直接向かう。
     */
    readonly shieldApplicable: boolean;
  };
  /**
   * `08_ドメインイベント.md`「ダメージイベント」DamageConvertedToHeal（DMG-009、
   * Issue #193、R-DTH-01）: 幻惑（`APPLY_STATUS`の`DAMAGE_TO_HEAL`）を保持する
   * 攻撃側のヒットが、ダメージの適用（R-DMG-05 #7）の代わりに回復を適用した時に
   * 発行する`FACT`。`DamageApplied`とは排他であり、`DamageCalculated`を親に持つ。
   *
   * HP変化の`StateDelta`はこのイベントが持つ（`HealApplied`・`HitPointReduced`と
   * 同じ規約 — 1つのHP変化を2つのイベントへ付けると独立Reducer復元が二重適用する）。
   */
  readonly DamageConvertedToHeal: {
    readonly effectActionDefinitionId: EffectActionDefinitionId;
    readonly hitIndex: number;
    /** 回復を受けた側（本来この攻撃のダメージを受けるはずだった防御側）。 */
    readonly targetUnitId: BattleUnitId;
    /** 変換元となった`DamageCalculated.finalDamage`。 */
    readonly calculatedDamage: number;
    /** `AppliedEffect.statusDetails.damageToHeal.healRate`。 */
    readonly healRate: number;
    /** `floor(calculatedDamage * healRate)`。最大HP上限を適用する前の量。 */
    readonly healAmount: number;
    /** 実際にHPが増えた量（`healAmount`との差が最大HP超過で破棄された分）。 */
    readonly appliedHeal: number;
    readonly hpBefore: number;
    readonly hpAfter: number;
  };
  /**
   * `08_ドメインイベント.md`「ダメージイベント」LethalDamageSurvived（DMG-006、
   * Issue #188、R-INT-01 #5）: 致死ダメージを致死耐えで耐えた直後に発行する`FACT`。
   * `UnitDefeated`が発行されるはずだった位置（`DamageApplied`の直後）に、それと
   * 排他で発行する。
   *
   * HP自体は`HitPointReduced`が`hpAfter: survivalHp`として既に確定させており、
   * 耐えたことで適用されなかった分は`DamageApplied.discardedDamage`が説明する
   * （不変条件#6の保存則はそのまま成立する）ため、このイベントは`stateDelta`を
   * 持たない。効果自身の消費（R-EFF-07、`consumption.kind: LETHAL_DAMAGE`）は
   * 続く`EffectConsumptionChanged`が、`healAfterSurvival`の回復は続く`HealApplied`が表す。
   */
  readonly LethalDamageSurvived: {
    readonly effectInstanceId: EffectInstanceId;
    readonly effectActionDefinitionId: EffectActionDefinitionId;
    readonly battleUnitId: BattleUnitId;
    /** 耐えなければHPへ適用されていた量。 */
    readonly lethalDamage: number;
    readonly hpBefore: number;
    /** `survivalHp` Formulaを評価しR-NUM-02で整数化した、耐えた直後のHP。 */
    readonly survivalHp: number;
  };
  /**
   * `08_ドメインイベント.md`「HealApplied payload」（M7-005、Issue #184、
   * R-HEAL-01〜03）: HP回復を適用した直後に発行する`FACT`。HP変化のStateDeltaは
   * このイベントが持つ（`HitPointReduced`と同じ規約 — 1つのHP変化を2つの
   * イベントへ付けると独立Reducer復元が二重適用でエラーになる）。
   * `sourceUnitId`はMemory由来の場合`sourceSide`へ置き換わる契約だが、Memory
   * 効果解決（M7-006、Issue #186）自体が未実装のため現時点では常に
   * `BattleUnitId`を持つ。
   */
  readonly HealApplied: {
    readonly effectActionDefinitionId: EffectActionDefinitionId;
    readonly sourceUnitId: BattleUnitId;
    readonly targetUnitId: BattleUnitId;
    /** R-HEAL-01 #1: Formula評価結果（`SKILL_POWER`は回復者の攻撃力×威力、整数化前・Modifier適用前）。 */
    readonly formulaResult: number;
    /**
     * HEAL_DISTRIBUTE（M7-005、Issue #184）: `payload.distribution: "EVEN"`の
     * 場合に総回復量を分配した対象数。分配しない場合は常に1。
     */
    readonly distributionShareCount: number;
    /** R-HEAL-02: `1 + APPLY_HEALING_MODの符号付き割合合計`（0未満は0）。 */
    readonly healingModifierMultiplier: number;
    /** R-HEAL-01 #2/#3: 適用直前に切り捨て整数化し、0未満を0にした回復量。 */
    readonly healAmount: number;
    /**
     * R-HEAL-04（M7-005-HEAL-LINK、Issue #229）: 回復リンクで転送先へ移し替えた
     * 合計量。転送しない場合は0。`StateDelta`は転送後に対象が保持した分だけを表し、
     * 転送分は各`HealingTransferred`の`StateDelta`が運ぶ。
     */
    readonly transferredAmount: number;
    /** R-HEAL-01 #4: 最大HPを超えない範囲で実際に増加したHP量（R-HEAL-04の転送分を除く）。 */
    readonly appliedAmount: number;
    /** R-HEAL-01「overheal: DISCARD」で破棄した最大HP超過分（`healAmount - transferredAmount - appliedAmount`）。 */
    readonly discardedAmount: number;
    readonly hpBefore: number;
    readonly hpAfter: number;
  };
  /**
   * `08_ドメインイベント.md`「HealingTransferred payload」（M7-005-HEAL-LINK、
   * Issue #229、R-HEAL-04）: 回復リンクによって転送先のHPを増加させた直後に発行
   * する`FACT`。転送先のHP変化の`StateDelta`はこのイベントが持つ（`HealApplied`と
   * 同じ規約）。`parentEventId`は転送の原因である`HealApplied`であり、転送によって
   * 生じた回復からさらに転送を発生させないため（R-HEAL-04の再リンク禁止）、この
   * イベントを親とする`HealingTransferred`は存在しない。
   */
  readonly HealingTransferred: {
    /** 転送を成立させた回復リンクの効果インスタンス。 */
    readonly effectInstanceId: EffectInstanceId;
    readonly effectActionDefinitionId: EffectActionDefinitionId;
    /** 転送元（リンク保持者）。 */
    readonly fromUnitId: BattleUnitId;
    readonly toUnitId: BattleUnitId;
    readonly transferRate: number;
    /** `切り捨て(転送前回復量 × 転送率)`を未転送残量で上限をとった後の値。 */
    readonly transferredAmount: number;
    /** 転送先で最大HPを超えない範囲で実際に増加したHP量。 */
    readonly appliedAmount: number;
    readonly discardedAmount: number;
    readonly hpBefore: number;
    readonly hpAfter: number;
  };
  /**
   * `08_ドメインイベント.md`「継続ダメージイベント」（DMG-008、Issue #189、
   * R-DOT-01〜04）: 継続ダメージ1インスタンスの発生を適用し終えた直後に発行する
   * `FACT`。HP変化のStateDeltaはこのイベントが持つ（`HitPointReduced`／
   * `HealApplied`と同じ規約 — 1つのHP変化を2つのイベントへ付けると独立Reducer
   * 復元が二重適用でエラーになる）。
   *
   * 攻撃ダメージ（`DamageApplied`）と別のイベント種別にするのは、継続ダメージが
   * 攻撃ダメージと区別される必要がある規則が複数あるためである。
   * - R-DOT-01「ダメージ軽減・増加、属性相性の影響を受けない」（`DamageCalculated`
   *   payloadの会心倍率・実効防御力・与/被ダメージ倍率がそもそも存在しない）
   * - R-STS-03「解除対象となるダメージは新たに攻撃スキルによってダメージを受けた
   *   ときに限り、炎上や毒などによるダメージ…では解除されません」（凍結解除の契機に
   *   ならない）
   * - `hitIndex`（1つのDAMAGE EffectAction内のヒット番号）を持たない
   *
   * 継続回復が`HealApplied`を即時回復と共有する（M7-005）のと非対称だが、
   * これは即時回復とR-HEAL-01の手順を共有する継続回復と違い、継続ダメージが
   * R-DMG-01〜05のダメージpipelineをまったく通らないためである。
   */
  readonly ContinuousDamageApplied: {
    readonly effectInstanceId: EffectInstanceId;
    readonly effectActionDefinitionId: EffectActionDefinitionId;
    /** R-DOT-02/03/04: 固定継続ダメージ／炎上／毒の別。 */
    readonly continuousDamageKind: ContinuousDamageKind;
    readonly damageType: DamageType;
    /** 保持者（＝ダメージを受ける対象）。 */
    readonly targetUnitId: BattleUnitId;
    /** R-DOT-01: 付与時に記録した付与者攻撃力。付与者の以後の状態・生死に影響されない。 */
    readonly snapshotAttack: number;
    /**
     * 種別ごとの素の算出値（切り捨て・最低1ダメージ・炎上2倍の適用前）。
     * `FIXED`/`BURN`は付与時に評価済みの固定量、`POISON`は発火時点の
     * `現在HP × 毒効果率`である。
     */
    readonly formulaResult: number;
    /** R-DOT-03: 対象が炎上を3つ保持している場合`2`、それ以外は`1`。 */
    readonly burnStackMultiplier: number;
    /** R-DOT-04: `上限ダメージ = 付与時攻撃力 × 100%`で頭打ちになった場合`true`。 */
    readonly cappedBySnapshotAttack: boolean;
    /** R-DOT-01: 小数部分を切り捨て、1未満を1へ引き上げた最終ダメージ。 */
    readonly calculatedDamage: number;
    /** R-DOT-02: タイプありシールド吸収量。`BURN`/`POISON`は常に0（R-SUB-01）。 */
    readonly typedShieldAbsorbed: number;
    /** R-DOT-02: タイプなしシールド吸収量。`BURN`/`POISON`は常に0。 */
    readonly untypedShieldAbsorbed: number;
    /**
     * R-SUB-01第1項「通常シールドをすべて適用した後にサブユニットがダメージを
     * 受ける」の吸収量（DMG-010、Issue #191）。`BURN`/`POISON`は
     * 第2項によりサブユニットでも受けないため常に0。
     *
     * この項が無いと、下の保存則がサブユニット吸収分だけ成立せず、クライアントは
     * `calculatedDamage`と`hitPointDamage`の差を説明できない（`DamageApplied`側は
     * DMG-005で同じ項を持っている）。公開ログのJSON schemaでは`DamageApplied.
     * subUnitAbsorbed`と同じ理由で**任意プロパティ**として追加する
     * （`08_ドメインイベント.md`「DamageApplied payload」の`subUnitAbsorbed`の段落）。
     */
    readonly subUnitAbsorbed: number;
    /** R-SHD-03第2項と同じ、HPを0未満にしないために破棄した超過分。 */
    readonly discardedDamage: number;
    readonly hitPointDamage: number;
    readonly hpBefore: number;
    readonly hpAfter: number;
    readonly defeated: boolean;
  };
  /**
   * `08_ドメインイベント.md`「EffectMerged」（DMG-008、Issue #189、R-DOT-04）:
   * 毒など固有規則で既存効果へ統合した直後に発行する`FACT`。R-DOT-04
   * 「効果期間は長い方、効果量は大きい方を引き継いだ一つの毒を残す。期間と効果量は
   * 別々の付与元から採用できる」の採用結果を、統合前後の効果量・残り期間として運ぶ。
   * `EffectApplied`は発行しない — 新規インスタンスを追加しないためである。
   */
  readonly EffectMerged: {
    /** 統合先（残る）インスタンス。既存インスタンスのIDをそのまま維持する。 */
    readonly effectInstanceId: EffectInstanceId;
    readonly battleUnitId: BattleUnitId;
    /** 統合後に採用した効果量側の`EffectActionDefinitionId`。 */
    readonly effectActionDefinitionId: EffectActionDefinitionId;
    readonly reason: "POISON_REAPPLY";
    readonly magnitudeBefore: number;
    readonly magnitudeAfter: number;
    readonly snapshotAttackBefore: number;
    readonly snapshotAttackAfter: number;
    /**
     * R-DOT-04「効果量は大きい方」の採用判断に使った、統合時点の対象HPで評価した
     * 1回あたり毒ダメージ（`min(現在HP × 効果率, 付与時攻撃力)`）。`magnitude*`は
     * 各インスタンスが自分の付与時点で評価した保存値であり評価時点が揃わないため、
     * この2値が無いとログから採否の理由を再現できない。
     *
     * R-DOT-01の切り捨て・最低1ダメージを適用する**前**の値であり、整数とは限らず
     * 1未満にもなりうる — R-DOT-04が比較尺度とする「効果量」は
     * 丸め前の毒ダメージであり、丸めは発生時にR-DOT-01が最終結果へ適用する別規則
     * だからである。実際に与えるダメージは`ContinuousDamageApplied.calculatedDamage`。
     */
    readonly tickDamageBefore: number;
    readonly tickDamageAfter: number;
    readonly remainingBefore: number;
    readonly remainingAfter: number;
  };
  readonly UnitDefeated: {
    readonly unitId: BattleUnitId;
    readonly causeEventId: DomainEventId;
  };
  readonly ActionCompleting: {
    readonly actorUnitId: BattleUnitId;
    readonly effectiveActionType: EffectiveActionType;
  };
  readonly ActionCompleted: {
    readonly actorUnitId: BattleUnitId;
    readonly effectiveActionType: EffectiveActionType;
  };
  /** R-SKL-04: スキル使用開始時にクールタイムを設定する（`cooldown.count`が0のスキルでは発行しない）。 */
  readonly CooldownStarted: {
    readonly actorUnitId: BattleUnitId;
    readonly skillDefinitionId: SkillDefinitionId;
    readonly unit: CooldownUnit;
    readonly initialRemaining: number;
  };
  /** R-SKL-04: 設定した行動・ターンの終了時には減らさず、次回以降の行動・ターン終了で1ずつ減らす。 */
  readonly CooldownReduced: {
    readonly actorUnitId: BattleUnitId;
    readonly skillDefinitionId: SkillDefinitionId;
    readonly unit: CooldownUnit;
    readonly before: number;
    readonly after: number;
  };
  /** R-SKL-04: 残数が0になった時。 */
  readonly CooldownCompleted: {
    readonly actorUnitId: BattleUnitId;
    readonly skillDefinitionId: SkillDefinitionId;
    readonly unit: CooldownUnit;
  };
  /** R-SKL-05: チャージ開始をコスト消費・クールタイム設定に続く1つの行動として完了する。 */
  readonly ChargeStarted: {
    readonly actorUnitId: BattleUnitId;
    readonly skillDefinitionId: SkillDefinitionId;
    readonly startedActionId: ActionId;
  };
  /** R-SKL-05: チャージ効果発動。チャージ開始とは別の1つの行動として完了する。 */
  readonly ChargeReleased: {
    readonly actorUnitId: BattleUnitId;
    readonly skillDefinitionId: SkillDefinitionId;
    readonly chargeStartActionId: ActionId;
    readonly releaseActionId: ActionId;
    /** 直前の`SkillUseStarting`と同じ予備選出の結果。 */
    readonly targetSelections: readonly PreviewedTargetSelection[];
  };
  /**
   * R-SKL-05: チャージ効果のEffectSequenceとそのPS/Memory連鎖が解決し終わった後。
   *
   * `ChargeReleased`は解決**開始**のトリガーであり、「攻撃した後に発動」を表す
   * triggerの契機にはできない（解決前なので、その攻撃自身へ与ダメージバフが
   * 乗ってしまう）。チャージ経路は`SkillUseCompleted`を発行しないため、
   * `resolution.kind: CHARGE` のスキルには「使用し終えた」
   * ことを表すFACTイベントがどこにも無かった。`SkillUseCompleted`と同じ欄
   * （`skillDefinitionId`/`skillType`/`resolvedStepCount`/`targetUnitIds`）を
   * 持たせ、trigger条件を書き分けずに済むようにする。
   */
  readonly ChargeReleaseCompleted: {
    readonly actorUnitId: BattleUnitId;
    readonly skillDefinitionId: SkillDefinitionId;
    readonly skillType: SkillType;
    readonly chargeStartActionId: ActionId;
    readonly releaseActionId: ActionId;
    readonly resolvedStepCount: number;
    readonly targetUnitIds: readonly BattleUnitId[];
  };
  /**
   * R-SKL-05/Q-SKL-03: チャージ効果の解決が使用者の戦闘不能で打ち切られた後。
   * `ChargeReleaseCompleted`との選択は`EffectSequenceOutcome.status`だけから決まる
   * （AS/EX経路の`SkillUseCompleted`/`SkillUseInterrupted`と同じ規則）。無条件に
   * 完了イベントを出すと、中断された解放を契機に「攻撃した後」のPSが候補化される。
   */
  readonly ChargeReleaseInterrupted: {
    readonly actorUnitId: BattleUnitId;
    readonly skillDefinitionId: SkillDefinitionId;
    readonly chargeStartActionId: ActionId;
    readonly releaseActionId: ActionId;
    readonly reason: "ACTOR_DEFEATED";
    readonly resolvedEffectCount: number;
    readonly unresolvedEffectCount: number;
  };
  /** R-SKL-05/R-STS-02: 気絶付与時、発動待ちのチャージを維持せずキャンセルした後（`08_ドメインイベント.md`「チャージイベント」）。 */
  readonly ChargeCancelled: {
    readonly actorUnitId: BattleUnitId;
    readonly skillDefinitionId: SkillDefinitionId;
    readonly startedActionId: ActionId;
    readonly reason: "STUN";
  };
  /** R-SKL-05/R-STS-03: 凍結中の行動機会でチャージを維持したまま待機した後（発動を延期）。 */
  readonly ChargeHeldByFreeze: {
    readonly actorUnitId: BattleUnitId;
    readonly skillDefinitionId: SkillDefinitionId;
    readonly startedActionId: ActionId;
    readonly freezeEffectInstanceId: EffectInstanceId;
  };
  readonly TurnCompleting: { readonly turnNumber: number };
  readonly TurnCompleted: { readonly turnNumber: number };
  /**
   * 確定した結果そのものを運ぶ（`Battle.result`と同じ形）。戦術演習は勝敗を持たず、
   * 総スコアとブレイク回数を持つ（R-TEX-10 #1）。ブレイク履歴はこのpayloadではなく
   * `UnitBroken`の投影として出力する（同 #2）。総力戦は引き分けを含む勝敗に、戦闘履歴と
   * 各陣営の撃破された編成数を伴う（R-TWR-06 #4）。
   */
  readonly BattleCompleted:
    | {
        readonly outcome: BattleOutcome;
        readonly completionReason: CompletionReason;
        readonly completedTurn: number;
      }
    | {
        readonly completionReason: ExerciseCompletionReason;
        readonly completedTurn: number;
        readonly totalScore: number;
        readonly breakCount: number;
        /** 複合戦術演習だけが持つ、編成別成績（R-CEX-07 #6）。 */
        readonly stages?: readonly CombinedExerciseStage[];
      }
    | {
        readonly outcome: TotalWarOutcome;
        readonly completionReason: CompletionReason;
        readonly completedTurn: number;
        readonly stages: readonly {
          readonly stageNumber: number;
          readonly allyFormationNumber: number;
          readonly enemyFormationNumber: number;
          readonly startTurn: number;
          readonly endTurn: number;
          readonly defeatedSides: readonly Side[];
        }[];
        readonly defeatedFormationCounts: { readonly ally: number; readonly enemy: number };
      };
  /** R-ACT-04: AP/PP/EXゲージ変更を確定した後の主イベント（`08_ドメインイベント.md:475`）。変化量0では発行しない。 */
  readonly ResourceChanged: ResourceChangedPayload;
  /**
   * G-09（`14_Catalog定義スキーマ.md`「MODIFY_RESOURCE_CAPACITY」、M7-002A／Issue #255）:
   * AP/PP/EXゲージの最大値そのものが変化した後の主イベント。`stateDelta`の
   * `maximumAp`/`maximumPp`/`maximumExtraGauge`を単独で所有する。値が変わらない
   * 再計算では発行しない（`CombatStatChanged`と同じ規約）。
   *
   * `resource: HP`の上限は`MAXIMUM_HP` CombatStatそのものであり、差分は
   * `CombatStatChanged`が所有するため、このイベントの`resource`はゲージ3種だけを取る。
   */
  readonly ResourceCapacityChanged: {
    readonly battleUnitId: BattleUnitId;
    readonly resource: GaugeCapacityResource;
    readonly before: number;
    readonly after: number;
    readonly reason: ResourceCapacityChangeReason;
  };
  /** R-ACT-03: EX最大値超過分を破棄した時（DIAGNOSTIC、発動契機に指定できない）。 */
  readonly ExtraGaugeOverflowDiscarded: {
    readonly battleUnitId: BattleUnitId;
    /** M7-002（Issue #185）: Modifier適用前・capacity適用前の基礎量。 */
    readonly baseDelta: number;
    /** Modifier適用後・capacity適用前の要求増加量（Modifier不在なら`baseDelta`と同値）。 */
    readonly requestedAmount: number;
    /** 実際に反映された増加量（`delta`と同値。0を含む）。 */
    readonly actualAmount: number;
    readonly discardedAmount: number;
  };
  /** R-PS-05 #4: 発動済み集合への登録とPP消費後。 */
  readonly PassiveActivated: {
    readonly actorUnitId: BattleUnitId;
    readonly skillDefinitionId: SkillDefinitionId;
    readonly ppBefore: number;
    readonly ppAfter: number;
    readonly exBefore: number;
    readonly exAfter: number;
    readonly triggerEventId: DomainEventId;
  };
  /** R-PS-05 #6: PSのEffectSequence解決後（中断していない場合）。 */
  readonly PassiveResolved: {
    readonly actorUnitId: BattleUnitId;
    readonly skillDefinitionId: SkillDefinitionId;
    readonly resolvedStepCount: number;
  };
  /**
   * `08_ドメインイベント.md`「Memoryイベント」（M7-006、Issue #179、R-MEM-01〜04）:
   * Memory の1件の`triggeredEffect`の解決を開始した時。Memoryイベントは
   * `sourceUnitId`を持たず`sourceSide`（そのMemoryを指定した陣営）を持つ。
   */
  readonly MemoryTriggered: {
    readonly memoryDefinitionId: MemoryDefinitionId;
    /** R-MEM-02 #2「同一 Memory 内の`triggeredEffects`定義順」の位置。 */
    readonly triggeredEffectIndex: number;
    readonly sourceSide: Side;
    readonly triggerEventId: DomainEventId;
  };
  /** R-MEM-04: Memory の`triggeredEffect`の`EffectSequence`解決後。 */
  readonly MemoryResolved: {
    readonly memoryDefinitionId: MemoryDefinitionId;
    readonly triggeredEffectIndex: number;
    readonly sourceSide: Side;
    readonly resolvedStepCount: number;
  };
  /**
   * R-SKL-01: PS所有者が解決中に戦闘不能になり中断した時。Issue #217設計方針
   * B/C: `PassiveResolved`/`PassiveInterrupted`の選択は、実際に解決が最後まで
   * 進んだか使用者戦闘不能で打ち切ったかという事実だけから決まり、
   * `unresolvedEffectCount`の値からは導出しない。`unresolvedEffectCount`は
   * 中断時点で実際に開いていたACTION適用一覧のうち未処理のまま残った
   * 「効果単位」数の厳密値（計数単位は実装`countHits`と一致させ、DAMAGEは残りヒットごとに1、
   * 非DAMAGEは残りapplication（対象1件×EffectAction1件、常にhits.length
   * === 1）ごとに1として数える）であり、まだ開始していないstep・branch・
   * iterationは常に0として扱う（静的な見積もりを行わないため、
   * `INTERRUPTED`かつこの値が0の組合せも正当）。
   */
  readonly PassiveInterrupted: {
    readonly actorUnitId: BattleUnitId;
    readonly skillDefinitionId: SkillDefinitionId;
    readonly reason: "OWNER_DEFEATED";
    readonly unresolvedEffectCount: number;
  };
  /** R-SKL-01: AS/EX使用者が解決中に戦闘不能になり、または開始前提が崩れて中断した時。`unresolvedEffectCount`の契約は`PassiveInterrupted`と同じ（Issue #217設計方針B/C）。 */
  readonly SkillUseInterrupted: {
    readonly actorUnitId: BattleUnitId;
    readonly skillDefinitionId: SkillDefinitionId;
    /**
     * `ACTIVATION_CONDITION_UNMET`: スキル使用前のPS連鎖までに発動条件が崩れた（EXECUTING #3）。
     * `STUNNED`・`FROZEN`: 行動開始時の処理を終えた時点で気絶・凍結していた（R-ACT-01）。
     */
    readonly reason: "ACTOR_DEFEATED" | "ACTIVATION_CONDITION_UNMET" | "STUNNED" | "FROZEN";
    readonly resolvedEffectCount: number;
    readonly unresolvedEffectCount: number;
  };
  /**
   * `R-EFF-11`/`08_ドメインイベント.md`「RuntimeCounterイベント」（M6最小実装、
   * Issue #143。`APPLIED_EFFECT`スコープはEFF-005/Issue #162で追加）。原因イベントの
   * 直後・候補抽出より前に採番する例外的な子イベント（「複合処理と状態差分の
   * 所有」参照）。`carry`は`CUMULATIVE_DAMAGE_THRESHOLD`の繰り越し端数
   * （`INCREMENT`では常に0）。`carry`のみが変化した更新でもこのイベント自体は
   * 発行するため（追跡性のため）、`valueChanged`
   * （`before !== after`、閾値を実際に跨いだかどうか）をCatalog側の閾値到達PS
   * 向けの絞り込み条件として持つ。`skillDefinitionId`/`effectInstanceId`は
   * `scope`に応じて排他的に存在する — `SKILL_RUNTIME`は`skillDefinitionId`のみ、
   * `APPLIED_EFFECT`は`effectInstanceId`のみを持つ。`payload`自体は被弾ユニット
   * を持たない（Q-CAT-EFF-21）が、`SKILL_RUNTIME`スコープ（Issue #661）は
   * エンベロープの`targetUnitIds`に原因イベント（`DamageApplied`等）の
   * `targetUnitIds`をそのまま引き継ぐ。ACTION stepの`target`のように複数体を
   * 許容する位置では素の`TRIGGER_TARGET`で解決できるが、BRANCHの`condition`
   * のように高々1体しか許さない位置（`BRANCH_TARGET_STATE_UNBOUNDED_REFERENCE`、
   * Issue #230）では、ちょうど1件であることを実行時に検証する
   * `TRIGGER_TARGET_SINGLE`（Q-CAT-EFF-24）を使う必要がある。
   */
  readonly RuntimeCounterChanged: {
    readonly ownerUnitId: BattleUnitId;
    readonly scope: RuntimeCounterScope;
    readonly counter: RuntimeCounterId;
    readonly skillDefinitionId?: SkillDefinitionId;
    readonly effectInstanceId?: EffectInstanceId;
    readonly before: number;
    readonly after: number;
    readonly carry: number;
    readonly valueChanged: boolean;
  };
  /** `R-EFF-11`: 解決スコープ終了時、PS/Memory候補スタックが空になった後にcounterを破棄する。 */
  readonly RuntimeCounterReset: {
    readonly ownerUnitId: BattleUnitId;
    readonly scope: RuntimeCounterScope;
    readonly counter: RuntimeCounterId;
    readonly skillDefinitionId: SkillDefinitionId;
    readonly before: number;
  };
  /**
   * `05_ドメインモデル.md`「AppliedEffect」/`08_ドメインイベント.md`「EffectApplied
   * payload」（R-EFF-01）。新しい効果インスタンスを追加した直後に発行する。
   * `kindKey`はR-STA-03の同種グループ鍵（`EffectKindKey`、`applied-effect.ts`の
   * `grantedKindKeyOf`が正本）である。複数の定義が同じ鍵を共有し得るため、付与元の定義を
   * 名指ししたい参照先は併せて運ぶ`effectActionDefinitionId`である。
   * `durationUnit`/`durationOwner`/`initialRemaining`は
   * `timeLimit`を持つ場合だけ（`durationOwner`はさらに`timeLimit.owner`が
   * 明示された場合だけ）、`consumptionKind`/`consumptionMaxCount`は`consumption`
   * を持つ場合だけ、`expirationConditions`は`expiration`を持つ場合だけ存在する。
   * いずれも持たない場合は戦闘終了まで保持される。
   */
  readonly EffectApplied: GrantedEffectKindPayload & {
    readonly effectInstanceId: EffectInstanceId;
    readonly effectActionDefinitionId: EffectActionDefinitionId;
    /** R-MEM-04（Issue #179）: Memory由来の付与では`sourceSide`へ置き換わる。 */
    readonly sourceUnitId?: BattleUnitId;
    readonly sourceSide?: Side;
    readonly targetUnitId: BattleUnitId;
    readonly duplicate: boolean;
    readonly kindKey: string;
    /**
     * M7-011（Issue #265、`EFFECT_APPLIED_CLASSIFICATION_PAYLOAD`）: 付与した効果の
     * 分類。`kindKey`は同種グループの鍵であって分類軸ではなく（Issue #519以降は
     * 複数の定義が共有し得る）分類に使えないため、
     * `TriggerDefinition.condition`の`EVENT_PAYLOAD`が「デバフが付与された際」
     * 「状態異常が付与された際」を表現できるように併せて運ぶ。`categories`は
     * `effect-category-classifier.ts`（R-EFF-02/03の解除・免疫判定の正本）が導く
     * 集合で、R-STS-01により状態異常は`STATUS`と`DEBUFF`の両方を持つため配列。
     * 判定は`op: CONTAINS`で行う。値はソート済み（イベント列の決定性）。
     */
    readonly categories: readonly EffectImmunityCategory[];
    readonly magnitude: number;
    /** TGT-004フェーズ3（Issue #167、R-ACTN-03）: `APPLY_STATUS`由来の付与だけが持つ。 */
    readonly statusKind?: StatusKind;
    readonly durationUnit?: DurationTimeUnit;
    readonly durationOwner?: DurationOwner;
    readonly initialRemaining?: number;
    /** インスタンス自身の残り回数（付与直後は`initialRemaining`と同値。R-EFF-04/06の減算は`EffectDurationReduced`が別途表す、EFF-003スコープ）。 */
    readonly remainingCount?: number;
    readonly consumptionKind?: ConsumptionKind;
    readonly consumptionMaxCount?: number;
    /** インスタンス自身の消費残り回数（付与直後は`consumptionMaxCount`と同値。R-EFF-07の消費は`EffectConsumptionChanged`が別途表す、EFF-003スコープ）。 */
    readonly consumptionRemaining?: number;
    readonly expirationConditions?: readonly ConditionDefinition[];
    readonly linkedEffectGroupId: string | null;
    readonly grantedActionId?: ActionId;
    readonly grantedTurnNumber?: number;
    readonly snapshot?: Readonly<Record<string, number>>;
  };
  /**
   * `08_ドメインイベント.md`「EffectApplicationRejected payload」（M7-001B、
   * Issue #243、R-EFF-03）: `EFFECT_IMMUNITY`由来の有効な免疫が対象カテゴリの
   * 新規付与を拒否した直後に発行する。実際に`AppliedEffect`は作られない
   * （`EffectApplied`は発行しない）ため、この事実自体を記録する専用イベント。
   * 防いだ付与の分類（`effectKind`・`categories`・`statusKind`・`continuousDamageKind`）は
   * `EffectApplied`と同じ規約で持つ。
   */
  readonly EffectApplicationRejected: GrantedEffectKindPayload & {
    readonly battleUnitId: BattleUnitId;
    readonly effectActionDefinitionId: EffectActionDefinitionId;
    /** どのカテゴリにも属さない効果を定義IDの一致で防いだ場合は空になる。 */
    readonly categories: readonly EffectImmunityCategory[];
    /** R-MEM-04（Issue #179）: Memory由来の付与では`sourceSide`へ置き換わる。 */
    readonly sourceUnitId?: BattleUnitId;
    readonly sourceSide?: Side;
    readonly blockingEffectInstanceId: EffectInstanceId;
    readonly reason: EffectApplicationRejectionReason;
    readonly statusKind?: StatusKind;
  };
  /**
   * `08_ドメインイベント.md`「EffectiveEffectChanged」: R-EFF-05の重複なし効果で
   * 採用対象が変わった時に、`EffectKindKey`ごとに発行する。`before`/`after`は
   * 採用中のインスタンスID（グループに1件も無ければ`undefined`）。同時に複数の
   * `EffectKindKey`グループの採用対象が変わった場合は、グループごとに別の
   * イベントとして発行する。
   */
  readonly EffectiveEffectChanged: {
    readonly battleUnitId: BattleUnitId;
    readonly kindKey: string;
    readonly before?: EffectInstanceId;
    readonly after?: EffectInstanceId;
  };
  /**
   * `EffectApplied`のコメントが予告する`EffectDurationReduced`（EFF-003）。
   * R-EFF-04/06: 行動単位・ターン単位効果の残り回数を1減らすたび（0になる
   * 減算も含む）に発行する。`CooldownReduced`と同じ「減算そのものを
   * 独立Reducer復元可能にする」役割 — `EffectExpired`は0になった後の失効
   * 事実だけを表し、この事件自体（`before`/`after`のstateDelta）は持たない
   * ため、両方をあわせて発行する。
   */
  readonly EffectDurationReduced: {
    readonly effectInstanceId: EffectInstanceId;
    readonly battleUnitId: BattleUnitId;
    readonly unit: Extract<DurationTimeUnit, "ACTION" | "TURN" | "SKILL_USE">;
    readonly before: number;
    readonly after: number;
  };
  /**
   * R-STS-02「再付与時は残り回数が長い方を一つだけ残す」: 気絶の既存
   * `AppliedEffect`インスタンスへ、より長い残り回数を持つ再付与が到達した場合に
   * 発行する（同一インスタンスを新しい残り回数へ差し替える。`EffectDurationReduced`
   * が表す自然減算とは逆方向・別契機のため独立したイベント種別を持つ）。既存の
   * 残り回数が新しい付与以上の場合は何も変更せず、イベントも発行しない
   * （`MarkerApplied`のKEEP_EXISTING方針と同じ「変化が無ければ発行しない」規約）。
   */
  readonly StunDurationChanged: {
    readonly effectInstanceId: EffectInstanceId;
    readonly battleUnitId: BattleUnitId;
    readonly remainingBefore: number;
    readonly remainingAfter: number;
    readonly reason: "REGRANT_EXTENDED";
  };
  /**
   * R-STS-03（M7-004、Issue #183）「新たな攻撃スキルによるダメージで解除する」:
   * 対象の凍結中に、その対象へのDAMAGE EffectActionのヒットが確定した直後
   * （`DamageCalculated`の後、`HitPointReduced`の前）に発行する。継続ダメージ・
   * デバフのみのスキルでは`applyDamageAction`自体を経由しないため、構造的に
   * この解除契機の対象外（R-STS-03「継続ダメージやデバフだけのスキルでは
   * 解除しない」）。`triggeringDamage`は増幅適用後の最終ダメージ。
   */
  readonly FreezeRemoved: {
    readonly effectInstanceId: EffectInstanceId;
    readonly battleUnitId: BattleUnitId;
    readonly triggeringDamage: number;
  };
  /**
   * `08_ドメインイベント.md`「効果イベント」EffectConsumptionChanged。R-EFF-07:
   * 消費条件の成立ごとに、消費残り回数の変化を発行する（0になる消費も含む）。
   */
  readonly EffectConsumptionChanged: {
    readonly effectInstanceId: EffectInstanceId;
    readonly battleUnitId: BattleUnitId;
    readonly kind: ConsumptionKind;
    readonly before: number;
    readonly after: number;
  };
  /**
   * `08_ドメインイベント.md`「効果イベント」EffectExpired/「EffectExpiredの順序」。
   * R-EFF-04/06/07/08: 残り回数（時間制限・消費）が0になった、または
   * `expiration.conditions`が成立した効果インスタンスを即時に失効させた直後に
   * 発行する。R-EFF-09: `linkedEffectGroupId`を共有する子効果の連動失効も
   * `cascaded: true`として同じイベント種別で表す（子を先に、親を後に発行する）。
   */
  readonly EffectExpired: {
    readonly effectInstanceId: EffectInstanceId;
    readonly battleUnitId: BattleUnitId;
    readonly effectActionDefinitionId: EffectActionDefinitionId;
    readonly kindKey: string;
    readonly reason: EffectExpirationReason;
    readonly linkedEffectGroupId: string | null;
    /** R-EFF-09: 親効果の失効・解除に連動して失効した子効果である場合`true`。 */
    readonly cascaded: boolean;
  };
  /**
   * `08_ドメインイベント.md`「効果イベント」EffectRemoved（R-EFF-02）: `REMOVE_EFFECTS`
   * による明示的な効果解除で`AppliedEffect`を除去した直後に発行する。時間制限・
   * 消費・特殊失効による自然失効（`EffectExpired`）とは区別する — 解除は外部
   * スキルが能動的に取り除いた事実を表す。`MarkerRemoved`と同じく、R-EFF-09の
   * `linkedEffectGroupId`カスケードで巻き込まれた子効果は`cascaded: true`/
   * `reason: LINKED_GROUP_CASCADE`として同じ種別で表す（子を先に、親を後に発行）。
   */
  readonly EffectRemoved: {
    readonly effectInstanceId: EffectInstanceId;
    readonly battleUnitId: BattleUnitId;
    readonly effectActionDefinitionId: EffectActionDefinitionId;
    readonly kindKey: string;
    readonly reason: EffectRemovalReason;
    readonly linkedEffectGroupId: string | null;
    readonly cascaded: boolean;
  };
  /**
   * `08_ドメインイベント.md`「Markerイベント」/R-EFF-10: 新しい`MarkerState`
   * インスタンスを追加した直後に発行する（ADD/KEEP_EXISTING/REFRESH/REPLACEの
   * いずれも、既存Markerが無い場合はこのイベントになる）。`EffectApplied`と同じ
   * 「`timeLimit`/`consumption`/`expiration`を持つ場合だけ対応フィールドを持つ」
   * 規約に従う。
   */
  readonly MarkerApplied: {
    readonly markerInstanceId: MarkerInstanceId;
    readonly markerId: MarkerId;
    /**
     * R-MEM-04（M7-008、Issue #176）: Memory の `triggeredEffects` 由来の付与だけは
     * 具体的な付与者ユニットを持たず、`sourceSide`（そのMemoryを指定した陣営）を
     * 持つ（`EffectApplied`と同じ規約）。
     */
    readonly sourceUnitId?: BattleUnitId;
    readonly sourceSide?: Side;
    readonly targetUnitId: BattleUnitId;
    readonly stackCount: number;
    readonly stackMax: number | null;
    readonly totalStackBefore: number;
    readonly totalStackAfter: number;
    readonly stackDelta: number;
    readonly durationUnit?: DurationTimeUnit;
    readonly durationOwner?: DurationOwner;
    readonly initialRemaining?: number;
    readonly remainingCount?: number;
    readonly consumptionKind?: ConsumptionKind;
    readonly consumptionMaxCount?: number;
    readonly consumptionRemaining?: number;
    readonly expirationConditions?: readonly ConditionDefinition[];
    readonly linkedEffectGroupId: string | null;
  };
  /**
   * `08_ドメインイベント.md`「MarkerUpdated payload」/R-EFF-10: 既存`MarkerState`の
   * スタック数・Durationを変更した直後に発行する。`policy`が呼び出し契機になった
   * `stack.policy`（ADD/KEEP_EXISTING/REFRESH/REPLACE、KEEP_EXISTINGは無変化の
   * ためこのイベント自体を発行しない）を運ぶ`APPLY_MARKER`経由の更新と、
   * `policy`を持たない行動・ターン単位のDuration減算（R-EFF-04/06相当、
   * `EffectDurationReduced`のMarker版を専用イベント種別として持たない代わりに
   * ここへ統合する）の両方をこの1種別で表す — `08_ドメインイベント.md`の
   * Markerイベント表がAppliedEffectより少ない3種別しか持たない設計に合わせた
   * 意図的な統合。
   */
  readonly MarkerUpdated: {
    readonly markerInstanceId: MarkerInstanceId;
    readonly markerId: MarkerId;
    readonly targetUnitId: BattleUnitId;
    /** R-MEM-04: Memory由来の付与・更新だけが`sourceSide`側を持つ（`MarkerApplied`と同じ）。 */
    readonly sourceUnitId?: BattleUnitId;
    readonly sourceSide?: Side;
    readonly policy?: MarkerStackPolicy;
    readonly stackBefore: number;
    readonly stackAfter: number;
    /** 保持者が持つ同じ`markerId`の合計。`stackBefore`/`stackAfter`はこの付与分だけの数。 */
    readonly totalStackBefore: number;
    readonly totalStackAfter: number;
    readonly stackDelta: number;
    readonly durationUnit?: DurationTimeUnit;
    readonly remainingBefore?: number;
    readonly remainingAfter?: number;
    readonly linkedEffectGroupId: string | null;
  };
  /**
   * `08_ドメインイベント.md`「Markerイベント」/R-EFF-10「Markerが0スタックに
   * なった場合は解除」: 明示的な`REMOVE_MARKER`、時間制限・消費・特殊失効に
   * よる自然消滅、`linkedEffectGroupId`を共有する親の失効に連動したカスケードの
   * いずれかで`MarkerState`を除去した直後に発行する（`EffectExpired`と同じ
   * cascade表現、R-EFF-09）。
   */
  readonly MarkerRemoved: {
    readonly markerInstanceId: MarkerInstanceId;
    readonly markerId: MarkerId;
    readonly targetUnitId: BattleUnitId;
    readonly reason: MarkerRemovalReason;
    /** 逓減で先に0になった付与分の除去では、減少は逓減側が持つため前後が等しい。 */
    readonly totalStackBefore: number;
    readonly totalStackAfter: number;
    readonly stackDelta: number;
    readonly linkedEffectGroupId: string | null;
    readonly cascaded: boolean;
  };
  /**
   * `08_ドメインイベント.md`「CombatStatChanged」: R-STA-04の再計算後、実際に
   * 値が変わったstatごとに発行する（変化が無いstatでは発行しない）。
   */
  readonly CombatStatChanged: {
    readonly battleUnitId: BattleUnitId;
    readonly stat: StatKind;
    readonly before: number;
    readonly after: number;
    readonly reason: CombatStatChangeReason;
  };
  /**
   * `08_ドメインイベント.md`「戦術演習イベント」（R-TEX-02）: 戦闘モードが
   * `TACTICAL_EXERCISE`のとき、敵ユニットのHPへ向かうダメージが確定するたびに
   * 発行する。計上量0では発行しない（R-TEX-02 #4）。累計スコアの状態差分
   * （`exercise.totalScore`）は本イベントと`ExerciseScoreDeducted`が分け合って所有する。
   */
  readonly ExerciseScoreAccumulated: {
    readonly targetUnitId: BattleUnitId;
    /** このヒットで計上した量。シールド・サブユニット吸収分を除き、オーバーキル分を含む。 */
    readonly amount: number;
    /** 計上後の累計スコア。 */
    readonly totalScore: number;
    /** 計上の原因になったダメージイベント（`DamageApplied`／`ContinuousDamageApplied`）。 */
    readonly causeEventId: DomainEventId;
  };
  /**
   * `08_ドメインイベント.md`「戦術演習イベント」（R-TEX-02 #5）: 戦闘モードが
   * `TACTICAL_EXERCISE`のとき、ブレイク復活以外で敵ユニットのHPが増えるたびに発行し、
   * その分を累計スコアから減算する。実減少量0では発行しない（同 #6）。
   *
   * `ExerciseScoreAccumulated`と同じく観測専用であり、契機にできる`TriggerDefinition`は
   * 存在しない。累計スコアの状態差分（`exercise.totalScore`）を単独で所有する。
   */
  readonly ExerciseScoreDeducted: {
    readonly targetUnitId: BattleUnitId;
    /** 実際に減算した量。累計を上回る回復では累計そのもの（下限0のクランプ）になる。 */
    readonly amount: number;
    /** 減算後の累計スコア。0未満にはならない。 */
    readonly totalScore: number;
    /**
     * 減算の原因になった回復イベント
     * （`HealApplied`／`HealingTransferred`／`DamageConvertedToHeal`）。
     */
    readonly causeEventId: DomainEventId;
  };
  /**
   * `08_ドメインイベント.md`「戦術演習イベント」（R-TEX-03）: 演習中の敵ユニットの
   * HPが0へ到達し、戦闘不能に代えてブレイクとして解決することが確定した直後に
   * 発行する。`UnitDefeated`とは排他であり、同じHP0到達で両方が出ることはない。
   *
   * ブレイク回数差分（`exercise.breakCount`）を単独で所有し、撃破トリガー・
   * 効果解除（`EffectRemoved`／`MarkerRemoved`）・復活（`UnitRevived`）の親になる。
   */
  readonly UnitBroken: {
    readonly unitId: BattleUnitId;
    /** 1から始まるブレイク番号（R-TEX-04が強化量を決める`n`と同じ値）。 */
    readonly breakNumber: number;
    /**
     * ブレイクが発生したターン。エンベロープの`turnNumber`と同じ値だが、R-TEX-10 #2の
     * ブレイク履歴はこのイベントのpayloadだけからの投影として定義されるため、
     * 投影側がエンベロープへ降りずに済むよう明示的に運ぶ。
     */
    readonly turnNumber: number;
    /** ブレイク確定時点の累計スコア（R-TEX-10 #2の`cumulativeScoreAtBreak`）。 */
    readonly totalScore: number;
    /** ブレイクに至ったHP0到達の原因イベント（`DamageApplied`／`ResourceChanged`等）。 */
    readonly causeEventId: DomainEventId;
    /**
     * ブレイクを起こした発生源。エンベロープの`sourceUnitId`／`sourceSide`と同じ値だが、
     * R-TEX-10 #2のブレイク履歴はこのイベントのpayloadだけからの投影として定義されるため、
     * `turnNumber`と同じ理由で明示的に運ぶ。
     *
     * 両方を省略可能にする。攻撃・リソース操作の経路は`sourceUnitId`だけを渡し、
     * メモリー由来の継続ダメージのように具体的な発生源ユニットを持たない経路は
     * `sourceSide`だけを渡す（R-MEM-04）——`EventRecorder`は一方から他方を導出しない
     * ため、どちらの経路でも片方が欠ける。
     */
    readonly sourceUnitId?: BattleUnitId;
    readonly sourceSide?: Side;
    /** 複合戦術演習だけが持つ、ブレイクさせた編成の番号（R-CEX-07 #5）。 */
    readonly formationNumber?: number;
    /** 複合戦術演習だけが持つ、ボスの残りHPを超えたダメージの合計（R-CEX-07 #5）。 */
    readonly overkillDamage?: number;
  };
  /**
   * `08_ドメインイベント.md`「戦術演習イベント」（R-TEX-05 #5）: 解除・強化・全回復まで
   * 完了して敵ユニットが復活した直後に発行する。HP差分と基礎戦闘ステータス差分
   * （`units.<id>.baseCombatStats`）を所有する — 強化後の戦闘中ステータス再計算そのものは
   * 既存の`CombatStatChanged`が表す。
   */
  readonly UnitRevived: {
    readonly unitId: BattleUnitId;
    readonly breakNumber: number;
    /** 全回復後のHP（＝強化後の最大HP）。 */
    readonly hpAfter: number;
    /** 強化後の基礎戦闘ステータス（R-TEX-04の適用結果）。 */
    readonly baseCombatStats: CombatStats;
  };
  /**
   * `08_ドメインイベント.md`「総力戦イベント」（R-TWR-03 #7）: 判定タイミングで出撃中の
   * 編成の全滅を検出した時点で、陣営ごとに1回だけ発行する。結果判定（`BattleCompleted`）より前。
   */
  readonly FormationDefeated: {
    readonly side: Side;
    readonly formationNumber: number;
    readonly turnNumber: number;
    /** 全滅を検出した時点で、その陣営に残る控えの編成数。0なら次の出撃はない。 */
    readonly remainingReserveCount: number;
  };
  /**
   * `08_ドメインイベント.md`「総力戦イベント」（R-TWR-04 #2）: 次ターンの`TURN_STARTING`の前に
   * 開く出撃スコープで、控えのうち最も前の編成を盤面へ加えた直後に発行する。
   * 1番目の編成は`BattleStarted`で戦闘を開始し、本イベントを発行しない。
   */
  readonly FormationDeployed: {
    readonly side: Side;
    readonly formationNumber: number;
    /** 出撃したターン。続く`TurnStarted`と同じ番号。 */
    readonly turnNumber: number;
    /** 盤面へ加わったユニット（配置順）。 */
    readonly battleUnitIds: readonly BattleUnitId[];
  };
  /**
   * `08_ドメインイベント.md`「複合戦術演習イベント」（R-CEX-04 #3）: 控えを残して味方の編成が
   * 終了したとき、ターン終了処理の後に独立したスコープで発行する。撤退した生存者の
   * `units.<id>.combatStatus`差分を単独で所有する。
   */
  readonly FormationEnded: {
    readonly formationNumber: number;
    readonly endReason: FormationEndReason;
    /** 編成が出撃したターンと終了したターン（いずれも通算）。 */
    readonly startTurn: number;
    readonly endTurn: number;
    /** 編成別のスコア。ボスの回復が上回った編成では負になる（R-CEX-06 #8）。 */
    readonly score: number;
    /** 撤退した生存者（配置順）。全滅した編成では空。 */
    readonly withdrawnUnitIds: readonly BattleUnitId[];
  };
}

/**
 * `07_戦闘ルール詳細.md` R-STA-04が列挙する再計算契機のうち、現時点で実際に
 * 到達可能なもの（`APPLY_STAT_MOD`の付与・EFF-003の失効）だけを持つ。
 * 「メモリー効果の有効/無効条件の変化」はRES-005のスコープで到達可能になった
 * 時点で追加する。
 */
export type CombatStatChangeReason =
  | "EFFECT_APPLIED"
  | "EFFECT_EXPIRED"
  | "EFFECT_REMOVED"
  /**
   * R-TEX-04（TEX-004、Issue #430）: 戦術演習のブレイク強化が`baseCombatStats`を
   * 書き換えたことによる再計算。効果の増減を伴わない唯一の再計算契機であり、
   * R-STA-04の2層構造で基礎側が動いた場合を表す。
   */
  | "BREAK_ENHANCEMENT";

/**
 * G-09（M7-002A／Issue #255）: リソース上限の再計算契機。上限変更は
 * `MODIFY_RESOURCE_CAPACITY`の`AppliedEffect`だけが作るため、CombatStatと同じ
 * 3契機（付与・失効・解除）を共有し、同じ再計算フックから同時に導出する。
 */
export type ResourceCapacityChangeReason = CombatStatChangeReason;

/**
 * `07_戦闘ルール詳細.md` R-EFF-04/06/07/08/09/10: 効果インスタンスが失効した理由。
 * `LINKED_GROUP_CASCADE`は、自身は時間制限・消費・特殊失効のいずれにも達して
 * いないが、`linkedEffectGroupId`を共有する親効果の失効・解除に連動して失効
 * した子効果自身の理由（`EffectExpired.cascaded`も併せて`true`にする）。
 */
export type EffectExpirationReason =
  | "TIME_LIMIT"
  | "CONSUMPTION"
  | "EXPIRATION_CONDITION"
  /**
   * R-SHD-01第3項（DMG-004、Issue #194）: シールドの残量が0になったことによる
   * 「個別消滅条件」。時間制限（`TIME_LIMIT`）でも`DurationDefinition.consumption`
   * （`CONSUMPTION`）でもない、シールド固有の失効契機である。
   */
  | "SHIELD_DEPLETED"
  /**
   * R-SUB-01（DMG-005、Issue #190）: サブユニットの耐久力が0になったことによる
   * 個別消滅条件。`SHIELD_DEPLETED`と同じ位置づけで、サブユニット固有の失効契機。
   */
  | "SUBUNIT_DEPLETED"
  /**
   * R-EFF-10（`APPLY_SHIELD`拡張、Issue #660）: `duration.removeOnSourceDefeated`
   * を宣言した`AppliedEffect`の付与者（`AppliedEffect.sourceUnitId`）が戦闘不能に
   * なったことによる解除。当初`MarkerState`専用だった契機（M7-020、Issue #279）を
   * `APPLY_SHIELD`へ拡張したもので、`MarkerRemovalReason`の`SOURCE_DEFEATED`と
   * 同じ意味を持つ。
   */
  | "SOURCE_DEFEATED"
  /** R-CEX-05: 付与者の編成が終了したことによる解除。複合戦術演習だけで起こる。 */
  | "SOURCE_FORMATION_ENDED"
  | "LINKED_GROUP_CASCADE";

/** `ShieldConsumed.reason`: シールド残量が減った契機（DMG-004、Issue #194）。 */
export type ShieldConsumptionReason =
  | "DAMAGE_ABSORPTION"
  | "CONTINUOUS_DAMAGE_ABSORPTION"
  | "DECAY";

/**
 * `SubUnitDamaged.reason`: サブユニットの耐久力が減った契機（DMG-005、Issue #190）。
 * `ShieldConsumptionReason`から`DECAY`を除いた集合である — 耐久力の漸減に当たる
 * 宣言（`APPLY_SHIELD.decay`相当）はR-SUB-01にもCatalog schemaにも存在せず、
 * サブユニットは吸収と存続期間（`APPLY_SUBUNIT.duration`）だけで消える。
 */
export type SubUnitDamageReason = "DAMAGE_ABSORPTION" | "CONTINUOUS_DAMAGE_ABSORPTION";

/**
 * `DamageRedirected.reason`: このヒットの防御側が変わった契機（DMG-006、Issue #188）。
 * R-INT-01の評価順（引き寄せ→肩代わり）に対応し、両方が成立した場合は
 * `TARGET_REDIRECT`→`COVER`の順に2件発行する。
 */
export type DamageRedirectReason = "TARGET_REDIRECT" | "COVER";

/**
 * `07_戦闘ルール詳細.md` R-EFF-10: `MarkerState`が除去された理由。`REMOVED`は
 * 明示的な`REMOVE_MARKER`によるスタック全解除（現行スキーマでは唯一の
 * スタック即時ゼロ化経路）。`SOURCE_DEFEATED`は`duration.removeOnSourceDefeated`
 * を宣言したMarkerの付与者（`MarkerState.sourceUnitId`）が戦闘不能になったことによる
 * 解除（`MARKER_REMOVAL_ON_SOURCE_DEATH`、M7-020、Issue #279）。当初`MarkerState`
 * 専用の解除契機だったが、`APPLY_SHIELD`（Issue #660）が同じ契機を
 * `EffectExpirationReason`側の`SOURCE_DEFEATED`として共有するようになった。残りは
 * `EffectExpirationReason`と同じ意味（時間制限・消費・特殊失効・
 * `linkedEffectGroupId`カスケード）を持つ。
 */
export type MarkerRemovalReason =
  | "REMOVED"
  | "TIME_LIMIT"
  | "CONSUMPTION"
  | "EXPIRATION_CONDITION"
  | "SOURCE_DEFEATED"
  /** R-CEX-05: 付与者の編成が終了したことによる解除。複合戦術演習だけで起こる。 */
  | "SOURCE_FORMATION_ENDED"
  /**
   * `MARKER_STACK_DECAY_OVER_TIME`（Issue #674）: `APPLY_MARKER.decay`宣言により
   * 行動ごとのスタック逓減で0になった除去（`TIME_LIMIT`のスタック版）。
   */
  | "STACK_DECAY"
  /**
   * `AppliedEffect`固有の契機（DMG-004、Issue #194、R-SHD-01）。`MarkerState`は
   * シールド残量を持たないため`MarkerRemoved`がこの理由を直接運ぶことはなく、
   * シールド失効に連動して解除されるMarkerはR-EFF-09どおり`LINKED_GROUP_CASCADE`を
   * 運ぶ。この型が`EffectExpirationReason`・`EffectRemovalReason`・Marker固有理由の
   * 和であるという契約（`linked-group-cascade.ts`の`LinkedGroupRemoval.reason`）を
   * 保つために列挙する。
   */
  | "SHIELD_DEPLETED"
  /** `SHIELD_DEPLETED`とまったく同じ理由で列挙する、サブユニット固有の契機（DMG-005、Issue #190、R-SUB-01）。 */
  | "SUBUNIT_DEPLETED"
  | "LINKED_GROUP_CASCADE";

/**
 * `07_戦闘ルール詳細.md` R-EFF-02/R-EFF-09: `AppliedEffect`が`REMOVE_EFFECTS`で
 * 解除された理由。`REMOVED`は解除スキルが直接対象にしたインスタンス、
 * `LINKED_GROUP_CASCADE`は`linkedEffectGroupId`を共有する親の解除に連動した
 * 子効果（`cascaded: true`）。時間制限・消費・特殊失効による自然失効は
 * `EffectExpired`（`EffectExpirationReason`）が表し、この型には含めない。
 */
export type EffectRemovalReason = "REMOVED" | "LINKED_GROUP_CASCADE";

/**
 * `07_戦闘ルール詳細.md` R-EFF-03（M7-001B、Issue #243）: `EffectApplicationRejected`
 * の拒否理由。現時点では`EFFECT_IMMUNITY`による免疫拒否だけを表す
 * `IMMUNITY`のみだが、`EffectRemovalReason`/`EffectExpirationReason`と同じ
 * 閉じたunionとして今後の拒否理由追加に備える。
 */
export type EffectApplicationRejectionReason = "IMMUNITY";

/**
 * `08_ドメインイベント.md`「EffectActionCompleted payload」。M6時点では
 * `REJECTED`(効果適用拒否、`AppliedEffect`前提のM7スコープ)を生成しない。
 */
export type EffectActionResultKind = "APPLIED" | "SKIPPED" | "MISSED" | "REJECTED" | "INTERRUPTED";

/**
 * 効果によるリソース変化の原因。直接の操作と、最大値の変化に伴う現在値の調整を区別する。
 * - `DIRECT_MODIFICATION`: リソースを増減・設定する効果
 * - `CAPACITY_CLAMP`: 最大値の低下に伴う切り下げ
 * - `CAPACITY_INCREASE`: 最大値の増加分だけ現在値も増やす指定
 * - `HP_RATIO_PRESERVATION`: 最大HPの上昇時に、変化前のHP割合を保つ増加
 */
export type ResourceEffectChangeKind =
  | "DIRECT_MODIFICATION"
  | "CAPACITY_CLAMP"
  | "CAPACITY_INCREASE"
  | "HP_RATIO_PRESERVATION";

/** `effectChangeKind`は効果による変化だけが、必ず持つ。 */
export type ResourceChangeCause =
  | { readonly reason: "EFFECT_ACTION"; readonly effectChangeKind: ResourceEffectChangeKind }
  | {
      readonly reason: Exclude<ResourceChangeReason, "EFFECT_ACTION">;
      readonly effectChangeKind?: never;
    };

export type ResourceChangedPayload = {
  readonly battleUnitId: BattleUnitId;
  readonly resource: ResourceKind;
  readonly before: number;
  readonly after: number;
  /** Modifier適用後・capacity適用後の最終変化量（`after - before`と一致する）。 */
  readonly delta: number;
  /**
   * M7-002（Issue #185、R-ACT-04）: Modifier適用前・capacity適用前の基礎量。
   * 有効なリソース獲得量Modifier（`RESOURCE_GAIN_MOD`）が存在せず、かつ
   * capacity打ち止めも発生しない場合に限り`delta`と一致する。
   */
  readonly baseDelta: number;
  readonly causeEventId: DomainEventId;
} & ResourceChangeCause;

/** `08_ドメインイベント.md`「ResourceChanged payload」。 */
export type ResourceChangeReason =
  | "SKILL_COST"
  | "WAIT_COST"
  | "EX_GAIN"
  | "EFFECT_ACTION"
  | "TURN_RECOVERY";

export type BattleDomainEventType = keyof BattleDomainEventPayloadMap;

/**
 * `08_ドメインイベント.md`が定義するイベントの判別共用体。M3の19種別に加え、
 * M5（issue #20）が`ActionWaited`/`ActionReservationRemoved`を追加する。
 */
/**
 * `BattleDomainEventPayloadMap`の全種別を列挙する網羅レコード。`keyof`は型であって
 * 値ではないため、全種別を実行時に走査する検査—OpenAPIのイベントunionが全種別を
 * 宣言しているか（`API-OPENAPI-024`）—はこの表を正本にする。
 *
 * `Record<BattleDomainEventType, true>`なのでキーの過不足はコンパイルエラーになり、
 * 新しいイベント種別を足せばここも必ず更新される。かつて同じ強制関数を
 * `SUMMARY_EVENT_TYPE_INCLUSION`（SUMMARYへ含めるかの選別表）が兼ねていたが、
 * `SUMMARY`がイベントを返さなくなって選別自体が消えたため、網羅性の担保だけを
 * 目的とした表として定義元へ移した。
 */
export const BATTLE_DOMAIN_EVENT_TYPES: Readonly<Record<BattleDomainEventType, true>> = {
  BattleStarted: true,
  TurnStarted: true,
  ResourcesRecovered: true,
  ActionQueueCreated: true,
  ActionReservationRemoved: true,
  ActionQueueReordered: true,
  ActionStarted: true,
  ActionWaited: true,
  TargetsSelected: true,
  SkillUseStarting: true,
  SkillUseStarted: true,
  SkillUseCompleted: true,
  EffectStepStarting: true,
  EffectStepSkipped: true,
  EffectStepCompleted: true,
  RandomBranchSelected: true,
  EffectActionStarting: true,
  EffectActionCompleted: true,
  UnitBeingAttacked: true,
  UnitAttacked: true,
  HitConfirmed: true,
  EvasionActivated: true,
  BlindnessCheckResolved: true,
  EffectMissed: true,
  CriticalCheckResolved: true,
  DamageWillBeApplied: true,
  DamageCalculated: true,
  ShieldConsumed: true,
  SubUnitDamaged: true,
  HitPointReduced: true,
  DamageApplied: true,
  DamageConvertedToHeal: true,
  LinkedDamageGenerated: true,
  DamageRedirected: true,
  ReflectedDamageGenerated: true,
  LethalDamageSurvived: true,
  HealApplied: true,
  HealingTransferred: true,
  ContinuousDamageApplied: true,
  EffectMerged: true,
  UnitDefeated: true,
  ActionCompleting: true,
  ActionCompleted: true,
  CooldownStarted: true,
  CooldownReduced: true,
  CooldownCompleted: true,
  ChargeStarted: true,
  ChargeReleased: true,
  ChargeReleaseCompleted: true,
  ChargeReleaseInterrupted: true,
  ChargeCancelled: true,
  ChargeHeldByFreeze: true,
  TurnCompleting: true,
  TurnCompleted: true,
  BattleCompleted: true,
  ResourceChanged: true,
  ExtraGaugeOverflowDiscarded: true,
  PassiveActivated: true,
  PassiveResolved: true,
  PassiveInterrupted: true,
  MemoryTriggered: true,
  MemoryResolved: true,
  SkillUseInterrupted: true,
  RuntimeCounterChanged: true,
  RuntimeCounterReset: true,
  EffectApplied: true,
  EffectApplicationRejected: true,
  EffectiveEffectChanged: true,
  CombatStatChanged: true,
  ResourceCapacityChanged: true,
  EffectDurationReduced: true,
  StunDurationChanged: true,
  FreezeRemoved: true,
  EffectConsumptionChanged: true,
  EffectExpired: true,
  EffectRemoved: true,
  MarkerApplied: true,
  MarkerUpdated: true,
  MarkerRemoved: true,
  ExerciseScoreAccumulated: true,
  ExerciseScoreDeducted: true,
  UnitBroken: true,
  UnitRevived: true,
  FormationDefeated: true,
  FormationDeployed: true,
  FormationEnded: true,
};

export type BattleDomainEvent = {
  readonly [Type in BattleDomainEventType]: DomainEventEnvelope & {
    readonly eventType: Type;
    readonly payload: BattleDomainEventPayloadMap[Type];
  };
}[BattleDomainEventType];
