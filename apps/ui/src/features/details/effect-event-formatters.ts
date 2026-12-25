// M7-009（Issue #182）: 「M7 効果・状態異常・
// 回復拡張」。回復・効果ライフサイクル・状態異常・命中判定のイベント。共通の型・helperは
// `event-presentation.ts`が持つ（formatter群の各ファイル間で循環importを避けるため）。
import { eventSequenceOf, labelerFor, resolveDisplayName } from "./event-presentation.js";
import { SOURCE_FORMATION_ENDED_LABEL } from "../../entities/combined-exercise.js";
import { isRecord } from "../../lib/unknown-narrowing.js";
import {
  classifyEffectAppliedFormat,
  classifyEffectRejectionFormat,
  classifyMarkerRemovalFormat,
  type EffectClassification,
} from "./effect-log-format.js";
import type { EventFormatter, EventPresentation, RosterIndex } from "./event-presentation.js";
import type { BattleLogEventResponse } from "../../shared/api/api-contract.js";
import type { EffectGrantLabelInput, EffectLabeler } from "../../lib/effect-display-label.js";

// 付与元はユニット(sourceUnitId)か陣営(sourceSide、R-MEM-04のMemory由来)の
// どちらかであり、どちらも無いイベントは詳細側で"-"表示にする。
function resolveOrigin(
  event: BattleLogEventResponse,
  details: Record<string, unknown>,
  roster: RosterIndex,
): string {
  const sourceUnitId = details["sourceUnitId"] ?? event["sourceUnitId"];
  if (typeof sourceUnitId === "string") {
    return resolveDisplayName(roster, sourceUnitId);
  }
  const sourceSide = details["sourceSide"] ?? event["sourceSide"];
  return typeof sourceSide === "string" ? `${sourceSide}陣営のMemory` : "-";
}

/**
 * 付与・付与拒否の付与元。読み方は`resolveOrigin`と同じで、付与元スキルはエンベロープの
 * `skillUseId`から引く（効果IDから逆引きしない）。
 */
function grantOf(
  event: BattleLogEventResponse,
  details: Record<string, unknown>,
  effectActionDefinitionId: string,
): EffectGrantLabelInput {
  const sourceUnitId = details["sourceUnitId"] ?? event["sourceUnitId"];
  const sourceSide = details["sourceSide"] ?? event["sourceSide"];
  const skillUseId = event["skillUseId"];
  const magnitude = details["magnitude"];
  return {
    effectActionDefinitionId,
    ...(typeof sourceUnitId === "string" ? { originUnitId: sourceUnitId } : {}),
    ...(typeof sourceUnitId !== "string" && typeof sourceSide === "string"
      ? { originSide: sourceSide }
      : {}),
    ...(typeof skillUseId === "string" ? { skillUseId } : {}),
    ...(typeof magnitude === "number" ? { magnitude } : {}),
  };
}

/** `EffectApplied.details.durationUnit`/`initialRemaining`（両方持つ場合だけ期間を表示する）。 */
function durationText(details: Record<string, unknown>): string {
  const durationUnit = details["durationUnit"];
  const initialRemaining = details["initialRemaining"];
  if (typeof durationUnit !== "string" || typeof initialRemaining !== "number") {
    return "";
  }
  return `、期間 ${durationUnit} ${initialRemaining}`;
}

// R-HEAL-01〜03（M7-005、Issue #184）: 表示するのは要求量(`healAmount`)ではなく
// 実際に増えたHP量(`appliedAmount`)。破棄したoverheal分は別に添える。
/**
 * 新形式で継続ダメージの種別が分かる場合だけ付ける注記。旧形式では何も付けない。種別は
 * 他の列挙値と同じく翻訳せずに出す（§12.1）。
 */
function continuousDamageText(classification: EffectClassification): string {
  return classification.continuousDamageKind === undefined
    ? ""
    : `（継続ダメージ: ${classification.continuousDamageKind}）`;
}

