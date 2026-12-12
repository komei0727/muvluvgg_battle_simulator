import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { battleActionTraceFixture } from "./fixtures/battle-action-trace.js";
import { catalogFixture } from "./fixtures/catalog.js";
import { exerciseSuccessFixture } from "./fixtures/exercise-success.js";
import { totalWarSuccessFixture } from "./fixtures/total-war-success.js";
import {
  fillMinimalFormation,
  fillTotalWarFormations,
  openBattleMode,
  openTotalWarMode,
  selectDetailedLogLevel,
} from "./support/formation.js";
import {
  mockCatalog,
  mockSimulationSequence,
  mockTacticalExercise,
  mockTotalWar,
} from "./support/mock-api.js";

// docs/ui-design/01_UI要求・画面設計.md §8.10 / 06_UIテスト戦略.md（UI-E2E-022〜UI-E2E-024、UI-E2E-026、UI-E2E-027）。
// fixtureの区間は8つ（戦闘開始・ターン1開始・味方の行動・敵の行動・ターン1終了・
// ターン2開始・味方の行動・戦闘終了）。

test.beforeEach(async ({ page }) => {
  await mockCatalog(page, { status: 200, body: catalogFixture });
});

async function openTraceOfNormalBattle(page: Page): Promise<Locator> {
  await mockSimulationSequence(page, [{ status: 200, body: battleActionTraceFixture }]);
  await page.goto("./");
  await openBattleMode(page);
  await fillMinimalFormation(page, "アライアルファ", "エネミーアルファ");
  await selectDetailedLogLevel(page);
  await page.getByRole("button", { name: "戦闘を開始" }).click();
  await expect(page.getByText("戦闘が完了しました。")).toBeVisible();
  await page.getByRole("tab", { name: "行動トレース" }).click();
  const trace = page.getByRole("region", { name: "行動トレース" });
  await expect(trace).toBeVisible();
  return trace;
}

// Presses real Tab keystrokes until `target` is focused (see keyboard.spec.ts).
async function tabUntilFocused(page: Page, target: Locator, maxPresses = 80): Promise<void> {
  for (let attempt = 0; attempt <= maxPresses; attempt += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) {
      return;
    }
    await page.keyboard.press("Tab");
  }
  throw new Error(`Could not reach the target via Tab within ${maxPresses} presses.`);
}

