# API・データ連携設計

## 1. 正本

HTTP契約の正本は [../ddd/10_API設計.md](../ddd/10_API設計.md) と実行環境の `/openapi.json` である。本書はUIからの利用方法、表示モデルへの変換、エラー表示を定義する。

## 2. エンドポイント

### 2.1 Unit・Memory一覧

```http
GET /api/v1/battle-simulation-catalog
Accept: application/json
X-Request-Id: ui-<UUID>
If-None-Match: "<previous-etag>"
```

成功時は `200 OK`、条件付きGETで変更がなければ `304 Not Modified` を返す。UIはUnit・Memoryの表示と選択可否をこのresponseだけから決定する。

```ts
interface BattleSimulationCatalogResponse {
  readonly schemaVersion: 1;
  readonly catalogRevision: string;
  readonly units: readonly CatalogUnitSummary[];
  readonly memories: readonly CatalogMemorySummary[];
  // 効果表を公開しない旧APIと組み合わせても壊さないため任意項目として扱う。
  readonly gearEffects?: readonly CatalogGearEffect[];
  // 戦闘ログの定義IDを表示名へ読み替える要約。`gearEffects`と同じ理由で任意項目として扱う。
  readonly skills?: readonly CatalogSkillSummary[];
  readonly effects?: readonly CatalogEffectSummary[];
}

interface CatalogSkillSummary {
  readonly skillDefinitionId: string;
  readonly displayName: string;
  readonly skillType: string;
  /** 宣言ユニットがちょうど1体のスキルだけが持つ。 */
  readonly ownerUnitDefinitionId?: string;
  /** `AS1`／`AS2`／`PS1`〜／`EX`。`ownerUnitDefinitionId`と同時に現れる。 */
  readonly slotLabel?: string;
}

interface CatalogEffectSummary {
  readonly effectActionDefinitionId: string;
  readonly kind: string;
  /** 以下はkindが宣言するものだけが現れる。 */
  readonly stat?: string;
  readonly valueType?: string;
  readonly direction?: string;
  readonly damageType?: string;
  readonly status?: string;
  /** `formula`が`CONSTANT`のときだけ現れる。`EffectApplied.magnitude`と同じ尺度。 */
  readonly constantMagnitude?: number;
}

interface CatalogGearEffect {
  readonly stat: string;
  /** R-ENH-06: `RATIO` は基本値への割合補正、`POINT` は値そのものへの加算。 */
  readonly application: string;
  readonly values: readonly CatalogGearEffectValue[];
}

interface CatalogGearEffectValue {
  readonly tier: string;
  readonly grade: string;
  /** R-ENH-04 #3の表の値。パーセントポイント表記のまま届く。 */
  readonly percentagePoints: number;
}

interface CatalogUnitSummary {
  readonly unitDefinitionId: string;
  readonly displayName: string;
  readonly characterName: string;
  /** R-TEX-11 #1: `PLAYABLE`／`EXERCISE_ENEMY`。不在は`PLAYABLE`として扱う。 */
  readonly category?: string;
  /** R-TEX-11 #4: 開催中バッジ用の表示専用情報。`EXERCISE_ENEMY`にだけ現れる。 */
  readonly exerciseActive?: boolean;
  readonly attribute: string;
  readonly unitType: string;
  readonly role: string;
  readonly positionAptitudes: readonly string[];
}

interface CatalogMemorySummary {
  readonly memoryDefinitionId: string;
  readonly displayName: string;
}
```

- Unit/Memory配列はdefinition ID昇順とし、UI側の表示sortに依存しない安定順を持つ。
- `gearEffects`はギア選択肢の上昇値表示（`01_UI要求・画面設計.md` §5.7）にだけ使う。UIは値を再計算せず、効果表も換算式も持たない。
- `category`と`exerciseActive`は`gearEffects`と同じく任意項目として扱う。この2項目を返さない旧APIと組み合わせても壊さず、`category`不在は`PLAYABLE`として扱う。届いた場合の型違反は編成プールの判定を誤らせるため契約違反とする（§8）。
- `skills`と`effects`は戦闘結果の表示で定義IDを表示名へ読み替えるためにだけ使う。`gearEffects`と同じく任意項目として扱い、不在（旧API）や未解決の定義IDは定義IDのまま表示する。
- 画像URLはAPI契約に含めない。UIはdefinition IDに対応する任意のローカル画像mapを重ね、なければfallbackを使う。
- Skill、EffectAction、Formula、Condition、triggeredEffectsの内容を返さない。Skill・EffectActionは上記の表示用要約だけが届く。
- pagination、検索query、availability filterは初期契約に設けない。

### 2.2 戦闘シミュレーション

```http
POST /api/v1/battle-simulations
Content-Type: application/json
Accept: application/json
X-Request-Id: ui-<UUID>
```

### 2.3 戦術演習

```http
POST /api/v1/tactical-exercises
Content-Type: application/json
Accept: application/json
X-Request-Id: ui-<UUID>
```

リクエストは戦闘シミュレーションと同じ`FormationRequest`構造を再利用するが、`turnLimit`を持たず、`enemyFormation.units`はちょうど1件、`enemyFormation.memoryDefinitionIds`は空配列とする。UIは送信前検証でこの制約を強制する。敵の強化はUIに入力を設けないため、`enemyFormation`は`enhancement`を持たない。

成功レスポンスは`result`だけが演習結果（`completionReason`、`completedTurn`、`totalScore`、`breakCount`、`breaks[]`）となり、`initialState`／`finalState`／`events`／`stateTransitions`は戦闘シミュレーションと同じ構造を共有する。正本は[../ddd/10_API設計.md](../ddd/10_API設計.md)「TacticalExerciseRequest」「TacticalExerciseResponse」とする。

`options.logLevel`は**常に`DETAILED`**で送る（`UI-AC-041`）。演習の画面はログレベルの選択を持たず、実行モードの切替（単一実行／統計実行）がそれを置き換えたためである。保存済みdraftに残る`logLevel`は演習の送信内容へ影響しない。

`breaks[]`の`sourceUnitDefinitionId`（`R-TEX-03` #2 の発生源ユニット）は任意項目として読む。メモリー由来の継続ダメージのように発生源ユニットを持たないブレイクでは省略される（`R-MEM-04`）ため、不在を欠損ではなくメモリー由来として扱い、この項目より前にデプロイされたAPIの応答も受理する。

### 2.4 共通リクエスト方針

- `Content-Type`と`Accept`を明示する。
- UIでUUIDを生成できる場合は `X-Request-Id` を付ける。生成失敗時は省略し、サーバー生成に任せる。
- CookieやHTTP credentialを送らない。`fetch`の `credentials` は `omit` とする。
- アクセスキーを保存している場合だけ、全エンドポイントへ `Authorization: Bearer <key>` を付ける（`10_API設計.md`「認証」）。キーはUIのbundleへ埋め込まず、利用者が入力したものを `mlgg:access-key` にだけ保存する。API呼び出しを持つfeature hookは `shared/api/access-key.ts` の `ApiAccessContext` からキーと401の通知先を受け取る。一覧APIはProviderより上（Page）で取得するため、`useCatalogLoader` には引数で渡す。キーを設定し直すたびに進む世代番号も配り、各要求は送信時の世代を401の通知へ添える。世代が変われば一覧を取得し直す。
- 一覧GETはHTTP cache/ETagを利用し、戦闘POSTは `cache: "no-store"` とする。
- 自動retryしない。戦闘は冪等ではなく、同じ条件でも別結果になり得る。
- 一覧GETの失敗にも自動無限retryを行わず、利用者の手動再読込を提供する。

### 2.5 編成ステータスプレビュー

```http
POST /api/v1/formation-stat-previews
Content-Type: application/json
Accept: application/json
X-Request-Id: ui-<UUID>
```

リクエストは戦闘シミュレーションの`allyFormation`／`enemyFormation`と任意の`mode`を持ち、`turnLimit`と`options`を持たない。`mode`は`R-TEX-11` #5の編成プール検証にだけ使う。戦術演習モードでは`mode: "TACTICAL_EXERCISE"`を必ず送る — 送らないと敵枠の`EXERCISE_ENEMY`が`NORMAL`のプール制約で422になり、枠のステータス表示が落ちる。通常戦闘では省略する（サーバー既定の`NORMAL`と同じ意味であり、この項目を知らない旧APIを422にしないため）。強化指定（`enhancement`）は§5.1の変換規則をそのまま適用する — 戦闘実行時と同じペイロードから同じ開始時ステータスが得られなければ、プレビューの意味がないため。

APIは0体の陣営を受け付けるため、片側だけ埋まった編集途中の状態でもそのまま送る（味方から順に置くので、両陣営が揃うまで待つと編集中はプレビューを出せない）。両陣営とも0体のときだけ送らず、未取得として扱う。

成功レスポンスは`units[]`（`side`、`unitDefinitionId`、`formationPosition`、`maximumHp`、`combatStats`、および任意の`enhancedBaseStats`）だけを持つ。`enhancedBaseStats`は`R-ENH-06`の強化後基本ステータス（編成ボーナス・配置適性補正の適用前）で、`UI-AC-034`の補正前表示に使う。`units`は味方→敵の順で、各陣営内はリクエストの`units`配列と同じ順序である。正本は[../ddd/10_API設計.md](../ddd/10_API設計.md)「FormationStatPreviewRequest」「FormationStatPreviewResponse」とする。

戦闘POSTと同じく`cache: "no-store"`・`credentials: "omit"`とし、自動retryしない。編成・強化指定が変わるたびに送り直し、直前の実行中リクエストはabortする。プレビューは戦闘実行とは別の`AbortController`を使い、実行中の戦闘をプレビューの再取得で中断させない。

プレビューの失敗（ネットワーク・422・500のいずれも）は戦闘実行の可否へ影響させない。送信前検証にもプレビュー結果を使わない — サーバーが同じ検証を戦闘POSTでも行うため、プレビューを実行の前提条件にすると、プレビューだけが落ちた状態で戦闘を実行できなくなる。

### 2.6 統計実行（大量試行）

```http
POST /api/v1/tactical-exercise-evaluations
Content-Type: application/json
Accept: application/json
X-Request-Id: ui-<UUID>
```

戦術演習の統計実行（`UI-AC-041`／`UI-AC-042`）が使う。リクエストは`seed`とケース1件（`cases[0]`。`caseId: "exercise"`、`allyFormation`・`enemyFormation`・`runIndices`）を持ち、`options`（`logLevel`）も`turnLimit`も持たない —— 返るのは試行ごとの観測レコードだけで、イベント列・状態遷移は返らない。編成部分は単一実行（§2.3）とまったく同じ`FormationRequest`を組み立てて使う。正本は[../ddd/10_API設計.md](../ddd/10_API設計.md)「TacticalExerciseEvaluationRequest」「TacticalExerciseEvaluationRunResponse」とする。

#### チャンク分割とseed規約

画面が受け付ける実行回数（戦術演習は1～300、複合戦術演習は1～100）を複数のリクエスト（チャンク）へ割り、**同時に1リクエストだけ**を直列に送る。並列化しないのは、配備のWorkerを統計実行が埋めると、単一実行が混雑（503）で断られるためである。

サーバーは期限（`SIMULATION_TIMEOUT_MS`、ローカル既定50秒・本番30秒）をリクエスト全体に掛け、期限で完了しなかった試行を`incompleteRunIndices`として返す（`Q-TEX-18`）。1試行の所要時間は配備のCPUと編成で10倍以上変わる（ローカルの開発機で0.1〜0.2秒、1 vCPUの本番で約1秒）ため、試行数を固定すると片方で期限を超える。そこで1リクエストの試行数を実測から決める。

- 最初のリクエストは10試行とする。本番の速さでも期限内に返る数である。
- 以降は直前の応答の「送信から応答までの時間 ÷ 完了した試行数」を1試行の所要時間とし、目標時間10秒に収まる数を次の試行数とする。サーバーでの順番待ちも時間に含まれるので、混んでいるほど小さく見積もる。
- 増やすのは1回につき4倍まで（起動直後の遅さなどによる見誤りを吸収する）、範囲は1〜300（`TACTICAL_EXERCISE_EVALUATION_MAX_TOTAL_RUNS`の既定値）とする。
- 期限で完了しなかった試行番号は、まだ送っていない番号と合わせて昇順に並べ直し、次のリクエストの先頭で送り直す。

サーバーは各試行の乱数列を`(seed, runIndex)`だけから決める（`Q-TEX-17`）。したがって**全リクエストが同じ`seed`を送り**、リクエストごとに全体の通し試行番号の一部を`runIndices`として送る。規約の正本はこの節と`apps/ui/src/features/exercise/evaluation-chunk-plan.ts`であり、**同じseed・同じ編成・同じ実行回数なら、1リクエストの試行数を変えても、送り直しても、同じ試行番号は同じ観測値になる**。集約は試行を試行番号順に並べるので、標本も変わらない。実行を再現する鍵は（seed, 実行回数）と、応答の`catalogRevision`・`engineRevision`・`seedDerivationVersion`である。試行ごとの出所に残すリクエスト番号（CSVの`chunk_index`）は実行時の速さで変わるため、再現の鍵ではない。

送った番号の数（`sentRuns`）・1リクエストの最大試行数（`chunkSize`）・リクエスト番号は、応答の一覧ではなく送った全リクエストの記録から出す。混雑・時間切れ・中断で応答の無かったリクエストも送った実績であり、応答の一覧から数えると、それらが抜けて番号がずれる。

Issue #891 以前は、サーバーが1リクエストの中で試行番号を0から振り直していたため、チャンクごとに`<seed>#<runOffset>`という別のseed文字列を送っていた。このため旧版の実行は**同じseed文字列でも新版とは別の試行集合**であり、旧版の結果・CSV（`chunk_seed`・`run_index_in_chunk`列を持つ）を新版のseed・試行番号と同一視しない。旧データを新版と比べる場合は新版で実行し直す。

シード欄が空のときはUI側で実行seedを生成する。評価APIは`seed`を必須とし、サーバーは生成しない。

#### 部分結果・中断・失敗

