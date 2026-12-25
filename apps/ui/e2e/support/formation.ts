import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

/**
 * 既定モードは戦術演習（`UI-AC-018`）。通常戦闘モードの画面を見るspecは
 * `page.goto()`の直後にこれを呼ぶ。
 */
export async function openBattleMode(page: Page): Promise<void> {
  await page.getByRole("tab", { name: "通常戦闘" }).click();
}

// Ally and enemy FormationEditor instances render an identical accessible
// name ("前衛1にユニットを追加") for their FRONT/column-0 slot. Filling the
// ally slot first changes its name (e.g. "前衛1: アライアルファを変更"), so
// the remaining match after that click is unambiguously the enemy slot —
// mirrors src/app/BattleSimulatorPage.test.tsx's setUpMinimalFormation.
export async function fillMinimalFormation(
  page: Page,
  allyUnitDisplayName: string,
  enemyUnitDisplayName: string,
): Promise<void> {
  await page.getByRole("button", { name: "前衛1にユニットを追加" }).first().click();
  await page.getByRole("button", { name: `${allyUnitDisplayName}を選択` }).click();

  await page.getByRole("button", { name: "前衛1にユニットを追加" }).click();
  await page.getByRole("button", { name: `${enemyUnitDisplayName}を選択` }).click();
}

/**
 * 既定のログレベルは`SUMMARY`（Issue #464）。`SUMMARY`実行のレスポンスはイベント・
 * 状態遷移を持たず行動トレースが出ないため、行動トレースを開くspecは実行前に
 * これを呼んで詳細ログモードへ切り替える。通常戦闘モード専用 — 演習の単一実行は
 * 常に`DETAILED`で送り、ログレベルの選択そのものを持たない（Issue #539）。
 */
export async function selectDetailedLogLevel(page: Page): Promise<void> {
  await page.getByLabel("ログレベル").selectOption("DETAILED");
}

/** 結果パネル（見出し「行動トレース」）の中にある、再生操作を受ける行動トレース本体。 */
export function actionTraceRegion(page: Page): Locator {
  return page.getByRole("region", { name: "行動トレースの再生", exact: true });
}

/**
 * 行動トレースを先頭から1区間ずつ進め、処理の一覧に`text`が現れた区間で止まる。
 * 処理の一覧は現在の区間の分しか出さないため、要約を確かめるspecはここで区間を探す。
 */
export async function showSegmentContaining(
  trace: Locator,
  text: string | RegExp,
  maxSegments = 40,
): Promise<Locator> {
  const steps = trace.getByRole("list", { name: "処理の一覧" });
  // 端では進めない方向のボタンが`aria-disabled`になり、Playwrightはそれを押せない
  const first = trace.getByRole("button", { name: "先頭へ" });
  if ((await first.getAttribute("aria-disabled")) !== "true") {
    await first.click();
  }
  const next = trace.getByRole("button", { name: "1単位進む" });
  for (let segment = 0; segment < maxSegments; segment += 1) {
    const match = steps.getByText(text);
    if ((await match.count()) > 0) {
      return match.first();
    }
    if ((await next.getAttribute("aria-disabled")) === "true") {
      break;
    }
    await next.click();
  }
  throw new Error(`No segment of the action trace lists ${String(text)}.`);
}

/** 総力戦タブを開き、Catalogの読込を待つ。 */
export async function openTotalWarMode(page: Page): Promise<void> {
  await page.getByRole("tab", { name: "総力戦" }).click();
  await expect(page.getByRole("heading", { name: /ALLY FORMATION/ })).toBeVisible();
}

/**
 * 両陣営に2編成ずつ組む。編成2は編成1と同じユニットにして、再登場（R-TWR-02 #1）の
 * 枠を作る。終了時は両陣営とも編成2を表示している。
 */
export async function fillTotalWarFormations(page: Page): Promise<void> {
  for (const [side, region, displayName] of [
    ["ally", /ALLY FORMATION/, "アライアルファ"],
    ["enemy", /ENEMY FORMATION/, "エネミーアルファ"],
  ] as const) {
    const section = page.getByRole("region", { name: region });
    await section.getByRole("button", { name: "前衛1にユニットを追加" }).click();
    await page.getByRole("button", { name: `${displayName}を選択` }).click();
    await page
      .locator(`[data-formation-side='${side}']`)
      .getByRole("button", { name: "編成を追加" })
      .click();
    await section.getByRole("button", { name: "前衛1にユニットを追加" }).click();
    await page.getByRole("button", { name: `${displayName}を選択` }).click();
  }
}

/** 複合戦術演習タブを開き、Catalogの読込を待つ。 */
export async function openCombinedExerciseMode(page: Page): Promise<void> {
  await page.getByRole("tab", { name: "複合戦術演習" }).click();
  await expect(page.getByRole("heading", { name: /ALLY FORMATION/ })).toBeVisible();
}

/**
 * 味方を2編成組む。編成2は編成1と同じユニットにして、2回目の登場（R-CEX-02）の枠を作る。
 * 終了時は編成2を表示している。
 */
export async function fillCombinedExerciseFormations(page: Page): Promise<void> {
  const ally = page.getByRole("region", { name: /ALLY FORMATION/ });
  await ally.getByRole("button", { name: "前衛1にユニットを追加" }).click();
  await page.getByRole("button", { name: "アライアルファを選択" }).click();
  await page.getByRole("button", { name: "編成を追加" }).click();
  await ally.getByRole("button", { name: "前衛1にユニットを追加" }).click();
  await page.getByRole("button", { name: "アライアルファを選択" }).click();
}