// UI-E2E-022: UI-AC-066, UI-AC-067, UI-AC-069。
test("steps through the action trace with the buttons, the step unit and a step row", async ({
  page,
}) => {
  const trace = await openTraceOfNormalBattle(page);
  const position = trace.getByRole("status", { name: "現在位置" });
  const steps = trace.getByRole("list", { name: "処理の一覧" });

  await expect(position).toContainText("行動 1 / 8");
  await expect(trace.getByRole("button", { name: "1単位戻る" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );

  await trace.getByRole("button", { name: "1単位進む" }).click();
  await trace.getByRole("button", { name: "1単位進む" }).click();
  await expect(position).toContainText("行動 3 / 8");
  await expect(steps).toContainText("HIT_CONFIRMED");
  await expect(steps.getByText("割り込み").first()).toBeVisible();
  await expect(trace.getByRole("group", { name: /^アライアルファ.*行動中/ })).toBeVisible();

  await trace.getByRole("button", { name: "5単位進む" }).click();
  await expect(position).toContainText("行動 8 / 8");
  await trace.getByRole("button", { name: "5単位戻る" }).click();
  await expect(position).toContainText("行動 3 / 8");

  await trace
    .getByRole("group", { name: "進む単位" })
    .getByRole("button", { name: "処理" })
    .click();
  await expect(position).toContainText(/処理 \d+ \/ \d+/);
  await steps.getByRole("button", { name: /HIT_CONFIRMED/ }).click();
  await expect(position).toContainText("処理 4 /");
  await expect(steps.locator("li[aria-current='step']")).toContainText("HIT_CONFIRMED");
  await trace.getByRole("button", { name: "1単位進む" }).click();
  await expect(position).toContainText("処理 5 /");
});

// UI-E2E-026: UI-AC-079。
test("focuses an effect in the action trace and jumps to its removal from the focus list", async ({
  page,
}) => {
  const trace = await openTraceOfNormalBattle(page);
  const focus = trace.getByRole("region", { name: "注目" });
  const timeline = trace.getByRole("navigation", { name: "タイムライン" });
  const position = trace.getByRole("status", { name: "現在位置" });

  await focus.getByRole("combobox", { name: "注目する効果" }).selectOption("EFF_GUARD");
  await expect(timeline.getByRole("button", { name: /注目: 付与/ })).toHaveCount(1);
  await expect(timeline.getByRole("button", { name: /注目: 終了/ })).toHaveCount(1);

  const removal = focus.getByRole("button", { name: /^T1・行動2 / });
  await removal.click();
  await expect(position).toContainText("行動 4 / 8");
  await expect(position).toContainText(/処理 \d+ \/ \d+/);
  await expect(removal).toHaveAttribute("aria-current", "step");
});

// UI-E2E-027: UI-AC-080。
test("switches the focus card to skills, narrows to one unit and jumps to its activation", async ({
  page,
}) => {
  const trace = await openTraceOfNormalBattle(page);
  const focus = trace.getByRole("region", { name: "注目" });
  const timeline = trace.getByRole("navigation", { name: "タイムライン" });
  const position = trace.getByRole("status", { name: "現在位置" });
  const activations = focus.getByRole("list", { name: "スキルの発動" });

  await focus.getByRole("button", { name: "スキル" }).click();
  await expect(activations.getByRole("button")).toHaveCount(4);
  await expect(timeline.getByRole("button", { name: /注目/ })).toHaveCount(0);

  await focus.getByRole("combobox", { name: "ユニット" }).selectOption("enemy:2");
  await expect(activations.getByRole("button")).toHaveCount(2);
  await expect(timeline.getByRole("button", { name: /注目: 発動/ })).toHaveCount(2);

  const heal = activations.getByRole("button", { name: /^T1・行動2 / });
  await heal.click();
  await expect(position).toContainText("行動 4 / 8");
  await expect(position).toContainText(/処理 \d+ \/ \d+/);
  await expect(heal).toHaveAttribute("aria-current", "step");
});

// UI-E2E-023: UI-AC-067、UI-NFR-001。
test("operates the action trace with the keyboard only, and fits a 390px viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const trace = await openTraceOfNormalBattle(page);
  const position = trace.getByRole("status", { name: "現在位置" });

  const traceTab = page.getByRole("tab", { name: "行動トレース" });
  await traceTab.focus();
  await expect(traceTab).toHaveAttribute("aria-selected", "true");
  // tabにフォーカスがある間は←→をtablistが使う。領域の中へTabで入ってから操作する
  const play = trace.getByRole("button", { name: "再生" });
  await tabUntilFocused(page, play);

  await page.keyboard.press("ArrowRight");
  await expect(position).toContainText("行動 2 / 8");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(position).toContainText("行動 7 / 8");
  await page.keyboard.press("ArrowLeft");
  await expect(position).toContainText("行動 6 / 8");
  await page.keyboard.press("End");
  await expect(position).toContainText("行動 8 / 8");
  await page.keyboard.press("Home");
  await expect(position).toContainText("行動 1 / 8");

  // ボタンの上のSpaceはボタン自身の操作（再生）になる
  await page.keyboard.press("Space");
  await expect(trace.getByRole("button", { name: "停止" })).toBeFocused();
  await page.keyboard.press("Space");
  await expect(trace.getByRole("button", { name: "再生" })).toBeVisible();

  const hasNoPageHorizontalScroll = await page.evaluate(() => {
    const root = document.documentElement;
    return root.scrollWidth <= root.clientWidth + 1;
  });
  // 詳細タブが8つでも1行に収まらない分は折り返し、ページを横に広げない
  expect(hasNoPageHorizontalScroll).toBe(true);
  for (const side of ["敵の配置", "味方の配置"]) {
    const row = trace.getByRole("table", { name: side }).getByRole("row", { name: "前衛" });
    await expect(row.getByRole("cell")).toHaveCount(3);
  }
  await expect(trace.getByRole("button", { name: "1単位進む" })).toBeInViewport();
});

// 詳細パネルの矩形が、盤面のカードか処理の一覧の行の矩形と重なるか。
async function panelOverlapsContent(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const panel = document.querySelector("[data-trace-detail]");
    if (panel === null) {
      return false;
    }
    const a = panel.getBoundingClientRect();
    const targets = document.querySelectorAll('[data-trace-unit], [aria-label="処理の一覧"] li');
    return [...targets].some((element) => {
      const b = element.getBoundingClientRect();
      return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    });
  });
}

