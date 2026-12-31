# API設計

## 目的

本書は、戦闘シミュレーションを外部クライアントへ提供するHTTP APIについて、次を定義する。

- エンドポイント、HTTPメソッド、ステータスコード
- リクエストと成功レスポンスのJSON契約
- 戦闘状態、イベントログ、状態差分の公開形式
- エラーレスポンスとアプリケーションエラーの対応
- タイムアウト、レスポンスサイズ、バージョニングなどの運用上の境界

本書は [08\_ドメインイベント.md](./08_ドメインイベント.md) と [09\_アプリケーション設計.md](./09_アプリケーション設計.md) を外部契約へ具体化する。HTTPフレームワークやバリデーションライブラリには依存しない。

## API方針

- 1回のHTTPリクエストで戦闘開始から終了まで同期実行する。
- 戦闘結果をサーバーへ保存しない。
- 成功時は勝敗、初期状態、最終状態、イベントログ、全状態差分を返す。
- APIの外部DTOとアプリケーションCommandを分離する。
- ドメインイベント名や内部クラス構造を無条件に公開しない。
- イベントと列挙値は表示文言ではなく、安定した機械判読可能なコードで返す。
- 数値や配列を暗黙に補正せず、不正な入力は構造化エラーとして返す。
- ログや状態履歴を途中で黙って切り捨てない。

### ユニットIDフィールド名の対応（wire契約 ⇔ Domain内部名）

戦闘中のユニットを指す3概念のフィールド名は、wire契約とDomain内部で**同一**であり読み替えは無い（REF-020／Issue #323）。同一概念に複数の名前を併存させると読み手に無用の区別を強いるため、内部名をwire名へ一本化した。

| 概念                 | wire契約・Domain内部で共通の名前           | 型             |
| -------------------- | ------------------------------------------ | -------------- |
| 効果・ダメージの対象 | `targetUnitId`（複数形は `targetUnitIds`） | `BattleUnitId` |
| 効果の付与元         | `sourceUnitId`                             | `BattleUnitId` |
| 行動主体             | `actorUnitId`                              | `BattleUnitId` |

廃止した内部名は `targetId` / `targetIds` / `targetBattleUnitId` / `sourceId` / `actorId` で、再導入は `UT-NAMING-001`〜`UT-NAMING-003`（`apps/api/src/__tests__/architecture/unit-id-naming.test.ts`）が機械的に禁止する。

`CatalogIntegrityViolation.targetId`（`11_インフラストラクチャ設計.md` のCatalogロード失敗行）だけは同名だが**別概念**であり、`BattleUnitId` ではなくCatalog定義ID（`UNIT_*` 等）を指す。この用途はwireへ現れない。

## エンドポイント

### 戦闘をシミュレーションする

```http
POST /api/v1/battle-simulations
```

指定された両陣営の編成で戦闘を最後まで実行し、完了結果を返す。

| 項目                   | 値                                                                                                                                        |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 認証                   | アクセスキー（`Authorization: Bearer`）。`API_ACCESS_KEYS`を設定した配備だけで要求し、欠落・不一致は `401 UNAUTHORIZED`（下記「認証」）。 |
| リクエストContent-Type | `application/json`                                                                                                                        |
| レスポンスContent-Type | `application/json; charset=utf-8`                                                                                                         |
| 成功ステータス         | `200 OK`                                                                                                                                  |
| 永続化                 | しない                                                                                                                                    |
| 冪等性                 | 保証しない                                                                                                                                |
| 既定ログレベル         | `SUMMARY`                                                                                                                                 |

新しい永続リソースを作成しないため `201 Created` は使用しない。途中処理を非同期ジョブとして受け付けるAPIではないため `202 Accepted` も使用しない。

### 戦術演習をシミュレーションする

```http
POST /api/v1/tactical-exercises
```

味方編成と敵ユニット1体で戦術演習（UC-03）を最後まで実行し、スコアとブレイク履歴を含む演習結果を返す。

| 項目                   | 値                                           |
| ---------------------- | -------------------------------------------- |
| 認証                   | 戦闘シミュレーションと同じ（下記「認証」）。 |
| リクエストContent-Type | `application/json`                           |
| レスポンスContent-Type | `application/json; charset=utf-8`            |
| 成功ステータス         | `200 OK`                                     |
| 永続化                 | しない                                       |
| 冪等性                 | 保証しない                                   |
| 既定ログレベル         | `SUMMARY`                                    |

既存の `POST /api/v1/battle-simulations` の契約は変更しない（Q-TEX-08）。規定ターン数は5で固定であり、リクエストで指定できない。

### 戦術演習を大量試行する

```http
POST /api/v1/tactical-exercise-evaluations
```

ケースごとに味方編成・演習敵1体・試行番号を指定し、明示したseedと試行番号に対応する演習の観測結果を返す（UC-04、Q-TEX-16）。統計量はサーバーで算出しない。トップレベルの構造・試行の同一性・部分結果・実行環境の照合は「通常戦闘を大量試行する」と共通で（Issue #891）、演習固有の点は次のとおりである。

- 規定ターン数は5で固定（R-TEX-01 #4）であり、`turnLimit` も `options.logLevel` も持たない。
- 敵編成はケースごとに持ち、演習の敵編成規則（敵ちょうど1体・敵メモリーなし、R-TEX-01 #3）と編成プール（R-TEX-11）を単発の演習と同じく検証する。
- 観測値は演習のスコア・ブレイク回数・演習終了理由（`TURN_LIMIT_REACHED`／`ALLY_DEFEATED`）であり、通常戦闘の勝敗や総力戦の `DRAW` へ読み替えない。

| 項目                   | 値                                                                                                   |
| ---------------------- | ---------------------------------------------------------------------------------------------------- |
| 認証                   | 戦闘シミュレーションと同じ（下記「認証」）。提供可否は別途配備ごとに切り替える（Q-TEX-19）。         |
| リクエストContent-Type | `application/json`                                                                                   |
| レスポンスContent-Type | `application/json; charset=utf-8`                                                                    |
| 成功ステータス         | `200 OK`（期限到達時の部分結果を含む）                                                               |
| 永続化                 | しない                                                                                               |
| 冪等性                 | 同じ対戦入力・seed・試行番号・`catalogRevision`・`engineRevision`・`seedDerivationVersion`で同一結果 |
| 公開制御               | `EVALUATION_ENDPOINT_ENABLED`（既定 `false`）。無効な配備は `404 ENDPOINT_DISABLED`                  |

ローカルの分析ツール（スコア期待値の統計・最適編成探索）と統計実行UI向けの実行系である。既定は閉じており、本番はアクセスキー（下記「認証」）を必須にしたうえで有効にしている（`11_インフラストラクチャ設計.md`「配備設定」）。無効な配備でもルート登録自体は行うため、公開されるOpenAPI文書の形は配備設定によらず同じである。

期限（`SIMULATION_TIMEOUT_MS`）はリクエスト全体に掛かり、超過した場合はエラーではなく**部分結果**を返す（Q-TEX-18）。完了しなかった試行は番号で `incompleteRunIndices` に並び、スコア0の結果としては返らない。

#### 旧契約からの移行（Issue #891）

Issue #891 以前のこのパスは、共有の敵1体に対する味方編成候補を `runsPerCandidate` 回ずつ評価し、6つの並行配列で返す契約だった（`seed` 省略時はサーバーが生成、試行番号は要求ごとに0から振り直し）。この契約は**同じパスのまま置き換え、旧契約は提供しない**。

- 置き換えであり、v1のまま破壊的に変えた。当時（Issue #891 の時点）の本番はこのパスを `EVALUATION_ENDPOINT_ENABLED=false`（`404 ENDPOINT_DISABLED`）で閉じており（`#543`）、旧契約を呼ぶ公開利用者もPythonの分析ツールもいなかったためである。本番はその後、アクセスキーを必須にしたうえでこのパスを開いた（`11_インフラストラクチャ設計.md`「配備設定」）。UIの統計実行は同じPRで新契約へ移行した。別バージョンのパスを並べると、旧契約の結果を新契約の識別情報（`engineRevision`・`seedDerivationVersion`）と並べて保存できてしまう。
- 互換性検査（`API-OPENAPI-022`／`037`）の基準 `openapi/v1-baseline.json` は、検査を緩めずに同じPRで再生成した。差分はこのパスに限られる。
- 旧契約のUIは、チャンクごとに `<seed>#<runOffset>` を送って試行の重複を避けていた。新契約は全チャンクが同じ `seed` を送り、全体の通し試行番号を `runIndices` に載せる。このため**同じseed文字列でも旧契約とは別の試行集合**になる。旧契約で得たseed・CSV（`chunk_seed`・`run_index_in_chunk` 列を持つ）を新契約のseed・試行番号と同一視してはならない。旧データは当時のコードとCatalogでしか再現できず、新契約の結果と比べる場合は新契約で再評価する。

### 通常戦闘を大量試行する

```http
POST /api/v1/battle-evaluations
```

ケースごとに両陣営・規定ターン数・試行番号を指定し、明示したseedと試行番号に対応する通常戦闘の観測結果を返す（Issue #883）。統計量はサーバーで算出しない。

| 項目                   | 値                                                                                                   |
| ---------------------- | ---------------------------------------------------------------------------------------------------- |
| 認証                   | 戦闘シミュレーションと同じ（下記「認証」）。                                                         |
| リクエストContent-Type | `application/json`                                                                                   |
| レスポンスContent-Type | `application/json; charset=utf-8`                                                                    |
| 成功ステータス         | `200 OK`（期限到達時の部分結果を含む）                                                               |
| 永続化                 | しない                                                                                               |
| 冪等性                 | 同じ対戦入力・seed・試行番号・`catalogRevision`・`engineRevision`・`seedDerivationVersion`で同一結果 |
| 公開制御               | `EVALUATION_ENDPOINT_ENABLED`（既定 `false`）。無効な配備は `404 ENDPOINT_DISABLED`                  |

APIは状態を持たず、自動再送・結果保存・ジョブ管理を行わない。未完了の試行はクライアントが同じ試行番号で再指定すれば同じ結果が得られる。

### 総力戦を大量試行する

```http
POST /api/v1/total-war-evaluations
```

ケースごとに各陣営1～3編成（出撃順）と試行番号を指定し、勝ち抜き戦全体を1試行とした総力戦の観測結果を返す。`turnLimit` は持たない。その他の項目は「通常戦闘を大量試行する」と同じである。

### 総力戦をシミュレーションする

```http
POST /api/v1/total-war-simulations
```

味方・敵それぞれ1～3個の編成で総力戦（UC-05、R-TWR-01～06）を最後まで実行し、勝敗（引き分けを含む）と戦闘履歴を含む結果を返す。

| 項目                   | 値                                           |
| ---------------------- | -------------------------------------------- |
| 認証                   | 戦闘シミュレーションと同じ（下記「認証」）。 |
| リクエストContent-Type | `application/json`                           |
| レスポンスContent-Type | `application/json; charset=utf-8`            |
| 成功ステータス         | `200 OK`                                     |
| 永続化                 | しない                                       |
| 冪等性                 | 保証しない                                   |
| 既定ログレベル         | `SUMMARY`                                    |

既存のエンドポイントの契約は変更しない（加算的変更）。規定ターン数は15で固定であり、リクエストで指定できない。

### 複合戦術演習をシミュレーションする

```http
POST /api/v1/combined-exercise-simulations
```

味方1～3編成（出撃順）と固定編成のIDを受け取り、複合戦術演習（UC-06、R-CEX-01～07）を最後まで実行して、スコアと編成別の成績を返す。

| 項目                   | 値                                           |
| ---------------------- | -------------------------------------------- |
| 認証                   | 戦闘シミュレーションと同じ（下記「認証」）。 |
| リクエストContent-Type | `application/json`                           |
| レスポンスContent-Type | `application/json; charset=utf-8`            |
| 成功ステータス         | `200 OK`                                     |
| 永続化                 | しない                                       |
| 冪等性                 | 保証しない（`replay` を指定すれば同一結果）  |
| 既定ログレベル         | `SUMMARY`                                    |

既存のエンドポイントの契約は変更しない（加算的変更）。ターン数と敵編成の内容はリクエストで指定できない。

### 複合戦術演習を大量試行する

```http
POST /api/v1/combined-exercise-evaluations
```

ケースごとに味方編成・固定編成のID・試行番号を指定し、全編成の戦闘全体を1試行とした観測結果を返す。その他の項目（公開制御、期限到達時の部分結果、再現性）は「通常戦闘を大量試行する」と同じである。

### 戦術演習の開始時点をプレビューする

```http
POST /api/v1/tactical-exercise-previews
```

単発の演習と同じ入力で戦闘を開始し、戦闘開始時と1ターン目開始時の処理（`BattleStarted` のメモリー → PS → ターン開始時のメモリー → PS）を終えた**最初の行動の直前**で止めて、その時点の盤面を返す（Issue #989）。分析ツールが速度順・能力値順の付与先を判定するのに、能力値の式・行動キュー・対象選択をラボ側で作り直さずに済むようにするためである。

| 項目                   | 値                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------- |
| 認証                   | 戦闘シミュレーションと同じ（下記「認証」）。                                                |
| リクエスト             | `TacticalExerciseRequest`（単発の演習と同じ。`replay` も同じ意味で使える）                  |
| レスポンスContent-Type | `application/json; charset=utf-8`                                                           |
| 成功ステータス         | `200 OK`                                                                                    |
| 永続化                 | しない                                                                                      |
| 冪等性                 | `replay` を指定すれば、同じ入力・識別情報で同一結果。省略時は単発の演習と同じく乱数源に依存 |
| 公開制御               | `EVALUATION_ENDPOINT_ENABLED`（既定 `false`）。無効な配備は `404 ENDPOINT_DISABLED`         |

- 実行は単発の演習と同じWorker Pool・実行期限・容量制御で行い、期限超過は `504 EXECUTION_TIMEOUT` になる。入力検証（敵編成規則・編成プール・定義参照）も単発の演習と同じで、違反は同じ `422` を返す。
- `replay` を指定すると、大量試行と同じ乱数導出（`forRun(seed, runIndex)`）で開始し、識別情報を同じく照合する。応答はログを含まないため、`options.logLevel` の照合（`SUMMARY` の拒否）は行わない。
- `actionQueue` は同じ条件の単発実行（`DETAILED`）で最初に記録される `ACTION_QUEUE_CREATED` の予約と同じ内容になる。
- `targetResolutions` は両陣営のユニットのスキル（AS・EX・PS）と両陣営のメモリーにある、能力値の順位で対象を選ぶ束縛（`order` に `HIGHEST_*`・`LOWEST_*`・`FASTEST`・`SLOWEST` を含むselector）を、この時点の盤面でエンジンの対象選択そのもの（同値時の決め方を含む）で解決した結果である。AS開始前の予備対象と同じく副作用を持たない（乱数を引かず、ステルスも消費しない）。契機の文脈を要する束縛（`TRIGGER_*` のselector、またはそれを参照する束縛）は `contextDependent: true` とし、候補と選択を返さない。混乱による対象の付け替えは行動時の状態に依存するため反映しない。
- 既存のエンドポイントの契約は変更しない（加算的変更）。通常戦闘・総力戦のプレビューは提供しない。

### 保存済みの試行を詳細ログ付きで再生する

大量試行APIの完了試行を1件だけ、同形式の単発APIで詳細ログ付きに再実行する（Issue #898）。行動順・対象選択・効果の付与と消費などを、保存した試行と同じ乱数条件で確かめるためである。専用のパスは設けず、4形式の単発APIのリクエストへ共通の任意項目 `replay`（下記「SimulationReplay」）を足す。

| 形式         | 単発API                                      | 再生元の大量試行API                          |
| ------------ | -------------------------------------------- | -------------------------------------------- |
| 通常戦闘     | `POST /api/v1/battle-simulations`            | `POST /api/v1/battle-evaluations`            |
| 戦術演習     | `POST /api/v1/tactical-exercises`            | `POST /api/v1/tactical-exercise-evaluations` |
| 総力戦       | `POST /api/v1/total-war-simulations`         | `POST /api/v1/total-war-evaluations`         |
| 複合戦術演習 | `POST /api/v1/combined-exercise-simulations` | `POST /api/v1/combined-exercise-evaluations` |

- 編成・通常戦闘の `turnLimit`・総力戦の編成順などの対戦条件は、評価時の値を各単発APIの既存フィールドで渡す。`replay` はseed・試行番号・識別情報だけを持つ。
- サーバーは大量試行と同じ乱数導出（`forRun(seed, runIndex)`）で1試行を実行する。乱数列は `(seed, runIndex)` だけで決まり、ケースIDやケース順は影響しない。
- 実行前に `catalogRevision`・`engineRevision`・`seedDerivationVersion` を照合し、不一致は該当フィールドのパス（例 `/replay/expectedEngineRevision`）を示す `422 INVALID_COMMAND` で返して戦闘を開始しない。照合と実行はWorkerで行う。戦闘を実行する実装とCatalog自身の値で照合しなければ、保存した試行の再生であることを保証できない。
- 再生は常に `DETAILED` で実行する。`options.logLevel` は省略か `DETAILED` だけを受理し、`SUMMARY` の明示は `422 INVALID_COMMAND`（パス `/options/logLevel`）で拒否する。黙って詳細ログへ切り替えると、要約を求めたクライアントへ数MBの応答を返すことになるためである。
- 応答は各単発APIのレスポンス形式のまま返す。再現性の照合対象は戦闘結果と観測内容（通常戦闘は勝敗・終了理由・完了ターン、戦術演習はスコア・ブレイク回数・終了理由・完了ターン、総力戦はこれに加えてステージ・撃破編成数）であり、実行ごとに発行する `battleId` は照合対象に含めない。
- 提供可否は大量試行APIと同じ `EVALUATION_ENDPOINT_ENABLED` に従う。無効な配備は `replay` 付きのリクエストを `404 ENDPOINT_DISABLED`（パス `/replay`）で拒否し（JSON解析後・本文のschema検証より前に判定するため、`replay` の必須項目の欠落などの形の誤りも `400` ではなく `404` になる）、`replay` を省略した通常の単発リクエストは従来どおり受理する。認証・Worker Pool・実行期限・容量制御は単発APIの実行境界をそのまま使い、期限超過は単発と同じ `504` になる。

### 再生指定の識別情報を読む

```http
GET /api/v1/evaluation-environment
```

`replay` と大量試行の期待値が名指す識別情報（`catalogRevision`・`engineRevision`・`seedDerivationVersion`）を、戦闘を実行せずに返す。分析ツールが試行をまだ記録していない段階でも、seedを固定したプレビュー・単発実行の `replay` を組み立てられるようにするためである。

| 項目                   | 値                                                                                  |
| ---------------------- | ----------------------------------------------------------------------------------- |
| 認証                   | 戦闘シミュレーションと同じ（下記「認証」）。                                        |
| レスポンスContent-Type | `application/json; charset=utf-8`                                                   |
| 成功ステータス         | `200 OK`                                                                            |
| キャッシュ             | `no-store`（再配備で値が変わるため）                                                |
| 公開制御               | `EVALUATION_ENDPOINT_ENABLED`（既定 `false`）。無効な配備は `404 ENDPOINT_DISABLED` |

```json
{
  "catalogRevision": "2026-12-24.1",
  "engineRevision": "ffe7f464b199a451485b88c4298b7a57273cafc6",
  "seedDerivationVersion": "MULBERRY32_FNV1A_SPLITMIX32_V1"
}
```

