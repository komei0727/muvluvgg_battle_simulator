import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readCatalogSource } from "./catalog-src-aggregator.js";
import { checkCatalogUpToDate } from "./catalog-src-generator.js";
import { loadCatalogFromDirectory } from "../runtime/catalog-file-loader.js";

/**
 * Issue #50: `catalog/` (apps/api package root) must always equal what
 * regenerating from `catalog-src/` (apps/api package root) produces —
 * `catalog/` is a generated artifact, `catalog-src/` is the human-edited
 * authoring source, split by unit/memory *version* rather than by
 * character. This test is the standing guard against either drifting from
 * the other (hand-editing `catalog/` directly, or editing `catalog-src/`
 * without regenerating).
 */

function apiPackageRootPath(...segments: string[]): string {
  return fileURLToPath(new URL(`../../../../${segments.join("/")}`, import.meta.url));
}

function catalogRevision(): string {
  const manifest = JSON.parse(
    readFileSync(apiPackageRootPath("catalog", "manifest.json"), "utf8"),
  ) as {
    catalogRevision: string;
  };
  return manifest.catalogRevision;
}

describe("catalog-src/ -> catalog/ (Issue #50 production migration)", () => {
  // production Catalog 5ファイル（`skills.json`だけで約1MB）をまるごと再生成し、
  // Prettierで整形してから突き合わせるため、既定の5000msでは足りない。ローカルの
  // フルcoverage実行で約1.7秒を使っており、CIランナーの実行速度差で容易に超える
  // （実際にIssue #495のPRで超えた）。実行時間の性質が近い他のproduction規模の
  // テストと同じ30秒へ揃える。
  it("IT-CAT-SRCPROD-001: catalog/ is exactly what regenerating from catalog-src/ produces (no drift)", async () => {
    const result = await checkCatalogUpToDate({
      catalogSrcDir: apiPackageRootPath("catalog-src"),
      catalogDir: apiPackageRootPath("catalog"),
      catalogRevision: catalogRevision(),
    });
    expect(result).toEqual({ upToDate: true, diffFiles: [] });
  }, 30000);

  it("IT-CAT-SRCPROD-002: catalog-src/ has one unit directory per unit *version*, not per character (issue #50 note)", () => {
    const source = readCatalogSource(apiPackageRootPath("catalog-src"));
    const unitIds = source.units.map((u) => (u as { unitDefinitionId: string }).unitDefinitionId);
    expect(unitIds.length).toBe(new Set(unitIds).size);
    expect(unitIds.sort()).toEqual(
      [
        "UNIT_EVIE_ECO",
        "UNIT_FLUTE_VAMPIRE",
        "UNIT_HARRIET_SAGE",
        "UNIT_KARINA_DOWNER",
        "UNIT_KATE_PALADIN",
        "UNIT_KOTOHA_REBEL",
        "UNIT_LAURA_MOUNTAIN",
        "UNIT_LYDIA_GENIUS",
        "UNIT_MIKOTO_SURVIVOR",
        "UNIT_STELLA_STATUE",
        // Issue #47 先行バッチ（残Unit/Memory基礎Catalog整備）
        "UNIT_ANIS_TROUBLEMAKER",
        "UNIT_AYA_WARRIOR",
        "UNIT_CHIYURU_MAZE",
        "UNIT_DOROTHEA_GRACE",
        "UNIT_EVIE_KYONSHI",
        "UNIT_FEE_ACTOR",
        "UNIT_JUNKA_CHILDHOOD",
        "UNIT_KEI_JACKKNIFE",
        "UNIT_LAYLA_ENTREPRENEUR",
        "UNIT_SAYA_BUNNY",
        "UNIT_SAYA_LONGING",
        "UNIT_SUIRAN_CHAOS",
        "UNIT_YURIA_WILDCARD",
        // Issue #55 Batch A（既存キャラクター別バージョン8件）
        "UNIT_YURIA_YUKATA",
        "UNIT_FLUTE_INFLUENCER",
        "UNIT_SUIRAN_CASINO",
        "UNIT_DOROTHEA_PIONEER",
        "UNIT_CHIYURU_NEWYEAR",
        "UNIT_CHIYURU_SKYWING",
        "UNIT_FEE_BATH",
        "UNIT_FEE_ORGANIZER",
        "UNIT_EVIE_ORGANIZER",
        "UNIT_OLGA_ONSEN",
        "UNIT_ELENA_SAUNA",
        "UNIT_MAIA_SALON",
        "UNIT_MAIA_LAZY",
        // Issue #59 Batch B（複数バージョン整合性8件）
        "UNIT_AOI_ELEGANT",
        "UNIT_AOI_GUARDIAN",
        // TEX-010（Issue #447）: 戦術演習専用ユニット（EXERCISE_ENEMY）
        "UNIT_AOI_GUARDIAN_TEX",
        "UNIT_LILY_HERO",
        "UNIT_LILY_SINGER",
        "UNIT_SHIRANA_LUCKY",
        "UNIT_SHIRANA_SORA",
        "UNIT_CLARA_TSUNDERE",
        "UNIT_CLARA_SANTA",
        // Issue #57 Batch C（所属/チーム系候補8件）
        "UNIT_MERU_SIRIUS",
        "UNIT_MERU_FLATSPIN",
        "UNIT_SIENA_DIVA",
        "UNIT_SIENA_OFFSTAGE",
        "UNIT_LUCIE_MAID",
        "UNIT_LUCIE_COMPANION",
        "UNIT_RAMI_NEWYEAR",
        "UNIT_RAMI_UNYIELDING",
        // Issue #56 Batch D（戦術/前衛寄りUnit8件）
        "UNIT_MEIYA_FATED",
        "UNIT_YUI_HEIR",
        "UNIT_OLGA_VETERAN",
        "UNIT_HIIRO_LONEWOLF",
        "UNIT_MIHIME_SNIPER",
        "UNIT_NOEL_RUMBLE",
        "UNIT_TARISA_TROUBLEMAKER",
        "UNIT_SHOUKA_SCHEMER",
        // Issue #58 Batch E（支援/制御/イベント色の強いUnit8件）
        "UNIT_NANAE_COMMANDER",
        "UNIT_NANAE_SOVEREIGN",
        "UNIT_SENKA_CHRISTMAS",
        "UNIT_SENKA_SCHEMER",
        "UNIT_KOKORO_SPORTSDAY",
        "UNIT_MAO_COMMITTEE",
        "UNIT_CHIZURU_DOMESTIC",
        "UNIT_MIRIAM_MAGE",
        "UNIT_LUNA_HUNGRY",
        // Issue #60 Batch F（残Unit仕上げ7件）
        "UNIT_ELENA_MOODMAKER",
        "UNIT_TATIANA_SAGE",
        "UNIT_ROSIE_ARTIST",
        "UNIT_URUU_TIMID",
        "UNIT_RAVEL_MODEL",
        "UNIT_NADYA_SUCCESSOR",
        "UNIT_JULIE_SNOW",
        // Issue #453 夏バリアント3件（既存キャラクターの新衣装。characterId再利用）
        "UNIT_URUU_SUMMER",
        "UNIT_MAO_SUMMER",
        "UNIT_SHOUKA_BEACH",
        // Issue #454 夏バリアント4体目（#452 のエンジン拡張に依存）
        "UNIT_ANIS_SWEETDEVIL",
        // Issues #470-#472: 戦術演習専用ユニット（EXERCISE_ENEMY）の追加3体
        "UNIT_ANIS_SWEETDEVIL_TEX",
        "UNIT_SHOUKA_BEACH_TEX",
        "UNIT_MAO_SUMMER_TEX",
        // 夏バリアント（既存キャラクターの新衣装。characterId再利用）
        "UNIT_LYDIA_SUMMER",
        // Issue #650: UNIT_YURIA_WILDCARD/UNIT_YURIA_YUKATAの3バリアント目
        "UNIT_YURIA_JOKER",
        // 戦術演習敵ユニット追加（アクティブ入替）: 【純白のラッキーガール】一条白奈
        "UNIT_SHIRANA_LUCKY_TEX",
        // 新衣装バリアント（既存キャラクターcharacterId再利用）: 【蠱惑のキャンペーンガール】ロージー・ヒューズ
        "UNIT_ROSIE_CAMPAIGN",
        // 新衣装バリアント（既存キャラクターcharacterId再利用）: 【商売上手のエンジェルナース】レイラ・ジェンキンス
        "UNIT_LAYLA_NURSE",
        // Issue #665: 戦術演習敵ユニット追加: 破壊：レイラ・ジェンキンス
        "UNIT_LAYLA_NURSE_TEX",
        // Issue #667: 戦術演習敵ユニット追加: 破壊：ロージー・ヒューズ
        "UNIT_ROSIE_CAMPAIGN_TEX",
        // 戦術演習敵ユニット追加: 破壊：リディア・エルドリッジ
        "UNIT_LYDIA_SUMMER_TEX",
        // Issue #673: 榊野ヒイロの2バリアント目（#674 エンジン拡張依存）
        "UNIT_HIIRO_FREEWOLF",
        // Issue #683: 【繋がり合う母娘の絆】オルガ＆ナージャ（UNIT_OLGA_VETERAN/
        // UNIT_NADYA_SUCCESSORの合体ユニット、#682 エンジン拡張依存）
        "UNIT_OLGA_NADYA_BOND",
        // Issue #701: 桃園めるの3バリアント目（#700 エンジン拡張依存）
        "UNIT_MERU_BESIDE",
        "UNIT_NINA_ZINA_FRONTRUNNER",
        "UNIT_YIFEI_STORM",
        "UNIT_KOTOHA_DAILY",
        "UNIT_INIA_CRYSKA",
        // Issue #719: 戦術演習敵ユニット追加: 破壊：榊野ヒイロ
        "UNIT_HIIRO_FREEWOLF_TEX",
        // Issue #721: 戦術演習敵ユニット追加: 破壊：オルガ＆ナージャ
        "UNIT_OLGA_NADYA_BOND_TEX",
        // Issue #725: 戦術演習敵ユニット追加: 破壊：鳴滝七彩
        "UNIT_NANAE_SOVEREIGN_TEX",
        // Issue #749: 戦術演習敵ユニット追加: 破壊：ニーナ／ジーナ・ミーシナ
        "UNIT_NINA_ZINA_FRONTRUNNER_TEX",
        // Issue #869: 朽葉ラミの3バリアント目（#866 エンジン拡張依存）
        "UNIT_RAMI_SKYWING",
        // Issue #870: 新キャラクター（#867 エンジン拡張依存）
        "UNIT_RATOROWA_ICEWITCH",
        // Issue #1157: 新キャラクター（#1156 エンジン拡張依存）
        "UNIT_LILYA_SAINT",
        // Issue #1163: フルート・メルヴィルの新バリアント（#1160〜#1162 エンジン拡張依存）
        "UNIT_FLUTE_SANTA",
        // カリナ・ジェンティーレの新バリアント（誘引と、自身のマーカーを消費する追加ヒットを使う）
        "UNIT_KARINA_SANTA",
        // 戦術演習敵ユニット追加: 【＃激カワ吸血鬼配信者♪】フルート・メルヴィル
        "UNIT_FLUTE_VAMPIRE_TEX",
        // 戦術演習敵ユニット追加: 【隣歩む想い】桃園める
        "UNIT_MERU_BESIDE_TEX",
        // 戦術演習敵ユニット追加: 【穹に閃く探求の学識】月ヶ瀬ちゆる
        "UNIT_CHIYURU_SKYWING_TEX",
        // 戦術演習敵ユニット追加: 【ととのう頑張り屋】エレーナ・パステルコワ
        "UNIT_ELENA_SAUNA_TEX",
        // 戦術演習敵ユニット追加: 【心弾む運営委員】フィー・ドレーゼ
        "UNIT_FEE_ORGANIZER_TEX",
        // 戦術演習敵ユニット追加: 【理想求める運営委員】エヴィ・レーナルト
        "UNIT_EVIE_ORGANIZER_TEX",
        // 戦術演習敵ユニット追加: 【湯けむりの慈母】オルガ・ヴォルコワ
        "UNIT_OLGA_ONSEN_TEX",
        // 複合戦術演習（2026年12月）の敵5体
        "UNIT_GARDO_SHELL_CEX",
        "UNIT_GRAN_GARDON_CEX",
        "UNIT_PLANENO_CEX",
        "UNIT_GARDO_HORN_CEX",
        "UNIT_DOROTHEA_PIONEER_CEX",
      ].sort(),
    );
  });

  it("IT-CAT-SRCPROD-003: catalog/ regenerated from catalog-src/ still loads without an integrity violation", () => {
    const catalog = loadCatalogFromDirectory(join(apiPackageRootPath("catalog")));
    expect(catalog.catalogRevision).toBe(catalogRevision());
  });
});
