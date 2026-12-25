import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import {
  buildServer,
  type SimulateBattleUseCasePort,
  type SimulateCombinedExerciseUseCasePort,
  type SimulateTotalWarUseCasePort,
} from "../../presentation/http/build-server.js";
import {
  buildGearEffects,
  gearEffectsFingerprint,
} from "../../application/catalog/gear-effect-catalog.js";
import type { BattleSimulationCatalogResult } from "../../application/catalog/get-battle-simulation-catalog-use-case.js";
import { toSimulateBattleCommand } from "../../application/simulation/simulate-battle-request-mapper.js";
import { SimulateBattleUseCase } from "../../application/simulation/simulate-battle-use-case.js";
import { toSimulateCombinedExerciseCommand } from "../../application/simulation/simulate-combined-exercise-request-mapper.js";
import { SimulateCombinedExerciseUseCase } from "../../application/simulation/simulate-combined-exercise-use-case.js";
import { toSimulateTotalWarCommand } from "../../application/simulation/simulate-total-war-request-mapper.js";
import { SimulateTotalWarUseCase } from "../../application/simulation/simulate-total-war-use-case.js";
import { SimulationCapacityExceededError } from "../../application/simulation/simulation-capacity-exceeded-error.js";
import type { SimulationExecutionContext } from "../../application/simulation/simulation-execution-context.js";
import {
  createEffectActionDefinitionId,
  createMarkerId,
  createSkillDefinitionId,
} from "../../domain/catalog/definitions/catalog-ids.js";
import { createEncounterDefinition } from "../../domain/catalog/definitions/encounter-definition.js";
import type { SkillDefinition } from "../../domain/catalog/definitions/skill-definition.js";
import type { BattleCatalog } from "../../domain/ports/battle-catalog.js";
import { loadCatalogFromDirectory } from "../../infrastructure/catalog/runtime/catalog-file-loader.js";
import { ManualClock } from "../clock/manual-clock.js";
import { FixedBattleIdGenerator } from "../id/fixed-battle-id-generator.js";
import { SequenceRandomSourceFactory } from "../random/sequence-random-source-factory.js";
import { CatalogBuilder, type TestBattleCatalog } from "../scenario/catalog-builder.js";
import {
  attackSkill,
  damageEffectAction,
  statModEffectAction,
  unitDefinition,
} from "../scenario/definition-builders.js";

/**
 * `docs/ui-design/06_UIテスト戦略.md`§5が名指す12ファイル。生成器の出力キーは
 * 常にこの一覧と一致する（`build-ui-fixtures.test.ts`が突き合わせる）。
 */
export const UI_FIXTURE_FILENAMES = [
  "m4.5-catalog.json",
  "m4-success-minimal.json",
  "m4-success-duplicate-definition.json",
  "success-unknown-event.json",
  "error-invalid-command.json",
  "error-capacity.json",
  "malformed-success.json",
  "total-war-success.json",
  "total-war-error-invalid-command.json",
  "effect-log-success.json",
  "combined-exercise-success.json",
  "combined-exercise-error-invalid-command.json",
] as const;

export type UiFixtureFilename = (typeof UI_FIXTURE_FILENAMES)[number];

/**
 * `build-server.test.ts` / `openapi-test-use-case.ts`と同じ薄いdirect adapter。
 * Worker Pool越しの実行を、同じ変換（`toSimulateBattleCommand`）をメインスレッド内で
 * 直接呼ぶ形へ差し替える——契約fixtureはHTTPシリアライズだけを実サーバー経由で
 * 得たいのであって、Workerスレッド境界そのものを検証対象にしないため。
 */
function toDirectExecutor(useCase: SimulateBattleUseCase): SimulateBattleUseCasePort {
  return {
    execute: (request, context: SimulationExecutionContext) =>
      Promise.resolve(useCase.execute(toSimulateBattleCommand(request), context)),
  };
}

const STRIKER_SKILL_ID = "SKL_UI_FIXTURE_STRIKE";
const STRIKER_EFFECT_ACTION_ID = "ACT_UI_FIXTURE_STRIKE";

