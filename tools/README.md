# tools

ローカル専用のPython分析ツール群。[uv](https://docs.astral.sh/uv/) の workspace として、
共通ライブラリ1つと形式ごとのラボ3つを持つ。

| パッケージ                         | import名          | 役割                                                                                                                                           |
| ---------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| [`common/`](common/)               | `mlgg_lab_common` | 陣営に依らない編成・育成モデル、手持ちデータ・ドラフト・編成ライブラリ・Catalog、記述統計、評価APIの実行・保存・再開、固定相手の探索の共通基盤 |
| [`exercise-lab/`](exercise-lab/)   | `exercise_lab`    | 戦術演習・複合戦術演習の入力・演習固有統計・入力補助と評価のCLI（`exercise-lab`）                                                              |
| [`battle-lab/`](battle-lab/)       | `battle_lab`      | 通常戦闘の対戦入力（両陣営の編成・規定ターン数）・形式固有の検証・集計と評価のCLI（`battle-lab`）                                              |
| [`total-war-lab/`](total-war-lab/) | `total_war_lab`   | 総力戦の対戦入力（両陣営の編成列・出撃順）・形式固有の検証・集計と、評価・編成の探索のCLI（`total-war-lab`）                                   |

戦闘処理・ステータス計算・育成計算・最終的な編成合法性の判定はAPI（`apps/api/`）の責務であり、
ここでは再実装しない。ラボが持つのは入力の読み込み・育成情報の適用・事前検証と、APIの
リクエストへの変換だけである。事前検証を通っても、最終的に受理するかはAPIが決める。

このディレクトリは pnpm workspace にも CI 品質ゲートにも属さない（後述）。

## セットアップ

uv と Python 3.12 以上が要る。venv と lockfile は workspace に1つずつ（`tools/.venv`・
`tools/uv.lock`）。

```bash
cd tools
uv sync --locked --all-packages
```

ラボのディレクトリ（`tools/exercise-lab/` など）の中から `uv run ...` しても、同じ
workspace の venv を使う。以前の `tools/exercise-lab/.venv` は使われなくなる（不要なら手で消してよい）。

## 依存の向き

```text
exercise-lab ──┐
battle-lab ────┼──▶ mlgg-lab-common
total-war-lab ─┘
```

- 各ラボは `mlgg-lab-common` へ明示的に依存する。common からラボへ、ラボ同士の依存は持たない。
- 各パッケージは自分がimportするライブラリをすべて実行時依存に書く。workspace の venv には
  全パッケージの依存が入っているので、宣言漏れはテストが通っても気づけない。
- 統計用の `numpy` は common の追加依存 `statistics`（`mlgg-lab-common[statistics]`）に分けてある。
  UI統計の参照実装を使わないラボ（通常戦闘）へは持ち込まない。学習・探索の重いライブラリは置かない。
- total-war-lab は、総当たりの均衡の計算に使う `numpy` を自分の依存として宣言する（`statistics` は使わない）。
- 整数計画に使う `scipy` は exercise-lab だけの依存で、`search stat-plans`・`search repair`・`search combine` を実行したときにだけ読み込む。
- コマンド用の `typer` / `rich` は common の追加依存 `cli`（`mlgg-lab-common[cli]`）に分けてある。
  `mlgg_lab_common.cli` だけが使い、集計・出力（`reporting`）はこれらに依存しない。
- CLIのコマンド名はラボ名を接頭辞にする（`exercise-lab` / `battle-lab` / `total-war-lab`）。workspace は1つの venv へ全ラボの
  コマンドを入れるため、共通名だと後から入ったラボのコマンドが黙って上書きする。

境界は2段で確かめる。

- `tests/test_package_boundaries.py` — ソースのimportと `pyproject.toml` の宣言を突き合わせる
  （宣言漏れ・common→ラボ・ラボ同士の依存・コマンド名の衝突）
- `scripts/check-isolated-installs.sh` — パッケージごとに使い捨ての venv を作り、宣言した依存
  だけで実際にインストール・importできるかを見る（`uv.lock` の版に固定する）

## 入力の流れ

```text
対戦入力ファイル（YAML） / UIドラフト / 編成ライブラリ
  + 手持ちデータ（mlgg:player-data）
  + Catalog
    → 読み込み → 手持ちデータの適用 → 共通・形式別の検証 → 解決済みの対戦入力
```

解決済みの対戦入力（`Resolved*Input`）は、実際に評価する編成・育成条件を自己完結で持つ。
`to_request()` でAPIの対戦条件部分（`options` を除く）を作り、`dump_*` / `load_*` でJSONへ
往復できる。元ファイルを読み直さずに確認・再読み込みでき、再読み込み後も送信内容は変わらない。
元ファイルのパス・警告・検証に使ったCatalogの版は `provenance` に対戦条件とは別に残す。

意味の保持:

- ユニット・メモリー・総力戦と複合戦術演習の編成は書いた順のまま送り、並べ替えない。
- 強化指定の省略（`academyLevels` なし、`gears` 未記入）と空の指定（`academyLevels: {}`、`gears: []`）を区別する。
- 編成ライブラリのユニットには、育成のうち `gears` だけを任意で書ける。書いたギアは手持ちデータより優先し、`gears: []` は
  ギアなし、書かなければ手持ちデータに従う。`level`・`rank`・`module` と、同じ能力のギア4個以上は、参照したときにエラーになる。
  ギアの強化計算には学園レベルが要るので、手持ちデータを当てない陣営で参照すると、ギアを捨てずにエラーにする。
- 参加枠は定義IDではなく `(side, formationNumber, unitIndex)` で区別する（同じユニットを複数枠へ
  置ける・総力戦と複合戦術演習の再登場があるため）。評価APIの試行結果と同じ組である。
- 値はAPIの単位で持つ。手持ちデータのモジュール補正（パーセント表記）は取り込み時に1回だけ小数へ
  変換し、適用済みの編成へもう一度適用しても変わらない。

| 形式         | ラボ            | 対戦条件                             | 形式固有の検証                                                                                                                 |
| ------------ | --------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| 戦術演習     | `exercise-lab`  | 味方編成・演習対象（敵1体と配置）    | 敵ちょうど1体・敵メモリーなし・敵は `EXERCISE_ENEMY`（R-TEX-01／11）                                                           |
| 複合戦術演習 | `exercise-lab`  | 味方の編成列（出撃順）・固定編成のID | 1～3編成・1編成内の重複禁止（別編成への再登場は可）・固定編成がCatalogにある（R-CEX-01）・同じユニットは全編成で同じ育成とギア |
| 通常戦闘     | `battle-lab`    | 両陣営の編成・規定ターン数           | ターン数1～99（R-FRM-05）・両陣営 `PLAYABLE`（R-TEX-11 #3）                                                                    |
| 総力戦       | `total-war-lab` | 両陣営の編成列（出撃順）             | 各1～3編成・1編成内の重複禁止（別編成への再登場は可）（R-TWR-01）                                                              |

## データの置き場所

```text
tools/
  data/                                  # 個人データ・生成物（gitignore 済み）
    inputs/
      drafts/                            # UIから取り出した編成JSON
      formations/                        # 編成YAML（編成ライブラリ。import-draft か search export-formation で作る）
      player-data/                       # UIから取り出した育成JSON
    predictions/<id>/                    # 総力戦の相手の予測（`total-war-lab opponent predict`）
    environments/<id>/evaluations/       # 総力戦の編成プールの総当たり（`total-war-lab environment run`）
    accounts/<id>/                       # 総力戦の仮想アカウント（`total-war-lab account generate`）
    leagues/<id>/                        # 総力戦の立案AI同士の対戦（`total-war-lab league init`）
    guides/<name>/                       # 試している知識・作戦の写し（承認されるまで Skill へは入れない）
    evaluations/
      <evaluation-id>/
        manifest.json                    # 実行概要（確認用の写し）
        evaluation.sqlite3               # 計画・入力・要求履歴・結果の正本
        evaluation.sqlite3.lock          # 実行中だけ保持する排他ロック（ファイルは残ってよい）
  .schema/                               # 各ラボの `schema` の生成物（gitignore 済み）
  exercise-lab/configs/                  # 演習の設定・共有サンプル
  battle-lab/configs/                    # 通常戦闘の設定・共有サンプル
  total-war-lab/configs/                 # 総力戦の設定・共有サンプル
```

- `configs/` は `*.example.yaml`（共有サンプル）だけを追跡し、個人の設定は gitignore してある。
  テストの fixture は各パッケージの `tests/` にある。どちらも個人ファイルなしで動く。
- `data/inputs/` は**推奨の置き場所であって必須ではない**。従来の置き場所
  （`exercise-lab/local_storage/`・`exercise-lab/configs/formations/`）もそのまま入力パスに使える。
  `exercise-lab formations` の既定は tools ルート基準の `data/inputs/formations/` である。
- `data/inputs/`（入力の整理）と `data/evaluations/`（実行ごとの保存）は別の責務である。評価実行は
  計画を作った時点の入力をDBへ写すので、`data/inputs/` を後から書き換えても実行中の評価は変わらない。

### エディタ補完（`<lab> schema`）

各ラボの `schema` コマンドが、Catalog から実IDを enum に焼いた JSON Schema を `tools/.schema/` へ書き出す。
出力先は実行場所に依らない（カレントディレクトリから上へ uv workspace のルートを探す）。workspace の外で
実行するときは `--out` で指定する。形式ごとに内容が変わるSchemaは形式の接頭辞付きの名前で出すので、
全ラボを同じ出力先で実行しても上書きし合わない。

```bash
uv run exercise-lab schema      # 共通 + 戦術演習・複合戦術演習
uv run battle-lab schema        # 共通 + 通常戦闘
uv run total-war-lab schema     # 共通 + 総力戦
```

| 生成物（`tools/.schema/`）                | 出すコマンド    | 対象YAML                                                               |
| ----------------------------------------- | --------------- | ---------------------------------------------------------------------- |
| `formation-library.schema.json`           | 全ラボ          | 編成ライブラリ1件（`data/inputs/formations/`）                         |
| `<形式>.evaluation.schema.json`           | 各ラボ          | 評価設定（`format` を形式ごとに固定）                                  |
| `exercise.match.schema.json`              | `exercise-lab`  | 演習の編成定義（`ally` + `enemy`）                                     |
| `exercise.search.schema.json`             | `exercise-lab`  | 演習の探索設定（`exercise-lab search` の `evaluation.yaml`）           |
| `combined-exercise.match.schema.json`     | `exercise-lab`  | 複合戦術演習の対戦入力（`encounterId` / `allyFormations`）             |
| `combined-exercise.search.schema.json`    | `exercise-lab`  | 複合戦術演習の探索設定（`encounter` / `starts`）                       |
| `exercise.proposals.schema.json`          | `exercise-lab`  | 演習の探索の変更案（JSON。`search try`・`search propose` など）        |
| `combined-exercise.proposals.schema.json` | `exercise-lab`  | 複合戦術演習の探索の変更案（JSON）                                     |
| `battle.match.schema.json`                | `battle-lab`    | 通常戦闘の対戦入力（`allyFormation` / `enemyFormation` / `turnLimit`） |
| `total-war.match.schema.json`             | `total-war-lab` | 総力戦の対戦入力（`allyFormations` / `enemyFormations`）               |
| `total-war.search.schema.json`            | `total-war-lab` | 総力戦の探索設定（`opponents`・`opponentsFile` / `starts`）            |
| `total-war.proposals.schema.json`         | `total-war-lab` | 総力戦の探索の変更案（JSON）                                           |
| `total-war.record.schema.json`            | `total-war-lab` | 総力戦の対戦記録（`data/inputs/total-war-records/`）                   |
| `total-war.prediction.schema.json`        | `total-war-lab` | 相手の次の編成の予測の設定（`total-war-lab opponent predict`）         |
| `total-war.environment.schema.json`       | `total-war-lab` | 編成プールの総当たりの設定（`total-war-lab environment run`）          |
| `total-war.accounts.schema.json`          | `total-war-lab` | 仮想アカウントの設定（`total-war-lab account generate`）               |
| `total-war.league.schema.json`            | `total-war-lab` | 立案AI同士の対戦の設定（`total-war-lab league init`）                  |
| `total-war.league-review.schema.json`     | `total-war-lab` | 対戦から分かったこと（`total-war-lab league review`）                  |

`<形式>` は `exercise` / `combined-exercise` / `battle` / `total-war`。

このリポジトリでは、YAML ファイルの先頭にあるコメントと空行のブロックに、行頭から
`# yaml-language-server: $schema=<YAMLからの相対パス>` と書く。相対パスは `tools/.schema/` の生成物を
指す。YAML Language Server がこの Schema を使って ID を補完・検証する。

```yaml
# tools/data/inputs/formations/<id>.yaml
# yaml-language-server: $schema=../../../.schema/formation-library.schema.json
# tools/<lab>/configs/*.yaml
# yaml-language-server: $schema=../../.schema/battle.match.schema.json
```

`exercise-lab import-draft` は、書き出し先から数えたパスで `## yaml-language-server: $schema=...` を付ける。
補完を有効にするには `#` を1つ外す。

Schema 参照の保証範囲は、Git で追跡する全 YAML の先頭コメントブロックにある、この2つの書式に限る。
`tests/test_schema_directives.py` は、参照が YAML ファイルの位置から `tools/.schema/` 配下の生成ファイル名に
解決されることを検査する。

Schemaはローダーの受理条件をすべては表さない（配置の重複・総力戦と複合戦術演習の編成内のユニット重複は表せず、読み込み時に落ちる）。**Catalog を更新したら作り直す。**

### 入力の運用

1. 編成: UIで配置 → DevTools で `copy(localStorage.getItem("mlgg:last-draft:exercise"))`
   （通常戦闘は `mlgg:last-draft`、総力戦は `mlgg:last-draft:total-war`）→ `data/inputs/drafts/<名前>.json`
   として保存 → `exercise-lab import-draft data/inputs/drafts/<名前>.json --library -o data/inputs/formations/<id>.yaml`
   で編成YAMLにする（通常戦闘・総力戦のドラフトは評価設定の `draft:` からそのまま読める）
2. 育成: `copy(localStorage.getItem("mlgg:player-data"))` の中身を
   `data/inputs/player-data/player-data.json` へ**そのまま**保存する（YAML変換・手での書き換えは不要）
3. 評価設定（後述）から、編成YAML・育成JSON・対戦条件・試行条件を参照する

### 既存データの移行

従来の置き場所にある入力を `data/inputs/` へ写す。元ファイルは消さず、同名のファイルは上書きしない
（同じ内容なら何もせず、違う内容なら衝突として報告する）。JSONは中身で育成JSONかドラフトかを見分ける。

```bash
cd tools
uv run python -m mlgg_lab_common.inputs.migration            # 計画だけを表示する
uv run python -m mlgg_lab_common.inputs.migration --apply    # 写して、移行前後の解決結果の一致を検証する
```

| 移行元                                   | 写し先                     |
| ---------------------------------------- | -------------------------- |
| `<lab>/local_storage/**/*.json`（育成）  | `data/inputs/player-data/` |
| `<lab>/local_storage/**/*.json`（編成）  | `data/inputs/drafts/`      |
| `exercise-lab/configs/formations/*.yaml` | `data/inputs/formations/`  |

従来の設定ファイル（`exercise-lab/configs/*.yaml`）は編成ライブラリをIDで参照し、ファイルパスを
持たないので書き換えは要らない。写した後で `--formations-dir` / `formationsDir` を新しい置き場所へ
向ければよい。

## 評価の実行（共通基盤）

評価API（`POST /api/v1/tactical-exercise-evaluations`・`/battle-evaluations`・`/total-war-evaluations`）の
分割実行・保存・再開は
`mlgg_lab_common` の共通基盤が持ち、各ラボは「評価設定のケース1件 → 解決済み入力」だけを持つ。

```text
評価設定（YAML）
  → 各ラボで入力を解決（編成YAML・ドラフト + 育成JSON）
  → 試行計画（解決済み入力・送信する対戦条件・参加枠・seed・試行番号）を確定
  → data/evaluations/<id>/evaluation.sqlite3 へ保存
  → 結果の無い試行を上限に合わせて分割して送信 → 応答を検証・保存 → 繰り返す
```

| モジュール            | 役割                                                               |
| --------------------- | ------------------------------------------------------------------ |
| `api.contracts`       | 要求・応答の型、形式ごとの契約（試行の型・既定の上限）、応答の検証 |
| `api.client`          | HTTP通信（`Authorization: Bearer`）と失敗の分類                    |
| `api.retry`           | 読み取りの再送（待って同じ要求を送り直す）と、待つことの知らせ     |
| `evaluation.config`   | 評価設定の読み込み（パスは設定ファイル基準）と計画の作成           |
| `evaluation.plan`     | 試行計画の作成・検証                                               |
| `evaluation.identity` | 対戦条件・試行・観測値の識別（ハッシュ）                           |
| `evaluation.batching` | 要求の分割                                                         |
| `evaluation.budget`   | 計画・送信・完了の件数と送信予算                                   |
| `evaluation.runner`   | 実行・部分応答・再送・停止・再開                                   |
| `storage.repository`  | 保存・検索のインターフェース                                       |
| `storage.sqlite`      | SQLite実装                                                         |
| `storage.migrations`  | DB保存形式のバージョンと移行                                       |
| `storage.layout`      | 評価実行のディレクトリと `manifest.json`                           |

| `reporting.snapshot` | 評価実行のDBの読み出し（APIへ接続しない） |
| `reporting.status` | 計画・送信・完了・未完了・予算・停止理由 |
| `reporting.summary` | ケース別の記述統計（形式固有の集計は各ラボの `analysis.py`） |
| `reporting.export` | JSONL / CSV / JSON の出力 |
| `statistics.summary` | 要約統計・件数と比率・分布（標準ライブラリだけ） |
| `cli` | 各ラボの評価コマンドの共通部（追加依存 `cli`: typer・rich） |

## 評価コマンド

各ラボの入口（`exercise-lab` / `battle-lab` / `total-war-lab`）に同じコマンドがある。devサーバーは
`apps/api/` で `EVALUATION_ENDPOINT_ENABLED=true mise run dev` のように評価APIを有効にして起動する。

| コマンド                                     | 役割                                                          | APIへの接続 |
| -------------------------------------------- | ------------------------------------------------------------- | ----------- |
| `evaluate <評価設定>`                        | 入力を解決し、計画をDBへ保存して実行する                      | する        |
| `resume <評価実行>`                          | 保存済み計画の結果の無い試行を実行する                        | する        |
| `status <評価実行> [--json]`                 | 計画・送信・完了・未完了の件数、予算、失敗の内訳、停止理由    | しない      |
| `summarize <評価実行> [--case ID]… [--json]` | ケース別の記述統計                                            | しない      |
| `export <評価実行> [--out DIR]`              | `trials.jsonl` / `trials.csv` / `summary.json` / `cases.json` | しない      |

`<評価実行>` は `data/evaluations/<evaluation-id>`（DBファイルそのものを渡してもよい）。他の形式の評価実行は
開かない（`battle-lab` で総力戦のDBを開くと入力エラー）。`exercise-lab` は戦術演習と複合戦術演習の両方を
扱い、評価設定の `format`（保存後は評価実行の形式）で見分ける。

| オプション              | コマンド              | 内容                                                                         |
| ----------------------- | --------------------- | ---------------------------------------------------------------------------- |
| `--evaluations-dir DIR` | `evaluate`            | 保存先。省略時は評価設定の `output.evaluationsDir`（どちらも無ければエラー） |
| `--evaluation-id ID`    | `evaluate`            | 評価実行のID。省略時は日時から作る。既にあるIDはエラー（上書きしない）       |
| `--plan-only`           | `evaluate`            | 計画を保存するだけで送らない（後で `resume`）                                |
| `--max-requests N`      | `evaluate` / `resume` | この実行で送る要求の数の上限（送信予算とは別）                               |
| `--access-key KEY`      | `evaluate` / `resume` | アクセスキー。環境変数 `MLGG_LAB_ACCESS_KEY` でも渡せる。保存しない          |
| `--target NAME`         | `evaluate` / `resume` | この実行で使う接続先（「接続先の切り替え」）。省略時は `api.defaultTarget`   |

実行中は要求ごとに「新規完了」「完了した固有試行数/計画試行数」「送信試行数（再送・未完了分を含む）」を
1行ずつ出し、終わると停止理由を出す。`resume` は保存済みの計画（対戦条件・seed・試行番号・接続先の一覧・
要求上限・予算）をそのまま使い、評価設定・編成YAML・育成JSONを読み直さない。接続先の一覧や予算を変えたい
ときは評価設定を直して新しい評価実行を作る（段階2の契約で、再開時に変えられるのは、一覧のどの接続先を使うか・
要求数の上限・アクセスキーだけ）。

### 接続先の切り替え

`api`（探索では `execution.api`）に名前付きの接続先を並べると、実行ごとに `--target <名前>` で選べる。

```yaml
api:
  defaultTarget: local # --target を省いたときの接続先。省略時は local
  targets:
    local: { baseUrl: "http://localhost:3000" }
    production:
      baseUrl: "https://muvluvgg.yamamotech.com"
      maxRunsPerRequest: 20
      sendAccessKey: true
```

| 接続先のキー                               | 内容                                                                          |
| ------------------------------------------ | ----------------------------------------------------------------------------- |
| `baseUrl`                                  | 必須                                                                          |
| `maxCasesPerRequest` / `maxRunsPerRequest` | 1要求あたりの上限。省略時は形式ごとのAPI既定値                                |
| `maxConcurrentRequests`                    | 応答を待たずに重ねて送る要求の数（1〜100）。省略時は1（1件ずつ）              |
| `timeoutSeconds`                           | 省略時は120秒                                                                 |
| `sendAccessKey`                            | `true` の接続先にだけアクセスキーを送る。省略時は、環境変数にあっても送らない |

- **途中で替えてよい:** 試行の結果は Catalog とエンジンの版・seed・試行番号で決まり、接続先には依らない。版が同じなら、
  評価の途中でも別の接続先で `resume` でき、残りの試行だけを送る。
- **版が違えば止まる:** 結果を保存せずに `ENVIRONMENT_MISMATCH` で止まり、接続先の名前と、違っている版（記録した値と
  接続先の値）を出す。版が同じ接続先を選び直せば続けられる。
- **記録:** 要求ごとに、送った接続先の名前とURLを残す。`status` に接続先ごとの要求・送信試行・新規完了の数が出る
  （探索なら `status <searchDir>/evaluations/round-00001`）。集計・比較の扱いは変わらない。
- **`baseUrl` を直接書く形:** これまでどおり使える（1つの接続先だけを使い、渡されたアクセスキーは必ず送る）。`targets` とは
  混ぜられない。この形の設定や、`targets` が無かった頃に作った評価実行・探索では、`--target` は名前に関係なく入力エラーに
  なり、何も送らない。付けなければ、保存された接続先で今までどおり動く。切り替えたいときは、`targets` を書いた設定で
  作り直す。

### 要求を重ねて送る

`maxConcurrentRequests` を2以上にすると、応答を待たずに次の要求も送る。評価の `evaluate`・`resume` と、探索のラウンドで
効く。複数の worker を持つサーバーなら、その分だけ早く終わる。

```yaml
api:
  targets:
    local: { baseUrl: "http://localhost:3000", maxConcurrentRequests: 7 }
```

- **結果は変わらない:** 試行の結果は seed・試行番号・版で決まる。同じ試行を同時に2回送ることもない。
- **目安:** 接続先の worker 数と CPU 数の小さい方まで。APIの worker の数は `WORKER_MAX_THREADS` で決まる（既定は CPU 数の
  1.5倍）。超えた分は速くならず、待ちが `timeoutSeconds` を超えたり、順番待ちの上限（`WORKER_MAX_QUEUE`）で断られたり
  すると、送り直しで送信予算を使う。本番は worker 2・順番待ち1件までなので、書かずに1件ずつ送る。
- **1要求の大きさ:** 計画の試行数を同時数で割った数より `maxRunsPerRequest` が大きいと、要求が少なくて重ならない。
- **最初の1件:** 実行環境（版）が確定するまでは1件だけ送る。版の違うサーバーへまとめて送らないため。確定した後は、再開や
  探索の次のラウンドの最初から重ねる。要求には確定した版を付けるので、版の違うサーバーは1試行も実行せずに断る。ただし、
  断られた要求も送信予算には数えるため、最大で同時に送った数の要求ぶんが減る。
- **予算:** 送る前に確保するので、送信中の分を含めて上限を超えない。
- **失敗したとき:** 通信断・混雑なら、送信中の応答がそろうのを待ってから間隔を空け、まず1件だけ送り直す。通れば元の数へ
  戻す。同時に送った分の失敗は、まとめて1回と数える。
- **止まるとき:** 新しい要求を出さず、送信中の応答を保存してから止まる。Ctrl-C や予期しない例外でも同じで、待っている間に
  Ctrl-C を押すと待たずに止まる（送信中だった要求は、次の `resume` で送り直す）。応答を保存している間の Ctrl-C は、その
  保存を終えてから受け取る。
- `maxConcurrentRequests` は計画・探索に保存する。作成済みのものは1件ずつのままで、変えるには作り直す。

### 終了コード

| コード | 意味                                                                                                                             |
| ------ | -------------------------------------------------------------------------------------------------------------------------------- |
| 0      | 成功。`evaluate` / `resume` はすべての試行が完了した                                                                             |
| 1      | 入力・設定・保存先の問題（評価設定の誤り、入力ファイルが無い、評価実行が無い、形式が違う、同じ評価実行を別のプロセスが実行中等） |
| 2      | コマンドの使い方の誤り                                                                                                           |
| 3      | 送信予算（`BUDGET_EXHAUSTED`）・要求数の上限（`REQUEST_LIMIT_REACHED`）で止まった。`resume` で続く                               |
| 4      | 通信・実行・応答・実行環境の問題で止まった（その他の停止理由。`status` で内容を確かめる）                                        |
| 130    | Ctrl-C で中断した。保存済みの結果は残り、`resume` で続く                                                                         |

戦闘結果としての敗北・引き分け・低スコアはエラーではなく、終了コードに影響しない。逆に通信失敗・
実行エラー・未完了は観測結果にならず、`status` の「失敗の内訳」と未完了件数にだけ現れる。

### 操作の流れ（入力準備 → 実行 → 中断/再開 → 集計 → 出力）

```bash
cd tools
# 1. 入力を用意する（「入力の運用」）。演習ドラフトの味方を編成ライブラリにして match YAML から
#    { library: my-team } で参照する。通常戦闘・総力戦のドラフトは評価設定の draft: でそのまま読める。
exercise-lab import-draft data/inputs/drafts/my-team.json --library -o data/inputs/formations/my-team.yaml
cp ~/Downloads/player-data.json data/inputs/player-data/player-data.json   # UIの育成JSONをそのまま

# 2. 評価設定を書く（サンプルを写す。configs/*.yaml はサンプル以外 gitignore 済み）。
cp battle-lab/configs/evaluation.example.yaml battle-lab/configs/my-study.yaml

# 3. 実行する。止まったら（予算・Ctrl-C・通信断）status で理由を見て resume する。
uv run battle-lab evaluate battle-lab/configs/my-study.yaml --evaluation-id my-study
uv run battle-lab status data/evaluations/my-study
uv run battle-lab resume data/evaluations/my-study

# 4. 集計・出力する（APIへ接続しない。何度でも作り直せる）。
uv run battle-lab summarize data/evaluations/my-study
uv run battle-lab export data/evaluations/my-study       # → data/evaluations/my-study/exports/
```

総力戦は `total-war-lab`、戦術演習と複合戦術演習は `exercise-lab` で同じ手順になる。

### 記述統計（`summarize`）

保存済みの完了結果だけから計算する。新しい試行・API呼び出しは発生しない。

- **ケース別**に出す。異なる相手・条件のケースを合算しない。各ケースに対戦条件（送信順のユニットID・
  メモリー数）・標本数（完了した固有試行数）・計画数・未完了数を添え、全体に実行環境
  （catalog / engine / seedDerivation）と最後の停止理由を添える。
- 未完了・通信失敗・実行エラーは標本に入れない（敗北・スコア0にしない）。完了0件のケースは「集計対象なし」
  （JSONでは `statistics: null`）と表示し、平均・比率を0で埋めない。
- 比率の分母はそのケースの完了した固有試行数。

| 形式         | 表示                                                                                                                                                                                  |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 共通         | 終了理由（`completionReason`）ごとの件数・比率                                                                                                                                        |
| 戦術演習     | スコアの要約、ブレイク回数の要約と回数ごとの分布                                                                                                                                      |
| 複合戦術演習 | 合計スコアの要約、「5回のうちのベスト」の期待値、ブレイク回数の要約と分布、編成ごとのスコア・生存ターン・終わり方（全滅の割合）・ブレイク回数                                         |
| 通常戦闘     | 勝敗（`ALLY_WIN` / `ALLY_LOSE`）の件数・比率、完了ターンの要約と分布                                                                                                                  |
| 総力戦       | 勝敗・引き分け（`DRAW` は独立した結果）の件数・比率、撃破した/された編成数の分布、編成対戦の数の分布、編成対戦（味方×敵の編成番号）が現れた試行数、参加枠ごとの出撃試行数、完了ターン |

要約は「平均・中央値・標準偏差・最小・最大・p05・p25・p75・p95・件数」。分位点は線形補間
（`numpy.percentile` の既定と同じ。UIの統計表示と同じ定義）、標準偏差は不偏（n−1）で標本1件なら無し。
総力戦は勝ち抜き戦全体を1試行とし、編成対戦（`stages`）を独立した試行として数えない（編成対戦の比率も
分母は試行数）。複合戦術演習も全編成の戦闘全体を1試行とし、編成ごとの成績の分母は試行数である。定義は `mlgg_lab_common/statistics/summary.py` と各ラボの `analysis.py` にあり、
`summary.json` の `definitions` にも載る。集計の定義を変えたら `FormatAnalyzer.statistics_version` を上げる。

勝率・平均スコアは観測結果の要約であり、ここから順位づけ・候補の採否・追加試行は導かない（目的関数・
探索は「対話型の探索」が持つ）。

### エクスポート（`export`）

SQLiteが正本で、出力は同じDBから何度でも同じバイト列で作り直せる派生物（生成時刻を持たない）。
既定の出力先は `<評価実行>/exports/`。出力形式の版は `EXPORT_FORMAT_VERSION`（現在1）。

| ファイル       | 内容                                                                                                                                                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `trials.jsonl` | 完了した試行1件につき1行。`observation` はAPIの試行オブジェクトそのもの（ユニット集計・総力戦の `stages`・`defeatedFormationCounts`・`deployed` / `reappearance`、演習の `allyUnitBreaks`、複合戦術演習の `stages`・`appearanceNumber` 等を含む） |
| `trials.csv`   | 同じ試行の主要項目の表                                                                                                                                                                                                                            |
| `summary.json` | `summarize --json` と同じ記述統計、出所（評価実行ID・保存形式・実行環境）、各ファイルの説明と列定義                                                                                                                                               |
| `cases.json`   | ケースごとの送信した対戦条件（`matchRequest`）・解決済み入力（`input`）・試行番号・完了/未完了の番号                                                                                                                                              |

`trials.jsonl` の各行のキー: `exportFormatVersion`・`evaluationId`・`format`・`contractId`・`caseId`・
`runIndex`・`matchFingerprint`・`trialKey`・`seed`・`catalogRevision`・`engineRevision`・
`seedDerivationVersion`・`observation`。

`trials.csv` の列（左から）:

| 列                                                                                                                                        | 形式                   | 内容                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------ |
| `evaluation_id`・`case_id`・`run_index`                                                                                                   | 共通                   | 元の評価実行・ケース・試行番号                                                             |
| `match_fingerprint`・`trial_key`・`seed`                                                                                                  | 共通                   | 対戦条件（`cases.json` と対応）・試行の識別                                                |
| `catalog_revision`・`engine_revision`・`seed_derivation_version`                                                                          | 共通                   | 実行環境                                                                                   |
| `completion_reason`・`completed_turn`                                                                                                     | 共通                   | 終了理由・完了ターン                                                                       |
| `total_score`・`break_count`                                                                                                              | 戦術演習・複合戦術演習 | スコア（複合戦術演習は全編成の合計）・ブレイク回数                                         |
| `formation1_score`・`formation1_break_count`・`formation1_survived_turns`・`formation1_end_reason`（`formation2_`・`formation3_` も同じ） | 複合戦術演習           | 編成ごとのスコア（負になり得る）・ブレイク回数・生存ターン・終わり方。出撃しない編成は空欄 |
| `outcome`                                                                                                                                 | 通常戦闘               | 勝敗                                                                                       |
| `outcome`・`enemy_defeated_formations`・`ally_defeated_formations`・`stage_count`                                                         | 総力戦                 | 勝敗・引き分け、撃破した/された編成数、編成対戦の数                                        |

形式・試行に存在しない値は空欄にし、0や敗北へ変換しない。ユニット単位の集計・編成対戦の履歴など
1行に収まらない詳細は `trials.jsonl` だけが持つ。完了0件・部分完了のときも `trials.*` は完了分だけを
持ち（0件ならCSVは見出し行だけ）、対象件数と未完了の番号は `summary.json` / `cases.json` で分かる。

### Pythonから使う

集計・出力はCLIを経由せずに使える（`mlgg_lab_common.reporting` は typer・rich に依存しない）。

```python
from pathlib import Path

from battle_lab.analysis import ANALYZER
from mlgg_lab_common.reporting import (
    evaluation_status,
    export_evaluation,
    read_evaluation,
    summarize_evaluation,
)

snapshot = read_evaluation(Path("data/evaluations/my-study"))  # DBを読むだけ
status = evaluation_status(snapshot)
summary = summarize_evaluation(snapshot, ANALYZER, case_ids=["mirror"])
export_evaluation(snapshot, ANALYZER, Path("data/evaluations/my-study/exports"))
```

実行・再開もPythonから呼べる（CLIはこれを包んでいる）。

```python
from battle_lab.evaluation import plan_battle_evaluation
from mlgg_lab_common.evaluation.runner import run_evaluation
from mlgg_lab_common.storage.layout import create_evaluation, open_evaluation, write_manifest

plan = plan_battle_evaluation(Path("battle-lab/configs/evaluation.example.yaml"))
directory, repo = create_evaluation(Path("data/evaluations"), plan)
# 接続先・タイムアウトは計画の設定（api）から作る。名前付きの接続先を選ぶときは、
# http_client(target="production") と run_evaluation(…, target="production") の両方へ同じ名前を渡す。
# アクセスキーは保存しないので、要る配備では毎回 access_key= で渡す。
with repo, plan.settings.http_client(access_key=None) as client:
    report = run_evaluation(repo, client, on_progress=print)  # 途中で止まっても状態はDBに残る
    write_manifest(directory, repo)

# 再開: 同じDBを開いてもう一度呼ぶだけ。元のYAML・JSONは読み直さない。
with open_evaluation(directory) as repo, repo.load_plan().settings.http_client() as client:
    run_evaluation(repo, client)
```

### 評価設定

[`exercise-lab/tests/fixtures/batch-evaluation.yaml`](exercise-lab/tests/fixtures/batch-evaluation.yaml)・
[`exercise-lab/configs/combined-exercise-evaluation.example.yaml`](exercise-lab/configs/combined-exercise-evaluation.example.yaml)・
[`battle-lab/configs/evaluation.example.yaml`](battle-lab/configs/evaluation.example.yaml)・
[`total-war-lab/configs/evaluation.example.yaml`](total-war-lab/configs/evaluation.example.yaml) は
`evaluate` が読む試行設定の例。Pythonからは各ラボの `plan_exercise_evaluation` / `plan_battle_evaluation` /
`plan_total_war_evaluation` と、Catalog を渡す `plan_combined_exercise_evaluation` を使う。キーの一覧は `mlgg_lab_common/evaluation/config.py` の先頭にある。
保存先はいずれも `tools/data/evaluations/`。
戦術演習のオーケストレーターに渡す初期設定は [戦術演習の初期設定](exercise-lab/README.md#戦術演習の初期設定) を参照する。

- パスは**設定ファイルの位置を基準**に解決する（絶対パスも可）。実行ディレクトリに依らない。
- ケースは `match:`（対戦入力YAML）か `draft:`（UIドラフト）のどちらか、試行は `runs:`（件数、`runStart` で開始番号）
  か `runIndices:`（番号の列、不連続でよい）のどちらかを書く。
- `api.maxCasesPerRequest` / `maxRunsPerRequest` は配備の上限以下にする。省略時は形式ごとのAPI既定値
  （戦術演習 32 / 300、複合戦術演習 32 / 40、通常戦闘 64 / 300、総力戦 32 / 120）。全形式に同じ値を仮定しない。
- `budget.maxSubmittedRuns` は再送込みの送信試行数の上限で、必須。
- `api.baseUrl` は `http(s)://<ホスト>[:<ポート>]` であることを読み込み時に検証する（計画に保存され、再開時に
  直せないため）。
- 接続先を複数書くときは `api.targets` を使う（「接続先の切り替え」）。
- `api.baseUrl` / `timeoutSeconds` はクライアントへ渡して初めて効く。`plan.settings.http_client()` で作る
  （`EvaluationHttpClient` を直接作ると既定の120秒になり、長い要求が応答喪失・再送として予算を消費する）。

### 不変条件

- **試行の同一性**は「形式・送信する対戦条件・seed・試行番号」と実行環境で決まる。ケースID・要求番号・
  分割位置は混ぜない（分け方やケース順を変えても同じ試行は同じ結果になる）。同じ対戦条件を別のケースIDで
  並べても、別のケースとして両方残す。
- 計画は解決済み入力と送信内容を自己完結で持つ。**再開時は元ファイルを読み直さない。**
- 応答は配列の位置でなく `caseId` と `runIndex` で対応づける。要求していない番号・重複・完了と未完了の
  矛盾・参加枠の欠落や取り違えは「応答不整合」として記録して止まる。
- 観測値はAPIが返した試行オブジェクトそのもの（総力戦は勝ち抜き戦全体を1試行とし、引き分け・
  `stages`・`defeatedFormationCounts`・全参加枠の `deployed` / `reappearance` を含む。複合戦術演習は
  全編成の戦闘全体を1試行とし、`stages`・全参加枠の `appearanceNumber` を含む）。勝率・平均などの
  集計は保存しない。
- 通信失敗・未完了・実行エラーは結果として保存しない（敗北・引き分け・スコア0へ変換しない）。

### 再開・予算・停止

| 停止理由                                | 起こる場面                                                                          |
| --------------------------------------- | ----------------------------------------------------------------------------------- |
| `COMPLETED`                             | すべての試行に結果がある                                                            |
| `BUDGET_EXHAUSTED`                      | 送信予算を使い切った（保存済みの状態はそのまま）                                    |
| `REQUEST_LIMIT_REACHED`                 | `run_evaluation(max_requests=...)` の上限に達した                                   |
| `RETRY_LIMIT_REACHED`                   | 再送できる失敗（通信断・429・503混雑・502/504）が `maxRetries` 回を超えて続いた     |
| `NO_PROGRESS_LIMIT_REACHED`             | 1件も完了しない応答が `maxConsecutiveNoProgress` 回続いた                           |
| `INVALID_INPUT`                         | 400/413/415/422（入力不正。再送しない）                                             |
| `EXECUTION_ERROR`                       | 500、503 `EXECUTION_LIMIT_EXCEEDED`（実行ガード）                                   |
| `RESPONSE_INVALID`                      | 応答が契約・要求と対応しない                                                        |
| `ENVIRONMENT_MISMATCH`                  | 保存済みの結果と catalogRevision・engineRevision・seedDerivationVersion・契約が違う |
| `RESULT_CONFLICT`                       | 同じ試行から保存済みと違う観測値が返った                                            |
| `UNAUTHORIZED` / `ENDPOINT_UNAVAILABLE` | 401 / 404（アクセスキー・`EVALUATION_ENDPOINT_ENABLED`）                            |

- **再開**: 結果の無い試行だけを同じseed・試行番号で送り直す。部分応答の完了分は保持し、未完了の番号だけを
  再送する。前回の実行が送信中のまま終わった要求は `ABANDONED` として履歴に残す。
- **応答喪失**: サーバーで実行済みの可能性があるので同条件で再送する。同じ観測値が返れば重複として数えるだけで、
  結果は1試行1件のまま（サーバーでの実行が1回になる保証はしない）。
- **待ち時間**: 再送できる失敗のあとは、`api.retryBackoffSeconds`（既定1秒）から倍々に待つ。応答に `Retry-After` が
  あれば、その秒数以上待つ。`api.maxRetries`（既定3）は続けて失敗してよい回数で、成功すると数え直す
  （要求を重ねて送るときの数え方は「要求を重ねて送る」）。
  待つたびに、秒数と理由を標準エラーへ1行出す（標準出力の表・JSON には混ざらない）。
- **読み取りの再送**: 開始時点プレビュー・能力値のプレビュー・実行環境・Catalog・詳細再生も、同じ失敗なら待って送り直す。
  `Retry-After` があればその秒数だけ、無ければ同じ間隔で待つ。上限を超えたら、最後の失敗をエラーにして止まる。
  これらは試行ではないので、送信予算には数えない。設定を読まない `units`・`memories`・`schema` の Catalog の取得は既定値を使う。
- **予算**: 計画試行数・送信試行数（再送・未完了分を含む）・完了した固有試行数を分けて数える。送信前に要求を
  DBへ保存して予算を確保するので、送信直後に中断しても上限を超えない。
- **実行環境**: `api.expectedCatalogRevision` / `expectedEngineRevision` を書けば初回から固定する（要求に
  付けるだけでなく、初回の応答もこの値と照合し、違えば結果を保存せず止まる）。書かなければ最初の成功応答で確定し、以降の要求へ期待revisionとして付ける（違う配備なら実行前に422で止まる）。
  `seedDerivationVersion`・契約は応答で照合する。`engineRevision` は `apps/api/src` を最後に変えたcommitで、
  サーバーの再起動やUIだけの更新では変わらない（本番のイメージはビルド時に注入する。手元のサーバーは未コミットの変更が
  あれば `+dirty.<ダイジェスト>` を付け、gitの無い起動では起動ごとに違う `unresolved+boot.*` になる）。
  エンジン・Catalogの変更や手元の変更で版が変わると止まるので、新しい評価実行を作り直す。

### DB保存形式

| テーブル         | 内容                                                               |
| ---------------- | ------------------------------------------------------------------ |
| `evaluations`    | 形式・契約・seed・実行設定・予算・確定した実行環境（1行）          |
| `cases`          | ケースID・順序・対戦条件のハッシュ・解決済み入力・送信内容・参加枠 |
| `trials`         | ケース×試行番号（試行の識別ハッシュつき）                          |
| `attempts`       | 要求ごとの本文・原応答・通信エラー・時刻・失敗の分類・件数・接続先 |
| `attempt_trials` | 各要求に含めた試行と、その要求での結末（完了／未完了）             |
| `results`        | 完了した試行の観測値（1試行1件。UPDATE/DELETE はトリガーで拒否）   |
| `sessions`       | 実行1回ごとの開始・終了・停止理由                                  |

保存形式のバージョンは `PRAGMA user_version`、このツールのDBかどうかは `PRAGMA application_id` で見分ける。
古い形式は開くときに順に移行し、知らない新しい形式・別のSQLiteファイルは読まずに止める
（`storage/migrations/__init__.py`）。計画（`PLAN_FORMAT_VERSION`）・解決済み入力（`schemaVersion`）・
観測値（`contractId`）もそれぞれ版を持つ。`manifest.json` は確認用の写しで、消えても再開できる。

1つのDBを実行できるのは同時に1つだけ。`run_evaluation` は実行の間 `evaluation.sqlite3.lock` を排他ロック
（`flock`、POSIXのみ）で保持し、既に別の実行が保持していれば `EvaluationBusyError` で何も送らずに止まる
（CLIは終了コード1）。ロックはプロセスが落ちればOSが外す。

読み出し（`status` / `summarize` / `export`・`read_evaluation`）は実行中でもよい。読み出し全体を1つの
読み取りトランザクションで行うので、件数・結果・実行環境は1時点の値で揃う（その間、実行側のコミットは
待たされる）。最後の実行に停止理由が無いとき、`status` はロックを見て次のどれかを表示する。

| 状態          | 意味                                                                  |
| ------------- | --------------------------------------------------------------------- |
| `RUNNING`     | 別のプロセスがいま実行している。`resume` は拒否される                 |
| `INTERRUPTED` | 実行していたプロセスが居ない（落ちた・強制終了した）。`resume` で続く |
| `UNKNOWN`     | ロックを確かめられなかった                                            |

### 戦術演習

戦術演習の評価API（`/api/v1/tactical-exercise-evaluations`、`docs/ddd/10_API設計.md`「戦術演習を
大量試行する」）も同じ基盤で評価する。形式固有の点は次のとおり。

- 対戦入力（`match:`）は演習の編成定義YAML（`ally` + `enemy`）。`ally` は編成ライブラリの参照
  `{ library: <id> }`（`inputs.formationsDir` から展開）でもよく、import-draft で作った味方編成へ
  演習の敵1体を組み合わせられる。`draft:` はUIの演習ドラフト（`mlgg:last-draft:exercise`）。
  規定ターン数は5固定（R-TEX-01 #4）なので `turnLimit` は書けない。

  ```yaml
  # 例: configs/vs-nanae.yaml
  ally: { library: kotoha-anis }
  enemy:
    unitDefinitionId: UNIT_NANAE_SOVEREIGN_TEX
    position: { column: 1, row: FRONT }
  ```

- 手持ちデータは味方にだけ当てる（`inputs.playerDataSides` は既定の `[ALLY]` のまま）。演習の敵は
  強化を持たない。
- 試行の観測値はスコア（`totalScore`）・ブレイク回数・演習の終了理由（`TURN_LIMIT_REACHED`／
  `ALLY_DEFEATED`）・参加枠ごとの集計・味方枠ごとのブレイク（`allyUnitBreaks`）。勝敗には読み替えない。
  味方枠のブレイクの和と `breakCount` の差は、メモリー由来と敵の自傷の両方を含む。
- 旧契約（`runsPerCandidate`・`<seed>#<runOffset>`）向けの互換アダプターは持たない。旧UI・旧CLIの
  seed・CSVは新契約の試行番号と同じ試行ではない。

### 複合戦術演習

複合戦術演習の評価API（`/api/v1/combined-exercise-evaluations`、`docs/ddd/10_API設計.md`「複合戦術演習を
大量試行する」）も `exercise-lab` から同じ基盤で評価する（`format: COMBINED_EXERCISE`）。形式固有の点は次のとおり。

- 対戦入力（`match:`）は `encounterId`（固定編成のID）と `allyFormations`（味方の1～3編成を**出撃順に**）。
  編成はインラインでも編成ライブラリの参照でもよい。敵の編成とターン数は変えられないので書けない。
  UIのドラフト（`draft:`）は読まない。

  ```yaml
  # 例: configs/combined-december.yaml
  encounterId: ENC_COMBINED_202612
  allyFormations:
    - { library: opener }
    - { library: middle }
    - { library: finisher }
  ```

- `evaluate` は、選んだ接続先（`--target`）から Catalog を1回読む。固定編成の存在とIDを確かめ、応答の敵の枠を
  照合するために固定編成の中身を計画へ写す。読んだ Catalog の版は計画に固定し、最初の要求から
  `expectedCatalogRevision` として送る。計画を作った後に Catalog が変わっていたら、結果を保存せずに
  `ENVIRONMENT_MISMATCH` で止まる。`resume` 以降は Catalog を読み直さない。
- 1編成内で同じユニット・同じメモリーは入力エラー、別の編成への再登場は可（R-CEX-01 #3）。再登場の基礎値補正
  （R-CEX-02）はAPIが掛け、ラボでは計算しない。
- 手持ちデータは全編成へ同じものを当てる（敵には当てられない）。同じユニットの育成かギアが編成の間で違えば
  入力エラーにする（一方の編成ライブラリだけに `gears` を書いたときなど）。編成ごとに `academyLevels` を書くときは、
  そのユニットのタイプと属性の学園レベルだけを比べる（ほかの系統は効かないので、違ってよい。R-ENH-02 #5）。
- 試行の観測値は、合計スコア（`totalScore`）・ブレイク回数と、編成ごとの成績（`stages`: スコア・ブレイク回数・
  開始／終了ターン・終わり方）、参加枠ごとの集計。撤退した枠は `WITHDRAWN` で、撃破（`DEFEATED`）とも
  出撃したまま戦闘が終わった枠（`ACTIVE`）とも区別する。応答は、編成番号が要求と一致し、編成ごとのスコアと
  ブレイク回数の合計が総計と一致することまで確かめる。
- 「5回のうちのベスト」の期待値は、5回挑戦したときの最高スコアの期待値（不偏推定）。完了した試行が5件未満なら
  値を出さず、試行数が少ないうちは信頼度が低いことを添える。

## 探索の共通基盤（固定相手）

通常戦闘・戦術演習・複合戦術演習・総力戦で、相手側の編成・条件を固定したまま自分の編成を探索するための共通部品。
具体的な探索手法・目的関数・試行配分の方針は持たず、それらを後から接続する契約・実行制御・
保存・再開だけを持つ。相手の編成も動かす探索は対象外。CLIは持たず、Pythonから使う。

```text
探索問題（固定条件・育成条件・探索範囲・ギア条件・起点・実行条件・接続情報）
  → 手法が候補を提案 → 共通の制約と形式別アダプターで検証（不正は送らずに記録）
  → 手法が候補と試行を要求 → 試行番号を割り当てて予算を確認
  → 段階2の評価計画を新しく作って実行・保存（ラウンド = 評価実行1つ）
  → 観測を候補・要求へ対応づけ、評価情報を推定して手法へ返す
  → 手法の状態を保存して次のステップへ
```

| モジュール                   | 役割                                                                                                           |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `search.problem`             | 探索問題・育成条件・探索範囲・ギア条件・実行条件・接続情報（JSON往復）                                         |
| `search.candidate`           | 候補（味方のユニット・配置・メモリー順・ギア）・候補ID・由来・編成への展開                                     |
| `search.gears`               | ギアの種類（能力・段階・等級）の数え方と、外したギア・足したギアの差                                           |
| `search.operations`          | 候補操作（ユニットの追加・除外・入れ替え・移動・配置交換、メモリーの追加・除外・入れ替え・並べ替え、ギア変更） |
| `search.constraints`         | 共通の制約検証・形式別アダプターを通した検証・探索問題の検証                                                   |
| `search.adapter`             | 形式別アダプターの契約                                                                                         |
| `search.training`            | 手持ちデータから育成条件を作る（評価入力と同じ解決規則）                                                       |
| `search.method`              | 手法の接続契約（候補提案・試行配分・評価情報の推定・状態管理）                                                 |
| `search.view`                | 手法へ見せる状況・ラウンドの結果                                                                               |
| `search.runner`              | 実行制御（`run_search`）・停止理由                                                                             |
| `experiments.search_store`   | 探索の履歴・チェックポイントのSQLite                                                                           |
| `interactive.*`              | 対話型の探索（下の「対話型の探索」）                                                                           |
| `experiments.layout`         | 探索ディレクトリの作成（探索問題の検証つき）・オープン                                                         |
| `battle_lab.search_space`    | 通常戦闘のアダプター（固定条件 = 相手編成・規定ターン数）                                                      |
| `exercise_lab.search_space`  | 戦術演習（固定条件 = 演習対象の敵1体と配置）と複合戦術演習（固定編成のIDと中身）のアダプター                   |
| `total_war_lab.search_space` | 総力戦のアダプター（固定条件 = 複数の相手の編成列と重み）                                                      |

### 探索問題

作成時に入力を解決して写し取り、実行途中で元の編成YAML・育成JSONを読み直さない。

| 項目              | 内容                                                                                                                                                     |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fixed`           | 形式別の固定条件（JSON。解釈はアダプター）。候補は味方側だけを持つので、候補操作で相手を変える経路は無い                                                 |
| `training`        | 味方の育成条件。学園レベルと、ユニットIDごとのレベル・ランク・ギア・モジュール                                                                           |
| `space`           | 使用可能ユニット・メモリー、置いてよい配置、人数・メモリー数の範囲、重複の可否、固定ユニット（配置）・固定メモリー（位置）                               |
| `formationSpaces` | 複合戦術演習・総力戦だけ。編成番号順の範囲（`space` と同じ形）。長さが候補に許す編成数の上限                                                             |
| `appearances`     | 複合戦術演習・総力戦だけ。ユニットを入れてよい編成の数の上限（`default` と、優先する `units`）。無ければ制限しない                                       |
| `gear`            | `FIXED`（起点か育成条件のギアを使い、候補のギア変更を拒否）／`ADJUSTABLE`（調整してよいユニット・能力・段階・等級・1体あたりの個数・編成全体の資源上限） |
| `constraints`     | 宣言した編成の制約（ユニット・メモリーの数、配置）。無い探索では持たない                                                                                 |
| `matchups`        | 総力戦だけ。1試行で戦う「相手 × 陣営」の一覧。候補は1つの試行番号で、この全部と1戦ずつ戦う                                                               |
| `starts`          | 起点の候補（複数可）。作成時に合法性を検証する                                                                                                           |
| `execution`       | `candidateSeed`（候補生成・配分の乱数）・`battleSeed`（評価APIのseed）・探索全体の送信予算・接続先                                                       |
| `method`          | 接続した部品の識別子・版と、手法の設定（共通基盤は解釈しない）                                                                                           |

- 育成条件は枠ではなくユニットIDに付く。入れ替えで枠へ入ったユニットにはそのユニットの育成条件が当たり、
  前のユニット向けに枠へ指定したギアは引き継がない（`replace_unit` は枠のギアを未指定へ戻す）。
- 候補の `gears=None` は「育成条件のギア」、`gears=()` は「ギアなし」で、別の候補になる。
- 重複の既定は「許さない」（`allowDuplicateUnits` / `allowDuplicateMemories`）。APIはR-FRM-03で同じユニットを
  複数枠へ置けるが、使用可能プールは手持ちの1体ずつを表すことが多いため、許すときは明示する。
- 資源上限（`resourceLimits`）は実際に送るギア（調整したギアと、調整していないユニットの育成条件のギア）で数える。
  ギア固定（`FIXED`）でも効く（ギアを変えなくても、ユニット選抜で編成全体の使用量は変わる）。
  ギアの効果は計算しない（ステータス計算はAPIの責務）。
- ギアに在庫は無いので、手持ちデータにある数は判定しない。在庫を判定していた版で作った探索の `gear.inventory` と
  `gearLedger` は、読み込んでそのまま残すだけで、判定に使わない。新しい探索には保存しない。
- `constraints` は `space` の範囲・固定指定で書けない条件で、`candidate_problems` が違反にする。起点だけは満たさなくても
  よい（今の編成を基準として比べるため）。制約ごとの結果は `search.constraints.composition_results` で得る。
  開始時点の能力値・対象選択が要る制約は形式ごとに違うので、各ラボが `method.settings` に記録して判定する。
- 起点の編成から作るとき（`battle_search_problem` / `exercise_search_problem`）は、配置・ユニット順・
  メモリー順だけを写し、育成値は `training` から引く。編成ライブラリに書いてあるギアは、手持ちデータを当てる前の編成から
  `candidate_from_formation(..., keep_gears=True)` で起点の候補へ写す（`exercise-lab search init` はこれを使う）。
- 起点にギアが書いてあるユニットは、そのギアを「変える前」とみなす。`FIXED` での変更の拒否、調整してよいユニット、
  能力・段階・等級の許可、1体あたりの個数は、起点から変えたユニットとギアだけに掛ける（`appliesTo: ALL` でも、起点のギア
  そのものは違反にしない）。育成条件のギアへ戻すことも変更に数える。同じユニットのギアが起点ごとに違えば、どれか1つと
  比べて満たせばよい。資源上限・同じ能力の上限は、これまでどおり送るギア全体で数え、起点にも掛ける。

#### 編成を並べる形式の候補（複合戦術演習・総力戦）

`format: COMBINED_EXERCISE`・`TOTAL_WAR` では、候補と起点が `CombinedCandidate`（`Candidate` を出撃順に1〜3個並べたもの）になる。
候補の形は `format` で決まり、1編成の形式の候補ID・保存内容は変わらない。

- 候補の判定には、`space` ではなく編成番号ごとの `formationSpaces` を使う。`space` は全編成のプールの和で、育成条件の写し取りと
  Catalog との突き合わせに使う。違反の文には `編成2: ` のように編成番号が付く。
- 1編成内の重複は `formationSpaces`、編成をまたぐ再登場は `appearances` が扱う。どちらも `space` と同じく起点にも当てる。
- 育成条件はユニットIDごとに1つなので、同じユニットはどの編成でも同じ育成・ギアで戦う。`gear` は `FIXED` だけを受け付ける。
- `constraints` は、どの編成に当てるかを書けないため受け付けない。
- `materialize` は編成列を返し、アダプターの `build_input` もそのまま受け取る。観測は1試行ごとに全編成の合計を持つ。
- 総力戦のアダプターは `build_input` の代わりに `build_matchup_input` で、相手と陣営ごとの対戦入力を作る。試行の要求・再利用・
  再開・予算は1戦ごとに数え、対話型の探索の比較と区間は、全部の対戦がそろった試行番号だけを使う。

### 候補の識別と由来

- 候補IDは候補の内容（ユニット・配置・ギア・メモリーの並び順）だけのハッシュ。並び順が違えば別の候補で、
  同じスコア・勝敗が返ったことを理由に統合しない。
- 同じ候補が別の経路から提案されると、候補は1つのまま由来（`Origin`: 起点/提案・操作名・元の候補ID・手法の付帯情報）が増える。
- 候補ID・要求IDは評価APIのseedへ混ぜない。戦闘の乱数列は `(battleSeed, runIndex)` だけで決まるので、
  別の候補でも同じ試行番号は同じ乱数列で比べられる。

### 手法の接続契約

| 部品                 | メソッド                                                                                    | 責務                                                   |
| -------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `CandidateProposer`  | `propose(view, rng) -> [Proposal]`                                                          | 起点・過去の観測から候補を提案する                     |
| `TrialAllocator`     | `allocate(view, rng) -> Allocation`                                                         | 評価する候補と試行（件数か番号の列）・終了を決める     |
| `ObjectiveEstimator` | `estimate(entry) -> dict`                                                                   | 候補の観測から評価情報（任意のJSONオブジェクト）を作る |
| 共通                 | `descriptor` / `state_version` / `dump_state()` / `load_state(state)` / `observe(feedback)` | 識別・状態の保存と復元・ラウンド結果の受け取り         |

- `SearchMethod(proposer, allocator, estimator)` で束ね、`method.binding(settings)` を探索問題の `method` に書く。
- 評価情報は1つの点推定値に限らない。標本数・分布・推定区間などを手法が決めて入れ、共通基盤は保存して
  `view.candidates[id].estimate` で見せるだけ。スコア計算・勝率推定・追加試行や打ち切りの判断は実装しない。
- `TrialRequest(candidate_id, runs=n)` はその候補でまだ要求していない最小の番号から割り当て、
  `run_indices=(...)` は不連続な番号をそのまま使う。`run_indices` のうち、その候補・seedで完了済みの番号は
  再利用して送らず（二重計上の防止）、閉じたラウンドで完了しなかった番号は送り直す。開いたラウンドで評価中の
  番号は要求できない（先に再開する）。
- 状態はJSONで、共通基盤は中身を読まない。乱数は共通基盤が `candidateSeed` から部品ごとに作って渡し、状態を保存する。
- テスト用の接続実装（`mlgg_lab_common.testing` の `ScriptedProposer` / `ScriptedAllocator` /
  `ObservedRunsEstimator`）は台本どおりに返すだけで、製品の探索手法・目的関数ではない。

### 実行・停止・再開

| 停止理由             | 場面                                                                                     |
| -------------------- | ---------------------------------------------------------------------------------------- |
| `METHOD_FINISHED`    | 配分が終了を返した                                                                       |
| `METHOD_IDLE`        | 配分が要求も終了も返さなかった（同じ状態で呼び続けない）                                 |
| `BUDGET_EXHAUSTED`   | 探索全体の送信予算が尽きた・要求が残りを超えた（送信しない）                             |
| `STEP_LIMIT_REACHED` | `run_search(max_steps=...)` に達した                                                     |
| `INTERRUPTED`        | `should_stop()` が真を返した（開いたラウンドの評価を再開する前にも確かめる）             |
| `EVALUATION_STOPPED` | 評価が完了せずに止まった（`evaluation_stop_reason` に段階2の理由）。ラウンドは開いたまま |
| `INVALID_REQUEST`    | 未登録・不正な候補、評価中の試行番号などを要求した（送信しない）                         |

- **予算**: 探索全体の上限は送信試行数（再送込み）。各ラウンドの評価計画の送信予算を「その時点の探索全体の残り」にし、
  段階2が再送込みで守る。要求が残りを超えるときは送らずに止まる。使用量は段階2の各評価実行DBの送信試行数の和。
- **再開**: 同じ探索ディレクトリを開いて `run_search` をもう一度呼ぶ。開いたラウンドがあれば先にその評価を続け
  （段階2の再開そのもの。完了済みの試行は送らない）、完了したら閉じて手法へ返す。手法の状態・乱数は直前の区切り
  （ステップの確定・ラウンドを閉じた時点）から復元する。ラウンドは1回だけ閉じるので、観測・推定・予算は二重に数えない。
- **部分結果**: 評価が続けられないラウンド（入力不正・予算切れ等）は `close_open_round=True` で、その時点の
  完了分の観測と未完了の番号を返して閉じる。未完了・通信失敗・実行エラーは観測にならず、敗北・スコア0へ変換しない。
  未完了の番号は、後のラウンドで同じ番号を要求すれば送り直す。
- **実行環境**: 探索で最初に確定した実行環境（最も若いラウンドの catalog / engine / seedDerivation）を探索全体の基準にする。
  後続ラウンドの評価計画へ期待revisionとして引き継ぐので、エンジンかCatalogが変わった配備を挟むと実行前に
  `ENVIRONMENT_MISMATCH`（`EVALUATION_STOPPED`）で止まる。要求で指定できない乱数導出の版は、応答を保存する前に照合して
  同じように止まる。どちらも結果を保存しないので、元の環境へ戻せば同じラウンドを `resume` で続けられる。
  `engineRevision` は `apps/api/src` を最後に変えたcommitなので、サーバーの再起動やUIだけの更新では止まらない（上記「再開・予算・停止」の実行環境）。ラウンドを閉じるときも基準と照合し、
  違う環境の結果は観測にせず未完了として扱う（同じ候補の標本へ混ぜない）。環境を変えて続けたいときは新しい探索を作る。
  試行を足さない確認（exercise-lab の `search show`・`inspect`）は、記録した環境で動かなければ今のサーバーの環境に
  切り替えて注意を出す（`inspect` は保存済みの結果と照合する）。
- **不一致**: 保存済みの探索と接続した部品の識別子・版、状態の版が違えば `IncompatibleMethodError`、
  探索DBの保存形式が違えば `SearchStorageError` で、黙って読み込まない。

### 保存

```text
<searches-dir>/<search-id>/
  search.sqlite3              # 探索問題・候補と由来・要求と評価実行の対応・推定・手法の状態（正本）
  search.sqlite3.lock         # 実行中だけ保持する排他ロック
  evaluations/round-00001/    # ラウンドごとの評価実行（段階2の保存形式。生の対戦結果の正本）
```

| テーブル          | 内容                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------ |
| `search`          | 探索ID・形式・探索問題（`problemFormatVersion` 付きJSON）                                        |
| `candidates`      | 受け入れた候補（候補ID → 内容・初出ステップ）                                                    |
| `proposals`       | 提案ごとの候補・由来・受理/却下と却下理由（起点はステップ0）                                     |
| `rounds`          | ラウンド → 評価実行ID・開/閉・段階2の停止理由・送信試行数（閉じた時点）                          |
| `round_requests`  | 要求 → 候補・相手と陣営（総力戦だけ）・ケースID・試行番号・タグ・完了/未完了の番号（閉じた時点） |
| `estimates`       | ラウンド×候補の評価情報                                                                          |
| `checkpoints`     | 区切りごとの手法の状態（部品の識別子・版・状態の版・状態・乱数）                                 |
| `sessions`        | 実行1回ごとの開始・終了・停止理由                                                                |
| `instructions`    | 複数のラウンドに分けて送る指示の ID と内容のハッシュ                                             |
| `round_decisions` | 指示ID → ラウンドの結果から手法が下した判断（共通基盤は中身を解釈しない）                        |

生の対戦結果は段階2の評価実行DBにだけあり、探索DBへは複製しない（観測は再開時に評価実行DBから読み直す）。
探索DBの保存形式は `PRAGMA user_version`（`SEARCH_STORAGE_VERSION`）と `application_id`（評価実行DBと別）で見分ける。

### Pythonから使う

```python
from pathlib import Path

from battle_lab.inputs import load_battle_match_file, resolve_battle_input
from battle_lab.search_space import BATTLE_SEARCH, battle_search_problem
from mlgg_lab_common.experiments.layout import create_search, open_search
from mlgg_lab_common.inputs.player_data import load_player_data
from mlgg_lab_common.search.problem import GearPolicy, SearchExecution, SearchSpace
from mlgg_lab_common.search.runner import run_search
from mlgg_lab_common.search.training import training_from_player_data

method = ...  # SearchMethod(proposer, allocator, estimator)。手法は後続段階で接続する

resolved = resolve_battle_input(load_battle_match_file(Path("battle-lab/configs/my-match.yaml")))
pool = ["UNIT_YURIA_WILDCARD", "UNIT_OLGA_NADYA_BOND", "UNIT_RAMI_SKYWING", "UNIT_KOTOHA_DAILY"]
training, warnings = training_from_player_data(
    pool, load_player_data(Path("data/inputs/player-data/player-data.json"))
)
problem = battle_search_problem(
    resolved,  # 相手編成・規定ターン数を固定し、味方編成を起点にする
    space=SearchSpace(unitPool=pool, memoryPool=["MEM_ABSOLUTE_ORDER", "MEM_BRIEF_RESPITE"]),
    training=training,
    gear=GearPolicy(mode="FIXED"),
    execution=SearchExecution(
        candidateSeed="gen-1", battleSeed="battle-1", budget={"maxSubmittedRuns": 3000}
    ),
    method=method.binding({"note": "手法の設定"}),
)
directory, store = create_search(Path("data/searches"), problem, BATTLE_SEARCH)
with store, problem.execution.api.http_client() as client:
    report = run_search(store, method, BATTLE_SEARCH, client)

# 再開: 同じディレクトリを開いて同じ部品でもう一度呼ぶ。
with open_search(directory) as store, problem.execution.api.http_client() as client:
    run_search(store, method, BATTLE_SEARCH, client)
```

戦術演習は `exercise_lab.search_space` の `EXERCISE_SEARCH` / `exercise_search_problem`（固定条件は演習対象の敵）で
同じ手順になる。各ラウンドの評価実行は段階2の `status` / `summarize` / `export`（`<探索>/evaluations/round-NNNNN`）でも読める。

## 対話型の探索

人やAIが書いた案と試行の指示を `run_search` で実行する部分は、`mlgg_lab_common.interactive` にある。
案の登録・ラウンドの実行と再開・途中で落とす試行・予算の見積もり・`search try` の流れを、どの形式でも同じ
規則で行う。形式ごとに違う部分は、ラボが `SearchProfile` を渡して決める。

| 差し込むもの（`interactive.profile.SearchProfile`） | 決めること                                                             |
| --------------------------------------------------- | ---------------------------------------------------------------------- |
| `component`                                         | 探索に記録する部品の識別子と版。変えると、作成済みの探索を開けなくなる |
| `adapter`                                           | 候補と固定条件から対戦入力を作る、形式別アダプター                     |
| `objective`                                         | 目的の値・要る試行数・対応のある差と区間                               |
| `changes`                                           | 案に書ける操作の種類と、許すかどうかの検証・適用・列挙                 |
| `judge`・`unjudged`・`unjudged_note`                | APIに聞かないと分からない制約の判定と、判定していないときの扱い        |
| `compare`                                           | 基準との比較の内容                                                     |

| モジュール（`interactive`）                      | 役割                                                                       |
| ------------------------------------------------ | -------------------------------------------------------------------------- |
| `settings`                                       | 形式に依らない探索設定の項目（許す変更・試行数・育成の上書き・出力先）     |
| `combined_settings`                              | 編成を並べる形式の起点・範囲の設定                                         |
| `matchup_trials`                                 | 相手 × 陣営がそろった試行番号の選び出し                                    |
| `schema`                                         | 探索設定と変更案の JSON Schema のうち、形式に依らない部分                  |
| `rounds`                                         | 編成への操作・ラウンド指示・変更案の列挙・確認試行の確保                   |
| `execute`                                        | ラウンドを、制約と予算を確かめてから送る。再開と状況の表示用データ         |
| `until_separated`                                | 基準を下回ると分かった案を、一次試行の途中で落とす                         |
| `propose`・`written_formation`                   | 変更案の検証と登録。編成全体で書いた案は親からの共通の操作に直す           |
| `plan`                                           | 一次試行と確認試行で送る数・予算の残り・減らす数の見積もり                 |
| `try_candidates`                                 | 案の検証・見積もり・登録・一次試行・比較を続けて行う                       |
| `trials`                                         | 保存した試行の読み出しと、対応のある試行の復元抽出による区間               |
| `changes`・`formation_changes`・`formation_diff` | 候補どうしの違いの読み取りと、1つの候補への組み合わせ                      |
| `labels`・`starts`・`judging`                    | 候補のラベル・起点の名前・満たさない制約の説明                             |
| `replay`                                         | 保存した試行の再生と照合、詳細ログの保存（送り先と比べる項目はラボが渡す） |
| `notes_file`・`report_parts`                     | `notes.md` の目印の間の書き換えと、結果の節のうち形式に依らない部分        |
| `export_formation`                               | 候補を編成ライブラリへ書き出す                                             |

`changes` には、共通の操作だけを使う形式なら `rounds.FormationChanges` を、探索に保存した `moves` を読む型を
渡して使う。固有の操作がある形式は `FormationChanges` を継承し、`operation` に `kind` で見分ける型を、
`apply_one` に許可の検証と適用を、`choices` に列挙を足す（見本は `common/tests/test_interactive_search.py` の
`SampleChanges`）。

差し込みは、`exercise-lab` が `exercise_lab.search_profile`、`total-war-lab` が `total_war_lab.search_profile` にある
（目的の値はそれぞれの `search_objective`）。`search` のコマンドは `mlgg_lab_common.cli.search_commands` が共通に持ち、ラボは
`SearchLab` で差し込みと表示の違いだけを渡す。`search report` と
`search export-formation` は `cli.report_command`・`cli.export_command` で登録する。編成を並べる形式の起点・範囲の設定は `interactive.combined_settings` にある。

## 開発

```bash
cd tools
uv sync --locked --all-packages
uv run pytest                                  # workspace全体（4パッケージ + 境界・サンプル）
uv run pytest battle-lab                       # 1パッケージだけ
MLGG_LAB_LIVE_API_URL=http://localhost:3917 uv run pytest tests/test_live_evaluation_api.py   # 実API
uv run ruff check .
uv run ruff format --check .
bash scripts/check-isolated-installs.sh        # パッケージ単独のインストール確認
```

実APIのテスト（`tests/test_live_evaluation_api.py`）は `MLGG_LAB_LIVE_API_URL` が無ければskipする。
`apps/api/` で `EVALUATION_ENDPOINT_ENABLED=true PORT=3917 mise exec -- pnpm exec tsx src/main.ts` として
起動したサーバーを相手に、戦術演習・複合戦術演習・通常戦闘・総力戦の複数ケース・複数試行を「要求を大きく」「細かく分けてケース順を逆に」
「同条件で再実行」の3通りで実行し、意味上の観測値が一致することを確かめる。複合戦術演習は、保存した試行と
同じ seed・試行番号の単発API（`replay`）の結果が一致することも確かめる。

テストは各パッケージの `tests/` と、workspace横断の `tests/`（境界・公開サンプル）にある。
ラボのテストは別のラボをimportしない。テスト用のドラフト生成は `mlgg_lab_common.testing` にある。

### 品質ゲートとの関係

`scripts/run-quality-gates.sh`（PR CI）は `tools/` のテストを実行しない。ただし UI の統計表示が
参照実装（`mlgg_lab_common.statistics.descriptive` / `exercise_lab.statistics.daily_best`）から
書き出した fixture を読むため、統計の定義を変えたときは fixture を再生成して `mise run ui:test`
まで通す（手順は [`exercise-lab/README.md`](exercise-lab/README.md)）。fixture と参照実装の一致は
`exercise-lab/tests/test_ui_parity_fixture.py` が検査する。