function formatHealApplied(
  event: BattleLogEventResponse,
  roster: RosterIndex,
): EventPresentation | undefined {
  const details = event["details"];
  if (
    !isRecord(details) ||
    typeof details["targetUnitId"] !== "string" ||
    typeof details["appliedAmount"] !== "number" ||
    typeof details["hpBefore"] !== "number" ||
    typeof details["hpAfter"] !== "number"
  ) {
    return undefined;
  }
  const discardedAmount = details["discardedAmount"];
  const discardedText =
    typeof discardedAmount === "number" && discardedAmount > 0
      ? `（超過${discardedAmount}を破棄）`
      : "";
  return {
    title: event.type,
    summary: `${resolveOrigin(event, details, roster)} → ${resolveDisplayName(roster, details["targetUnitId"])}のHPを${details["appliedAmount"]}回復しました${discardedText}。HP ${details["hpBefore"]} → ${details["hpAfter"]}`,
    details,
    severity: "positive",
  };
}

// R-HEAL-04（M7-005-HEAL-LINK、Issue #229）: 回復リンクによる転送。
//
// 転送先の最大HP超過分（`discardedAmount`）を落とすと、割当済みの回復が破棄された
// 事実を追跡できない。特に「連鎖の途中で転送先が戦闘不能になり、`appliedAmount: 0`／
// `discardedAmount: 転送量全量`の監査証跡として発行された」場合（R-HEAL-04の中断規約）、
// `appliedAmount`だけを表示すると「HPを0回復しました」としか読めなくなる。全量破棄は
// HPが増えていないので`positive`にもしない。
function formatHealingTransferred(
  event: BattleLogEventResponse,
  roster: RosterIndex,
): EventPresentation | undefined {
  const details = event["details"];
  if (
    !isRecord(details) ||
    typeof details["fromUnitId"] !== "string" ||
    typeof details["toUnitId"] !== "string" ||
    typeof details["appliedAmount"] !== "number" ||
    typeof details["hpBefore"] !== "number" ||
    typeof details["hpAfter"] !== "number"
  ) {
    return undefined;
  }
  const appliedAmount = details["appliedAmount"];
  const discardedAmount = details["discardedAmount"];
  const discardedText =
    typeof discardedAmount === "number" && discardedAmount > 0
      ? `（転送分のうち${discardedAmount}を破棄）`
      : "";
  const fromName = resolveDisplayName(roster, details["fromUnitId"]);
  const toName = resolveDisplayName(roster, details["toUnitId"]);
  if (appliedAmount === 0) {
    return {
      title: event.type,
      summary: `${fromName}への回復が${toName}へ転送されましたが、HPは増えませんでした${discardedText}。HP ${details["hpBefore"]} → ${details["hpAfter"]}`,
      details,
      severity: "neutral",
    };
  }
  return {
    title: event.type,
    summary: `${fromName}への回復が${toName}へ転送され、HPを${appliedAmount}回復しました${discardedText}。HP ${details["hpBefore"]} → ${details["hpAfter"]}`,
    details,
    severity: "positive",
  };
}

// R-EFF-01/05（EFF-001〜002）: 付与。
//
// 効果の名前は01_UI要求・画面設計.md §8.10「スキル・効果の表示名」で表し、論理名
// （`effectActionDefinitionId`）は`logicalNames`へ回す。`kindKey`（R-STA-03の同種
// グループ鍵）はCatalog宣言由来であり複数の定義が共有し得るため、どの定義から
// 付与されたのかを表せない。`APPLY_STATUS`由来の状態名は表示名の効果内容が表す。
//
// `statusKind`は気絶・凍結・暗闇（`STATUS_AILMENT_KINDS`）だけでなくSTEALTH・
// EVASION・DAMAGE_IMMUNITY等の有利な状態にも設定される。R-STS-01のどちらに当たるかは
// Domainの`effect-category-classifier.ts`が正本であり、`EffectApplied`のdetailsは
// その分類（`category`）を持たない。UI側で状態異常の部分集合を持つとDomainの規則が
// 二重定義になり黙って乖離するため、イベントの要約では「状態」と中立に表示し、
// severityも中立に保つ。バフ／デバフ／状態異常の分類は`EffectStateResponse.category`を
// 持つ状態の側（行動トレースの盤面の印）で表示する。
function formatEffectApplied(
  event: BattleLogEventResponse,
  roster: RosterIndex,
  labeler?: EffectLabeler,
): EventPresentation | undefined {
  const details = event["details"];
  if (
    !isRecord(details) ||
    typeof details["targetUnitId"] !== "string" ||
    typeof details["effectActionDefinitionId"] !== "string" ||
    typeof details["duplicate"] !== "boolean"
  ) {
    return undefined;
  }
  const format = classifyEffectAppliedFormat(details);
  if (format.format === "MALFORMED") {
    return undefined;
  }
  const effectActionDefinitionId = details["effectActionDefinitionId"];
  const label = labelerFor(roster, labeler).grantLabel(
    grantOf(event, details, effectActionDefinitionId),
  );
  const duplicateText = details["duplicate"] ? "、重複あり" : "";
  return {
    title: event.type,
    summary: `${resolveOrigin(event, details, roster)} → ${resolveDisplayName(roster, details["targetUnitId"])}へ効果「${label}」を付与しました${durationText(details)}${duplicateText}${format.format === "CURRENT" ? continuousDamageText(format) : ""}。`,
    details,
    logicalNames: [effectActionDefinitionId],
    severity: "neutral",
  };
}