/**
 * 1体で敵を確実に1ターン目で撃破できる最小Catalog。attack(1000) - defense(10)の
 * 大きな差分で威力計算の詳細を気にせず必殺化し（`R-DMG-01`）、`guaranteedHit`と
 * `criticalMode: "PREVENTED"`で命中・会心の乱数消費を無くす。敵は
 * `activeSkillDefinitionIds: []`のため常にWAITし、行動順の乱数だけが残る
 * ——`randomValues`に十分な定数バッファを積んで賄う。
 */
function buildFixtureCatalog() {
  return new CatalogBuilder()
    .withUnit(
      unitDefinition("UNIT_UI_FIXTURE_ALLY", {
        baseStats: { attack: 1000 },
        activeSkillDefinitionIds: [createSkillDefinitionId(STRIKER_SKILL_ID)],
      }),
      unitDefinition("UNIT_UI_FIXTURE_ENEMY"),
    )
    .withSkill(attackSkill(STRIKER_SKILL_ID, STRIKER_EFFECT_ACTION_ID, { guaranteedHit: true }))
    .withEffectAction(damageEffectAction(STRIKER_EFFECT_ACTION_ID, 1, "PREVENTED"))
    .build();
}

function buildFixtureUseCase(
  battleId: string,
  battleCatalog: BattleCatalog = buildFixtureCatalog(),
): SimulateBattleUseCasePort {
  return toDirectExecutor(
    new SimulateBattleUseCase({
      battleCatalog,
      battleIdGenerator: new FixedBattleIdGenerator([battleId]),
      randomSourceFactory: new SequenceRandomSourceFactory(Array.from({ length: 10 }, () => 0.99)),
      clock: new ManualClock(0),
    }),
  );
}

function unitSlot(unitDefinitionId: string, column: 0 | 1 | 2, row: "FRONT" | "REAR" = "FRONT") {
  return { unitDefinitionId, position: { column, row } };
}

async function postBattleSimulation(
  app: FastifyInstance,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/battle-simulations",
    payload,
  });
  return response.json<Record<string, unknown>>();
}

async function buildMinimalSuccessFixture(): Promise<Record<string, unknown>> {
  const app = await buildServer(buildFixtureUseCase("B_UI_FIXTURE_MINIMAL"));
  try {
    return await postBattleSimulation(app, {
      allyFormation: {
        units: [unitSlot("UNIT_UI_FIXTURE_ALLY", 0)],
        memoryDefinitionIds: [],
      },
      enemyFormation: {
        units: [unitSlot("UNIT_UI_FIXTURE_ENEMY", 0)],
        memoryDefinitionIds: [],
      },
      turnLimit: 3,
      // 既定はSUMMARY（finalState/events/stateTransitionsを返さない）。契約
      // fixtureはevents/stateTransitionsを含む完全な形が要るためDETAILEDを明示する。
      options: { logLevel: "DETAILED" },
    });
  } finally {
    await app.close();
  }
}

async function buildDuplicateDefinitionSuccessFixture(): Promise<Record<string, unknown>> {
  const app = await buildServer(buildFixtureUseCase("B_UI_FIXTURE_DUPLICATE"));
  try {
    return await postBattleSimulation(app, {
      allyFormation: {
        units: [unitSlot("UNIT_UI_FIXTURE_ALLY", 0), unitSlot("UNIT_UI_FIXTURE_ALLY", 1)],
        memoryDefinitionIds: [],
      },
      enemyFormation: {
        units: [unitSlot("UNIT_UI_FIXTURE_ENEMY", 0)],
        memoryDefinitionIds: [],
      },
      turnLimit: 3,
      options: { logLevel: "DETAILED" },
    });
  } finally {
    await app.close();
  }
}

const EFFECT_LOG_CATALOG_DIR = fileURLToPath(
  new URL("../../infrastructure/catalog/__fixtures__/runtime/valid/effect-log", import.meta.url),
);

