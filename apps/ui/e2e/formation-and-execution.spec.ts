import { expect, test } from "@playwright/test";
import { battleDamageBreakdownFixture } from "./fixtures/battle-damage-breakdown.js";
import { battleHealEffectsFixture } from "./fixtures/battle-heal-effects.js";
import { battleSuccessFixture } from "./fixtures/battle-success.js";
import { catalogFixture } from "./fixtures/catalog.js";
import {
  actionTraceRegion,
  fillMinimalFormation,
  openBattleMode,
  selectDetailedLogLevel,
  showSegmentContaining,
} from "./support/formation.js";
import { mockCatalog, mockSimulationSequence } from "./support/mock-api.js";

test.beforeEach(async ({ page }) => {
  await mockCatalog(page, { status: 200, body: catalogFixture });
});

// UI-E2E-001: page load → 味方unit選択 → 敵unit選択 → turn設定 → submit →
// summary表示。UI-TEST-003 (unknown event fixture) is folded into the same
// success fixture so this single flow also proves the generic event
// fallback renders instead of crashing the page (UI-AC-011).
test("runs a minimal battle from formation to summary, tolerating an unknown event type", async ({
  page,
}) => {
  await mockSimulationSequence(page, [{ status: 200, body: battleSuccessFixture }]);
  await page.goto("./");
  await openBattleMode(page);

  await fillMinimalFormation(page, "アライアルファ", "エネミーアルファ");
  await selectDetailedLogLevel(page);
  await page.getByRole("button", { name: "戦闘を開始" }).click();

  await expect(page.getByText("戦闘が完了しました。")).toBeVisible();
  await expect(page.getByText("ALLY UNIT SUMMARY")).toBeVisible();
  await expect(page.getByText("ENEMY UNIT SUMMARY")).toBeVisible();
  await expect(page.getByText("Battle ID: battle-e2e-001")).toBeVisible();

  // The unknown MYSTERIOUS_FUTURE_EVENT type must still render in the action
  // trace's step list as a generic row rather than being dropped or crashing
  // the page.
  await expect(
    await showSegmentContaining(actionTraceRegion(page), /MYSTERIOUS_FUTURE_EVENT/),
  ).toBeVisible();
});

// UI-E2E-009 (M7-009, Issue #182): HEAL列がfixtureの実回復量と一致し、付与された
// 効果・状態異常と実回復量が行動トレースの処理の一覧から辿れる
// (M7 効果・状態異常表示の完了条件、Issue #182)。
test("shows the actually applied healing and the granted effects/status of an M7 battle", async ({
  page,
}) => {
  await mockSimulationSequence(page, [{ status: 200, body: battleHealEffectsFixture }]);
  await page.goto("./");
  await openBattleMode(page);

  await fillMinimalFormation(page, "アライアルファ", "エネミーアルファ");
  await selectDetailedLogLevel(page);
  await page.getByRole("button", { name: "戦闘を開始" }).click();
  await expect(page.getByText("戦闘が完了しました。")).toBeVisible();

  // 実回復量40(自己回復) + 10(回復リンクの転送先で実際に増えた分) = 50。
  // 要求量60でも破棄分を含む合計でもない。
  const allyRow = page.getByRole("row", { name: /アライアルファ/ });
  await expect(allyRow.getByRole("cell", { name: "50", exact: true })).toBeVisible();

  // 状態の付与は処理の一覧の要約から辿れる。効果は表示名で出し、状態名はCatalogの効果要約から
  // 引く（イベントは`category`を持たないため状態異常かどうかは判定しない）。
  const trace = actionTraceRegion(page);
  await expect(
    await showSegmentContaining(trace, /効果「アライアルファ-気絶」を付与しました/),
  ).toBeVisible();

  // 同じ区間の回復の処理は、要求量ではなく実回復量を出す。
  const steps = trace.getByRole("list", { name: "処理の一覧" });
  await expect(steps.getByRole("list", { name: "回復量" }).first()).toContainText(
    "アライアルファ +40",
  );
});