- 期限で完了しなかった試行は、上記のとおり次のリクエストで送り直す。
- 混雑（`CAPACITY`、503）と時間切れ（`TIMEOUT`）は、`Retry-After`があればその秒数、無ければ2秒待ってから、試行数を半分にして送り直す。混雑はWorkerの空き待ち、時間切れは試行数の多すぎによるもので、どちらも試行数を減らして待てば進む見込みがある。
- 進まないリクエスト（完了0試行の応答・混雑・時間切れ）が3回続いたら打ち切り、それまでに完了した試行で結果を確定する（`succeeded`の部分結果）。1試行がサーバーの期限を超える編成などで、送り続けないための歯止めである。連続の数は試行が完了したリクエストで0へ戻す。1試行も完了していなければ結果なしとし、最後の失敗が混雑・時間切れならそれを出す。
- 集約の`incompleteRunIndices`は、要求した番号のうち最後まで完了しなかったもの（中断・打ち切りで送らなかった番号を含む）とし、統計は完了した試行だけで出す。同じseedでその番号だけを送り直せば同じ試行を補える。
- 中断は完了済みのリクエストまでで結果を確定する。送り直しの待ち中の中断も同じである。実行中のチャンクは`AbortController`で中断し、その分は捨てる。page unload・unmountでも同じcontrollerをabortする（§7）。中断の状態遷移は実行ループが行う（単一実行のように同期的に`cancelled`へ移さない）—— 中断の結果は「完了済みのリクエストまでの集約」であり、それを確定できるのはリクエストの結果を積んでいるループだけだからである。
- `404 ENDPOINT_DISABLED`は実装が無いのではなく配備の設定で閉じている（`Q-TEX-19`）。「この環境では統計実行を利用できません」と案内し、汎用のサーバーエラーとして出さない。判定は`code`だけで行う —— statusで判定すると、API接続先の設定ミスやプロキシのパス取り違えによる404まで同じ案内になり、単一実行も動かない状況で「単一実行は使えます」と誤って案内してしまう。
- `429`は`Retry-After`の秒数を添えて中断する。
- リクエスト間で`catalogRevision`・`engineRevision`・`seedDerivationVersion`のいずれかが変わった場合は集約せず中断する。前半と後半が別の条件で回った標本を混ぜた統計には意味がないためである。味方枠の数がチャンク間で変わった場合も同じく中断する —— 1レスポンス内の一致は応答検証が見るが、チャンクを跨いだ一致はここでしか見ておらず、通すと統計の描画時に初めて落ちる。
- 応答の`seed`が送ったseedと一致しない場合、応答が要求したケース・試行番号をちょうど1回ずつ報告していない場合も中断する。どちらも通し試行番号と観測値の対応（再現の鍵）を壊すためである。
- 1試行も完了しなかった場合は結果なしとして扱う。
- 上記以外のHTTP失敗は送り直さず、§13の**種別ごとの表示文言**を単一実行と同じ表から採り、サーバーの生message・violationsをその下へ添える。422の`violations`は単一実行と同じくslot・入力欄へ対応づける（`UI-API-004`）。評価APIのpathはケースindexを含む（`/cases/0/allyFormation/...`）ため、ケースを1件しか送らないことを使って`/cases/0`を落としてから対応づける。ケース数・総試行数・試行番号の違反（`/cases`、`/cases/0/runIndices/...`）は送信前検証と同じ実行回数入力（`/runCount`）へ出す。

#### 結果の鮮度

完了した統計結果は実行後も残るが、実行中と違って編成は編集できる。結果が現在の編成のものに見えないよう、単一実行（`UI-CMP-003`）と同じく編成が変わったことを示す。実行回数とシードは結果表示に出ているため、比較するのは送信した編成部分だけとする。結果を出したCatalogが現在保持しているCatalogと違う版になった場合は、数値を残さず再読込の案内へ置き換える（§8の`catalogRevision`不一致と同じ扱い）。

#### レスポンスの検証

集計は「各要求番号が完了・未完了のどちらか一方にちょうど1回現れる」ことと「味方枠の`unitIndex`が編成順の0..n-1である」ことに依存する。応答検証（§8と同じ`RESPONSE_CONTRACT_MISMATCH`）は、再現条件（`seed`・`seedDerivationVersion`・`catalogRevision`・`engineRevision`）の欠落、ケースが1件でない応答、`completedRuns`・`requestedRuns`・`partial`と試行レコード・未完了番号の不一致、試行番号の重複、試行間で味方枠の数や番号が食い違う応答を拒否する。要求した番号の集合との一致は、要求を知っている実行側が見る。

統計用の標本（`ExerciseStatisticsSample`）は、試行レコードの`totalScore`・`breakCount`・`completedTurn`・`completionReason`と、味方の`units[].damageDealt`・`allyUnitBreaks[].breakCount`を`unitIndex`順に並べて作る。

### 2.7 総力戦

```http
POST /api/v1/total-war-simulations
Content-Type: application/json
Accept: application/json
X-Request-Id: ui-<UUID>
```

総力戦モード（`UI-UC-007`）が使う。リクエストは陣営ごとに出撃順の編成配列（`allyFormations`／`enemyFormations`、各1〜3件）と`options`を持ち、`turnLimit`を持たない（規定ターン数は15固定）。配列の各要素は戦闘シミュレーションの`allyFormation`とまったく同じ`FormationRequest`である。正本は[../ddd/10_API設計.md](../ddd/10_API設計.md)「TotalWarRequest」「TotalWarResponse」とする。

- 認証・`cache`・`credentials`・自動retryしないこと・タイムアウトとキャンセルは戦闘シミュレーションと同じ（§2.4、§7）。
- 成功レスポンスは戦闘シミュレーションと同じ構造を再利用し、`result`だけが総力戦の結果（`outcome`に`DRAW`を含む、`completionReason`、`completedTurn`、`stages[]`、`defeatedFormationCounts`）となる。加えて、全編成の全ユニットの一覧`unitRoster`を常に返す。
- `initialState`は両陣営の1番目の編成のユニットだけを含む。2番目以降の編成のユニットは`FORMATION_DEPLOYED`イベントの状態差分`addedUnits`で盤面へ加わる。したがって表示用Rosterは`unitRoster`から作る（§10.1）。
- 再登場ユニットの基礎値補正（R-TWR-02）はサーバーが自動で適用する。UIはリクエストに何も足さず、応答の`unitRoster[].reappearance`を表示にだけ使う。
- 統計実行にあたるUIは無い。総力戦の画面は単発の実行だけを扱う（大量試行API `POST /api/v1/total-war-evaluations` は分析ツール向け）。

### 2.8 複合戦術演習

```http
POST /api/v1/combined-exercise-simulations
POST /api/v1/combined-exercise-evaluations
Content-Type: application/json
Accept: application/json
X-Request-Id: ui-<UUID>
```

複合戦術演習モード（`UI-UC-008`）が使う。正本は[../ddd/10_API設計.md](../ddd/10_API設計.md)「CombinedExerciseRequest」「CombinedExerciseResponse」「CombinedExerciseEvaluationRequest」とする。

- 単一実行は`allyFormations`（1〜3件、出撃順）、`encounterId`、`options.logLevel: "DETAILED"`を送る。敵編成とターン数は送らない。
- 統計実行は§2.6と同じ手順（分割・seed規約・部分結果・中断・鮮度・応答の検証）に従う。ケースは1件（`caseId: "combined-exercise"`）とし、`allyFormations`と`encounterId`を持つ。違うのは次の2点だけとする。
  - 最初の試行数は5、1リクエストの上限は40とする（`COMBINED_EXERCISE_CHUNK_POLICY`）。40はサーバーの既定の上限（`COMBINED_EXERCISE_EVALUATION_MAX_TOTAL_RUNS`）と同じ値である。最大構成（味方3編成・メモリー18枚）の実測は1試行が約420msで、40試行が約17秒・約270KBに収まる（[../ddd/11\_インフラストラクチャ設計.md](../ddd/11_インフラストラクチャ設計.md)）。最初の試行数を戦術演習の10より小さくするのは、1試行が最大3編成ぶんで重く、遅い環境でも最初の応答を期限内に受け取るためである。
  - 422のpathは`/cases/0`を落としてから、§13の総力戦と同じ`/allyFormations/{i}/...`の規則で対応づける。
- 統計からの再生は、統計実行で送った`allyFormations`・`encounterId`に`replay`を付けて単一実行のAPIへ送る。`replay`の値は統計の応答の`seed`・`catalogRevision`・`engineRevision`・`seedDerivationVersion`と、選んだ試行番号から作る。
- 一覧API（§2.1）の`combinedExerciseEncounters`は任意項目として読む。この項目を持たない旧版のAPIでは固定編成0件として扱い、他のモードはそのまま動かす。

## 3. UI入力モデル

```ts
type Side = "ally" | "enemy";
type UiRow = "FRONT" | "REAR";
type LogLevel = "SUMMARY" | "DETAILED";

interface FormationSlotInput {
  readonly slotKey: `${Side}:${UiRow}:${0 | 1 | 2}`;
  readonly side: Side;
  readonly row: UiRow;
  readonly column: 0 | 1 | 2;
  readonly unitDefinitionId?: string;
}

interface BattleDraft {
  readonly allySlots: readonly FormationSlotInput[]; // 常に6件
  readonly enemySlots: readonly FormationSlotInput[]; // 常に6件
  readonly allyMemoryDefinitionIds: readonly string[]; // 0～6件
  readonly enemyMemoryDefinitionIds: readonly string[]; // 0～6件
  readonly turnLimit: number | "";
  readonly logLevel: LogLevel;
}
```

`slotKey`はUI DOMと編集状態の安定キーであり、APIへ送らない。

### 3.1 強化入力（M11、`ENH-001`で追加予定）

```ts
type EnhancementUnitType = "PHYSICAL" | "ENERGY" | "AGILE";
type EnhancementAttribute = "AGGRESSIVE" | "SHY" | "CUTE" | "SMART" | "COMICAL" | "CLEVER";
type GearStat =
  | "MAXIMUM_HP"
  | "ATTACK"
  | "DEFENSE"
  | "ACTION_SPEED"
  | "CRITICAL_RATE"
  | "CRITICAL_DAMAGE_BONUS"
  | "AFFINITY_BONUS";

interface GearInput {
  readonly stat: GearStat;
  readonly tier: "II" | "III";
  readonly grade: "D" | "C" | "B" | "A" | "S";
}

interface UnitEnhancementInput {
  readonly level: number | ""; // 既定200
  readonly rank: number; // 既定5（LR+5）。0〜5の整数（0がLR、5がLR+5）
  readonly gears: readonly (GearInput | undefined)[]; // 常に9枠。空枠可
  readonly linkExcluded: boolean; // 既定false。陣営のレベルリンク（下記）から外す
}

interface LevelLinkInput {
  readonly enabled: boolean; // 既定false
  readonly level: number | ""; // 既定200
}

interface SideEnhancementInput {
  readonly enabled: boolean; // 既定false
  readonly academyLevels: {
    readonly unitTypes: Readonly<Record<EnhancementUnitType, number | "">>; // 既定1
    readonly attributes: Readonly<Record<EnhancementAttribute, number | "">>; // 既定1
  };
  readonly levelLink: LevelLinkInput;
}
```

- `FormationSlotInput`へ `enhancement?: UnitEnhancementInput` を、`BattleDraft`へ `allyEnhancement`／`enemyEnhancement`（`SideEnhancementInput`）を追加する。
- `enabled: false`（既定）の陣営では、学園レベルとユニット単位の入力値を保持したまま送信対象から外す。
- `levelLink`・`linkExcluded`（レベルリンク。[01_UI要求・画面設計.md](./01_UI要求・画面設計.md) §5.6・§5.7）はUIの入力モデルにだけ存在し、送信DTOへは出さない。どの枠へどの値を載せるかを決めるだけであり、`FormationEnhancementRequest`・`UnitEnhancementRequest`（§5.1）は変更しない。
- リンクの反映は参照時に解決する。枠の `level` は保持したまま、リンク中は読まない。
- リンクレベルが1以上の整数でない間はリンクを適用せず、枠の値へフォールバックする。この状態では`LEVEL_LINK_INVALID`（§6）で送信自体が止まるため、解決結果はステータスプレビューの表示にしか使われない。フォールバックしないと、リンクレベルを打ち直すために消した瞬間、**一度も開いていない枠まで含めた陣営の全枠**が`level: ""`のプレビューPOSTを起こし（プレビューは送信前検証でゲートされない。§2.5）、その陣営のプレビューがまとめて落ちる。従来は「ダイアログを開いてレベルを消した枠」1つに閉じていた挙動を、リンク導入で陣営全体へ広げない。
- ただし`UNIT_LEVEL_INVALID`の免除（§6）は**リンクレベルの妥当性を見ない**。リンクONで除外していない枠は常に免除する。免除条件を解決結果に合わせると、リンクレベルを消した瞬間に各枠の打ちかけの`""`が一斉に違反として現れ、免除の目的（詰み状態を作らない）が崩れる。

解決点は `features/formation/level-link.ts` の1か所に閉じ、リクエスト生成・送信前検証・表示が同じ規則を共有する。

```ts
/**
 * リンク中の枠は枠の`level`ではなくリンクレベルを使う。強化入力を一度も開いて
 * いない枠（`enhancement === undefined`）もリンク対象に含める（`UI-API-024`）。
 * リンクレベルが1以上の整数でない間（打ち直しのために消した`""`を含む）は
 * リンクを適用せず枠の値へフォールバックする。
 *
 * 同じ規則を`tools/common`の`resolved_level`（`tools/common/src/mlgg_lab_common/inputs/player_data.py`）が写している。
 * 片方だけ変えると、UIとlabが別のレベルで同じ編成を評価する。
 */
function resolveSlotLevel(
  slot: FormationSlotInput,
  sideEnhancement: SideEnhancementInput,
): number | "" {
  const { levelLink } = sideEnhancement;
  if (isSlotLevelLinked(slot, sideEnhancement) && isPositiveInteger(levelLink.level)) {
    return levelLink.level;
  }
  return slot.enhancement?.level ?? DEFAULT_UNIT_LEVEL; // 既定200
}

/**
 * その枠がリンクの適用を受けているか。読み取り専用表示と`UNIT_LEVEL_INVALID`の
 * 免除がこれを使う。判定はリンクレベルの妥当性を見ない（上記のとおり）。
 */
function isSlotLevelLinked(
  slot: FormationSlotInput,
  sideEnhancement: SideEnhancementInput,
): boolean {
  return (
    sideEnhancement.enabled &&
    sideEnhancement.levelLink.enabled &&
    slot.enhancement?.linkExcluded !== true
  );
}
```

### 3.2 総力戦の入力モデル

`BattleDraft`は陣営ごとに1編成しか持てず、`slotKey`にも編成番号が入っていない。総力戦はこの型を一般化せず、`BattleDraft`を3組並べて持つ（`UI-ADR-013`）。i番目の組が味方の編成iと敵の編成iを持つ。

```ts
type FormationIndex = 0 | 1 | 2; // 編成番号 - 1
type FormationCount = 1 | 2 | 3;

interface TotalWarDraft {
  /** 常に3組。i番目が味方の編成i+1と敵の編成i+1。使わない組は空のまま持つ。 */
  readonly formations: readonly [BattleDraft, BattleDraft, BattleDraft];
  readonly formationCounts: { readonly ally: FormationCount; readonly enemy: FormationCount };
  readonly logLevel: LogLevel;
}
```

- 各組の`BattleDraft`は通常戦闘と同じ形のまま使う。そのため、編成エディタ・選択ダイアログ・ユニット強化ダイアログ・1編成ぶんのリクエスト生成（`buildFormation`）と検証規則を、総力戦を知らないまま再利用できる。
- 各組の`turnLimit`・`logLevel`・`exerciseExecution`は総力戦では読まない。ログレベルは`TotalWarDraft.logLevel`だけを使う。
- 陣営の強化入力（`SideEnhancementInput`：強化トグル・学園レベル・レベルリンク）は3組すべてで同じ値に保つ（`01_UI要求・画面設計.md` §5.10）。保つのはreducerの責務で、リクエスト生成は各組の値をそのまま読む。
- 味方枠のユニット強化（`FormationSlotInput.enhancement`）は他モードと同じく3組とも既定値のまま持たない。リクエスト生成・検証・プレビューは、各組へ`withPlayerEnhancement`で手持ちデータ（ユニット定義ID単位）を重ねた結果を読む。したがって同じユニット定義の味方枠は、編成を問わず同じ`enhancement`で送られる。敵枠の`enhancement`は各組が枠ごとに持つ。
- 編成数を超える組（味方が2編成なら3組目の味方側）はリクエスト生成・検証・プレビューの対象外とする。値は保持しない——編成を削除すると後ろの組が前へ詰まり、末尾の組は初期状態へ戻る。
- `slotKey`は組の間で同じ文字列になる。違反（`UiViolation`）は`formationIndex`を持ち、どの組の枠かを区別する。