/**
 * 炎上の付与成功・免疫による拒否と、マーカーの解除・未所持の見送りを含む応答。付与・解除の
 * 公開ログ（決定一覧 B171・B172）を、UIが実サーバーの出力で読めることを確かめるために使う。
 */
async function buildEffectLogSuccessFixture(): Promise<Record<string, unknown>> {
  const app = await buildServer(
    buildFixtureUseCase(
      "B_UI_FIXTURE_EFFECT_LOG",
      loadCatalogFromDirectory(EFFECT_LOG_CATALOG_DIR),
    ),
  );
  try {
    return await postBattleSimulation(app, {
      allyFormation: { units: [unitSlot("UNIT_001", 0)], memoryDefinitionIds: [] },
      enemyFormation: { units: [unitSlot("UNIT_001", 0)], memoryDefinitionIds: [] },
      turnLimit: 1,
      options: { logLevel: "DETAILED" },
    });
  } finally {
    await app.close();
  }
}

/**
 * 実装は未知のevent typeを絶対に発行しない（発行し得るなら既知のはずである）ため、
 * 「未知typeへUIが耐える」ことを検証するfixtureは実サーバーからは作れない。
 * 実際に生成した成功レスポンスへ、末尾へ1件だけ未知typeのeventを追記する
 * ——他の全フィールドは実生成のまま、この1点だけが意図的な合成である
 * （`apps/ui/e2e/fixtures/battle-success.ts`の`MYSTERIOUS_FUTURE_EVENT`と同じ方針）。
 */
function appendUnknownEvent(success: Record<string, unknown>): Record<string, unknown> {
  const events = success["events"] as Array<Record<string, unknown>>;
  const lastEvent = events[events.length - 1];
  const nextSequence = typeof lastEvent?.["sequence"] === "number" ? lastEvent["sequence"] + 1 : 1;
  return {
    ...success,
    events: [
      ...events,
      {
        sequence: nextSequence,
        type: "UI_FIXTURE_FUTURE_EVENT",
        turnNumber:
          success["result"] && (success["result"] as Record<string, unknown>)["completedTurn"],
        cycleNumber: 1,
        stateVersionAfter: lastEvent?.["stateVersionAfter"],
        details: {
          note: "REF-053: synthetic — no real event type is ever unknown to its own server",
        },
      },
    ],
  };
}

/**
 * `unitSummaries`はUIの`response-validator`が必須とする集計配列（
 * `docs/ddd/10_API設計.md`「UnitBattleSummaryResponse」）。実サーバーは常にこれを
 * 返すため、契約違反の200を再現するにはやはり実生成レスポンスからの意図的な
 * 欠落しか作りようがない。
 */
function dropUnitSummaries(success: Record<string, unknown>): Record<string, unknown> {
  const { unitSummaries: _dropped, ...withoutUnitSummaries } = success;
  return withoutUnitSummaries;
}

/**
 * error normalizerはHTTP status（429/503/504等）を意味づけに使う
 * （`error-normalizer.ts`の`kindByStatus`）ため、error fixtureはbodyだけでなく
 * statusも運ぶ。statusを外へ出さずbodyだけをdrift検査すると、例えば容量超過が
 * 503から500へ変わってもbodyが同じ形のままなら生成差分が出ず気づけない。
 */
export interface HttpFixture {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

/** 期待するstatusと違えば、生成時点で気づけるよう即座に失敗させる。 */
function requireStatus(response: { readonly statusCode: number }, expected: number): number {
  if (response.statusCode !== expected) {
    throw new Error(
      `REF-053 fixture generator expected HTTP ${expected} but the server returned ${response.statusCode}`,
    );
  }
  return response.statusCode;
}

async function buildInvalidCommandErrorFixture(): Promise<HttpFixture> {
  const app = await buildServer(buildFixtureUseCase("B_UI_FIXTURE_UNUSED"));
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/battle-simulations",
      payload: {
        allyFormation: {
          units: [unitSlot("UNIT_UI_FIXTURE_ALLY", 0)],
          memoryDefinitionIds: [],
        },
        enemyFormation: {
          units: [unitSlot("UNIT_UI_FIXTURE_ENEMY", 0)],
          memoryDefinitionIds: [],
        },
        // API-CONTRACT-009: JSON Schemaではなくコマンド検証で拒否される値域外。
        turnLimit: 0,
      },
    });
    return { status: requireStatus(response, 422), body: response.json<Record<string, unknown>>() };
  } finally {
    await app.close();
  }
}

