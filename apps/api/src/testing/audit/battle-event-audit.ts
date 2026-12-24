import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { ApplicationError } from "../../application/contracts/application-error.js";
import type { BattleLogEvent } from "../../application/observation/battle-log-event.js";
import type { BattleExecutionDependencies } from "../../application/simulation/battle-execution.js";
import type {
  FormationInput,
  LogLevel,
  SimulateBattleCommand,
} from "../../application/simulation/simulate-battle-command.js";
import type { SimulateTacticalExerciseCommand } from "../../application/simulation/simulate-tactical-exercise-command.js";
import type { SimulateTotalWarCommand } from "../../application/simulation/simulate-total-war-command.js";
import { SimulateBattleUseCase } from "../../application/simulation/simulate-battle-use-case.js";
import type {
  SimulateBattleResult,
  SimulateTacticalExerciseResult,
  SimulateTotalWarResult,
} from "../../application/simulation/simulation-result-assembler.js";
import { SimulateTacticalExerciseUseCase } from "../../application/simulation/simulate-tactical-exercise-use-case.js";
import { SimulateTotalWarUseCase } from "../../application/simulation/simulate-total-war-use-case.js";
import type { BattleUnitRosterEntry } from "../../domain/battle/lifecycle/battle-state-snapshot.js";
import {
  createMemoryDefinitionId,
  createSkillDefinitionId,
  createUnitDefinitionId,
} from "../../domain/catalog/definitions/catalog-ids.js";
import type { BattleCatalog } from "../../domain/ports/battle-catalog.js";
import type { RandomSourceFactory } from "../../domain/ports/random-source-factory.js";
import {
  Mulberry32RandomSource,
  Mulberry32SeededRandomSourceProvider,
} from "../../infrastructure/random/seeded-random-source.js";
import { ManualClock } from "../clock/manual-clock.js";
import { FixedBattleIdGenerator } from "../id/fixed-battle-id-generator.js";

/**
 * 戦闘イベント移行（`docs/戦闘イベント実装計画.md` 第1節「再現用の入力」）の横断検証。
 * 移行の前後で同じ編成・同じ乱数列を3モードへ通し、停止・詳細と要約の差・個別の不具合を
 * 試行番号から再現できるようにする。件数は移行前の観測値であり、期待値として固定しない。
 */
export const BATTLE_EVENT_AUDIT_BASELINE = {
  engineCommit: "7085445b",
  catalogRevision: "2026-12-14.1",
  battleSeed: "audit-7085445b",
  formationSeedOffset: 8573,
  battleId: "B_AUDIT",
  clockStartMs: 0,
  trialCount: 120,
  /** この倍数の試行は詳細を2回実行し、同じ入力から同じ結果になるかも確かめる。 */
  detailRetryEvery: 10,
} as const;

export const BATTLE_EVENT_AUDIT_MODES = ["BATTLE", "TACTICAL_EXERCISE", "TOTAL_WAR"] as const;
export type BattleEventAuditMode = (typeof BATTLE_EVENT_AUDIT_MODES)[number];

/**
 * 抽選の母集団。カタログへユニット・メモリーが増えても抽選結果がずれないよう、基準カタログ
 * の一覧を保存したものを使う（現行カタログから毎回作り直さない）。
 */
export interface BattleEventAuditPool {
  readonly catalogRevision: string;
  readonly unitDefinitionIds: readonly string[];
  readonly memoryDefinitionIds: readonly string[];
  readonly exerciseEnemyUnitDefinitionIds: readonly string[];
}

export function loadBattleEventAuditPool(): BattleEventAuditPool {
  const path = new URL("./battle-event-audit-pool.json", import.meta.url);
  return JSON.parse(readFileSync(path, "utf8")) as BattleEventAuditPool;
}

/** 1編成の抽選結果。配置は前列左から右、続いて後列左から右。 */
export interface AuditFormation {
  readonly unitDefinitionIds: readonly string[];
  readonly memoryDefinitionIds: readonly string[];
}

export type BattleEventAuditInput =
  | {
      readonly mode: "BATTLE";
      readonly trial: number;
      readonly ally: AuditFormation;
      readonly enemy: AuditFormation;
      readonly turnLimit: number;
    }
  | {
      readonly mode: "TACTICAL_EXERCISE";
      readonly trial: number;
      readonly ally: AuditFormation;
      readonly enemyUnitDefinitionId: string;
    }
  | {
      readonly mode: "TOTAL_WAR";
      readonly trial: number;
      readonly allies: readonly AuditFormation[];
      readonly enemies: readonly AuditFormation[];
    };

