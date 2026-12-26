import type { ChainNotification } from "../../events/marker-reduction-notice.js";
import type { DamageExecutionRecord } from "../../combat/damage-execution-record.js";
import type { BattleDefinitions } from "../../model/battle-definitions.js";
import type { ExerciseRuntime } from "../../model/exercise-runtime.js";
import type { ResolveBreakHook } from "../../events/break-resolution.js";
import { withExerciseResolution } from "../../effects/break-resolution-service.js";
import type { ResolvedBinding } from "../../skill/skill-resolution-service.js";
import type {
  ActionId,
  AttackId,
  DomainEventId,
  ResolutionScopeId,
  SkillUseId,
} from "../../../shared/event-ids.js";
import type { EventRecorder } from "../../events/event-recorder.js";
import type { BattleDomainEvent, TargetSelectionOwner } from "../../events/domain-event.js";
import type {
  SkillDefinitionId,
  TargetBindingId,
} from "../../../catalog/definitions/catalog-ids.js";
import type { TriggerContext } from "../../targeting/target-selection-policy.js";
import type { TriggerEventPayload } from "../../targeting/trigger-event-payload.js";
import type { SkillType } from "../../../catalog/definitions/catalog-enums.js";
import type { DamageResultRegistry } from "../../skill/formula-evaluator.js";
import type {
  FollowUpAttackCapture,
  SubUnitAdditionLedger,
} from "../../combat/damage-event-context.js";
import type { RandomSource } from "../../../ports/random-source.js";
import { DomainValidationError } from "../../../shared/errors.js";
import type { MarkerSource } from "../../model/marker-state.js";
import { isDefeated, type BattleUnit } from "../../model/battle-unit.js";
import type { BattleUnitId } from "../../../shared/ids.js";
import type { Side } from "../../../shared/side.js";
import {
  createMemoryResolutionSource,
  type ResolutionSource,
} from "../../targeting/target-selection-policy.js";
import type { AttackExecutionTracker } from "../attack-execution.js";
import { requireUnit } from "../action-resolution-shared.js";
import type { ExpirationSeed } from "../../effects/duration-expiry-service.js";

/**
 * `resolveSkillOrder`/`resolveChargeReleaseOrder`が計画した`EffectSequencePlan`を
 * 解決するために共有される因果関係コンテキスト。`action-skill-use-resolver.ts`
 * （AS/EX使用、チャージ発動）と`passive-activation-service.ts`（PS発動）の両方が
 * 使う。両者の間で循環importを起こさないよう、`applyEffectActionGroups`自体は
 * 独立した`effect-action-group-resolver.ts`へ置く。
 */
