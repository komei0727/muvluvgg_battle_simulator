import { Ajv, type ValidateFunction } from "ajv";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  toBattleLogEvents,
  type BattleLogEvent,
} from "../../application/observation/battle-log-event.js";
import { projectEventsForLogLevel } from "../../application/observation/battle-log-projection.js";
import { SimulateBattleUseCase } from "../../application/simulation/simulate-battle-use-case.js";
import { SimulateTacticalExerciseUseCase } from "../../application/simulation/simulate-tactical-exercise-use-case.js";
import { SimulateTotalWarUseCase } from "../../application/simulation/simulate-total-war-use-case.js";
import { ManualClock } from "../../testing/clock/manual-clock.js";
import {
  continuousDamageLogCases,
  markerRemovalLogCases,
  type EffectLogCase,
} from "../../testing/fixtures/effect-log-events.js";
import { FixedBattleIdGenerator } from "../../testing/id/fixed-battle-id-generator.js";
import { SequenceRandomSourceFactory } from "../../testing/random/sequence-random-source-factory.js";
import { CatalogBuilder } from "../../testing/scenario/catalog-builder.js";
import {
  battleCommand,
  tacticalExerciseCommand,
  unitDefinition,
} from "../../testing/scenario/definition-builders.js";
import { buildServer } from "./build-server.js";
import { battleSimulationResponseDocSchema } from "./schemas/simulation/simulation-schema.js";
import { tacticalExerciseResponseDocSchema } from "./schemas/simulation/tactical-exercise-schema.js";
import { totalWarResponseDocSchema } from "./schemas/simulation/total-war-schema.js";

/**
 * 解除結果・付与成功・付与拒否の公開契約（決定一覧 B171・B172・B177・B179・B181・B182）。
 *
 * 付与・解除処理が実際に記録したイベントを各モードの詳細応答に載せ、HTTPの直列化を通した
 * 本文を公開文書のschemaで検証する。実行時の応答schemaは`details`を制約しないため、
 * 項目の欠落・混入はこの照合でしか見つからない。
 */
const MODES = ["BATTLE", "TACTICAL_EXERCISE", "TOTAL_WAR"] as const;
type Mode = (typeof MODES)[number];

const PATHS: Readonly<Record<Mode, string>> = {
  BATTLE: "/api/v1/battle-simulations",
  TACTICAL_EXERCISE: "/api/v1/tactical-exercises",
  TOTAL_WAR: "/api/v1/total-war-simulations",
};

function formation(unitDefinitionId: string) {
  return {
    units: [{ unitDefinitionId, position: { column: 0, row: "FRONT" } }],
    memoryDefinitionIds: [],
  };
}

const DETAILED = { options: { logLevel: "DETAILED" } };
const PAYLOADS: Readonly<Record<Mode, object>> = {
  BATTLE: {
    allyFormation: formation("UNIT_ALLY"),
    enemyFormation: formation("UNIT_ENEMY"),
    turnLimit: 1,
    ...DETAILED,
  },
  TACTICAL_EXERCISE: {
    allyFormation: formation("UNIT_ALLY"),
    enemyFormation: formation("UNIT_EXERCISE"),
    ...DETAILED,
  },
  TOTAL_WAR: {
    allyFormations: [formation("UNIT_ALLY")],
    enemyFormations: [formation("UNIT_ENEMY")],
    ...DETAILED,
  },
};

interface DetailedBody {
  readonly events: readonly {
    readonly type: string;
    readonly details: Record<string, unknown>;
  }[];
}

const CONTINUOUS_DAMAGE_CASES = continuousDamageLogCases();
const MARKER_REMOVAL_CASES = markerRemovalLogCases();

function inEveryMode<T>(cases: readonly T[]): (T & { readonly mode: Mode })[] {
  return MODES.flatMap((mode) => cases.map((entry) => ({ ...entry, mode })));
}