const BATTLE_TURN_LIMITS = [1, 5, 10, 99] as const;
const TOTAL_WAR_FORMATION_COUNT = 3;

/** 一覧を複製し、残数×乱数の切り捨て位置を1件ずつ取り除いて `count` 件選ぶ。 */
function drawWithoutReplacement(
  random: Mulberry32RandomSource,
  ids: readonly string[],
  count: number,
): string[] {
  const remaining = [...ids];
  const drawn: string[] = [];
  for (let n = 0; n < count && remaining.length > 0; n++) {
    const index = Math.floor(remaining.length * random.next());
    drawn.push(remaining.splice(index, 1)[0]!);
  }
  return drawn;
}

function drawFormation(
  random: Mulberry32RandomSource,
  pool: BattleEventAuditPool,
  trial: number,
): AuditFormation {
  const unitCount = trial % 4 === 0 ? 1 + (trial % 5) : 5;
  const memoryCount = trial % 3 === 0 ? 0 : 6;
  const unitDefinitionIds = drawWithoutReplacement(random, pool.unitDefinitionIds, unitCount);
  const memoryDefinitionIds = drawWithoutReplacement(random, pool.memoryDefinitionIds, memoryCount);
  return { unitDefinitionIds, memoryDefinitionIds };
}

/** 試行番号から編成を決める。同じ母集団と試行番号なら常に同じ入力になる。 */
export function drawBattleEventAuditInput(
  mode: BattleEventAuditMode,
  trial: number,
  pool: BattleEventAuditPool,
): BattleEventAuditInput {
  if (!Number.isInteger(trial) || trial < 0) {
    throw new RangeError(`trial must be a non-negative integer, got ${trial}`);
  }
  const random = new Mulberry32RandomSource(
    trial + BATTLE_EVENT_AUDIT_BASELINE.formationSeedOffset,
  );
  switch (mode) {
    case "BATTLE": {
      const ally = drawFormation(random, pool, trial);
      const enemy = drawFormation(random, pool, trial);
      return { mode, trial, ally, enemy, turnLimit: BATTLE_TURN_LIMITS[trial % 4]! };
    }
    case "TACTICAL_EXERCISE": {
      const ally = drawFormation(random, pool, trial);
      const enemies = pool.exerciseEnemyUnitDefinitionIds;
      return { mode, trial, ally, enemyUnitDefinitionId: enemies[trial % enemies.length]! };
    }
    case "TOTAL_WAR": {
      const draw = (): AuditFormation[] =>
        Array.from({ length: TOTAL_WAR_FORMATION_COUNT }, () => drawFormation(random, pool, trial));
      const allies = draw();
      const enemies = draw();
      return { mode, trial, allies, enemies };
    }
  }
}

const COLUMNS = [0, 1, 2] as const;

export function toFormationInput(formation: AuditFormation): FormationInput {
  return {
    slots: formation.unitDefinitionIds.map((id, index) => ({
      unitDefinitionId: createUnitDefinitionId(id),
      position: { column: COLUMNS[index % 3]!, row: index < 3 ? "FRONT" : "REAR" },
    })),
    memoryDefinitionIds: formation.memoryDefinitionIds.map((id) => createMemoryDefinitionId(id)),
  };
}

export function battleEventAuditRandomSourceFactory(trial: number): RandomSourceFactory {
  return new Mulberry32SeededRandomSourceProvider().forRun(
    BATTLE_EVENT_AUDIT_BASELINE.battleSeed,
    trial,
  );
}

/** 監査が読むユースケースの結果。モードごとの差は使う側で吸収する。 */
export type AuditedResult =
  | SimulateBattleResult
  | SimulateTacticalExerciseResult
  | SimulateTotalWarResult;

export type AuditRunOutcome =
  | { readonly kind: "COMPLETED"; readonly result: AuditedResult }
  | { readonly kind: "STOPPED"; readonly code: string; readonly message: string };