### 3.3 保存した編成（[01_UI要求・画面設計.md](./01_UI要求・画面設計.md) §5.11）

API変更は無い。localStorageの `mlgg:saved-formations` へ次の形で保存する。

```ts
interface StoredSavedFormations {
  readonly schemaVersion: 1;
  readonly presets: readonly StoredSavedFormation[];
}

interface StoredSavedFormation {
  /** 端末内で一意な識別子。生成はUIが行い、テストでは注入した生成器で固定する。 */
  readonly id: string;
  /** 前後の空白を除いた1〜40文字。 */
  readonly name: string;
  /** ISO 8601（UTC、`Date.prototype.toISOString()`の形式）。テストでは注入した時計で固定する。 */
  readonly createdAt: string;
  readonly updatedAt: string;
  /** 常に6枠。前衛0〜2・後衛0〜2の各位置がちょうど1回ずつ現れる。 */
  readonly slots: readonly {
    readonly row: UiRow;
    readonly column: UiColumn;
    readonly unitDefinitionId?: string;
  }[];
  /** 常に6枠。空枠は `null`。 */
  readonly memoryDefinitionIds: readonly (string | null)[];
}
```

- `slotKey` は保存しない。`slotKey` は陣営を含む文字列であり、味方から保存したものを敵へ読み込むと合わなくなる。読み込み時に読み込み先の陣営と `row`・`column` から作り直す。
- 強化入力（`FormationSlotInput.enhancement`・`SideEnhancementInput`）を持たない。味方は手持ちデータから重ね合わせ（§3.1、`withPlayerEnhancement`）、敵は読み込んだ枠を既定値にし、陣営強化は読み込み先の値のまま使う（`01_UI要求・画面設計.md` §5.11）。
- 送信DTOの形にしないのはdraftキーと同じ理由である（空枠を圧縮するため、どの枠に居たかを復元できない）。
- 読み手は既知のキーだけを読み、未知のキーは無視する。1件の `StoredSavedFormation` が契約から外れた（固定長の長さ違い・位置の重複や欠け・名前の長さ違いを含む）ときはその1件だけを捨てる。日時は `toISOString()` の形式（`YYYY-MM-DDTHH:mm:ss.sssZ`）で実在するものだけを受け付ける（`Date.parse` が通るだけの `12/01/2026` などは解釈がブラウザ・タイムゾーンで変わるため捨てる）。同じ `id` が2件以上あるときは先の1件だけを残す（`id` で1件を指す上書き・名前変更・削除が曖昧になるため）。全体の形が外れたときは空の一覧とする。`schemaVersion` が現行より大きいときは「読めない」状態として扱い、書き込まない。現行より小さいときは移行してから読む（版1が最初の版なので、移行の実装とテストは版を上げる変更で足す）。版が数値でないときは全体の形が外れたものとして空の一覧にする。
- 体数（1〜5体）・重複などの編成ルールは形式の契約に含めない。読み込んだ後の送信前検証（§6）が扱う。

### 3.4 複合戦術演習の入力モデル

```ts
interface CombinedExerciseDraft {
  /** 一覧APIの固定編成のID。まだ選べないときはundefined。 */
  readonly encounterId: string | undefined;
  /** 常に3組。各組は味方側だけを使い、敵側は空のまま持つ。 */
  readonly formations: readonly [BattleDraft, BattleDraft, BattleDraft];
  readonly formationCount: FormationCount;
  /** 戦術演習と同じ実行指定（実行モード・実行回数・シード）。 */
  readonly execution: ExerciseExecutionInput;
}
```

- `BattleDraft`を3組並べる理由と、編成数を超える組・`slotKey`・違反の`formationIndex`の扱いは総力戦（§3.2）と同じとする。
- 敵側は各組の`BattleDraft`へ書き込まない。固定編成の内容は一覧APIの応答から毎回引く。draftへ写すと、Catalogの更新後に古い敵編成が残るためである。
- 味方のユニット強化は、総力戦と同じく`withPlayerEnhancement`で手持ちデータを重ねて読む。

## 4. 座標変換

画面とAPIの対応は次で固定する。

| 画面     | UI row  | API `position.row` | `position.column` |
| -------- | ------- | ------------------ | ----------------- |
| 前衛左   | `FRONT` | `FRONT`            | `0`               |
| 前衛中央 | `FRONT` | `FRONT`            | `1`               |
| 前衛右   | `FRONT` | `FRONT`            | `2`               |
| 後衛左   | `REAR`  | `REAR`             | `0`               |
| 後衛中央 | `REAR`  | `REAR`             | `1`               |
| 後衛右   | `REAR`  | `REAR`             | `2`               |

Catalogの `positionAptitudes` は現時点で `FRONT` / `BACK` を使う。UI表示用にだけ `BACK`を「後衛適性」と解釈するが、API requestへは必ず `REAR` を送る。この名称差異を1つの変換関数に閉じ込める。

```ts
function apiRowForUiRow(row: UiRow): "FRONT" | "REAR" {
  return row;
}

function aptitudeMatches(row: UiRow, aptitudes: readonly string[]): boolean {
  return aptitudes.includes(row === "REAR" ? "BACK" : "FRONT");
}
```

## 5. リクエスト生成

```ts
interface BattleSimulationRequest {
  readonly allyFormation: FormationRequest;
  readonly enemyFormation: FormationRequest;
  readonly turnLimit: number;
  readonly options: { readonly logLevel: LogLevel };
}

interface FormationRequest {
  readonly units: readonly {
    readonly unitDefinitionId: string;
    readonly position: {
      readonly column: 0 | 1 | 2;
      readonly row: "FRONT" | "REAR";
    };
  }[];
  readonly memoryDefinitionIds: readonly string[];
}
```

変換規則：

1. 空のslotを除外する。
2. FRONT column 0～2、REAR column 0～2の順に安定sortする。
3. 画面表示名、属性、ロール、画像URLを送らない。
4. `turnLimit`を文字列化しない。
5. `options.logLevel`を常に送る。
6. 未定義プロパティを追加しない。

例：

```json
{
  "allyFormation": {
    "units": [
      {
        "unitDefinitionId": "UNIT_DOROTHEA_GRACE",
        "position": { "column": 0, "row": "FRONT" }
      }
    ],
    "memoryDefinitionIds": []
  },
  "enemyFormation": {
    "units": [
      {
        "unitDefinitionId": "UNIT_EVIE_ECO",
        "position": { "column": 0, "row": "FRONT" }
      }
    ],
    "memoryDefinitionIds": []
  },
  "turnLimit": 10,
  "options": { "logLevel": "DETAILED" }
}
```

### 5.1 強化指定（M11、`ENH-001`で追加予定）

`FormationRequest`と`FormationRequest.units[]`へ任意の`enhancement`を追加する。

```ts
interface FormationEnhancementRequest {
  readonly academyLevels: {
    readonly unitTypes: Readonly<Record<EnhancementUnitType, number>>;
    readonly attributes: Readonly<Record<EnhancementAttribute, number>>;
  };
}

interface UnitEnhancementRequest {
  readonly level: number;
  readonly rank: number;
  readonly gears: readonly GearInput[]; // 0～9件
}
```

変換規則：

1. 強化トグルOFF（`enabled: false`）の陣営では、陣営・ユニットとも`enhancement`プロパティ自体を出力しない。既存契約と同一のペイロードとする。
2. 強化トグルONの陣営では学園レベル9キーをすべて出力する。既定値1も省略しない。
3. ユニットのギアは空枠を除外し、0～9件の配列として枠順のまま出力する。
4. レベル200・ランク5（`LR+5`）・ギア0件のユニットは`enhancement`を出力しない。省略時の既定と同値のため。
5. ユニット単位の`enhancement`は陣営の`enhancement`があるときだけ出力する。陣営指定なしのユニット指定はAPIが422で拒否する。
6. ユニットの`level`には解決済みレベル（§3.1の`resolveUnitLevel`）を出力する。送信するのは解決済みレベルであり、`levelLink`・`linkExcluded`は出力しない。`FormationEnhancementRequest`・`UnitEnhancementRequest`の形は変えない。`rank`はレベルリンクの対象外であり、枠の入力値（省略時5）をそのまま出力する。
7. 規則4（レベル200・ランク5・ギア0件は出力しない）は解決済みレベルへ適用する。**強化入力を一度も開いていない枠（`enhancement === undefined`）もリンク対象**であり、リンクONで解決済みレベルが200以外ならギア0件の`enhancement`を出力する。リンクOFFなら従来どおり出力しない（省略時の既定と同値のため）。
8. レベルリンクは規則1の後に効く。強化トグルOFFの陣営ではリンクONでも`enhancement`を出力しない。

### 5.2 総力戦のリクエスト生成

```ts
interface TotalWarRequest {
  readonly allyFormations: readonly FormationRequest[]; // 1～3件、出撃順
  readonly enemyFormations: readonly FormationRequest[]; // 1～3件、出撃順
  readonly options: { readonly logLevel: LogLevel };
}
```

変換規則：

1. `allyFormations`は`formations[0..formationCounts.ally-1]`の味方側を、`enemyFormations`は同じく敵側を、編成番号順に並べる。配列の順序がそのまま出撃順になる。
2. 各要素は1編成ぶんの既存変換（§5の規則1〜6、§5.1の強化指定）で作る。陣営の強化入力は3組で同じ値なので、どの組から作っても同じ`enhancement`になる。
3. `turnLimit`を出力しない。APIは`turnLimit`を未定義プロパティとして拒否する。
4. `options.logLevel`は`TotalWarDraft.logLevel`を常に送る。
5. 再登場の補正指定を出力しない（サーバーが自動で適用する。R-TWR-02）。
6. 送信配列の`allyFormations[i].units[n]`と元の枠（組iの`slotKey`）、`memoryDefinitionIds[n]`と元のメモリー枠、`gears[m]`と元のギア枠の対応表を、編成ごとに保持する（§13）。

例（味方2編成・敵1編成）：

```json
{
  "allyFormations": [
    {
      "units": [
        { "unitDefinitionId": "UNIT_DOROTHEA_GRACE", "position": { "column": 0, "row": "FRONT" } }
      ],
      "memoryDefinitionIds": []
    },
    {
      "units": [
        { "unitDefinitionId": "UNIT_DOROTHEA_GRACE", "position": { "column": 1, "row": "FRONT" } }
      ],
      "memoryDefinitionIds": []
    }
  ],
  "enemyFormations": [
    {
      "units": [
        { "unitDefinitionId": "UNIT_EVIE_ECO", "position": { "column": 0, "row": "FRONT" } }
      ],
      "memoryDefinitionIds": []
    }
  ],
  "options": { "logLevel": "SUMMARY" }
}
```

この例の味方編成2の`UNIT_DOROTHEA_GRACE`は再登場ユニットとなり、サーバーが基礎値に−99%を掛ける。

### 5.3 複合戦術演習のリクエスト生成

```ts
interface CombinedExerciseRequest {
  readonly allyFormations: readonly FormationRequest[]; // 1～3件、出撃順
  readonly encounterId: string;
  readonly options: { readonly logLevel: "DETAILED" };
  readonly replay?: SimulationReplay; // 統計からの再生だけ
}
```

- `allyFormations`は§5.2の規則1・2・6で、味方側だけを変換して作る。
- 固定編成の内容、ターン数、再登場の補正は送らない。どれもサーバーが決める。
- 送信前検証は、味方について§6の総力戦の規則を使い、`encounterId`が一覧にあることを加える。違反の`path`は`/encounterId`とし、枠ではなく固定編成の選択欄へ出す。サーバーの`/encounterId`の違反（`DEFINITION_NOT_FOUND`）も同じ欄へ出し、一覧の再取得を案内する。

## 6. クライアント検証

送信前に全違反を収集し、一度に表示する。

| Path                     | 規則          | UIメッセージ                                 |
| ------------------------ | ------------- | -------------------------------------------- |
| `/allyFormation/units`   | 1～5体        | 味方ユニットを1～5体設定してください。       |
| `/enemyFormation/units`  | 1～5体        | 敵ユニットを1～5体設定してください。         |
| `/*/units/*/position`    | 座標重複なし  | 同じ配置枠に複数のユニットは設定できません。 |
| `/*/memoryDefinitionIds` | 0～6件        | メモリーは6件まで設定できます。              |
| `/turnLimit`             | integer 1～99 | ターン上限は1～99の整数で入力してください。  |
| `/options/logLevel`      | 許容列挙値    | ログレベルを選択してください。               |

M10（`TEX-011`）で次を追加する。違反コードは `UNIT_POOL_MISMATCH`（error）とする。

| Path                    | 規則                                                     | UIメッセージ                                                           |
| ----------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------- |
| `/allyFormation/units`  | `PLAYABLE`のみ（両モード）                               | この枠には戦術演習専用ユニットを設定できません。選び直してください。   |
| `/enemyFormation/units` | 通常戦闘は`PLAYABLE`のみ、戦術演習は`EXERCISE_ENEMY`のみ | この枠には戦術演習専用ユニットだけを設定できます。選び直してください。 |

- 選択ダイアログの候補を編成プールで絞る（`01_UI要求・画面設計.md` §5.2）だけでは足りない。保存draftの復元やCatalog更新で誤ったプールのユニットが枠へ残り得るため、送信経路にも同じ制約を置く。
- `exerciseActive`は検証に使わない。開催終了の演習ユニットもサーバーが受理する（`R-TEX-11` #4）。
- Catalogに存在しない定義は`UNKNOWN_DEFINITION`が指す。カテゴリが判らない枠へプール違反を重ねて出さない。

Issue #539 で次を追加する。違反コードは `RUN_COUNT_OUT_OF_RANGE`（error）とする。

| Path        | 規則                                                       | UIメッセージ                                                       |
| ----------- | ---------------------------------------------------------- | ------------------------------------------------------------------ |
| `/runCount` | integer 1～300。複合戦術演習は1～100（統計実行のときだけ） | 実行回数は1～300の整数で入力してください。（複合戦術演習は1～100） |

- `path`は画面側で決めたものである。評価APIに対応する項目は無い（実行回数はチャンクの`runIndices`へ展開される）ため、サーバーの試行計画への422（`/cases`、`/cases/0/runIndices/...`）を同じ`path`へ寄せて同じ入力欄へ対応づける（§2.6）。
- 単一実行（`SINGLE`）では検証しない。実行回数は統計実行のときだけ送信へ効くため、統計実行を一度も選んでいない利用者が入力途中の値で実行できなくなるのを避ける。
- シードは検証しない。任意文字列で、空は「UIが実行開始時に生成する」を表す（§2.6）。

M11（`ENH-001`）で次を追加する。

| Path                             | 規則          | UIメッセージ                                    |
| -------------------------------- | ------------- | ----------------------------------------------- |
| `/*/enhancement/academyLevels/*` | integer 1以上 | 学園レベルは1以上の整数で入力してください。     |
| `/*/units/*/enhancement/level`   | integer 1以上 | ユニットレベルは1以上の整数で入力してください。 |
| `/*/units/*/enhancement/gears`   | 0～9件        | ギアは9枠まで設定できます。                     |

