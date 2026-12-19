import { expect, test } from "@playwright/test";
import { catalogFixture } from "./fixtures/catalog.js";
import { mockCatalog } from "./support/mock-api.js";

// UI-E2E-029: UI-AC-081。ヘッダーの「マニュアル」から、配信物に同梱した
// 利用マニュアル（public/manual/）が新しいタブで開き、本文と画面写真が読み込まれる。
test("UI-E2E-029: opens the bundled manual in a new tab from the header link", async ({
  page,
  context,
}) => {
  await mockCatalog(page, { status: 200, body: catalogFixture });
  await page.goto("./");

  const pagePromise = context.waitForEvent("page");
  await page
    .getByRole("banner")
    .getByRole("link", { name: /マニュアル/ })
    .click();
  const manual = await pagePromise;

  const failedRequests: string[] = [];
  manual.on("requestfailed", (request) => {
    failedRequests.push(request.url());
  });
  manual.on("response", (response) => {
    if (response.status() >= 400) {
      failedRequests.push(`${response.status()} ${response.url()}`);
    }
  });
  await manual.waitForLoadState();

  expect(new URL(manual.url()).pathname).toBe("/manual/index.html");
  await expect(manual).toHaveTitle("戦闘シミュレーター 利用マニュアル");
  await expect(manual.getByRole("heading", { name: "1. はじめに" })).toBeVisible();

  // 画像は遅延読込なので、画面内へ送ってから読み込まれたことを確かめる。
  const overview = manual.getByRole("img", { name: /設定画面の全体/ });
  await overview.scrollIntoViewIfNeeded();
  await expect
    .poll(() => overview.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
    .toBeGreaterThan(0);
  expect(failedRequests).toEqual([]);
});

// UI-E2E-031: UI-AC-081。スマートフォン幅でも、マニュアルのページ全体が横にスクロールしない。
for (const width of [320, 390]) {
  test(`UI-E2E-031: the manual fits the ${width}px viewport without page-level horizontal scroll`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("./manual/index.html");
    await expect(
      page.getByRole("heading", { name: "4. 編成の保存・呼び出しとクリア" }),
    ).toBeAttached();

    const overflow = await page.evaluate(() => {
      const root = document.documentElement;
      return root.scrollWidth - root.clientWidth;
    });
    // 1px tolerance for subpixel layout rounding.
    expect(overflow).toBeLessThanOrEqual(1);
  });
}