- 値は起動時に一度だけ確定させたもので、Workerが照合に使う値と同じである。大量試行APIの応答の同名フィールドとも一致する。
- 読んだ値と実行時の値が食い違う（間に再配備があった）場合は、`replay` の照合が `422 INVALID_COMMAND` で止める。このAPIは照合の代わりにはならない。

### 編成の開始時ステータスをプレビューする

```http
POST /api/v1/formation-stat-previews
```

両陣営の編成と強化指定を受け取り、各参加枠の開始時ステータス（`R-STA-01` 適用後の戦闘中ステータスと最大HP）と、その算出元になった `R-ENH-06` の強化後基本ステータス（編成補正・適性補正の適用前）だけを返す。戦闘は実行しない。

| 項目                   | 値                                                   |
| ---------------------- | ---------------------------------------------------- |
| 認証                   | 戦闘シミュレーションと同じ（下記「認証」）。         |
| リクエストContent-Type | `application/json`                                   |
| レスポンスContent-Type | `application/json; charset=utf-8`                    |
| 成功ステータス         | `200 OK`                                             |
| 永続化                 | しない                                               |
| 冪等性                 | 同一リクエストは同一結果を返す（乱数を伴わないため） |

編成画面が強化指定の効果を実行前に確認するための読み取り専用エンドポイントである。算出の正本をDomainの1か所（`FormationFactory`）に保つためにサーバー側で計算し、クライアントへ `R-ENH-02`〜`07`・`R-BON-01`〜`03`・`R-STA-01` を再実装させない。

戦闘を実行しないため、乱数・イベント・状態差分・Worker Poolを伴わない。したがって `429`・`503`・`504` を返さず、HTTPメインスレッドで同期的に応答する。既存の `POST /api/v1/battle-simulations` の契約は変更しない（加算的変更）。

### 戦闘シミュレーション用Catalogを取得する

```http
GET /api/v1/battle-simulation-catalog
```

UIなどのクライアントが戦闘条件を構成するために必要なUnit・Memoryの一覧、表示用属性、現在の選択可否を返す。

| 項目                   | 値                                                                                                                                        |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 認証                   | アクセスキー（`Authorization: Bearer`）。`API_ACCESS_KEYS`を設定した配備だけで要求し、欠落・不一致は `401 UNAUTHORIZED`（下記「認証」）。 |
| リクエストContent-Type | 本文を持たないため不要。                                                                                                                  |
| レスポンスContent-Type | `application/json; charset=utf-8`                                                                                                         |
| 成功ステータス         | `200 OK`、条件付きGETで未変更なら `304 Not Modified`                                                                                      |
| 永続化                 | しない。起動時検証済みの不変read modelを返す。                                                                                            |
| pagination             | 初期スコープでは使用しない。                                                                                                              |

検索・属性filter・Role filterは初期件数ではクライアント側で行う。APIへquery parameterを追加せず、同一Catalog revisionのUnit・Memoryを1回のresponseで取得する。

このAPIはCatalog管理APIではない。Unit・Memory・Skillの登録、更新、削除を提供しない。

### ヘルスチェック

実装時は運用監視向けに次を分離してよい。

```http
GET /health/live
GET /health/ready
```

- `live` はプロセスが応答可能かだけを確認する。
- `ready` はCatalogの読み込みと構造検証が完了し、新規シミュレーションを受け付けられるかを確認する。
- アクセスキー認証（下記「認証」）の対象外とする。配備先のprobeはキーを持たないため。
- 戦闘ルールやCatalog内容をレスポンスへ公開しない。

ヘルスチェックはBattle Simulation Contextのユースケースではなく、インフラストラクチャ上のエンドポイントとする。

## HTTPヘッダー

### リクエスト

| ヘッダー          | 必須 | 説明                                                                                     |
| ----------------- | ---- | ---------------------------------------------------------------------------------------- |
| `Content-Type`    | 条件 | 本文を持つ戦闘POSTでは必須。`application/json` を指定する。Catalog GETでは送らない。     |
| `Accept`          | 任意 | 省略時は `application/json` とみなす。                                                   |
| `X-Request-Id`    | 任意 | 呼び出し側の追跡ID。許容形式を満たさない場合はサーバー側で再生成する。                   |
| `Accept-Encoding` | 任意 | 受け取れる圧縮方式。`gzip`・`br` に対応する。省略時と `identity` では圧縮しない。        |
| `If-None-Match`   | 任意 | Catalog一覧GETで直前のETagを指定する。                                                   |
| `Authorization`   | 条件 | アクセスキーを要求する配備では `/api/v1/*` に必須。`Bearer <key>` 形式（下記「認証」）。 |

`X-Request-Id` は戦闘結果や乱数へ影響させない。個人情報、認証情報、任意の長文を入れない。

### レスポンス

| ヘッダー           | 説明                                                                            |
| ------------------ | ------------------------------------------------------------------------------- |
| `Content-Type`     | JSON本文を持つresponseでは `application/json; charset=utf-8`。304では送らない。 |
| `X-Request-Id`     | サーバーが採用した追跡ID                                                        |
| `Cache-Control`    | エンドポイント別。戦闘POSTは `no-store`。Catalog一覧GETは下記cache規則。        |
| `Content-Encoding` | 圧縮した場合に `gzip` または `br` を設定する。                                  |
| `Vary`             | `Accept-Encoding` と `Origin` を示す。圧縮しなかった応答と304にも付ける。       |
| `ETag`             | Catalog一覧GETの200応答で設定する。                                             |
| `WWW-Authenticate` | アクセスキー認証の `401` でだけ `Bearer` を設定する（下記「認証」）。           |

戦闘には乱数が含まれ、同一リクエストの同一結果を保証しないため、共有キャッシュへ保存させない。

`Cache-Control: no-store`は戦闘シミュレーションPOSTとエラーレスポンスへ適用する。Catalog一覧GETの200応答は不変のrepresentation版をETagとして使い、`Cache-Control: private, max-age=300` を返す。`public` にしないのは、`Authorization` 付きrequestへの応答を共有キャッシュへ保存させないためである（RFC 9111 §3.5は `public` が付くと共有キャッシュでの保存を許す）。browser自身のcacheとETag再検証は `private` でも従来どおり働く。`If-None-Match`が現在のETagと一致する場合は本文なしの304を返す。Catalog更新は新しいapplication deploymentであり、同一revisionの内容を稼働中に変更しない。

ETagは `catalogRevision` と `gearEffects`（R-ENH-04 #3の効果表）のfingerprintと、一覧の射影版（`CATALOG_PROJECTION_VERSION`）から導出する。効果表はCatalog定義ファイルではなくコード定数であり `catalogRevision` に紐づかないため、`catalogRevision` だけを導出元にすると、効果表だけを変更したデプロイでETagが変わらず、クライアントが古い表を304で保持し続ける。射影版も同じ理由で含める——`skills`／`effects` の追加のように、Catalogファイルが同じでもレスポンスに載せる項目を変えたデプロイでは本文が変わるため、射影を変えたら版を上げる。圧縮の有無や方式で本文のbyte列が変わっても同じETagを返すため、弱いETag（`W/"..."`）とする（RFC 9110 §8.8.1）。`If-None-Match` は弱い比較を使うので、`W/` の有無は一致の判定に影響しない。ETagは不透明な文字列であり、導出元を増やしてもクライアント契約（比較して一致するかだけを見る）は変わらない。

## 戦闘シミュレーション用Catalogレスポンス

### JSON構造

```json
{
  "schemaVersion": 1,
  "catalogRevision": "2026-07-12.12",
  "units": [
    {
      "unitDefinitionId": "UNIT_MEIYA_FATED",
      "displayName": "【天命を受けし剣術乙女】御剣冥夜",
      "characterName": "御剣冥夜",
      "attribute": "SHY",
      "unitType": "PHYSICAL",
      "role": "PHYSICAL_ATTACKER",
      "positionAptitudes": ["FRONT"]
    }
  ],
  "memories": [
    {
      "memoryDefinitionId": "MEM_HEART_COLOR",
      "displayName": "心の色"
    }
  ],
  "gearEffects": [
    {
      "stat": "MAXIMUM_HP",
      "application": "RATIO",
      "values": [
        { "tier": "II", "grade": "D", "percentagePoints": 0.75 },
        { "tier": "III", "grade": "S", "percentagePoints": 3.33 }
      ]
    },
    {
      "stat": "CRITICAL_RATE",
      "application": "POINT",
      "values": [
        { "tier": "II", "grade": "D", "percentagePoints": 1.5 },
        { "tier": "III", "grade": "S", "percentagePoints": 7 }
      ]
    }
  ],
  "skills": [
    {
      "skillDefinitionId": "SKL_JUNKA_CHILDHOOD_PS1",
      "displayName": "まじ本気だすぞー！！",
      "skillType": "PS",
      "ownerUnitDefinitionId": "UNIT_JUNKA_CHILDHOOD",
      "slotLabel": "PS1"
    }
  ],
  "effects": [
    {
      "effectActionDefinitionId": "ACT_JUNKA_CHILDHOOD_PS1_ATK_UP_SELF",
      "kind": "APPLY_STAT_MOD",
      "stat": "ATTACK",
      "valueType": "RATIO",
      "constantMagnitude": 0.05
    }
  ]
}
```

### BattleSimulationCatalogResponse

| プロパティ                   | 型                                    | 説明                                                                    |
| ---------------------------- | ------------------------------------- | ----------------------------------------------------------------------- |
| `schemaVersion`              | integer                               | response schema版。初期値1。                                            |
| `catalogRevision`            | string                                | 一覧と戦闘事前検証が使用するCatalog版。                                 |
| `units`                      | `CatalogUnitSummaryResponse[]`        | 全Unit。`unitDefinitionId`昇順。                                        |
| `memories`                   | `CatalogMemorySummaryResponse[]`      | 全Memory。`memoryDefinitionId`昇順。                                    |
| `gearEffects`                | `CatalogGearEffectResponse[]`         | R-ENH-04 #3のギア効果表。7ステータス分。                                |
| `skills`                     | `CatalogSkillSummaryResponse[]`       | 全Skillの表示用要約。`skillDefinitionId`昇順。                          |
| `effects`                    | `CatalogEffectSummaryResponse[]`      | 全EffectActionの表示用要約。`effectActionDefinitionId`昇順。            |
| `combinedExerciseEncounters` | `CombinedExerciseEncounterResponse[]` | 複合戦術演習の固定編成の一覧。`encounterId`昇順。登録がなければ空配列。 |

### CatalogUnitSummaryResponse

| プロパティ          | 型       | 必須 | 説明                                                                                                                            |
| ------------------- | -------- | ---- | ------------------------------------------------------------------------------------------------------------------------------- |
| `unitDefinitionId`  | string   | 必須 | 不透明なUnit定義ID。                                                                                                            |
| `displayName`       | string   | 必須 | Catalog metadataの表示名。                                                                                                      |
| `characterName`     | string   | 必須 | Catalog metadataのキャラクター名。                                                                                              |
| `category`          | string   | 必須 | 編成プールの区分（`PLAYABLE`／`EXERCISE_ENEMY`／`COMBINED_EXERCISE_ENEMY`、R-TEX-11 #1・R-CEX-01 #5）。未知の将来値を許容する。 |
| `exerciseActive`    | boolean  | 任意 | 開催中バッジ用の表示情報（R-TEX-11 #4）。`EXERCISE_ENEMY` のときだけ現れる。                                                    |
| `attribute`         | string   | 必須 | Unit属性。未知の将来値を許容する。                                                                                              |
| `subAttribute`      | string   | 任意 | サブ属性（`R-ATR-03`）。サブ属性を持つUnitのときだけ現れる。未知の将来値を許容する。                                            |
| `unitType`          | string   | 必須 | `PHYSICAL`、`ENERGY`、`AGILE`。未知の将来値を許容する。                                                                         |
| `role`              | string   | 必須 | Unit Role。将来追加を許容する。                                                                                                 |
| `positionAptitudes` | string[] | 必須 | `FRONT`、`BACK`の1件以上。API編成入力の後衛 `REAR`とは名称が異なる。                                                            |
| `affiliations`      | string[] | 任意 | 所属ID（`AFF_*`）。所属を持つUnitのときだけ現れる。                                                                             |
| `acquisition`       | object   | 任意 | 実装日と入手区分（下の「CatalogAcquisition」）。`PLAYABLE` のUnitのときだけ現れる。                                             |

### CombinedExerciseEncounterResponse

複合戦術演習の固定編成（R-CEX-01）。編成に含まれるユニットの名前や属性は `units[]` から解決する。

| プロパティ    | 型       | 説明                                                                                                                                         |
| ------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `encounterId` | string   | 固定編成のID。リクエストの `encounterId` に指定する。                                                                                        |
| `displayName` | string   | 表示名。                                                                                                                                     |
| `active`      | boolean  | 開催中かどうか。表示専用で、受理条件に影響しない（R-CEX-01 #8）。                                                                            |
| `units`       | object[] | `{ unitDefinitionId, position, boss }` を1～5件。`position` は `FormationRequest` のユニットと同じ形。`boss` が `true` の要素はちょうど1件。 |

### CatalogMemorySummaryResponse

| プロパティ           | 型     | 必須 | 説明                                             |
| -------------------- | ------ | ---- | ------------------------------------------------ |
| `memoryDefinitionId` | string | 必須 | 不透明なMemory定義ID。                           |
| `displayName`        | string | 必須 | Catalog metadataの表示名。                       |
| `acquisition`        | object | 任意 | 実装日と入手区分（下の「CatalogAcquisition」）。 |

### CatalogAcquisition

いつ、どう手に入るようになったかを表す。戦闘の計算には使わない。値の決め方は `14_Catalog定義スキーマ.md`「acquisition（実装日と入手区分）」を正本とする。

| プロパティ          | 型      | 必須 | 説明                                                                                                                                                                |
| ------------------- | ------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `releasedOn`        | string  | 必須 | 実装日（`YYYY-MM-DD`）。                                                                                                                                            |
| `kind`              | string  | 必須 | `STANDARD`（恒常）、`LIMITED`（限定）、`DISTRIBUTED`（配布。Unitだけ）。未知の将来値を許容する。                                                                    |
| `paid`              | boolean | 必須 | Memoryだけ。お金を払わないと手に入らないなら `true`。                                                                                                               |
| `requiredAffection` | object  | 任意 | Memoryだけ。手に入れるのに要る親愛度。`unitDefinitionId` か `affiliationId` のどちらか一方と、`level` を持つ。`affiliationId` のときの `level` はチーム全員の合計。 |

### CatalogSkillSummaryResponse

戦闘ログの `skillDefinitionId` を「どのユニットのどの枠のスキルか」へ読み替えるための表示用要約。コスト・発動条件・解決手順は公開しない。

| プロパティ              | 型     | 必須 | 説明                                                                                                                                                                                |
| ----------------------- | ------ | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `skillDefinitionId`     | string | 必須 | 不透明なSkill定義ID。                                                                                                                                                               |
| `displayName`           | string | 必須 | Catalog metadataのスキル名。                                                                                                                                                        |
| `skillType`             | string | 必須 | `AS`、`PS`、`EX`。未知の将来値を許容する。                                                                                                                                          |
| `ownerUnitDefinitionId` | string | 任意 | このスキルを宣言しているUnit定義ID。宣言Unitがちょうど1体のときだけ現れる。                                                                                                         |
| `slotLabel`             | string | 任意 | 宣言Unit内の枠。`activeSkillDefinitionIds`／`passiveSkillDefinitionIds`の並び順（1始まり）で`AS1`・`PS2`等、`extraSkillDefinitionId`は`EX`。`ownerUnitDefinitionId`と同時に現れる。 |

宣言Unitが0体・複数体のスキルは枠を1つに決められないため、`ownerUnitDefinitionId`／`slotLabel`を省略する。

### CatalogEffectSummaryResponse

戦闘ログの `effectActionDefinitionId` を「何をどれだけ変える効果か」へ読み替えるための表示用要約。分類項目はそのkindが宣言するものだけが現れ、いずれも未知の将来値を許容する。

| プロパティ                 | 型     | 必須 | 説明                                                                                                                                                                                                                              |
| -------------------------- | ------ | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `effectActionDefinitionId` | string | 必須 | 不透明なEffectAction定義ID。                                                                                                                                                                                                      |
| `kind`                     | string | 必須 | EffectActionの種別（`APPLY_STAT_MOD`等）。                                                                                                                                                                                        |
| `stat`                     | string | 任意 | `APPLY_STAT_MOD`の対象ステータス。                                                                                                                                                                                                |
| `valueType`                | string | 任意 | `APPLY_STAT_MOD`の`RATIO`（割合）／`FIXED`（固定値）。                                                                                                                                                                            |
| `direction`                | string | 任意 | `APPLY_DAMAGE_MOD`の`OUTGOING`（与ダメージ）／`INCOMING`（被ダメージ）。                                                                                                                                                          |
| `damageType`               | string | 任意 | `APPLY_DAMAGE_MOD`の対象ダメージ種別。全種別に効く補正では現れない。                                                                                                                                                              |
| `status`                   | string | 任意 | `APPLY_STATUS`の状態種別。                                                                                                                                                                                                        |
| `resource`                 | string | 任意 | `MODIFY_RESOURCE_CAPACITY`の対象リソース（`AP`／`PP`／`EX_GAUGE`／`HP`）。                                                                                                                                                        |
| `operation`                | string | 任意 | `MODIFY_RESOURCE_CAPACITY`の`ADD`（加算）／`SET`（指定値で基準を置き換える。R-ACTN-03）。                                                                                                                                         |
| `constantMagnitude`        | number | 任意 | `APPLY_STAT_MOD`／`APPLY_DAMAGE_MOD`の`formula`、`APPLY_SKILL_POWER_MOD`の`rateDelta`、`APPLY_SKILL_POWER_BONUS`の`powerDelta`、`APPLY_SHIELD_DAMAGE_MOD`の`formula`が`CONSTANT`のときの値。`EffectApplied.magnitude`と同じ尺度。 |

`formula`が`CONSTANT`以外の効果は付与ごとに量が変わるため `constantMagnitude` を持たない。付与された量は戦闘ログの `EffectApplied.magnitude` が持つ。

`resource`・`operation`は後方互換な追加であり、追加前のレスポンスは`MODIFY_RESOURCE_CAPACITY`に分類項目を持たない。Catalog定義を変えずに本文が変わるため、追加するデプロイで一覧の射影版（`CATALOG_PROJECTION_VERSION`。上記の戦闘シミュレーション用Catalog取得のレスポンスのETagの導出元）を上げ、追加前のETagを持つクライアントへ304ではなく新しい項目を持つ200を返す。UIは行動トレースのユニットの詳細で、最大HPを`SET`で固定する効果が採用中かを判定するために読む（[01_UI要求・画面設計.md](../ui-design/01_UI要求・画面設計.md) §8.10）。

### CatalogGearEffectResponse

| プロパティ    | 型                                 | 必須 | 説明                                                                     |
| ------------- | ---------------------------------- | ---- | ------------------------------------------------------------------------ |
| `stat`        | string                             | 必須 | 対象ステータス（R-ENH-01の7種）。未知の将来値を許容する。                |
| `application` | string                             | 必須 | `RATIO`（基本値への割合補正）、`POINT`（値そのものへの加算）。R-ENH-06。 |
| `values`      | `CatalogGearEffectValueResponse[]` | 必須 | 種別×ランクの全組み合わせ。                                              |

### CatalogGearEffectValueResponse