// R-EFF-03（M7-001B、Issue #243）: 免疫が新規付与を拒否した事実。
function formatEffectApplicationRejected(
  event: BattleLogEventResponse,
  roster: RosterIndex,
  labeler?: EffectLabeler,
): EventPresentation | undefined {
  const details = event["details"];
  if (
    !isRecord(details) ||
    typeof details["battleUnitId"] !== "string" ||
    typeof details["effectActionDefinitionId"] !== "string" ||
    typeof details["blockingEffectInstanceId"] !== "string" ||
    typeof details["reason"] !== "string"
  ) {
    return undefined;
  }
  const format = classifyEffectRejectionFormat(details);
  if (format.format === "MALFORMED") {
    return undefined;
  }
  const effectActionDefinitionId = details["effectActionDefinitionId"];
  const resolved = labelerFor(roster, labeler);
  const label = resolved.grantLabel(grantOf(event, details, effectActionDefinitionId));
  const sequence = eventSequenceOf(event);
  const blockingInstanceId = details["blockingEffectInstanceId"];
  const blocking = resolved.instanceLabel(blockingInstanceId, undefined, sequence);
  const blockingDefinitionId = resolved.instanceDefinitionId(blockingInstanceId, sequence);
  return {
    title: event.type,
    summary: `${resolveDisplayName(roster, details["battleUnitId"])}への効果「${label}」の付与が拒否されました（理由: ${details["reason"]}、拒否した効果: ${blocking}）${format.format === "CURRENT" ? continuousDamageText(format) : ""}。`,
    details,
    // 拒否した免疫効果も本文では表示名にしているため、その論理名もツールチップで読めるようにする
    logicalNames: [
      ...new Set([
        effectActionDefinitionId,
        ...(blockingDefinitionId !== undefined ? [blockingDefinitionId] : []),
      ]),
    ],
    severity: "neutral",
  };
}

/** R-CEX-05: 期限切れ・解除と見分けるため、編成の終了に伴う解除だけは文言で表す。 */
function endReasonTextOf(reason: string): string {
  return reason === "SOURCE_FORMATION_ENDED" ? SOURCE_FORMATION_ENDED_LABEL : reason;
}

/**
 * マーカーの解除のうち、編成の終了に伴うものだけを文言で表す。他の理由は汎用の表示のまま
 * にする（既存のモードの表示を変えない）。
 */
function formatMarkerRemoved(
  event: BattleLogEventResponse,
  roster: RosterIndex,
): EventPresentation | undefined {
  const details = event["details"];
  if (
    !isRecord(details) ||
    details["reason"] !== "SOURCE_FORMATION_ENDED" ||
    typeof details["markerId"] !== "string" ||
    typeof details["targetUnitId"] !== "string"
  ) {
    return undefined;
  }
  return {
    title: event.type,
    summary: `${resolveDisplayName(roster, details["targetUnitId"])}のマーカー「${details["markerId"]}」が解除されました（理由: ${SOURCE_FORMATION_ENDED_LABEL}）。`,
    details,
    severity: "neutral",
  };
}

/**
 * `EffectExpired`（失効、R-EFF-04/06/07/08/09）と`EffectRemoved`（解除、R-EFF-02/09）は同じ形。
 * 効果の名前は`formatEffectApplied`と同じ表示名で、同じインスタンスの付与から付与元を引く。
 */
