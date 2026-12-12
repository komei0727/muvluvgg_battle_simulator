import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { battleActionTraceFixture } from "./fixtures/battle-action-trace.js";
import { catalogFixture } from "./fixtures/catalog.js";
import { mockCatalog, mockSimulationSequence } from "./support/mock-api.js";
import { actionTraceRegion, openBattleMode, selectDetailedLogLevel } from "./support/formation.js";

test.beforeEach(async ({ page }) => {
  await mockCatalog(page, { status: 200, body: catalogFixture });
});

// Presses real Tab keystrokes — not locator.focus() — until `target` becomes
// document.activeElement, proving the target is actually reachable in the
// page's live tab order (locator.focus() can move focus
// to an element regardless of whether a real keyboard user could Tab to it,
// so it is not evidence of keyboard reachability). The exact number of
// presses is not asserted/hardcoded: that would recouple this test to
// incidental markup order. Bounded by maxPresses so an unreachable target
// fails loudly instead of hanging.
async function tabUntilFocused(page: Page, target: Locator, maxPresses = 60): Promise<void> {
  for (let attempt = 0; attempt <= maxPresses; attempt += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) {
      return;
    }
    await page.keyboard.press("Tab");
  }
  throw new Error(`Could not reach the target via Tab within ${maxPresses} presses.`);
}

// UI-E2E-008 / UI-NFR-001: keyboardだけでunit選択から結果の行動トレースまで操作する。
// 各対象へは実際のTab keystrokeで到達し(tabUntilFocused)、選択・送信・時点の移動は
// Enter/Arrowの実keystrokeで行う。dialogを閉じた後にfocusが起点slotへ
// 戻ることも(programmatic focus()ではなく)アプリ自身の挙動として検証する。
test("reaches every step from unit selection to the action trace via real Tab/Enter/Arrow keystrokes", async ({
  page,
}) => {
  // スキル発動を含む応答にして、注目（スキル）の発動行までTabで届くことを確かめる
  await mockSimulationSequence(page, [{ status: 200, body: battleActionTraceFixture }]);
  await page.goto("./");
  await openBattleMode(page);

  const allySlot = page.getByRole("button", { name: "前衛1にユニットを追加" }).first();
  await tabUntilFocused(page, allySlot);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "ユニットを選択" })).toBeVisible();
  await expect(page.getByLabel("ユニットを検索")).toBeFocused();

  const allyItemButton = page.getByRole("button", { name: "アライアルファを選択" });
  await tabUntilFocused(page, allyItemButton);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const allySlotFilled = page.getByRole("button", { name: /前衛1: アライアルファを変更/ });
  await expect(allySlotFilled).toBeFocused();

  const enemySlot = page.getByRole("button", { name: "前衛1にユニットを追加" });
  await tabUntilFocused(page, enemySlot);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "ユニットを選択" })).toBeVisible();

  const enemyItemButton = page.getByRole("button", { name: "エネミーアルファを選択" });
  await tabUntilFocused(page, enemyItemButton);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const enemySlotFilled = page.getByRole("button", { name: /前衛1: エネミーアルファを変更/ });
  await expect(enemySlotFilled).toBeFocused();

  // 行動トレースは詳細ログ実行のときだけ表示される（Issue #464）。ここはTab到達性の
  // 前提づくりであり、検証対象のkeyboard操作は以降のTab/Arrowである。
  await selectDetailedLogLevel(page);
  const submitButton = page.getByRole("button", { name: "戦闘を開始" });
  await tabUntilFocused(page, submitButton);
  await page.keyboard.press("Enter");
  await expect(page.getByText("戦闘が完了しました。")).toBeVisible();

  // 戦闘詳細はタブを持たない。行動トレースの領域へTabで入り、←→で時点が移る
  // （01_UI要求・画面設計.md §8.10「操作」）。
  const trace = actionTraceRegion(page);
  const position = trace.getByRole("status", { name: "現在位置" });
  await expect(position).toContainText("行動 1 /");
  await tabUntilFocused(page, trace.getByRole("button", { name: "再生" }));
  await page.keyboard.press("ArrowRight");
  await expect(position).toContainText("行動 2 /");
  await page.keyboard.press("ArrowLeft");
  await expect(position).toContainText("行動 1 /");

  // 注目の一覧にもTabで届く。スキルへ切り替え、発動の行へTabで移ってEnterで時点を移す。
  const focus = trace.getByRole("region", { name: "注目" });
  const skillMode = focus.getByRole("button", { name: "スキル", exact: true });
  await tabUntilFocused(page, skillMode);
  await page.keyboard.press("Enter");
  await expect(skillMode).toHaveAttribute("aria-pressed", "true");

  const firstActivation = focus
    .getByRole("list", { name: "スキルの発動" })
    .getByRole("button")
    .first();
  await tabUntilFocused(page, firstActivation);
  await expect(firstActivation).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(firstActivation).toHaveAttribute("aria-current", "step");
  await expect(position).not.toContainText("行動 1 /");
});

// UI-E2E-012 / UI-NFR-001: キーボードだけでユニット枠の移動ができる。
// 「移動」buttonで移動モードへ入り、実Tab/Enterで配置先を選ぶ。Escapeでの
// 中止も同じ実keystrokeで検証する(UI-AC-032)。
test("moves a unit to another slot using only the keyboard, and cancels with Escape", async ({
  page,
}) => {
  await page.goto("./");

  // 配置自体は既存テストで検証済みのためclickで準備する。
  await page.getByRole("button", { name: "前衛1にユニットを追加" }).first().click();
  await page.getByRole("button", { name: "アライアルファを選択" }).click();

  const moveButton = page.getByRole("button", { name: "前衛1: アライアルファを移動" });
  await tabUntilFocused(page, moveButton);
  await page.keyboard.press("Enter");
  await expect(page.getByText(/前衛1のアライアルファを移動中/)).toBeAttached();

  const allyRearSlot = page.getByRole("button", { name: "後衛1にユニットを追加" }).first();
  await tabUntilFocused(page, allyRearSlot);
  await page.keyboard.press("Enter");

  const movedSlot = page.getByRole("button", { name: "後衛1: アライアルファを変更" });
  await expect(movedSlot).toBeFocused();
  await expect(page.getByText(/移動中/)).toHaveCount(0);

  // Escapeでの中止: モードへ入り直してEscapeすると編成が変わらない。
  const movedMoveButton = page.getByRole("button", { name: "後衛1: アライアルファを移動" });
  await tabUntilFocused(page, movedMoveButton);
  await page.keyboard.press("Enter");
  await expect(page.getByText(/後衛1のアライアルファを移動中/)).toBeAttached();
  await page.keyboard.press("Escape");
  await expect(page.getByText(/移動中/)).toHaveCount(0);
  await expect(movedSlot).toBeVisible();
});
