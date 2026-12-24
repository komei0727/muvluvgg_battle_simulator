import {
  createEffectActionDefinitionId,
  createSkillDefinitionId,
} from "../../domain/catalog/definitions/catalog-ids.js";
import type {
  DamageType,
  EffectImmunityCategory,
  SkillType,
  StatusKind,
} from "../../domain/catalog/definitions/catalog-enums.js";
import type { EffectActionKind } from "../../domain/catalog/definitions/effect-action-definition.js";
import {
  createActionId,
  createDomainEventId,
  createEffectInstanceId,
} from "../../domain/shared/event-ids.js";
import { createBattleUnitId } from "../../domain/shared/ids.js";
import type { PassiveTriggerEvent } from "./passive-activation.js";

/**
 * PSの契機イベントを、production の `trigger` が読む欄だけ埋めて組み立てる。
 *
 * PSは `eventType` / `sourceSelector` / `targetSelector` / `condition` の4点で
 * 候補化されるため、テスト側が用意すべきなのは「どの種別のイベントが、誰から誰へ
 * 発行されたか」と、条件が読む payload 欄だけである。ここを型付きの factory へ
 * 寄せることで、表の行は `unitDefeated({ unit: "ally:front" })` のように
 * **原文の契機をそのまま書ける**。
 *
 * 実イベントとの差: ターン境界（`TurnStarted`/`TurnCompleting`）は本来 `actionId` を
 * 持たない行動外のトップレベルイベントだが、このハーネスは行動envelopeの中で
 * 発行する。行動単位期間の初回減算除外（R-EFF-04）の扱いだけが実戦闘と異なり得る。
 * payload と発生源・対象の帰属は `battle.ts` の発行地点と同じ形に揃えてある。
 */

const SYNTHETIC_CAUSE_EVENT_ID = createDomainEventId("B_BEHAVIOUR:cause");
const SYNTHETIC_SKILL_ID = createSkillDefinitionId("SKL_TEST_TRIGGER_SOURCE");
const SYNTHETIC_ACTION_ID = createEffectActionDefinitionId("ACT_TEST_TRIGGER_SOURCE");

/**
 * 攻撃前観測（R-ATM-03）: 敵の攻撃の効果処理が始まる直前、対象ごとに1回。
 * `skillType` は「自身がアクティブスキルで攻撃される直前」を、`damageTypes` は
 * 「ENタイプの攻撃を受ける直前」を `EVENT_PAYLOAD` で読む trigger のために指定する。
 */
export function unitBeingAttacked(options: {
  readonly source: string;
  readonly target: string;
  readonly skillType?: SkillType;
  readonly damageTypes?: readonly DamageType[];
}): PassiveTriggerEvent<"UnitBeingAttacked"> {
  return {
    eventType: "UnitBeingAttacked",
    category: "TIMING",
    sourceUnitId: createBattleUnitId(options.source),
    targetUnitIds: [createBattleUnitId(options.target)],
    payload: {
      skillDefinitionId: SYNTHETIC_SKILL_ID,
      targetUnitId: createBattleUnitId(options.target),
      ...(options.skillType === undefined ? {} : { skillType: options.skillType }),
      damageTypes: options.damageTypes ?? ["PHYSICAL"],
    },
  };
}

/**
 * スキル使用の開始直前。`skillType` を条件に読むPSが多い。
 *
 * `isAttack` は省略時 `true`（攻撃AS）。「アクティブスキルで攻撃する前」のPSが
 * 攻撃を含まないASで発動しないこと（R-ATM-02）は `false` を渡して確かめる。
 *
 * 「自身がアクティブスキルで**攻撃する**前」を表すPSは、混乱（R-CFS-01）で対象が
 * 味方側へ反転しても発動しなければならないため、陣営ではなく `skillDefinitionId`
 * を条件に取る。その成立を作れるよう、契機の使用スキルIDを指定できる。
 */