function effectLifecycleEndFormatter(verb: string): EventFormatter {
  return (event, roster, labeler) => {
    const details = event["details"];
    if (
      !isRecord(details) ||
      typeof details["battleUnitId"] !== "string" ||
      typeof details["effectActionDefinitionId"] !== "string" ||
      typeof details["reason"] !== "string" ||
      typeof details["cascaded"] !== "boolean"
    ) {
      return undefined;
    }
    const effectActionDefinitionId = details["effectActionDefinitionId"];
    const resolved = labelerFor(roster, labeler);
    const effectInstanceId = details["effectInstanceId"];
    const label =
      typeof effectInstanceId === "string"
        ? resolved.instanceLabel(
            effectInstanceId,
            { effectActionDefinitionId },
            eventSequenceOf(event),
          )
        : resolved.grantLabel({ effectActionDefinitionId });
    const cascadedText = details["cascaded"] ? "、連動グループの連鎖" : "";
    return {
      title: event.type,
      summary: `${resolveDisplayName(roster, details["battleUnitId"])}の効果「${label}」が${verb}しました（理由: ${endReasonTextOf(details["reason"])}${cascadedText}）。`,
      details,
      logicalNames: [effectActionDefinitionId],
      severity: "neutral",
    };
  };
}

/** `EffectDurationReduced`（R-EFF-04/06）と`EffectConsumptionChanged`（R-EFF-07）の残り回数変化。 */
function effectRemainingChangeFormatter(label: string, unitKey: string): EventFormatter {
  return (event, roster, labeler) => {
    const details = event["details"];
    if (
      !isRecord(details) ||
      typeof details["battleUnitId"] !== "string" ||
      typeof details["effectInstanceId"] !== "string" ||
      typeof details[unitKey] !== "string" ||
      typeof details["before"] !== "number" ||
      typeof details["after"] !== "number"
    ) {
      return undefined;
    }
    const resolved = labelerFor(roster, labeler);
    const sequence = eventSequenceOf(event);
    const effectActionDefinitionId = resolved.instanceDefinitionId(
      details["effectInstanceId"],
      sequence,
    );
    return {
      title: event.type,
      summary: `${resolveDisplayName(roster, details["battleUnitId"])}の効果「${resolved.instanceLabel(details["effectInstanceId"], undefined, sequence)}」の${label}（${String(details[unitKey])}）が${details["before"]} → ${details["after"]}になりました。`,
      details,
      ...(effectActionDefinitionId !== undefined
        ? { logicalNames: [effectActionDefinitionId] }
        : {}),
      severity: "neutral",
    };
  };
}

// R-EFF-05: 同種グループで採用中のインスタンスが入れ替わった。before/afterは
// グループに1件も採用中が無い場合だけ欠ける（その場合は「なし」と表示する）。
//
// これはグループ単位のイベントであり単一の定義IDを名指しできない。前後のインスタンスを
// 表示名で表し、`kindKey`（R-STA-03の同種グループ鍵。定義IDと同じ値を取り得る）は本文に
// 出さず前後の定義IDとともにツールチップへ回す。
function formatEffectiveEffectChanged(
  event: BattleLogEventResponse,
  roster: RosterIndex,
  labeler?: EffectLabeler,
): EventPresentation | undefined {
  const details = event["details"];
  if (
    !isRecord(details) ||
    typeof details["battleUnitId"] !== "string" ||
    typeof details["kindKey"] !== "string"
  ) {
    return undefined;
  }
  const resolved = labelerFor(roster, labeler);
  const instanceIds = [details["before"], details["after"]].filter(
    (id): id is string => typeof id === "string",
  );
  const sequence = eventSequenceOf(event);
  const labelOf = (id: unknown) =>
    typeof id === "string" ? resolved.instanceLabel(id, undefined, sequence) : "なし";
  const definitionIds = instanceIds
    .map((id) => resolved.instanceDefinitionId(id, sequence))
    .filter((id): id is string => id !== undefined);
  // 前後どちらの付与も引けなければインスタンスIDしか出せず、どのグループか読めなくなる。
  // その場合だけ縮退として同種グループ鍵を本文に出す。
  const groupText = definitionIds.length > 0 ? "同種効果" : `効果種別「${details["kindKey"]}」`;
  const logicalNames = [details["kindKey"], ...definitionIds];
  return {
    title: event.type,
    summary: `${resolveDisplayName(roster, details["battleUnitId"])}の${groupText}で採用中の効果が${labelOf(details["before"])} → ${labelOf(details["after"])}になりました。`,
    details,
    logicalNames: [...new Set(logicalNames)],
    severity: "neutral",
  };
}

