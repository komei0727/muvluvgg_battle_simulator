// マニュアル用スクリーンショットの撮影スクリプト。
// 起動中の開発サーバー（UI: 5173 / API: 3000）の実画面を撮る。
// キャラクター画像は配備環境に置かないため、画像の読込を止めて利用者と同じ表示で撮る。
//
//   mise run manual:capture [撮影名の一部 ...]
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const uiRoot = path.resolve(here, "../..");
const require = createRequire(path.join(uiRoot, "package.json"));
const { chromium } = require("@playwright/test");

const BASE_URL = process.env.MANUAL_UI_URL ?? "http://localhost:5173/";
// 試し撮りでは MANUAL_OUT_DIR に別の場所を渡し、同梱している画像を上書きしない。
const OUT_DIR = process.env.MANUAL_OUT_DIR ?? path.join(uiRoot, "public/manual/images");
const VIEWPORT = { width: 1440, height: 900 };
const filters = process.argv.slice(2);

const ALLY = {
  front: [
    "【双翼のフロントランナー】ニーナ／ジーナ・ミーシナ",
    "【暴風小隊長】崔亦菲",
    "【穹を統べる虹色の号令】鳴滝七彩",
  ],
  back: ["【穹を駆ける不屈の翼】朽葉ラミ", "【期待応える輝きの穹】一条白奈"],
  memories: [
    "世界は今、新たな道を描いて",
    "取り返した学園生活",
    "穏やかな日々",
    "サプライズ大作戦！？",
    "Sirius Sugar",
    "Trinity Jewel",
  ],
};
const ALLY_2 = {
  front: ["【湯けむりの慈母】オルガ・ヴォルコワ", "【ととのう頑張り屋】エレーナ・パステルコワ"],
  back: ["【スカーレット・ツイン】イーニァ＆クリスカ"],
};
const ENEMY = {
  front: ["【ととのう頑張り屋】エレーナ・パステルコワ", "【湯けむりの慈母】オルガ・ヴォルコワ"],
  back: [
    "【歩む先に新たな日常を】コトハ",
    "【スカーレット・ツイン】イーニァ＆クリスカ",
    "【心弾む運営委員】フィー・ドレーゼ",
  ],
};
const ENEMY_2 = {
  front: ["【辺境軍国の武人】アヤ・モノヴェ", "【理想求める運営委員】エヴィ・レーナルト"],
  back: ["【氷の魔女】フィカーツィア・ラトロワ"],
};
const EXERCISE_ENEMY = "【湯けむりの慈母】オルガ・ヴォルコワ";

const wanted = (name) => filters.length === 0 || filters.some((f) => name.includes(f));
// 複数枚を撮る分岐は、そこで撮るファイル名すべてで判定する。代表の1枚だけで判定すると、
// 残りの名前（例: 15b）を指定したときに分岐ごと飛ばされ、1枚も撮らずに終わる。
const wantedAny = (...names) => names.some(wanted);
const saved = [];

// ---------- 撮影の補助 ----------

async function shot(page, name, target, options = {}) {
  if (!wanted(name)) return;
  const file = path.join(OUT_DIR, `${name}.png`);
  if (target !== undefined) await unstick(page);
  if (target === undefined) {
    await page.screenshot({ path: file, fullPage: options.fullPage ?? false });
  } else if (typeof target === "function") {
    await page.screenshot({ path: file, fullPage: true, clip: await target() });
  } else {
    await target.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: file,
      fullPage: true,
      clip: await padded(target, options.pad ?? 12),
    });
  }
  saved.push(name);
  console.log(`saved ${name}.png`);
}

async function padded(locator, pad) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("target is not visible");
  const scrollY = await locator.page().evaluate(() => window.scrollY);
  // clip はページ座標。boundingBox はビューポート座標なのでスクロール量を足す
  return {
    x: Math.max(0, box.x - pad),
    y: Math.max(0, box.y + scrollY - pad),
    width: box.width + pad * 2,
    height: box.height + pad * 2,
  };
}