| プロパティ         | 型     | 必須 | 説明                                                                  |
| ------------------ | ------ | ---- | --------------------------------------------------------------------- |
| `tier`             | string | 必須 | ギアの種別（`II`／`III`）。未知の将来値を許容する。                   |
| `grade`            | string | 必須 | ギアのランク（`D`〜`S`）。未知の将来値を許容する。                    |
| `percentagePoints` | number | 必須 | R-ENH-04 #3の表の値。パーセントポイント表記のまま返し、`/100`しない。 |

効果表を公開するのは、クライアントが選択肢の上昇値を表示するために表を持たなくて済むようにするためである。クライアントは値を再計算せず、`application`で表記（割合か加算か）だけを切り替える。

### 情報公開境界

一覧APIは次を公開しない。

- Skill、EffectAction、Formula、Condition、triggeredEffectsの完全定義（Skill・EffectActionは `CatalogSkillSummaryResponse`／`CatalogEffectSummaryResponse` の表示用要約だけを公開する）
- Catalogファイルパス、hash、manifest全文
- 画像URL。初期版はUIの任意アセットmapで解決する。

## リクエスト

### JSON構造

```json
{
  "allyFormation": {
    "units": [
      {
        "unitDefinitionId": "unit-001",
        "position": {
          "column": 0,
          "row": "FRONT"
        },
        "enhancement": {
          "level": 220,
          "gears": [{ "stat": "ATTACK", "tier": "III", "grade": "S" }]
        }
      }
    ],
    "memoryDefinitionIds": ["memory-001"],
    "enhancement": {
      "academyLevels": {
        "unitTypes": { "PHYSICAL": 50 },
        "attributes": { "AGGRESSIVE": 50 }
      }
    }
  },
  "enemyFormation": {
    "units": [
      {
        "unitDefinitionId": "unit-101",
        "position": {
          "column": 1,
          "row": "FRONT"
        }
      }
    ],
    "memoryDefinitionIds": []
  },
  "turnLimit": 10,
  "options": {
    "logLevel": "DETAILED"
  }
}
```

### BattleSimulationRequest

| プロパティ       | 型                  | 必須 | 制約                        |
| ---------------- | ------------------- | ---- | --------------------------- |
| `allyFormation`  | `FormationRequest`  | 必須 | 味方陣営の編成。            |
| `enemyFormation` | `FormationRequest`  | 必須 | 敵陣営の編成。              |
| `turnLimit`      | integer             | 必須 | 1～99。                     |
| `options`        | `SimulationOptions` | 任意 | 省略時は既定値を使用する。  |
| `replay`         | `SimulationReplay`  | 任意 | 大量試行の1試行を再生する。 |

未定義のトップレベルプロパティは拒否する。スペルミスを黙って無視して既定動作へ変えないためである。

### FormationRequest

| プロパティ            | 型                            | 必須 | 制約                    |
| --------------------- | ----------------------------- | ---- | ----------------------- |
| `units`               | `FormationUnitRequest[]`      | 必須 | 1～5件。                |
| `memoryDefinitionIds` | string[]                      | 必須 | 0～6件。                |
| `enhancement`         | `FormationEnhancementRequest` | 任意 | 陣営の強化指定（M11）。 |

同じ `unitDefinitionId` を複数指定できる。それぞれ別の参加枠として扱う。

メモリーIDの重複可否は現仕様で制限されていないため、API境界では拒否しない。同じメモリーを複数装備できるかなどのCatalog定義上の制約が追加された場合は、アプリケーション検証へ追加する。

### FormationEnhancementRequest

陣営の強化指定（R-ENH-01。M11で追加）。指定した陣営の全ユニットが強化計算の対象になり、タイプ装備・モジュールが常時適用される。省略した陣営は従来どおりユニット定義の基本ステータスを使用する。

| プロパティ      | 型                     | 必須 | 制約                                      |
| --------------- | ---------------------- | ---- | ----------------------------------------- |
| `academyLevels` | `AcademyLevelsRequest` | 任意 | 学園レベル。省略時は全系統1（加算なし）。 |

### AcademyLevelsRequest

| プロパティ   | 型     | 必須 | 制約                                                                                                 |
| ------------ | ------ | ---- | ---------------------------------------------------------------------------------------------------- |
| `unitTypes`  | object | 任意 | キーは `PHYSICAL`、`ENERGY`、`AGILE`。値は1以上の整数（上限なし）。省略したキーは1。                 |
| `attributes` | object | 任意 | キーは `AGGRESSIVE`、`SHY`、`CUTE`、`SMART`、`COMICAL`、`CLEVER`。値は1以上の整数。省略したキーは1。 |

### FormationUnitRequest

| プロパティ         | 型                         | 必須 | 制約                        |
| ------------------ | -------------------------- | ---- | --------------------------- |
| `unitDefinitionId` | string                     | 必須 | 空でない不透明な定義ID。    |
| `position`         | `FormationPositionRequest` | 必須 | 陣営内の配置。              |
| `enhancement`      | `UnitEnhancementRequest`   | 任意 | ユニットの強化指定（M11）。 |

定義IDはクライアントが解析しない不透明な文字列として扱う。大文字小文字を区別し、前後の空白を自動除去しない。

`enhancement` は所属する `FormationRequest` に `enhancement` があるときだけ指定できる。陣営の指定なしにユニットの `enhancement` を指定した場合は、アプリケーション検証の `422` として拒否する（黙って無視して既定動作へ変えない）。

### UnitEnhancementRequest

| プロパティ | 型                      | 必須 | 制約                                                                                                                             |
| ---------- | ----------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------- |
| `level`    | integer                 | 任意 | 1以上（上限なし）。省略時は200。`levelGrowth` を持たないユニットへの200以外の指定はアプリケーション検証の `422` として拒否。     |
| `rank`     | integer                 | 任意 | 0以上5以下の整数。省略時は5（`LR+5`）。`rankGrowth` を持たないユニットへの5以外の指定はアプリケーション検証の `422` として拒否。 |
| `gears`    | `GearRequest[]`         | 任意 | 0～9件、かつ同一の対象ステータスは3件まで（R-ENH-04 #1/#6）。省略時は0件。                                                       |
| `module`   | `ModuleOverrideRequest` | 任意 | モジュールの固定加算・割合補正をHP・攻撃力・防御力ごとに上書き（R-ENH-08）。省略時はR-ENH-03の既定値。                           |

### GearRequest

| プロパティ | 型     | 必須 | 制約                                                                                                            |
| ---------- | ------ | ---- | --------------------------------------------------------------------------------------------------------------- |
| `stat`     | string | 必須 | `MAXIMUM_HP`、`ATTACK`、`DEFENSE`、`ACTION_SPEED`、`CRITICAL_RATE`、`CRITICAL_DAMAGE_BONUS`、`AFFINITY_BONUS`。 |
| `tier`     | string | 必須 | `II` または `III`。                                                                                             |
| `grade`    | string | 必須 | `D`、`C`、`B`、`A`、`S`。                                                                                       |

同じ `stat` のギアを複数指定できる。補正割合は効果表（R-ENH-04）に従い単純加算する。ただし同じ `stat` は**3件まで**とし（R-ENH-04 #6）、4件目以降は `422 INVALID_COMMAND` として拒否する。JSON Schemaは「配列要素の特定プロパティごとの出現回数上限」を表せないため公開スキーマでは `description` に示し、判定はアプリケーション検証が行う（候補数上限と同じ扱い）。違反の `path` は超過したステータスを名指す（例: `/allyFormation/units/0/enhancement/gears/ATTACK`）— `gears` だけではどれを外せばよいか判らないためで、送信本文の実体を指すpathではない（`/options/logLevel` と同じ合成path）。

### ModuleOverrideRequest

R-ENH-08: モジュールの固定加算・割合補正をユニット単位で上書きする。全項目任意で、指定しないステータスはR-ENH-03の既定値のまま使う。

| プロパティ | 型                          | 必須 | 制約                           |
| ---------- | --------------------------- | ---- | ------------------------------ |
| `hp`       | `ModuleStatOverrideRequest` | 任意 | HPのモジュール補正上書き。     |
| `attack`   | `ModuleStatOverrideRequest` | 任意 | 攻撃力のモジュール補正上書き。 |
| `defense`  | `ModuleStatOverrideRequest` | 任意 | 防御力のモジュール補正上書き。 |

### ModuleStatOverrideRequest

| プロパティ | 型     | 必須 | 制約                                                                                            |
| ---------- | ------ | ---- | ----------------------------------------------------------------------------------------------- |
| `fixed`    | number | 任意 | 固定加算の上書き値。有限の実数（符号・上限下限なし）。省略時はR-ENH-03の既定値。                |
| `ratio`    | number | 任意 | 割合補正の上書き値（内部表現の小数、R-NUM-01）。有限の実数（符号・上限下限なし）。省略時は0.1。 |

### FormationPositionRequest

| プロパティ | 型      | 必須 | 制約                                                    |
| ---------- | ------- | ---- | ------------------------------------------------------- |
| `column`   | integer | 必須 | 俯瞰時の絶対左から `0`、`1`、`2`。                      |
| `row`      | string  | 必須 | `FRONT` または `REAR`。各陣営から敵へ近い側が `FRONT`。 |

同じ陣営内で同じ `column` と `row` を二つの参加枠へ指定できない。敵味方は別編成なので、両陣営が同じ値を使用できる。

ドメインの共通座標への変換は次のとおり。

| 陣営 | row     | y   |
| ---- | ------- | --- |
| 敵   | `REAR`  | 0   |
| 敵   | `FRONT` | 1   |
| 味方 | `FRONT` | 2   |
| 味方 | `REAR`  | 3   |

`x` は両陣営とも `column` と同じ値とする。

### SimulationOptions

| プロパティ | 型     | 必須 | 既定値    | 制約                    |
| ---------- | ------ | ---- | --------- | ----------------------- |
| `logLevel` | string | 任意 | `SUMMARY` | `SUMMARY`、`DETAILED`。 |

既定を `SUMMARY` とするのは、既定の用途が編成比較であり、`DETAILED` を既定にすると指定しないクライアントが毎回数MBのレスポンスを受け取るためである。`DETAILED` は内部判定情報を多く含み、レスポンスも大きくなる。将来、公開環境で `DETAILED` の利用を制限する場合は、認可規則とエラーコードをAPI契約へ明示し、黙って `SUMMARY` へ落とさない。

`DIAGNOSTIC` は廃止した（「公開レベル」参照）。指定は `422 INVALID_COMMAND` で拒否し、黙って `DETAILED` として扱わない。

### SimulationReplay

`BattleSimulationRequest`・`TacticalExerciseRequest`・`TotalWarRequest`・`CombinedExerciseRequest` に共通の任意項目 `replay`。挙動は「保存済みの試行を詳細ログ付きで再生する」を参照。指定する場合は全項目が必須で、未定義のプロパティ・必須項目の欠落・型不正は `400 MALFORMED_REQUEST` になる。

| プロパティ                      | 型        | 必須 | 制約                                                                                            |
| ------------------------------- | --------- | ---- | ----------------------------------------------------------------------------------------------- |
| `seed`                          | `string`  | 必須 | 評価リクエストの `seed`。空白のみは `422 INVALID_COMMAND`（`/replay/seed`）。                   |
| `runIndex`                      | `integer` | 必須 | 再生する試行番号。0～4294967295。範囲外は `422 INVALID_COMMAND`（`/replay/runIndex`）。         |
| `expectedCatalogRevision`       | `string`  | 必須 | 評価応答の `catalogRevision`。不一致は `422`（`/replay/expectedCatalogRevision`）。             |
| `expectedEngineRevision`        | `string`  | 必須 | 評価応答の `engineRevision`。不一致は `422`（`/replay/expectedEngineRevision`）。               |
| `expectedSeedDerivationVersion` | `string`  | 必須 | 評価応答の `seedDerivationVersion`。不一致は `422`（`/replay/expectedSeedDerivationVersion`）。 |

大量試行APIと違い、識別情報の照合は任意ではない。省略を許すと、別の実装・Catalog・乱数導出で得た結果を保存済みの試行の再生として返してしまうためである。

### TacticalExerciseRequest

`POST /api/v1/tactical-exercises` のリクエスト本文。

| プロパティ       | 型                  | 必須 | 制約                                                    |
| ---------------- | ------------------- | ---- | ------------------------------------------------------- |
| `allyFormation`  | `FormationRequest`  | 必須 | 味方陣営の編成。`BattleSimulationRequest` と同じ制約。  |
| `enemyFormation` | `FormationRequest`  | 必須 | `units` はちょうど1件、`memoryDefinitionIds` は空配列。 |
| `options`        | `SimulationOptions` | 任意 | 省略時は既定値を使用する。                              |
| `replay`         | `SimulationReplay`  | 任意 | 大量試行の1試行を再生する。                             |

`turnLimit` は持たない。未定義のトップレベルプロパティ（`turnLimit` を含む）は拒否する。敵編成のユニット数・メモリー数の違反は、他の値域違反と同様にアプリケーション検証の `422` として返す。

編成プール（R-TEX-11: 味方は `PLAYABLE` のみ、敵は `EXERCISE_ENEMY` のみ）の違反も参照解決後のアプリケーション検証で `422`（`INVALID_COMMAND`）として返し、violation へ `ruleId: "R-TEX-11"` を載せる。通常戦闘 `POST /api/v1/battle-simulations` では両陣営とも `PLAYABLE` のみを受理する（同じ `ruleId` の `422`）。`exerciseActive` は受理条件に影響しない。

### TacticalExerciseEvaluationRequest

`POST /api/v1/tactical-exercise-evaluations` のリクエスト本文。トップレベルは `BattleEvaluationRequest` と同じで、`cases` が `TacticalExerciseEvaluationCaseRequest[]`（上限は `TACTICAL_EXERCISE_EVALUATION_MAX_CASES`／`TACTICAL_EXERCISE_EVALUATION_MAX_TOTAL_RUNS`）になる。

### TacticalExerciseEvaluationCaseRequest

| プロパティ       | 型                 | 必須 | 制約                                                                                     |
| ---------------- | ------------------ | ---- | ---------------------------------------------------------------------------------------- |
| `caseId`         | `string`           | 必須 | `BattleEvaluationCaseRequest` と同じ。                                                   |
| `allyFormation`  | `FormationRequest` | 必須 | `TacticalExerciseRequest` の `allyFormation` と同じ制約。                                |
| `enemyFormation` | `FormationRequest` | 必須 | `units` はちょうど1件、`memoryDefinitionIds` は空配列（R-TEX-01 #3）。ケースごとに指定。 |
| `runIndices`     | `integer[]`        | 必須 | `BattleEvaluationCaseRequest` と同じ。                                                   |

`turnLimit`・`options`（`logLevel`）は持たず、指定は構造違反（`400`）になる。

ケース数・総試行数の上限は設定（`TACTICAL_EXERCISE_EVALUATION_*` 環境変数）で変わるため、JSON Schemaでは範囲を固定せずアプリケーション検証の `422`（`INVALID_COMMAND`）として返す。形・値・参照は全ケースについて実行前に検証し、1ケースでも違反があれば1試行も実行しない。違反は `cases[i].allyFormation...`／`cases[i].enemyFormation...` としてケースindexを含むパスで返す。

### BattleEvaluationRequest

`POST /api/v1/battle-evaluations` のリクエスト本文。

| プロパティ                | 型                              | 必須 | 制約                                                                                                                     |
| ------------------------- | ------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------ |
| `seed`                    | `string`                        | 必須 | 空白のみは拒否する。サーバーは生成しない。                                                                               |
| `cases`                   | `BattleEvaluationCaseRequest[]` | 必須 | 1件以上 `BATTLE_EVALUATION_MAX_CASES` 件以下。`runIndices` の件数の合計が `BATTLE_EVALUATION_MAX_TOTAL_RUNS` 以下。      |
| `expectedCatalogRevision` | `string`                        | 任意 | 指定時、サーバーの `catalogRevision` と一致しなければ実行前に `422 INVALID_COMMAND`（パス `/expectedCatalogRevision`）。 |
| `expectedEngineRevision`  | `string`                        | 任意 | 同上（パス `/expectedEngineRevision`）。                                                                                 |

### BattleEvaluationCaseRequest

| プロパティ       | 型                 | 必須 | 制約                                                                            |
| ---------------- | ------------------ | ---- | ------------------------------------------------------------------------------- |
| `caseId`         | `string`           | 必須 | 空白のみ不可、要求内で一意。                                                    |
| `allyFormation`  | `FormationRequest` | 必須 | `BattleSimulationRequest` と同じ制約。配置・育成・メモリー順は並べ替えない。    |
| `enemyFormation` | `FormationRequest` | 必須 | 同上。                                                                          |
| `turnLimit`      | `integer`          | 必須 | 1～99。                                                                         |
| `runIndices`     | `integer[]`        | 必須 | 1件以上、重複なし、0～4294967295。`[0, 1, 42]` のような不連続な番号も受理する。 |

`options`（`logLevel`）は持たない。

### TotalWarEvaluationRequest

`POST /api/v1/total-war-evaluations` のリクエスト本文。トップレベルは `BattleEvaluationRequest` と同じで、`cases` が `TotalWarEvaluationCaseRequest[]`（上限は `TOTAL_WAR_EVALUATION_MAX_CASES`／`TOTAL_WAR_EVALUATION_MAX_TOTAL_RUNS`）になる。

### TotalWarEvaluationCaseRequest

| プロパティ        | 型                   | 必須 | 制約                                                                  |
| ----------------- | -------------------- | ---- | --------------------------------------------------------------------- |
| `caseId`          | `string`             | 必須 | `BattleEvaluationCaseRequest` と同じ。                                |
| `allyFormations`  | `FormationRequest[]` | 必須 | `TotalWarRequest` と同じ制約（1～3編成、出撃順、1編成内の重複不可）。 |
| `enemyFormations` | `FormationRequest[]` | 必須 | 同上。                                                                |
| `runIndices`      | `integer[]`          | 必須 | `BattleEvaluationCaseRequest` と同じ。                                |

`turnLimit` は持たず、指定は構造違反（`400`）になる。

件数・値域・一意性の違反は他のエンドポイントと同じくアプリケーション検証の `422 INVALID_COMMAND` として返し、形・値・参照を全ケースについて事前検証する。1ケースでも不正なら1試行も実行しない。違反のパスは `/cases/1/enemyFormations/0/units/2/unitDefinitionId` のようにケース・陣営・編成・枠を含む。

### TotalWarRequest

`POST /api/v1/total-war-simulations` のリクエスト本文。

| プロパティ        | 型                   | 必須 | 制約                                                                                               |
| ----------------- | -------------------- | ---- | -------------------------------------------------------------------------------------------------- |
| `allyFormations`  | `FormationRequest[]` | 必須 | 味方陣営の編成を出撃順に1～3件。各要素は `BattleSimulationRequest` の `allyFormation` と同じ制約。 |
| `enemyFormations` | `FormationRequest[]` | 必須 | 敵陣営の編成を出撃順に1～3件。制約は `allyFormations` と同じ。                                     |
| `options`         | `SimulationOptions`  | 任意 | 省略時は既定値を使用する。                                                                         |
| `replay`          | `SimulationReplay`   | 任意 | 大量試行の1試行を再生する。                                                                        |

`turnLimit` は持たない。未定義のトップレベルプロパティ（`turnLimit` を含む）は拒否する。次はアプリケーション検証の `422`（`INVALID_COMMAND`）として返し、violationのパスに編成の添字を含める（例: `/allyFormations/1/units/3/unitDefinitionId`）。