// UI-E2E-024: UI-AC-072, UI-AC-073, UI-AC-074。
test("opens the unit detail panel by hover and keyboard, and fits a 390px viewport", async ({
  page,
}) => {
  const trace = await openTraceOfNormalBattle(page);
  const position = trace.getByRole("status", { name: "現在位置" });
  await trace.getByRole("button", { name: "1単位進む" }).click();
  await trace.getByRole("button", { name: "1単位進む" }).click();
  await expect(position).toContainText("行動 3 / 8");

  // カードの印は1行に収まる分だけ。パネルでは同じ効果の名前を全文で読める
  const card = trace.locator('[data-trace-unit="enemy:1"]');
  const chipName =
    (await card.getByRole("listitem").first().locator("span").first().textContent()) ?? "";
  expect(chipName).not.toBe("");
  await card.hover();
  const panel = trace.getByRole("dialog");
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("table", { name: "ステータス" })).toContainText("攻撃力");
  const effectName = panel.getByRole("list", { name: "効果" }).getByText(chipName, { exact: true });
  await expect(effectName).toBeVisible();
  expect(
    await effectName.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
  ).toBe(true);

  // keyboardで操作要素へ移り、Enterで固定、Escで閉じる
  await page.mouse.move(0, 0);
  await expect(panel).toBeHidden();
  const button = trace.getByRole("button", { name: /の詳細$/ }).first();
  await tabUntilFocused(page, trace.getByRole("button", { name: "再生" }));
  await tabUntilFocused(page, button);
  await expect(panel).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(button).toBeFocused();

  // パネルが開いた後も元のカードを押して固定・解除できる（パネルが元のカードを覆わない）
  const pinByCard = async () => {
    const target = trace.locator('[data-trace-unit="enemy:1"]');
    const detailButton = target.getByRole("button", { name: /の詳細$/ });
    await target.hover();
    await expect(panel).toBeVisible();
    await target.click();
    await expect(detailButton).toHaveAttribute("aria-pressed", "true");
    await target.click();
    await expect(detailButton).toHaveAttribute("aria-pressed", "false");
  };
  await pinByCard();

  // パネルはカードにも処理の一覧にも重ならない（広い画面では右の列の先頭）
  await page.mouse.move(0, 0);
  await card.hover();
  await expect(panel).toHaveAttribute("data-trace-detail", "enemy:1");
  expect(await panelOverlapsContent(page)).toBe(false);
  // 表示された内容へポインタを移しても同じプレビューを読める（WCAG 1.4.13）
  await panel.locator("header").hover({ position: { x: 20, y: 20 } });
  await page.waitForTimeout(300);
  await expect(panel).toHaveAttribute("data-trace-detail", "enemy:1");
  // 別の陣営のカードへそのままホバーして切り替えられる
  await trace.locator('[data-trace-unit="ally:1"]').hover();
  await expect(panel).toHaveAttribute("data-trace-detail", "ally:1");
  await page.mouse.move(0, 0);
  await expect(panel).toBeHidden();

  // 固定したまま処理の一覧を読み、行を選べる
  await card.click();
  await expect(panel).toHaveAttribute("data-trace-detail", "enemy:1");
  expect(await panelOverlapsContent(page)).toBe(false);
  const steps = trace.getByRole("list", { name: "処理の一覧" });
  await steps.getByRole("button").nth(1).click();
  await expect(position).toContainText("処理 2 /");
  await expect(panel).toHaveAttribute("data-trace-detail", "enemy:1");
  await card.click();
  await expect(panel).toBeHidden();

  // 固定せずに処理の一覧へ移っても、ポインタがある間はプレビューを閉じず、ポインタの下の行が
  // 入れ替わらない。押した行の時点へ移ってパネルの中身が変わっても一覧はずれない
  await page.mouse.move(0, 0);
  await card.hover();
  await expect(panel).toHaveAttribute("data-trace-detail", "enemy:1");
  const firstRow = steps.getByRole("button").first();
  // パネルで下へずれた行を画面に出してから移る（スクロールではポインタのイベントは起きない）
  await firstRow.evaluate((element) => {
    element.scrollIntoView({ block: "center" });
  });
  const rowBox = (await firstRow.boundingBox())!;
  const pointX = rowBox.x + rowBox.width / 2;
  const pointY = rowBox.y + rowBox.height / 2;
  await page.mouse.move(pointX, pointY, { steps: 5 });
  await page.waitForTimeout(800);
  await expect(panel).toBeVisible();
  const rowUnderPointer = () =>
    page.evaluate(
      ([x, y]) => document.elementFromPoint(x, y)?.closest("button")?.textContent ?? "",
      [pointX, pointY],
    );
  expect(await rowUnderPointer()).toContain("ACTION_STARTED");
  await page.mouse.click(pointX, pointY);
  await expect(position).toContainText("処理 1 /");
  expect(await rowUnderPointer()).toContain("ACTION_STARTED");
  // 右の列から離れたら閉じる
  await page.mouse.move(0, 0);
  await expect(panel).toBeHidden();

  // キーボードのフォーカスで開いたプレビューでも、処理の行を押した時点でフォーカスが外れて
  // 一覧がずれず、押した行へ移れる
  await trace.getByRole("button", { name: "1単位進む" }).click();
  await trace.getByRole("button", { name: "1単位進む" }).click();
  await expect(position).toContainText("処理 3 /");
  await card.getByRole("button", { name: /の詳細$/ }).focus();
  await expect(panel).toHaveAttribute("data-trace-detail", "enemy:1");
  await firstRow.evaluate((element) => {
    element.scrollIntoView({ block: "center" });
  });
  const focusRowBox = (await firstRow.boundingBox())!;
  await page.mouse.click(
    focusRowBox.x + focusRowBox.width / 2,
    focusRowBox.y + focusRowBox.height / 2,
  );
  await expect(position).toContainText("処理 1 /");
  await page.mouse.move(0, 0);
  await expect(panel).toBeHidden();

  // ポインタを処理の一覧に置いたままTabで次のカードへ移ると、そのカードの詳細へ切り替わる
  await card.getByRole("button", { name: /の詳細$/ }).focus();
  await expect(panel).toHaveAttribute("data-trace-detail", "enemy:1");
  await firstRow.evaluate((element) => {
    element.scrollIntoView({ block: "center" });
  });
  const restBox = (await firstRow.boundingBox())!;
  await page.mouse.move(restBox.x + restBox.width / 2, restBox.y + restBox.height / 2);
  await page.keyboard.press("Tab");
  await expect(
    trace.locator('[data-trace-unit="enemy:2"]').getByRole("button", { name: /の詳細$/ }),
  ).toBeFocused();
  await expect(panel).toHaveAttribute("data-trace-detail", "enemy:2");
  await page.keyboard.press("Escape");
  await page.mouse.move(0, 0);
  await expect(panel).toBeHidden();

  // 処理の行を押す間だけ保った前のカードの詳細より、新しくフォーカスしたカードを優先する
  await card.getByRole("button", { name: /の詳細$/ }).focus();
  await expect(panel).toHaveAttribute("data-trace-detail", "enemy:1");
  await firstRow.evaluate((element) => {
    element.scrollIntoView({ block: "center" });
  });
  const heldBox = (await firstRow.boundingBox())!;
  await page.mouse.click(heldBox.x + heldBox.width / 2, heldBox.y + heldBox.height / 2);
  await expect(panel).toHaveAttribute("data-trace-detail", "enemy:1");
  await trace
    .locator('[data-trace-unit="ally:2"]')
    .getByRole("button", { name: /の詳細$/ })
    .focus();
  await expect(panel).toHaveAttribute("data-trace-detail", "ally:2");
  await page.keyboard.press("Escape");
  await page.mouse.move(0, 0);
  await expect(panel).toBeHidden();

  // 390pxでもパネルを開いてページが横にスクロールせず、元のカードを押せる
  await page.setViewportSize({ width: 390, height: 844 });
  await page.mouse.move(0, 0);
  await pinByCard();
  await button.click();
  await expect(panel).toBeVisible();
  await expect(panel).toBeInViewport();
  // 狭い画面では盤面の下に出て、どのカードにも重ならない
  expect(await panelOverlapsContent(page)).toBe(false);
  await button.click();
  await expect(panel).toBeHidden();

  // カードから盤面の下のパネルまで、空き枠を通ってゆっくり移る間もプレビューを保つ
  const ally = trace.locator('[data-trace-unit="ally:1"]');
  await page.mouse.move(0, 0);
  // 上部に残る再生コントロールの下にカードを出し、パネルの上端まで同じ画面に収める
  await ally.evaluate((element) => {
    window.scrollBy(0, element.getBoundingClientRect().top - 280);
  });
  const from = (await ally.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await expect(panel).toHaveAttribute("data-trace-detail", "ally:1");
  const to = (await panel.boundingBox())!;
  const startX = from.x + from.width / 2;
  const startY = from.y + from.height / 2;
  const endY = to.y + 20;
  for (let step = 1; step <= 20; step += 1) {
    await page.mouse.move(startX, startY + ((endY - startY) * step) / 20);
    await page.waitForTimeout(30);
  }
  await expect(panel).toHaveAttribute("data-trace-detail", "ally:1");
  await page.waitForTimeout(500);
  await expect(panel).toHaveAttribute("data-trace-detail", "ally:1");
  const hasNoPageHorizontalScroll = await page.evaluate(() => {
    const root = document.documentElement;
    return root.scrollWidth <= root.clientWidth + 1;
  });
  expect(hasNoPageHorizontalScroll).toBe(true);
});