async function buildCapacityErrorFixture(): Promise<HttpFixture> {
  // API-CONTRACT-021: 容量超過はUseCase自体を実行しないため、Worker Pool不足を
  // 表す最小のstub UseCaseで足りる（実装済みの契約テストと同じ形）。
  const app = await buildServer({
    execute: () => {
      throw new SimulationCapacityExceededError();
    },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/battle-simulations",
      payload: {
        allyFormation: {
          units: [unitSlot("UNIT_UI_FIXTURE_ALLY", 0)],
          memoryDefinitionIds: [],
        },
        enemyFormation: {
          units: [unitSlot("UNIT_UI_FIXTURE_ENEMY", 0)],
          memoryDefinitionIds: [],
        },
        turnLimit: 3,
      },
    });
    return { status: requireStatus(response, 503), body: response.json<Record<string, unknown>>() };
  } finally {
    await app.close();
  }
}

const UNUSED_BATTLE_USE_CASE: SimulateBattleUseCasePort = {
  execute: () => {
    throw new Error("REF-053 catalog fixture never exercises the battle-simulation use case");
  },
};

const TOTAL_WAR_PATH = "/api/v1/total-war-simulations";

/**
 * 総力戦も戦闘POSTと同じ最小Catalogを使う。1編成1体の総力戦では乱数を行動順だけでなく
 * 編成ごとに消費するため、戦闘POSTより多い定数バッファを積む。
 */
function buildTotalWarFixtureUseCase(battleId: string): SimulateTotalWarUseCasePort {
  const useCase = new SimulateTotalWarUseCase({
    battleCatalog: buildFixtureCatalog(),
    battleIdGenerator: new FixedBattleIdGenerator([battleId]),
    randomSourceFactory: new SequenceRandomSourceFactory(Array.from({ length: 200 }, () => 0.99)),
    clock: new ManualClock(0),
  });
  return {
    executeTotalWar: (request, context: SimulationExecutionContext) =>
      Promise.resolve(useCase.execute(toSimulateTotalWarCommand(request), context)),
  };
}

function singleUnitFormation(unitDefinitionId: string) {
  return { units: [unitSlot(unitDefinitionId, 0)], memoryDefinitionIds: [] };
}

/**
 * 味方の編成1が敵の編成1を倒し、途中出撃した敵の編成2（編成1と同じユニットなので
 * 再登場補正を受ける。R-TWR-02）も倒して勝つ。味方の編成2は控えのまま終わり、
 * `deployed: false`の行として`unitRoster`・`unitSummaries`にだけ現れる。
 */
async function buildTotalWarSuccessFixture(): Promise<Record<string, unknown>> {
  const app = await buildServer(UNUSED_BATTLE_USE_CASE, {
    totalWarUseCase: buildTotalWarFixtureUseCase("B_UI_FIXTURE_TOTAL_WAR"),
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: TOTAL_WAR_PATH,
      payload: {
        allyFormations: [
          singleUnitFormation("UNIT_UI_FIXTURE_ALLY"),
          singleUnitFormation("UNIT_UI_FIXTURE_ALLY"),
        ],
        enemyFormations: [
          singleUnitFormation("UNIT_UI_FIXTURE_ENEMY"),
          singleUnitFormation("UNIT_UI_FIXTURE_ENEMY"),
        ],
        // 途中出撃の`addedUnits`・`FORMATION_DEPLOYED`を含む完全な形が要るためDETAILEDにする。
        options: { logLevel: "DETAILED" },
      },
    });
    requireStatus(response, 200);
    return response.json<Record<string, unknown>>();
  } finally {
    await app.close();
  }
}