export interface EffectActionGroupContext {
  readonly definitions: BattleDefinitions;
  /**
   * 使用者（AS/EXの実行者、PSの所有者）。R-MEM-04: Memory の
   * `triggeredEffects` 解決だけは使用者BattleUnitを持たないため`undefined`に
   * なり、代わりに`sourceSide`（Memoryを指定した陣営）を持つ。使用者を必要と
   * するEffectAction（DAMAGE・`SKILL_SOURCE`を参照するFormula・回復転送先など）は
   * `requireActorUnit`が明確に拒否する（Catalog整合性検証／preflightが本来
   * ここへ到達させない）。
   */
  readonly actorUnitId?: BattleUnitId;
  /** R-MEM-04: Memory由来の解決だけが持つ発生源陣営（`08_ドメインイベント.md`「Memoryイベントは`sourceUnitId`を持たず、`sourceSide`を持つ」）。 */
  readonly sourceSide?: Side;
  readonly random: RandomSource;
  readonly recorder: EventRecorder;
  readonly turnNumber: number;
  readonly cycleNumber: number;
  /** PSがターン開始・終了など行動外のトップレベルイベントから発動した場合は`undefined`。 */
  readonly actionId?: ActionId;
  readonly skillUseId: SkillUseId;
  readonly actionScope: ResolutionScopeId;
  readonly rootEventId: DomainEventId;
  readonly parentEventId: DomainEventId;
  /**
   * R-MEM-04: Memory の `triggeredEffects` はSkillに属さないため
   * `undefined`。参照するのはDAMAGE経路（`DamageEventContext`・`EffectMissed`）
   * だけであり、その経路は使用者BattleUnitも必要とするため
   * （`requireActorUnit`）Memoryからは到達しない。
   */
  readonly skillDefinitionId?: SkillDefinitionId;
  /** R-MEM-04: Memory由来の解決だけが持つ、`TargetsSelected`へ載せる効果の持ち主。 */
  readonly memoryEffect?: TargetSelectionOwner;
  /**
   * FACT/TIMINGイベント確定直後にPS即時連鎖を解決するフック
   * （未指定ならPS解決を行わない）。`applyDamageAction`/`applyCooldownManipulationAction`
   * のヒット単位フックへそのまま素通しされる。step/action単位のイベントに
   * ついては`applyEffectActionGroups`（同期API）だけがこれを使う —
   * `resolveEffectSequencePlan`（PSのEffectSequence自身の解決が`yield*`で
   * 委譲するgenerator）はこのフィールドを無視し、代わりに`PassiveChainResolver`が
   * `yield`されたイベントから連鎖を解決する。
   */
  readonly onFactEventForPassiveChain?: (
    event: ChainNotification,
    units: readonly BattleUnit[],
  ) => readonly BattleUnit[];
  /**
   * R-EFF-09: このEffectSequenceで直近に試みた`SKILL_USE`範囲の`PARENT`の付与結果。
   * キーは`linkedGroupGrantKey`（グループと保持者）、値は付与できた付与分の識別子、
   * 付与できなかった（`stack.max`到達・`KEEP_EXISTING`など）場合は`null`。後続の`CHILD`は
   * これを見て、付与されなかった付与分の子を先の付与分へ紐づけずにスキップする。
   * `resolveEffectSequencePlan`がEffectSequenceごとに新規生成する。
   */
  readonly linkedGroupGrants?: Map<string, string | null>;
  /**
   * R-SKL-08: `DAMAGE_DEALT_RATIO`/`DAMAGE_RECEIVED_RATIO`
   * が参照する「同じ解決スコープ内の直前DAMAGE結果」を保持する共有registry。
   * 呼び出し側（`action-skill-use-resolver.ts`/`action-charge-resolver.ts`）が
   * 1解決スコープ（1行動）ごとに新規生成し、`PassiveActivationRuntime`経由の
   * PS連鎖もこの同じインスタンスを使い回す。未指定ならこのFormulaを持つ
   * EffectActionは`FormulaEvaluator`が明確な例外で拒否する。
   */
  readonly damageResults?: DamageResultRegistry;
  /**
   * R-FUP-01（Issue #474）: 追撃（攻撃ライダー）の捕捉。AS/EXスキル使用とチャージ解放
   * だけがスキル使用ごとに1つ渡し、DAMAGE経路（`resolveDamage`→`applyDamageActionSteps`）
   * が書き込む。PS/Memory自身のEffectSequence解決は渡さない（追撃の相乗り対象外）。
   */
  readonly followUpAttackCapture?: FollowUpAttackCapture;
  /**
   * このEffectSequenceで進行中の攻撃。`resolveEffectSequencePlan`がEffectSequenceごとに
   * 新規生成する。攻撃の定義を持たない手組みの計画では省略される。
   */
  readonly attackExecutions?: AttackExecutionTracker;
  /**
   * R-HIT-03: このEffectSequenceで次に暗闇を判定する効果の番号（0始まり）。暗闇1件ごとの
   * 判定結果とMISSの記録を、同じ番号で結び付ける。
   */
  readonly blindnessCheckCounter?: { next: number };
  /**
   * R-SUB-02: このEffectSequence（1スキル使用）のサブユニット追加ヒット台帳。
   * `resolveEffectSequencePlan`がEffectSequenceごとに新規生成する。
   */
  readonly subUnitAdditions?: SubUnitAdditionLedger;
  /**
   * R-EFF-07＋R-SUB-02: スキル使用の中で、各DAMAGEが消費して0にした効果の失効をDAMAGE区間の
   * 終わり（最後のDAMAGEと保留した追加ヒットの解決後、追撃の前）まで待たせる失効
   * （`finalizeConsumedEffectDurations`がここへ移す）。使い切った効果を同じスキル使用の後続の
   * DAMAGE・追加ヒットにも効かせるためである。`resolveEffectSequencePlan`がEffectSequenceごとに
   * 新規生成する。追撃はライダーごとに別の攻撃のため、追撃が使い切った効果はここへ預けない。
   * 例外は攻撃側の与ダメージ補正で、追撃まで効かせるため追撃の後まで残す（R-DMG-10）。
   */
  readonly heldAttackConsumptions?: ExpirationSeed[];
  /**
   * R-DMG-10: このスキル使用の攻撃と追撃が`NEXT_OUTGOING_ATTACK`で消費した攻撃側の与ダメージ
   * 補正（`instanceKeyOf`）。追撃は元の攻撃と合わせて1回と数えるため、ここにあるものを
   * 改めて消費しない。`resolveEffectSequencePlan`がEffectSequenceごとに新規生成する。
   */
  readonly consumedOutgoingModifierKeys?: Set<string>;
  /**
   * R-INT-01 #5＋R-SUB-02: 本体のヒットを終え、自身の追加ヒットの解決を待つDAMAGE参照
   * （待ち始めた順）。追加ヒットは元攻撃の一部のため、致死耐えの精算（回数の消費・攻撃後の
   * 回復）は最後の1件が終わるか、残りが起こらないと決まるまで待つ（`attack-settlement.ts`）。
   */
  readonly heldAttackScopes?: AttackConsumptionScope[];
  /**
   * R-TEX-02: Battleが所有する演習状態。戦闘モードが`TACTICAL_EXERCISE`のときだけ
   * 呼び出し側（行動resolver・`PassiveActivationRuntime`）が渡し、DAMAGE経路が
   * `DamageEventContext.exercise`としてダメージ適用の最深部まで運ぶ。
   */
  readonly exercise?: ExerciseRuntime;
  /**
   * R-LNK-01/02（DMG-007）: このEffectSequenceが解決済みの
   * TargetBinding。`APPLY_DAMAGE_LINK.linkTo`の`BINDING`をリンク先ユニットへ
   * 解決するためだけに使う（`resolveEffectSequencePlan`が`plan.resolvedBindings`
   * から必ず設定するため、実resolverでは常に存在する）。EffectAction単位の解決へ
   * bindingを届ける唯一の経路である — EffectActionハンドラは
   * `EffectSequencePlan`を受け取らないためである。
   */
  readonly resolvedBindings?: ReadonlyMap<TargetBindingId, ResolvedBinding>;
  /**
   * CAP_TRIGGER_CONTEXT（RES-005）: このPSを発動させた原因イベントの
   * 発生源・対象の`BattleUnitId`。`TargetReference.kind: TRIGGER_SOURCE`/
   * `TRIGGER_TARGET`（DEFERRED stepのJIT解決、`resolveRawStep`）と、
   * `FormulaSourceReference.kind: TRIGGER_SOURCE`/`TRIGGER_TARGET`
   * （`APPLY_STAT_MOD`等のFormula評価）の両方がこれを参照する。AS/EX使用や
   * 行動外トップレベルイベントから解決する場合は原因イベントが存在しないため
   * `undefined`のまま素通しする。
   *
   * `BattleUnit`そのものではなくIDだけを保持する — 先行する
   * EffectActionや`EffectActionStarting`起点の子PS連鎖が対象のHP・combatStats
   * を変更した後も、Formula評価やDAMAGE解決の各時点で`box.units`/`working`から
   * 都度引き直すことで、古いスナップショットを読まないようにするため。
   */
  readonly triggerSourceUnitId?: BattleUnitId;
  readonly triggerTargetUnitIds?: readonly BattleUnitId[];
  /** R-PS-04（`TRIGGER_PRIMARY_TARGET`）: 契機のスキル使用が実際に処理した対象（処理順）。 */
  readonly triggerProcessedTargetUnitIds?: readonly BattleUnitId[];
  /**
   * CAP_TRIGGER_PAYLOAD_IN_RESOLUTION（M7-001D）: このPSを発動
   * させた原因イベント自身の`payload`。`ACTION.stepCondition`/`BRANCH.condition`
   * の`EVENT_PAYLOAD`（`evaluateEffectStepCondition`）だけが参照する。
   * `triggerSourceUnitId`/`triggerTargetUnitIds`と同じ理由でAS/EX使用や
   * 行動外トップレベルイベントからの解決では`undefined`のまま素通しする。
   */
  readonly triggerEventPayload?: TriggerEventPayload;
  /**
   * R-SKL-06 #4a: このPSを発動させたスキル使用（契機イベントの`skillUseId`）が
   * 1ヒット以上命中させた元の対象（肩代わり・引き寄せの向け直し前）。`hitCondition.scope:
   * TRIGGER_SKILL_USE`だけが参照する。契機がスキル使用に属さない場合、AS/EX使用、
   * Memory由来の解決では`undefined`のままで、その条件は常に不成立になる。
   */
  readonly triggerSkillUseHitUnitIds?: ReadonlySet<BattleUnitId>;
  /**
   * R-SKL-08（`TRIGGER_SKILL_USE_DAMAGE_*`）: このPSを発動させた原因イベントが属する
   * スキル使用の`SkillUseId`。元攻撃全体で与えた・受けたダメージの合計を引く鍵になる。
   * AS/EX使用・Memory由来の解決や、スキル使用に属さない契機では`undefined`。
   */
  readonly triggerSkillUseId?: SkillUseId;
}

