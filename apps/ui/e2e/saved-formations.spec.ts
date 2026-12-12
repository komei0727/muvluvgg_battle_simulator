import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { catalogFixture } from "./fixtures/catalog.js";
import { openBattleMode, openTotalWarMode } from "./support/formation.js";
import { mockCatalog } from "./support/mock-api.js";

// docs/ui-design/01_UI要求・画面設計.md §5.11: 名前を付けた編成の保存と呼び出し。
test.beforeEach(async ({ page }) => {
  await mockCatalog(page, { status: 200, body: catalogFixture });
});

function allySection(page: Page): Locator {
  return page.getByRole("region", { name: /ALLY FORMATION/ });
}

function enemySection(page: Page): Locator {
  return page.getByRole("region", { name: /ENEMY FORMATION/ });
}

async function loadInto(page: Page, section: Locator, name: string): Promise<void> {
  await section.getByRole("button", { name: "保存／呼び出し" }).click();
  const dialog = page.getByRole("dialog", { name: /の編成を保存・呼び出し/ });
  await dialog.getByRole("listitem", { name }).getByRole("button", { name: "呼び出し" }).click();
  await expect(dialog).toHaveCount(0);
}

// UI-E2E-025: UI-AC-075, UI-AC-076。
test("saves a formation by name, brings it back after clearing and reloading, and loads it into a total war enemy", async ({
  page,
}) => {
  await page.goto("./");
  await openBattleMode(page);
  const ally = allySection(page);

  await ally.getByRole("button", { name: "後衛2にユニットを追加" }).click();
  await page.getByRole("button", { name: "アライアルファを選択" }).click();
  await ally.getByRole("button", { name: "メモリー3を追加" }).click();
  await page.getByRole("button", { name: "記憶アルファを選択" }).click();
  await ally.getByRole("checkbox", { name: "強化を有効にする" }).click();
  await ally.getByRole("button", { name: "後衛2: アライアルファの強化を編集" }).click();
  await page.getByLabel("現在レベル").fill("230");
  await page.getByRole("button", { name: "閉じる" }).click();

  // 結果の読み上げ領域は、通知が出る前からアクセシビリティツリーに置いておく。
  await expect(ally.getByRole("status")).toHaveCount(1);

  await ally.getByRole("button", { name: "保存／呼び出し" }).click();
  const dialog = page.getByRole("dialog", { name: "味方の編成を保存・呼び出し" });
  await expect(dialog.getByRole("status")).toHaveCount(1);
  await dialog.getByRole("textbox", { name: "保存する名前" }).fill("いつもの編成");
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect(dialog.getByRole("listitem", { name: "いつもの編成" })).toBeVisible();
  await dialog.getByRole("button", { name: "閉じる" }).click();

  await page.getByRole("button", { name: "編成をクリア" }).click();
  await expect(ally.getByRole("button", { name: "後衛2にユニットを追加" })).toBeVisible();
  await page.reload();
  await openBattleMode(page);

  await loadInto(page, ally, "いつもの編成");
  await expect(ally.getByRole("button", { name: /後衛2: アライアルファを変更/ })).toBeVisible();
  await expect(ally.getByRole("button", { name: /メモリー3: 記憶アルファ/ })).toBeVisible();
  // 保存データは育成データを持たず、味方のレベルは手持ちデータの値で出る。
  await ally.getByRole("checkbox", { name: "強化を有効にする" }).check();
  await ally.getByRole("button", { name: "後衛2: アライアルファの強化を編集" }).click();
  await expect(page.getByLabel("現在レベル")).toHaveValue("230");
  await page.getByRole("button", { name: "閉じる" }).click();

  // 同じ保存データを総力戦の編成2の敵へ呼び出すと、編成2の敵だけが変わる。
  await openTotalWarMode(page);
  const enemy = enemySection(page);
  const enemyPanel = page.locator("[data-formation-side='enemy']");
  const enemyTabs = page.getByRole("tablist", { name: "敵の編成" });
  await enemy.getByRole("button", { name: "前衛1にユニットを追加" }).click();
  await page.getByRole("button", { name: "エネミーアルファを選択" }).click();
  await enemyPanel.getByRole("button", { name: "編成を追加" }).click();

  await loadInto(page, enemy, "いつもの編成");
  await expect(enemy.getByRole("button", { name: /後衛2: アライアルファを変更/ })).toBeVisible();
  await expect(enemyTabs.getByRole("tab")).toHaveCount(2);
  await enemyTabs.getByRole("tab", { name: /編成1/ }).click();
  await expect(enemy.getByRole("button", { name: /前衛1: エネミーアルファを変更/ })).toBeVisible();
  await expect(enemy.getByRole("button", { name: "後衛2にユニットを追加" })).toBeVisible();
  await expect(
    allySection(page).getByRole("button", { name: "後衛2にユニットを追加" }),
  ).toBeVisible();
});

// UI-E2E-025: 390px幅でもダイアログを操作でき、ページが横にスクロールしない。
test("keeps the dialog usable on a 390px viewport without horizontal page scroll", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./");
  await openBattleMode(page);
  const ally = allySection(page);
  await ally.getByRole("button", { name: "前衛1にユニットを追加" }).click();
  await page.getByRole("button", { name: "アライアルファを選択" }).click();

  await ally.getByRole("button", { name: "保存／呼び出し" }).click();
  const dialog = page.getByRole("dialog", { name: "味方の編成を保存・呼び出し" });
  await dialog.getByRole("textbox", { name: "保存する名前" }).fill("スマホで保存");
  await dialog.getByRole("button", { name: "保存" }).click();
  const row = dialog.getByRole("listitem", { name: "スマホで保存" });
  await expect(row).toBeVisible();
  for (const name of ["呼び出し", "上書き", "名前を変更", "削除"]) {
    await expect(row.getByRole("button", { name })).toBeInViewport();
  }

  const noHorizontalScroll = await page.evaluate(() => {
    const root = document.documentElement;
    return root.scrollWidth <= root.clientWidth + 1;
  });
  expect(noHorizontalScroll).toBe(true);
  const rowBox = (await row.boundingBox())!;
  expect(rowBox.x + rowBox.width).toBeLessThanOrEqual(390);

  await row.getByRole("button", { name: "呼び出し" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(ally.getByRole("button", { name: /前衛1: アライアルファを変更/ })).toBeVisible();
});