/** R-TWR-01 #3: 1編成内の同じユニット定義は、編成の添字を含むpathで422になる。 */
async function buildTotalWarInvalidCommandErrorFixture(): Promise<HttpFixture> {
  const app = await buildServer(UNUSED_BATTLE_USE_CASE, {
    totalWarUseCase: buildTotalWarFixtureUseCase("B_UI_FIXTURE_UNUSED"),
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: TOTAL_WAR_PATH,
      payload: {
        allyFormations: [singleUnitFormation("UNIT_UI_FIXTURE_ALLY")],
        enemyFormations: [
          singleUnitFormation("UNIT_UI_FIXTURE_ENEMY"),
          {
            units: [unitSlot("UNIT_UI_FIXTURE_ENEMY", 0), unitSlot("UNIT_UI_FIXTURE_ENEMY", 1)],
            memoryDefinitionIds: [],
          },
        ],
        options: { logLevel: "SUMMARY" },
      },
    });
    return { status: requireStatus(response, 422), body: response.json<Record<string, unknown>>() };
  } finally {
    await app.close();
  }
}

const COMBINED_EXERCISE_PATH = "/api/v1/combined-exercise-simulations";
const COMBINED_EXERCISE_ENCOUNTER_ID = "ENC_UI_FIXTURE_ACTIVE";
const GUARD_SKILL_ID = "SKL_UI_FIXTURE_GUARD_STRIKE";
const BOSS_SKILL_ID = "SKL_UI_FIXTURE_BOSS_STRIKE";
const GUARD_DEBUFF_EFFECT_ACTION_ID = "ACT_UI_FIXTURE_GUARD_DEBUFF";
const GUARD_MARKER_EFFECT_ACTION_ID = "ACT_UI_FIXTURE_GUARD_MARKER";

/** 取り巻き1体とボス1体。Catalog fixtureの固定編成と、実行に使うCatalogの固定編成を同じ配置にする。 */
const COMBINED_EXERCISE_ENCOUNTER_UNITS = [
  {
    unitDefinitionId: "UNIT_UI_FIXTURE_CEX_ESCORT",
    position: { column: 0, row: "FRONT" },
    boss: false,
  },
  {
    unitDefinitionId: "UNIT_UI_FIXTURE_CEX_BOSS",
    position: { column: 1, row: "REAR" },
    boss: true,
  },
] as const;

/**
 * 守備役の攻撃。ダメージに続けて、付与者の行動で数えるデバフと「付与者が倒れると解除」の
 * Markerを付け、撤退時の解除（R-CEX-05 #1の2種類）を応答に含める。
 */
function guardStrikeSkill(): SkillDefinition {
  const strike = attackSkill(GUARD_SKILL_ID, STRIKER_EFFECT_ACTION_ID, { guaranteedHit: true });
  if (strike.resolution.kind !== "IMMEDIATE") {
    throw new Error("attackSkill must resolve immediately");
  }
  return {
    ...strike,
    resolution: {
      ...strike.resolution,
      steps: strike.resolution.steps.map((step) =>
        step.kind === "ACTION"
          ? {
              ...step,
              actions: [
                ...step.actions,
                ...[GUARD_DEBUFF_EFFECT_ACTION_ID, GUARD_MARKER_EFFECT_ACTION_ID].map((id) => ({
                  effectActionDefinitionId: createEffectActionDefinitionId(id),
                })),
              ],
            }
          : step,
      ),
    },
  };
}

/**
 * 味方の攻撃役はボスの1撃で倒れ、守備役は5ターン耐える。攻撃役だけの編成は全滅で、守備役の
 * いる編成は5ターン経過の撤退で終わるため、1回の実行に両方の終了理由が現れる。
 */