/**
 * `EffectSequencePlan`の解決中の`units`最新状態を、
 * generatorのyield/resume境界をまたいで共有するための可変箱
 * （`PassiveActivationRuntime.units`と同じ役割）。子PSがこの解決の途中で
 * 発動してunitsを書き換えた場合、次のyield再開時にその変更を反映できる
 * ようにする（generatorの`.next(value)`引数は`PassiveChainResolver`側が使わない
 * ため、closure越しの共有可変状態として持つ）。
 */
export interface UnitsBox {
  units: readonly BattleUnit[];
}

/**
 * `PassiveChainResolver`が期待する`PassiveActivationStep`
 * （`triggering/resolve-passive-chain.ts`）と同型だが、`TriggerCandidateEvent`
 * ではなく完全な`BattleDomainEvent`を運ぶ。`passive-activation-service.ts`が
 * `toTriggerEvent`で変換しながら`PassiveChainResolver`へそのまま`yield`できる。
 */
export type EffectResolutionStep =
  | { readonly kind: "TIMING_EVENT"; readonly event: BattleDomainEvent }
  | { readonly kind: "EFFECT_RESOLVED"; readonly events: readonly ChainNotification[] };

/**
 * `effects/`・`combat/`の各サービスが共通で要求するイベント因果context。
 * `parentEventId`はサービスごとに引数で受けるものと、この形へ含めるものが
 * あるため、必要な呼び出し側だけがスプレッドで重ねる。
 */