export function skillUseStarting(options: {
  readonly actor: string;
  readonly targets: readonly string[];
  readonly skillType: SkillType;
  readonly skillDefinitionId?: string;
  readonly isAttack?: boolean;
}): PassiveTriggerEvent<"SkillUseStarting"> {
  const targetUnitIds = options.targets.map((id) => createBattleUnitId(id));
  return {
    eventType: "SkillUseStarting",
    category: "TIMING",
    sourceUnitId: createBattleUnitId(options.actor),
    targetUnitIds,
    payload: {
      skillDefinitionId:
        options.skillDefinitionId === undefined
          ? SYNTHETIC_SKILL_ID
          : createSkillDefinitionId(options.skillDefinitionId),
      skillType: options.skillType,
      isAttack: options.isAttack ?? true,
      actorUnitId: createBattleUnitId(options.actor),
      targetUnitIds,
      targetSelections: [],
      costResource: "AP",
      costAmount: 1,
    },
  };
}

/** スキル使用の完了。`skillDefinitionId` は {@link skillUseStarting} と同じ理由で指定できる。 */
export function skillUseCompleted(options: {
  readonly actor: string;
  readonly targets: readonly string[];
  readonly skillType: SkillType;
  readonly skillDefinitionId?: string;
  /** 既定は攻撃を含むスキル（{@link skillUseStarting}と同じ既定）。 */
  readonly isAttack?: boolean;
}): PassiveTriggerEvent<"SkillUseCompleted"> {
  const targetUnitIds = options.targets.map((id) => createBattleUnitId(id));
  return {
    eventType: "SkillUseCompleted",
    category: "FACT",
    sourceUnitId: createBattleUnitId(options.actor),
    targetUnitIds,
    // 完了したスキル使用は、その対象を順に処理し終えている。
    receivedBy: targetUnitIds,
    payload: {
      skillDefinitionId:
        options.skillDefinitionId === undefined
          ? SYNTHETIC_SKILL_ID
          : createSkillDefinitionId(options.skillDefinitionId),
      skillType: options.skillType,
      isAttack: options.isAttack ?? true,
      resolvedStepCount: 1,
      targetUnitIds,
    },
  };
}

/**
 * チャージ開始。実装は「このイベントには外部の対象がなく、チャージを開始した本人
 * 自身が観測対象である」として `targetUnitIds` へ本人を入れるため、ここでも同じ形にする。
 */
export function chargeStarted(options: {
  readonly actor: string;
  readonly skillDefinitionId: string;
}): PassiveTriggerEvent<"ChargeStarted"> {
  const actorUnitId = createBattleUnitId(options.actor);
  return {
    eventType: "ChargeStarted",
    category: "FACT",
    sourceUnitId: actorUnitId,
    targetUnitIds: [actorUnitId],
    payload: {
      actorUnitId,
      skillDefinitionId: createSkillDefinitionId(options.skillDefinitionId),
      startedActionId: createActionId("B_BEHAVIOUR:action:1"),
    },
  };
}

/**
 * ターン開始。`battle.ts` の発行地点と同じく `sourceUnitId`/`targetUnitIds` を
 * 持たない — ターン境界は特定のBattleUnitに帰属しないグローバルイベントである。
 * production Catalog の `sourceSelector`/`targetSelector: SELF` は「帰属先が
 * 存在しないため所有者自身の視点で成立する」ものとして候補化される
 * （`trigger-selector-evaluator.ts`）。保持者を帰属させた形を組み立てると、
 * 実戦闘では成立しない `ALLY`/`ENEMY`/`OTHER_ALLY` の契機表現を見逃す。
 */
export function turnStarted(options: {
  readonly turnNumber: number;
}): PassiveTriggerEvent<"TurnStarted"> {
  return {
    eventType: "TurnStarted",
    category: "FACT",
    payload: { turnNumber: options.turnNumber },
  };
}