- 上表の強化3規則は、その陣営の強化トグルがONのときだけ検証する。OFFの陣営は入力値をdraftへ保持したまま送信対象から外す（`UI-CMP-014`）ため、保持しているだけの値で送信を止めてはならない。
- 「陣営指定なしのユニット指定」（`R-ENH-01` #3）は送信前検証ではなくリクエスト生成で保証する。§5.1の変換規則1が、トグルOFFの陣営では陣営・ユニットとも `enhancement` プロパティ自体を出力しないため、この組み合わせは送信ペイロード上に表現され得ない。検証で重ねて検査すると、編集後にトグルをOFFへ戻しただけで送信が止まる（`UI-API-017` がこの不在を証跡として持つ）。
- 成長値（levelGrowth）を持たないユニットへの200以外のレベル指定は事前検証しない。UIはユニット定義の成長値を持たず、APIの422を通常の入力エラーとして該当入力へ表示する。レベルリンクはこの422の発生確率を上げるが方針は変えない。リンク中でレベル入力を編集できない枠でも、サーバー違反の文言は`UI-API-019`の対応づけどおり該当入力へ表示する。
- ランク上昇量（rankGrowth）を持たないユニットへの`LR+5`以外のランク指定も同じ理由で事前検証しない。ランクは6択のselectであり打ちかけの`""`が起きないため、レベルと異なりレベルリンクのような「未入力による送信停止」の考慮は不要である。

Issue #565 で次を追加する。違反コードは `GEAR_STAT_COUNT_OVER_LIMIT`（**warning**）とする。

| Path                           | 規則                 | UIメッセージ                                                                       |
| ------------------------------ | -------------------- | ---------------------------------------------------------------------------------- |
| `/*/units/*/enhancement/gears` | 同一statにつき0～3件 | {ユニット}の{ステータス}のギアが{n}枚あります。同一ステータスのギアは3枚までです。 |

- 実ゲームのギアカスタムは同一の対象ステータスのギアを最大3個までしか装備できない。`R-ENH-04` #4 は「同一の対象ステータスのギアを複数指定でき、補正割合は単純加算する」と述べるだけで枚数を制限していないため、上限はUI入力が持つ（`UI-AC-044`）。
- **warningであり送信を止めない。** APIはこの段ではまだ上限超過を受理する。errorにすると、上限導入前に保存したデータを持つ利用者が入力し直すまで実行できなくなる。APIが422を返すようになった時点でerrorへ引き上げる。
- 4枚目以降のギア枠それぞれに`gearIndex`を付ける。どの枠を外せばよいかをダイアログで指せるようにするためで、集約表示は同じ文言として畳まれる。
- 上限そのものは入力側でも効かせる（3枚使い切ったステータスを他の枠の選択肢から外す）。検証だけに任せないのは、`UI-AC-025`の重複許容と同じく「選べてしまう」こと自体が誤りだからである。保存データの復元とギア枠の直接編集は選択肢の制限を通らないため、両方に置く。

レベルリンクで次を追加する。違反コードは `LEVEL_LINK_INVALID`（error）とする。

| Path                             | 規則          | UIメッセージ                                  |
| -------------------------------- | ------------- | --------------------------------------------- |
| `/*/enhancement/levelLink/level` | integer 1以上 | リンクレベルは1以上の整数で入力してください。 |

- `LEVEL_LINK_INVALID`は、その陣営の強化トグルONかつリンクONのときだけ検証する。トグルOFF・リンクOFFの陣営は入力値をdraftへ保持したまま送信対象から外すため、保持しているだけの値で送信を止めない（学園レベルと同じ扱い）。
- リンク中の枠には`UNIT_LEVEL_INVALID`を出さない。リンク中の枠の`level`は送信に使われないためであり、免除しないと「リンクをONにする前に途中まで打った`""`」がリンクON後も永久に送信を止める。「リンクから外す」を指定した枠は従来どおり検証する。免除はリンクONで除外していないことだけで決め、リンクレベルが妥当かどうかを見ない（§3.1）。
- `/*/enhancement/levelLink/level`はUI入力モデル上のpathであり、送信DTOには存在しない。サーバーのJSON Pointerがこのpathを指すことはなく、対応づけ（§13）はクライアント違反の表示先を決めるためだけに使う。

総力戦（`UI-AC-057`）では次のとおり検証する。

- 使用する編成（`formationCounts`の範囲）ごとに、上の各表の規則を1編成ぶんとして適用する。ただし`/turnLimit`の規則は適用しない。編成プールは両陣営とも`PLAYABLE`のみとする（R-TWR-01 #6）。
- 違反の`path`はAPIの総力戦リクエストへ合わせ、`/allyFormation/...`を`/allyFormations/{i}/...`（`{i}`は0始まりの編成index）へ読み替える。違反には`formationIndex`を付ける。サーバーの422も同じ`path`で返るため、同じ入力欄へ対応づけられる。
- 編成数（1〜3）は検証しない。タブの追加・削除が範囲外を作れない構造にする。

さらに次を追加する。違反コードはいずれもerrorとする。

| Path                                        | 違反コード                      | 規則                                         | UIメッセージ                                                     |
| ------------------------------------------- | ------------------------------- | -------------------------------------------- | ---------------------------------------------------------------- |
| `/{side}Formations/{i}/units`               | `DUPLICATE_UNIT_IN_FORMATION`   | 1つの編成に同じ`unitDefinitionId`は1体（#3） | 1つの編成に同じユニットは1体までです。別の編成へ移してください。 |
| `/{side}Formations/{i}/memoryDefinitionIds` | `DUPLICATE_MEMORY_IN_FORMATION` | 1つの編成に同じメモリーIDは1件（#4）         | 1つの編成に同じメモリーは1件までです。                           |

- 違反は2件目以降の枠に付ける（`slotKey`、メモリーはメモリー枠）。1件目は正当な配置であり、どちらを外すかを利用者が選べるよう1件目には付けない。2件目以降は編成エディタの表示順（前衛column 0〜2、後衛column 0〜2）で決める。
- 衣装違い（別の`unitDefinitionId`）は同じキャラクターでも違反にしない。キャラクターの同一性をUIで推定しない。
- 別の編成どうしの重複は違反にしない（再登場。R-TWR-02）。再登場の判定は表示用の派生値であり、検証の結果には含めない。

クライアント検証を通過してもサーバー検証を省略できない。Catalog revision差、UI生成の不具合、直接HTTP呼び出しがあるため、APIの422を通常の入力エラーとして扱う。

## 7. API client

```ts
interface SimulationApiClient {
  getCatalog(options: {
    readonly signal: AbortSignal;
    readonly requestId?: string;
    readonly etag?: string;
    readonly accessKey?: string;
  }): Promise<CatalogApiResult>;

  simulate(
    request: BattleSimulationRequest,
    options: { readonly signal: AbortSignal; readonly requestId?: string },
  ): Promise<SimulationApiResult>;

  previewFormationStats(
    request: FormationStatPreviewRequest,
    options: { readonly signal: AbortSignal; readonly requestId?: string },
  ): Promise<FormationStatPreviewApiResult>;

  // 総力戦（§2.7）。失敗の正規化・アクセスキー・401の通知は simulate と同じ。
  simulateTotalWar(
    request: TotalWarRequest,
    options: { readonly signal: AbortSignal; readonly requestId?: string },
  ): Promise<TotalWarApiResult>; // simulate の結果型の response を TotalWarResponse にしたもの
}

type CatalogApiResult =
  | {
      readonly ok: true;
      readonly response: BattleSimulationCatalogResponse;
      readonly etag?: string;
      readonly requestId?: string;
    }
  | {
      readonly ok: true;
      readonly notModified: true;
      readonly etag: string;
      readonly requestId?: string;
    }
  | {
      readonly ok: false;
      readonly status?: number;
      readonly error: UiApiError;
      readonly requestId?: string;
    };

type SimulationApiResult =
  | {
      readonly ok: true;
      readonly response: BattleSimulationResponse;
      readonly requestId?: string;
    }
  | {
      readonly ok: false;
      readonly status?: number;
      readonly error: UiApiError;
      readonly requestId?: string;
      readonly retryAfterSeconds?: number;
    };

type FormationStatPreviewApiResult =
  | {
      readonly ok: true;
      readonly response: FormationStatPreviewResponse;
      readonly requestId?: string;
    }
  | {
      readonly ok: false;
      readonly status?: number;
      readonly error: UiApiError;
      readonly requestId?: string;
    };
```

既知のHTTP失敗をthrowだけで表現せず、判別可能な結果へ正規化する。ネットワーク例外とAbortだけをcatchし、同じ `UiApiError` へ変換する。

### タイムアウトとキャンセル

- サーバー既定期限は50秒である（本番は配備設定で30秒を明示する。`11_インフラストラクチャ設計.md`「配備設定」）。
- UIは55秒を既定のクライアント待機上限とし、API側が構造化504を返す余地を残す。
- `AbortController`を1実行につき1つ作る。
- 利用者キャンセル、page unload、UI待機上限でabortする。
- Abort後に到着した結果でstateを更新しない。実行ごとの `executionId` を照合する。
- UIキャンセルはサーバーで戦闘が確実に停止したことを意味しないため、「キャンセル要求済み」と表現する。
- 一覧GETには10秒のUI待機上限を設け、戦闘実行用AbortControllerと共有しない。

## 8. 一覧レスポンスの検証

最低限、次を実行時検証する。

- `schemaVersion`が1
- `catalogRevision`が空でないstring
- `units`と`memories`がarray
- 各定義IDが空でなく、配列内で重複しない
- `displayName`と分類値が契約shapeを満たす
- `gearEffects`は不在を許容する。届いた場合は各項目が`stat`・`application`・`values`を持ち、各値が`tier`・`grade`・有限数の`percentagePoints`を持つ
- `skills`・`effects`は不在を許容する。届いた場合は各要約の定義ID・`displayName`／`kind`・`skillType`が空でないstring、任意の分類項目が空でないstring、`constantMagnitude`が有限数である
- `category`・`exerciseActive`は不在を許容する。届いた場合は`category`が空でないstring、`exerciseActive`がbooleanである

契約違反時は編成を有効にせず `RESPONSE_CONTRACT_MISMATCH`を表示する。UIがCatalogファイルから欠損値を補完しない。

## 9. 戦闘成功レスポンスの検証

最低限、次を実行時検証する。

- `schemaVersion`がnumber
- `battleId`と`catalogRevision`がstring
- `result`の必須3項目
- `initialState.units`がarray
- `events`と`stateTransitions`がarray
- 各unitに `battleUnitId`、`unitDefinitionId`、`side`、HP、combatStatusがある
- `unitSummaries`がarrayであり、各行が§11.1の全項目を持つ
- `unitSummaries`が`initialState.units`の各`battleUnitId`をちょうど1行ずつ持つ（過不足・重複なし）

未知の任意プロパティ、イベントtype、列挙値は許容する。必須shape欠落時は部分表示で誤解を招かず、`RESPONSE_CONTRACT_MISMATCH`として失敗扱いにする。検証ライブラリを使う場合も、OpenAPI全体を厳格に再実装して将来の追加を拒否しない。

`finalState`は**不在を許容する**。サーバーは`SUMMARY`実行でこれを省略しうるためである。届いた場合だけ、`finalState.units`のshapeと§10手順5のroster対応を従来どおり検証する — 存在するのに壊れているのは、表示層まで通してはいけない契約違反のままである。

`unitSummaries`だけは逆に**必須**とする。サマリ表はこの配列だけから描くため、rosterとの対応が1対1でないと表示が静かに壊れる。

- 行が足りない: その枠が警告なく0表示になる（クライアント集計時代の既知の不具合と同じ見え方）。
- 同じ`battleUnitId`が複数ある: §11.2のindex化で後の行が無警告で勝ち、矛盾した集計値が「正しい値」として表示される。
- rosterに無い`battleUnitId`がある: どの行にも現れず、集計の一部が黙って消える。

包含だけを見ると後ろ2つを通してしまうため、件数・IDの一意性・rosterとの完全一致をそれぞれ確認する。

配列順もAPI契約は定めている（[10_API設計.md](../ddd/10_API設計.md)「UnitBattleSummaryResponse」: 配列順は `BattleStateResponse.units` と同じ）。ただしこの最小validatorは順序違反だけでは拒否しない。UIは `battleUnitId` で結合し、表の並びは§11.2のとおりrosterが決めるため、順序が違っても表示は壊れないためである。本節冒頭の方針（表示が成立するレスポンスをOpenAPIの厳密な再実装で拒否しない）をここでも適用する。

値域はサーバーのschemaに合わせ、集計3項目は0以上のinteger、`finalHp`・`maximumHp`は0以上の有限number（丸めない）とする。

### 9.1 プレビューレスポンスの検証

最低限、次を実行時検証する。

- `schemaVersion`がnumber、`catalogRevision`がstring
- `units`がarray
- 各unitに `side`、`unitDefinitionId`、`formationPosition`、有限numberの`maximumHp`、`combatStats`の6項目（`attack`、`defense`、`criticalRate`、`actionSpeed`、`affinityBonus`、`criticalDamageBonus`）がある
- `enhancedBaseStats` は**任意**とする。存在する場合だけ、`combatStats` と同じ6項目に加えて有限numberの `maximumHp` を持つことを検証する

契約違反は`RESPONSE_CONTRACT_MISMATCH`として扱うが、他のレスポンス検証と違い戦闘実行を止めない（§2.5）。プレビュー表示だけを取り下げる。

`enhancedBaseStats`（`UI-AC-034` の補正前ステータス）だけは不在を正常系として扱う。APIとUIは別々にデプロイされ、切替中は本フィールドを持たないサーバーの応答も届き得るためである（[10_API設計.md](../ddd/10_API設計.md)「ローリングデプロイ中の可用性」）。不在で応答全体を契約違反にすると、補正後のプレビューまで巻き添えで消える。

一方、**存在するのに壊れている**場合は契約違反とする。欠けた項目だけが抜けた表示になり、利用者からは補正前の値として正しく見えてしまうためである。不在時の表示は補正後の値へ差し替えず、取得できない旨を示す（§5.8）。

shape検証に加えて、応答の各`units[]`がリクエストへ載せた枠と`side`・`formationPosition`・`unitDefinitionId`で一致することも確かめる。1件でも食い違えば、対応づかない枠だけを落とさずプレビュー全体を失敗扱いにする — どの枠の値が信用できるのか画面から区別できないため。

### 9.2 総力戦レスポンスの検証

§9の項目のうち`result`以外はそのまま適用し、次を加える。`unitSummaries`の対応先は`initialState.units`ではなく`unitRoster`とする（`initialState`は1番目の編成しか含まないため）。

- `result.outcome`が string、`result.completionReason`が string、`result.completedTurn`が1〜15のinteger。列挙値は§9と同じく未知の値を許容する（表示側がコードをそのまま出す）。
- `result.stages`が1件以上のarrayで、各要素の`stageNumber`・`allyFormationNumber`・`enemyFormationNumber`・`startTurn`・`endTurn`がintegerであり、`defeatedSides`がstringのarrayである。`stageNumber`は1からの連番とする（戦闘履歴の行番号に使うため）。
- `result.defeatedFormationCounts`が`{ ally, enemy }`の0以上のinteger。
- `unitRoster`がarrayで、各要素に`battleUnitId`・`unitDefinitionId`・`side`・`formationNumber`（1〜3のinteger）・`formationPosition`・`reappearance`（boolean）・`deployed`（boolean）がある。`battleUnitId`は一意とする。
- `unitSummaries`が`unitRoster`の各`battleUnitId`をちょうど1行ずつ持つ（件数・一意性・完全一致。§9と同じ3点）。
- `initialState.units`・`finalState.units`（届いた場合）の各`battleUnitId`が`unitRoster`に含まれ、その要素が`deployed: true`である。