// R-STA-04: 効果の付与・失効・解除で実効ステータスが変化した。
function formatCombatStatChanged(
  event: BattleLogEventResponse,
  roster: RosterIndex,
): EventPresentation | undefined {
  const details = event["details"];
  if (
    !isRecord(details) ||
    typeof details["battleUnitId"] !== "string" ||
    typeof details["stat"] !== "string" ||
    typeof details["before"] !== "number" ||
    typeof details["after"] !== "number" ||
    typeof details["reason"] !== "string"
  ) {
    return undefined;
  }
  return {
    title: event.type,
    summary: `${resolveDisplayName(roster, details["battleUnitId"])}の${details["stat"]}が${details["before"]} → ${details["after"]}になりました（理由: ${details["reason"]}）。`,
    details,
    severity: "neutral",
  };
}

// R-STS-02（Issue #180）: より長い残り回数の気絶が再付与され差し替わった。
function formatStunDurationChanged(
  event: BattleLogEventResponse,
  roster: RosterIndex,
): EventPresentation | undefined {
  const details = event["details"];
  if (
    !isRecord(details) ||
    typeof details["battleUnitId"] !== "string" ||
    typeof details["remainingBefore"] !== "number" ||
    typeof details["remainingAfter"] !== "number" ||
    typeof details["reason"] !== "string"
  ) {
    return undefined;
  }
  return {
    title: event.type,
    summary: `${resolveDisplayName(roster, details["battleUnitId"])}の気絶の残り回数が${details["remainingBefore"]} → ${details["remainingAfter"]}になりました（理由: ${details["reason"]}）。`,
    details,
    severity: "negative",
  };
}

// R-STS-03（Issue #183）: 凍結中の対象へダメージのヒットが確定し凍結が解除された。
function formatFreezeRemoved(
  event: BattleLogEventResponse,
  roster: RosterIndex,
): EventPresentation | undefined {
  const details = event["details"];
  if (
    !isRecord(details) ||
    typeof details["battleUnitId"] !== "string" ||
    typeof details["triggeringDamage"] !== "number"
  ) {
    return undefined;
  }
  return {
    title: event.type,
    summary: `${resolveDisplayName(roster, details["battleUnitId"])}の凍結がダメージ${details["triggeringDamage"]}で解除されました。`,
    details,
    severity: "neutral",
  };
}

// R-HIT-03（Issue #183）: 暗闇1件ごとのMISS判定。
function formatBlindnessCheckResolved(
  event: BattleLogEventResponse,
  roster: RosterIndex,
): EventPresentation | undefined {
  const details = event["details"];
  if (
    !isRecord(details) ||
    typeof details["probability"] !== "number" ||
    typeof details["missed"] !== "boolean"
  ) {
    return undefined;
  }
  const sourceUnitId = event["sourceUnitId"];
  const actorName =
    typeof sourceUnitId === "string" ? resolveDisplayName(roster, sourceUnitId) : "-";
  return {
    title: event.type,
    summary: `${actorName}の暗闇判定（確率${details["probability"]}）は${details["missed"] ? "MISS" : "命中"}でした。`,
    details,
    severity: details["missed"] ? "negative" : "neutral",
  };
}

/**
 * R-HIT-03: 暗闇で効果1つがMISSした。判定を共有する組（`blindnessGroupKey`）は個別の効果で
 * 識別されないため、スキルと組の名前で表す。
 */
function formatEffectMissed(
  event: BattleLogEventResponse,
  roster: RosterIndex,
  labeler?: EffectLabeler,
): EventPresentation | undefined {
  const details = event["details"];
  if (
    !isRecord(details) ||
    typeof details["skillDefinitionId"] !== "string" ||
    !Array.isArray(details["missedByEffectInstanceIds"])
  ) {
    return undefined;
  }
  const { skillDefinitionId, effectActionDefinitionId, blindnessGroupKey } = details;
  const resolved = labelerFor(roster, labeler);
  const sourceUnitId = event["sourceUnitId"];
  let missed: string;
  if (typeof effectActionDefinitionId === "string") {
    const label = resolved.definitionLabel(effectActionDefinitionId, [
      grantOf(event, details, effectActionDefinitionId),
    ]);
    missed = `効果「${label}」`;
  } else if (typeof blindnessGroupKey === "string") {
    const skill = resolved.skillLabel(
      typeof sourceUnitId === "string" ? sourceUnitId : undefined,
      skillDefinitionId,
    );
    missed = `スキル「${skill}」の効果（${blindnessGroupKey}）`;
  } else {
    return undefined;
  }
  return {
    title: event.type,
    summary: `${missed}が暗闇によりMISSしました（${details["missedByEffectInstanceIds"].length}件の暗闇）。`,
    details,
    logicalNames: [
      skillDefinitionId,
      ...(typeof effectActionDefinitionId === "string" ? [effectActionDefinitionId] : []),
    ],
    severity: "negative",
  };
}

