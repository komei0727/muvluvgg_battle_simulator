import { Ajv, type ValidateFunction } from "ajv";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SimulateBattleUseCase } from "../../application/simulation/simulate-battle-use-case.js";
import { SimulateTacticalExerciseUseCase } from "../../application/simulation/simulate-tactical-exercise-use-case.js";
import { SimulateTotalWarUseCase } from "../../application/simulation/simulate-total-war-use-case.js";
import { toSimulateBattleCommand } from "../../application/simulation/simulate-battle-request-mapper.js";
import { toSimulateTacticalExerciseCommand } from "../../application/simulation/simulate-tactical-exercise-request-mapper.js";
import { toSimulateTotalWarCommand } from "../../application/simulation/simulate-total-war-request-mapper.js";
import { createBattleId } from "../../domain/shared/ids.js";
import { ManualClock } from "../../testing/clock/manual-clock.js";
import {
  CONTINUOUS_DAMAGE_LOG_CASES,
  EFFECT_LOG_BYSTANDER,
  MARKER_REMOVAL_LOG_CASES,
  effectLogBattleCatalog,
  type EffectLogCase,
} from "../../testing/fixtures/effect-log-battles.js";
import { SequenceRandomSourceFactory } from "../../testing/random/sequence-random-source-factory.js";
import { buildServer } from "./build-server.js";
import { battleSimulationResponseDocSchema } from "./schemas/simulation/simulation-schema.js";
import { tacticalExerciseResponseDocSchema } from "./schemas/simulation/tactical-exercise-schema.js";
import { totalWarResponseDocSchema } from "./schemas/simulation/total-war-schema.js";

vi.mock(import("../../domain/battle/effects/marker-removal-service.js"), async (importOriginal) => {
  const original = await importOriginal();
  const { withRegrantDuringRemoval } =
    await import("../../testing/fixtures/regrant-during-removal.js");
  return {
    ...original,
    reduceMarkerStackSteps: withRegrantDuringRemoval(original.reduceMarkerStackSteps),
  };
});

/**
 * 解除結果・付与成功・付与拒否の公開契約（決定一覧 B171・B172・B177・B179・B181・B182）。
 *
 * 各ケースを各モードの実際の戦闘で起こし、そのモードのイベント生成・ログ変換・HTTPの直列化を
 * 通した本文を公開文書のschemaで検証する。実行時の応答schemaは`details`を制約しないため、
 * 項目の欠落・混入はこの照合でしか見つからない。
 *
 * 解除の途中で別のPSが再付与するケースだけは、戦闘の入力では起こせないため解除処理へ挟む
 * （`withRegrantDuringRemoval`）。
 */
const MODES = ["BATTLE", "TACTICAL_EXERCISE", "TOTAL_WAR"] as const;
type Mode = (typeof MODES)[number];

function formation(...unitDefinitionIds: readonly string[]) {
  return {
    units: unitDefinitionIds.map((unitDefinitionId, index) => ({
      unitDefinitionId,
      position: { column: 0, row: index === 0 ? "FRONT" : "REAR" },
    })),
    memoryDefinitionIds: [],
  };
}

function requestFor(mode: Mode, entry: EffectLogCase): { url: string; payload: object } {
  const ally = formation(entry.targetUnitDefinitionId, EFFECT_LOG_BYSTANDER);
  const options = { logLevel: "DETAILED" };
  switch (mode) {
    case "BATTLE":
      return {
        url: "/api/v1/battle-simulations",
        payload: {
          allyFormation: ally,
          enemyFormation: formation(entry.casterId),
          turnLimit: 1,
          options,
        },
      };
    case "TACTICAL_EXERCISE":
      return {
        url: "/api/v1/tactical-exercises",
        payload: {
          allyFormation: ally,
          enemyFormation: formation(entry.exerciseCasterId),
          options,
        },
      };
    case "TOTAL_WAR":
      return {
        url: "/api/v1/total-war-simulations",
        payload: {
          allyFormations: [ally],
          enemyFormations: [formation(entry.casterId)],
          options,
        },
      };
  }
}

interface DetailedBody {
  readonly events: readonly {
    readonly type: string;
    readonly details: Record<string, unknown>;
  }[];
}

function inEveryMode<T>(cases: readonly T[]): (T & { readonly mode: Mode })[] {
  return MODES.flatMap((mode) => cases.map((entry) => ({ ...entry, mode })));
}

