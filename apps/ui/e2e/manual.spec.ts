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
