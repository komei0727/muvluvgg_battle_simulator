import { expect, test, type Page } from "@playwright/test";
import { catalogFixture, CATALOG_REVISION } from "./fixtures/catalog.js";
import { combinedExerciseSuccessFixture } from "./fixtures/combined-exercise-success.js";
import type { CombinedEvaluationRequestBody } from "./support/combined-exercise-evaluation.js";
import { COMBINED_EXERCISE_URL } from "./support/constants.js";
import {
  actionTraceRegion,
  fillCombinedExerciseFormations,
  openCombinedExerciseMode,
  showSegmentContaining,
} from "./support/formation.js";
import {
  mockCatalog,
  mockCombinedExercise,
  mockCombinedExerciseEvaluation,
} from "./support/mock-api.js";

// docs/ui-design/06_UIテスト戦略.md §6 「Mock API E2E」: 複合戦術演習モードの縦切り。
test.beforeEach(async ({ page }) => {
  await mockCatalog(page, { status: 200, body: catalogFixture });
  await mockCombinedExercise(page, { status: 200, body: combinedExerciseSuccessFixture });
});

const formation = {
  units: [{ unitDefinitionId: "UNIT_ALLY_A", position: { column: 0, row: "FRONT" } }],
  memoryDefinitionIds: [],
};