/** ターン終了直前。{@link turnStarted} と同じく帰属先を持たない。 */
export function turnCompleting(options: {
  readonly turnNumber: number;
}): PassiveTriggerEvent<"TurnCompleting"> {
  return {
    eventType: "TurnCompleting",
    category: "TIMING",
    payload: { turnNumber: options.turnNumber },
  };
}

/** ユニットの戦闘不能。`defeatedBy` は `sourceSelector` の判定に使われる。 */
export function unitDefeated(options: {
  readonly unit: string;
  readonly defeatedBy: string;
}): PassiveTriggerEvent<"UnitDefeated"> {
  return {
    eventType: "UnitDefeated",
    category: "FACT",
    sourceUnitId: createBattleUnitId(options.defeatedBy),
    targetUnitIds: [createBattleUnitId(options.unit)],
    payload: {
      unitId: createBattleUnitId(options.unit),
      // 実戦闘では致命打のイベントIDが入る。候補検出は参照しないため合成値を使う。
      causeEventId: SYNTHETIC_CAUSE_EVENT_ID,
    },
  };
}

/** 会心判定の確定。`result` を条件に読むPSがある。 */
export function criticalCheckResolved(options: {
  readonly source: string;
  readonly target: string;
  readonly result: boolean;
}): PassiveTriggerEvent<"CriticalCheckResolved"> {
  return {
    eventType: "CriticalCheckResolved",
    category: "FACT",
    sourceUnitId: createBattleUnitId(options.source),
    targetUnitIds: [createBattleUnitId(options.target)],
    payload: {
      mode: "NORMAL",
      baseCriticalRate: options.result ? 1 : 0,
      effectiveCriticalRate: options.result ? 1 : 0,
      result: options.result,
    },
  };
}

/**
 * 効果の付与。付与された効果の分類（`categories`）を条件に読むPSの契機。
 * `statusKind` は `APPLY_STATUS` 由来の付与だけが持つ欄で、「凍結が付与された際」
 * のように状態異常の種別まで絞るtriggerが読む。
 */
export function effectApplied(options: {
  readonly source: string;
  readonly target: string;
  readonly effectKind: EffectActionKind;
  readonly categories: readonly EffectImmunityCategory[];
  readonly magnitude?: number;
  readonly statusKind?: StatusKind;
}): PassiveTriggerEvent<"EffectApplied"> {
  return {
    eventType: "EffectApplied",
    category: "FACT",
    sourceUnitId: createBattleUnitId(options.source),
    targetUnitIds: [createBattleUnitId(options.target)],
    payload: {
      effectInstanceId: createEffectInstanceId("B_BEHAVIOUR:effect:0"),
      effectActionDefinitionId: SYNTHETIC_ACTION_ID,
      sourceUnitId: createBattleUnitId(options.source),
      targetUnitId: createBattleUnitId(options.target),
      duplicate: false,
      kindKey: SYNTHETIC_ACTION_ID,
      effectKind: options.effectKind,
      categories: options.categories,
      magnitude: options.magnitude ?? 0,
      linkedEffectGroupId: null,
      ...(options.statusKind === undefined ? {} : { statusKind: options.statusKind }),
    },
  };
}

/**
 * PS 1件の発動。「自身がパッシブスキルをN回使用するたびに」を数えるPSの契機。
 * 実装は`PassiveResolved`と同じく対象を持たないため`targetUnitIds`を設定しない。
 */
export function passiveActivated(options: {
  readonly actor: string;
  readonly skillDefinitionId: string;
}): PassiveTriggerEvent<"PassiveActivated"> {
  const actorUnitId = createBattleUnitId(options.actor);
  return {
    eventType: "PassiveActivated",
    category: "FACT",
    sourceUnitId: actorUnitId,
    payload: {
      actorUnitId,
      skillDefinitionId: createSkillDefinitionId(options.skillDefinitionId),
      ppBefore: 1,
      ppAfter: 0,
      exBefore: 0,
      exAfter: 1,
      triggerEventId: SYNTHETIC_CAUSE_EVENT_ID,
    },
  };
}

