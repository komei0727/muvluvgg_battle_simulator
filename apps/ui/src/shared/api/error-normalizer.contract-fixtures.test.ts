import { describe, expect, it } from "vitest";
import capacityErrorFixture from "../../test/fixtures/error-capacity.json";
import combinedExerciseInvalidCommandErrorFixture from "../../test/fixtures/combined-exercise-error-invalid-command.json";
import invalidCommandErrorFixture from "../../test/fixtures/error-invalid-command.json";
import totalWarInvalidCommandErrorFixture from "../../test/fixtures/total-war-error-invalid-command.json";
import { normalizeHttpErrorResponse } from "./error-normalizer.js";

/**
 * Contract fixture tests (`docs/ui-design/06_UIテスト戦略.md`§5、REF-053・Issue #598)。
 * `error-invalid-command.json`/`error-capacity.json`は
 * `apps/api/src/testing/ui-fixtures/build-ui-fixtures.ts`が実サーバーへ実際に
 * POSTして得た422/503のHTTP statusとerror bodyそのもの。normalizerはstatusを
 * 意味づけに使う（`kindByStatus`）ため、statusも手書きせずfixtureの値を読む
 * ——そうしないと、容量超過が503から500へ変わってもbodyの形さえ同じなら
 * この検査は気づけない。
 */
describe("normalizeHttpErrorResponse contract fixtures", () => {
  // UI-UT-API-002
  it("normalizes error-invalid-command.json (real HTTP 422 INVALID_COMMAND) to a VALIDATION error with its violations", () => {
    const result = normalizeHttpErrorResponse({
      status: invalidCommandErrorFixture.status,
      body: invalidCommandErrorFixture.body,
    });

    expect(invalidCommandErrorFixture.status).toBe(422);
    expect(result.kind).toBe("VALIDATION");
    expect(result.code).toBe("INVALID_COMMAND");
    expect(result.violations).toHaveLength(1);
    expect(result.violations?.[0]?.path).toBe("/turnLimit");
  });

  it("normalizes error-capacity.json (real HTTP 503 CAPACITY_EXCEEDED) to a CAPACITY error", () => {
    const result = normalizeHttpErrorResponse({
      status: capacityErrorFixture.status,
      body: capacityErrorFixture.body,
      retryAfterSeconds: 5,
    });

    expect(capacityErrorFixture.status).toBe(503);
    expect(result.kind).toBe("CAPACITY");
    expect(result.code).toBe("CAPACITY_EXCEEDED");
    expect(result.retryAfterSeconds).toBe(5);
  });

  // UI-API-047の前提: 総力戦の422は編成の添字を含むpathで届く。
  it("normalizes total-war-error-invalid-command.json (real HTTP 422) keeping the formation-indexed path", () => {
    const result = normalizeHttpErrorResponse({
      status: totalWarInvalidCommandErrorFixture.status,
      body: totalWarInvalidCommandErrorFixture.body,
    });

    expect(totalWarInvalidCommandErrorFixture.status).toBe(422);
    expect(result.kind).toBe("VALIDATION");
    expect(result.code).toBe("INVALID_COMMAND");
    expect(result.violations?.[0]?.path).toBe("/enemyFormations/1/units/1/unitDefinitionId");
    expect(result.violations?.[0]?.ruleId).toBe("R-TWR-01");
  });

  // UI-API-061の前提: 複合戦術演習の422も編成の添字を含むpathで届く。
  it("normalizes combined-exercise-error-invalid-command.json (real HTTP 422) keeping the formation-indexed path", () => {
    const result = normalizeHttpErrorResponse({
      status: combinedExerciseInvalidCommandErrorFixture.status,
      body: combinedExerciseInvalidCommandErrorFixture.body,
    });

    expect(combinedExerciseInvalidCommandErrorFixture.status).toBe(422);
    expect(result.kind).toBe("VALIDATION");
    expect(result.violations?.[0]?.path).toBe("/allyFormations/1/units/1/unitDefinitionId");
    expect(result.violations?.[0]?.ruleId).toBe("R-CEX-01");
  });
});