describe("解除・付与成功・付与拒否の公開契約", () => {
  let app: FastifyInstance;
  let validators: Readonly<Record<Mode, ValidateFunction>>;

  beforeAll(async () => {
    const dependencies = {
      battleCatalog: effectLogBattleCatalog(),
      battleIdGenerator: { next: () => createBattleId("B_1") },
      randomSourceFactory: new SequenceRandomSourceFactory(Array.from({ length: 200 }, () => 0.99)),
      clock: new ManualClock(0),
    };
    const battle = new SimulateBattleUseCase(dependencies);
    const exercise = new SimulateTacticalExerciseUseCase(dependencies);
    const totalWar = new SimulateTotalWarUseCase(dependencies);
    app = await buildServer(
      {
        execute: (request, context) =>
          Promise.resolve(battle.execute(toSimulateBattleCommand(request), context)),
      },
      {
        exerciseUseCase: {
          executeTacticalExercise: (request, context) =>
            Promise.resolve(exercise.execute(toSimulateTacticalExerciseCommand(request), context)),
        },
        totalWarUseCase: {
          executeTotalWar: (request, context) =>
            Promise.resolve(totalWar.execute(toSimulateTotalWarCommand(request), context)),
        },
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

  async function respond(mode: Mode, entry: EffectLogCase): Promise<DetailedBody> {
    const response = await app.inject({ method: "POST", ...requestFor(mode, entry) });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<DetailedBody>();
  }

  /** ケースの最後の効果が記録した、検証対象のイベント。1戦闘にちょうど1件ある。 */
  function isSubject(entry: EffectLogCase, event: DetailedBody["events"][number]): boolean {
    return (
      event.type === entry.type &&
      event.details["effectActionDefinitionId"] === entry.actions[entry.actions.length - 1]
    );
  }

  function detailsOf(body: DetailedBody, entry: EffectLogCase): Record<string, unknown> {
    const found = body.events.filter((event) => isSubject(entry, event));
    expect(found).toHaveLength(1);
    return found[0]!.details;
  }

  /** 対象イベントの`details`だけを差し替えた本文が契約を満たすか。 */
  function accepts(
    mode: Mode,
    body: DetailedBody,
    entry: EffectLogCase,
    details: Record<string, unknown>,
  ): boolean {
    return validators[mode]({
      ...body,
      events: body.events.map((event) => (isSubject(entry, event) ? { ...event, details } : event)),
    });
  }

  async function expectPublished(mode: Mode, entry: EffectLogCase): Promise<void> {
    const body = await respond(mode, entry);
    expect(detailsOf(body, entry)).toMatchObject(entry.expected);
    const validate = validators[mode];
    expect(validate(body), JSON.stringify(validate.errors?.slice(0, 5))).toBe(true);
  }

  it.each(inEveryMode(CONTINUOUS_DAMAGE_LOG_CASES))(
    "API-OPENAPI-047 [R-EFF-03, R-STS-01]: $mode publishes $name with its kind and full classification",
    async ({ mode, ...entry }) => expectPublished(mode, entry),
  );

  it.each(inEveryMode(MARKER_REMOVAL_LOG_CASES))(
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

  it.each(inEveryMode([...CONTINUOUS_DAMAGE_LOG_CASES, ...MARKER_REMOVAL_LOG_CASES]))(
    "API-OPENAPI-049 [R-EFF-03, R-EFF-10]: $mode rejects $name when any of its discriminated fields is missing",
    async ({ mode, ...entry }) => {
      const body = await respond(mode, entry);
      const details = detailsOf(body, entry);
      const required =
        entry.type === "EFFECT_ACTION_COMPLETED"
          ? REMOVAL_KEYS
          : (["effectKind", "categories", "continuousDamageKind"] as const);
      const acceptedWithout = required.filter((key) => {
        const { [key]: _omitted, ...rest } = details;
        return accepts(mode, body, entry, rest);
      });
      expect(acceptedWithout).toEqual([]);
    },
  );

  it.each(inEveryMode([...CONTINUOUS_DAMAGE_LOG_CASES, ...MARKER_REMOVAL_LOG_CASES]))(
    "API-OPENAPI-050 [R-EFF-03, R-EFF-10]: $mode rejects the fields of $name on another effect kind, one field at a time",
    async ({ mode, ...entry }) => {
      const body = await respond(mode, entry);
      const details = detailsOf(body, entry);
      const [kindField, otherKind, forbidden] =
        entry.type === "EFFECT_ACTION_COMPLETED"
          ? (["effectActionKind", "APPLY_MARKER", REMOVAL_KEYS] as const)
          : (["effectKind", "APPLY_STAT_MOD", ["continuousDamageKind"]] as const);
      const plain: Record<string, unknown> = Object.fromEntries(
        Object.entries(details).filter(([key]) => !(forbidden as readonly string[]).includes(key)),
      );
      plain[kindField] = otherKind;
      // 混入を除けば正しい応答であり、拒否の理由が混入だけであることを確かめる。
      expect(accepts(mode, body, entry, plain)).toBe(true);
      const acceptedWith = forbidden.filter((key) =>
        accepts(mode, body, entry, { ...plain, [key]: details[key] }),
      );
      expect(acceptedWith).toEqual([]);
    },
  );
});