- 編成数が1～3件でない
- 1つの編成に同じ `unitDefinitionId` が2回以上現れる（R-TWR-01 #3）
- 1つの編成に同じメモリーIDが2回以上現れる（R-TWR-01 #4）

別の編成に同じ `unitDefinitionId`・同じメモリーIDを指定することは許可する。再登場ユニットの基礎値補正（R-TWR-02）はサーバーが自動で適用し、リクエストでは指定しない。編成プール（R-TEX-11 #3）の違反は通常戦闘と同じく `ruleId: "R-TEX-11"` 付きの `422` とする。

### CombinedExerciseRequest

`POST /api/v1/combined-exercise-simulations` のリクエスト本文。

| プロパティ       | 型                   | 必須 | 制約                                                                                           |
| ---------------- | -------------------- | ---- | ---------------------------------------------------------------------------------------------- |
| `allyFormations` | `FormationRequest[]` | 必須 | 味方の編成を出撃順に1～3件。各要素は `BattleSimulationRequest` の `allyFormation` と同じ制約。 |
| `encounterId`    | `string`             | 必須 | Catalogに登録した固定編成のID。                                                                |
| `options`        | `SimulationOptions`  | 任意 | 省略時は既定値を使用する。                                                                     |
| `replay`         | `SimulationReplay`   | 任意 | 大量試行の1試行を再生する。                                                                    |

`turnLimit` と `enemyFormation`（`enemyFormations`）は持たない。未定義のトップレベルプロパティは拒否する。次は `422` として返す。

- 編成数が1～3件でない（`INVALID_COMMAND`、`/allyFormations`）
- 1つの編成に同じ `unitDefinitionId` または同じメモリーIDが2回以上現れる（`INVALID_COMMAND`、R-CEX-01 #3）
- 味方に `PLAYABLE` 以外のユニットを指定した（`INVALID_COMMAND`、R-CEX-01 #5）
- 固定編成が存在しない（`DEFINITION_NOT_FOUND`、`/encounterId`）

別の編成に同じユニット・メモリーを指定することは許可する。再登場の補正（R-CEX-02）はサーバーが自動で適用する。

### CombinedExerciseEvaluationRequest

`POST /api/v1/combined-exercise-evaluations` のリクエスト本文。トップレベルは `BattleEvaluationRequest` と同じで、`cases` の要素は次の項目を持つ。上限は `COMBINED_EXERCISE_EVALUATION_MAX_CASES`／`COMBINED_EXERCISE_EVALUATION_MAX_TOTAL_RUNS` とする。

| プロパティ       | 型                   | 必須 | 制約                                   |
| ---------------- | -------------------- | ---- | -------------------------------------- |
| `caseId`         | `string`             | 必須 | `BattleEvaluationCaseRequest` と同じ。 |
| `allyFormations` | `FormationRequest[]` | 必須 | `CombinedExerciseRequest` と同じ。     |
| `encounterId`    | `string`             | 必須 | 同上。                                 |
| `runIndices`     | `integer[]`          | 必須 | `BattleEvaluationCaseRequest` と同じ。 |

### FormationStatPreviewRequest

`POST /api/v1/formation-stat-previews` のリクエスト本文。編成部分は `BattleSimulationRequest` と同形にし、同じ `FormationRequest`（強化指定を含む）をそのまま送れるようにする。

| プロパティ       | 型                 | 必須 | 制約                                                                                                                  |
| ---------------- | ------------------ | ---- | --------------------------------------------------------------------------------------------------------------------- |
| `allyFormation`  | `FormationRequest` | 必須 | 味方陣営の編成。`units` は0～5件。                                                                                    |
| `enemyFormation` | `FormationRequest` | 必須 | 敵陣営の編成。`units` は0～5件。                                                                                      |
| `mode`           | string             | 任意 | `NORMAL`／`TACTICAL_EXERCISE`。省略時 `NORMAL`。R-TEX-11 #5の編成プール検証にだけ使い、ステータス計算へは影響しない。 |

`turnLimit` と `options` は持たない。戦闘を実行せず、ターン上限もログ公開レベルも結果に影響しないためである。未定義のトップレベルプロパティ（`turnLimit`・`options` を含む）は拒否する。

配置重複・値域・強化指定の検証、および定義IDの参照検証と `levelGrowth` 事前検証（`R-ENH-05` #5）・`rankGrowth` 事前検証（`R-ENH-07` #5）は戦闘シミュレーションと同じ経路を再利用し、同じ `422` の `code`・`path` を返す。

人数の**下限だけ**が戦闘シミュレーション（`R-FRM-01` の1～5体）と異なり、0体の陣営を受け付ける。開始時ステータスは陣営ごとに独立して決まり（編成ボーナスも配置適性も自陣営の情報だけで求まる）、編成画面は片側ずつ埋めていくため、両陣営が揃うまで拒否するとプレビューを見たい場面のほとんどで返せなくなる。上限5体・配置重複・メモリー0～6件は戦闘と同じである。

### null・省略・空配列

- 必須プロパティへ `null` を指定できない。
- 任意プロパティは省略できるが、`null` は指定できない。
- メモリーを指定しない場合は `memoryDefinitionIds: []` とする。
- `options` を省略した場合だけ全オプションの既定値を使用する。
- 数値を文字列として送信できない。
- `NaN`、`Infinity`、小数の `turnLimit` や `column` は受理しない。

## Inbound Adapterでの変換

Inbound Adapterは外部DTOを次のようにCommandへ変換する。

| API DTO                 | Application Command         |
| ----------------------- | --------------------------- |
| `allyFormation.units`   | `allyFormation.slots`       |
| `enemyFormation.units`  | `enemyFormation.slots`      |
| `unitDefinitionId`      | `UnitDefinitionId`          |
| `{ column, row }`       | `FormationPositionInput`    |
| `memoryDefinitionIds`   | `MemoryDefinitionId[]`      |
| `*.enhancement`（陣営） | `FormationEnhancementInput` |
| `units[].enhancement`   | `UnitEnhancementInput`      |
| `turnLimit`             | `turnLimit`                 |
| `options.logLevel`      | `logLevel`                  |

DTOの構造検証に成功しても、IDの存在、配置重複、未対応ルールなどはアプリケーション層で検証する。Inbound AdapterはCatalogを直接参照しない。

`FormationStatPreviewRequest` も同じ表に従って `PreviewFormationStatsCommand` の `allyFormation`／`enemyFormation` へ変換する（`turnLimit`・`options` の行だけ対象外）。`mode` は指定があるときだけそのまま通す。

## 成功レスポンス

### JSON構造

```json
{
  "schemaVersion": 1,
  "battleId": "battle-01J...",
  "catalogRevision": "2026-06-28.1",
  "result": {
    "outcome": "ALLY_WIN",
    "completionReason": "ENEMY_DEFEATED",
    "completedTurn": 3
  },
  "initialState": {},
  "finalState": {},
  "unitSummaries": [],
  "events": [],
  "stateTransitions": []
}
```

### BattleSimulationResponse

| プロパティ         | 型                            | 説明                                                   |
| ------------------ | ----------------------------- | ------------------------------------------------------ |
| `schemaVersion`    | integer                       | レスポンス本文スキーマのバージョン。初期値は1。        |
| `battleId`         | string                        | 今回の実行を識別するID。結果取得用リソースIDではない。 |
| `catalogRevision`  | string                        | 今回使用したCatalogスナップショットの版。              |
| `result`           | `BattleResultResponse`        | 確定した勝敗。                                         |
| `initialState`     | `BattleStateResponse`         | `READY` 時点の状態。`stateVersion` は0。               |
| `finalState`       | `BattleStateResponse`         | `COMPLETED` 時点の状態。`SUMMARY` では省略する。       |
| `unitSummaries`    | `UnitBattleSummaryResponse[]` | ユニット別の戦闘集計。公開レベルに依存しない。         |
| `events`           | `BattleLogEventResponse[]`    | 公開レベルのイベント。`SUMMARY` では空配列。           |
| `stateTransitions` | `StateTransitionResponse[]`   | 全状態変更。`SUMMARY` では空配列。                     |

### BattleResultResponse

| プロパティ         | 型      | 値                                                                               |
| ------------------ | ------- | -------------------------------------------------------------------------------- |
| `outcome`          | string  | `ALLY_WIN` または `ALLY_LOSE`。                                                  |
| `completionReason` | string  | `ENEMY_DEFEATED`、`ALLY_DEFEATED`、`SIMULTANEOUS_DEFEAT`、`TURN_LIMIT_REACHED`。 |
| `completedTurn`    | integer | 戦闘が終了したターン。1～規定ターン数。                                          |

`SIMULTANEOUS_DEFEAT` の `outcome` は仕様に従い `ALLY_WIN` とする。

### TacticalExerciseResponse

`POST /api/v1/tactical-exercises` の成功レスポンス。`BattleSimulationResponse` と同じ構造を再利用し、`result` だけを演習結果へ差し替える。

| プロパティ         | 型                            | 説明                                             |
| ------------------ | ----------------------------- | ------------------------------------------------ |
| `schemaVersion`    | integer                       | レスポンス本文スキーマのバージョン。初期値は1。  |
| `battleId`         | string                        | 今回の実行を識別するID。                         |
| `catalogRevision`  | string                        | 今回使用したCatalogスナップショットの版。        |
| `result`           | `ExerciseResultResponse`      | 確定した演習結果。                               |
| `initialState`     | `BattleStateResponse`         | `READY` 時点の状態。                             |
| `finalState`       | `BattleStateResponse`         | `COMPLETED` 時点の状態。`SUMMARY` では省略する。 |
| `unitSummaries`    | `UnitBattleSummaryResponse[]` | ユニット別の戦闘集計。公開レベルに依存しない。   |
| `events`           | `BattleLogEventResponse[]`    | 公開レベルのイベント。`SUMMARY` では空配列。     |
| `stateTransitions` | `StateTransitionResponse[]`   | 全状態変更。`SUMMARY` では空配列。               |

### UnitBattleSummaryResponse

ユニット別の戦闘集計。両エンドポイントが同じ形で返す。配列順は `BattleStateResponse.units` と同じ（味方陣営を先に、各陣営は配置順）で、参加ユニット全件を必ず含む。

| プロパティ        | 型      | 説明                                                                                                                                               |
| ----------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `battleUnitId`    | string  | 対象の戦闘ユニット。                                                                                                                               |
| `side`            | string  | `ALLY` または `ENEMY`。                                                                                                                            |
| `damageDealt`     | integer | このユニットが与えたダメージのうち、HPへ向かった量の合計。0以上。                                                                                  |
| `damageTaken`     | integer | このユニットが受けたダメージのうち、HPへ向かった量の合計。0以上。                                                                                  |
| `healingDone`     | integer | このユニットが行った実HP増加量の合計。0以上。                                                                                                      |
| `finalHp`         | number  | `finalState` 時点の現在HP。`BattleUnitStateResponse.hp.current` と同値。                                                                           |
| `maximumHp`       | number  | `finalState` 時点の最大HP。`BattleUnitStateResponse.hp.maximum` と同値。                                                                           |
| `combatStatus`    | string  | `finalState` 時点の `ACTIVE` / `DEFEATED` / `WITHDRAWN`（複合戦術演習だけ）。                                                                      |
| `formationNumber` | integer | 総力戦と複合戦術演習のみ。所属する編成の番号（1～3。複合戦術演習の敵は常に1）。他のエンドポイントでは省略する。                                    |
| `deployed`        | boolean | 総力戦のみ。一度でも出撃したか。`false` のユニットは集計値がすべて0で、`finalHp`・`maximumHp` は開始時の値とする。他のエンドポイントでは省略する。 |

#### 集計セマンティクス

集計元は**公開レベルによる間引き前の全イベント**である。`logLevel` を下げても `unitSummaries` の値は変わらない — 大量実行時の用途（勝敗とユニット別集計だけを見る）が `SUMMARY` で成立しなければ、レベルを下げる意味がないためである。

`damageDealt` / `damageTaken` は次の2イベントの `hitPointDamage + discardedDamage` を合算する。

| イベント                  | 与ダメージの帰属先                    | 被ダメージの帰属先 |
| ------------------------- | ------------------------------------- | ------------------ |
| `DamageApplied`           | イベントエンベロープの `sourceUnitId` | `targetUnitId`     |
| `ContinuousDamageApplied` | イベントエンベロープの `sourceUnitId` | `targetUnitId`     |

- 計上するのは**HPへ向かった量**である。実際に減ったHP量（`hitPointDamage`）に加えて、HPクランプで消えた超過分（`discardedDamage`。撃破ヒットのオーバーキル、演習でブレイクを保留中（HP0）の敵へ命中したヒットの全量（R-TEX-06 #4）、致死ダメージ耐え（R-INT-01 #5）で適用されなかった分）を含める。いずれも防がれた量ではなく、対象のHPが尽きた・止められただけだからである。
- シールド吸収（`typedShieldAbsorbed` / `untypedShieldAbsorbed`）・サブユニット吸収（`subUnitAbsorbed`）は含めない。HPへ向かう前に別の耐久値が引き受けた量である。したがって `calculatedDamage` そのものでもない — 本書「DamageApplied payload」の保存則より、計上量は `calculatedDamage` から吸収3項を引いた残りに等しい。
- この量は戦術演習のスコア**加算**量（R-TEX-02 #2）とまったく同じ定義である。演習で成立する等式は、被ダメージ側の次の1本だけである。

  ```text
  敵の damageTaken = Σ ExerciseScoreAccumulated.amount = totalScore + Σ ExerciseScoreDeducted.amount
  ```

  - 左辺を**敵の `damageTaken`** にするのは、`damageTaken` が `targetUnitId` へ帰属するためである。R-TEX-02 #3は混乱・反射・リンク・継続ダメージなど**敵の自傷**もスコアへ加算するが、それらの `damageDealt` は `sourceUnitId`（＝敵自身）へ帰属し、`sourceUnitId` を持たないMemory由来の `ContinuousDamageApplied` はどのユニットの `damageDealt` へも帰属しない。したがって**味方の `damageDealt` の総和は、敵の自傷がある演習ではスコアの加算総量に届かない**（全ユニットを合算すると今度は味方が受けたダメージが混ざる）。味方の `damageDealt` の総和が加算総量と一致するのは、敵の自傷が一切起きない演習に限られる。
  - 右辺の減算側に敵の回復量そのものではなく `ExerciseScoreDeducted` の減算量を置くのは、R-TEX-02 #6の下限クランプで「実際に減った量」が回復量を下回ることがあるためである（累計10のときに敵HPが30増えれば、減算量は10で総スコアは0になる）。

- 反射ダメージ（`isReflectedDamage`）・リンクダメージ（`isLinkedDamage`）は `DamageApplied` として流れるため追加の規則を持たない。エンベロープの `sourceUnitId` が指すユニット（反射側・リンク発生側）の与ダメージへ計上される。
- `sourceUnitId` を持たない `ContinuousDamageApplied`（R-MEM-04 のMemory由来付与。`sourceSide` だけを持つ）は、被ダメージにだけ計上し与ダメージへは帰属させない。陣営から特定のユニットを推測して埋めることはしない。

`healingDone` は次の2イベントの `appliedAmount`（最大HPを超えない範囲で実際に増加したHP量）を合算し、いずれも**回復者**へ計上する。

| イベント             | 回復者                                | 実HP増加量      |
| -------------------- | ------------------------------------- | --------------- |
| `HealApplied`        | `details.sourceUnitId`                | `appliedAmount` |
| `HealingTransferred` | イベントエンベロープの `sourceUnitId` | `appliedAmount` |

- 要求量（`healAmount`）でも破棄分を含む `formulaResult` でもなく、実HP増加量を使う。
- `HealApplied.appliedAmount` は回復リンク（R-HEAL-04）の転送分を含まないため、`HealingTransferred.appliedAmount` を加えないと回復者の実回復量を過小に集計する。転送分の回復者は `HealingTransferred` のエンベロープ `sourceUnitId`（元の `HealApplied` と同じ回復者）であり、`details.fromUnitId`（リンク保持者）を回復者と読み替える推測はしない。

`unitSummaries` に現れないユニットIDを指すイベント（Rosterに存在しない `sourceUnitId` / `targetUnitId`）は、どの行へも計上しない。

### ExerciseResultResponse

| プロパティ         | 型                        | 値                                                                                                                            |
| ------------------ | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `completionReason` | string                    | `TURN_LIMIT_REACHED` または `ALLY_DEFEATED`。                                                                                 |
| `completedTurn`    | integer                   | 演習が終了したターン。1～5。                                                                                                  |
| `totalScore`       | integer                   | 総スコア（R-TEX-02）。HPへ向かったダメージの累計から、ブレイク復活以外で敵HPが増えた量を減算した値。下限クランプにより0以上。 |
| `breakCount`       | integer                   | ブレイク回数。0以上。                                                                                                         |
| `breaks`           | `ExerciseBreakResponse[]` | ブレイク履歴。発生順。`breakCount` と件数が一致する。                                                                         |

### ExerciseBreakResponse

| プロパティ               | 型      | 値                                                                                                                         |
| ------------------------ | ------- | -------------------------------------------------------------------------------------------------------------------------- |
| `breakNumber`            | integer | 1から始まるブレイク番号。                                                                                                  |
| `turnNumber`             | integer | ブレイクが発生したターン。                                                                                                 |
| `cumulativeScoreAtBreak` | integer | ブレイク時点の累計スコア。                                                                                                 |
| `sourceUnitDefinitionId` | string  | ブレイクを起こしたユニットの定義ID（`R-TEX-03` #2 の発生源）。発生源ユニットを持たないブレイクでは省略する（`R-MEM-04`）。 |

勝敗（`outcome`）は含めない。`sourceUnitDefinitionId` が省略されるのは、メモリー由来の継続ダメージのように具体的な発生源ユニットが存在しない場合である。

### TotalWarResponse

`POST /api/v1/total-war-simulations` の成功レスポンス。`BattleSimulationResponse` と同じ構造を再利用し、`result` を総力戦の結果へ差し替える。

| プロパティ         | 型                             | 説明                                                                                    |
| ------------------ | ------------------------------ | --------------------------------------------------------------------------------------- |
| `schemaVersion`    | integer                        | レスポンス本文スキーマのバージョン。初期値は1。                                         |
| `battleId`         | string                         | 今回の実行を識別するID。                                                                |
| `catalogRevision`  | string                         | 今回使用したCatalogスナップショットの版。                                               |
| `result`           | `TotalWarResultResponse`       | 確定した総力戦の結果。                                                                  |
| `initialState`     | `BattleStateResponse`          | `READY` 時点の状態。両陣営の1番目の編成のユニットだけを含む。                           |
| `finalState`       | `BattleStateResponse`          | `COMPLETED` 時点の状態。出撃したことのある全ユニットを含む。`SUMMARY` では省略する。    |
| `unitRoster`       | `TotalWarUnitRosterResponse[]` | 全編成の全ユニットの一覧。公開レベルに依存せず常に返す。                                |
| `unitSummaries`    | `UnitBattleSummaryResponse[]`  | 全編成の全ユニットのユニット別集計。出撃しなかったユニットも含み、その集計値は0とする。 |
| `events`           | `BattleLogEventResponse[]`     | 公開レベルのイベント。`SUMMARY` では空配列。                                            |
| `stateTransitions` | `StateTransitionResponse[]`    | 全状態変更。`SUMMARY` では空配列。                                                      |

`initialState` には1番目の編成しか含まれないため、総力戦の表示用Rosterは `initialState` ではなく `unitRoster` から解決する。`unitSummaries`・`finalState`・状態差分に現れる `battleUnitId` は、すべて `unitRoster` のいずれかの要素に対応する。