/** 1行に収まらない分は省略記号で隠れるため、文字の有無だけでは切れていることに気づけない。 */
async function expectFixedTurnLimitFullyShown(page: Page) {
  const overflow = await page
    .getByText("1編成5ターン・最大15ターン固定", { exact: true })
    .evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

test("UI-E2E-032: runs two formations against a fixed encounter, follows the change of formation in the trace, and restores the formations after a reload", async ({
  page,
}) => {
  await page.goto("./");
  await openCombinedExerciseMode(page);

  // 敵は固定編成で、置き換えられない。
  const enemy = page.getByRole("region", { name: /ENEMY FORMATION/ });
  // 画像が無いと、枠は画像の代わりにも名前を出す。
  await expect(enemy.getByText("ボスアルファ").first()).toBeVisible();
  await expect(enemy.getByText("エスコートアルファ").first()).toBeVisible();
  await expect(enemy.getByRole("button", { name: /を変更|を追加/ })).toHaveCount(0);

  await fillCombinedExerciseFormations(page);
  await expect(page.getByText("再登場 −50%").first()).toBeVisible();

  const sent = page.waitForRequest(COMBINED_EXERCISE_URL);
  await expectFixedTurnLimitFullyShown(page);
  await page.getByRole("button", { name: "複合戦術演習を開始" }).click();
  expect((await sent).postDataJSON()).toMatchObject({
    encounterId: "ENC_E2E_ACTIVE",
    allyFormations: [formation, formation],
    options: { logLevel: "DETAILED" },
  });
  await expect(page.getByText("複合戦術演習が完了しました。")).toBeVisible();

  const stages = page.getByRole("table", { name: "編成別の成績" });
  await expect(stages.getByRole("row", { name: /^編成1/ })).toContainText("1,500");
  await expect(stages.getByRole("row", { name: /^編成2/ })).toContainText("600");

  // 行動トレース: 交代した編成2の出撃より後に、ボスの行動が出る。
  const trace = actionTraceRegion(page);
  await expect(await showSegmentContaining(trace, /編成2/)).toBeVisible();
  await showSegmentContaining(trace, "アライアルファが戦闘不能になりました。");
  await expect(trace.getByText("ボスアルファ-AS1")).toBeVisible();
  await expect(trace.getByText("840 / 1,440")).toBeVisible();

  await page.reload();
  await openCombinedExerciseMode(page);
  const tabs = page.getByRole("tablist", { name: "味方の編成" });
  await expect(tabs.getByRole("tab")).toHaveCount(2);
  await tabs.getByRole("tab", { name: /編成2/ }).click();
  await expect(page.getByRole("button", { name: "前衛1: アライアルファを変更" })).toBeVisible();
});

test("UI-E2E-033: runs the statistics in chunks, replays one run on the single run screen and returns to the statistics", async ({
  page,
}) => {
  const requests: CombinedEvaluationRequestBody[] = [];
  await mockCombinedExerciseEvaluation(page, requests);
  await page.goto("./");
  await openCombinedExerciseMode(page);
  await fillCombinedExerciseFormations(page);

  await page.getByLabel("実行モード").selectOption("STATISTICS");
  await page.getByLabel("実行回数").fill("60");
  await page.getByLabel("シード").fill("e2e-seed");
  await page.getByRole("button", { name: "複合戦術演習を開始" }).click();
  await expect(page.getByText("統計実行が完了しました。")).toBeVisible();

  // 初回は小さく測り、以降は1リクエストの上限（40試行）以内で送る。
  const runIndices = requests.map((request) => request.cases[0]?.runIndices ?? []);
  expect(runIndices[0]).toHaveLength(5);
  expect(Math.max(...runIndices.map((indices) => indices.length))).toBeLessThanOrEqual(40);
  expect(runIndices.flat().toSorted((left, right) => left - right)).toEqual(
    Array.from({ length: 60 }, (_value, index) => index),
  );

  const statistics = page.getByRole("table", { name: "編成別の統計" });
  await expect(statistics.getByRole("row")).toHaveCount(3);
  await expect(statistics.getByRole("row").nth(1)).toContainText("0.0%");
  await expect(statistics.getByRole("row").nth(2)).toContainText("25.0%");
  await expect(page.getByText("日次ベスト")).toHaveCount(0);

  await page.getByRole("spinbutton", { name: "試行番号" }).fill("12");
  const sent = page.waitForRequest(COMBINED_EXERCISE_URL);
  await page.getByRole("button", { name: "番号を指定して再生" }).click();
  expect((await sent).postDataJSON()).toMatchObject({
    allyFormations: [formation, formation],
    replay: { seed: "e2e-seed", runIndex: 12, expectedCatalogRevision: CATALOG_REVISION },
  });
  await expect(page.getByText("試行12の再生が完了しました。")).toBeVisible();
  await expect(page.getByRole("table", { name: "編成別の成績" })).toBeVisible();
  await expect(actionTraceRegion(page)).toBeVisible();
  await expect(statistics).toHaveCount(0);

  const sentBefore = requests.length;
  await page.getByRole("button", { name: "統計の結果へ戻る" }).click();
  await expect(statistics).toBeVisible();
  expect(requests).toHaveLength(sentBefore);
});

test("UI-E2E-034: reads the board, the results and the statistics at 390px without scrolling the page sideways", async ({
  page,
}) => {
  await mockCombinedExerciseEvaluation(page, []);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./");
  await openCombinedExerciseMode(page);
  await fillCombinedExerciseFormations(page);

  const pageOverflow = () =>
    page.evaluate(() => {
      const root = document.documentElement;
      return root.scrollWidth - root.clientWidth;
    });
  await expect(
    page
      .getByRole("region", { name: /ENEMY FORMATION/ })
      .getByText("ボスアルファ")
      .first(),
  ).toBeVisible();
  expect(await pageOverflow()).toBeLessThanOrEqual(1);

  await expectFixedTurnLimitFullyShown(page);

  await page.getByRole("button", { name: "複合戦術演習を開始" }).click();
  await expect(page.getByRole("table", { name: "編成別の成績" })).toBeVisible();
  expect(await pageOverflow()).toBeLessThanOrEqual(1);

  await page.getByLabel("実行モード").selectOption("STATISTICS");
  await page.getByLabel("実行回数").fill("20");
  await page.getByRole("button", { name: "複合戦術演習を開始" }).click();
  await expect(page.getByRole("table", { name: "編成別の統計" })).toBeVisible();
  await expect(page.getByRole("button", { name: /最高の試行\d+を再生/ })).toBeVisible();
  expect(await pageOverflow()).toBeLessThanOrEqual(1);
});