export interface EffectResolutionEventContext {
  readonly recorder: EventRecorder;
  readonly turnNumber: number;
  readonly cycleNumber: number;
  readonly actionId?: ActionId;
  readonly skillUseId: SkillUseId;
  /** `timeLimit.countTriggerSkillUse`: PSを発動させた原因イベントが属するスキル使用。 */
  readonly triggerSkillUseId?: SkillUseId;
  readonly resolutionScopeId: ResolutionScopeId;
  readonly rootEventId: DomainEventId;
  /**
   * R-TEX-03: 効果の付与・失効・解除に伴うR-STA-04再計算がHP上限を下げ、演習の敵の
   * 現在HPが0へ切り下げられる経路（`resource-capacity-recalculation-service.ts`）用。
   * `exercise`と`resolveBreak`は必ず組で運ぶ — 片方だけが伝播すると、その経路でだけ
   * 敵が戦闘不能として観測される（`requireResolveBreak`が実行時に検出する）。
   */
  readonly exercise: ExerciseRuntime | undefined;
  readonly resolveBreak: ResolveBreakHook | undefined;
  /** R-EFF-09: `EffectActionGroupContext.linkedGroupGrants`を付与サービスへ素通しする。 */
  readonly linkedGroupGrants?: Map<string, string | null>;
}

/**
 * PSがターン開始・終了など行動外から発動した場合は`actionId`自体を持たない。
 *
 * R-TEX-03: 演習では`BreakResolutionService`のhookをここで（`withExerciseResolution`）**一度だけ**組み立てる。
 * `effects/`の除去・再計算経路（`LinkedGroupCascadeContext`→`RecalculateContext`→
 * `ResourceCapacityRecalculateContext`）はこのコンテキストを素通しで受け取るため、
 * 個々の呼び出し側が配線を思い出す必要が無い。
 */