### TotalWarUnitRosterResponse

| プロパティ          | 型      | 説明                                                                                           |
| ------------------- | ------- | ---------------------------------------------------------------------------------------------- |
| `battleUnitId`      | string  | この戦闘内の参加枠ID。陣営ごとに全編成を通した通し番号。                                       |
| `unitDefinitionId`  | string  | 元となるユニット定義ID。                                                                       |
| `side`              | string  | `ALLY` または `ENEMY`。                                                                        |
| `formationNumber`   | integer | 所属する編成の番号（1～3）。                                                                   |
| `formationPosition` | object  | `{ column, row }`。リクエストと同じ陣営内表現。                                                |
| `coordinate`        | object  | `{ x, y }`。3×4共通座標。                                                                      |
| `reappearance`      | boolean | 再登場ユニット（R-TWR-02）として基礎値補正を受けたか。                                         |
| `deployed`          | boolean | 一度でも出撃したか。`false` のユニットは状態（`initialState`・`finalState`・差分）に現れない。 |

並びは陣営（味方、敵）、編成番号、配置順とする。

### TotalWarResultResponse

| プロパティ                | 型                        | 値                                                                                                       |
| ------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------- |
| `outcome`                 | string                    | `ALLY_WIN`、`ALLY_LOSE` または `DRAW`。                                                                  |
| `completionReason`        | string                    | `ENEMY_DEFEATED`、`ALLY_DEFEATED`、`SIMULTANEOUS_DEFEAT`（引き分け）、`TURN_LIMIT_REACHED`（引き分け）。 |
| `completedTurn`           | integer                   | 戦闘が終了したターン。1～15。                                                                            |
| `stages`                  | `TotalWarStageResponse[]` | 戦闘履歴。出撃した編成の組み合わせごとに発生順。                                                         |
| `defeatedFormationCounts` | object                    | `{ ally, enemy }`。各陣営の撃破された編成数。                                                            |

通常戦闘の `BattleResultResponse` と異なり、`SIMULTANEOUS_DEFEAT` は引き分け（`DRAW`）を表す（R-TWR-06 #1.1）。

### TotalWarStageResponse

| プロパティ             | 型       | 値                                                                                |
| ---------------------- | -------- | --------------------------------------------------------------------------------- |
| `stageNumber`          | integer  | 1から始まる組み合わせの番号。                                                     |
| `allyFormationNumber`  | integer  | この組み合わせで出撃していた味方の編成番号（1～3）。                              |
| `enemyFormationNumber` | integer  | この組み合わせで出撃していた敵の編成番号（1～3）。                                |
| `startTurn`            | integer  | この組み合わせで戦い始めたターン。                                                |
| `endTurn`              | integer  | この組み合わせが終わったターン（どちらかの全滅、または戦闘終了）。                |
| `defeatedSides`        | string[] | この組み合わせで全滅した陣営（`ALLY`／`ENEMY`）。決着せず戦闘が終わった場合は空。 |

### CombinedExerciseResponse

`POST /api/v1/combined-exercise-simulations` の成功レスポンス。`TotalWarResponse` と同じ構造を再利用し、次を差し替える。

| プロパティ      | 型                                     | 説明                                                                                            |
| --------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `encounterId`   | string                                 | 実行した固定編成のID。                                                                          |
| `result`        | `CombinedExerciseResultResponse`       | 確定した結果。                                                                                  |
| `initialState`  | `BattleStateResponse`                  | `READY` 時点の状態。味方の1番目の編成と、敵の全ユニットを含む。                                 |
| `unitRoster`    | `CombinedExerciseUnitRosterResponse[]` | 味方の全編成と敵の全ユニットの一覧。公開レベルに依存せず常に返す。                              |
| `unitSummaries` | `UnitBattleSummaryResponse[]`          | `unitRoster` と同じ全ユニットの集計。戦闘全体の値であり、編成ごとに区切った敵の集計は返さない。 |

`battleUnitId` の対応の規則は `TotalWarResponse` と同じとする。

### CombinedExerciseUnitRosterResponse

`TotalWarUnitRosterResponse` の `battleUnitId`・`unitDefinitionId`・`side`・`formationPosition`・`coordinate` と、次の項目を持つ。`reappearance` と `deployed` は持たない（補正率が登場回数で変わり、全編成が必ず出撃するため）。

| プロパティ         | 型      | 説明                                                                                               |
| ------------------ | ------- | -------------------------------------------------------------------------------------------------- |
| `formationNumber`  | integer | 味方は所属する編成の番号（1～3）。敵は常に1。                                                      |
| `appearanceNumber` | integer | 同じユニット定義の何回目の登場か（1～3）。2以上は再登場の補正（R-CEX-02）を受けている。敵は常に1。 |
| `boss`             | boolean | ボスかどうか。味方は常に `false`。                                                                 |

### CombinedExerciseResultResponse

| プロパティ         | 型                                | 値                                                                                                                                                            |
| ------------------ | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `completionReason` | string                            | `ALLY_DEFEATED`（最後の編成が全滅）または `TURN_LIMIT_REACHED`（最後の編成が5ターン経過）。                                                                   |
| `completedTurn`    | integer                           | 戦闘が終了した通算ターン。1～15。                                                                                                                             |
| `totalScore`       | integer                           | 総スコア。0以上。                                                                                                                                             |
| `breakCount`       | integer                           | ボスのブレイク回数。                                                                                                                                          |
| `breaks`           | `CombinedExerciseBreakResponse[]` | ブレイク履歴。`ExerciseBreakResponse` の項目に、その時点で出撃中の味方の編成番号 `formationNumber` と、超過ダメージ `overkillDamage`（R-CEX-07 #5）を加える。 |
| `stages`           | `CombinedExerciseStageResponse[]` | 編成別の成績。出撃順。                                                                                                                                        |
| `escortDefeats`    | object[]                          | 取り巻きの撃破履歴（R-CEX-07 #7）。`{ battleUnitId, unitDefinitionId, turnNumber, formationNumber }` を発生順に並べる。撃破がなければ空配列。                 |

勝敗（`outcome`）は含めない。

### CombinedExerciseStageResponse

| プロパティ        | 型      | 値                                                                                                    |
| ----------------- | ------- | ----------------------------------------------------------------------------------------------------- |
| `formationNumber` | integer | 味方の編成番号（1～3）。                                                                              |
| `startTurn`       | integer | 出撃した通算ターン。                                                                                  |
| `endTurn`         | integer | 終了した通算ターン。                                                                                  |
| `endReason`       | string  | `DEFEATED`（全滅）または `TURN_LIMIT_REACHED`（5ターン経過）。                                        |
| `score`           | integer | 編成別スコア。ボスの回復がダメージを上回ると負になる（R-CEX-06 #8）。合計は `totalScore` と一致する。 |
| `breakCount`      | integer | この編成の出撃中に起きたブレイクの回数。                                                              |

### BattleEvaluationResponse／TotalWarEvaluationResponse／TacticalExerciseEvaluationResponse／CombinedExerciseEvaluationResponse

大量試行APIの成功レスポンス。共通ヘッダーと `EvaluationCaseResponse` は4形式で同じで、試行レコード（`runs[]` の要素）だけが形式ごとに異なる。

```json
{
  "schemaVersion": 1,
  "seed": "study-1",
  "seedDerivationVersion": "MULBERRY32_FNV1A_SPLITMIX32_V1",
  "catalogRevision": "2026-06-28.1",
  "engineRevision": "67b3de61...",
  "requestedRuns": 3,
  "completedRuns": 2,
  "partial": true,
  "cases": [
    {
      "caseId": "mirror",
      "runs": [
        {
          "runIndex": 0,
          "outcome": "ALLY_WIN",
          "completionReason": "ENEMY_DEFEATED",
          "completedTurn": 1,
          "units": [
            {
              "side": "ALLY",
              "unitIndex": 0,
              "unitDefinitionId": "UNIT_MEIYA_FATED",
              "damageDealt": 120000,
              "damageTaken": 0,
              "healingDone": 0,
              "finalHp": 50000,
              "maximumHp": 50000,
              "combatStatus": "ACTIVE"
            }
          ]
        }
      ],
      "incompleteRunIndices": [42]
    }
  ]
}
```

| プロパティ              | 型                         | 値                                                     |
| ----------------------- | -------------------------- | ------------------------------------------------------ |
| `seed`                  | string                     | 実際に使用したseed（リクエストの値）。                 |
| `seedDerivationVersion` | string                     | `(seed, runIndex)` から乱数列を導く規約の識別子。      |
| `catalogRevision`       | string                     | 実行に使ったCatalogのrevision。                        |
| `engineRevision`        | string                     | 戦闘実装の識別情報（起動時に確定）。                   |
| `requestedRuns`         | integer                    | 全ケースの `runIndices` の件数の合計。                 |
| `completedRuns`         | integer                    | 期限内に完了した試行数。                               |
| `partial`               | boolean                    | `completedRuns < requestedRuns`。期限到達時に `true`。 |
| `cases`                 | `EvaluationCaseResponse[]` | リクエストと同じ順・同じ件数。                         |

### EvaluationCaseResponse

| プロパティ             | 型        | 値                                                                                      |
| ---------------------- | --------- | --------------------------------------------------------------------------------------- |
| `caseId`               | string    | リクエストの `caseId`。                                                                 |
| `runs`                 | object[]  | 完了した試行だけ。各要素が `runIndex` を持ち、配列の位置に対応を依存させない。          |
| `incompleteRunIndices` | integer[] | 期限までに完了しなかった試行番号。完了0件でも全番号を列挙し、穴を詰めて採番し直さない。 |

通常戦闘の試行（`BattleEvaluationRunResponse`）は `runIndex`・`outcome`（`ALLY_WIN`／`ALLY_LOSE`、引き分けは導入しない）・`completionReason`・`completedTurn`・`units` を持つ。総力戦の試行（`TotalWarEvaluationRunResponse`）は、これに `outcome` の `DRAW`・`stages`（`TotalWarStageResponse[]`）・`defeatedFormationCounts` を加える。

### TacticalExerciseEvaluationRunResponse

戦術演習の試行1回分のレコード。

```json
{
  "runIndex": 42,
  "totalScore": 1234567,
  "breakCount": 3,
  "completionReason": "TURN_LIMIT_REACHED",
  "completedTurn": 5,
  "units": [
    {
      "side": "ALLY",
      "unitIndex": 0,
      "unitDefinitionId": "UNIT_A",
      "damageDealt": 521000,
      "...": "..."
    },
    {
      "side": "ALLY",
      "unitIndex": 1,
      "unitDefinitionId": "UNIT_A",
      "damageDealt": 388000,
      "...": "..."
    },
    {
      "side": "ENEMY",
      "unitIndex": 0,
      "unitDefinitionId": "UNIT_ENEMY_TEX",
      "damageDealt": 0,
      "...": "..."
    }
  ],
  "allyUnitBreaks": [
    { "unitIndex": 0, "unitDefinitionId": "UNIT_A", "breakCount": 2 },
    { "unitIndex": 1, "unitDefinitionId": "UNIT_A", "breakCount": 0 }
  ]
}
```

| プロパティ         | 型                               | 値                                                                      |
| ------------------ | -------------------------------- | ----------------------------------------------------------------------- |
| `runIndex`         | integer                          | リクエストの試行番号。                                                  |
| `totalScore`       | integer                          | `totalScore`（R-TEX-02）。単発の演習が同じ乱数源で返す値と同一。        |
| `breakCount`       | integer                          | ブレイク回数。                                                          |
| `completionReason` | string                           | `TURN_LIMIT_REACHED` または `ALLY_DEFEATED`。                           |
| `completedTurn`    | integer                          | 完了ターン。                                                            |
| `units`            | `EvaluationUnitRecordResponse[]` | 両陣営の参加枠ごとの集計（通常戦闘と同じ投影）。                        |
| `allyUnitBreaks`   | `AllyUnitBreakCountResponse[]`   | 味方の参加枠ごとの、その枠が起こしたブレイク回数。味方の`units`と同数。 |

統計量・ブレイク履歴（`breaks`）・イベント列・状態遷移は含めない（Q-TEX-16）。

### CombinedExerciseEvaluationRunResponse

複合戦術演習の試行1回分のレコード。`TacticalExerciseEvaluationRunResponse` の項目に、`stages`（`CombinedExerciseStageResponse[]`）を加える。`units` と `allyUnitBreaks` の各要素は `formationNumber` を持ち、`units` の要素は `appearanceNumber` も持つ。枠は `(side, formationNumber, unitIndex)` で区別する。敵の `unitIndex` は固定編成の `units` の添字とする。

### AllyUnitBreakCountResponse

| プロパティ         | 型      | 値                                                        |
| ------------------ | ------- | --------------------------------------------------------- |
| `formationNumber`  | integer | 複合戦術演習のみ。リクエストの編成配列での1始まりの番号。 |
| `unitIndex`        | integer | 味方編成の `units` 配列での添字（0始まり）。              |
| `unitDefinitionId` | string  | その枠の定義ID。同じ定義を複数枠へ置いても枠で区別する。  |
| `breakCount`       | integer | その枠が起こしたブレイク回数。                            |

`UnitBroken` の発生源を参加枠へ帰属させたもので、数えるのは**味方の枠が起こしたブレイクだけ**である。したがって和は同じ試行の `breakCount` 以下であり、差は「発生源が味方の枠でないブレイク」の件数になる。これには発生源ユニットを持たないブレイク（メモリー由来の継続ダメージ、`R-MEM-04`）と、敵の枠自身が起こしたブレイク（混乱による自傷など、`R-CFS-01`）の両方が入る — 残差を一律に「メモリー由来」として読んではならない。

### EvaluationUnitRecordResponse

| プロパティ         | 型      | 値                                                                                         |
| ------------------ | ------- | ------------------------------------------------------------------------------------------ |
| `side`             | string  | `ALLY`／`ENEMY`。                                                                          |
| `formationNumber`  | integer | 総力戦と複合戦術演習のみ。リクエストの編成配列での1始まりの番号。複合戦術演習の敵は常に1。 |
| `unitIndex`        | integer | リクエストの編成の `units` での添字（0始まり）。同じユニットを複数枠へ置いても区別できる。 |
| `unitDefinitionId` | string  | 枠のユニット定義ID。                                                                       |
| `damageDealt` 等   | —       | `UnitBattleSummaryResponse` と同じ値・同じ集計セマンティクス。                             |
| `deployed`         | boolean | 総力戦のみ。一度でも出撃したか。控えのまま終わった枠は `false`。                           |
| `reappearance`     | boolean | 総力戦のみ。再登場の基礎値補正（R-TWR-02）を受けたか。                                     |
| `appearanceNumber` | integer | 複合戦術演習のみ。同じユニットの何回目の登場か（1始まり、R-CEX-02）。敵は常に1。           |

総力戦のユニット別集計は総力戦全体の値であり、ステージ別の値は返さない。イベント列・状態遷移・詳細ログ・統計量（勝率・平均・分位点・ランキング）は含めない。

### FormationStatPreviewResponse

`POST /api/v1/formation-stat-previews` の成功レスポンス。

```json
{
  "schemaVersion": 1,
  "catalogRevision": "2026-06-28.1",
  "units": [
    {
      "side": "ALLY",
      "unitDefinitionId": "UNIT_MEIYA_FATED",
      "formationPosition": { "column": 0, "row": "FRONT" },
      "maximumHp": 12345,
      "combatStats": {
        "attack": 1234.5,
        "defense": 678.9,
        "criticalRate": 15,
        "actionSpeed": 120,
        "affinityBonus": 25,
        "criticalDamageBonus": 50
      },
      "enhancedBaseStats": {
        "maximumHp": 11223,
        "attack": 1122.3,
        "defense": 522.2,
        "criticalRate": 10,
        "actionSpeed": 120,
        "affinityBonus": 25,
        "criticalDamageBonus": 50
      }
    }
  ]
}
```

| プロパティ        | 型                                   | 説明                                               |
| ----------------- | ------------------------------------ | -------------------------------------------------- |
| `schemaVersion`   | integer                              | レスポンス本文スキーマのバージョン。初期値は1。    |
| `catalogRevision` | string                               | 算出に使用したCatalogスナップショットの版。        |
| `units`           | `FormationStatPreviewUnitResponse[]` | 各参加枠の開始時ステータス。味方、敵の順に並べる。 |

`units` は味方、敵の順に並べ、各陣営内はリクエストの `units` 配列と同じ順序とする。クライアントは配列位置でリクエストの枠と対応づけられる。

### FormationStatPreviewUnitResponse

| プロパティ          | 型                    | 説明                                                                                                     |
| ------------------- | --------------------- | -------------------------------------------------------------------------------------------------------- |
| `side`              | string                | `ALLY` または `ENEMY`。                                                                                  |
| `unitDefinitionId`  | string                | 元となるユニット定義ID。                                                                                 |
| `formationPosition` | object                | `{ column, row }`。リクエストと同じ陣営内表現。                                                          |
| `maximumHp`         | number                | 開始時の最大HP。`BattleUnitStateResponse.hp.maximum` と同じ値。                                          |
| `combatStats`       | `CombatStatsResponse` | 開始時の戦闘中ステータス（後述の戦闘状態と同じ形・同じ単位に、任意の `subAffinityBonus` を加えたもの）。 |
| `enhancedBaseStats` | object                | `R-ENH-06` の強化後基本ステータス。`combatStats` と同じ形・同じ単位に `maximumHp` を加えたもの。         |

同じ編成・強化指定で `POST /api/v1/battle-simulations` を実行したときの `initialState.units[]` の `combatStats` と `hp.maximum` に一致する。プレビューは戦闘開始時の値だけを返し、`BattleStarted` で解決されるMemory由来の `triggeredEffects`（`R-MEM-03`）や戦闘中のバフ・デバフは含まない。

`maximumHp` は `CombatStatsResponse` が `maximumHp` を持たない（公開上の置き場所が `hp.maximum` である）ため、ユニット直下へ置く。`R-NUM-01` に従い丸めない——`BattleUnitStateResponse.hp.maximum` も同じく丸めない全精度値であり、ここで整数へ落とすと両者が一致しなくなる。表示上の丸めはクライアントの責務とする。

`enhancedBaseStats` は `combatStats` の算出元になった `R-STA-01` の基本値であり、編成補正（`R-BON-01`〜`03`）と適性補正を**適用する前**の値である。編成画面が補正込みの値と補正前の値を切り替えて示せるように公開する。強化指定のない陣営ではユニット定義の基本ステータスと一致する。`maximumHp` は `combatStats` 側と違ってこのオブジェクトの内側へ置く——外側へ出す理由（`hp.maximum` との公開上の対応）が補正前の値には無いためである。AP・PPは編成画面の表示対象ではないため含めない。`R-NUM-01` に従い丸めない。

`subAffinityBonus`（`R-ATR-03` のサブ属性相性ボーナス。パーセントポイント）は、サブ属性を持つユニットの `combatStats` と `enhancedBaseStats` にだけ現れる。サブ属性の無いユニットも内部には既定値を持つが、ダメージに影響しないため返さない。戦闘状態の `CombatStatsResponse` はこの項目を持たない。

補正の内訳（編成補正・適性補正それぞれの量）は返さない。`combatStats` との差から逆算できるのは合成後の補正量だけであり、内訳が要るようになった時点で改めて公開項目を決める。

### TacticalExercisePreviewResponse

`POST /api/v1/tactical-exercise-previews` の成功レスポンス。

