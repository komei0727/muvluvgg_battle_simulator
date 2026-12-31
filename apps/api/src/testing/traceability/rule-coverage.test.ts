import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { RULE_COVERAGE } from "./rule-coverage.js";
import { collectRuleDeclarations } from "./rule-declarations.js";
import { collectTestCaseDefinitions, LOOSE_TEST_CASE_ID_PATTERN } from "./test-case-definitions.js";

const specPath = fileURLToPath(
  new URL("../../../../../docs/ddd/07_戦闘ルール詳細.md", import.meta.url),
);

const apiSrcPath = fileURLToPath(new URL("../../", import.meta.url));

function extractRuleIdsFromSpec(): string[] {
  const content = readFileSync(specPath, "utf-8");
  return [...content.matchAll(/^### (R-[A-Z]+-\d+)/gm)]
    .map((m) => m[1])
    .filter((id): id is string => id !== undefined);
}

// 意図的に複数テストでの共有を許すID。`SCN-BTL-001`（1対1の基本戦闘）は
// `12_テスト戦略.md`の基準シナリオ1件を、決定性・lethal経路・use-case
// lifecycleの複数テストで分担して検証するため、1シナリオID＝複数実行テストを
// 正当な形として許容する。
const INTENTIONALLY_SHARED_TEST_CASE_IDS: ReadonlySet<string> = new Set(["SCN-BTL-001"]);

// `E2E-GOLDEN-PARTY`・`E2E-GOLDEN-PARTY-GUARD`・`E2E-GOLDEN-TEX`は`12_テスト戦略.md`
// 「Golden battle 回帰層」が`E2E-GOLDEN-PARTY-*`のように明示する、1つの`it.each`が展開する
// 全行を束ねる集合IDであり、`<NUMBER>`を持たない意図的な命名（REF-047/Issue #592の
// 対象41件には含まれない、既存の別カテゴリ）。
const NON_NUMERIC_TERMINAL_TEST_CASE_IDS: ReadonlySet<string> = new Set([
  "E2E-GOLDEN-PARTY",
  "E2E-GOLDEN-PARTY-GUARD",
  "E2E-GOLDEN-TEX",
]);

describe("Rule coverage ledger", () => {
  it("UT-TRACEABILITY-001: ledger contains exactly 166 rule IDs", () => {
    // M7-005-HEAL-LINK（Issue #229）でR-HEAL-04（回復リンク）を追加し109→110。
    // M7-018（Issue #272）でR-HIT-04（Nヒット回避）・R-HIT-05（必中付与）を
    // 追加し110→112 — どちらも`07_戦闘ルール詳細.md`にRule定義自体が無いまま
    // production定義（`HIT_EVASION`/`GUARANTEED_HIT`）だけが存在していた。
    // M7-014（Issue #268）でR-EFF-12（再付与時の動的期間）を追加し112→113 —
    // 既存効果の残存に応じて付与するdurationを変える契約は、R-EFF-01の期間単位でも
    // R-STS-02の再付与規則でも規定されていなかった。
    // DMG-003A（Issue #295）でR-CRT-03（会心保証・会心不可）を追加し113→114 —
    // R-HIT-04/05と同じく、production定義（`CRITICAL_GUARANTEE`/
    // `CRITICAL_PREVENTION`）だけが存在してRule定義が無かった最後の1件。
    // DMG-009（Issue #193）でR-CFS-01（混乱の対象振り替え）・R-CFS-02（混乱時の
    // ダメージ）・R-DTH-01（幻惑）を追加し114→117 — 同じく`SKL_OLGA_VETERAN_EX`／
    // `SKL_TATIANA_SAGE_AS1`のraw原文だけが存在してRule定義が無かった。
    // REF-022（Issue #351）のEffect kind棚卸しでR-DMG-06（攻撃時追加ダメージ）を
    // 追加し117→118 — `APPLY_ATTACK_DAMAGE_BONUS`はR-SUB-02の除外条項だけが
    // 存在して加算そのもののRule定義が無かった。
    // REF-023（Issue #352）のCapability廃止でR-FRM-06（Capability preflight）を
    // 削除し118→117 — Capability宣言・runtimeStatus・preflightゲートごと廃止され、
    // `07_戦闘ルール詳細.md`のRule定義も同時に削除した。
    // TEX-001（Issue #402、2026-08-10）の戦術演習設計でR-TEX-01〜10を新設し
    // 117→127 — スコアアタックモード（ブレイク・復活・スコア集計）の新領域で、
    // TEX-009（Issue #435）が10件すべてを完了計上した（総数は変わらない）。
    // ENH-001（Issue #409、2026-08-11）の基本ステータス強化設計でR-ENH-01〜06を新設し
    // 127→133 — 学園レベル・タイプ装備・モジュール・ギアカスタム・レベル増加で
    // 強化後基本ステータスを算出する新領域で、ENH-006（Issue #415）が6件すべてを
    // 完了計上した（総数は変わらない）。
    // TEX-010（Issue #447、2026-08-12）で演習ユニットのカテゴリと編成プールの
    // R-TEX-11を新設し133→134 — 設計と同じPRで実装・テスト登録まで完了した。
    // Issue #474（2026-08-15）で追撃（攻撃ライダー）のR-FUP-01を新設し135→136 —
    // 「当該攻撃にダメージを追加する」raw原文（`SKL_SUIRAN_CHAOS_PS3`等3件）が
    // PS所有者の即時攻撃として近似されており、相乗り攻撃のRule定義が無かった。
    // Issue #478（2026-08-15）でスキル効果処理の割り込み制御 `R-ATM-01`〜`R-ATM-04`
    // を新設し136→140 — 旧「効果1件ごとの即時割り込み」（旧R-PS-06・旧R-ACTN-01 #6）
    // を置き換える保留キュー方式の規約で、時機規約の唯一の正本となる節を作った。
    // `R-ATM-01`／`R-ATM-02`はIssue #479が、`R-ATM-03`／`R-ATM-04`はIssue #480が
    // 実装した。実行可能テストを持たないRuleは`07_戦闘ルール詳細.md`の当該Rule節へ
    // 保留理由と追跡Issueを明記する（現在は`R-TGT-06`の列距離順キーのみ、Issue #273）。
    // 「HP×N%分のダメージを与える」型の攻撃が会心判定を行わない実機仕様が判明した
    // ため `R-CRT-04` を新設し140→141 — 該当する14定義はすべて`critical`を省略して
    // おり、既定の`NORMAL`へ黙って倒れていた。
    // Issue #633（設計書改訂のみ）でユニットランク（`LR`〜`LR+5`）のR-ENH-07を新設し
    // 141→142 — 実装は後続Issueが行うため、`ENH-001`（#409）と同じく空カバレッジ
    // （`testCaseIds: []`・`kinds: []`）で登録する。Issue #634が
    // `enhanced-base-stats-calculator.ts`のドメイン実装を完了し、`kinds`を
    // `R-ENH-05`と同じ4種（POSITIVE/BOUNDARY/NEGATIVE/PROPERTY）で埋めた（総数は変わらない）。
    // Issue #655でモジュール補正のリクエスト上書き（R-ENH-08）を新設し142→143。
    // サブ属性付きユニット導入でR-ATR-03（サブ属性の属性倍率）・R-BON-04
    // （編成ボーナスのサブ属性対応）を新設し143→145。
    // Issue #687でATTRIBUTE参照全般をメイン属性・サブ属性への存在量化として
    // 評価するR-ATR-04を新設し145→146 — R-ATR-03はダメージ計算の有利属性判定に
    // 限定したフォールバックであり、条件・フィルタ全般でのサブ属性無視は
    // 別の欠陥だった。
    // Issue #762で自身→対象の有利属性条件（R-ATR-05）とPS発動判定での対象選択
    // （R-PS-09）を新設し146→148。
    // Issue #768（TW-001）で総力戦（最大3編成の勝ち抜き戦）のR-TWR-01〜06を新設し
    // 148→154 — 実装はRoadmap #766のTW-002〜TW-009が行うため、空カバレッジで登録する。
    // Issue #769（TW-002）が編成検証（R-TWR-01）と再登場補正（R-TWR-02）のDomain部品を
    // 実装し、両ルールの`kinds`を埋めた（総数は変わらない）。
    // Issue #770（TW-003）がBattle集約の編成の全滅（R-TWR-03）と出撃（R-TWR-04）を実装し、
    // 両ルールの`kinds`を埋めた（総数は変わらない）。
    // Issue #771（TW-004）がメモリーの有効範囲（R-TWR-05）を実装し、`kinds`を埋めた
    // （総数は変わらない）。
    // Issue #772（TW-005）が終了判定と結果（R-TWR-06）を実装し、`kinds`を埋めた
    // （総数は変わらない）。
    // Issue #776（TW-009）が本番Catalogでの基準シナリオを追加し、R-TWR-01〜06の
    // `kinds`へ`SCENARIO`を足した（総数は変わらない）。
    // スキル威力補正（R-DMG-08）を新設し154→155 — R-DMG-04の与ダメージ補正は加算合成で、
    // スキル威力の独立した乗算項を表せない。
    // Memory由来効果の解除不可（R-MEM-05）を新設し155→156 — 既存の免除はブレイク復活時
    // （R-TEX-05 #2）だけで、`REMOVE_EFFECTS`に対する規定が無かった。
    // ランダム選択（R-TGT-11）を新設し156→157 — 既存の`order`は決定的な比較キーだけで、
    // 生存数が変わる候補から対象そのものを抽選できなかった。
    // シールド被ダメージ補正（R-SHD-04）を新設し157→158 — R-SHD-02の吸収は1:1だけで、
    // シールドが受けるダメージだけを増減させる規定が無かった。
    // ガード（R-DMG-09）を新設し158→159 — R-DMG-04は自身へのガードを被ダメージ減少と
    // 加算しており、実機の「積になる・軽減無視が効かない」を表せなかった。
    // 複合戦術演習のR-CEX-01〜07を新設し159→166 — 味方の複数編成が順に同じ敵へ挑み、
    // ボスだけがブレイクする規則は、戦術演習・総力戦のどちらの領域でも表せなかった。
    // 実装はRoadmap #1069の後続Issueが行うため、空カバレッジで登録する。
    // 追加ダメージの共通式（R-DMG-10）を新設し166→167 — サブユニット・追撃・攻撃時追加攻撃の
    // 計算が発生元ごとの規則に分かれており、共通の倍率・会心・減衰を1か所で表せなかった。
    // 陣営を重みで選ぶ抽選（R-TGT-12）と契機の対象を先頭にする並び順（R-TGT-13）を新設し
    // 167→169 — R-TGT-11は候補を一様に引くだけで陣営ごとの確率を持てず、`order`には契機を
    // 読むキーが無かった。
    // 誘引（R-TGT-14）を新設し169→170 — 対象の選択そのものを敵側の状態で変える規則は、
    // 優先順を下げるステルス（R-TGT-08）と、対象の確定後に働く肩代わり（R-INT-02）だけだった。
    // Memoryの発動回数の制限（R-MEM-06）を新設し170→171 — R-MEM-01は回数の制限を持たないと
    // だけ定めており、「戦闘中に3回しか発動しない」を表せなかった。
    // 新しいRuleを設計・発見した場合は本カウントを同じPRで更新する。
    expect(RULE_COVERAGE).toHaveLength(171);
  });

  it("UT-TRACEABILITY-002: ledger rule IDs match spec exactly", () => {
    const specIds = extractRuleIdsFromSpec().sort();
    const ledgerIds = RULE_COVERAGE.map((r) => r.ruleId).sort();
    expect(ledgerIds).toEqual(specIds);
  });

  it("UT-TRACEABILITY-003: ledger has no duplicate rule IDs", () => {
    const ledgerIds = RULE_COVERAGE.map((r) => r.ruleId);
    const unique = new Set(ledgerIds);
    expect(unique.size).toBe(ledgerIds.length);
  });

  it("UT-TRACEABILITY-004: no rule lists the same testCaseId twice", () => {
    // 複数ルールを確認するテストが複数のルールから参照されるのは戦略上正当なので
    // （§トレーサビリティ「複数ルールを確認するシナリオは関連する全ルールIDを持つ」）、
    // ここではルールを跨いだ共有は許容し、同一ルール内での重複だけを誤りとして弾く。
    const duplicated = RULE_COVERAGE.filter(
      (coverage) => new Set(coverage.testCaseIds).size !== coverage.testCaseIds.length,
    ).map((coverage) => coverage.ruleId);
    expect(
      duplicated,
      `rules listing a duplicate testCaseId: ${JSON.stringify(duplicated)}`,
    ).toEqual([]);
  });

  it("UT-TRACEABILITY-005: every testCaseId maps to exactly one executable test", () => {
    // 台帳が列挙する正例IDが、リポジトリ内に実在する「実行対象の」テスト
    // （`it.skip`/`todo`/条件付き無効化・コメント内・文字列内を除く）に
    // ちょうど1件対応することを機械照合する。IDのリネーム・削除で台帳が実体を
    // 失う「見せかけのカバレッジ」と、同一IDを複数の別テストが使用する衝突
    // （どのテストが証跡か特定できない曖昧なトレーサビリティ）の双方を防ぐ。
    // 衝突検査は台帳掲載IDに限らず、収集された全IDへ適用する — 台帳外で
    // 生まれた重複が、後から台帳・Capability検証へ持ち込まれるのを防ぐ。
    //
    // `test-case-definitions.test.ts`の`IT-TRACE-003`重複はパーサ検証用のテンプレート
    // リテラル内ソース（実行されないフィクスチャ）であり、そもそも収集され
    // ないため許可リスト登録は不要（UT-TESTDEFS-001がその挙動自体を検証する）。
    const definitions = collectTestCaseDefinitions(apiSrcPath);
    const violations: string[] = [];
    for (const coverage of RULE_COVERAGE) {
      for (const testCaseId of coverage.testCaseIds) {
        const count = (definitions.get(testCaseId) ?? []).length;
        const required = INTENTIONALLY_SHARED_TEST_CASE_IDS.has(testCaseId)
          ? count >= 1
          : count === 1;
        if (!required) {
          violations.push(`${coverage.ruleId} -> ${testCaseId} (${count} definitions)`);
        }
      }
    }
    const ambiguous = [...definitions.entries()]
      .filter(([id, defs]) => defs.length > 1 && !INTENTIONALLY_SHARED_TEST_CASE_IDS.has(id))
      .map(([id, defs]) => `${id}: ${defs.map((d) => d.file.replace(apiSrcPath, "")).join(", ")}`)
      .sort();
    expect(
      violations,
      `ledger testCaseIds without exactly one executable test: ${JSON.stringify(violations)}`,
    ).toEqual([]);
    expect(
      ambiguous,
      `testCaseIds shared by multiple executable tests: ${JSON.stringify(ambiguous)}`,
    ).toEqual([]);
  }, 30000);

  it("UT-TRACEABILITY-010: every candidate testCaseId token's trailing segment is digits-only", () => {
    // `12_テスト戦略.md`「テストケース識別子」の`<NUMBER>`は数字だけにする規則を機械強制する。
    // `TEST_CASE_ID_PATTERN`（一意性検査 UT-TRACEABILITY-005 が使う収集結果）で検査すると
    // `API-CONTRACT-015b`のような英小文字サフィックスを見逃す — 収集器から見て語境界で
    // 途切れ、末尾セグメントが2つなら丸ごと不可視、3つ以上ならサフィックスだけ落ちて
    // 前方一致IDに化けるため、化けた後のIDがたまたま数字で終わる場合（`UT-R-PS-01-043b`が
    // `UT-R-PS-01`に化ける等）は検査をすり抜けてしまう。そこで実際に書かれた完全な
    // トークンを`LOOSE_TEST_CASE_ID_PATTERN`（末尾に英小文字も許容）で捕捉し、
    // その末尾セグメントを検査する。
    const looseTokens = collectTestCaseDefinitions(
      apiSrcPath,
      undefined,
      LOOSE_TEST_CASE_ID_PATTERN,
    );
    const violations = [...looseTokens.keys()]
      .filter((id) => !NON_NUMERIC_TERMINAL_TEST_CASE_IDS.has(id))
      .filter((id) => !/^\d+$/.test(id.split("-").at(-1) ?? ""))
      .sort();
    expect(
      violations,
      `candidate testCaseId tokens whose trailing segment is not digits-only: ${JSON.stringify(violations)}`,
    ).toEqual([]);
  }, 30000);

  it("UT-TRACEABILITY-013: every declared ruleId (推定・明示宣言のどちらも) is a real rule in the spec", () => {
    // レビュー指摘: `RULE_COVERAGE`は`RULE_KINDS`（既知のルールID集合）だけを列挙するため、
    // 誤字を含む明示宣言（例: `[R-NUM-99]`）はRULE_KINDSに無いキーとして`collectRuleDeclarations`
    // の戻り値には現れるが、`RULE_COVERAGE`側からは見えず黙って握りつぶされる。設計書の
    // 実在ルールID集合と、実際に収集された宣言のルールID集合を直接突合してこれを検出する。
    const specIds = new Set(extractRuleIdsFromSpec());
    const declared = collectRuleDeclarations(apiSrcPath);
    const unknown = [...declared.keys()].filter((ruleId) => !specIds.has(ruleId)).sort();
    expect(
      unknown,
      `declared ruleId(s) that do not correspond to a real rule in 07_戦闘ルール詳細.md: ${JSON.stringify(unknown)}`,
    ).toEqual([]);
  }, 30000);
});