/** 既定の構成から変えて実行したい依存。候補診断の有無・実行上限・照合索引の作り方・乱数の記録に使う。 */
export type AuditExecutionOverrides = Pick<
  BattleExecutionDependencies,
  "candidateDiagnostics" | "executionLimits" | "triggerIndexBuilder"
> &
  Partial<Pick<BattleExecutionDependencies, "randomSourceFactory">>;

/**
 * 監査入力を実ユースケースで1回実行する。乱数は実行ごとに作り直し、ID・時計は固定する。
 * ユースケースが返す `ApplicationError` は停止として返し、それ以外の例外は投げ直す。
 */
export function runBattleEventAuditInput(
  catalog: BattleCatalog,
  input: BattleEventAuditInput,
  logLevel: LogLevel,
  overrides: AuditExecutionOverrides = {},
): AuditRunOutcome {
  const dependencies = {
    battleCatalog: catalog,
    battleIdGenerator: new FixedBattleIdGenerator([BATTLE_EVENT_AUDIT_BASELINE.battleId]),
    randomSourceFactory: battleEventAuditRandomSourceFactory(input.trial),
    clock: new ManualClock(BATTLE_EVENT_AUDIT_BASELINE.clockStartMs),
    ...overrides,
  };
  const context = {
    requestId: `battle-event-audit-${input.mode}-${input.trial}`,
    deadlineEpochMs: Number.MAX_SAFE_INTEGER,
  };
  try {
    const result = executeAuditInput(dependencies, context, input, logLevel);
    return { kind: "COMPLETED", result };
  } catch (error) {
    if (error instanceof ApplicationError) {
      return { kind: "STOPPED", code: error.code, message: error.message };
    }
    throw error;
  }
}

function executeAuditInput(
  dependencies: ConstructorParameters<typeof SimulateBattleUseCase>[0],
  context: Parameters<SimulateBattleUseCase["execute"]>[1],
  input: BattleEventAuditInput,
  logLevel: LogLevel,
): AuditedResult {
  switch (input.mode) {
    case "BATTLE": {
      const command: SimulateBattleCommand = {
        allyFormation: toFormationInput(input.ally),
        enemyFormation: toFormationInput(input.enemy),
        turnLimit: input.turnLimit,
        logLevel,
      };
      return new SimulateBattleUseCase(dependencies).execute(command, context);
    }
    case "TACTICAL_EXERCISE": {
      const command: SimulateTacticalExerciseCommand = {
        allyFormation: toFormationInput(input.ally),
        enemyFormation: toFormationInput({
          unitDefinitionIds: [input.enemyUnitDefinitionId],
          memoryDefinitionIds: [],
        }),
        logLevel,
      };
      return new SimulateTacticalExerciseUseCase(dependencies).execute(command, context);
    }
    case "TOTAL_WAR": {
      const command: SimulateTotalWarCommand = {
        allyFormations: input.allies.map(toFormationInput),
        enemyFormations: input.enemies.map(toFormationInput),
        logLevel,
      };
      return new SimulateTotalWarUseCase(dependencies).execute(command, context);
    }
  }
}

/** 詳細だけが返す項目。要約との照合ではこれらを除く。 */
const DETAIL_ONLY_KEYS = ["events", "stateTransitions", "finalState"] as const;

export function withoutDetailOnlyKeys(result: AuditedResult): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...result };
  for (const key of DETAIL_ONLY_KEYS) {
    delete rest[key];
  }
  return rest;
}

/** 2つの値で最初に異なる位置。`undefined` は一致を表す。 */
export interface FirstDifference {
  readonly path: string;
  readonly left: unknown;
  readonly right: unknown;
}

/**
 * 深さ優先・キーの挿入順（配列は添字順）で走査し、最初に異なる位置を返す。差分を全件
 * 列挙しないのは、移行で最初に分岐した箇所から後続の差分を説明するため。
 */