/** 複数の要素を覆う矩形（ページ座標）。 */
async function unionClip(page, locators, pad = 12) {
  const scrollY = await page.evaluate(() => window.scrollY);
  const boxes = [];
  for (const l of locators) {
    const b = await l
      .first()
      .boundingBox({ timeout: 5000 })
      .catch(() => null);
    if (b !== null) boxes.push(b);
    else console.warn(`unionClip: missing ${l}`);
  }
  const x0 = Math.min(...boxes.map((b) => b.x)) - pad;
  const y0 = Math.min(...boxes.map((b) => b.y)) - pad;
  const x1 = Math.max(...boxes.map((b) => b.x + b.width)) + pad;
  const y1 = Math.max(...boxes.map((b) => b.y + b.height)) + pad;
  return { x: Math.max(0, x0), y: Math.max(0, y0 + scrollY), width: x1 - x0, height: y1 - y0 };
}

/** 番号の印を要素の左外（余白が無ければ右外）へ重ねる。撮影後に clearBadges で消す。 */
async function addBadges(page, items) {
  for (const [n, locator, place] of items) {
    const box = await locator
      .first()
      .boundingBox({ timeout: 3000 })
      .catch(() => null);
    if (box === null) {
      console.warn(`badge ${n}: target not found`);
      continue;
    }
    await page.evaluate(
      ({ n, box, place }) => {
        const el = document.createElement("div");
        el.className = "manual-badge";
        el.textContent = String(n);
        const size = 30;
        const x = place === "right" ? box.x + box.width + 8 : box.x - size - 8;
        const y = box.y + box.height / 2 - size / 2;
        Object.assign(el.style, {
          position: "absolute",
          left: `${x + window.scrollX}px`,
          top: `${y + window.scrollY}px`,
          width: `${size}px`,
          height: `${size}px`,
          borderRadius: "50%",
          background: "#f2a20c",
          color: "#111",
          font: "800 17px/30px sans-serif",
          textAlign: "center",
          zIndex: "99999",
          boxShadow: "0 0 0 3px #111, 0 2px 8px rgba(0,0,0,.6)",
          pointerEvents: "none",
        });
        document.body.appendChild(el);
      },
      { n, box, place },
    );
  }
}

async function clearBadges(page) {
  await page.evaluate(() => {
    for (const el of document.querySelectorAll(".manual-badge")) el.remove();
  });
}

// ---------- 画面操作 ----------

const allySection = (page) => page.getByRole("region", { name: /ALLY FORMATION/ });
const enemySection = (page) => page.getByRole("region", { name: /ENEMY FORMATION/ });

async function chooseUnit(page, section, slotName, displayName) {
  await section.getByRole("button", { name: slotName, exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: `${displayName}を選択`, exact: true }).click();
  await dialog.waitFor({ state: "detached" });
}

async function chooseMemory(page, section, index, displayName) {
  await section.getByRole("button", { name: `メモリー${index}を追加`, exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: `${displayName}を選択`, exact: true })
    .first()
    .click();
  await dialog.waitFor({ state: "detached" });
}

async function fillSide(page, section, spec) {
  for (const [i, name] of (spec.front ?? []).entries()) {
    await chooseUnit(page, section, `前衛${i + 1}にユニットを追加`, name);
  }
  for (const [i, name] of (spec.back ?? []).entries()) {
    await chooseUnit(page, section, `後衛${i + 1}にユニットを追加`, name);
  }
  for (const [i, name] of (spec.memories ?? []).entries()) {
    await chooseMemory(page, section, i + 1, name);
  }
}

async function setAcademyLevels(page, section, { link, type, attribute }) {
  const panel = section.getByRole("region", { name: /ENHANCEMENT/ });
  await panel.getByRole("checkbox", { name: "強化を有効にする" }).check();
  if (link !== undefined) {
    await panel.getByRole("checkbox", { name: "レベルリンク" }).check();
    await panel.getByLabel("リンクレベル").fill(String(link));
  }
  for (const label of ["物理", "EN", "敏捷"]) {
    await panel.getByLabel(label, { exact: true }).fill(String(type));
  }
  for (const label of ["アグレッシブ", "シャイ", "キュート", "スマート"]) {
    await panel.getByLabel(label, { exact: true }).fill(String(attribute));
  }
  for (const label of ["コミカル", "クレバー"]) {
    await panel.getByLabel(label, { exact: true }).fill("30");
  }
}

async function waitForResult(page, text, timeout = 120_000) {
  await page.getByText(text).first().waitFor({ timeout });
}

// ---------- 撮影シナリオ ----------

const panel = (page, title) => page.getByRole("region", { name: title, exact: true });