/**
 * PS 1件の解決完了。「味方のパッシブスキル発動後」を契機に持つPSが読む。
 * `receivedBy`はそのPSが実際に効果を処理した対象（「そのPSを受けた」ユニット）。
 */
export function passiveResolved(options: {
  readonly actor: string;
  readonly skillDefinitionId: string;
  readonly resolvedStepCount?: number;
  readonly receivedBy?: readonly string[];
}): PassiveTriggerEvent<"PassiveResolved"> {
  return {
    ...(options.receivedBy === undefined
      ? {}
      : { receivedBy: options.receivedBy.map((id) => createBattleUnitId(id)) }),
    eventType: "PassiveResolved",
    category: "FACT",
    sourceUnitId: createBattleUnitId(options.actor),
    // PS解決は対象を持つとは限らないため、実装は`targetUnitIds`を設定しない。
    // production Catalogの`targetSelector: SELF`はこの「帰属先を持たない」ことに
    // 依拠して成立する（`trigger-selector-evaluator.ts`）ので、ここでも省く。
    payload: {
      actorUnitId: createBattleUnitId(options.actor),
      skillDefinitionId: createSkillDefinitionId(options.skillDefinitionId),
      resolvedStepCount: options.resolvedStepCount ?? 1,
    },
  };
}

/**
 * ダメージ適用の完了を契機とするPSは、**契機イベントを合成せず実ダメージ
 * pipelineに出させる**（{@link RealDamageTrigger}）。`DamageApplied` payload の
 * `skillType`／`hitPointDamage` のような欄は実装が載せて初めて存在し、手組みの
 * payloadでは「条件が読む欄が実際には空である」種類の欠落を検出できないためである
 * （`SkillUseStarting` の `skillType` 欠落がまさにこの形で見逃されていた）。
 * 反撃系（`DAMAGE_RECEIVED_RATIO`）が読む「同じ解決スコープ内で直前に確定した
 * DAMAGE結果」も、実pipelineを通さなければ存在しない。
 */
export interface RealDamageTrigger {
  readonly kind: "REAL_DAMAGE";
  /** 攻撃側。`sourceSelector` の判定に使われる。 */
  readonly from: string;
  readonly to: string;
  /** 攻撃側のスキル種別。`EVENT_PAYLOAD field: "skillType"` を読む条件が参照する。 */
  readonly skillType: SkillType;
  /** `SKILL_POWER` の倍率。既定の1は「攻撃力 - 防御力」そのもの。 */
  readonly power?: number;
  /**
   * 契機として流すイベント種別。既定は `DamageApplied`。`UnitBeingAttacked` は
   * 「自身がアクティブスキルで攻撃される直前」を表すtriggerのために選ぶ — この
   * payloadの `skillType` も実装が載せて初めて存在するため、実pipelineに出させる。
   */
  readonly event?: "DamageApplied" | "HitPointReduced" | "UnitBeingAttacked" | "UnitAttacked";
}

/** 実ダメージpipelineが発行する `DamageApplied`／`HitPointReduced` を契機にする。 */
export function realDamage(options: Omit<RealDamageTrigger, "kind">): RealDamageTrigger {
  return { kind: "REAL_DAMAGE", ...options };
}

/** 「攻撃された後」の契機。実ダメージpipelineの攻撃が終わった後の `UnitAttacked` を流す。 */
export function realAttack(options: Omit<RealDamageTrigger, "kind" | "event">): RealDamageTrigger {
  return realDamage({ ...options, event: "UnitAttacked" });
}