export function eventContextOf(context: EffectActionGroupContext): EffectResolutionEventContext {
  const base = {
    recorder: context.recorder,
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
    skillUseId: context.skillUseId,
    ...(context.triggerSkillUseId !== undefined
      ? { triggerSkillUseId: context.triggerSkillUseId }
      : {}),
    resolutionScopeId: context.actionScope,
    rootEventId: context.rootEventId,
    ...(context.linkedGroupGrants !== undefined
      ? { linkedGroupGrants: context.linkedGroupGrants }
      : {}),
  };
  return withExerciseResolution(base, context.exercise, context.definitions.effectActions);
}

/**
 * R-MEM-04: 使用者BattleUnitを持たないMemory由来の解決
 * （`context.actorUnitId === undefined`）と、通常のSkill/PS解決の差を1か所へ閉じ込める
 * ためのアクセサ群。
 */
export function findActorUnit(
  context: EffectActionGroupContext,
  box: UnitsBox,
): BattleUnit | undefined {
  return context.actorUnitId === undefined
    ? undefined
    : requireUnit(box.units, context.actorUnitId);
}

/**
 * 使用者BattleUnitを必要とするEffectAction（DAMAGE、`SKILL_SOURCE`を参照する
 * Formula、回復転送先など）から呼ぶ。Memory由来の解決では黙って別のユニットへ
 * すり替えず、`14_Catalog定義スキーマ.md`/R-MEM-04が要求する「Catalog検証または
 * preflightで拒否する」と同じ理由の明確なエラーにする。
 */
export function requireActorUnit(context: EffectActionGroupContext, box: UnitsBox): BattleUnit {
  const actor = findActorUnit(context, box);
  if (actor === undefined) {
    throw new DomainValidationError(
      "effectAction",
      "this EffectAction requires a source BattleUnit, which Memory triggeredEffects do not have (R-MEM-04; Catalog integrity/preflight should reject such a Memory definition)",
    );
  }
  return actor;
}

/**
 * R-SKL-01「使用者が戦闘不能になった場合、未解決効果を中断する」の判定。Memory
 * 由来の解決には中断契機になる使用者が存在しない（R-MEM-01「Memory
 * triggeredEffects はPP、クールタイム、先制攻撃、1解決スコープ1回制限を持たない」
 * と同じく、使用者不在に由来する差分）ため常に`false`を返す。
 */
export function isActorDefeated(context: EffectActionGroupContext, box: UnitsBox): boolean {
  const actor = findActorUnit(context, box);
  return actor !== undefined && isDefeated(actor);
}

/**
 * 対象解決（`skill-resolution-service.ts`/`target-selection-policy.ts`）へ渡す
 * 発生源。通常は使用者BattleUnit、Memory由来（R-MEM-04）ではsource sideだけを
 * 持つ{@link MemoryResolutionSource}。
 */
export function resolutionSourceOf(
  context: EffectActionGroupContext,
  box: UnitsBox,
): ResolutionSource {
  const actor = findActorUnit(context, box);
  if (actor !== undefined) {
    return actor;
  }
  if (context.sourceSide === undefined) {
    throw new DomainValidationError(
      "effectAction",
      "resolving targets requires either an actor BattleUnit or a Memory source side (R-MEM-04)",
    );
  }
  return createMemoryResolutionSource(context.sourceSide);
}

/** DAMAGE経路が要求する所属Skill。Memory由来の解決には存在しない（R-MEM-04）。 */
export function requireSkillDefinitionId(context: EffectActionGroupContext): SkillDefinitionId {
  if (context.skillDefinitionId === undefined) {
    throw new DomainValidationError(
      "effectAction",
      "this EffectAction requires an owning SkillDefinition, which Memory triggeredEffects do not have (R-MEM-04)",
    );
  }
  return context.skillDefinitionId;
}

/**
 * R-CFS-02（DMG-009）: このEffectActionを解決しているスキルの種別。
 * 混乱は「アクティブスキルで攻撃する際」だけに働くため、`combat/`が読む
 * `DamageEventContext.skillType`をここで解決して渡す（`combat/`はCatalogの
 * `skillDefinitions`マップへ到達できない、module境界）。Memory由来の解決
 * （`skillDefinitionId`を持たない）と、Catalogに載っていない合成スキルでは
 * `undefined`になり、その場合は混乱を適用しない。
 */
export function skillTypeOf(context: EffectActionGroupContext): SkillType | undefined {
  if (context.skillDefinitionId === undefined) {
    return undefined;
  }
  return context.definitions.skillDefinitions.get(context.skillDefinitionId)?.skillType;
}