async function blur(page) {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await page.mouse.move(1, 1);
  await page.waitForTimeout(200);
}

async function editUnitEnhancement(page, section, slotLabel, { level, rank, gears }) {
  await section.getByRole("button", { name: `${slotLabel}の強化を編集` }).click();
  const dialog = page.getByRole("dialog");
  if (level !== undefined) await dialog.getByLabel("現在レベル").fill(String(level));
  if (rank !== undefined) await selectByPrefix(dialog.getByLabel("ランク", { exact: true }), rank);
  for (const [i, [stat, kind, grade]] of (gears ?? []).entries()) {
    await selectByPrefix(dialog.getByLabel(`ギア${i + 1} の対象ステータス`), stat);
    await selectByPrefix(dialog.getByLabel(`ギア${i + 1} の種別`), kind);
    await selectByPrefix(dialog.getByLabel(`ギア${i + 1} のランク`), grade);
  }
  return dialog;
}

/** 選択肢の表示が補足（効果量など）付きでも、先頭一致で選ぶ。 */
async function selectByPrefix(select, prefix) {
  const options = await select
    .locator("option")
    .evaluateAll((els) => els.map((e) => [e.value, e.textContent ?? ""]));
  const hit =
    options.find(([, text]) => text === prefix) ??
    options.find(([, text]) => text.startsWith(prefix));
  if (hit === undefined)
    throw new Error(`option not found: ${prefix} in ${JSON.stringify(options)}`);
  await select.selectOption(hit[0]);
}

async function closeDialog(page) {
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await dialog.waitFor({ state: "detached" });
}