function buildCombinedExerciseFixtureCatalog(): TestBattleCatalog {
  return new CatalogBuilder()
    .withUnit(
      unitDefinition("UNIT_UI_FIXTURE_ALLY", {
        baseStats: { attack: 1000, actionSpeed: 20, maximumAp: 1 },
        activeSkillDefinitionIds: [createSkillDefinitionId(STRIKER_SKILL_ID)],
      }),
      unitDefinition("UNIT_UI_FIXTURE_GUARD", {
        baseStats: { attack: 400, defense: 100_000, actionSpeed: 15, maximumAp: 1 },
        activeSkillDefinitionIds: [createSkillDefinitionId(GUARD_SKILL_ID)],
      }),
      unitDefinition("UNIT_UI_FIXTURE_CEX_ESCORT", { category: "COMBINED_EXERCISE_ENEMY" }),
      unitDefinition("UNIT_UI_FIXTURE_CEX_BOSS", {
        category: "COMBINED_EXERCISE_ENEMY",
        baseStats: { maximumHp: 900, attack: 1000, maximumAp: 1 },
        activeSkillDefinitionIds: [createSkillDefinitionId(BOSS_SKILL_ID)],
      }),
    )
    .withSkill(
      ...[STRIKER_SKILL_ID, BOSS_SKILL_ID].map((skillId) =>
        attackSkill(skillId, STRIKER_EFFECT_ACTION_ID, { guaranteedHit: true }),
      ),
      guardStrikeSkill(),
    )
    .withEffectAction(
      damageEffectAction(STRIKER_EFFECT_ACTION_ID, 1, "PREVENTED"),
      // 会心は起きないため、会心率のデバフはダメージとスコアを動かさない。
      statModEffectAction(GUARD_DEBUFF_EFFECT_ACTION_ID, {
        stat: "CRITICAL_RATE",
        value: -0.05,
        timeLimit: { unit: "ACTION", count: 2, owner: "EFFECT_SOURCE" },
      }),
      {
        kind: "APPLY_MARKER",
        effectActionDefinitionId: createEffectActionDefinitionId(GUARD_MARKER_EFFECT_ACTION_ID),
        metadata: { tags: [] },
        payload: {
          markerId: createMarkerId("MARKER_UI_FIXTURE_GUARD"),
          stack: { policy: "ADD", max: 3 },
          duration: { dispellable: true, linkedEffectGroupId: null, removeOnSourceDefeated: true },
        },
      },
    )
    .withEncounter(
      createEncounterDefinition({
        encounterId: COMBINED_EXERCISE_ENCOUNTER_ID,
        displayName: "UI Fixture Encounter",
        active: true,
        units: COMBINED_EXERCISE_ENCOUNTER_UNITS.map(({ boss, ...unit }) => ({
          ...unit,
          ...(boss ? { boss } : {}),
        })),
      }),
    )
    .build();
}

async function postCombinedExercise(
  battleId: string,
  payload: Record<string, unknown>,
  expectedStatus: number,
): Promise<HttpFixture> {
  const useCase = new SimulateCombinedExerciseUseCase({
    battleCatalog: buildCombinedExerciseFixtureCatalog(),
    battleIdGenerator: new FixedBattleIdGenerator([battleId]),
    randomSourceFactory: new SequenceRandomSourceFactory(Array.from({ length: 500 }, () => 0.99)),
    clock: new ManualClock(0),
  });
  const port: SimulateCombinedExerciseUseCasePort = {
    executeCombinedExercise: (request, context: SimulationExecutionContext) =>
      Promise.resolve(useCase.execute(toSimulateCombinedExerciseCommand(request), context)),
  };
  const app = await buildServer(UNUSED_BATTLE_USE_CASE, { combinedExerciseUseCase: port });
  try {
    const response = await app.inject({ method: "POST", url: COMBINED_EXERCISE_PATH, payload });
    return {
      status: requireStatus(response, expectedStatus),
      body: response.json<Record<string, unknown>>(),
    };
  } finally {
    await app.close();
  }
}

/**
 * 編成1は全滅、編成2・3は5ターン経過で撤退する。攻撃役は3編成すべてに居るため、
 * 再登場（R-CEX-02）の1〜3回目がすべて`unitRoster`に現れる。
 */