/** 対象と条件の解決に渡す契機の文脈。ステップの種類によらず、同じ契機情報を渡す。 */
export function triggerContextOf(context: EffectActionGroupContext): TriggerContext {
  return {
    ...(context.triggerSourceUnitId !== undefined
      ? { triggerSourceUnitId: context.triggerSourceUnitId }
      : {}),
    ...(context.triggerTargetUnitIds !== undefined
      ? { triggerTargetUnitIds: context.triggerTargetUnitIds }
      : {}),
    ...(context.triggerProcessedTargetUnitIds !== undefined
      ? { triggerProcessedTargetUnitIds: context.triggerProcessedTargetUnitIds }
      : {}),
    ...(context.triggerEventPayload !== undefined
      ? { triggerEventPayload: context.triggerEventPayload }
      : {}),
  };
}

/** イベントエンベロープ／payloadの発生源（`08_ドメインイベント.md`「Memory由来イベントは`sourceSide`を持つ」）。 */
export function sourceEnvelopeOf(
  context: EffectActionGroupContext,
): { readonly sourceUnitId: BattleUnitId } | { readonly sourceSide: Side } | Record<string, never> {
  if (context.actorUnitId !== undefined) {
    return { sourceUnitId: context.actorUnitId };
  }
  return context.sourceSide !== undefined ? { sourceSide: context.sourceSide } : {};
}

/** `AppliedEffect`/`MarkerState`の付与元（`GrantEffectRequest.sourceUnitId`/`sourceSide`）。 */
export function grantSourceOf(
  context: EffectActionGroupContext,
): { readonly sourceUnitId: BattleUnitId } | { readonly sourceSide: Side } | Record<string, never> {
  if (context.actorUnitId !== undefined) {
    return { sourceUnitId: context.actorUnitId };
  }
  return context.sourceSide !== undefined ? { sourceSide: context.sourceSide } : {};
}

/**
 * `MarkerState`はR-EFF-10の付与分ごとに付与者を必ず1つ持つ（`MarkerSource`のexactly-one
 * union）。スキル解決は`actorUnitId`を、Memory解決（R-MEM-04）は`sourceSide`を必ず持つ
 * ため実際には両方欠落しないが、`grantSourceOf`の型はそれを保証しない。付与元不明の
 * Markerを黙って作らないよう、この境界で明確に拒否する。
 */
export function requireMarkerSource(context: EffectActionGroupContext): MarkerSource {
  if (context.actorUnitId !== undefined) {
    return { sourceUnitId: context.actorUnitId };
  }
  if (context.sourceSide !== undefined) {
    return { sourceSide: context.sourceSide };
  }
  throw new DomainValidationError(
    "effectActionGroupContext",
    "APPLY_MARKER requires either an actor BattleUnit or a Memory source side (R-EFF-10 MarkerState always records its latest granter)",
  );
}

/**
 * R-EFF-07: 1回の攻撃（1 DAMAGE EffectAction参照の全対象・全ヒット）の間で共有する
 * `NEXT_*_ATTACK`消費の状態。ACTION stepは対象ごとに`actions`を並べて解決するため、
 * 同じ攻撃が複数の適用（対象）にまたがり、別のDAMAGE（別の攻撃）の適用と交互に進む。
 *
 * 消費で0になったインスタンスは、それを消費した攻撃の全適用が終わるまで失効させず
 * （肩代わりで同じ保持者が同じ攻撃を何度受けても効く）、その間は消費していない攻撃からは
 * 見えなくする（`suspendedEffectInstanceIdsFor`）。失効は、そのインスタンスを消費した
 * 攻撃のうち最後に終わったものの終了時に行う。
 */
export interface AttackConsumptionScope extends DamageExecutionRecord {
  /** このDAMAGE参照が属する攻撃。まだ始まっていない・攻撃の定義を持たないなら`undefined`。 */
  attackId: AttackId | undefined;
  /** この攻撃で既に1回分消費したインスタンス（`保持ユニット|インスタンスID`）。 */
  readonly consumedInstanceKeys: Set<string>;
  /** 消費で0になり、失効を待っているインスタンス。 */
  readonly pendingExpirySeeds: ExpirationSeed[];
  /** 同じstepで解決する攻撃（自身を含む）。失効の引き継ぎと非表示の判定に使う。 */
  readonly siblings: AttackConsumptionScope[];
  finished: boolean;
}