async function captureExercise(page) {
  await page.goto(BASE_URL);
  await allySection(page).getByRole("button", { name: "前衛1にユニットを追加" }).waitFor();

  // ユニット選択ダイアログ
  await allySection(page).getByRole("button", { name: "前衛1にユニットを追加" }).click();
  {
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("searchbox").or(dialog.getByRole("textbox")).first().fill("穹");
    await page.waitForTimeout(300);
    await shot(page, "03-unit-dialog", dialog, { pad: 0 });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
  }

  await fillSide(page, allySection(page), { front: ALLY.front, back: ALLY.back });

  // メモリー選択ダイアログ
  await allySection(page).getByRole("button", { name: "メモリー1を追加", exact: true }).click();
  {
    const dialog = page.getByRole("dialog");
    await page.waitForTimeout(300);
    await shot(page, "05-memory-dialog", dialog, { pad: 0 });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
  }
  for (const [i, name] of ALLY.memories.entries()) {
    await chooseMemory(page, allySection(page), i + 1, name);
  }

  // 演習の敵の選択ダイアログ（開催中の表示）
  await enemySection(page)
    .getByRole("button", { name: "前衛2にユニットを追加", exact: true })
    .click();
  {
    const dialog = page.getByRole("dialog");
    await page.waitForTimeout(300);
    await shot(page, "13-exercise-enemy-dialog", dialog, { pad: 0 });
    await dialog.getByRole("button", { name: `${EXERCISE_ENEMY}を選択`, exact: true }).click();
    await dialog.waitFor({ state: "detached" });
  }

  // 学園レベル・レベルリンク
  await setAcademyLevels(page, allySection(page), { link: 400, type: 120, attribute: 120 });
  await blur(page);
  await shot(page, "09-enhancement-panel", async () =>
    unionClip(
      page,
      [
        allySection(page).getByText(/ALLY ENHANCEMENT/),
        allySection(page).getByLabel("クレバー", { exact: true }),
        allySection(page).getByText("強化を有効にする"),
      ],
      14,
    ),
  );

  // ユニットごとの強化
  const nina = ALLY.front[0];
  const dialog = await editUnitEnhancement(page, allySection(page), `前衛1: ${nina}`, {
    rank: "LR+5",
    gears: [
      ["攻撃力", "ギアIII", "S"],
      ["攻撃力", "ギアIII", "S"],
      ["会心率", "ギアIII", "A"],
    ],
  });
  await page.waitForTimeout(300);
  await shot(page, "10-unit-enhancement-dialog", dialog, { pad: 0 });
  await closeDialog(page);

  // 見取り図（番号つき）
  await page.evaluate(() => window.scrollTo(0, 0));
  await blur(page);
  if (wanted("02-overview")) {
    const ally = allySection(page);
    const enemy = enemySection(page);
    await addBadges(page, [
      [1, page.getByRole("tab", { name: "総力戦" }), "right"],
      [2, ally.getByRole("button", { name: /^前衛1: .*を変更$/ }), "left"],
      [3, ally.getByRole("button", { name: /^メモリー1: / }), "left"],
      [4, ally.getByText(/ALLY ENHANCEMENT/), "left"],
      [5, enemy.getByRole("button", { name: "前衛1にユニットを追加", exact: true }), "left"],
      [6, page.getByText("実行モード", { exact: true }), "right"],
      [7, page.getByRole("button", { name: "戦術演習を開始" }), "right"],
    ]);
    await shot(page, "02-overview", undefined, { fullPage: true });
    await clearBadges(page);
  }

  // 配置済みの味方編成
  await shot(page, "04-ally-formation", async () =>
    unionClip(page, [
      allySection(page).getByText("ALLY FORMATION", { exact: true }),
      allySection(page).getByRole("button", { name: /^メモリー6: / }),
      allySection(page).getByRole("button", { name: "保存／呼び出し" }),
    ]),
  );

  // ステータスプレビュー（ホバー）
  if (wanted("07-stat-preview")) {
    const slot = allySection(page).getByRole("button", { name: /^前衛1: .*を変更$/ });
    await slot.scrollIntoViewIfNeeded();
    await slot.hover();
    await page.waitForTimeout(800);
    await shot(page, "07-stat-preview", async () =>
      unionClip(
        page,
        [
          slot,
          allySection(page).getByRole("button", { name: /^後衛1: .*を変更$/ }),
          page.getByText("開始時ステータス").first(),
        ],
        16,
      ),
    );
    await blur(page);
  }

  // 保存した編成
  await allySection(page).getByRole("button", { name: "保存／呼び出し" }).click();
  {
    const saveDialog = page.getByRole("dialog", { name: "味方の編成を保存・呼び出し" });
    await saveDialog.getByRole("textbox", { name: "保存する名前" }).fill("穹パーティ（演習用）");
    await saveDialog.getByRole("button", { name: "保存", exact: true }).click();
    await saveDialog.getByRole("listitem", { name: "穹パーティ（演習用）" }).waitFor();
    await saveDialog.getByRole("textbox", { name: "保存する名前" }).fill("");
    await blur(page);
    await shot(page, "11-saved-formations", saveDialog, { pad: 0 });
    await saveDialog.getByRole("button", { name: "閉じる" }).click();
    await saveDialog.waitFor({ state: "detached" });
  }

  // 単一実行
  await page.getByRole("button", { name: "戦術演習を開始" }).click();
  await waitForResult(page, "戦術演習が完了しました。");
  await blur(page);
  await shot(page, "14-exercise-summary", panel(page, "演習サマリ"));
  await shot(
    page,
    "14b-exercise-feedback",
    page.getByText("戦術演習が完了しました。").locator("xpath=.."),
    { pad: 8 },
  );

  // 統計実行
  if (
    wantedAny(
      "15-stats-params",
      "15b-stats-progress",
      "15c-stats-completed",
      "16-stats-summary",
      "17-unit-stats",
    )
  ) {
    await page.getByLabel("実行モード").selectOption({ label: "統計実行（大量実行）" });
    await page.getByLabel("実行回数").fill("300");
    await page.getByLabel("シード").fill("20261219");
    await blur(page);
    await shot(page, "15-stats-params", async () =>
      unionClip(page, [
        page.getByText("ターン上限", { exact: true }),
        page.getByLabel("シード"),
        page.getByRole("button", { name: "戦術演習を開始" }),
      ]),
    );
    await page.getByRole("button", { name: "戦術演習を開始" }).click();
    const progress = page.getByLabel("統計実行の進捗").first();
    await progress.waitFor();
    await page.waitForTimeout(6000);
    await shot(page, "15b-stats-progress", async () =>
      unionClip(
        page,
        [
          progress.locator("xpath=../.."),
          page.getByRole("button", { name: /中断/ }),
          page
            .getByRole("button", { name: "戦術演習を開始" })
            .or(page.getByRole("button", { name: /実行中/ })),
        ],
        12,
      ),
    );
    await waitForResult(page, "統計実行が完了しました。", 600_000);
    await blur(page);
    await shot(page, "15c-stats-completed", async () =>
      unionClip(
        page,
        [page.getByText("統計実行が完了しました。"), page.getByText(/試行を集計しました/)],
        16,
      ),
    );
    await shot(page, "16-stats-summary", panel(page, "演習統計サマリ"));
    await shot(page, "17-unit-stats", panel(page, "キャラ別統計"));
  }
}