// UI-AC-066: 戦術演習・総力戦の詳細タブでも末尾に行動トレースが出る。
test("shows the action trace tab for the tactical exercise and total war details", async ({
  page,
}) => {
  await mockTacticalExercise(page, { status: 200, body: exerciseSuccessFixture });
  await mockTotalWar(page, { status: 200, body: totalWarSuccessFixture });
  await page.goto("./");

  await page.getByRole("tab", { name: "戦術演習" }).click();
  await page
    .getByRole("region", { name: /ALLY FORMATION/ })
    .getByRole("button", { name: "前衛1にユニットを追加" })
    .click();
  await page.getByRole("button", { name: "アライアルファを選択" }).click();
  await page
    .getByRole("region", { name: /ENEMY FORMATION/ })
    .getByRole("button", { name: "前衛1にユニットを追加" })
    .click();
  await page.getByRole("button", { name: "エクササイズアルファを選択" }).click();
  await page.getByRole("button", { name: "戦術演習を開始" }).click();
  await expect(page.getByText("戦術演習が完了しました。")).toBeVisible();
  const exerciseTabs = page.getByRole("tablist", { name: "戦闘詳細" }).getByRole("tab");
  await expect(exerciseTabs.last()).toHaveText("行動トレース");
  await exerciseTabs.last().click();
  await expect(page.getByRole("region", { name: "行動トレース" })).toBeVisible();

  await openTotalWarMode(page);
  await fillTotalWarFormations(page);
  await selectDetailedLogLevel(page);
  await page.getByRole("button", { name: "総力戦を開始" }).click();
  await expect(page.getByRole("table", { name: "戦闘履歴" })).toBeVisible();
  const totalWarTabs = page.getByRole("tablist", { name: "戦闘詳細" }).getByRole("tab");
  await expect(totalWarTabs.last()).toHaveText("行動トレース");
  await totalWarTabs.last().click();
  await expect(page.getByRole("region", { name: "行動トレース" })).toBeVisible();
});