```json
{
  "schemaVersion": 1,
  "catalogRevision": "2026-12-20.1",
  "turnNumber": 1,
  "units": [{ "battleUnitId": "ally:1", "unitDefinitionId": "UNIT_MEIYA_FATED", "...": "..." }],
  "actionQueue": [{ "battleUnitId": "ally:3", "reservedActionKind": "AS", "actionSpeed": 214.5 }],
  "targetResolutions": [
    {
      "ownerKind": "UNIT",
      "side": "ALLY",
      "battleUnitId": "ally:1",
      "unitDefinitionId": "UNIT_MEIYA_FATED",
      "skillDefinitionId": "SKL_MEIYA_FATED_AS1",
      "skillType": "AS",
      "sequence": "RESOLUTION",
      "targetBindingId": "TGT_HIGHEST_ATTACK_ALLY",
      "orderKeys": ["HIGHEST_ATTACK"],
      "contextDependent": false,
      "candidateUnitIds": ["ally:2", "ally:3", "ally:1"],
      "selectedUnitIds": ["ally:2"],
      "fallbackDepth": 0,
      "candidateValues": [50, 40, 10],
      "candidateValueKey": "HIGHEST_ATTACK",
      "precedingOrderKeys": [],
      "effectActionDefinitionIds": ["ACT_DEFENSE_UP"],
      "openingSelections": []
    }
  ]
}
```

| プロパティ          | 型                               | 説明                                                                                                                                                                           |
| ------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `schemaVersion`     | integer                          | レスポンス本文スキーマのバージョン。初期値は1。                                                                                                                                |
| `catalogRevision`   | string                           | 実行に使用したCatalogスナップショットの版。                                                                                                                                    |
| `turnNumber`        | integer                          | 止めた時点のターン番号。1ターン目開始前に終わった場合を除き1。                                                                                                                 |
| `units`             | `BattleUnitStateResponse[]`      | 最初の行動の直前の各ユニットの状態。単発の演習の `initialState.units` と同じ形・同じ単位・同じ並び（戦闘中ステータス・HP・効果など）。                                         |
| `actionQueue`       | object[]                         | 1ターン目の最初の行動キュー。各要素は `{ battleUnitId, reservedActionKind, actionSpeed }` で、行動トレースの `ACTION_QUEUE_CREATED` の予約と同じ形。`actionSpeed` は丸めない。 |
| `targetResolutions` | `StatTargetResolutionResponse[]` | 能力値の順位で対象を選ぶ束縛の解決結果。                                                                                                                                       |

開始前に戦闘が終わった場合や、総力戦の出撃待ちのように行動キューを作らない場合は `actionQueue` が空になる（演習では通常起こらない）。

### StatTargetResolutionResponse

| プロパティ                  | 型                                 | 説明                                                                                                                                                                                                                                                                                    |
| --------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ownerKind`                 | string                             | `UNIT`（ユニットのスキル）または `MEMORY`。                                                                                                                                                                                                                                             |
| `side`                      | string                             | 所有者の陣営。`ALLY` または `ENEMY`。                                                                                                                                                                                                                                                   |
| `battleUnitId`              | string                             | `UNIT` のとき。スキルを持つユニット。                                                                                                                                                                                                                                                   |
| `unitDefinitionId`          | string                             | `UNIT` のとき。                                                                                                                                                                                                                                                                         |
| `skillDefinitionId`         | string                             | `UNIT` のとき。                                                                                                                                                                                                                                                                         |
| `skillType`                 | string                             | `UNIT` のとき。`AS`・`EX`・`PS`。                                                                                                                                                                                                                                                       |
| `memoryDefinitionId`        | string                             | `MEMORY` のとき。                                                                                                                                                                                                                                                                       |
| `memoryIndex`               | integer                            | `MEMORY` のとき。陣営の `memoryDefinitionIds` の位置（0始まり）。                                                                                                                                                                                                                       |
| `sequence`                  | string                             | 束縛が属する効果列。`RESOLUTION`・`CHARGE_RELEASE`（チャージ解放）・`TRIGGERED_EFFECT`（メモリー）。                                                                                                                                                                                    |
| `triggeredEffectIndex`      | integer                            | `MEMORY` のとき。メモリーの `triggeredEffects` の位置（0始まり）。                                                                                                                                                                                                                      |
| `targetBindingId`           | string                             | 束縛のID。                                                                                                                                                                                                                                                                              |
| `orderKeys`                 | string[]                           | 元のselectorの `order`。                                                                                                                                                                                                                                                                |
| `contextDependent`          | boolean                            | 契機の文脈を要するため解決しなかったとき `true`。                                                                                                                                                                                                                                       |
| `candidateUnitIds`          | string[]                           | 解決したとき。選択を決めたselectorが絞り込んで並べた候補（先頭ほど優先）。                                                                                                                                                                                                              |
| `selectedUnitIds`           | string[]                           | 解決したとき。選ばれたユニット。                                                                                                                                                                                                                                                        |
| `fallbackDepth`             | integer                            | 解決したとき。選択を決めたselectorのfallbackの深さ（元のselectorなら0）。                                                                                                                                                                                                               |
| `candidateValues`           | number[]                           | 解決したとき。`candidateUnitIds` と同じ並びの、選択を決めたselectorの `order` のうち最初の能力値キー（`HIGHEST_*`・`LOWEST_*`・`FASTEST`・`SLOWEST`）で比べた値（比較と同じ値。HP割合・EXゲージ割合は0〜1）。そのselectorが能力値で並べないときは持たない。                             |
| `candidateValueKey`         | string                             | `candidateValues` と同時。値を比べたキー。                                                                                                                                                                                                                                              |
| `precedingOrderKeys`        | string[]                           | `candidateValues` と同時。選択を決めたselectorが `candidateValueKey` より先に比べるキー（パラメータ付きは `kind`）。空でなければ候補の順はこれらが先に決める（例: `SELF_LOWEST_PRIORITY` が先なら使用者自身は値に関わらず最後）ため、`candidateValues` の差を選択の余裕として読めない。 |
| `effectActionDefinitionIds` | string[]                           | この束縛を対象にする `ACTION` step の EffectAction（分岐・繰り返しの中も含め定義順、重複なし）。PS・メモリーは `TARGETS_SELECTED` を出さないため、効果から束縛へ戻る手がかりにする。                                                                                                    |
| `openingSelections`         | `OpeningTargetSelectionResponse[]` | 戦闘開始時と1ターン目開始時の処理（最初の行動まで）で、エンジンがこの束縛を実際に解決した結果（発生順）。発動しなかったら空。                                                                                                                                                           |

`selectedUnitIds` は最初の行動の直前の盤面で選び直した結果であり、開始時に発動した PS・メモリーの付与先は、
その効果が乗った後の盤面では別の相手になることがある（例: 最も遅い味方の速度を上げるメモリーは、上げた後の
最遅を返す）。開始時に実際に選ばれた相手は `openingSelections` を見る。

### OpeningTargetSelectionResponse

エンジンが束縛を確定させた時点の記録であり、後から計算し直した値ではない。記録しても乱数の消費・戦闘の結果・
イベントは変わらない。PS・メモリーの束縛だけを記録する（最初の行動より前に AS・EX は使われない）。

| プロパティ           | 型       | 説明                                                                                         |
| -------------------- | -------- | -------------------------------------------------------------------------------------------- |
| `turnNumber`         | integer  | 戦闘開始時は0、1ターン目開始時は1。                                                          |
| `selectedUnitIds`    | string[] | 選ばれたユニット。                                                                           |
| `candidateUnitIds`   | string[] | 選択を決めたselectorが絞り込んで並べた候補（先頭ほど優先、その時点の盤面）。                 |
| `candidateValues`    | number[] | `candidateUnitIds` と同じ並びの、その時点の値（`StatTargetResolutionResponse` と同じ規則）。 |
| `candidateValueKey`  | string   | `candidateValues` と同時。`StatTargetResolutionResponse` と同じ。                            |
| `precedingOrderKeys` | string[] | `candidateValues` と同時。`StatTargetResolutionResponse` と同じ。                            |
| `fallbackDepth`      | integer  | 選択を決めたselectorのfallbackの深さ。                                                       |

## 戦闘状態

### BattleStateResponse

```text
BattleStateResponse {
  stateVersion
  battleStatus
  turnNumber
  cycleNumber
  units[]
  actionQueue[]
  formations?
}
```

| プロパティ     | 型                            | 説明                                                                                             |
| -------------- | ----------------------------- | ------------------------------------------------------------------------------------------------ |
| `stateVersion` | integer                       | 状態変更ごとに増加するバージョン。初期状態は0。                                                  |
| `battleStatus` | string                        | `READY`、`RUNNING`、`COMPLETED`。                                                                |
| `turnNumber`   | integer                       | 開始前は0、開始後は1～99。                                                                       |
| `cycleNumber`  | integer                       | 周回外は0、ターン内では1以上。                                                                   |
| `units`        | `BattleUnitStateResponse[]`   | 味方、敵の順で、各陣営は配置順に並べる。                                                         |
| `actionQueue`  | `ActionReservationResponse[]` | 現在の未行動予約。順位順。                                                                       |
| `formations`   | `FormationsStateResponse`     | 総力戦と複合戦術演習のみ。陣営ごとの編成状態。他のエンドポイントでは省略する（任意プロパティ）。 |

配列順は表示上の安定性のため定めるが、差分適用や同一性判定には各IDを使用する。総力戦と複合戦術演習の `units` は、盤面へ加わったことのあるユニット（全滅済み・撤退済みを含む）だけを、味方、敵の順で、各陣営は編成番号順・編成内は配置順に並べる。控えのまま出撃していないユニットは含めない。

```text
FormationsStateResponse {
  ally: SideFormationStateResponse
  enemy: SideFormationStateResponse
}

SideFormationStateResponse {
  formationCount           # 指定された編成数（1～3）。戦闘中に変化しない
  activeFormationNumber    # 出撃中の編成番号（1～3）
  defeatedCount            # 撃破された編成数（0～formationCount）
}
```

複合戦術演習の `enemy` は、常に `formationCount: 1`・`activeFormationNumber: 1`・`defeatedCount: 0` とする。`ally.defeatedCount` は全滅した編成だけを数え、撤退した編成を含めない。

### BattleUnitStateResponse

```text
BattleUnitStateResponse {
  battleUnitId
  unitDefinitionId
  side
  formationPosition
  coordinate
  combatStatus
  hp
  resources
  combatStats
  shields
  subUnits[]
  effects[]
  markers?[]
  cooldowns[]
  charge?
}
```

| プロパティ          | 型                        | 説明                                                                                                                                                                                                                                      |
| ------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `battleUnitId`      | string                    | この戦闘内の参加枠ID。                                                                                                                                                                                                                    |
| `unitDefinitionId`  | string                    | 元となるユニット定義ID。                                                                                                                                                                                                                  |
| `side`              | string                    | `ALLY` または `ENEMY`。                                                                                                                                                                                                                   |
| `formationPosition` | object                    | `{ column, row }`。リクエストと同じ陣営内表現。                                                                                                                                                                                           |
| `coordinate`        | object                    | `{ x, y }`。3×4共通座標。                                                                                                                                                                                                                 |
| `combatStatus`      | string                    | `ACTIVE`、`DEFEATED` または `WITHDRAWN`（撤退。複合戦術演習だけ、R-CEX-04 #5）。                                                                                                                                                          |
| `formationNumber`   | integer                   | 総力戦と複合戦術演習のみ。所属する編成の番号（1～3。複合戦術演習の敵は常に1）。他のエンドポイントでは省略する（任意プロパティ）。                                                                                                         |
| `hp`                | `CurrentMaximumValue`     | 現在HPと最大HP。                                                                                                                                                                                                                          |
| `resources`         | `ResourceStateResponse`   | AP、PP、EXゲージ。                                                                                                                                                                                                                        |
| `combatStats`       | `CombatStatsResponse`     | 現時点で有効な戦闘ステータス。                                                                                                                                                                                                            |
| `shields`           | `ShieldStateResponse`     | タイプ別シールドプール。                                                                                                                                                                                                                  |
| `subUnits`          | `SubUnitStateResponse[]`  | サブユニットごとの耐久状態。                                                                                                                                                                                                              |
| `effects`           | `EffectStateResponse[]`   | 個別管理される全効果インスタンス。                                                                                                                                                                                                        |
| `markers`           | `MarkerStateResponse[]`   | 付与分ごとのMarker（同じ`markerId`でも付与ごとに別要素、R-EFF-10）。EFF-004でv1へ追加した任意プロパティ（「schemaVersion」の後方互換規則により必須にしない）。Response Mapperは常に値を設定する（`charge`のように省略されることはない）。 |
| `cooldowns`         | `CooldownStateResponse[]` | 残数があるスキルクールタイム。                                                                                                                                                                                                            |
| `charge`            | `ChargeStateResponse`     | チャージ中だけ存在する。                                                                                                                                                                                                                  |

### HP・リソース

```json
{
  "hp": {
    "current": 850,
    "maximum": 1000
  },
  "resources": {
    "ap": { "current": 2, "maximum": 3 },
    "pp": { "current": 1, "maximum": 2 },
    "extraGauge": { "current": 40, "maximum": 100 }
  }
}
```

- HPの `current` と `maximum` は0以上の有限numberとし、戦闘中ステータス計算の途中値を丸めない。
- AP、PP、EXゲージの `current` と `maximum` は0以上のintegerとする。
- いずれも `current` は `maximum` を超えない。
- 戦闘不能時のHPは0とする。
- EXゲージ最大値はユニットごとに異なる。

### CombatStatsResponse

```text
CombatStatsResponse {
  attack
  defense
  criticalRate
  actionSpeed
  affinityBonus
  criticalDamageBonus
}
```

割合値はパーセントポイントで返す。例えば `criticalRate: 15` は15%を表す。会心率そのものは0～100へ制限せず、会心判定時だけ内部で補正する。

値はJSON numberで返す。ダメージなど仕様上整数に確定した値はintegerとする。`DETAILED` が途中計算値を返す場合も `NaN` や無限値を返してはならない。

### ShieldStateResponse

```json
{
  "physical": 100,
  "energy": 50,
  "untyped": 30
}
```

シールドはタイプごとの合計プールを0以上の有限numberで返し、効果量計算の途中値を丸めない。サブユニット耐久値は消費順と個別状態が異なるため `subUnits` へ分ける。

### EffectStateResponse

```text
EffectStateResponse {
  effectInstanceId
  effectDefinitionId
  sourceUnitId?
  sourceSide?
  category
  effectKindKey
  statusKind?
  stackMode
  isEffective
  value
  duration
  appliedTurnNumber
  appliedActionId?
}
```

| プロパティ      | 説明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `sourceSide`    | Memory の `triggeredEffects` 由来の効果だけが持つ付与元の陣営（`R-MEM-04`、M7-006/Issue #179）。この場合 `sourceUnitId` は持たない。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `category`      | `BUFF`、`DEBUFF`、`STATUS_ABNORMALITY`のいずれか。状態異常はデバフの一種だが、解除・無効判定のため区別して返す。分類は解除・免疫判定と同じ`effect-category-classifier.ts`が付与時点に確定した`EffectSnapshot.categories`だけから導く（`STATUS`を含めば`STATUS_ABNORMALITY`、次に`DEBUFF`を含めば`DEBUFF`、それ以外は`BUFF`）。したがって`R-STS-01`が定義する状態異常5種——気絶・凍結・暗闇（`APPLY_STATUS`）に加えて**炎上・毒**（`APPLY_CONTINUOUS_DAMAGE`）——がいずれも`STATUS_ABNORMALITY`になる。`STEALTH`/`EVASION`/`DAMAGE_IMMUNITY`等の対象に有利な`APPLY_STATUS`は`BUFF`、固定継続ダメージ（`FIXED`）は状態異常ではないため`DEBUFF`である。効果量の符号からは導かない（Issue #224: 継続ダメージは`magnitude`がダメージ量＝正値のため、符号で分類すると毒・炎上が公開API上だけ`BUFF`になりDomain分類と矛盾する）。 |
| `effectKindKey` | 重複判定（`R-STA-03`／`R-EFF-05`）で同種を識別するキー。ユニットが付与する重複なしのバフでは `BUFF:ATTACK:RATIO` のように能力の種類・割合／固定値の別・条件から決まり、付与元が違っても同じ値になる。それ以外では Catalog の `EffectActionDefinition.kindKey`（prefix `KIND_`）、宣言の無い定義では `EffectActionDefinitionId` が値になる（`Q-CAT-EFF-23`）。値の形式は解析せず一致だけを見る。**効果アクション定義IDとは別物**で、複数の定義が同じ値を共有しうる — 定義を名指ししたいクライアントはこの値ではなく効果アクション定義ID（`EffectApplied`／`EffectExpired`／`EffectRemoved` が併せて運ぶ `effectActionDefinitionId`）を使う。                                                                                                                                                                              |
| `statusKind`    | `APPLY_STATUS`由来の効果だけが持つ状態の種別（`EffectApplied.details.statusKind`と同じ列挙、M7-009/Issue #182）。有利な状態（`category: BUFF`）も含めて設定するため、`STATUS_ABNORMALITY`かどうかの判定には使わず`category`を見る。クライアントが`effectDefinitionId`の命名規則を解析せずに気絶・凍結・暗闇・隠密などを表示できるようにする。                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `stackMode`     | `STACKABLE` または `NON_STACKING`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `isEffective`   | 現在の計算へ採用されているか。重複なしの次点効果はfalse。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `value`         | 効果種別ごとの構造化された値。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `duration`      | `{ unit: "ACTION" \| "TURN" \| "SKILL_USE", remaining: integer }`。永続効果では省略する（TGT-004フェーズ1／Issue #167で`SKILL_USE`を追加）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

`effectKindKey` を `value` の判別子として使用し、効果種別ごとの `value` スキーマはOpenAPIの `oneOf` で定義する。重複あり効果と、再付与された重複なし効果を別インスタンスとしてすべて返す。最強効果が失効した後に次点を有効化できる状態を失わない。

### MarkerStateResponse

```text
MarkerStateResponse {
  markerInstanceId
  markerId
  sourceUnitId?
  sourceSide?
  stackCount
  stackMax
  duration?
}
```

| プロパティ         | 説明                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `markerInstanceId` | 個別インスタンスの安定したドメインID。                                                                              |
| `markerId`         | Marker種別を識別するID（`MARKER_` 接頭辞）。                                                                        |
| `sourceUnitId`     | この付与分の付与者。同じMarkerを複数回付与した場合は付与分ごとに別要素になる。                                      |
| `sourceSide`       | Memory の `triggeredEffects` 由来のMarkerだけが持つ付与元の陣営（`R-MEM-04`）。この場合 `sourceUnitId` は持たない。 |
| `stackCount`       | 現在のスタック数（0未満にならない）。                                                                               |
| `stackMax`         | スタック上限。上限なしは `null`。                                                                                   |
| `duration`         | `{ unit: "ACTION" \| "TURN", remaining: integer }`。永続効果では省略する。                                          |

`EffectStateResponse` と異なり `category`/`stackMode`/`isEffective`/`value` を持たない。Markerは重複あり・なしの選択（R-EFF-05）の対象ではなく、付与ごとに別インスタンス（付与分）として存在する。`ADD`は付与分を追加し、`KEEP_EXISTING`/`REFRESH`/`REPLACE`は保持する付与分を維持・更新する。所持数は同じ`markerId`の付与分の`stackCount`の合計で読む（R-EFF-10）。

#### Memory由来Markerの付与元（M7-008 / Issue #176、REL-008 / Issue #263）

R-MEM-04 の Memory は使用者 `BattleUnit` を持たないため、Memory が付与した `MarkerState` は付与者ユニットの代わりに付与元陣営（`sourceSide`）だけを持つ。M7-008 でこの表現を Domain・`StateDelta`・`MarkerApplied`/`MarkerUpdated` の各payloadへ実装した時点では、`MarkerStateResponse.sourceUnitId`（および同名のイベント `details` プロパティ）が必須のままだったため、Memory が Marker を付与する production 定義（`MEM_ALWAYS_PICO_BESIDE_YOU`）は編成不可として弾いていた。

REL-008 で `EffectStateResponse`・`EffectApplied` と同じ「`sourceUnitId` と `sourceSide` のどちらか一方だけを持つ」形へ揃え、`/api/v1`・`schemaVersion: 1` のまま公開した。下記「バージョニング」の後方互換な追加として扱う根拠は次のとおりである。

- ユニットが付与した Marker は従来どおり常に `sourceUnitId` を持つため、既存クライアントがそれまで受け取れたレスポンスの形は変わらない。
- `sourceUnitId` を持たない変種は `CAP_MEMORY_GRANTED_MARKER` が編成段階で弾いていたため、v1 のレスポンスとして一度も出現していない。解放によって初めて現れる新しい変種である。

付与者を推測して埋めることはしない（`08_ドメインイベント.md`「Markerイベント」と同じく、代替の付与者を作らない）。

### SubUnitStateResponse

```text
SubUnitStateResponse {
  subUnitInstanceId
  subUnitDefinitionId
  sourceUnitId?
  durability: CurrentMaximumValue
  appliedTurnNumber
  appliedActionId?
}
```

サブユニットは同じ表示用シールド合計へ含まれる場合でも、消費順と固有効果を追跡するためインスタンスごとに返す。`DMG-005`（Issue #190）で `APPLY_SUBUNIT` 由来の効果インスタンス（`AppliedEffect.subUnit`）へ配線した — `durability.maximum` は付与時の最大耐久力、`durability.current` は吸収で減った残量である。耐久力が0になったインスタンスは `EffectExpired`（`reason: SUBUNIT_DEPLETED`）で失効するため、この配列には現れない。

### CooldownStateResponse

```text
CooldownStateResponse {
  skillDefinitionId
  unit: ACTION | TURN
  remaining
  setAtActionId?
  setAtTurnNumber?
}
```

設定した同じ行動・ターンでは減算しないことを追跡できるよう、設定スコープを含める。`unit`に応じて対応する側だけが存在する（`ACTION`なら`setAtActionId`、`TURN`なら`setAtTurnNumber`）。Domain側もこの設定scopeを行動単位・ターン単位のいずれか一方でしか保持しないため（`06_戦闘状態遷移.md`R-SKL-04）、両方を常に返す契約にはしない。

#### 設定スコープを持たないクールタイム（REL-004 / Issue #203）

対応する側の設定スコープも省略され得る。PSがターン開始・終了など**行動外のトップレベルイベント**から発動した場合、R-SKL-04のクールタイムは対応する`actionId`を持たず、その**不在自体**が「どの行動でも設定スコープに一致しない＝所有者の次の行動終了で減る」の正本になる（`08_ドメインイベント.md`「差分がフィールドを持たないこと」と同じ扱い）。したがって`setAtActionId`・`setAtTurnNumber`はいずれも任意とする。

この緩和は「バージョニング」の後方互換な追加に当たる。設定スコープなしの変種は一度も公開されたことがなく（Response Mapperが不変条件違反として落とし、実HTTP経路が`500 INTERNAL_INVARIANT_VIOLATION`を返していた。実在Unit`UNIT_LUCIE_MAID`の`SKL_LUCIE_MAID_PS1`が該当）、従来から公開されていた「行動内で設定されたクールタイム」は緩和後も必ず`setAtActionId`を持つため、既存クライアントが受け取れたレスポンスの形は変わらない。

### ChargeStateResponse

```text
ChargeStateResponse {
  skillDefinitionId
  startedActionId
  status: CHARGING | RELEASE_READY | HELD_BY_FREEZE
}
```

チャージ開始と効果発動は別行動であるため、開始行動IDを保持する。チャージが解除、発動またはキャンセルされた後は `charge` 自体を省略する。

### ActionReservationResponse

```text
ActionReservationResponse {
  order
  battleUnitId
  actionSpeedAtOrdering
  reservedActionType: ACTIVE_SKILL | EXTRA_SKILL
}
```

速度変化で並べ替えた後も `reservedActionType` は変更しない。

## イベントログ

### BattleLogEventResponse

```text
BattleLogEventResponse {
  sequence
  type
  category
  turnNumber
  cycleNumber
  actionId?
  skillUseId?
  parentSequence?
  rootSequence
  sourceUnitId?
  sourceSide?
  targetUnitIds[]
  details
  stateVersionBefore
  stateVersionAfter
  stateTransitionIndex?
}
```

| プロパティ             | 説明                                                                                                                   |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `sequence`             | 内部イベント列と同じ1以上の連番。公開レベルによる欠番を許容する。                                                      |
| `type`                 | `DAMAGE_APPLIED` など公開イベント種別。                                                                                |
| `category`             | `FACT`、`TIMING`、`DIAGNOSTIC`。                                                                                       |
| `parentSequence`       | 直接の原因イベントが公開されているかにかかわらず、元の連番を返す。                                                     |
| `rootSequence`         | 解決スコープの起点イベント連番。                                                                                       |
| `sourceSide`           | メモリーの直接効果など、陣営が発生元の場合に持つ。変更対象・保持者が発生元となる派生イベントは `sourceUnitId` を使う。 |
| `targetUnitIds`        | 対象なしの場合は空配列。対象順を保持する。                                                                             |
| `details`              | イベント種別ごとのJSON object。                                                                                        |
| `stateTransitionIndex` | このイベントが所有する状態変更の `stateTransitions` 配列における0始まりのインデックス。状態変更がなければ省略する。    |

イベントへ状態差分本体を重複して埋め込まず、`stateTransitionIndex` で全状態履歴を参照する。これにより、イベントから変化を追跡できる要件を保ちつつレスポンスサイズを抑える。

公開イベントの `type` は大文字スネークケースとし、API v1内では意味を変更しない。新しいイベント種別を追加する可能性があるため、クライアントは未知の `type` だけでレスポンス全体を拒否しないことが望ましい。

### detailsの規則

- 表示用の日本語文章を含めない。
- ID、列挙値、計算値など構造化された情報を持つ。
- イベント種別ごとにスキーマを定義する。
- 共通エンベロープに存在する値を無目的に重複しない。
- 最大の公開レベルである `DETAILED` でも、乱数の内部状態やサーバー実装情報、スタックトレース、ファイルパス、秘密情報を含めない。DIAGNOSTICカテゴリのイベント（ステップ見送り・超過切り捨て）も同じ規則に従う。

例：

```json
{
  "sequence": 42,
  "type": "DAMAGE_APPLIED",
  "category": "FACT",
  "turnNumber": 2,
  "cycleNumber": 1,
  "actionId": "action-8",
  "skillUseId": "skill-use-11",
  "parentSequence": 40,
  "rootSequence": 31,
  "sourceUnitId": "ally:1",
  "targetUnitIds": ["enemy:1"],
  "details": {
    "damageType": "PHYSICAL",
    "calculatedDamage": 250,
    "shieldAbsorbed": 50,
    "hitPointDamage": 200,
    "defeated": false
  },
  "stateVersionBefore": 15,
  "stateVersionAfter": 15
}
```

直接ダメージによるHP減少の差分は `HIT_POINT_REDUCED` が持つ。この例の `DAMAGE_APPLIED` は実減少量を示し、同じ差分への `stateTransitionIndex` を持たない。

### 種別ごとの詳細契約

| 公開種別                                             | 条件                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PASSIVE_ACTIVATED`                                  | `parentSequence` は採用した契機の連番。候補の診断・採用定義位置を含めない。                                                                                                                                                                                                 |
| `RESOURCE_CHANGED`                                   | AP・PP・EXと、資源操作・最大HPの上昇によるHPの現在値差分を所有する。`reason` が `EFFECT_ACTION` の場合だけ `effectChangeKind`（`DIRECT_MODIFICATION`・`CAPACITY_CLAMP`・`CAPACITY_INCREASE`・`HP_RATIO_PRESERVATION`）が必須で、それ以外では禁止。                          |
| `TARGETS_SELECTED`、`UNIT_ATTACKED`、`EFFECT_MISSED` | 順に新たな確定結果、元ターゲット1体への攻撃後、対象IDを持たない暗闇MISSを表す。各記録単位は08を参照。                                                                                                                                                                       |
| `EFFECT_ACTION_COMPLETED`                            | `details` の `effectActionDefinitionId`、`effectActionKind`、`targetUnitIds`、`resultKind` を維持。`REMOVE_MARKER` だけは `SKIPPED` でも `markerId`、`totalStackBefore`、`totalStackAfter`、`stackDelta`、`removedStackCount` をすべて必須とする。他の効果では5項目を禁止。 |
| `EFFECT_APPLIED`、`EFFECT_APPLICATION_REJECTED`      | `effectKind` と `categories` が必須。`APPLY_CONTINUOUS_DAMAGE` のみ `continuousDamageKind` 必須、それ以外では禁止。                                                                                                                                                         |