async function captureNormalBattle(page) {
  await page.getByRole("tab", { name: "通常戦闘" }).click();
  await allySection(page).getByRole("button", { name: "前衛1にユニットを追加" }).waitFor();

  // 適性外の配置（前衛専用のユニットを後衛へ）
  await chooseUnit(page, allySection(page), "後衛1にユニットを追加", ALLY.front[0]);
  await blur(page);
  await shot(page, "06-aptitude-warning", async () =>
    unionClip(
      page,
      [
        allySection(page).getByText("REAR / 後衛"),
        allySection(page)
          .getByRole("button", { name: /^後衛1: .*を変更$/ })
          .locator("xpath=ancestor::*[contains(@class,'slot')][1]"),
      ],
      16,
    ),
  );

  // 入力エラー（敵が未設定）
  await shot(page, "08-validation", async () =>
    unionClip(page, [
      page.getByText("入力エラー", { exact: true }),
      page.getByRole("button", { name: "戦闘を開始" }),
    ]),
  );

  // 適性外の配置を正しい編成で置き換える
  await chooseUnit(page, allySection(page), `後衛1: ${ALLY.front[0]}を変更`, ALLY.back[0]).catch(
    async () => {
      await allySection(page)
        .getByRole("button", { name: /^後衛1: .*を変更$/ })
        .click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: `${ALLY.back[0]}を選択`, exact: true }).click();
      await dialog.waitFor({ state: "detached" });
    },
  );
  await fillSide(page, allySection(page), { front: ALLY.front });
  await chooseUnit(page, allySection(page), "後衛2にユニットを追加", ALLY.back[1]);
  for (const [i, name] of ALLY.memories.entries()) {
    await chooseMemory(page, allySection(page), i + 1, name);
  }
  await fillSide(page, enemySection(page), ENEMY);
  await setAcademyLevels(page, allySection(page), { link: 400, type: 120, attribute: 120 });
  await setAcademyLevels(page, enemySection(page), { link: 400, type: 120, attribute: 120 });

  await page.getByLabel("ターン上限").fill("15");
  await page.getByLabel("ログレベル").selectOption("DETAILED");
  await blur(page);
  await shot(page, "18-normal-params", async () =>
    unionClip(
      page,
      [
        page.getByText("ターン上限", { exact: true }),
        page.getByLabel("ログレベル"),
        page.getByText("API ENDPOINT"),
        page.getByRole("button", { name: "戦闘を開始" }),
      ],
      14,
    ),
  );

  await page.getByRole("button", { name: "戦闘を開始" }).click();
  await waitForResult(page, "戦闘が完了しました。");
  await blur(page);
  await shot(page, "19-battle-summary", panel(page, "戦闘サマリ"));

  await captureActionTrace(page);
}

/** 追従表示（sticky）の要素を通常配置へ戻す。切り抜き撮影で上に重ならないようにする。 */
async function unstick(page) {
  await page.evaluate(() => {
    for (const el of document.querySelectorAll("*")) {
      if (getComputedStyle(el).position === "sticky") el.style.position = "static";
    }
  });
}