export function findFirstDifference(
  left: unknown,
  right: unknown,
  path = "$",
): FirstDifference | undefined {
  if (isDeepStrictEqual(left, right)) {
    return undefined;
  }
  const bothObjects =
    typeof left === "object" && left !== null && typeof right === "object" && right !== null;
  if (!bothObjects || Array.isArray(left) !== Array.isArray(right)) {
    return { path, left, right };
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    const length = Math.max(left.length, right.length);
    for (let index = 0; index < length; index++) {
      const found = findFirstDifference(left[index], right[index], `${path}[${index}]`);
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(leftRecord), ...Object.keys(rightRecord)])];
  for (const key of keys) {
    const found = findFirstDifference(leftRecord[key], rightRecord[key], `${path}.${key}`);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

function compareOutcomes(
  left: AuditRunOutcome,
  right: AuditRunOutcome,
): FirstDifference | undefined {
  if (left.kind === "COMPLETED" && right.kind === "COMPLETED") {
    return findFirstDifference(
      withoutDetailOnlyKeys(left.result),
      withoutDetailOnlyKeys(right.result),
    );
  }
  return findFirstDifference(summarizeOutcome(left), summarizeOutcome(right));
}

function compareDetailRuns(
  left: AuditRunOutcome,
  right: AuditRunOutcome,
): FirstDifference | undefined {
  if (left.kind === "COMPLETED" && right.kind === "COMPLETED") {
    return findFirstDifference(left.result, right.result);
  }
  return findFirstDifference(summarizeOutcome(left), summarizeOutcome(right));
}

function summarizeOutcome(outcome: AuditRunOutcome): Record<string, unknown> {
  return outcome.kind === "COMPLETED"
    ? {
        kind: outcome.kind,
        completionReason: outcome.result.completionReason,
        completedTurn: outcome.result.completedTurn,
      }
    : { kind: outcome.kind, code: outcome.code, message: outcome.message };
}

/** 再実行した環境。同じ入力でも実行環境やエンジンが違えば結果は比較できない。 */
export interface AuditEnvironment {
  readonly node: string;
  readonly platform: string;
  readonly arch: string;
  readonly engineRevision: string;
}

/** 1試行の再現情報と照合結果。 */
export interface BattleEventAuditRecord {
  readonly mode: BattleEventAuditMode;
  readonly trial: number;
  readonly catalogRevision: string;
  readonly environment: AuditEnvironment;
  readonly formationSeed: number;
  readonly battleSeed: string;
  readonly runIndex: number;
  readonly input: BattleEventAuditInput;
  readonly detail: ReturnType<typeof summarizeOutcome>;
  /** 詳細から詳細専用の項目を除いた結果と要約の最初の差分。 */
  readonly summaryDifference?: FirstDifference;
  /** 詳細の再実行との最初の差分。再実行しない試行では `undefined`。 */
  readonly detailRetryDifference?: FirstDifference;
  readonly detailRetried: boolean;
  readonly counterUpdates: CounterUpdateAudit;
  readonly chargeReleaseTargetOrders: readonly ChargeReleaseTargetOrder[];
}

export interface AuditTrialOptions {
  readonly catalog: BattleCatalog;
  readonly pool: BattleEventAuditPool;
  readonly environment: AuditEnvironment;
}

/** 1試行を詳細・要約（必要なら詳細の再実行）で実行し、再現情報と照合結果をまとめる。 */
export function auditBattleEventTrial(
  mode: BattleEventAuditMode,
  trial: number,
  options: AuditTrialOptions,
): BattleEventAuditRecord {
  const input = drawBattleEventAuditInput(mode, trial, options.pool);
  const detail = runBattleEventAuditInput(options.catalog, input, "DETAILED");
  const summary = runBattleEventAuditInput(options.catalog, input, "SUMMARY");
  const detailRetried = trial % BATTLE_EVENT_AUDIT_BASELINE.detailRetryEvery === 0;
  const retry = detailRetried
    ? runBattleEventAuditInput(options.catalog, input, "DETAILED")
    : undefined;
  const summaryDifference = compareOutcomes(detail, summary);
  const detailRetryDifference = retry === undefined ? undefined : compareDetailRuns(detail, retry);
  const events = detail.kind === "COMPLETED" ? detail.result.events : [];
  const roster = detail.kind === "COMPLETED" ? detail.result.unitRoster : [];
  return {
    mode,
    trial,
    // 停止した試行は結果を返さないため、実行に使ったカタログから版を読む。母集団の版は
    // 抽選の基準であり、カタログ更新後の実行版とは一致しない。
    catalogRevision:
      detail.kind === "COMPLETED"
        ? detail.result.catalogRevision
        : options.catalog.loadSnapshot([], []).catalogRevision,
    environment: options.environment,
    formationSeed: trial + BATTLE_EVENT_AUDIT_BASELINE.formationSeedOffset,
    battleSeed: BATTLE_EVENT_AUDIT_BASELINE.battleSeed,
    runIndex: trial,
    input,
    detail: summarizeOutcome(detail),
    ...(summaryDifference !== undefined ? { summaryDifference } : {}),
    ...(detailRetryDifference !== undefined ? { detailRetryDifference } : {}),
    detailRetried,
    counterUpdates:
      detail.kind === "COMPLETED"
        ? auditCumulativeDamageCounterUpdates(events, roster, options.catalog)
        : { checked: 0, missing: [], duplicated: [] },
    chargeReleaseTargetOrders: findChargeReleaseTargetOrders(events),
  };
}

/** 累計被ダメージの更新が見つからなかった被弾1件。 */
export interface MissingCounterUpdate {
  readonly damageSequence: number;
  readonly targetUnitId: string;
  readonly counter: string;
  readonly skillDefinitionId: string;
  /** 被弾がPSの発動中に起きたか（被弾を含む使用の起点が `PASSIVE_ACTIVATED`）。 */
  readonly fromPassive: boolean;
}

/** 照合した被弾×カウンターの件数と、更新記録が見つからなかったもの。 */
export interface CounterUpdateAudit {
  readonly checked: number;
  readonly missing: readonly MissingCounterUpdate[];
  /** 1つの原因に対し、一致し得る更新定義の数を超えて記録された更新。 */
  readonly duplicated: readonly DuplicatedCounterUpdate[];
}

/** 更新記録が定義数を超えた、原因と更新先の組。 */
export interface DuplicatedCounterUpdate {
  readonly causeSequence: number;
  readonly ownerUnitId: string;
  readonly counter: string;
  readonly skillDefinitionId: string;
  readonly recorded: number;
  readonly defined: number;
}

interface WatchedCounter {
  readonly counter: string;
  readonly scope: string;
  readonly skillDefinitionId: string;
  readonly sourceSelector: "ENEMY" | "ANY";
}

function details(event: BattleLogEvent): Record<string, unknown> {
  return event.details as Record<string, unknown>;
}

/**
 * 累計被ダメージの閾値カウンターについて、被弾に対応する更新記録が無いものを列挙する。
 *
 * 照合対象は判定が被弾だけで決まる定義に限る: 追加条件なし、対象SELF、発生元ENEMYまたは
 * ANYの `CUMULATIVE_DAMAGE_THRESHOLD`。被弾はHPが実際に減り、その後も生存したものだけ
 * を数える（撃破時は更新しないため）。カウンターはスコープ・所有者・スキルごとに独立する
 * ため、更新記録は原因の連番（`parentSequence`）に加えて、スコープ・所有者・スキルID・
 * カウンターIDがすべて一致するものだけを対応する更新とみなす。
 */
export function auditCumulativeDamageCounterUpdates(
  events: readonly BattleLogEvent[],
  roster: readonly BattleUnitRosterEntry[],
  catalog: BattleCatalog,
): CounterUpdateAudit {
  const duplicated = findDuplicatedCounterUpdates(events, roster, catalog);
  const watched = watchedCountersByUnit(roster, catalog);
  if (watched.size === 0) {
    return { checked: 0, missing: [], duplicated };
  }
  const sideByUnit = new Map(roster.map((entry) => [String(entry.battleUnitId), entry.side]));
  const updates = new Set<string>();
  for (const event of events) {
    if (event.type === "RUNTIME_COUNTER_CHANGED" && event.parentSequence !== undefined) {
      const payload = details(event);
      updates.add(
        counterUpdateKey(
          event.parentSequence,
          String(payload.ownerUnitId),
          String(payload.scope),
          String(payload.skillDefinitionId),
          String(payload.counter),
        ),
      );
    }
  }
  const passiveSkillUses = new Set(
    events
      .filter((event) => event.type === "PASSIVE_ACTIVATED" && event.skillUseId !== undefined)
      .map((event) => String(event.skillUseId)),
  );
  const missing: MissingCounterUpdate[] = [];
  let checked = 0;
  for (const event of events) {
    if (event.type !== "DAMAGE_APPLIED") {
      continue;
    }
    const payload = details(event);
    const target = String(payload.targetUnitId);
    const hpLost = Number(payload.hpBefore) - Number(payload.hpAfter);
    if (hpLost <= 0 || Number(payload.hpAfter) <= 0) {
      continue;
    }
    const counters = watched.get(target) ?? [];
    const sourceIsEnemy =
      event.sourceUnitId !== undefined
        ? sideByUnit.get(String(event.sourceUnitId)) !== sideByUnit.get(target)
        : event.sourceSide !== undefined && event.sourceSide !== sideByUnit.get(target);
    for (const watchedCounter of counters) {
      if (watchedCounter.sourceSelector === "ENEMY" && !sourceIsEnemy) {
        continue;
      }
      checked++;
      const key = counterUpdateKey(
        event.sequence,
        target,
        watchedCounter.scope,
        watchedCounter.skillDefinitionId,
        watchedCounter.counter,
      );
      if (!updates.has(key)) {
        missing.push({
          damageSequence: event.sequence,
          targetUnitId: target,
          counter: watchedCounter.counter,
          skillDefinitionId: watchedCounter.skillDefinitionId,
          fromPassive:
            event.skillUseId !== undefined && passiveSkillUses.has(String(event.skillUseId)),
        });
      }
    }
  }
  return { checked, missing, duplicated };
}

/**
 * スキルのカウンター更新のうち、1つの原因イベントに対する記録が更新定義の数を超えるものを
 * 列挙する。同じカウンターを同じイベント種別で更新する定義は複数あり得るため、2件以上という
 * だけでは重複とみなさない。効果のカウンターはスキルIDを持たないため、インスタンスの定義を
 * ログから特定できず対象にしない。
 */
function findDuplicatedCounterUpdates(
  events: readonly BattleLogEvent[],
  roster: readonly BattleUnitRosterEntry[],
  catalog: BattleCatalog,
): readonly DuplicatedCounterUpdate[] {
  const recordedByKey = new Map<string, Omit<DuplicatedCounterUpdate, "defined">>();
  for (const event of events) {
    if (event.type !== "RUNTIME_COUNTER_CHANGED" || event.parentSequence === undefined) {
      continue;
    }
    const payload = details(event);
    if (payload.scope !== "SKILL_RUNTIME") {
      continue;
    }
    const target = {
      causeSequence: event.parentSequence,
      ownerUnitId: String(payload.ownerUnitId),
      counter: String(payload.counter),
      skillDefinitionId: String(payload.skillDefinitionId),
    };
    const key = JSON.stringify(Object.values(target));
    recordedByKey.set(key, {
      ...target,
      recorded: (recordedByKey.get(key)?.recorded ?? 0) + 1,
    });
  }
  const repeated = [...recordedByKey.values()].filter(({ recorded }) => recorded > 1);
  if (repeated.length === 0) {
    return [];
  }
  const skills = catalog.loadSnapshot(
    [...new Set(roster.map((entry) => entry.unitDefinitionId))],
    [],
  ).skills;
  const typeBySequence = new Map(events.map((event) => [event.sequence, event.type]));
  return repeated.flatMap((entry) => {
    const causeType = typeBySequence.get(entry.causeSequence);
    const defined = (
      skills.get(createSkillDefinitionId(entry.skillDefinitionId))?.counterUpdates ?? []
    ).filter(
      (update) =>
        String(update.counter) === entry.counter &&
        toLogEventType(update.trigger.eventType) === causeType,
    ).length;
    return entry.recorded > defined ? [{ ...entry, defined }] : [];
  });
}

/** ログの種別は、ドメインイベント名を大文字のスネークケースにしたもの。 */
function toLogEventType(eventType: string): string {
  return eventType.replace(/(?<=[a-z])(?=[A-Z])/g, "_").toUpperCase();
}

function counterUpdateKey(
  causeSequence: number,
  ownerUnitId: string,
  scope: string,
  skillDefinitionId: string,
  counter: string,
): string {
  return JSON.stringify([causeSequence, ownerUnitId, scope, skillDefinitionId, counter]);
}

function watchedCountersByUnit(
  roster: readonly BattleUnitRosterEntry[],
  catalog: BattleCatalog,
): ReadonlyMap<string, readonly WatchedCounter[]> {
  const snapshot = catalog.loadSnapshot(
    [...new Set(roster.map((entry) => entry.unitDefinitionId))],
    [],
  );
  const byUnit = new Map<string, WatchedCounter[]>();
  for (const entry of roster) {
    const unit = snapshot.units.get(entry.unitDefinitionId);
    if (unit === undefined) {
      continue;
    }
    const counters: WatchedCounter[] = [];
    for (const skillId of unit.passiveSkillDefinitionIds) {
      const skill = snapshot.skills.get(skillId);
      for (const update of skill?.counterUpdates ?? []) {
        const { trigger } = update;
        if (
          update.kind === "CUMULATIVE_DAMAGE_THRESHOLD" &&
          trigger.eventType === "DamageApplied" &&
          trigger.targetSelector === "SELF" &&
          (trigger.sourceSelector === "ENEMY" || trigger.sourceSelector === "ANY") &&
          trigger.condition.kind === "TRUE"
        ) {
          counters.push({
            counter: String(update.counter),
            scope: update.scope,
            skillDefinitionId: String(skillId),
            sourceSelector: trigger.sourceSelector,
          });
        }
      }
    }
    if (counters.length > 0) {
      byUnit.set(String(entry.battleUnitId), counters);
    }
  }
  return byUnit;
}

/** チャージ解放1回で、対象の本確定と使用前の通知のどちらが先だったか。 */
export interface ChargeReleaseTargetOrder {
  readonly releaseSequence: number;
  readonly skillDefinitionId: string;
  readonly targetsSelectedSequence?: number;
  readonly skillUseStartingSequence?: number;
  /** 本確定が使用前の通知より先なら真。即時使用は使用前の連鎖の後に本確定する。 */
  readonly targetsBeforePreUse: boolean;
}

/**
 * チャージ解放ごとに、同じ行動内の `TARGETS_SELECTED` と `SKILL_USE_STARTING` の順序を
 * 調べる。使用前PSが対象を変える盤面でなくても順序は観測できるため、誤攻撃の有無とは
 * 区別して記録する。
 */
export function findChargeReleaseTargetOrders(
  events: readonly BattleLogEvent[],
): readonly ChargeReleaseTargetOrder[] {
  const orders: ChargeReleaseTargetOrder[] = [];
  for (const release of events) {
    if (release.type !== "CHARGE_RELEASED") {
      continue;
    }
    const payload = details(release);
    const releaseActionId = String(payload.releaseActionId);
    const skillDefinitionId = String(payload.skillDefinitionId);
    const inAction = events.filter(
      (event) =>
        String(event.actionId) === releaseActionId &&
        String(details(event).skillDefinitionId) === skillDefinitionId,
    );
    const targetsSelected = inAction.find((event) => event.type === "TARGETS_SELECTED");
    const starting = inAction.find((event) => event.type === "SKILL_USE_STARTING");
    orders.push({
      releaseSequence: release.sequence,
      skillDefinitionId,
      ...(targetsSelected !== undefined
        ? { targetsSelectedSequence: targetsSelected.sequence }
        : {}),
      ...(starting !== undefined ? { skillUseStartingSequence: starting.sequence } : {}),
      targetsBeforePreUse:
        targetsSelected !== undefined &&
        starting !== undefined &&
        targetsSelected.sequence < starting.sequence,
    });
  }
  return orders;
}

/** モードごとの集計。件数は観測値であり、移行の前後で一致することは求めない。 */
export interface BattleEventAuditModeSummary {
  readonly trials: number;
  readonly completed: number;
  readonly stoppedTrials: readonly number[];
  readonly summaryDifferenceTrials: readonly number[];
  readonly detailRetries: number;
  readonly detailRetryDifferenceTrials: readonly number[];
  readonly counterUpdates: {
    readonly checked: number;
    readonly missing: number;
    readonly missingFromPassive: number;
    readonly duplicated: number;
    readonly trialsWithMissing: readonly number[];
    readonly skillDefinitionIds: readonly string[];
  };
  readonly chargeReleases: { readonly count: number; readonly targetsBeforePreUse: number };
}

export function summarizeBattleEventAudit(
  records: readonly BattleEventAuditRecord[],
): BattleEventAuditModeSummary {
  const missing = records.flatMap((record) => record.counterUpdates.missing);
  const releases = records.flatMap((record) => record.chargeReleaseTargetOrders);
  const trialsWhere = (predicate: (record: BattleEventAuditRecord) => boolean) =>
    records.filter(predicate).map((record) => record.trial);
  return {
    trials: records.length,
    completed: records.filter((record) => record.detail.kind === "COMPLETED").length,
    stoppedTrials: trialsWhere((record) => record.detail.kind === "STOPPED"),
    summaryDifferenceTrials: trialsWhere((record) => record.summaryDifference !== undefined),
    detailRetries: records.filter((record) => record.detailRetried).length,
    detailRetryDifferenceTrials: trialsWhere(
      (record) => record.detailRetryDifference !== undefined,
    ),
    counterUpdates: {
      checked: records.reduce((sum, record) => sum + record.counterUpdates.checked, 0),
      missing: missing.length,
      missingFromPassive: missing.filter((entry) => entry.fromPassive).length,
      duplicated: records.reduce((sum, record) => sum + record.counterUpdates.duplicated.length, 0),
      trialsWithMissing: trialsWhere((record) => record.counterUpdates.missing.length > 0),
      skillDefinitionIds: [...new Set(missing.map((entry) => entry.skillDefinitionId))].sort(),
    },
    chargeReleases: {
      count: releases.length,
      targetsBeforePreUse: releases.filter((order) => order.targetsBeforePreUse).length,
    },
  };
}

export type BattleEventAuditCliRequest =
  | { readonly kind: "sweep"; readonly modes: readonly BattleEventAuditMode[] }
  | { readonly kind: "trial"; readonly mode: BattleEventAuditMode; readonly trial: number }
  | {
      readonly kind: "save" | "compare";
      readonly directory: string;
      readonly modes: readonly BattleEventAuditMode[];
    }
  | { readonly kind: "compare-scan"; readonly modes: readonly BattleEventAuditMode[] }
  | { readonly kind: "usage" };

function isAuditMode(value: string | undefined): value is BattleEventAuditMode {
  return (BATTLE_EVENT_AUDIT_MODES as readonly (string | undefined)[]).includes(value);
}

/**
 * `audit-battle-events` の引数解析。`process.argv.slice(2)` をそのまま渡す。`pnpm run` は
 * `--` を除かずに転送するため、先頭の `--` は剥がしてから解釈する。
 *
 * - 引数なし: 3モードの全試行
 * - `<mode>`: そのモードの全試行
 * - `<mode> <trial>`: 1試行の再現情報と照合結果
 * - `save <directory> [mode]`: 各試行の出力を比較基準として保存する
 * - `compare <directory> [mode]`: 保存した比較基準と現在の出力を照合する
 * - `compare-scan [mode]`: 照合索引を使わない全走査の出力・候補と、現在の出力・候補を照合する
 */
export function parseBattleEventAuditCliRequest(
  argv: readonly string[],
): BattleEventAuditCliRequest {
  const args = argv[0] === "--" ? argv.slice(1) : argv;
  if (args[0] === "save" || args[0] === "compare") {
    const [kind, directory, onlyMode, ...extra] = args;
    if (directory === undefined || directory === "" || extra.length > 0) {
      return { kind: "usage" };
    }
    if (onlyMode === undefined) {
      return { kind, directory, modes: BATTLE_EVENT_AUDIT_MODES };
    }
    return isAuditMode(onlyMode) ? { kind, directory, modes: [onlyMode] } : { kind: "usage" };
  }
  if (args[0] === "compare-scan") {
    const [kind, onlyMode, ...extra] = args;
    if (extra.length > 0 || (onlyMode !== undefined && !isAuditMode(onlyMode))) {
      return { kind: "usage" };
    }
    return { kind, modes: onlyMode === undefined ? BATTLE_EVENT_AUDIT_MODES : [onlyMode] };
  }
  const [mode, trialText, ...rest] = args;
  if (rest.length > 0) {
    return { kind: "usage" };
  }
  if (mode === undefined) {
    return { kind: "sweep", modes: BATTLE_EVENT_AUDIT_MODES };
  }
  if (!isAuditMode(mode)) {
    return { kind: "usage" };
  }
  if (trialText === undefined) {
    return { kind: "sweep", modes: [mode] };
  }
  const trial = Number(trialText);
  if (!/^\d+$/.test(trialText) || !Number.isSafeInteger(trial)) {
    return { kind: "usage" };
  }
  return { kind: "trial", mode, trial };
}