`details` 直下のオブジェクトに全項目と共通必須項目を置き、同階層の `oneOf` で条件付き必須・禁止を表す。旧形式のログは欠落を0・固定ダメージと推定せず、分かる範囲で日本語要約を維持する。UIは表示時に新旧・不正を判別する。差分が終了値−開始値と異なる場合や、見送り時に合計が変化・実解除数が0以外の場合は当該イベントのみ汎用表示にする。

**互換性**　上の条件付き項目は `/api/v1`・`schemaVersion: 1` への追加として公開する。廃止した種別（`LEGACY_LOG_EVENT_TYPES`）は、旧ログを受理できるよう公開文書に残す。リポジトリ外の利用側の確認が終わるまで本番へは配布しない。利用側の確認結果、変更ごとの配布順、切り戻し先は [公開ログ互換性](../戦闘イベント公開ログ互換性.md) に置く。

関連する決定と検証条件は[決定一覧 §10](戦闘イベント決定一覧.md#topic-10)を参照。

| レベル     | 含めるもの                                                                                                                                                          |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SUMMARY`  | `result`・`initialState`・`unitSummaries`（演習は `breaks` も、総力戦と複合戦術演習は `unitRoster` も）。イベントと状態差分は返さず、`finalState` は省略する。      |
| `DETAILED` | 全イベント。スキル、PS、各ヒット、ダメージ、シールド、効果、リソース変更に加え、ステップ見送り・上限超過などの診断イベントを含む。加えて全状態差分と `finalState`。 |

用途は「大量実行して勝敗とユニット別集計だけを見る」（`SUMMARY`）と「効果発動を追う」（`DETAILED`）の2つしかない。既定値は `SUMMARY` とする。

`SUMMARY` はイベント・状態差分・`finalState` を返さない。前者の用途が必要とするのは勝敗とユニット別集計だけであり、主要イベントを数種類だけ返しても読まれないまま応答サイズだけが増えるためである。表示に要る最終HP・戦闘状態は `unitSummaries` が運ぶ。`initialState` だけは残す — クライアントが表示用Rosterを解決する唯一の入力だからである。総力戦だけは `initialState` に1番目の編成しか含まれないため、全編成の `unitRoster` を全レベルで返し、表示用Rosterはそこから解決する。

`DIAGNOSTIC` は廃止した。`DETAILED` と同一挙動になった以上、同じ意味の値が2つある状態を公開契約へ残さない。指定は `422 INVALID_COMMAND`（`path: /options/logLevel`）で拒否する。

公開レベルは**公開量だけ**を決める。サーバー内部の整合性検証（`stateVersion` の連続性、独立Reducerによる `initialState` + 全差分 = `finalState` の一致）はレベルに関係なく全量で行う。`SUMMARY` だから検証が緩むことはない。

`DETAILED` では従来どおり、状態変更を `stateTransitions` へすべて含める。`unitSummaries` はレベルに関係なく間引かない。

## 状態差分

### StateTransitionResponse

```text
StateTransitionResponse {
  causedBySequence
  stateVersionBefore
  stateVersionAfter
  delta: BattleStateDeltaResponse
}
```

- `stateTransitions` は `stateVersionAfter` の昇順に並べる。
- 先頭の `stateVersionBefore` は0とする。
- 各要素の `stateVersionAfter` は `stateVersionBefore + 1` とする。
- 前要素の `stateVersionAfter` と次要素の `stateVersionBefore` は一致する。
- 状態変更のないイベントに要素を作らない。
- `causedBySequence` は状態変更を所有する主イベントの連番とする。

### BattleStateDeltaResponse

```text
BattleStateDeltaResponse {
  battle?
  addedUnits?
  units?
  actionQueue?
  exercise?
  formations?
}
```

```text
battle: {
  battleStatus?: ValueChange
  turnNumber?: ValueChange
  cycleNumber?: ValueChange
}

exercise: {
  totalScore?: ValueChange
  breakCount?: ValueChange
}
```

`exercise` は戦術演習と複合戦術演習だけで現れる（R-TEX-02／03、R-CEX-06）。

```text
addedUnits: BattleUnitStateResponse[]

formations: {
  ally?: { activeFormationNumber?: ValueChange, defeatedCount?: ValueChange }
  enemy?: { activeFormationNumber?: ValueChange, defeatedCount?: ValueChange }
}
```

`addedUnits` と `formations` は総力戦と複合戦術演習だけで現れる（R-TWR-03／04、R-CEX-04）。`addedUnits` は `FormationDeployed` が所有する差分で、出撃によって盤面へ加わったユニットの開始状態を、`BattleStateResponse.units` の要素と同じ完全な形（`battleUnitId`・`unitDefinitionId`・`side`・`formationNumber`・`formationPosition`・`coordinate`・HP・リソース・ステータスなど）で運ぶ。並びは `units` と同じ規則（陣営、編成番号、配置順）とする。`formations` は `FormationDeployed`（`activeFormationNumber`）と `FormationDefeated`（`defeatedCount`）が所有し、`BattleStateResponse.formations` の同名フィールドへ適用する。

```text
units: {
  [battleUnitId]: UnitStateDeltaResponse
}

actionQueue: {
  before: ActionReservationResponse[]
  after: ActionReservationResponse[]
}
```

`ValueChange` は `{ before, after }` とする。変更されていないプロパティは省略し、値がなくなったことを表す必要がある場合だけ `after: null` を使用する。

### UnitStateDeltaResponse

```text
UnitStateDeltaResponse {
  combatStatus?: ValueChange
  hp?: ValueChange
  hpMaximum?: ValueChange
  resources?: {
    ap?: ValueChange
    pp?: ValueChange
    extraGauge?: ValueChange
  }
  resourceMaximums?: {
    ap?: ValueChange
    pp?: ValueChange
    extraGauge?: ValueChange
  }
  combatStats?: {
    [statName]: ValueChange
  }
  shields?: {
    [shieldType]: ValueChange
  }
  subUnits?: EntityCollectionDelta
  effects?: EntityCollectionDelta
  markers?: EntityCollectionDelta
  cooldowns?: EntityCollectionDelta
  charge?: ValueChange
  baseCombatStats?: {
    [statName]: ValueChange
  }
}
```

`baseCombatStats` は戦術演習のブレイク強化（R-TEX-04、`UnitRevived` が所有）だけで現れる基礎戦闘ステータスの書き換え差分であり、通常戦闘では発生しない。

`resources` は `BattleUnitStateResponse.resources.{ap,pp,extraGauge}.current`（現在値）の差分、`resourceMaximums` は同じゲージの `.maximum`（上限）の差分であり、互いに独立に変化する（G-09／M7-002A・Issue #255、`MODIFY_RESOURCE_CAPACITY`）。

HPも同じく `hp`（`hp.current` の差分）と `hpMaximum`（`hp.maximum` の差分）に分かれる。Domain側ではHP上限は `MAXIMUM_HP` 戦闘中ステータス（`stateDelta.combatStats.maximumHp`）だが、`CombatStatsResponse` は `maximumHp` を持たず `hp.maximum` が公開上の置き場所であるため、差分も同じ場所へ運ぶ。`APPLY_STAT_MOD(MAXIMUM_HP)` と `MODIFY_RESOURCE_CAPACITY(resource: HP)` の両方がこの差分を生む。

`combatStats` は `BattleUnitStateResponse.combatStats` と同じキー集合だけを持ち、`maximumHp` は含まない（`hpMaximum` が運ぶ）。`criticalRate` / `affinityBonus` / `criticalDamageBonus` は `CombatStatsResponse` と同じくパーセントポイントで表す — 差分だけを比率のまま返すと、クライアントが `ValueChange.before` を現在値と突き合わせられない。

`EntityCollectionDelta` は次の形式とする。

```text
EntityCollectionDelta {
  added: object[]
  updated: Array<{ id, before, after }>
  removed: Array<{ id, before }>
}
```

配列位置に依存するJSON Patchは使用しない。`battleUnitId`、`effectInstanceId`、`skillDefinitionId` など安定したドメインIDで差分対象を識別する。

### 差分の適用

```text
reconstructedFinalState = apply(
  initialState,
  stateTransitions ordered by stateVersionAfter
)
```

`reconstructedFinalState` は `finalState` と一致しなければならない。クライアントはイベント配列ではなく `stateTransitions` を状態復元の正本として使用する。

1つの差分に複数の種別が含まれる場合は、`addedUnits` を最初に適用する（`units` 配列の規定の位置へ挿入する）。その後で `units`・`battle`・`actionQueue`・`exercise`・`formations` を適用する。`addedUnits` で加わったユニットは、同じ差分の `units` およびそれ以後の差分の対象になる。`addedUnits` が既存の `battleUnitId` を含むことはない。

## エラーレスポンス

### ErrorResponse

成功レスポンスとエラーレスポンスを同じ本文に混在させない。

```json
{
  "schemaVersion": 1,
  "error": {
    "code": "INVALID_COMMAND",
    "message": "The request contains invalid battle conditions.",
    "violations": [
      {
        "path": "/allyFormation/units/1/position",
        "ruleId": "FORMATION_POSITION_DUPLICATED",
        "message": "The position is already occupied."
      }
    ],
    "diagnosticId": "diag-01J..."
  }
}
```

### ErrorObject

| プロパティ     | 型     | 必須 | 説明                                                     |
| -------------- | ------ | ---- | -------------------------------------------------------- |
| `code`         | string | 必須 | クライアントが分岐に使用する安定したエラーコード。       |
| `message`      | string | 必須 | 人が読める概要。ロジック判定には使用しない。             |
| `violations`   | array  | 必須 | 個別違反。存在しない場合は空配列。                       |
| `diagnosticId` | string | 任意 | サーバーログと照合するID。内部情報そのものは公開しない。 |

### ViolationResponse

| プロパティ     | 型     | 必須 | 説明                         |
| -------------- | ------ | ---- | ---------------------------- |
| `path`         | string | 任意 | JSON Pointer形式の入力位置。 |
| `definitionId` | string | 任意 | 問題がある定義ID。           |
| `ruleId`       | string | 任意 | 違反規則ID。                 |
| `message`      | string | 必須 | 個別違反の説明。             |

`message` の文言は互換性契約にしない。クライアントは `code`、`ruleId`、`path` を使用する。

### ステータスコード対応

| HTTP                         | code                           | 使用条件                                     |
| ---------------------------- | ------------------------------ | -------------------------------------------- |
| `400 Bad Request`            | `MALFORMED_REQUEST`            | JSON構文不正、必須構造の欠落、型不正。       |
| `401 Unauthorized`           | `UNAUTHORIZED`                 | アクセスキーの欠落・不一致（下記「認証」）。 |
| `404 Not Found`              | `ENDPOINT_DISABLED`            | この配備では提供しない操作（Q-TEX-19）。     |
| `406 Not Acceptable`         | `NOT_ACCEPTABLE`               | 対応しないAccept指定。                       |
| `413 Content Too Large`      | `REQUEST_TOO_LARGE`            | リクエスト本文上限超過。                     |
| `415 Unsupported Media Type` | `UNSUPPORTED_MEDIA_TYPE`       | JSON以外のContent-Type。                     |
| `422 Unprocessable Content`  | `INVALID_COMMAND`              | 人数、配置、値域などCommand違反。            |
| `422 Unprocessable Content`  | `DEFINITION_NOT_FOUND`         | 指定された定義IDが存在しない。               |
| `429 Too Many Requests`      | `RATE_LIMIT_EXCEEDED`          | 配備環境の要求数または同時実行数上限。       |
| `500 Internal Server Error`  | `INVALID_DEFINITION`           | サーバーが保持するCatalog定義の不整合。      |
| `500 Internal Server Error`  | `INTERNAL_INVARIANT_VIOLATION` | 集約や状態復元の内部矛盾。                   |
| `502 Bad Gateway`            | `UPSTREAM_UNAVAILABLE`         | Worker（`apps/edge`）がAPIへ接続できない。   |
| `503 Service Unavailable`    | `CAPACITY_EXCEEDED`            | Worker Poolの待機キュー上限超過。            |
| `503 Service Unavailable`    | `EXECUTION_LIMIT_EXCEEDED`     | イベント数やPS深度など安全上限超過。         |
| `504 Gateway Timeout`        | `EXECUTION_TIMEOUT`            | サーバー期限までに完了しなかった。           |

`POST /api/v1/formation-stat-previews` は戦闘を実行しないため、この表のうち `400`・`401`・`406`・`413`・`415`・`422`・`500` だけを返す（`401` はアクセスキーを要求する配備のみ）。Worker Poolの容量・実行保護・期限に由来する `429`・`503`・`504` は構造上発生しない。

`404 ENDPOINT_DISABLED` を返し得るのは `POST /api/v1/tactical-exercise-evaluations`・`POST /api/v1/battle-evaluations`・`POST /api/v1/total-war-evaluations`・`POST /api/v1/combined-exercise-evaluations`・`POST /api/v1/tactical-exercise-previews`・`GET /api/v1/evaluation-environment` と、`replay` を指定した単発の4API（`POST /api/v1/battle-simulations`・`POST /api/v1/tactical-exercises`・`POST /api/v1/total-war-simulations`・`POST /api/v1/combined-exercise-simulations`）だけである。実装が無いのではなく設定で閉じているだけなので、有効な配備なら同じパスがそのまま動く。期限超過時、大量試行APIは `504` ではなく `200` の部分結果を返す（Q-TEX-18）——完了した試行を捨てないため。単発APIの再生は1試行だけを実行するので部分結果を持たず、通常の単発実行と同じく `504 EXECUTION_TIMEOUT` を返す。大量試行APIの期待revision不一致は `422 INVALID_COMMAND`（パス `/expectedCatalogRevision`／`/expectedEngineRevision`）で、戦闘を1回も開始しない。再生指定の識別情報の不一致も同じく `422`（パス `/replay/...`）で、戦闘を開始しない。

`DOMAIN_RULE_VIOLATION` は原因に応じて変換する。クライアント入力から生じた既知の違反は `422 INVALID_COMMAND`、事前検証後の予期しない不変条件違反は `500 INTERNAL_INVARIANT_VIOLATION` とする。

実装上、入力起因の違反はUseCaseが `DomainValidationError` を受けた時点で `INVALID_COMMAND` へ変換しており（`simulate-battle-use-case.ts`）、`DOMAIN_RULE_VIOLATION` を送出する経路は存在しない。HTTP境界の変換表（`error-response-mapper.ts`）はこのコードを `500 INTERNAL_INVARIANT_VIOLATION` と同じ扱いに固定した防御的なマッピングとして持つ。実経路が生まれた時点で 422 側の分岐を追加する（REL-004 / Issue #203）。

クライアント切断によるキャンセルでは接続自体が失われるため、レスポンスを返せない場合がある。サーバー内部からのキャンセルで返却可能なら `503 Service Unavailable` とし、`EXECUTION_CANCELLED` を使用する。

### 情報公開

エラーレスポンスへ次を含めない。

- スタックトレース
- ローカルファイルパス
- SQLやCatalogファイルの生データ
- 環境変数
- 未公開のスキル定義全体
- 乱数生成器の内部状態

詳細は `diagnosticId` とサーバー側ログで追跡する。

## バージョニング

### URLバージョン

互換性を壊すAPI契約変更はURLのメジャーバージョンを上げる。

```text
/api/v1/...
/api/v2/...
```

例外は、どの配備でも一度も公開されていないエンドポイントの契約を置き換える場合だけである。`POST /api/v1/tactical-exercise-evaluations` はIssue #891 で `/api/v1` のまま新契約へ置き換えた。当時は本番を含むすべての配備が `EVALUATION_ENDPOINT_ENABLED=false`（`404 ENDPOINT_DISABLED`）の既定で閉じており、旧契約の公開利用者がいなかったためである（上記「旧契約からの移行」）。互換性検査は緩めず、基準の `openapi/v1-baseline.json` を同じPRで再生成し、その差分をレビュー対象にした。本番で一度でも開いた後のエンドポイントには、この例外を適用しない。大量試行API（戦術演習・通常戦闘・総力戦）はその後本番で開いたので、今後の変更にはこの例外を使えない。

### schemaVersion

レスポンス本文とイベントdetailsのスキーマ版を `schemaVersion` で示す。v1開始時は1とする。

次は原則として後方互換な追加とする。

- 任意プロパティの追加
- 新しいイベント種別の追加
- 新しいエラーコードの追加
- 新しい列挙値の追加。ただし既存クライアントが未知値を扱えることを前提とする。
- 編成段階で弾かれていたため一度も公開されたことがない変種の追加。既存クライアントが受け取れたレスポンスの形が変わらないことが条件であり、そのために必須プロパティを任意へ緩める場合は、緩めた後も従来から公開されていた変種では常に存在することを併せて示す（REL-008 / Issue #263 の `MarkerStateResponse.sourceUnitId`。上記「Memory由来Markerの付与元」を参照）。
- 同じ理由で、Response Mapperが常に例外にしていたため一度も公開されたことがない変種の追加（REL-004 / Issue #203 の `CooldownStateResponse.setAtActionId`。上記「設定スコープを持たないクールタイム」を参照）。
- サーバーが常に値を返す**必須**プロパティの追加。既存クライアントは未知プロパティを読まないだけで壊れず、`required` は「このバージョンのサーバーが必ず返す」という保証を表す（`BattleSimulationResponse.unitSummaries`＝Issue #463、`FormationStatPreviewUnitResponse.enhancedBaseStats`＝Issue #490）。ただし下記「ローリングデプロイ中の可用性」の制約が付く。

#### ローリングデプロイ中の可用性

必須プロパティを追加しても既存クライアントは壊れないが、**新プロパティを使うクライアントは、そのプロパティが無い応答を受け取り得る**。APIとUIは別々にデプロイされ、切り替え中は新旧のサーバーインスタンスが混在するためである。

したがって新プロパティを消費する側は、次のどちらかを満たす。

- 不在を正常系として扱い、代替表示か機能の一時停止で応答する（応答全体を契約違反として捨てない）。
- API側のデプロイ完了後にリリースする。

`unitSummaries`（Issue #463 → UI側 #464）と `enhancedBaseStats`（Issue #490 → UI側 #491）はいずれも、API側を加算的変更として先行させ、UI側は不在への寛容化を含む後続Issueで消費する形を採っている。

次は破壊的変更としてAPIメジャーバージョンを検討する。

- 既存必須プロパティの削除・型変更
- 既存列挙値の削除・意味変更
- 座標系や割合単位の変更
- 差分適用規則の変更
- 既存イベント種別の意味変更

#### v1のまま行った破壊的変更（ログ方針刷新 / Issue #465）

上の原則に反して、次の3点はメジャーバージョンを上げずにv1のまま変更した。

1. `options.logLevel` の既定値を `DETAILED` から `SUMMARY` へ反転した。
2. 列挙値 `DIAGNOSTIC` を削除した（指定は `422 INVALID_COMMAND`）。
3. `SUMMARY` の応答から `events`・`stateTransitions` の中身と `finalState` を落とした（`finalState` は必須プロパティから任意へ）。

v2を切らずに行える判断の根拠は、このAPIの公開範囲が閉じていることである。既知のクライアントは本リポジトリのUIだけであり、UIは `logLevel` を常に明示送信し、Issue #464 で `finalState`・`events`・`stateTransitions` の欠落を受理できる状態を**先にデプロイ済み**である。したがって「既存クライアントが受け取れていた応答の形が壊れる」事態は発生しない。

この免除は公開範囲がこの前提を満たす間だけ有効である。第三者クライアントが現れた時点で、以後の同種の変更はv2を切って行う。

なお `apps/api/openapi/v1-baseline.json` はこの変更を反映して再生成した。互換性検査（`API-OPENAPI-022`）は再生成後のbaselineを基準に、これ以降の**意図しない**破壊的変更を検出し続ける。

#### v1のまま行った破壊的変更（攻撃前観測 / Issue #480）

`UnitBeingAttacked` の `details` から必須プロパティ `effectActionDefinitionId`・`hitIndex` を削除し、必須プロパティ `damageTypes`（ダメージ型の配列）を追加した。

`R-ATM-03`（攻撃前観測）でこのイベントの発行位置がヒット単位から「効果処理開始前・対象ごとに1回」へ変わり、発行時点ではどのEffectActionの何ヒット目かが定まらなくなったためである。値を捏造して欄だけ残すことはできない以上、削除以外の選択肢はない（`10_API設計.md` の原則では既存必須プロパティの削除は破壊的変更にあたる）。

v2を切らない根拠はIssue #465と同じで、既知のクライアントが本リポジトリのUIだけであり、そのUIはこのイベントの `details` を一切読んでいないことによる。同じくbaselineは再生成した。

## サイズ・タイムアウト・圧縮

### リクエストサイズ

編成入力自体は小さいため、実装ではJSON本文へ明示的な上限を設ける。具体値は配備環境で決めるが、上限超過はJSON解析前または解析中に `413` で拒否する。

ID文字列、配列要素、オブジェクト階層にも上限を設け、巨大文字列や未知プロパティでメモリーを消費させない。

### レスポンスサイズ

- 状態差分はイベントへ複製せず、`stateTransitionIndex` で参照する。
- 完全状態は `initialState` と `finalState` だけ返す。
- 中間状態は差分で返し、イベントごとの完全な `stateAfter` は返さない。
- 本文が1 KiB以上なら、`Accept-Encoding` に応じてgzipまたはbrで圧縮する。同じ優先度ならbrを選ぶ。圧縮しても展開後の本文は変わらない。
- リクエスト本文の圧縮（`Content-Encoding`）は受け付けない。
- ログを件数で途中切り捨てして成功扱いにしない。
- 実行前に正確な応答サイズを予測できないため、イベント総数などの実行保護で上限を管理する。

出力上限に達した場合は不完全な `200 OK` を返さず、`EXECUTION_LIMIT_EXCEEDED` とする。上限値はAPI契約ではなく運用設定とし、正常な99ターン戦闘を十分扱える値にする。

### タイムアウト

タイムアウトは次の順で整合させる。

```text
Battle実行期限 < HTTPサーバー期限 < リバースプロキシ期限
```

Battle実行期限を最も短くし、HTTP接続が強制終了される前に構造化エラーを返せる余地を確保する。期限切れをターン上限敗北として返してはならない。

クライアント切断を検出した場合はキャンセルシグナルを `SimulationExecutionContext` へ伝える。新しいトップレベル解決スコープや安全な内部処理境界で中断する。

## 同時実行とレート制限

戦闘はCPUとメモリーを長時間占有する可能性があるため、一般的な短時間APIとは別に同時実行数を制限する。

- 受付中と実行中の戦闘数を監視する。
- 利用者別の要求数上限は `429 RATE_LIMIT_EXCEEDED`、Worker Poolの容量不足は `503 CAPACITY_EXCEEDED` で拒否する。
- `Retry-After` を設定できる場合は設定する。
- あるリクエストのBattle、Observation、RandomSourceを別リクエストと共有しない。
- レート制限キーの選択は認証方式または配備環境で決める。

## セキュリティ境界

- リクエストからスキル式、PS条件式、任意コードを受け取らない。
- ユニット、スキル、メモリーはサーバー内Catalogの定義だけを使用する。
- 未知プロパティを拒否する。
- IDをファイルパスやSQLへ直接連結しない。
- JSONの深さ、配列長、文字列長を制限する。
- 最大の公開レベルである `DETAILED` のレスポンスにも内部例外や秘密情報を含めない。
- TLS終端は配備先（Cloudflare、Cloud Run）に委ねる。
- CORSはbrowser origin制御であり認証ではない。public APIへの直接requestは本文上限、timeout、bounded queueで保護する。
- 利用者の限定はアプリケーション層のアクセスキー（下記「認証」）で行う。

### 認証

APIを特定の利用者だけに使わせるため、利用者ごとに発行したアクセスキーを要求できる。

- 対象は `/api/v1/*` の全operation（Catalog一覧GETを含む）。`/health/*`・`/openapi.json`・CORS preflight（`OPTIONS`）は対象外とする。
- クライアントは `Authorization: Bearer <key>` を送る。auth-schemeの大文字小文字は区別しない。
- 欠落・不一致・`Bearer` 以外のschemeは `401 UNAUTHORIZED` とし、`WWW-Authenticate: Bearer` を付ける（OpenAPIでも401のresponse headerとして文書化する）。認証は `Accept` 判定（406）より先に行い、未認証requestへは `Accept` に関わらず401を返す。存在しないpathもroutingより前に401とし、エンドポイントの有無を明かさない。
- 401は共通の `ErrorResponse` で返し、許可originならCORS headerを付ける（UIがキー入力へ誘導できるようにする）。
- 有効なキーの集合は配備設定 `API_ACCESS_KEYS`（`11_インフラストラクチャ設計.md`「設定項目」）が持つ。未設定の配備では認証を行わない。productionはSecret Managerから注入する（同「アクセスキーの保管」）。
- キーにはラベルを付け、認証に通ったrequestのログへラベルと一致したroute pattern（`url`）を載せる。キー本体はログ・エラー本文のどちらにも出さない。
- OpenAPIでは `accessKey`（HTTP bearer）security schemeとして全 `/api/v1/*` operationへ宣言する。認証が無効な配備でも公開文書の形は変えない。

### CORS

別originのUIからAPIを呼ぶため、M4.5でCORSをAPI契約へ追加した。UIとAPIを同じホストで配信する本番ではbrowserからの呼び出しにCORSは要らないが、開発サーバーのUIから呼ぶために契約を残す。

- productionでは許可originを設定しない（全originを許可しない）。
- 開発originは環境設定で明示し、完全一致で判定する。
- 許可methodは `GET`、`POST`、`OPTIONS`。
- 許可request headerは `Content-Type`、`Accept`、`X-Request-Id`、`If-None-Match`、`Authorization`。
- 公開response headerは `X-Request-Id`、`Retry-After`、`ETag`。
- credentialsは許可しない。
- productionの既定を `*` にしない。
- `Origin`を持たないCLI/サーバー間requestは従来どおり処理する。

## API契約テスト

### 正常系

1. Catalog一覧が全Unit・Memoryを安定順で返す。
2. Catalog一覧の選択可否が同revisionの戦闘事前検証と一致する。
3. Catalog一覧が完全なSkill・EffectAction定義を含まない。
4. ETag一致の条件付きCatalog GETが304を返す。
5. 最小編成同士、ターン数1で `200` と完了結果を返す。
6. 各陣営5体、メモリー6件、ターン数99を受理する。
7. 同じユニット定義を複数枠へ指定し、異なる `battleUnitId` を返す。
8. `options` 省略時にDETAILEDイベントを返す。
9. 同時全滅で `ALLY_WIN` と `SIMULTANEOUS_DEFEAT` を返す。
10. 初期状態へ全差分を適用すると最終状態に一致する。
11. イベントの `stateTransitionIndex` が対応する原因連番と状態バージョンを参照する。
12. PP消費と同量のEX増加をイベントと状態差分から確認できる。
13. 重複なし効果の次点が `isEffective: false` で保持され、繰り上げ後にtrueになる。
14. 行動・ターン期間効果が付与スコープでは減らず、次回以降に失効する。

### 入力エラー

1. 不正JSONを `400 MALFORMED_REQUEST` で拒否する。
2. 必須値の `null`、数値文字列、小数ターンを拒否する。
3. 0体、6体、7件のメモリー、0・100ターンをそれぞれ拒否する。
4. 同じ陣営内の配置重複をJSON Pointer付きで返す。
5. 不明なユニット・メモリーIDを `422 DEFINITION_NOT_FOUND` で返す。
6. 未知プロパティを拒否する。
7. 対応しないContent-Type、Acceptをそれぞれ `415`、`406` で拒否する。

### ログレベルと障害

1. `options` を省略するとSUMMARYになり、`events` と `stateTransitions` が空で `finalState` を持たない。`result`・`initialState`・`unitSummaries` は完全に返す。
2. DETAILEDでも候補検出・除外の診断4種と内部秘密情報を返さない。
3. 廃止済みの `DIAGNOSTIC` を指定すると `422 INVALID_COMMAND`（`path: /options/logLevel`）を返す。
4. 実行保護上限到達時に不完全な成功結果を返さない。
5. タイムアウトを敗北へ変換しない。
6. 内部例外でスタックトレースを返さず、`diagnosticId` を返す。
7. すべてのレスポンスに同じ `X-Request-Id` を返す。

### CORS

1. 許可したoriginのCatalog GETと戦闘POSTにCORS headerを返す。
2. JSON POSTのpreflightを成功させる。
3. 許可していないoriginへCORS headerを返さない。
4. `X-Request-Id`、`Retry-After`、`ETag`をbrowserから参照できる。
5. `Origin`なしの既存API contract testとCLI requestを壊さない。

## OpenAPIへの反映

実装時には本書を正本としてOpenAPI 3.0.3文書を作成し、次を自動検証する。

- リクエスト・レスポンスの必須項目と値域
- `additionalProperties: false` による未知プロパティ拒否
- 列挙値
- 正常・エラーのステータスコード
- イベント共通エンベロープ
- イベントdetailsの種別ごとのスキーマ
- API例と実レスポンスの契約一致
- Catalog一覧の200/304と戦闘POSTのcache header差異
- CORS preflightと公開header

ドメインクラスからOpenAPIスキーマを直接生成しない。外部DTOの変更がドメインモデルへ波及しない境界を維持する。

戦術演習エンドポイントの追加は既存契約への加算的変更とする。実装時にはOpenAPI baseline（`apps/api/openapi/v1-baseline.json`）を再生成し、互換性検査で破壊的変更が検出されないことを確認する。編成ステータスプレビューエンドポイントの追加も同じ扱いとする。