async function buildCombinedExerciseSuccessFixture(): Promise<Record<string, unknown>> {
  const guarded = {
    units: [unitSlot("UNIT_UI_FIXTURE_ALLY", 0), unitSlot("UNIT_UI_FIXTURE_GUARD", 1)],
    memoryDefinitionIds: [],
  };
  const { body } = await postCombinedExercise(
    "B_UI_FIXTURE_COMBINED_EXERCISE",
    {
      allyFormations: [singleUnitFormation("UNIT_UI_FIXTURE_ALLY"), guarded, guarded],
      encounterId: COMBINED_EXERCISE_ENCOUNTER_ID,
      options: { logLevel: "DETAILED" },
    },
    200,
  );
  return body;
}

/** R-CEX-01 #3: 1編成内の同じユニット定義は、編成の添字を含むpathで422になる。 */
function buildCombinedExerciseInvalidCommandErrorFixture(): Promise<HttpFixture> {
  return postCombinedExercise(
    "B_UI_FIXTURE_UNUSED",
    {
      allyFormations: [
        singleUnitFormation("UNIT_UI_FIXTURE_ALLY"),
        {
          units: [unitSlot("UNIT_UI_FIXTURE_ALLY", 0), unitSlot("UNIT_UI_FIXTURE_ALLY", 1)],
          memoryDefinitionIds: [],
        },
      ],
      encounterId: COMBINED_EXERCISE_ENCOUNTER_ID,
      options: { logLevel: "DETAILED" },
    },
    422,
  );
}

function buildCatalogResult(): BattleSimulationCatalogResult {
  const gearEffects = buildGearEffects();
  const catalogRevision = "ui-fixture-catalog-rev-1";
  return {
    catalogRevision,
    gearEffects,
    representationRevision: `${catalogRevision}+gear.${gearEffectsFingerprint(gearEffects)}`,
    units: [
      {
        unitDefinitionId: "UNIT_UI_FIXTURE_ALLY",
        displayName: "UI Fixture Ally",
        characterName: "UI Fixture Ally",
        category: "PLAYABLE",
        attribute: "AGGRESSIVE",
        unitType: "PHYSICAL",
        role: "PHYSICAL_ATTACKER",
        positionAptitudes: ["FRONT", "BACK"],
      },
      {
        unitDefinitionId: "UNIT_UI_FIXTURE_ENEMY",
        displayName: "UI Fixture Enemy",
        characterName: "UI Fixture Enemy",
        category: "PLAYABLE",
        attribute: "AGGRESSIVE",
        unitType: "PHYSICAL",
        role: "PHYSICAL_ATTACKER",
        positionAptitudes: ["FRONT", "BACK"],
      },
      // R-TEX-11 #1/#4: 戦術演習専用ユニットの表現（category/exerciseActive）。
      {
        unitDefinitionId: "UNIT_UI_FIXTURE_EXERCISE",
        displayName: "UI Fixture Exercise Enemy",
        characterName: "UI Fixture Exercise Enemy",
        category: "EXERCISE_ENEMY",
        exerciseActive: true,
        attribute: "AGGRESSIVE",
        unitType: "PHYSICAL",
        role: "TANK",
        positionAptitudes: ["FRONT"],
      },
      {
        unitDefinitionId: "UNIT_UI_FIXTURE_GUARD",
        displayName: "UI Fixture Guard",
        characterName: "UI Fixture Guard",
        category: "PLAYABLE",
        attribute: "AGGRESSIVE",
        unitType: "PHYSICAL",
        role: "TANK",
        positionAptitudes: ["FRONT"],
      },
      {
        unitDefinitionId: "UNIT_UI_FIXTURE_CEX_ESCORT",
        displayName: "UI Fixture Combined Exercise Escort",
        characterName: "UI Fixture Combined Exercise Escort",
        category: "COMBINED_EXERCISE_ENEMY",
        attribute: "AGGRESSIVE",
        unitType: "PHYSICAL",
        role: "TANK",
        positionAptitudes: ["FRONT"],
      },
      {
        unitDefinitionId: "UNIT_UI_FIXTURE_CEX_BOSS",
        displayName: "UI Fixture Combined Exercise Boss",
        characterName: "UI Fixture Combined Exercise Boss",
        category: "COMBINED_EXERCISE_ENEMY",
        attribute: "AGGRESSIVE",
        unitType: "PHYSICAL",
        role: "PHYSICAL_ATTACKER",
        positionAptitudes: ["BACK"],
      },
    ],
    memories: [
      {
        memoryDefinitionId: "MEM_UI_FIXTURE",
        displayName: "UI Fixture Memory",
      },
    ],
    skills: [
      {
        skillDefinitionId: STRIKER_SKILL_ID,
        displayName: "UI Fixture Strike",
        skillType: "AS",
        ownerUnitDefinitionId: "UNIT_UI_FIXTURE_ALLY",
        slotLabel: "AS1",
      },
    ],
    effects: [
      { effectActionDefinitionId: STRIKER_EFFECT_ACTION_ID, kind: "DAMAGE" },
      // 分類項目と`constantMagnitude`を持つ要約の表現（戦闘fixtureは付与しない）。
      {
        effectActionDefinitionId: "ACT_UI_FIXTURE_ATK_UP",
        kind: "APPLY_STAT_MOD",
        stat: "ATTACK",
        valueType: "RATIO",
        constantMagnitude: 0.05,
      },
    ],
    // 開催が終わったものを先に置く。開催中を先に並べるのはUIの役割である。
    combinedExerciseEncounters: [
      {
        encounterId: "ENC_UI_FIXTURE_ENDED",
        displayName: "UI Fixture Ended Encounter",
        active: false,
        units: COMBINED_EXERCISE_ENCOUNTER_UNITS.filter((unit) => unit.boss),
      },
      {
        encounterId: COMBINED_EXERCISE_ENCOUNTER_ID,
        displayName: "UI Fixture Encounter",
        active: true,
        units: COMBINED_EXERCISE_ENCOUNTER_UNITS,
      },
    ],
  } as unknown as BattleSimulationCatalogResult;
}