async function captureActionTrace(page) {
  const trace = page.getByRole("region", { name: "行動トレースの再生", exact: true });
  await trace.scrollIntoViewIfNeeded();
  await unstick(page);

  // ターン1の途中まで進める
  const first = trace.getByRole("button", { name: "先頭へ" });
  if ((await first.getAttribute("aria-disabled")) !== "true") await first.click();
  const forward = trace.getByRole("button", { name: "1単位進む" });
  for (let i = 0; i < 9; i += 1) await forward.click();
  await blur(page);

  const controls = trace.locator(":scope > div").first();
  await shot(page, "20-trace-controls", async () =>
    unionClip(
      page,
      [panel(page, "行動トレース").getByRole("button", { name: "JSONをダウンロード" }), controls],
      10,
    ),
  );

  const main = trace.locator(":scope > div").nth(1);
  await shot(page, "21-trace-main", main, { pad: 8 });

  const board = trace.locator("section[aria-label='盤面']");

  // ユニット詳細パネル（ホバー）
  if (wanted("22-unit-detail")) {
    const card = board.getByRole("button", { name: /一条白奈の詳細/ });
    await card.scrollIntoViewIfNeeded();
    await card.hover();
    await page.waitForTimeout(1000);
    const detail = trace.locator("[class*='detailSlot'] > *").first();
    await detail.waitFor({ timeout: 5000 }).catch(() => console.warn("detail panel not found"));
    await shot(page, "22-unit-detail", detail, { pad: 8 });
    await blur(page);
  }

  // この行動での変化
  const change = trace.locator("[aria-label='この行動での変化']").first();
  await shot(page, "23-change-table", change);

  // 注目：効果
  const focus = trace.locator("section[aria-label='注目']").first();
  if (wantedAny("24-effect-focus", "24b-effect-timeline")) {
    const select = focus.getByLabel("注目する効果");
    const options = await select.locator("option").allTextContents();
    const pick =
      options.find((o) => o.includes("一条白奈-AS1-攻撃力")) ??
      options.find((o) => o.includes("一条白奈")) ??
      options[1];
    await selectByPrefix(select, pick);
    await page.waitForTimeout(500);
    await blur(page);
    await shot(page, "24-effect-focus", focus);
    // タイムラインの印
    await shot(page, "24b-effect-timeline", controls, { pad: 8 });
  }
  // 注目：スキル
  if (wanted("25-skill-focus")) {
    await focus.getByRole("button", { name: "スキル", exact: true }).click();
    await page.waitForTimeout(500);
    await blur(page);
    await shot(page, "25-skill-focus", focus);
  }
}

async function captureCombinedExercise(page) {
  await page.getByRole("tab", { name: "複合戦術演習" }).click();
  await allySection(page).getByRole("button", { name: "前衛1にユニットを追加" }).waitFor();

  await fillSide(page, allySection(page), ALLY);
  await setAcademyLevels(page, allySection(page), { link: 400, type: 120, attribute: 120 });
  await page.getByRole("button", { name: "編成を追加" }).click();
  // 編成1と同じユニットを1体含め、再登場の表示を写す
  await fillSide(page, allySection(page), {
    front: [ALLY.front[1], ...ALLY_2.front],
    back: ALLY_2.back,
  });
  await page.evaluate(() => window.scrollTo(0, 0));
  await blur(page);
  await shot(page, "30-combined-formation", async () =>
    unionClip(
      page,
      [
        page.getByRole("tablist", { name: "味方の編成" }),
        enemySection(page),
        allySection(page).getByRole("button", { name: /^後衛1: .*を変更$/ }),
      ],
      12,
    ),
  );

  await page.getByRole("button", { name: "複合戦術演習を開始" }).click();
  await waitForResult(page, "複合戦術演習が完了しました。");
  await blur(page);
  await shot(page, "31-combined-summary", panel(page, "複合戦術演習サマリ"));

  if (wantedAny("32-combined-stats", "33-combined-unit-stats", "34-combined-replay")) {
    await page.getByLabel("実行モード").selectOption({ label: "統計実行（大量実行）" });
    await page.getByLabel("実行回数").fill("200");
    await page.getByLabel("シード").fill("20261219");
    await page.getByRole("button", { name: "複合戦術演習を開始" }).click();
    await waitForResult(page, "統計実行が完了しました。", 600_000);
    await blur(page);
    await shot(page, "32-combined-stats", panel(page, "複合戦術演習の統計サマリ"));
    await shot(page, "33-combined-unit-stats", panel(page, "キャラ別統計"));
    await page.getByRole("button", { name: /^最高の試行\d+を再生$/ }).click();
    await waitForResult(page, /試行\d+の再生が完了しました。/);
    await blur(page);
    await shot(page, "34-combined-replay", async () =>
      unionClip(
        page,
        [
          page.getByRole("button", { name: "統計の結果へ戻る" }).locator("xpath=.."),
          page.getByText(/試行\d+の再生が完了しました。/).locator("xpath=.."),
          page.getByRole("table", { name: "編成別の成績" }),
        ],
        12,
      ),
    );
  }
}