通常戦闘の`validateSimulationResponse`へ総力戦の分岐を足さず、専用の検証関数にする。`result`の形が異なり、Rosterの正本も異なるため、1つの関数で分岐させると通常戦闘の検証を総力戦の都合で緩めることになる。

### 9.3 複合戦術演習レスポンスの検証

§9の項目のうち`result`以外を適用し、次を加える。`unitSummaries`・`initialState`・`finalState`の対応先は、総力戦（§9.2）と同じく`unitRoster`とする。専用の検証関数にする理由も同じである。

- `result.completionReason`がstring、`result.completedTurn`が1〜15のinteger、`totalScore`と`breakCount`が0以上のinteger。
- `result.stages`が1〜3件で、`formationNumber`が1からの連番、`startTurn`・`endTurn`・`score`・`breakCount`がinteger、`endReason`がstring。`score`は負を許す。
- `stages[].score`の合計が`totalScore`、`stages[].breakCount`の合計が`breakCount`と一致する。
- `result.breaks`の件数が`breakCount`と一致し、各要素の`formationNumber`が`stages`にある。
- `result.escortDefeats`の`battleUnitId`が`unitRoster`の敵にあり、ボスではない。
- `unitRoster`の各要素に`formationNumber`・`appearanceNumber`（1〜3）・`boss`があり、`boss: true`は敵にちょうど1件ある。
- `initialState`・`finalState`・`addedUnits`のユニットと`unitSummaries`の`formationNumber`が、同じ`battleUnitId`の`unitRoster`の値と一致する。

大量試行の応答は§2.6の検証に加えて、各試行の`stages`に同じ合計の検証を行う。

## 10. 表示用Roster

同一性は `battleUnitId` を使用する。

```ts
interface RosterEntry {
  readonly battleUnitId: string;
  readonly unitDefinitionId: string;
  readonly side: "ALLY" | "ENEMY" | string;
  readonly displayName: string;
  readonly imageUrl?: string;
  readonly formationPosition: { readonly row: string; readonly column: number };
}
```

生成手順：

1. `initialState.units`を入力順で走査する。
2. `unitDefinitionId`をUI Catalogで解決する。
3. 未解決なら `displayName = unitDefinitionId` とする。
4. 最終HP・戦闘状態は`unitSummaries`をbattleUnitIdでindex化して結合する（`finalState`は読まない。`SUMMARY`実行では届かないため）。
5. `unitSummaries`に存在しないunitは契約不一致とする（§9）。
6. `finalState`が届いた場合、そこに存在しないunitも契約不一致とする（§9）。行動トレース（`DETAILED`実行時のみ表示）だけがこの状態を読む。

### 10.1 総力戦の表示用Roster

総力戦は手順1の入力を`initialState.units`から応答の`unitRoster`へ替える。`initialState`は両陣営の1番目の編成しか含まず、途中から出撃したユニットが名前を解決できなくなるためである。

```ts
interface TotalWarRosterEntry extends RosterEntry {
  readonly formationNumber: number; // 1～3
  readonly reappearance: boolean;
  readonly deployed: boolean;
}
```

- 並びは`unitRoster`の順（陣営、編成番号、配置順）を保つ。
- 手順2〜5は同じとする（`unitSummaries`は出撃しなかったユニットの行も持つ）。
- 手順6は`deployed: true`のユニットにだけ適用する。出撃しなかったユニットは`finalState`に現れないのが正しい。
- サマリ・詳細の各タブは、Rosterを`initialState`から自分で作らず、モードのコンテナから受け取る。通常戦闘・戦術演習は従来どおり`initialState`から作ったRosterを、総力戦は`unitRoster`から作ったRosterを渡す。

### 10.2 複合戦術演習の表示用Roster

総力戦（§10.1）と同じく`unitRoster`から作り、`formationNumber`・`appearanceNumber`・`boss`を持たせる。`deployed`は無く、全ユニットを出撃済みとして扱う。

## 11. サマリ集計

UIはイベントを畳み込まない。集計はサーバーが確定させた `unitSummaries`
（[10_API設計.md](../ddd/10_API設計.md)「UnitBattleSummaryResponse」）をそのまま読む。

クライアント集計をやめた理由は2つある。継続ダメージ（`CONTINUOUS_DAMAGE_APPLIED`）を経路ごと取りこぼし、DoT主体のユニット・メモリーの貢献が0に見えていたこと。そして `SUMMARY` ではダメージ・回復イベント自体が公開されないため、ログレベルを下げた瞬間に全ユニットが警告なく0表示になっていたことである。どちらもアダプタを足しても塞げない — 集計の正本はサーバー側にしかない。

### 11.1 出力型

```ts
interface UnitBattleSummary {
  readonly battleUnitId: string;
  readonly damageDealt: number;
  readonly damageTaken: number;
  readonly healingDone: number;
  readonly combatStatus: string;
  readonly finalHp: number;
  readonly maximumHp: number;
}
```

### 11.2 生成手順

1. §10の表示用Rosterを`initialState.units`の順で作る。
2. `unitSummaries`を`battleUnitId`でindex化する。
3. Roster1件につき1行を、対応する`unitSummaries`の行から作る。
4. 陣営の振り分け（ALLY表／ENEMY表）はRoster側の`side`で決める。`unitSummaries[].side`と同じ値だが、行の並びと表の左右はRosterが正本である。
5. 総力戦は手順1で§10.1のRosterを使い、各陣営の中を`formationNumber`でまとめる。`deployed: false`の行は`combatStatus`の代わりに「未出撃」を出す（`unitSummaries`の`combatStatus`は出撃していないユニットの戦闘状態を表さないため）。

- 対応する行が無いRosterユニットは0埋めし、`combatStatus`を`UNKNOWN`として警告フラグを立てる。この状態は§9の検証が成功レスポンス自体を拒否するため通常は到達しない。0埋め＋警告にしておくのは、検証を通らない経路で欠落行だけが正しい値のように見えるのを防ぐ防御である。
- 表示時に整数へ勝手に丸めない。集計3項目の現契約はintegerだが、将来の型変更を検出できるよう§9のvalidatorで守る。

### 11.3 集計セマンティクスの正本

「ダメージはHPへ向かった量（クランプで破棄された超過分を含み、シールド・サブユニット吸収は含まない）を数える」「継続ダメージを合算する」「回復は実HP増加量を数える」「回復リンクの転送分を回復者へ計上する」といった規則は、すべて[10_API設計.md](../ddd/10_API設計.md)「集計セマンティクス」が正本である。UIはその定義を再実装せず、値をそのまま表示する。

## 12. イベント表示

イベント表示文言はUI内のformatter registryで生成する。

```ts
type EventFormatter = (event: BattleLogEvent, roster: RosterIndex) => EventPresentation;
```

`type`ごとのformatterがdetailsをnarrowingする。formatterがない、またはdetailsが想定shapeでない場合：

- title: event.type
- summary: `source → targets` の汎用表示
- details: JSON整形表示
- severity: neutral

英語のerror messageやID命名規則を解析して日本語化しない。

formatter本体はイベントカテゴリ別のファイルが持ち、それぞれ `Readonly<Record<string, EventFormatter>>` をexportする。

| ファイル                          | 担当するイベント                                                           |
| --------------------------------- | -------------------------------------------------------------------------- |
| `battle-flow-event-formatters.ts` | 戦闘・ターン・行動順・行動・戦闘不能・戦闘終了・編成の出撃と全滅（総力戦） |
| `skill-event-formatters.ts`       | クールタイム・チャージ・パッシブ                                           |
| `resource-event-formatters.ts`    | リソース増減・EXゲージ                                                     |
| `effect-event-formatters.ts`      | 回復・効果ライフサイクル・状態異常・命中判定（M7）                         |
| `damage-event-formatters.ts`      | ダメージ内訳（M8、§12.1）                                                  |

`event-formatters.ts` はこれらを合成して `formatEvent` を公開するだけを担う。共通の型・helper（`EventPresentation`／`RosterIndex`／`resolveDisplayName`）は`event-presentation.ts`にあり、formatter群の各ファイル間の循環importを避ける。

カテゴリ間でtypeは重複させない。単純なspreadでは後勝ちで片方のformatterが黙って死に、そのイベントだけgeneric fallback相当の表示へ落ちるため、合成は `mergeDisjointFormatters`（`event-presentation.ts`）を通し、重複を検出したら衝突したtypeとカテゴリ名を挙げてthrowする。カテゴリを追加するときは必ずこの合成へ渡す（渡されないregistryは検出対象にならない）。

### 12.0 公開ログの新旧形式