async function buildCatalogFixture(): Promise<Record<string, unknown>> {
  const app = await buildServer(UNUSED_BATTLE_USE_CASE, {
    catalogUseCase: { execute: () => buildCatalogResult() },
  });
  try {
    const response = await app.inject({ method: "GET", url: "/api/v1/battle-simulation-catalog" });
    return response.json<Record<string, unknown>>();
  } finally {
    await app.close();
  }
}

/**
 * REF-053 (Issue #598): `apps/ui/src/test/fixtures/*.json`を実際に生成する。
 * `write-ui-fixtures-cli.ts`が書き出し、`check-ui-fixtures-cli.ts`が既存ファイルとの
 * drift（`mise run check-ui-fixtures`）を検査する——`ui:openapi:generate`/
 * `ui:openapi:check`（REF-052）と同じ生成・検査ペアの規約に倣う。
 */
export async function buildUiFixtures(): Promise<Record<UiFixtureFilename, unknown>> {
  const minimalSuccess = await buildMinimalSuccessFixture();

  return {
    "m4.5-catalog.json": await buildCatalogFixture(),
    "m4-success-minimal.json": minimalSuccess,
    "m4-success-duplicate-definition.json": await buildDuplicateDefinitionSuccessFixture(),
    "success-unknown-event.json": appendUnknownEvent(minimalSuccess),
    "error-invalid-command.json": await buildInvalidCommandErrorFixture(),
    "error-capacity.json": await buildCapacityErrorFixture(),
    "malformed-success.json": dropUnitSummaries(minimalSuccess),
    "total-war-success.json": await buildTotalWarSuccessFixture(),
    "total-war-error-invalid-command.json": await buildTotalWarInvalidCommandErrorFixture(),
    "effect-log-success.json": await buildEffectLogSuccessFixture(),
    "combined-exercise-success.json": await buildCombinedExerciseSuccessFixture(),
    "combined-exercise-error-invalid-command.json":
      await buildCombinedExerciseInvalidCommandErrorFixture(),
  };
}