// R-HIT-03: 暗闇判定でスキル全体がMISSになった。効果ごとのMISSへ移行する前のログにだけ現れる。
function formatSkillMissed(
  event: BattleLogEventResponse,
  roster: RosterIndex,
  labeler?: EffectLabeler,
): EventPresentation | undefined {
  const details = event["details"];
  if (
    !isRecord(details) ||
    typeof details["skillDefinitionId"] !== "string" ||
    !Array.isArray(details["missedByEffectInstanceIds"])
  ) {
    return undefined;
  }
  const sourceUnitId = event["sourceUnitId"];
  const skill = labelerFor(roster, labeler).skillLabel(
    typeof sourceUnitId === "string" ? sourceUnitId : undefined,
    details["skillDefinitionId"],
  );
  return {
    title: event.type,
    summary: `スキル「${skill}」が暗闇によりMISSしました（${details["missedByEffectInstanceIds"].length}件の暗闇）。`,
    details,
    logicalNames: [details["skillDefinitionId"]],
    severity: "negative",
  };
}

/**
 * `EFFECT_ACTION_COMPLETED` のうち、解除数を持つ新形式のマーカー解除だけを要約する。旧形式・
 * 他の効果・不正な形式は従来どおり汎用表示にする。
 */
function formatEffectActionCompleted(
  event: BattleLogEventResponse,
  roster: RosterIndex,
): EventPresentation | undefined {
  const details = event["details"];
  const removal = classifyMarkerRemovalFormat(details);
  if (removal.format !== "CURRENT") {
    return undefined;
  }
  const target = resolveDisplayName(roster, removal.targetUnitId);
  return {
    title: event.type,
    summary: `${target}のマーカー「${removal.markerId}」を${removal.removedStackCount}個解除しました（合計 ${removal.totalStackBefore} → ${removal.totalStackAfter}）。`,
    details,
    logicalNames: [removal.effectActionDefinitionId],
    severity: "neutral",
  };
}

// R-STS-04（Issue #183）: 回避が成立しヒットが無効化された。
function formatEvasionActivated(
  event: BattleLogEventResponse,
  roster: RosterIndex,
): EventPresentation | undefined {
  const details = event["details"];
  if (!isRecord(details) || typeof details["targetUnitId"] !== "string") {
    return undefined;
  }
  return {
    title: event.type,
    summary: `${resolveDisplayName(roster, details["targetUnitId"])}が回避しました。`,
    details,
    severity: "neutral",
  };
}

export const effectEventFormatters: Readonly<Record<string, EventFormatter>> = {
  HEAL_APPLIED: formatHealApplied,
  HEALING_TRANSFERRED: formatHealingTransferred,
  EFFECT_APPLIED: formatEffectApplied,
  EFFECT_ACTION_COMPLETED: formatEffectActionCompleted,
  EFFECT_APPLICATION_REJECTED: formatEffectApplicationRejected,
  MARKER_REMOVED: formatMarkerRemoved,
  EFFECT_EXPIRED: effectLifecycleEndFormatter("失効"),
  EFFECT_REMOVED: effectLifecycleEndFormatter("解除"),
  EFFECT_DURATION_REDUCED: effectRemainingChangeFormatter("残り回数", "unit"),
  EFFECT_CONSUMPTION_CHANGED: effectRemainingChangeFormatter("消費残り回数", "kind"),
  EFFECTIVE_EFFECT_CHANGED: formatEffectiveEffectChanged,
  COMBAT_STAT_CHANGED: formatCombatStatChanged,
  STUN_DURATION_CHANGED: formatStunDurationChanged,
  FREEZE_REMOVED: formatFreezeRemoved,
  BLINDNESS_CHECK_RESOLVED: formatBlindnessCheckResolved,
  EFFECT_MISSED: formatEffectMissed,
  SKILL_MISSED: formatSkillMissed,
  EVASION_ACTIVATED: formatEvasionActivated,
};