/**
 * 効果の付与を契機とするPSも、{@link RealDamageTrigger} と同じ理由で**契機イベントを
 * 合成せず実 EffectAction 解決に出させる**。`EffectApplied` payload の
 * `effectKind`／`categories`／`statusKind` は付与サービスが分類器を通して初めて
 * 載る欄であり、{@link effectApplied} の手組み payload では「実装が実際にどう
 * 分類したか」を確かめられない — 状態異常が `DEBUFF` と `STATUS` の**両方**を
 * 受け取ること（R-STS-01）や、`APPLY_STATUS` でも有利な効果（ステルス）は
 * `STATUS` を受け取らないことは、この欄にしか現れない。
 *
 * 付与は実 production の `EffectActionDefinition` を実 resolver
 * （`applyEffectActionGroups`）へ通すため、`APPLY_STATUS` の気絶・凍結が専用の
 * 付与サービスへ分岐することも含めて実戦闘と同じ経路になる。契機の付与自身が
 * 起こした変化は観測の基準線へ繰り込む（PSが起こした変化と混ざらない）。
 */
export interface RealEffectApplicationTrigger {
  readonly kind: "REAL_EFFECT_APPLICATION";
  /** 付与する production EffectAction。効果量は実 Formula 評価に任せる。 */
  readonly effectActionDefinitionId: string;
  /** 付与する側。`EffectApplied.sourceUnitId` になり `sourceSelector` が読む。 */
  readonly from: string;
  /** 付与される側。`targetSelector` が読む。 */
  readonly to: string;
}

/** 実 EffectAction 解決が発行する `EffectApplied` を契機にする。 */
export function realEffectApplication(
  options: Omit<RealEffectApplicationTrigger, "kind">,
): RealEffectApplicationTrigger {
  return { kind: "REAL_EFFECT_APPLICATION", ...options };
}

/** HP減少。HP割合を条件に読むPSの契機。 */
export function hitPointReduced(options: {
  readonly source: string;
  readonly target: string;
  readonly damage: number;
  readonly hpBefore: number;
}): PassiveTriggerEvent<"HitPointReduced"> {
  return {
    eventType: "HitPointReduced",
    category: "FACT",
    sourceUnitId: createBattleUnitId(options.source),
    targetUnitIds: [createBattleUnitId(options.target)],
    payload: {
      effectActionDefinitionId: SYNTHETIC_ACTION_ID,
      hitIndex: 1,
      targetUnitId: createBattleUnitId(options.target),
      hitPointDamage: options.damage,
      hpBefore: options.hpBefore,
      hpAfter: options.hpBefore - options.damage,
    },
  };
}

/**
 * 継続ダメージ（毒・炎上・固定）の発火。`HitPointReduced` と同じく `hpBefore`／`hpAfter`
 * を持ち、HP割合の閾値を跨いだことを条件に読むPSの契機になる。吸収・切り捨ての欄は
 * 素通し（全量がHPへ通った）で埋める。
 */
export function continuousDamageApplied(options: {
  readonly source: string;
  readonly target: string;
  readonly damage: number;
  readonly hpBefore: number;
  readonly kind?: "FIXED" | "BURN" | "POISON";
}): PassiveTriggerEvent<"ContinuousDamageApplied"> {
  const targetUnitId = createBattleUnitId(options.target);
  return {
    eventType: "ContinuousDamageApplied",
    category: "FACT",
    sourceUnitId: createBattleUnitId(options.source),
    targetUnitIds: [targetUnitId],
    payload: {
      effectInstanceId: createEffectInstanceId("EFFECT_INSTANCE_TEST_CONTINUOUS_DAMAGE"),
      effectActionDefinitionId: SYNTHETIC_ACTION_ID,
      continuousDamageKind: options.kind ?? "POISON",
      damageType: "PHYSICAL",
      targetUnitId,
      snapshotAttack: options.damage,
      formulaResult: options.damage,
      burnStackMultiplier: 1,
      cappedBySnapshotAttack: false,
      calculatedDamage: options.damage,
      typedShieldAbsorbed: 0,
      untypedShieldAbsorbed: 0,
      subUnitAbsorbed: 0,
      discardedDamage: 0,
      hitPointDamage: options.damage,
      hpBefore: options.hpBefore,
      hpAfter: options.hpBefore - options.damage,
      defeated: options.hpBefore - options.damage <= 0,
    },
  };
}