条件付きの項目を後から足したイベント（`EFFECT_ACTION_COMPLETED` の `REMOVE_MARKER`、`EFFECT_APPLIED`、`EFFECT_APPLICATION_REJECTED`、`RESOURCE_CHANGED`）は、formatter が `effect-log-format.ts` の判別関数を表示のたびに呼び、旧形式・新形式・不正な形式を区別する（[決定一覧](../ddd/戦闘イベント決定一覧.md#topic-10) B173・B174・B180）。

- 旧形式（追加項目なし）は従来の表示を維持し、追加項目に依存する表示だけを省く。欠落を0・空配列・`FIXED` として補わない。
- 新形式は従来の表示に加え、マーカーの解除数、継続ダメージの種別、効果によるリソース変化の原因の種類を出す。種別は他の列挙値と同じく翻訳しない（§12.1）。
- 追加項目の一部だけの欠落・該当しない効果への混入・型違い・単一イベント内の集計の矛盾は、当該イベントだけを汎用表示にする。ログ全体は拒否しない。
- 新形式の受信データ全体の型は持たず、判別結果に表示で使う項目だけを持たせる。

判別規則の一覧と、変更ごとの互換性の確認結果は [公開ログ互換性](../戦闘イベント公開ログ互換性.md) にある。

### 12.1 M8 ダメージイベントの内訳（DMG-010、Issue #191）

`DAMAGE_APPLIED`は`08_ドメインイベント.md`の不変条件#6を読み手が突き合わせられる形で並べる。

```text
{攻撃者} → {対象} {ヒットN|反射ダメージ|リンクダメージ}:
  計算ダメージ{calculatedDamage}
  （タイプありシールド吸収{typedShieldAbsorbed}、タイプなしシールド吸収{untypedShieldAbsorbed}、
    サブユニット吸収{subUnitAbsorbed}、シールド迂回直撃{hpDirectDamage}、破棄{discardedDamage}）
  → HPダメージ{hitPointDamage}。HP {hpBefore} → {hpAfter}
```

- 内訳項目はすべて任意として扱う。M4〜M7に録取したfixtureは持たないため、欠落を「吸収0」と断定しない。
- 値が0の項目は出さない。通常ヒットの1行を短く保つため。
- 複数hitは`hitIndex + 1`を「ヒットN」として出す。`isReflectedDamage`／`isLinkedDamage`のダメージは命中判定を通らず`hitIndex`が常に0のため、ヒット番号ではなく由来ラベルを出す。
- `shieldType: null`はタイプなしプールであり、`null`をそのまま見せない。`reason: DECAY`は吸収ではなく時間減衰のため動詞を分ける。
- `reason`／`damageType`／`continuousDamageKind`／`mode`などの列挙値は翻訳せずそのまま出す。UI側で列挙値の部分集合を持つとDomainの分類と黙って乖離するため。
- `confusionDamageMultiplier`（R-CFS-02）は与ダメージ倍率と別の語で出す。`APPLY_DAMAGE_MOD`由来ではない減少をR-DMG-04の集計へ混ぜないというDomain側の分離をそのまま保つ。
- summary adapter（§11.4）は変更しない。`CONTINUOUS_DAMAGE_APPLIED`もDAMAGE/DEFENSE列へ足さない。shield absorbedをDEFENSE列へ混ぜないのと同じ理由で、別指標を追加する場合は名称と集計規則を新規ADRで定義する。

### 12.1.1 `DAMAGE_CALCULATED`の計算過程（DMG-012、Issue #488）

`DAMAGE_CALCULATED`はダメージ量の調査に使う監査イベントであり、`08_ドメインイベント.md`「payload単体での再現可能性」の恒等式を読み手が電卓で追える形で並べる。

```text
{攻撃者} → {対象} ヒットN: 計算ダメージ{finalDamage}
  （{damageType}、攻撃力{attackerAttack}、実効防御{effectiveDefense}、
    防御貫通{defenseIgnoreRate}、シールド貫通{shieldIgnoreRate}、軽減貫通{damageReductionIgnoreRate}、
    基礎ダメージ{baseDamage}、スキル威力{skillPower}、スキル威力加算{skillPowerBonus}、
    適用威力{skillPowerAfterBonus}、スキル威力倍率{skillPowerMultiplier}、Formula {skillPowerFormulaKind}、
    属性倍率{attributeMultiplier}、有利属性ダメージ{attackerAffinityBonus} {攻撃側}→{防御側}、
    会心倍率、与/被ダメージ倍率、Action内追加倍率、混乱倍率、
    倍率適用後{rawPreTruncationDamage}、凍結増幅、肩代わり軽減、ガード倍率{guardMultiplier}、
    切り捨て前{preTruncationDamage}、閾値軽減倍率、
    ダメージ上限{damageCap}（適用|未到達）、ダメージ無効あり|なし）
```

- **§12.1 の「値が0の項目は出さない」を、この計算過程の項目には適用しない。** 等倍・ゼロを隠すと「スキル威力1」「属性倍率1」「防御貫通0%」「攻撃力0」のような、計算を疑うときに一番確かめたい状態ほど文から消える。値を落とすのはpayloadがその項目自体を持たないときだけで、`DAMAGE_WILL_BE_APPLIED`の貫通率を0%でも出すのと同じ規約である。**この規約は貫通3割合・攻撃力を含む枠内の全項目に等しく適用する** — 一部の項目にだけ0隠しのhelper（`rateTerm`／`positiveTerm`）を残すと、同じ1文の中で表示規約が二重になる。
- boolean項目（`damageImmunityNullified`）は成立・不成立の両方を語で出す。`true`のときだけ語を出す実装では、不成立とDMG-012以前の「項目なし」を要約の上で区別できない。
- 並びはR-DMG-01の乗算順に固定する。UI側で内訳を再計算・按分しないのは§12.1と同じ。
- スキル威力・スキル威力加算・適用威力・スキル威力倍率（R-DMG-08）は計算に使った値を丸めずに出す。行動トレースの数値表記（小数第4位まで）を威力の項に適用すると、適用威力 `0.7953333333333333` が `0.7953` になり、表示値から記録されたダメージを再現できない。
- 属性倍率1が「有利属性なし」なのか「有利属性ダメージ0%」なのかを、`isFavorableAttribute`を根拠に語で分ける。この欄を持たない古いログでは、この語自体を出さない（`false`と断定しない）。追加ダメージ（R-DMG-10）のヒットも通常ヒットと同じ項目を持ち、`baseDamage`に特殊減衰後の基本ダメージが入る。
- サブ属性が有利なヒット（`isSubAttributeFavorable`、R-ATR-03）は、「有利属性なし」ではなく「サブ属性有利属性ダメージ{attackerSubAffinityBonus} {攻撃側のサブ属性}→{防御側}」と出す。サブ属性と補正値を持たない古いログでは「サブ属性有利属性」とだけ出し、相性にメイン属性を当てない。行動トレースのヒットの内訳では、「サブ属性有利」にサブ属性の相性を添え、直後に「サブ属性有利属性ダメージ」を出す。
- 有利属性の倍率が乗らない攻撃（`attributeAffinityExcluded`、R-ATR-02）は、有利属性ダメージの割合の代わりに「有利属性の倍率は対象外」と出す。有利なのに倍率が1である理由を示すためである。
- ダメージ上限（`damageCap`、R-DMG-02 #5）は上限を宣言した攻撃だけが持ち、閾値軽減倍率の直後に適用の有無（`damageCapApplied`）と併せて出す。行動トレースのヒットの内訳でも同じ位置に「ダメージ上限」「上限の適用」として出す。
- ガード倍率（`guardMultiplier`、R-DMG-09）は自身へのガードの独立倍率であり、被ダメージ倍率とは別の項目として肩代わり軽減の直後に出す。導入前のログには無いため、その場合は出さない。
- M4〜M7に録取したfixtureは新項目を持たない。§12.1と同じく欠落を0と断定せず、その項目だけを文から消す（generic fallbackへは落とさない）。

### 12.2 状態遷移deltaの展開（DMG-010、Issue #191）

`EntityCollectionDelta`は件数（`+n / ~n / -n`）に加えて、`added`／`updated`／`removed`ごとに1行を出す。

- エンティティ名は`10_API設計.md`が定義するID項目（`effectInstanceId`／`subUnitInstanceId`／`markerInstanceId`／`id`と、`effectDefinitionId`／`subUnitDefinitionId`／`markerId`／`skillDefinitionId`）から取る。定義IDの命名規則を解析しない。`effectKindKey`は`R-STA-03`の同種グループ鍵であって定義識別子ではなく、重複なしのバフやCatalogが`kindKey`を宣言した定義群では複数の定義が同じ値を共有するため、定義側の名前としては使わない。
- `updated`は`before`/`after`を再帰比較し、変わったleafだけを`path before → after`として出す。
- IDが読めない未知shapeはcompact JSONへ退避する。件数へ黙って畳まないことで、将来のエンティティ種別も可視のまま残る。
- 差分が公開projectionに現れない`updated`は「表示可能な変更項目なし」と明示する。`EffectStateResponse.value`はDMG-004/005時点で`{ magnitude }`だけを持ち、シールド残量・サブユニット耐久の増減を運ばないため、この文言が実際に出うる。
- 総力戦の`addedUnits`（`BattleStateDeltaResponse`、`FORMATION_DEPLOYED`が所有）は、出撃したユニットごとに1行（`+ {表示名} 出撃`）を出す。要素は`BattleStateResponse.units`と同じ完全な形なので、全項目を行へ展開せず、ユニットを名指しする1行に留める（詳細はレスポンスJSONで読める）。`formations.<side>.activeFormationNumber`／`defeatedCount`は通常の`ValueChange`として既存の規則で出す。

### 12.3 総力戦のイベント要約

`FORMATION_DEPLOYED`と`FORMATION_DEFEATED`のdetails（[10_API設計.md](../ddd/10_API設計.md)、[08\_ドメインイベント.md](../ddd/08_ドメインイベント.md)「`FormationDeployed`」「`FormationDefeated`」）を次のとおり要約する。detailsが想定のshapeでなければ§12の汎用表示へ落とす。

| type                 | 読むdetails                                                      | 要約                                                   |
| -------------------- | ---------------------------------------------------------------- | ------------------------------------------------------ |
| `FORMATION_DEPLOYED` | `side`、`formationNumber`、`turnNumber`、`battleUnitIds`         | `{陣営}の編成{formationNumber}が出撃: {ユニット名, …}` |
| `FORMATION_DEFEATED` | `side`、`formationNumber`、`turnNumber`、`remainingReserveCount` | `{陣営}の編成{formationNumber}が全滅（控え残り{k}）`   |

ユニット名は§10.1のRosterで解決する。

#### 複合戦術演習

`FORMATION_DEPLOYED`・`FORMATION_DEFEATED`は上の表を使う（陣営は味方だけなので省く）。`FORMATION_ENDED`は次のとおり要約する。

| type              | 読むdetails                                                 | 要約                                                                                                 |
| ----------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `FORMATION_ENDED` | `formationNumber`、`endReason`、`withdrawnUnitIds`、`score` | `編成{formationNumber}が終了（全滅）` または `編成{formationNumber}が終了（5ターン経過・撤退{n}体）` |

解除の理由`SOURCE_FORMATION_ENDED`は「付与者の編成が終了」と出す。

### 12.4 状態の組み立て直し（総力戦）

行動トレースのステータスの系列（`combat-stat-timeline.ts`）と状態の組み立て直し（`entities/battle-state-replay.ts`）は、`initialState`へ`stateTransitions`の差分を順に当てて各時点の状態を組み立てる。総力戦では次を守る（[08\_ドメインイベント.md](../ddd/08_ドメインイベント.md)「`addedUnits`」）。

1. 1つの状態遷移の中で、`addedUnits`を他のユニット差分より先に適用し、その要素を以後の差分の対象ユニットへ加える。
2. 加えたユニットの開始状態は`addedUnits`の要素をそのまま使う。Rosterや`unitRoster`から作り直さない（HP・ステータスは要素だけが持つ）。
3. `addedUnits`を持たない応答（通常戦闘・戦術演習）では何も変わらない。

この規則を守らないと、途中から出撃したユニットの盤面・付いた効果・ステータスが黙って抜け落ちる。

複合戦術演習も同じ規則に従う。加えて、`combatStatus`が`WITHDRAWN`になったユニットは、盤面の表示では戦闘不能と区別し、次の編成の出撃（`addedUnits`）から表示対象に含めない。編成内のターン数は、`result.stages`の`startTurnNumber`・`endTurnNumber`から計算する（`selectFormationTurn`）。

行動トレースへは`result.stages`を`formationStages`として渡す。渡されたときだけ次を変え、渡されない他のモードの表示は変えない。

- ターンの表記（見出し・現在位置・行動順・注目の一覧・タイムライン）を「編成2・3ターン目（通算8）」にする。どの編成のターンでもない戦闘開始（ターン0）は既存の表記のままとする。
- 出撃の見出しから陣営を省く。
- `FORMATION_DEFEATED`を含む区間の印を、撃破の「KO」に代えて「全滅」とし、accessible nameに「編成{n}が全滅」を加える。最後の編成の全滅は`FORMATION_ENDED`を伴わず、倒した行動の区間に埋もれるためである。
- `boss`が真のユニットのカードに、範囲の後の版の`exercise.breakCount`を「ボス・ブレイク{n}回」と出す。一度もブレイクしていない間は0回とする。詳細パネルのブレイク数もボスだけに出す。

### 12.5 行動トレースの投影（[01_UI要求・画面設計.md](./01_UI要求・画面設計.md) §8.10）

行動トレースは、①任意の時点の戦闘状態、②イベント列の区間への切り分け、③区間の処理ステップへの分解、の3つの純関数の投影から描く。componentはこれらの結果だけを描画する（`UI-CMP-005`）。

#### 状態の組み立て直し

`initialState`へ`stateTransitions`を`stateVersionAfter`の昇順に適用し、任意の`stateVersion`の時点の状態（`BattleStateResponse`と同じ形）を返す（[10_API設計.md](../ddd/10_API設計.md)「差分の適用」）。版`v`の状態は、`stateVersionAfter`が`v`以下の遷移をすべて適用した状態である。

- `ValueChange`は`after`で置き換える。`after: null`はその値が無くなったことを表す。
- `EntityCollectionDelta`（`effects`・`subUnits`・`markers`・`cooldowns`）は§12.2と同じID項目で要素を識別し、`added`を加え、`updated`をその`after`で置き換え、`removed`を取り除く。配列の位置には依存しない。
- 1つの遷移の中の適用順は§12.4に従う（`addedUnits`を先に適用する）。
- 未知のキーは無視し、落ちない。
- 戦術演習だけの`exercise`（`totalScore`・`breakCount`）と`units.<id>.baseCombatStats`は`BattleStateResponse`に適用先を持たない（[10_API設計.md](../ddd/10_API設計.md)「UnitStateDeltaResponse」）。状態へ混ぜると`finalState`と一致しなくなるため、状態とは別に版ごとの値を返す。初期値は各項目が最初に現れる差分の`before`とし、`baseCombatStats`は差分と同じく比率のまま返す。
- 区間（下記）の先頭ごとに完全な状態を1つ保持し、区間の中の版はその区間の先頭の状態から必要な遷移だけを適用して求める。全ての版の完全な状態を保持しない —— 長い戦闘では遷移が数万件に達し、版ごとの複製はメモリを使い切る。
- 最後まで適用した結果は`finalState`と一致しなければならない。これを全UI fixture（総力戦を含む）で検証する。

`combat-stat-timeline.ts`の部分的な適用は、この投影へは置き換えない（別の作業とする）。

#### 区間

イベントを`sequence`昇順に走査し、区間の配列へ分ける。全イベントがちょうど1つの区間に属する。

- **行動区間**: 同じ`actionId`を持つイベント。`actionId`を持たないイベントでも、`parentSequence`の祖先が行動区間に属するものはその区間に含める。
- **システム区間**: 上のどちらにも当たらない、連続したイベント。間に行動区間が挟まるか、`turnNumber`が変わる位置で別の区間になる —— 総力戦ではターン1の終了（`TURN_COMPLETED`）とターン2の出撃・開始（`FORMATION_DEPLOYED`・`TURN_STARTED`）が行動区間を挟まずに続き、分けないと区間のターン番号（先頭のイベントのもの）が前のターンになって、ターン単位の移動で次のターンの開始処理へ移れない。複合戦術演習の`FORMATION_ENDED`も、同じターンの終了処理に続いて届くが、そこから新しい区間を始める。編成の終了・撤退・効果の解除を1つの区切りとして見せるためである。
- **行動者**: `ACTION_STARTED.details.actorUnitId`。無ければ区間で最初の`sourceUnitId`。陣営は行動者の陣営とする。
- **行動本体のスキル解決**: 区間内で最初に現れる`skillUseId`のうち、そのイベント群に`PASSIVE_ACTIVATED`・`MEMORY_TRIGGERED`を含まないもの（AS・EX・チャージ解放）。スキル定義IDはそのイベント群で最初に見つかった`skillDefinitionId`とする（スキルの注目の発動の束ね方と同じく、起点typeで分岐しない）。
- **システム区間の見出し**: 区間内で最初に見つかった次のtypeから決める。どれも無ければ「システム処理」とする。

| type                                | 見出し                                        |
| ----------------------------------- | --------------------------------------------- |
| `BATTLE_STARTED`                    | 戦闘開始                                      |
| `TURN_STARTED`                      | ターン {n} 開始                               |
| `TURN_COMPLETING`・`TURN_COMPLETED` | ターン {n} 終了                               |
| `FORMATION_DEPLOYED`                | {陣営}の編成{n}が出撃（§12.3）                |
| `FORMATION_ENDED`                   | 編成{n}が終了（全滅／5ターン経過・撤退{m}体） |
| `BATTLE_COMPLETED`                  | 戦闘終了                                      |

- 各区間は、ターン番号（先頭のイベントの`turnNumber`）、`sequence`の範囲、区間の前の版（先頭のイベントの`stateVersionBefore`）、区間の後の版（区間内の`stateVersionAfter`の最大）、撃破（`UNIT_DEFEATED`）を含むかを持つ。

#### 処理ステップ

区間のイベントを`sequence`昇順に走査し、次の表の起点typeに当たるたびに新しいステップを始める。起点でないイベントは直前のステップへ含める。区間の先頭が起点でない場合は、そこから最初の起点の直前までを1ステップとする。全イベントがちょうど1つのステップに属する。

| 種類         | 起点type                                                                                                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 行動開始     | `ACTION_STARTED`                                                                                                                                                                     |
| スキル使用   | `SKILL_USE_STARTED`                                                                                                                                                                  |
| 対象選択     | `TARGETS_SELECTED`                                                                                                                                                                   |
| 発動         | `PASSIVE_ACTIVATED`・`MEMORY_TRIGGERED`                                                                                                                                              |
| ヒット       | `HIT_CONFIRMED`・`EVASION_ACTIVATED`・`EFFECT_MISSED`・`SKILL_MISSED`（旧ログ）                                                                                                      |
| 特殊ダメージ | `CONTINUOUS_DAMAGE_APPLIED`・`REFLECTED_DAMAGE_GENERATED`・`LINKED_DAMAGE_GENERATED`                                                                                                 |
| 回復         | `HEAL_APPLIED`・`DAMAGE_CONVERTED_TO_HEAL`・`HEALING_TRANSFERRED`                                                                                                                    |
| 効果         | `EFFECT_APPLIED`・`EFFECT_REMOVED`・`EFFECT_EXPIRED`・`MARKER_APPLIED`・`MARKER_REMOVED`                                                                                             |
| チャージ     | `CHARGE_STARTED`・`CHARGE_RELEASED`・`CHARGE_CANCELLED`                                                                                                                              |
| 戦闘不能     | `UNIT_DEFEATED`・`LETHAL_DAMAGE_SURVIVED`・`UNIT_BROKEN`・`UNIT_REVIVED`                                                                                                             |
| 行動完了     | `ACTION_COMPLETED`                                                                                                                                                                   |
| システム     | `BATTLE_STARTED`・`TURN_STARTED`・`RESOURCES_RECOVERED`・`ACTION_QUEUE_CREATED`・`TURN_COMPLETED`・`FORMATION_DEPLOYED`・`FORMATION_DEFEATED`・`FORMATION_ENDED`・`BATTLE_COMPLETED` |

- 表に無いtypeは直前のステップの「その他」になる。表の漏れは表示の粒度が粗くなるだけで、イベントの欠落にはならない。
- **ヒットの適用中の処理**: ヒットの起点から、同じヒットの`DAMAGE_APPLIED`までの間に現れる「効果」「回復」の起点は新しいステップを始めず、ヒットのステップへ含める。シールド・サブユニットが枯渇するヒットでは`DAMAGE_CALCULATED → SHIELD_CONSUMED → EFFECT_EXPIRED → HIT_POINT_REDUCED → DAMAGE_APPLIED`の順に届く（枯渇した吸収源の失効は、`DAMAGE_APPLIED`に反応するPSが残量0の吸収源を観測しないよう、HPの減少より前に記録される）ため、`EFFECT_EXPIRED`で分けるとヒットの行に計算値だけが残り、適用結果が失効の行へ離れる。取り込みは`HIT_CONFIRMED`を起点とするヒットと、反射・リンクの生成（`REFLECTED_DAMAGE_GENERATED`・`LINKED_DAMAGE_GENERATED`）だけが持ち、次のいずれかで閉じる。閉じた後の効果・回復の起点は通常どおり新しいステップを始める。反射・リンクの生成も、反射先・リンク先の吸収源を枯渇させると`*_DAMAGE_GENERATED → SHIELD_CONSUMED → EFFECT_EXPIRED → HIT_POINT_REDUCED → DAMAGE_APPLIED`の順に届くため、取り込まないと適用結果が失効のステップへ離れる。
  1. 同じヒットの`DAMAGE_APPLIED`、反射・リンクの生成では続く`DAMAGE_APPLIED`（そのステップに含めて閉じる）。
  2. ヒットでは`DAMAGE_CONVERTED_TO_HEAL`（幻惑などでダメージが回復へ変わったヒットの結果。回復の起点としてではなく、ヒットのステップに含めて閉じる）。
  3. `EFFECT_ACTION_COMPLETED`・`EFFECT_ACTION_STARTING`・`EFFECT_STEP_COMPLETED`・`EFFECT_STEP_STARTING`（EffectActionの境界。ダメージが無効化されて`DAMAGE_APPLIED`が出ないヒットもここで閉じる。境界のイベント自身は起点ではないので、従来どおり直前のステップへ含まれる）。
  4. 「効果」「回復」以外の起点（次のヒット・発動など）、または区間の終わり。

  `EVASION_ACTIVATED`・`EFFECT_MISSED`・`SKILL_MISSED`を起点とするヒットは適用を持たないので取り込みを持たない —— 回避の後に別のEffectActionで自身へバフを付けると`EVASION_ACTIVATED → EFFECT_ACTION_COMPLETED → EFFECT_STEP_COMPLETED → EFFECT_STEP_STARTING → EFFECT_ACTION_STARTING → EFFECT_APPLIED`と続き、取り込みを開いたままにすると、通常の命中なら別になるバフの付与が回避のステップへ入る。`DAMAGE_APPLIED`より後の効果（ヒット時付与・ヒット数による持続の消費など）も従来どおり別のステップにする。

- 同じ`parentSequence`を持つ「効果」「回復」の起点が連続する場合（1つのEffectActionが複数の対象へ付与・回復した場合）は1ステップに束ねる。ヒットは束ねず、対象ごと・ヒットごとに1ステップとする。
- 各ステップは、構成イベント、起点の種類、発動者（起点の`sourceUnitId`。メモリー発動は無し）、対象（構成イベントの`targetUnitIds`の和）、ステップの後の版（構成イベントの`stateVersionAfter`の最大）、`sequence`の範囲、割り込みの深さを持つ。
- **見出しと要約**: 起点イベントを既存の`formatEvent`（§12）に通した結果を使う。行動トレースのために要約を別に実装しない。
- **割り込みの深さ**: ステップの`skillUseId`（起点のもの。無ければ構成イベントで最初のもの）が行動本体のスキル解決と異なり、そのイベント群に`PASSIVE_ACTIVATED`・`MEMORY_TRIGGERED`を含む場合、そのステップは割り込みに属する。深さは、その発動から`parentSequence`を遡って出会う、行動本体以外の発動の`skillUseId`の数に1を足した値とする。システム区間では、この値から1を引く（契機となったPSは字下げせず、PSの連鎖だけを字下げする）。
- **ヒットの内訳**: ステップ内の`DAMAGE_CALCULATED`の計算項目（§12.1.1と同じ並び・表記）と`DAMAGE_APPLIED`の内訳（`typedShieldAbsorbed`・`untypedShieldAbsorbed`・`subUnitAbsorbed`・`hitPointDamage`・`defeated`）、`CRITICAL_CHECK_RESOLVED`の判定をそのまま読む。UIで再計算・按分しない。payloadが持たない項目は0と断定せず出さない（§12.1と同じ）。
- **回復量**: `HEAL_APPLIED`の実回復量（`appliedAmount`。§11のHEAL列と同じ値）を使う。

#### 現在の範囲

[01_UI要求・画面設計.md](./01_UI要求・画面設計.md) §8.10「現在の範囲」の「前」「後」は、それぞれ上の区間・ステップの版である。

#### ユニットの詳細

[01_UI要求・画面設計.md](./01_UI要求・画面設計.md) §8.10「ユニットの詳細」の値は、既存の応答と既存の投影から作る。APIの変更は、Catalog効果要約（[10_API設計.md](../ddd/10_API設計.md)「CatalogEffectSummaryResponse」）の`MODIFY_RESOURCE_CAPACITY`へ`resource`・`operation`を加える後方互換な追加だけとする（下記「内訳不明」の4。現在の要約はこのkindに分類項目を持たない）。時点は盤面と同じ「範囲の後」の版`v`とする。

| 表示                     | 出所                                                                                                                                                     |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 実効                     | 版`v`の状態の`combatStats`と`hp.maximum`（上の「状態の組み立て直し」）                                                                                   |
| 基本                     | `combat-stat-timeline.ts`の`initialValue`（`initialState`の値。総力戦で途中から出撃したユニットは`addedUnits`の要素の値）                                |
| 増減の内訳               | `combat-stat-timeline.ts`へ加える効果インスタンス単位の内訳（下記「採用の切り替え」を反映した、効果インスタンスごとの純増減）                            |
| 効果・マーカー・チャージ | 版`v`の状態の`effects[]`・`markers[]`・`charge`。名前は盤面の印と同じ`chipSourcesOf`の規則と表示名の解決器（`UI-CMP-046`）で解決し、規則を二重に持たない |
| ブレイク数               | 状態の組み立て直しの`exerciseAt(v).breakCount`。無ければ0。戦術演習の画面から渡された応答の敵ユニットだけが持つ（下記「演習の識別」）                    |

- **版と`sequence`の対応**: `combat-stat-timeline`は`sequence`より前の変化を畳む（各変化の位置は状態遷移の`causedBySequence`）。版`v`の値は、`stateVersionAfter`が`v`以下の遷移の`causedBySequence`の最大に1を足した`sequence`で問い合わせる。該当する遷移が無ければ`initialValue`をそのまま使う。
- **採用の切り替え**: 既存の`contributionsBefore`は変化を起こした効果の定義IDへ帰属させるため、重複なし効果（`NON_STACKING`）の採用が切り替わると、次点になった効果に増加分が残る。例: 基本攻撃力100に同種のバフA（+10）、B（+20）の順に付与すると、実効は120でBだけが採用されるが、`contributionsBefore`はA +10・B +10を返し、合計が一致するため下の整合性の検査でも見つからない。そこで詳細の内訳は、効果インスタンスごとに次の規則で畳む。
  1. 内訳の鍵は効果インスタンスID（効果の付与・失効・解除イベントの`details.effectInstanceId`）とする。表示名は解決器の`instanceLabel`で引く。
  2. `EFFECTIVE_EFFECT_CHANGED`（`before`・`after`は採用の前後の効果インスタンスID）が現れたら、そのユニットの`before`の内訳をすべて`after`へ移す。`after`が無ければ移さない。ドメインは同じ再計算の中で`EFFECTIVE_EFFECT_CHANGED`を先に、`COMBAT_STAT_CHANGED`を後に、親子の鎖として記録する（`combat-stat-recalculation-service.ts`）ので、`sequence`順に畳めば移しが先に済む。
  3. `COMBAT_STAT_CHANGED`は`parentSequence`の祖先を遡り、最初に出会う効果の付与・失効・解除のインスタンス`Z`へ帰属させる。ただし遡る途中で`before`が`Z`で`after`を持つ`EFFECTIVE_EFFECT_CHANGED`に出会っていれば、その`after`へ帰属させる（採用中の効果が失効・解除されて次点が繰り上がった場合、残った差分は繰り上がった効果のものである）。次点がいないため`after`を持たない場合（同種の最後の効果の失効・解除）は`Z`のまま帰属させ、`Z`の増加分を相殺する。
  4. 打ち消しあって0になったインスタンスは内訳に出さない。

  上の例では、Bの付与で「Aの+10をBへ移す → +10をBへ」となりB +20・A 0、続けてBが失効すると「Bの+20をAへ移す → −10をAへ」となりA +10になる。さらにAも失効すると、`after`の無い`EFFECTIVE_EFFECT_CHANGED`の後の−10がAへ帰属してA 0になり、内訳から消える。定義ID単位の`contributionsBefore`の振る舞いはこの節では変えない。

- **ブレイク強化**: `COMBAT_STAT_CHANGED.details.reason`が`BREAK_ENHANCEMENT`（`R-TEX-04`のブレイク強化を契機とする再計算。演習エンドポイントのOpenAPIの列挙だけが持ち、通常戦闘では現れない）の変化は「ブレイク強化」の内訳とする。`combat-stat-timeline`は`parentSequence`の祖先に効果の付与・失効・解除があると効果へ帰属させるため、継続ダメージによるブレイクなどで効果へ誤って帰属しないよう、`reason`が`BREAK_ENHANCEMENT`であることを効果への帰属より優先する。その他の効果に帰属しない変化は「その他」の内訳として出し、黙って捨てない。
- **演習の識別**: ブレイク数は戦術演習の画面（`TacticalExerciseMode`）が戦闘詳細へ演習であることを渡したときだけ持つ。`exerciseAt(v)`は各項目が最初に現れる差分から初期値を得るため、一度もブレイクしない演習では`breakCount`が無く、スコアの差分も無ければ`exerciseAt(v)`自体が`undefined`になる。応答の中身から演習かどうかを推定せず、演習の画面からの応答では値が無ければ0とする。
- **単位**: ステータスの値は、状態・差分と同じくパーセントポイント（会心率20%は`20`）で扱う。`exerciseAt`の`baseCombatStats`はR-NUM-01どおり比率（`0.2`）のままで、`UNIT_REVIVED.details.baseCombatStats`も同じであるため、ステータスの表示には使わない。
- **内訳不明**: 次のいずれかに当たる項目は内訳を持たず、実効と基本だけを持つ。
  1. `combat-stat-timeline`がその時点の値を返さない（差分の`before`が手元の値と食い違った時点より後）。
  2. 基本と内訳の合計が、版`v`の状態の値と浮動小数の誤差（`1e-6`）を超えて食い違う。
  3. 帰属を確定できない: 純増減が0でない内訳のうち効果インスタンスに帰属するものが、版`v`の状態で採用中の効果（`effects[]`に在り`isEffective`が`false`でない）でない。失効・解除しても実効値が変わらず`COMBAT_STAT_CHANGED`が出ない場合（最大HPを固定する効果がある間にバフが失効した場合など）、失効した効果の増加分が相殺されずに残り、合計は一致したまま内訳だけが誤る。例: 基本100にバフAで+20、続いて最大HPを150に固定する効果で+30、その後Aが失効しても実効は150のままで、内訳はA +20・固定 +30が残る。ブレイク強化と「その他」の内訳はこの判定に含めない。
  4. 最大HPを指定値に固定する効果が採用中: 版`v`の状態で採用中の効果のうち、Catalog効果要約が`kind: MODIFY_RESOURCE_CAPACITY`・`resource: HP`・`operation: SET`を示すものがあれば、最大HPの項目は内訳不明とする。`SET`は他の補正を上書きして基準を置き換える（`R-ACTN-03`）ため、上書きされた補正の付与・失効では`COMBAT_STAT_CHANGED`が出ず、内訳が付与順で変わる。例: 基本100にバフ+20、続いて150への固定を付けると「バフ +20・固定 +30」、逆順では「固定 +50」になり、どちらも両効果が採用中で合計も一致するため1〜3では検出できない。`resource`が`HP`でないもの（最大AP+1など）と`operation: ADD`は対象にしない。判定の入力は次の順に引く。
     1. 効果の種類: 状態の`effectDefinitionId`でCatalog効果要約を引き、その`kind`を使う。要約が引けない（要約一覧が無い・定義IDが無い）ときは、同じ`effectInstanceId`を持つ`EFFECT_APPLIED`の`details.effectKind`を使う。状態の`effectKindKey`は重複判定の同種キーであり効果の種類ではないため使わない。
     2. 種類が`MODIFY_RESOURCE_CAPACITY`のとき、`resource`・`operation`は要約からだけ引く（`EFFECT_APPLIED`はこれらを持たない）。要約が引けない、または要約がこれらを持たない（追加前のAPI）ときは固定の可能性を否定できないため、最大HPを内訳不明とする。
     3. 要約からも`EFFECT_APPLIED`からも種類が分からない採用中の効果があるときも、最大HPを内訳不明とする。
  5. 最大HPの固定に関わる補正の増減を内訳へ帰属できない: 固定が付いている間、最大HPの補正（種類が`APPLY_STAT_MOD`で要約の`stat`が`MAXIMUM_HP`か不明、`MODIFY_RESOURCE_CAPACITY`で`resource`が`HP`かつ`operation`が`ADD`でないか不明、または種類不明）の付与・失効・解除・採用の切り替え（`EFFECTIVE_EFFECT_CHANGED`の`before`・`after`）は最大HPを変えず`COMBAT_STAT_CHANGED`が出ないため、その増減は固定の失効時の変化と付け替わって残る。例: 基本1000に+200、続いて1500への固定、固定中に+100と−100を付与し、固定が失効すると実効は1200に戻るが、+100・−100の付与の差分は記録されていない。`operation: ADD`は固定の結果に加算され（`R-ACTN-03`）、増減が記録されるため当たらない。固定し得る効果（4の判定）自身と、同じユニットに固定し得る効果が付いていた間（その効果の付与から失効・解除まで）に上の出来事が起きた補正を「固定に関わるインスタンス」とし、次のとおり扱う。
     1. 固定に関わるインスタンスが版`v`で採用中なら、最大HPを内訳不明とする。
     2. 採用中でないインスタンスに残った増減が、すべて固定に関わるインスタンスのもので、その和が0（`1e-6`以内）なら内訳から除き、内訳を出す。それ以外は3のとおり内訳不明とする。上の例で固定の失効後に+100と−100が順に失効すると、それぞれに失効時の−100・+100が残るが、和が0なので内訳は+200だけになる。
- **ステータス以外の効果**: 採用中（`isEffective`が`false`でない）の効果のうち、効果インスタンスIDが同じユニットのどの項目の内訳にも現れないもの。内訳不明の項目が1つでもある時点では判定しない。
- **計算量**: `combat-stat-timeline`は応答1件につき1回だけ作り（`useMemo`）、区間・ステップごとに作り直さない。詳細の値は盤面の表示用の値と一緒に、盤面に出ているユニット（各陣営6体まで）の分を範囲ごとに求める。部品がパネルを開いてから投影を呼ぶ形にせず、部品は表示用の値だけを受け取る（`UI-CMP-044`）。

## 13. エラー正規化

```ts
type UiApiErrorKind =
  | "VALIDATION"
  | "RATE_LIMIT"
  | "CAPACITY"
  | "TIMEOUT"
  | "CANCELLED"
  | "SERVER"
  | "NETWORK"
  | "CORS_OR_NETWORK"
  | "RESPONSE_CONTRACT_MISMATCH"
  | "UNAUTHORIZED";
```

| HTTP / code                | UI kind                   | 表示と操作                                                |
| -------------------------- | ------------------------- | --------------------------------------------------------- |
| 400 `MALFORMED_REQUEST`    | `SERVER`                  | UI生成リクエストの不具合。再試行より報告を促す            |
| 401 `UNAUTHORIZED`         | `UNAUTHORIZED`            | アクセスキー入力欄を出す（`01_UI要求・画面設計.md` §6.1） |
| 406 / 415                  | `SERVER`                  | UI/API設定不整合                                          |
| 422 `INVALID_COMMAND`      | `VALIDATION`              | JSON Pointerに対応する入力を強調                          |
| 422 `DEFINITION_NOT_FOUND` | `VALIDATION`              | Catalog版差異を示し再読込を案内                           |
| 429                        | `RATE_LIMIT`              | `Retry-After`を表示し手動再試行                           |
| 503 `CAPACITY_EXCEEDED`    | `CAPACITY`                | 一時的混雑。手動再試行                                    |
| 503 cancel/limit           | `CANCELLED`または`SERVER` | code別表示                                                |
| 504                        | `TIMEOUT`                 | 条件変更または再試行を案内                                |
| 500                        | `SERVER`                  | diagnosticIdとrequestIdを表示                             |
| fetch失敗                  | `CORS_OR_NETWORK`         | API到達不可。CORSかnetworkかを断定しない                  |

### JSON Pointerとの対応

サーバー `violations[].path`をslot/fieldへ対応させる。

- `/allyFormation/units/{n}/unitDefinitionId`
- `/allyFormation/units/{n}/position`
- `/allyFormation/memoryDefinitionIds/{n}`
- `/allyFormation/enhancement/academyLevels/...`（M11）
- `/allyFormation/units/{n}/enhancement/level`／`/allyFormation/units/{n}/enhancement/gears/{m}`（M11）
- `/enemyFormation/...`
- `/turnLimit`
- `/options/logLevel`

送信DTOの `units[n]` と元の `slotKey` の対応表をrequest生成時に保持する。sort後の配列indexから画面slotを逆引きし、誤った枠を強調しない。M11のギアも同様に、空枠を除外した送信配列の `gears[m]` から元のギア枠indexへの対応表を保持する。

総力戦（§2.7）のpathは編成indexを含む。

- `/allyFormations/{i}/units/{n}/...`・`/allyFormations/{i}/memoryDefinitionIds/{n}`・`/allyFormations/{i}/enhancement/...`（`/enemyFormations/...`も同様）は、`{i}`番目の編成の対応表で枠へ逆引きし、違反に`formationIndex: i`を付ける。対応表は編成ごとに送信時点のものを実行stateへ保持する（`UI-API-029`と同じ理由）。
- `/allyFormations`・`/enemyFormations`（編成数の違反）と`/options/logLevel`は枠を持たない違反として設定領域上部にだけ出す。
- 陣営の強化入力（`/{side}Formations/{i}/enhancement/academyLevels/...`）は3編成で共通の入力なので、どの`{i}`から返っても同じ入力欄へ出す。
- 通常戦闘の`/allyFormation/...`（編成indexなし）の対応づけは変えない。

## 14. CORS要件

配信するUIはAPIと同じホストから同一オリジンで呼ぶため、本番ではCORSを使わない（`02_フロントエンドアーキテクチャ設計.md`「6. 配信」）。別オリジンのUI（開発サーバーなど）から `application/json` のPOSTを行う場合に限り、browser preflightを含むCORS対応が要る。

別オリジンから呼ぶ場合のAPI側の設定：

| 項目           | 値                                                                         |
| -------------- | -------------------------------------------------------------------------- |
| Allow origin   | 呼び出し元のoriginを完全一致で許可                                         |
| Allow methods  | `GET`, `POST`, `OPTIONS`                                                   |
| Allow headers  | `Content-Type`, `Accept`, `X-Request-Id`, `If-None-Match`, `Authorization` |
| Expose headers | `X-Request-Id`, `Retry-After`, `ETag`                                      |
| Credentials    | `false`                                                                    |
| Max age        | 配備方針で決定。長期固定しすぎない                                         |

開発環境では明示したlocalhost originだけ追加する。`Access-Control-Allow-Origin: *` を既定にしない。

APIはUIと同じくHTTPSで公開する。HTTPSのUIからHTTP APIを呼ぶmixed content構成は不可とする。

## 15. API連携受け入れ条件

- `UI-API-001`: UIの6枠をAPIのcolumn 0～2、row FRONT/REARへ正しく変換する。
- `UI-API-002`: 空枠とUI専用情報をrequestへ含めない。
- `UI-API-003`: 同じunitDefinitionIdを複数枠へ送れる。
- `UI-API-004`: 422のJSON Pointerを元の画面枠へ対応づける。
- `UI-API-005`: DAMAGE/DEFENSEをhitPointDamageからbattleUnitId単位で集計する。
- `UI-API-006`: HEAL列を要求量ではなく実HP回復量（`appliedAmount`）で集計し、回復イベントを持たないレスポンスでは0表示する。
- `UI-API-007`: 未知イベントを詳細に残し、サマリ集計では安全に無視する。
- `UI-API-008`: Request ID、diagnosticId、Retry-After、ETagを取得でき、必要な値を表示できる。
- `UI-API-009`: 自動retryを行わない。
- `UI-API-010`: 許可した別originからpreflightとPOSTが成功する（APIの契約テストで固定する）。
- `UI-API-011`: 一覧APIからUnit・Memory、選択可否、Catalog revisionを取得する。
- `UI-API-012`: 一覧APIのETagを使った条件付きGETと304を扱える。
- `UI-API-013`: 一覧API契約違反時に編成・戦闘送信を有効化しない。
- `UI-API-014`: 戦術演習リクエストへ`turnLimit`を含めず、敵1体・敵メモリー0件を送信前に強制する。
- `UI-API-015`: 戦術演習レスポンスの`result`（総スコア、ブレイク回数、ブレイク履歴）を実行時shape検証し、契約違反を`RESPONSE_CONTRACT_MISMATCH`として扱う。
- `UI-API-016`: 演習イベント（スコア加算、ブレイク、復活）を詳細表示に残し、未知イベントと同じ許容規則で扱う。
- `UI-API-017`: 強化トグルOFFの陣営では`enhancement`プロパティを出力せず、既存契約と同一のリクエストを送る。
- `UI-API-018`: 強化トグルONの陣営で学園レベル9キーを`enhancement.academyLevels`へ変換し、ユニットのギアを空枠を除外した0～9件の配列として送る。
- `UI-API-019`: `enhancement`配下の422 JSON Pointer（学園レベル・レベル・ギア）を該当入力へ対応づける。成長値を持たないユニットのレベル違反を含む。
- `UI-API-020`: 編成ステータスプレビューへ、戦闘POSTと同じ編成・強化指定（`turnLimit`・`options`を除く）を送り、応答の`units`を陣営ごとの並び順で編成枠へ対応づける。
- `UI-API-021`: プレビューの失敗（ネットワーク・HTTPエラー・契約違反）を戦闘実行の可否と送信前検証へ波及させない。
- `UI-API-022`: 一覧応答の`gearEffects`をそのままギア選択肢の表示へ渡し、不在時はランク名だけの表示へフォールバックする。UIは効果表を持たない。
- `UI-API-023`: レベルリンクONの陣営で、各ユニットの`enhancement.level`へ解決済みレベル（リンクレベル、または「リンクから外す」枠の個別レベル）を載せる。`levelLink`・`linkExcluded`をリクエストへ出力せず、`FormationEnhancementRequest`・`UnitEnhancementRequest`の形を変えない。
- `UI-API-024`: 強化入力を一度も開いていない枠（`enhancement === undefined`）もリンク対象とし、リンクONなら解決済みレベルとギア0件の`enhancement`を出力する。解決済みレベルが200かつギア0件の枠は従来どおり出力しない。
- `UI-API-025`: リンクレベルが1以上の整数でない場合に`LEVEL_LINK_INVALID`で送信を止め、その間はリンクを適用せず枠の値へフォールバックする（プレビューを陣営ごと落とさない）。リンク中の枠へは`UNIT_LEVEL_INVALID`を出さず、強化トグルOFFの陣営ではリンクを検証しない。
- `UI-API-026`: 編成ステータスプレビューへも戦闘POSTと同じ解決済みレベルを送る（`UI-API-020`の対応づけを維持する）。
- `UI-API-027`: 422 `DEFINITION_NOT_FOUND`をCatalog版差異として扱い、Catalogの再読込を促し、再読込操作で一覧APIを取得し直す（§13）。
- `UI-API-028`: 422 `DEFINITION_NOT_FOUND`のときだけCatalog再読込ボタンを表示し、押下で再読込コールバックを呼ぶ（`UI-API-027`の拡張）。
- `UI-API-029`: 送信時点の枠マップ（ユニット・メモリー）を実行stateへ保持し、以降の編成変更で再計算しない（`UI-API-004`の拡張）。
- `UI-API-030`: enhancement配下の422 JSON Pointerのうち`academyLevels`違反を該当フィールドへ対応づけ、slotKeyは付けない（`UI-API-019`の一部）。
- `UI-API-031`: enhancement配下の422 JSON Pointerのうち`gears[m]`違反を元のギア枠indexへ対応づける（`UI-API-019`の一部）。
- `UI-API-032`: 強化トグルONの陣営で、ユニットのギア入力から空枠を除外し、残りを元の枠順のまま送る（`UI-API-018`の一部）。
- `UI-API-033`: 強化トグルONの陣営で、各ユニットの`enhancement.rank`へ入力値（省略時5）を出力する。
- `UI-API-034`: レベル200・ランク5・ギア0件のときだけ`enhancement`を出力しない。いずれか一つでも既定から外れていれば出力する（規則4の拡張）。
- `UI-API-035`: `enhancement`配下の422 JSON Pointerのうち`rank`違反を該当入力へ対応づける（`UI-API-019`の拡張）。
- `UI-API-036`: アクセスキーを渡した全エンドポイント（一覧・戦闘・演習・統計実行・プレビュー）で`Authorization: Bearer <key>`を送る。
- `UI-API-037`: アクセスキーを渡さない場合は`Authorization`を送らない（認証が無効な配備の互換）。
- `UI-API-038`: 401を`UNAUTHORIZED`種別へ正規化する（エラーenvelopeの有無に依らない）。
- `UI-API-039`: アクセスキーを`mlgg:access-key`へ保存・読み出し・削除できる。
- `UI-API-040`: 保存値が文字列でない・空・空白だけの場合は「キーなし」として扱う。
- `UI-API-041`: 戦闘・演習の単一実行がcontextのキーを送り、401を通知する。
- `UI-API-042`: ステータスプレビューがcontextのキーを送り、401を通知する。
- `UI-API-043`: 統計実行がcontextのキーを送り、401を通知する。
- `UI-API-044`: 一覧APIが引数のキーを送り、401を世代番号付きで通知し、世代の変化（同じキーの再入力を含む）で取得し直す。
- `UI-API-045`: 401の通知には、その要求を送ったときの世代番号を添える（応答待ちの間に同じキーが入れ直されても、送信時の世代を報告する）。

総力戦（`UI-UC-007`）。

- `UI-API-046`: 総力戦のリクエストが、陣営ごとに編成数ぶんの`FormationRequest`を出撃順の配列（`allyFormations`／`enemyFormations`）で送り、各要素は1編成ぶんの既存変換（座標・空枠除外・強化指定・解決済みレベル）と同じになる。`turnLimit`と再登場の補正指定を出力せず、`options.logLevel`を常に送る。編成数を超える組は送らない。
- `UI-API-047`: 総力戦の422のJSON Pointer（`/allyFormations/{i}/units/{n}/...`・`/memoryDefinitionIds/{n}`・`/enhancement/...`）を、送信時点の`{i}`番目の編成の対応表で元の枠・ギア枠へ対応づけ、`formationIndex`を付ける。陣営の強化入力の違反は編成を問わず同じ入力欄へ出す。
- `UI-API-048`: 総力戦の送信前検証の違反`path`がAPIの総力戦リクエストと同じ`/allyFormations/{i}/...`の形になる。1編成内の同じユニット定義・同じメモリーを`DUPLICATE_UNIT_IN_FORMATION`／`DUPLICATE_MEMORY_IN_FORMATION`として2件目以降の枠へ出し、別の編成どうしの重複は違反にしない。
- `UI-API-049`: 総力戦の成功レスポンスを§9.2のとおり検証する。`DRAW`を受理し、`unitSummaries`と`unitRoster`の1対1対応、`initialState`／`finalState`のユニットが`unitRoster`の出撃済みユニットであることを確かめ、違反を`RESPONSE_CONTRACT_MISMATCH`とする。
- `UI-API-050`: 総力戦の表示用Rosterを`unitRoster`から作り、出撃しなかったユニット・2番目以降の編成のユニットを含める。並びは`unitRoster`の順を保つ。
- `UI-API-051`: 総力戦の状態の組み立て直しが、各状態遷移の`addedUnits`を他のユニット差分より先に適用し、途中から出撃したユニットの開始状態を`addedUnits`の要素から取る。
- `UI-API-052`: 総力戦の実行がcontextのアクセスキーを送り、401を通知する（`UI-API-041`の拡張）。

行動トレース（[01_UI要求・画面設計.md](./01_UI要求・画面設計.md) §8.10、§12.5）。

- `UI-API-053`: 状態の組み立て直しが`ValueChange`・`EntityCollectionDelta`・`addedUnits`を§12.5のとおり適用し、全UI fixture（総力戦を含む）で最後まで適用した結果が`finalState`と一致する。途中の版では、その版以下の遷移だけが適用されている。
- `UI-API-054`: 区間の切り分けで全イベントがちょうど1つの区間に属する。同じ`actionId`のイベントと、`parentSequence`の祖先が行動区間に属する`actionId`の無いイベントが同じ行動区間になり、それ以外の連続したイベントがシステム区間になる。システム区間は`turnNumber`が変わる位置でも分かれる。
- `UI-API-055`: 処理ステップの分解で全イベントがちょうど1つのステップに属する。起点typeの表に無いイベントは直前のステップへ含まれ、同じ親を持つ連続した効果・回復の起点は1ステップに束ねられ、ヒットは対象ごと・ヒットごとに分かれる。`HIT_CONFIRMED`からその`DAMAGE_APPLIED`・`DAMAGE_CONVERTED_TO_HEAL`・EffectActionの境界までに現れる効果・回復の起点はヒットのステップに含まれ、回避・MISSの後と境界の後の効果・回復は別のステップになる。
- `UI-API-056`: 行動本体と異なるスキル解決のPS・メモリー発動に属するステップが、`parentSequence`の連鎖に応じた深さの割り込みになる。システム区間の契機となったPSは深さ0になる。
- `UI-API-057`: ヒットの内訳と回復量をpayloadからそのまま読み、payloadが持たない項目を0として出さない。

複合戦術演習（`UI-UC-008`）。

- `UI-API-058`: 単一実行のリクエストが味方の編成数ぶんの`allyFormations`と`encounterId`だけを持ち、敵編成・ターン数・再登場の補正を持たない。`logLevel`は常に`DETAILED`になる。
- `UI-API-059`: 成功レスポンスを§9.3のとおり検証し、編成別の合計と総スコアの不一致、ボスが1体でないRosterを`RESPONSE_CONTRACT_MISMATCH`とする。負の編成別スコアは受理する。
- `UI-API-060`: `combinedExerciseEncounters`を持たない一覧応答を受理し、固定編成0件として扱う。
- `UI-API-061`: 422の`/allyFormations/{i}/...`が編成と枠へ、`/encounterId`が固定編成の選択欄へ対応づく。統計実行では`/cases/0`を落としてから同じ対応づけを行う。
- `UI-API-062`: 統計からの再生が、統計実行で送った編成と応答の識別情報から`replay`を組み立てる。実行後に編集した編成は使わない。
- `UI-API-063`: 状態の組み立て直しが、撤退（`WITHDRAWN`）・編成の終了時の解除・次の編成の出撃を含めて、最後まで適用した結果が`finalState`と一致する。