// UI-E2E-010 (DMG-010, Issue #191): DAMAGE列がcalculated・吸収分を混ぜず実HPダメージと
// 一致し、1ヒットの吸収・HP減少と継続ダメージを行動トレースの処理の一覧で辿れる
// (M8 高度ダメージ表示の完了条件、Issue #191)。要約の文言はイベント整形のunit testが持つ。
test("separates calculated damage, shield/sub unit absorption and HP damage of an M8 battle", async ({
  page,
}) => {
  await mockSimulationSequence(page, [{ status: 200, body: battleDamageBreakdownFixture }]);
  await page.goto("./");
  await openBattleMode(page);

  await fillMinimalFormation(page, "アライアルファ", "エネミーアルファ");
  await selectDetailedLogLevel(page);
  await page.getByRole("button", { name: "戦闘を開始" }).click();
  await expect(page.getByText("戦闘が完了しました。")).toBeVisible();

  // DAMAGE列は実HPダメージ 160 + 40 = 200。計算ダメージ 250 + 40 でも、
  // 吸収された90を足した値でもない (01_UI要求・画面設計.md §7.2)。
  const allyRow = page.getByRole("row", { name: /アライアルファ/ });
  await expect(allyRow.getByRole("cell", { name: "200", exact: true })).toBeVisible();

  // 行動トレースの処理の一覧では、1ヒットの計算・シールド吸収・サブユニット吸収・HP減少の
  // イベントが同じヒットの処理にまとまり、継続ダメージは別の処理として要約される。
  const trace = actionTraceRegion(page);
  const burn = await showSegmentContaining(trace, /継続ダメージ BURN（EN）/);
  await expect(burn).toBeVisible();
  const steps = trace.getByRole("list", { name: "処理の一覧" });
  await expect(steps.getByRole("button", { name: /^DAMAGE_WILL_BE_APPLIED/ })).toContainText(
    "DAMAGE_CALCULATED, SHIELD_CONSUMED, SUB_UNIT_DAMAGED, HIT_POINT_REDUCED, DAMAGE_APPLIED",
  );
  await expect(steps.getByRole("button", { name: /^CONTINUOUS_DAMAGE_APPLIED/ })).toBeVisible();
});

// UI-E2E-002: memory dialogの全itemが選択できる。
test("offers every memory in the dialog for selection", async ({ page }) => {
  await page.goto("./");
  await openBattleMode(page);
  await expect(page.getByRole("heading", { name: /ALLY FORMATION/ })).toBeVisible();

  await page.getByRole("button", { name: "メモリー1を追加" }).first().click();

  await expect(page.getByRole("button", { name: "記憶アルファを選択" })).toBeEnabled();
});

// UI-E2E-005: 戦闘詳細がタブを持たず、「JSONをダウンロード」で応答を<battleId>.jsonとして持ち出せる。
test("downloads the response as <battleId>.json from the action trace panel", async ({ page }) => {
  await mockSimulationSequence(page, [{ status: 200, body: battleSuccessFixture }]);
  await page.goto("./");
  await openBattleMode(page);

  await fillMinimalFormation(page, "アライアルファ", "エネミーアルファ");
  await selectDetailedLogLevel(page);
  await page.getByRole("button", { name: "戦闘を開始" }).click();
  await expect(page.getByText("戦闘が完了しました。")).toBeVisible();

  await expect(page.getByRole("tablist", { name: "戦闘詳細" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "行動トレース" })).toBeVisible();

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "JSONをダウンロード" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("battle-e2e-001.json");
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk as Buffer);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { battleId?: unknown };
  expect(body.battleId).toBe("battle-e2e-001");
});

// UI-E2E-011: drag&dropで同陣営内の移動・入れ替えができ、陣営を跨ぐdropは
// 編成を変更しない(UI-AC-032)。ally/enemyのslotは同じaccessible nameを持つ
// ため、fillMinimalFormationと同じく「埋まると名前が変わる」性質で先頭
// matchをally側として特定する。
test("moves and swaps units within a side via drag and drop, rejecting cross-side drops", async ({
  page,
}) => {
  await page.goto("./");
  await openBattleMode(page);

  // ally前衛1へ配置し、空のally後衛1へdragで移動する。
  await page.getByRole("button", { name: "前衛1にユニットを追加" }).first().click();
  await page.getByRole("button", { name: "アライアルファを選択" }).click();
  const allyFrontFilled = page.getByRole("button", { name: "前衛1: アライアルファを変更" });
  await allyFrontFilled.dragTo(page.getByRole("button", { name: "後衛1にユニットを追加" }).first());

  const allyRearFilled = page.getByRole("button", { name: "後衛1: アライアルファを変更" });
  await expect(allyRearFilled).toBeVisible();

  // 空いたally前衛1へ2体目を配置し、後衛1とdragで入れ替える。
  await page.getByRole("button", { name: "前衛1にユニットを追加" }).first().click();
  await page.getByRole("button", { name: "エネミーアルファを選択" }).click();
  await page.getByRole("button", { name: "前衛1: エネミーアルファを変更" }).dragTo(allyRearFilled);

  await expect(page.getByRole("button", { name: "前衛1: アライアルファを変更" })).toBeVisible();
  await expect(page.getByRole("button", { name: "後衛1: エネミーアルファを変更" })).toBeVisible();

  // 陣営を跨ぐdropは無効: enemy前衛1へdragしても双方が変わらない。
  await page
    .getByRole("button", { name: "前衛1: アライアルファを変更" })
    .dragTo(page.getByRole("button", { name: "前衛1にユニットを追加" }));

  await expect(page.getByRole("button", { name: "前衛1: アライアルファを変更" })).toBeVisible();
  await expect(page.getByRole("button", { name: "前衛1にユニットを追加" })).toBeVisible();
});