async function captureTotalWar(page) {
  await page.getByRole("tab", { name: "総力戦" }).click();
  await allySection(page).getByRole("button", { name: "前衛1にユニットを追加" }).waitFor();

  await fillSide(page, allySection(page), { front: ALLY.front, back: ALLY.back });
  await page
    .locator("[data-formation-side='ally']")
    .getByRole("button", { name: "編成を追加" })
    .click();
  await fillSide(page, allySection(page), ALLY_2);

  await fillSide(page, enemySection(page), ENEMY);
  await page
    .locator("[data-formation-side='enemy']")
    .getByRole("button", { name: "編成を追加" })
    .click();
  await fillSide(page, enemySection(page), ENEMY_2);
  await page.locator("[data-formation-side='ally']").getByRole("tab", { name: /編成1/ }).click();
  await page.locator("[data-formation-side='enemy']").getByRole("tab", { name: /編成1/ }).click();

  await page.getByLabel("ログレベル").selectOption("DETAILED");
  await page.evaluate(() => window.scrollTo(0, 0));
  await blur(page);
  await shot(page, "26-total-war-tabs", async () =>
    unionClip(
      page,
      [
        page.locator("[data-formation-side='ally']").getByRole("tablist"),
        page.locator("[data-formation-side='enemy']").getByRole("tablist"),
        allySection(page).getByRole("button", { name: /^前衛1: .*を変更$/ }),
        enemySection(page)
          .getByRole("button", { name: /^前衛3/ })
          .first(),
      ],
      12,
    ),
  );

  await page.getByRole("button", { name: "総力戦を開始" }).click();
  await waitForResult(page, "総力戦が完了しました。").catch(() =>
    waitForResult(page, "総力戦サマリ"),
  );
  await blur(page);
  await shot(page, "27-total-war-summary", panel(page, "総力戦サマリ"));
}

async function captureErrors(browser) {
  // アクセスキーの入力（APIが401を返す）
  {
    const { context, page } = await newPage(browser);
    await context.route(/\/api\/v1\//, (route) =>
      route.fulfill({
        status: 401,
        contentType: "application/json",
        headers: {
          "Access-Control-Expose-Headers": "X-Request-Id, Retry-After, ETag",
          "WWW-Authenticate": "Bearer",
        },
        body: JSON.stringify({
          schemaVersion: 1,
          error: {
            code: "UNAUTHORIZED",
            message: "A valid access key is required.",
            violations: [],
          },
        }),
      }),
    );
    await page.goto(BASE_URL);
    const access = panel(page, "API接続");
    await access.waitFor();
    await page.waitForTimeout(500);
    await shot(page, "28-access-key", access);
    await context.close();
  }
  // Catalogの読込失敗
  {
    const { context, page } = await newPage(browser);
    await context.route(/\/api\/v1\/battle-simulation-catalog/, (route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        headers: {
          "Access-Control-Expose-Headers": "X-Request-Id, Retry-After, ETag",
          "X-Request-Id": "req-manual-0001",
        },
        body: JSON.stringify({
          schemaVersion: 1,
          error: {
            code: "INTERNAL_INVARIANT_VIOLATION",
            message: "Catalog is temporarily unavailable.",
            violations: [],
          },
        }),
      }),
    );
    await page.goto(BASE_URL);
    const alert = page.getByRole("alert").first();
    await alert.waitFor();
    await page.waitForTimeout(500);
    await shot(page, "29-catalog-error", panel(page, "演習パラメータ"));
    await context.close();
  }
}

async function newPage(browser) {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 1.5,
    locale: "ja-JP",
  });
  // 配備環境と同じく、キャラクター画像は読み込まない
  // （開発サーバーでは同じURLを `?import` 付きのJSモジュールとしても読むため、画像の読込だけを止める）
  await context.route(/\/src\/assets\/(units|memories)\//, (route) =>
    route.request().resourceType() === "image" ? route.abort() : route.continue(),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  return { context, page };
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const browser = await chromium.launch();
  try {
    const { context, page } = await newPage(browser);
    await captureExercise(page);
    await captureCombinedExercise(page);
    await captureNormalBattle(page);
    await captureTotalWar(page);
    await context.close();
    await captureErrors(browser);
  } finally {
    await browser.close();
  }
  // 撮影名の指定に1枚も当たらなければ、黙って成功させない。
  if (saved.length === 0) {
    console.error(`no screenshot matched: ${filters.join(" ")}`);
    process.exitCode = 1;
  }
}

await main();