describe("解除・付与成功・付与拒否の公開契約", () => {
  let app: FastifyInstance;
  let publishedEvents: readonly BattleLogEvent[] = [];
  let validators: Readonly<Record<Mode, ValidateFunction>>;

  beforeAll(async () => {
    const dependencies = {
      battleCatalog: new CatalogBuilder()
        .withUnit(
          unitDefinition("UNIT_ALLY"),
          unitDefinition("UNIT_ENEMY"),
          unitDefinition("UNIT_EXERCISE", { category: "EXERCISE_ENEMY", exerciseActive: true }),
        )
        .build(),
      battleIdGenerator: new FixedBattleIdGenerator(["B_1", "B_2", "B_3"]),
      randomSourceFactory: new SequenceRandomSourceFactory(Array.from({ length: 200 }, () => 0.99)),
      clock: new ManualClock(0),
    };
    const context = { requestId: "effect-log-contract", deadlineEpochMs: Number.MAX_SAFE_INTEGER };
    const { turnLimit: _turnLimit, allyFormation, enemyFormation, logLevel } = battleCommand();
    const battle = new SimulateBattleUseCase(dependencies).execute(battleCommand(), context);
    const exercise = new SimulateTacticalExerciseUseCase(dependencies).execute(
      tacticalExerciseCommand({
        enemyFormation: {
          slots: enemyFormation.slots.map((slot) => ({
            ...slot,
            unitDefinitionId: unitDefinition("UNIT_EXERCISE").unitDefinitionId,
          })),
          memoryDefinitionIds: [],
        },
      }),
      context,
    );
    const totalWar = new SimulateTotalWarUseCase(dependencies).execute(
      { allyFormations: [allyFormation], enemyFormations: [enemyFormation], logLevel },
      context,
    );
    // 各モードの実際の結果を土台にし、イベント列だけを検証対象へ差し替える。
    const withPublishedEvents = <T extends object>(result: T) =>
      Promise.resolve({ ...result, events: publishedEvents, stateTransitions: [] });
    app = await buildServer(
      { execute: () => withPublishedEvents(battle) },
      {
        exerciseUseCase: { executeTacticalExercise: () => withPublishedEvents(exercise) },
        totalWarUseCase: { executeTotalWar: () => withPublishedEvents(totalWar) },
      },
    );
    const compile = (schema: object) => new Ajv({ strict: false }).compile(schema);
    validators = {
      BATTLE: compile(battleSimulationResponseDocSchema),
      TACTICAL_EXERCISE: compile(tacticalExerciseResponseDocSchema),
      TOTAL_WAR: compile(totalWarResponseDocSchema),
    };
  });

  afterAll(async () => {
    await app.close();
  });

  async function respond(mode: Mode, { events }: EffectLogCase): Promise<DetailedBody> {
    publishedEvents = toBattleLogEvents(projectEventsForLogLevel(events, "DETAILED"), events, []);
    const response = await app.inject({
      method: "POST",
      url: PATHS[mode],
      payload: PAYLOADS[mode],
    });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<DetailedBody>();
  }

  function detailsOf(body: DetailedBody, type: string): Record<string, unknown> {
    const found = body.events.filter((event) => event.type === type);
    expect(found).toHaveLength(1);
    return found[0]!.details;
  }

  /** 対象イベントの`details`だけを差し替えた本文が契約を満たすか。 */
  function accepts(
    mode: Mode,
    body: DetailedBody,
    type: string,
    details: Record<string, unknown>,
  ): boolean {
    return validators[mode]({
      ...body,
      events: body.events.map((event) => (event.type === type ? { ...event, details } : event)),
    });
  }

  async function expectPublished(mode: Mode, entry: EffectLogCase): Promise<void> {
    const body = await respond(mode, entry);
    expect(detailsOf(body, entry.type)).toMatchObject(entry.expected);
    const validate = validators[mode];
    expect(validate(body), JSON.stringify(validate.errors?.slice(0, 5))).toBe(true);
  }

  it.each(inEveryMode(CONTINUOUS_DAMAGE_CASES))(
    "API-OPENAPI-047 [R-EFF-03, R-STS-01]: $mode publishes $name with its kind and full classification",
    async ({ mode, ...entry }) => expectPublished(mode, entry),
  );

  it.each(inEveryMode(MARKER_REMOVAL_CASES))(
    "API-OPENAPI-048 [R-EFF-10]: $mode publishes the removal totals for $name",
    async ({ mode, ...entry }) => expectPublished(mode, entry),
  );

  const REMOVAL_KEYS = [
    "markerId",
    "totalStackBefore",
    "totalStackAfter",
    "stackDelta",
    "removedStackCount",
  ] as const;

  it.each(inEveryMode([...CONTINUOUS_DAMAGE_CASES, ...MARKER_REMOVAL_CASES]))(
    "API-OPENAPI-049 [R-EFF-03, R-EFF-10]: $mode rejects $name when any of its discriminated fields is missing",
    async ({ mode, ...entry }) => {
      const body = await respond(mode, entry);
      const details = detailsOf(body, entry.type);
      const required =
        entry.type === "EFFECT_ACTION_COMPLETED"
          ? REMOVAL_KEYS
          : (["effectKind", "categories", "continuousDamageKind"] as const);
      const acceptedWithout = required.filter((key) => {
        const { [key]: _omitted, ...rest } = details;
        return accepts(mode, body, entry.type, rest);
      });
      expect(acceptedWithout).toEqual([]);
    },
  );

  it.each(inEveryMode([...CONTINUOUS_DAMAGE_CASES, ...MARKER_REMOVAL_CASES]))(
    "API-OPENAPI-050 [R-EFF-03, R-EFF-10]: $mode rejects the fields of $name on another effect kind, one field at a time",
    async ({ mode, ...entry }) => {
      const body = await respond(mode, entry);
      const details = detailsOf(body, entry.type);
      const [kindField, otherKind, forbidden] =
        entry.type === "EFFECT_ACTION_COMPLETED"
          ? (["effectActionKind", "APPLY_MARKER", REMOVAL_KEYS] as const)
          : (["effectKind", "APPLY_STAT_MOD", ["continuousDamageKind"]] as const);
      const plain: Record<string, unknown> = Object.fromEntries(
        Object.entries(details).filter(([key]) => !(forbidden as readonly string[]).includes(key)),
      );
      plain[kindField] = otherKind;
      // 混入を除けば正しい応答であり、拒否の理由が混入だけであることを確かめる。
      expect(accepts(mode, body, entry.type, plain)).toBe(true);
      const acceptedWith = forbidden.filter((key) =>
        accepts(mode, body, entry.type, { ...plain, [key]: details[key] }),
      );
      expect(acceptedWith).toEqual([]);
    },
  );
});
