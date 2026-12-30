# exercise-lab

戦術演習と複合戦術演習のラボ。`tools/` の uv workspace の1パッケージで、全体の構成・依存の向き・
開発コマンドは [`../README.md`](../README.md) にある。

- **演習の入力**（`exercise_lab.inputs`）— 演習の編成YAML・演習ドラフトを読み、演習固有の
  受理条件（敵ちょうど1体・敵メモリーなし・敵は `EXERCISE_ENEMY`）で検証し、解決済みの演習入力
  とAPIのリクエストを作る
- **複合戦術演習の入力**（`exercise_lab.inputs.combined`）— 味方の1～3編成（出撃順）と固定編成のIDを読み、
  同じように検証・変換する。評価・集計・出力と、[探索の一部](#複合戦術演習の探索)に対応する
- **演習固有の統計**（`exercise_lab.statistics`）— 挑戦回数別の最高値（日次ベスト指標）。UIの
  統計表示（`apps/ui/src/features/exercise-stats/`）が数値一致を検証する fixture の生成元でもある
- **入力補助CLI**（`exercise-lab`）— ドラフトの取り込み・IDの検索・編成ライブラリの一覧・Schema生成

戦闘形式に依らない部分（編成・育成モデル、手持ちデータ、UIドラフト、編成ライブラリ、Catalog、
記述統計）は `mlgg_lab_common`（[`../common/`](../common/)）にある。戦闘ルール・育成計算の正本は
TypeScript 側（`apps/api/`）にあり、ここでは再実装しない。

> 以前ここにあった統計・探索・ギア分析（`lab stats` / `optimize` / `compare` /
> `gear-sensitivity` / `gear-plan`）は Issue #881 で削除した。実装は Git 履歴
> （`59c78fe0` 以前）で参照できる。それらが書き出した `reports/` 等の既存成果物は
> そのまま残しており、読み込み互換は持たない。

## セットアップ

```bash
cd tools
uv sync --locked --all-packages
cd exercise-lab   # 以降の相対パス（configs/・local_storage/）はここが基準
```

個人の入力は `tools/data/inputs/`（ドラフト・編成YAML・育成JSON）にまとめて置ける（従来の
`local_storage/`・`configs/formations/` もそのまま使える）。配置・移行の手順は [`../README.md`](../README.md)
「データの置き場所」にある。評価API（seed・試行番号指定の大量試行）での評価は `exercise-lab evaluate`
で実行し、`status` / `resume` / `summarize` / `export` で確かめる（同「評価コマンド」「戦術演習」、
サンプルは [`configs/evaluation.example.yaml`](configs/evaluation.example.yaml)、集計の定義は
[`src/exercise_lab/analysis.py`](src/exercise_lab/analysis.py)）。複合戦術演習も同じコマンドで評価する（同「複合戦術演習」、
サンプルは [`configs/combined-exercise-evaluation.example.yaml`](configs/combined-exercise-evaluation.example.yaml)、集計の定義は
[`src/exercise_lab/combined_analysis.py`](src/exercise_lab/combined_analysis.py)）。

コマンド名は `lab` から `exercise-lab` に変わった（workspace の他のラボとの衝突を避けるため）。
サブコマンド・オプションは変わらない。個人ファイル（`configs/*.yaml`・`configs/formations/`・
`local_storage/`）の場所も変わらず、ツールはそれらを移動・削除・上書きしない。

Catalog を引くコマンドはローカルの dev サーバー（`apps/api/` で `mise run dev`、既定ポート 3000）を
相手にする。別の配備を指すときは `--base-url` を渡す。

### 本番の API へつなぐ

サンプル（`configs/evaluation.example.yaml`）の接続先は、本番の API（`https://muvluvgg.yamamotech.com`）にしてある。
自分の設定（`configs/*.yaml`、git の管理外）も同じ形に書き換える。
接続先は名前付きで並べてあり、ローカルへはコマンドごとに `--target local` で切り替える（下の「接続先を選ぶ」）。
本番は Catalog の取得を含むすべての API にアクセスキーが要る。キーはリポジトリのルートの `mise.local.toml`
（gitignore 対象）に書き、`mise exec --` を付けて実行すると環境変数 `MLGG_LAB_ACCESS_KEY` として渡る。
評価設定・計画・評価結果にはキーを書かない（ラボはキーを保存しない）。

```toml
# <リポジトリのルート>/mise.local.toml
[env]
MLGG_LAB_ACCESS_KEY = "<自分のアクセスキー>"
```

```bash
mise trust mise.local.toml   # 初回だけ（リポジトリのルートで）
mise exec -- uv run exercise-lab search init configs/evaluation.yaml
mise exec -- uv run exercise-lab units --grep 反逆 --base-url https://muvluvgg.yamamotech.com
```

Claude などのエージェントから探索を回すときも、同じく `mise exec -- uv run ...` で実行させる。
キーはコマンド・会話に出さず、`mise.local.toml` を読ませない（リポジトリの `CLAUDE.md` に同じ決まりがある）。

- `execution.api.targets.production` には `maxRunsPerRequest: 20` と `sendAccessKey: true` を書く。
  本番は1要求を30秒で打ち切り、演習の1試行に1秒前後かかる。1要求あたりの試行数を `search round` の既定（80）の
  まま送ると、打ち切られて部分結果が続く。要求あたりの試行数は、この設定値と `--max-runs-per-request` の小さい方になる。
  複合戦術演習は1試行が長いので `10` にする（下の「[所要時間と1要求あたりの試行数](#所要時間と1要求あたりの試行数)」）。
- 本番は、短い時間に呼び出しが集中すると 429 を返す。各コマンドは待ってから続きを送るので、そのまま待てばよい
  （標準エラーに `10秒待って送り直す（1/3回目）: 429 …` と出る）。案の数が多い `search propose`・`search repair`・`search combine`・
  `search stat-plans`・`search target-rate` で起きやすい。続けて断られて `api.maxRetries`（既定3）を超えると、エラーで止まる。
  待ち方は [`../README.md`](../README.md)「再開・予算・停止」にある。
- `units` / `memories` の `--base-url` の既定はローカルのままなので、本番を引くときは毎回渡す。
  アクセスキーは `--access-key` でも渡せるが、シェルの履歴に残るので `mise.local.toml` を使う。

### 接続先を選ぶ（`--target`）

```yaml
execution:
  api:
    defaultTarget: production # 省略時は local
    targets:
      local: { baseUrl: "http://localhost:3000" }
      production:
        baseUrl: "https://muvluvgg.yamamotech.com"
        maxRunsPerRequest: 20
        sendAccessKey: true
```

```bash
mise exec -- uv run exercise-lab search round "$search_dir" round.json        # defaultTarget
mise exec -- uv run exercise-lab search resume "$search_dir" --target local   # 残りをローカルで
```

- 使えるコマンドは、探索と評価で API を呼ぶもの全部: `search init`・`round`・`resume`・`propose`・`show`・`stat-plans`・
  `repair`・`combine`・`target-rate` と、`inspect`・`evaluate`・`resume`。
- 途中のラウンドも、版（`catalogRevision`・`engineRevision`）が同じ接続先なら替えて続けられる。残りの試行だけを送る。
  版が違えば結果を保存せずに止まり、接続先の名前と違っている版を出す。
- `search show`・`inspect` などの読み取りは、版が違う接続先では、その接続先の版で答えて注意を添える（これまでと同じ）。
- `targets` を書かずに作った探索では `--target` は入力エラーになる。付けなければ、保存された `baseUrl` で今までどおり動く。
- 接続先の一覧は `search init` のときに探索へ保存する。後から設定ファイルに足しても、作成済みの探索には効かない。
- キーの扱い・記録・既定値は [`../README.md`](../README.md)「接続先の切り替え」にある。

## 構成

| モジュール                                       | 役割                                                                      |
| ------------------------------------------------ | ------------------------------------------------------------------------- |
| `inputs/exercise.py`                             | 演習の編成YAML・演習ドラフトの読み書き、演習固有の検証、解決済み入力      |
| `inputs/combined.py`                             | 複合戦術演習の対戦入力YAMLの読み込み、固有の検証、解決済み入力            |
| `combined_evaluation.py`・`combined_analysis.py` | 複合戦術演習の計画の作成と記述統計                                        |
| `inputs/schema.py`                               | 演習・複合戦術演習の入力YAMLと、探索の変更案の JSON Schema の生成         |
| `statistics/daily_best.py`                       | 日次ベスト指標（UI統計の参照実装）                                        |
| `search_space.py`                                | 固定相手の探索のアダプター（戦術演習・複合戦術演習）                      |
| `search_config.py`                               | 戦術演習の探索設定の読み込みと、探索問題の作成                            |
| `combined_search_config.py`                      | 複合戦術演習の探索設定の読み込みと、探索問題の作成                        |
| `search_constraint_models.py`                    | 探索設定の `constraints` の形                                             |
| `search_constraints.py`                          | 行動順・付与先の制約を、プレビューの応答から判定する                      |
| `search_constraint_judge.py`                     | 制約の確認（作成時）と、候補ごとのプレビュー・判定                        |
| `search_stat_plans.py`                           | 制約を満たすギア案を集め、プレビューで確かめて並べる                      |
| `search_repair.py`                               | 制約の崩れた変更案を、ギアの最少の変更で直す                              |
| `search_combine.py`                              | 軸ごとの候補を組み合わせ、判定と修復へ渡して結果をまとめる                |
| `search_combine_changes.py`                      | 候補どうしの編成の差を取り出し、衝突を調べて1つの編成に合わせる           |
| `search_combine_formations.py`                   | 複合戦術演習で、編成ごとの差と出撃順を1つの候補に合わせる                 |
| `search_formation_diff.py`                       | 複合戦術演習の候補どうしの、出撃順の違いと編成間のユニットの移動          |
| `search_formation_results.py`                    | 複合戦術演習の候補の、編成ごとの成績の比較と、食い違いの検出              |
| `search_formation_table.py`                      | 編成ごとの成績の表（端末・markdown）                                      |
| `inspect_roster.py`                              | 詳細再生に出るユニットの呼び名（複合戦術演習の編成と登場回数）            |
| `inspect_count_views.py`                         | 詳細再生の効果の付与・会心・スキルの使用回数の表                          |
| `search_written_formation.py`                    | 編成全体で書いた変更案を、親からの操作に直す                              |
| `search_execute.py`                              | ラウンドを予算と制約を確かめてから送る（`search round`・`search try`）    |
| `search_try.py`                                  | 案の検証・見積もり・登録・一次試行・比較を続けて行う                      |
| `search_plan.py`                                 | 一次試行と確認試行で送る数・予算の残り・減らす数を見積もる                |
| `search_stat_model.py`                           | ギアの効きと開始時の効果の乗り方を、APIの答えから測る                     |
| `search_stat_rows.py`                            | 制約を、2体の値の差の条件へ書き換える                                     |
| `search_stat_program.py`                         | 条件を満たす最も少ないギアの変更を整数計画（scipy の HiGHS）で求める      |
| `search_target_rate.py`                          | 試行を再生し、能力値で対象を選ぶ指定が戦闘中に誰を選んだかを数える        |
| `search_export.py`                               | 候補をギアの変更ごと編成ライブラリの1件（複合戦術演習では編成ごと）にする |
| `cli.py`                                         | `exercise-lab` コマンド（入力補助）                                       |
| `catalog_listing.py`                             | `units`・`memories` の条件の確認・効果文での絞り込み・注記                |
| `search_pool.py`                                 | 探索の設定ファイルから、使ってよいユニット・メモリーだけを読む            |
| `search_comparison.py`                           | 1つの段階の比較に要る値を集める（`compare` と `search report` が共有）    |
| `notes_section.py`                               | 探索DBから `notes.md` の結果の節を作る                                    |
| `notes_file.py`                                  | `notes.md` の目印の間だけを書き換える                                     |
| `scripts/export_ui_parity_fixture.py`            | UI統計の fixture を書き出す                                               |

演習固有の受理条件は `inputs/exercise.py`、複合戦術演習固有の受理条件は `inputs/combined.py` の中だけにある。

## コマンド

| コマンド                    | 用途                                                                                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `exercise-lab import-draft` | UIで組んだ演習編成を編成定義YAMLへ変換する                                                                                            |
| `exercise-lab units`        | Catalog のユニットを属性・効果文・プールなどで検索してIDを引く                                                                        |
| `exercise-lab memories`     | Catalog のメモリーを効果文・プールなどで検索してIDを引く                                                                              |
| `exercise-lab formations`   | 編成ライブラリ（`tools/data/inputs/formations/`）のIDを一覧する                                                                       |
| `exercise-lab schema`       | エディタ補完用の JSON Schema を `tools/.schema/` へ生成する（全ラボ共通）                                                             |
| `exercise-lab evaluate`     | 評価設定から計画を保存し、戦術演習・複合戦術演習の評価APIで実行する                                                                   |
| `exercise-lab resume`       | 保存済みの評価実行の続きを実行する                                                                                                    |
| `exercise-lab status`       | 評価実行の進捗・予算・停止理由を表示する                                                                                              |
| `exercise-lab summarize`    | 保存結果のスコア等をケース別に要約する                                                                                                |
| `exercise-lab export`       | 保存結果を JSONL / CSV / JSON へ書き出す                                                                                              |
| `exercise-lab search`       | 対話型探索の作成・候補の登録・見積もり・実行・一括の試行・再開・確認・付与先の集計・`notes.md` の結果の節・編成ライブラリへの書き出し |
| `exercise-lab compare`      | 基準編成と変更候補を対応試行で比較する（表・markdown・JSON）                                                                          |
| `exercise-lab inspect`      | 保存した試行の詳細ログを再生し、スコア差を調べる                                                                                      |

評価コマンドのオプション・終了コード・出力形式は [`../README.md`](../README.md)「評価コマンド」にある。
`summarize` のスコア要約は観測結果の確認用で、日次ベスト等の目的関数（`exercise_lab.statistics`）は使わない。

### 戦術演習の初期設定

人が編集するYAMLは、[`configs/evaluation.example.yaml`](configs/evaluation.example.yaml) を写した
`configs/evaluation.yaml` と、`tools/data/inputs/formations/` に置く編成ライブラリの2種類。
`evaluation.yaml` の `enemy` に相手と配置を1回書き、`starts` に初期候補の編成IDを1件以上並べる。
編成IDはライブラリのファイル名から `.yaml` を除いたもの。相対パスは `evaluation.yaml` を基準に解決する。

`exercise-lab search init` は Catalog と照合した条件・育成データ・初期候補を探索ディレクトリに保存する。
この保存先を使い、Codex や Claude Code から `search candidates`・`search round`・`compare`・`inspect` を
呼び出して、次に試す変更を決める。ラウンド指示は JSON ファイルまたは標準入力で渡せる。

- メモリーの差し替えと並べ替えは個別に有効化できる。
  差し替えるときは、探索設定の `memoryPool` に使用可能な ID を明示する。
  差し替え候補はこのプールから作る。並べ替えは、候補が持つメモリーの順序だけを変える。
- ユニットの入れ替えと配置変更は個別に有効化できる。入れ替えを無効にした探索では、
  各起点のメンバーと人数を固定したまま配置変更やギア調整を試せる。入れ替えを有効にした場合は、
  `unitPool` に指定した ID から交代要員を選び、そのユニット自身の育成条件を適用する。
- プールには起点で使う ID も含める。差し替えを有効にした項目にプールの指定がない場合や、
  指定したプールに起点の ID が含まれない場合は、評価を送る前に入力エラーを返す。
  差し替えを無効にして対応するプールを省略すると、起点の ID を使う。
  Catalog を渡すと ID の存在とユニット区分を検証する。固定枠の条件には既存の探索基盤を使う。
- `gear.mode: ADJUSTABLE` で、ユニットごとにギアを付け替える。1人9枠までで、同じ能力は
  段階・等級を問わず1人につき最大3個。使用可能な能力・段階・等級は `gear` で絞れる。
  編成全体の個数制約は、`resourceLimits` を指定した場合に適用する。
  能力・段階・等級の許可（`allowedStats`・`allowedTiers`・`allowedGrades`）を当てる範囲は `appliesTo` で選ぶ。
  `ALL`（既定）は送るギアすべて、`CHANGED` は育成条件（手持ちデータと `trainingOverrides`）のギアから変えたギア
  （追加・置き換え）だけで、外すことは常に許す。速度のギアだけを調整するなら `allowedStats: [ACTION_SPEED]` と
  `appliesTo: CHANGED` を組み合わせる（`ALL` だと、攻撃力などのギアを持つユニットの案はすべて弾かれる）。
  1人の個数・同じ能力の上限・`resourceLimits` は、`appliesTo` に関係なく送るギア全体で判定する。
- 起点の編成ライブラリに `gears` を書いてあるユニットは、そのギアを着けた状態から始まる。`adjustableUnitIds`、能力・段階・等級の
  許可、1人の個数は、起点から変えたユニットとギアだけに当てる（`appliesTo: ALL` でも、起点のギアそのものは違反にしない）。
  `gear.mode: FIXED` の探索でも使え、起点から変えることだけを拒む。手持ちの記録のギアへ戻すことも変更に数えるので、
  `FIXED` の探索では、そのユニットを一度外して入れ直した案は違反になる。`resourceLimits` は起点にも当てる。
- ギアに在庫は無い（同じギアをいくつでも用意できる）ので、手持ちデータにある数は判定しない。手持ちより多く使う候補も
  そのまま登録して評価できる。編成全体で使う数を絞りたいときは `resourceLimits` を書く。
  - 以前の設定の `gear.inventory` は廃止した。書いてあると `search init` が入力エラーにするので、その行を消す。
  - `gear.inventory` を使って作った探索も、そのまま開いて続けられる。手持ちの数の判定はしなくなる。
- `trainingOverrides` で、ユニット定義IDごとに育成（`level`・`rank`・`gears`・`module`）を上書きできる。
  手持ちデータを写した後に重ね、書いた項目だけが効く（書かなかった項目は手持ちデータ、無ければAPIの既定値のまま）。
  記録の無いユニットを補う用途を想定する。対象は使用可能プールのユニットに限り、値域外の値、同じ能力のギア4個以上、1項目も書かない上書きは
  `search init` で止める。補ったユニットは「手持ちデータに無い」の警告が「設定で補った」に変わり、記録のある
  ユニットを上書きすると、その旨を警告に残す。`inputs.playerData` が無い探索でも使え、そのときは学園レベルを
  全系統1として強化計算する。結果は探索問題へ保存し、探索の途中で読み直さない。
- `constraints` に、行動順・付与先・ユニット・配置・メモリーの条件を書く。候補を登録・評価する前に判定する
  （[行動順・付与先などの制約](#行動順付与先などの制約constraints)）。
- `objective` に目的指標、`trials` に初回試行数と追加検証の候補数・試行数・seed、
  `execution` に探索全体の試行予算を指定する。追加検証の seed は初回と分ける。
- フルート演習の `saya-carry-manners` を起点とする探索では、ユニット5人を固定し、
  配置変更・指定プール内でのメモリー差し替えと並べ替え・ギア調整を対象にする。

プールと固定枠のモデルは [探索の共通基盤](../README.md#探索の共通基盤固定相手) を再利用する。

### 行動順・付与先などの制約（`constraints`）

`space` の範囲・固定指定で書けない条件を宣言する。どの項目も任意で、書いたものをすべて満たすことを求める。
`id` は結果の表示とエラーで使う名前で、`constraints` の中で一意にする。

```yaml
constraints:
  statOrder:
    - id: suiran-before-saya
      stat: ACTION_SPEED
      sequence: # どれか1つの並びが、間を空けずに現れること
        - [UNIT_SUIRAN_CHAOS, UNIT_SAYA_BUNNY]
        - [UNIT_SUIRAN_CHAOS, UNIT_MERU_BESIDE, UNIT_SAYA_BUNNY]
      wrap: true # 最後 → 最初もつながるとみなす（ACTION_SPEED だけ。既定 true）
    - id: saya-top-attack
      stat: ATTACK
      highest: UNIT_SAYA_BUNNY # lowest も書ける
      among: [UNIT_SAYA_BUNNY, UNIT_ELENA_MOODMAKER] # 省くと味方全員
      margin: 5% # 数値なら絶対値。既定 0
  targeting:
    - id: meru-ps2-to-saya
      owner: UNIT_MERU_BESIDE # ユニットかメモリーのID
      skill: SKL_MERU_BESIDE_PS2 # メモリーでは省く
      binding: TGT_HIGHEST_ATTACK_ALLY # 能力値で選ぶ指定が1つだけなら省ける
      to: [UNIT_SAYA_BUNNY] # 書いたうちの誰かが選ばれること
      side: ALLY # owner の陣営。演習の敵のスキルなら ENEMY。既定 ALLY
      margin: 0
      required: true # false なら違反しても登録でき、結果だけ出す。既定 true
  units:
    - { id: one-healer, anyOf: [UNIT_A, UNIT_B], min: 1 }
    - { id: not-together, anyOf: [UNIT_C, UNIT_D], max: 1 }
    - { id: two-supporters, role: SUPPORT, min: 2 } # プールの中の役割で数える
  placement:
    - { id: saya-rear, unit: UNIT_SAYA_BUNNY, row: REAR } # column も書ける
  memories:
    - { id: speed-memory, anyOf: [MEM_OJOSAMA_MANNERS, MEM_STRANGERS], min: 1 }
```

- **値の出どころ:** `statOrder`・`targeting` は、開始時点プレビュー（`search show` と同じ API。乱数は `battleSeed` の
  試行0に固定）の結果だけで判定する。能力値や対象選択をラボで計算し直さない。残りは編成の形だけで判定する。
- **`statOrder`:** `sequence`・`highest`・`lowest` のどれか1つを書く。
  - `stat` はギアの能力名（`ACTION_SPEED`・`ATTACK`・`DEFENSE`・`MAXIMUM_HP`・`CRITICAL_RATE`・`CRITICAL_DAMAGE_BONUS`・
    `AFFINITY_BONUS`）。`ACTION_SPEED` は最初の行動キューの順と切り捨て後の速度で、ほかは最初の行動の直前の値で比べる。敵は除く。
  - `sequence` は値の大きい順（速度なら行動順）に並べる。並びの味方が、並びの外も含むほかの味方と切り捨て後の速度で
    同じ値なら違反にする（実機とエンジンで順が割れると、並びに割り込まれるおそれがあるため）。
    2枠に置いた同じユニットどうしの同値は、入れ替わっても並びが変わらないので違反にしない。
  - 編成にいるユニットだけで成り立つ `sequence` が1つも無ければ違反。別の編成も比べるときは、その編成用の並びを足す。
  - `highest`・`lowest` は、いちばん近い相手との差が `margin` 以上（既定の0では同値だけを違反にする）。割合は相手の値に対する割合。
- **`targeting`:** 戦闘開始時・ターン開始時に発動した指定は実際に選ばれた相手（複数回なら全部）、
  発動していない指定は最初の行動の直前の盤面で選ぶ相手で判定する。
  - `owner` が編成にいない候補では「対象外」になり、違反にしない。
  - `margin` は、`to` の外の相手に選択が移るまでの値の差。能力値より先に比べるキーを持つ指定
    （`SELF_LOWEST_PRIORITY` など）では差を余裕として読めないので、`margin` を0にする（0より大きいと違反になる）。
  - 発動の契機で対象が決まる指定は、`required: true` だと設定エラー、`false` だと「判定なし」。
  - HP割合・現在HP・EXゲージ・累計ダメージで選ぶ指定は書けるが、ギアで動かしにくいので `search init` が警告する。
- **`units`・`memories`:** `min`・`max` の少なくとも一方を書く。`role` は `search init` の時点で、使用可能プールの中の
  その役割（`PHYSICAL_ATTACKER`・`EN_ATTACKER`・`TANK`・`SUPPORT`・`CONTROL`）のユニットに展開して探索へ写す。
- **`placement`:** 編成に入れたときの行・列。入れること自体は `space.fixedUnits` か `units` の `min` で求める。

| コマンド            | 動き                                                                                                                                    |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `search init`       | 起点を判定する。違反は `warnings` に出すだけで、探索は作る。IDの誤り、存在しないスキル・指定は入力エラー                                |
| `search propose`    | `--dry-run` でも判定する。必須の違反は `REJECTED`                                                                                       |
| `search round`      | 送る前に、起点以外の候補を判定する（`--dry-run` でも）。違反が1件でもあれば何も送らずに終了コード `1`                                   |
| `search try`        | 登録の前に、案と `--candidate` の候補を判定する。違反があれば、何も登録・送信しない（`--skip-rejected` なら除いて進む）                 |
| `search stat-plans` | 必須の `statOrder`・`targeting` を満たすギア案を出す（[使い方](#制約を満たすギア案を出すsearch-stat-plans)）                            |
| `search repair`     | 必須の `statOrder`・`targeting` の違反を、ギアの変更で直す（[使い方](#崩れた案をギアで直すsearch-repair)）                              |
| `search combine`    | 軸ごとの候補を合わせた組を `search repair` と同じく判定し、直す（[使い方](#別の軸の変更を組み合わせるsearch-combine)）                  |
| `search candidates` | `units`・`placement`・`memories` だけで絞る。判定していない `statOrder`・`targeting` は `notJudgedConstraints` に出す                   |
| `search show`       | 制約ごとに、満たす／違反／対象外／判定なし、実際の並びや相手、余裕を表と JSON の `constraints` に出す（起点も実際の結果をそのまま出す） |

`statOrder`・`targeting` の無い探索では、`search init`・`search propose`・`search round` はプレビュー API を呼ばない。ある探索で API に
接続できず判定できないときは、登録も送信もせずにエラーで止まる。作成済みの探索へ後から制約を足すことはできない。

### チャットから探索を進める

ここにはコマンドの仕様を書く。Claude Code に探索を任せるときの手順は Skill にある。戦術演習は `muvluvgg-exercise-search`
（[`SKILL.md`](../../.claude/skills/muvluvgg-exercise-search/SKILL.md)）、複合戦術演習は `muvluvgg-combined-exercise-search`
（[`SKILL.md`](../../.claude/skills/muvluvgg-combined-exercise-search/SKILL.md)）を使う。編成の知見は
[`ORCHESTRATION.md`](ORCHESTRATION.md) にある。

大量試行と詳細再生を利用できる API で実行する。開発サーバーには `EVALUATION_ENDPOINT_ENABLED=true` を設定する。
本番の API へは、[本番の API へつなぐ](#本番の-api-へつなぐ) のとおり `mise exec --` を付けてキーを渡す。

```bash
mise exec -- uv run exercise-lab search init configs/evaluation.yaml
mise exec -- uv run exercise-lab search candidates "$search_dir" --parent "$baseline" --kind memory
```

`search_dir` と `baseline` は初期化の `searchDir` と `initialCandidates[].candidateId` から取る。
`--kind` は `memory`、`placement`、`gear`、`unit`。候補一覧の `proposal` をそのままラウンド指示に使える。
`nextOffset` があれば次の `--offset` に使う。`--parent` と `--kind` を省くと、登録済みの編成と各枠に適用するギアを返す。
`--parent` と `--kind` を指定したときは、有効な案の数（`total`）と、制約で弾いた案（`rejected`）も返す。
`rejected` は弾いた数と、理由ごとの件数・例（変更の内容）を、件数の多い順に並べる。理由の文は枠の位置・ギアの番号を除いてまとめる
（例: `UNIT_X: 能力 ATTACK は許可されていない`）。有効な案が0件のときは、標準エラーにも `0件。主な理由: …` を出す（終了コードは `0`）。弾いた案も無い（設定で無効・変える対象が無いため、
変更を1つも作れなかった）ときは、そのことを `0件。--kind … の変更を1つも作れなかった` として出す。

```bash
mise exec -- uv run exercise-lab search round "$search_dir" - <<JSON
{
  "id": "memory-01",
  "phase": "screening",
  "candidateIds": ["$baseline"],
  "proposals": [{"parentId": "$baseline", "operations": [
    {"kind": "replaceMemory", "index": 0, "memoryId": "$memory"}
  ]}],
  "runIndices": [0, 1, 2, 3, 4]
}
JSON
```

添字は0始まりで、配置変更後も元のユニット列の順で指定する。ひとつの提案に複数の操作を並べると、
その順で適用した編成を評価する。手動の指示では以下の操作を使える。

| `kind`          | 操作に必要な項目                                                      |
| --------------- | --------------------------------------------------------------------- |
| `replaceMemory` | `index`、`memoryId`                                                   |
| `swapMemories`  | `first`、`second`                                                     |
| `moveMemory`    | `index`、`destination`                                                |
| `replaceUnit`   | `index`、`unitId`                                                     |
| `moveUnit`      | `index`、`position`                                                   |
| `swapPositions` | `first`、`second`                                                     |
| `setPositions`  | `positions`（全ユニット分の配置）                                     |
| `setGears`      | `index`、`gears`（そのユニットのギア全体）                            |
| `replaceGear`   | `index`、`gearIndex`、`gear`。末尾の次の枠で追加し、`null` で取り外す |

`runIndices` の代わりに `"runs": N` を渡すと、そのフェーズの seed の試行0〜N−1をどの候補にもそろえる。
両方を省略すると `trials.screeningRuns` または `trials.confirmationRuns` を同じ意味で使う。
候補ごとに、指示した番号のうち評価済みのものは再利用して送らず、足りない番号だけを送る
（`runIndices` で評価済みの番号を含めても止めない。閉じたラウンドで完了しなかった番号は送り直す）。
そのため、試行数の違う候補もまとめて1ラウンドに入れれば、同じ番号の集合で対応のある比較ができる。
例: 基準が試行0–31を評価済みなら、基準と新しい候補を `"runs": 32` で指示すると、新しい候補の32試行だけを送る。
再利用した試行は送信予算に数えず、予算は送る試行だけで判定する（予算を使い切っていても、再利用だけで済む指示は通る）。
すべての候補がそろっていれば送信せずに `ALREADY_COMPLETE` で終わる（終了コード `0`）。
結果の `execution.candidates` に、候補ごとの再利用数（`reusedRuns`）、送信予定数（`plannedRuns`）、
実際に送った試行数（`sentRuns`。再送を含み、送信予算と同じ数え方）、完了数（`completedRuns`）が載る。
`--max-requests` や予算で途中で止まると、`sentRuns` は `plannedRuns` より少なくなる。合計は `execution.plannedRuns` と `execution.sentRuns`。
`search round --dry-run` は再利用と送信予定（`plannedRuns`・`plannedRunIndices`）だけを返し、送信も保存もしない（`stopReason: DRY_RUN`）。
確認試行は `phase: confirmation` を使い、選んだ候補と基準を確認 seed でそろえる。

探索の送信予算には部分応答・再送も含む。一次探索では、確認用に
`confirmationRuns × (finalists + 初期候補数)` から確認フェーズの送信済み試行を引いた分を予約する。
同じ `id` と指示の再送は、開いていれば残りを続け、閉じていれば送信済みの状態を返す。
`search round` / `search resume` の終了コードは成功が `0`、入力・計画時の失敗が `1`、
評価が未完了で停止した場合が `2`、キーボード中断が `130`。
`search resume "$search_dir" --max-runs-per-request 20` で送信サイズをさらに絞れる。
部分応答を受けた後は自動でサイズを絞り、再開時もその上限を引き継ぐ。`--max-requests` はそのコマンド内の送信回数を制限する。
送信予算切れ等で続けられないときは `search resume --close-partial` で完了分を確定できる。
そのラウンドで完了しなかった番号は、次のラウンドで同じ番号を指示すれば送り直す。
開いているラウンドがあるうちは新しいラウンドを作らず（`INVALID_REQUEST`）、先に `search resume` で続ける。

### 起点を下回る案を途中で落とす（`search round --until-separated`）

```bash
mise exec -- uv run exercise-lab search round "$search_dir" work/round.json --until-separated --baseline saya-carry-manners [--dry-run]
```

一次試行のラウンドを8戦・16戦・`runs` 戦（省くと `trials.screeningRuns`）の時点に分けて送り、少ない試行で起点を下回ると分かった案を
次の時点から外す。明らかに悪い案へ `runs` まで送らずに済む。`runs` が16以下なら、それより小さい時点だけを使う。時点と基準は変えられない。

- **落とす条件:** 目的の値（`objective.metric`。5戦ベスト期待値か1戦平均）の起点との差の、99%区間の全体が0より下のとき。区間は `compare` と
  同じ計算で、その時点までの試行（0〜7、0〜15）だけを使う。評価済みの試行がもっとあっても使わない。
- **落とさない案:** 起点を上回って見える案は止めず、`runs` まで送る。起点も `runs` まで送るが、ほかの案がすべて落ちたらそこで終える。
- **指示:** `candidateIds`・`proposals`・`runs` はふつうのラウンドと同じ。`--baseline`（ラベルか候補ID）の候補も指示に入れる。評価済みの試行は
  再利用する。確認試行（`phase: confirmation`）と `runIndices` には使えない。
- **予算:** 最初の1戦の前に、誰も落ちなかった場合の数で確かめる。足りなければ1戦も送らずに `BUDGET_EXHAUSTED` で止まる。落ちて余った
  ぶんは予算に残る。`--dry-run` の `plannedRuns` も、誰も落ちなかった場合の数。
- **ラウンド:** 時点ごとに1つ作り、IDは `<id>-8`・`<id>-16`・`<id>-32` のようになる（送るものが無い時点は作らない）。
- **結果:** `execution.candidates` は、全時点を合わせた候補ごとの送信数・完了数。`execution.untilSeparated` に、落とした候補（`stopped`。
  時点 `runs`・差 `delta`・`confidenceInterval99`）と、送らずに済んだ試行数（`skippedRuns`）が載る。落とした候補は `search status` の
  `stoppedCandidates` にも残る。
- **中断と再実行:** 途中で止まったら、`search resume` の後に同じ指示をもう一度送る（`search resume` は開いている時点だけを終える）。済んだ
  時点は送り直さず、保存した判定を使う。内容・`runs`・`--baseline` を変えた指示には、新しい `id` を付ける。
  `--close-partial` で欠けたまま閉じた時点では、試行のそろわない案を判定せずに次の時点へ進める。
- **落とした案を調べる:** ふつうの `search round` で `runs` を指定すると、続きから足せる。

### 案の検証から比較までを1度に行う（`search try`）

```bash
mise exec -- uv run exercise-lab search try "$search_dir" work/units.json --baseline saya-carry-manners \
  --round-id round-03 --runs 32 --until-separated [--candidate 新A] [--skip-rejected] [--dry-run] \
  [--finalists 3] [--confirmation-runs 96] [--format table|json] [--target local]
```

一次試行を、`search propose` → `search plan` → `search round` → `compare` の順に続けて行い、比較の表まで出す。判定と計算は
それぞれのコマンドと同じで、送る試行も結果も1つずつ実行したときと変わらない。確認試行は送らない。

- **案:** `search propose` と同じ形の JSON（`-` は標準入力）。登録済みの候補は `--candidate`（ラベルか候補ID）で一緒に試せる。
  `--candidate` だけなら案のファイルは省く。
- **基準:** `--baseline` の候補は、書かなくても同じラウンドに入る。評価済みの試行は再利用する。
- **送る前に止まるとき:** 次のどちらかなら、案の登録も試行の送信もせずに、見積もりの表と理由を出して終了コード `1` で終わる。
  - 使えない案がある（`REJECTED`）。`--skip-rejected` を付けると、その案を除いて進む。使える案が1つも無ければ止まる。
  - 確認試行まで含めて予算に収まらない（`SHORTAGE`）。`search plan` の `不足` と同じ判定で、減らす数（`収めるには`）も同じ。
- **`--dry-run`:** 検証と見積もりまでを行い、何も保存しない。`search plan` と違い、`statOrder`・`targeting` も判定する。
- **`--until-separated`:** [`search round` と同じ](#起点を下回る案を途中で落とすsearch-round---until-separated)。
- **中断と再実行:** 途中で止まったら（終了コード `2`・`130`）、`search resume` の後に同じコマンドをもう一度実行する。案は二重に登録されず、
  足りない試行だけを送って比較まで進む。始めた指示の続きは、見積もりの不足では止めない（予算は送る前にも確かめる）。
  案・`--runs`・`--baseline` を変えるときは、新しい `--round-id` を付ける。
- **表の出力:** 比較の表に続けて、除いた案と理由、途中で落とした案、この指示で送った試行数の合計、残りの予算を出す。
- **JSON:** `status`（`COMPLETED`・`STOPPED`・`REJECTED`・`SHORTAGE`・`DRY_RUN`）、`proposals`（`search propose` の結果。親との差分は
  `diff`）、`rejected`、`plan`（`search plan` の結果）、`execution`（`search round` の結果）、`sentRuns`、`budget`、
  `comparison`（`compare --format json` の結果）。進まなかった段階は `null`。
- **終了コード:** 送る前に止まれば `1`、送り始めてからは [`search round`](#チャットから探索を進める) と同じ。

### 送る前に試行数と予算を見積もる（`search plan`）

```bash
mise exec -- uv run exercise-lab search plan "$search_dir" --candidate saya-carry-manners --candidate 新A --runs 32
mise exec -- uv run exercise-lab search plan "$search_dir" --candidate saya-carry-manners --proposals work/combine.json
mise exec -- uv run exercise-lab search plan "$search_dir" --candidate saya-carry-manners --count 35 \
  [--runs 32] [--finalists 3] [--confirmation-runs 96] [--format table|json]
```

一次試行と、その後の確認試行で送る数を合わせて、予算に収まるかを返す。API は呼ばず、候補の登録も試行の送信もしない。

- **候補の指定:** 次の3つを組み合わせられる。並びは `--candidate`・`--proposals`・`--count` の順で、同じ候補は1度だけ数える。
  - `--candidate`: 登録済みの候補（ラベルか候補ID）。比べる起点も書く（自動では一次試行に入れない）。
  - `--proposals`: `search propose` へ渡す前の案のファイル（`-` は標準入力）。使えない案は数えず、`rejected` に理由を出す。
    `statOrder`・`targeting` は開始時点のプレビューが要るので判定しない（`notes` にその旨を出す）。
  - `--count`: まだ中身の無い案の数。
- **既定値:** 設定の `trials` の `screeningRuns`・`finalists`・`confirmationRuns`。引数で変えて試せる。設定は変わらない。
- **一次試行（`screening`）:** 候補ごとの再利用（`reusedRuns`）と送る数（`plannedRuns`）。同じ候補と `runs` の `search round --dry-run` と一致する。
- **確認試行（`confirmation`）:** 残りの候補 `finalists` 件と起点の、`confirmationRuns` 戦ずつ。その番号で評価済みのぶんは引く。どの候補が
  残るかは決まっていないので、足りない数の多い候補が残るとみなす（指定した候補で枠が埋まらなければ、残りは新しい候補とみなす）。
- **予算（`budget`）:** 上限・送信済み・この計画で送る数（`planned`）・終わった後の残り（`after`）・不足（`shortage`）。
  再送のぶんは見込まない。`limitedBy` は何で足りないか。
  - `TOTAL`: 一次試行と確認試行の合計が、残りの予算を超える。
  - `ROUND_RESERVE`: 合計は収まるが、一次試行が `search round` の上限を超える。`search round` は設定の `trials` で決まる確認用の確保
    （`reservedForConfirmation`）を残して止めるので、`--finalists`・`--confirmation-runs` を減らしても送れる数は増えない。
  - 確認試行を1度終えた探索では、`reservedForConfirmation` は小さくなる（送信済みの確認試行をすべて引くため）。次の候補の確認に要る数は
    `confirmation` の方に出る。`search round` が通す指示でも、確認まで足りなければここでは不足になる。
- **足りないとき:** `reduceTo` に、収まる値を2通り出す。`candidates` は試行数を変えずに上から何案までか（起点も1案に数える。`0` は1案も
  送れない）、`runs` は案を変えずに何戦までか（`null` は1戦も送れない）。
- **見分けられる差の目安（`detectableDifference`）:** 起点と16戦以上そろった候補の、目的の値（`objective`）の差の95%区間の半幅を、1/√試行数 で
  換算した中央値。一次試行と確認試行のそれぞれに出す。この探索にそうした候補が無ければ `null`（「まだ出せない」）。足りる・足りないの判定はしない。
  複合戦術演習では[変えた編成ごとに分ける](#編成ごとの成績を調べて採用案を残す)。
- **所要時間の目安（`duration`）:** この探索で完了したラウンドの、1試行あたりの時間（待ち時間・再送を含む）から求める。実績が無ければ `null`。
- **終了コード:** 収まれば `0`、不足か入力の誤りなら `1`。開いているラウンドがあると、`search round` と同じく先に `search resume` を求めて止まる。

### 複合戦術演習の探索

1〜3編成の並びを1つの候補として、全編成の合計スコアで比べる。初期設定は
[`configs/combined-exercise-search.example.yaml`](configs/combined-exercise-search.example.yaml) を写して書く
（`enemy` の代わりに `encounter` を書いた設定が複合戦術演習になる）。コマンドの使い方は戦術演習と同じ。

```yaml
encounter: ENC_COMBINED_202612
starts:
  - id: baseline # 起点の候補のラベルになる
    formations: [{ library: first }, { library: second }, { library: third }] # 出撃順
```

```bash
mise exec -- uv run exercise-lab search propose "$search_dir" - <<'JSON'
{"parent": "baseline", "label": "2番目のメモリー違い", "operations": [
  {"kind": "replaceMemory", "formationNumber": 2, "index": 0, "memoryId": "MEM_KOI"}
]}
JSON
```

- **候補**: 出撃順だけが違う並びも別の候補になる。編成ライブラリの参照だけを書け、中身は直接書けない。
- **操作**: 戦術演習と同じ操作（ギアの操作を除く）に、変える編成の番号 `formationNumber`（1始まり）を必ず付ける。
  ほかの編成は変わらない。戦術演習の探索では `formationNumber` は入力エラー。編成をまたぐ操作は[次の節](#編成をまたぐ変更出撃順ユニットの交換再登場)にある。
- **編成全体で書く**: 操作の代わりに、変える編成だけを `formations` に書ける（[書き方](#変更後の編成で案を書く)）。
- **範囲**: `space` は全編成に共通の範囲。編成番号ごとに変えるときは `formationSpaces` に書き、書いた項目だけが優先する。
  固定ユニット・固定メモリーは、どの編成のものかが分かるよう `formationSpaces` にだけ書ける。プールを省くと、全起点の全編成にあるIDを使う。
- **再登場**: 1編成内の重複はできない。別の編成への再登場は既定で制限せず、`appearances` の `default`（全ユニット）と
  `units`（ユニットごと。こちらが優先）で、入れてよい編成の数の上限を決める。上限は起点にも当てる。
- **ギア**: 固定。ギアの操作（`setGears`・`replaceGear`）と `gear` の設定は入力エラー。入れ替えで入ったユニットは手持ちデータ
  （`trainingOverrides` があればその値）のギアを使う。起点の編成に `gears` を書いてあるユニットは、手持ちデータよりそのギアを優先し、
  どの編成に入れても同じギアで戦う（`gears` を書いていない編成のそのユニットにも当てる）。同じユニットに、起点・編成ごとに違う
  `gears` を書くと `search init` が入力エラーにする。
- **目的**: `objective` を省くと `EXPECTED_DAILY_BEST`・`bestOf: 5`（合計スコアの「5回のうちのベスト」の期待値）。
- **使えるコマンド**: `search init`・`candidates`（登録済みの一覧だけ）・`propose`・`plan`・`try`・`combine`・`round`・`resume`・`status`・`label`・
  `report`・`export-formation` と `compare`・`inspect`。ほかのコマンドと、`constraints`（`statOrder`・`targeting` など）は未対応のエラーにする。

`search init`・`status` の `initialCandidates` は `startId`・`formationIds`・`candidateId` を返す。

`search init` の `warnings` には、手持ちデータに無いユニットに加えて、ギアの記録が3個未満のユニットも出る。ギアは固定なので、
どちらも本来より低く評価される。

#### 所要時間と1要求あたりの試行数

3編成の候補を、1要求あたりの試行数と同時に送る本数を変えて測った（2026-12-26。各1回の計測で、CLI の起動時間を含む）。

| 接続先   | 送り方                   | 所要   | 1試行あたり | 備考                            |
| -------- | ------------------------ | ------ | ----------- | ------------------------------- |
| 本番     | 1要求5試行、5試行        | 10.2秒 | 2.04秒      |                                 |
| 本番     | 1要求10試行、10試行      | 17.9秒 | 1.79秒      | 別の回は16.6秒                  |
| 本番     | 1要求20試行、20試行      | 34.1秒 | 1.71秒      | 2試行を送り直した（送信22試行） |
| 本番     | 10試行の要求を2本同時    | 22.7秒 | 1.14秒      |                                 |
| 本番     | 10試行の要求を3本同時    | 37.2秒 | 1.24秒      | 4試行を送り直した（送信34試行） |
| ローカル | 1要求40試行以下、400試行 | -      | 0.40秒      | `search plan` の実績（1本ずつ） |
| ローカル | 10試行の要求を4本同時    | 6.4秒  | 0.16秒      | 1本だけなら4.7秒（0.47秒）      |

- 本番は1要求を30秒で打ち切るので、`maxRunsPerRequest` は `10` にする。
- 要求は既定で1本ずつ送る。ローカルへは `maxConcurrentRequests` で重ねて送れる（[`../README.md`](../README.md)
  「要求を重ねて送る」）。版が同じなら、長いラウンドはローカルへ送る方が早い。

#### 編成をまたぐ変更（出撃順・ユニットの交換・再登場）

| `kind`              | 操作に必要な項目                                                                                                       | 要る `moves`        |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `swapFormations`    | `formationNumbers`（入れ替える2つの編成の番号）                                                                        | `reorderFormations` |
| `reorderFormations` | `order`（今の編成番号を、新しい出撃順に並べたもの。`[3, 1, 2]` は3番目の編成を最初に出す）                             | `reorderFormations` |
| `swapUnits`         | `first`・`second`（それぞれ `formationNumber`・`index`）。別の編成にいる2体を交換する                                  | `replaceUnits`      |
| `copyUnit`          | `source`・`destination`（それぞれ `formationNumber`・`index`）。`source` のユニットを `destination` の枠へ再登場させる | `replaceUnits`      |

```json
{
  "parent": "baseline",
  "label": "白奈とラミを交換して逆順",
  "operations": [
    {
      "kind": "swapUnits",
      "first": { "formationNumber": 1, "index": 1 },
      "second": { "formationNumber": 2, "index": 0 }
    },
    { "kind": "reorderFormations", "order": [3, 2, 1] }
  ]
}
```

- **番号**: その操作の時点の出撃順で数える（出撃順を変えた後の操作では、変えた後の番号）。
- **配置**: 相手のいた枠と配置に入る。変えるときは `swapUnits` の `first`・`second`、または `copyUnit` に `position` を書く
  （移った先での配置。`moves.moveUnits` も要る）。`position` で埋まっている配置を選ぶと違反になる。
- **育成とギア**: ユニットに付いて移る。
- **再登場**: `copyUnit` は元の編成にもユニットを残し、`destination` の枠にいたユニットを外す。
- **候補ID**: できあがった編成の並びだけで決まる。違う操作で同じ並びになれば、同じ候補になる。
- **編成番号ごとの範囲**: `formationSpaces` は並べ替えた後の番号に当てる。1番目に固定したユニットのいる編成を2番目へ移すと違反になる。

`propose` の `diff` と `compare` の `changes` は次を返す。`diff.gearsFromRecord` は無い。

- `formationOrder`: 出撃順の違い。候補の出撃順に、元（親・基準）の編成番号を並べたもの。変わらなければ `null`
- `unitMoves`: 編成が変わったユニット。`kind` は `MOVED`（移った）・`REAPPEARED`（元の編成にも残して登場を増やした）・`WITHDRAWN`（登場を減らした）。
  `before`・`after` は、そのユニットのいる枠のすべて（`formationNumber`・`index`。`before` は元の番号、`after` は候補の番号）。
  出撃順も変えた候補では番号の意味が変わるので、`after` の枠には、その編成の元の番号 `beforeFormationNumber` も入る。
  編成が丸ごと動いただけのユニットは出さない
- `formations`: 対応する編成どうしの、違いのあるものだけ。`formationNumber` は候補の番号、`beforeFormationNumber` は比べた元の編成の番号、
  中身は `units`・`memories`

編成の対応は、ユニットとメモリーの数が合う編成どうしのうち、出入りするユニットとメモリーが最も少なくなる並びで決める（同数なら出撃順は変わっていないとみなす）。そのため、半分を超えるユニットを
交換した案は「出撃順を変えて、残りを交換した」と出ることがある。編成の数が違う候補は同じ番号どうしで比べ、片方にしか無い編成は、
`units`・`memories` の代わりに編成全体を `before`・`after` に入れる（無い側は `null`）。

#### 出撃順と編成の変更を掛け合わせる

```bash
# 出撃順の全通り（起点も含めて、2編成なら2通り、3編成なら6通り）
mise exec -- uv run exercise-lab search combine "$search_dir" --base baseline --formation-orders all
# 登録済みの交換の案と掛け合わせ、そのまま propose へ渡せる形で書き出す
mise exec -- uv run exercise-lab search combine "$search_dir" --base baseline \
  --axis baseline,白奈とラミ --formation-orders 321,213 --proposals-out work/orders.json
```

[`search combine`](#別の軸の変更を組み合わせるsearch-combine) を使う。違うところは次のとおり。

- **`--formation-orders`**: `all` か、`--base` の編成番号を新しい出撃順に並べたものを `,` で区切る（`321` は逆順）。1つの軸として、ほかの軸の変更を
  合わせた後に当てる。`--axis` は1つでも、無くてもよい。ラベルは `順321`。
- **編成の変更**: 候補と `--base` の、同じ番号の編成どうしの違いを使い、編成ごとに合わせる。衝突は `formationNumber` 付きで出す。
  編成の数が違う候補は組み合わせられない。
- **出撃順だけを変えた候補**は、`--formation-orders` が無ければ `--axis` にも書ける。出撃順の変更として合わせ、違う出撃順どうしは `FORMATION_ORDER` の衝突になる。
  出撃順と編成の中身の両方を変えた候補を掛け合わせるときは、その出撃順の候補を `--base` にする。
- **違反**: ギアを変えないので直さない。登場回数の上限や編成ごとの範囲に触れる組は `UNREPAIRABLE` になり、`problems` に理由が出る。`--removable` は入力エラー。
- **差分**: 組ごとに、`--base` との差を `diff`（上と同じ形）と `diffLines`（表示名で書いた文）に出す。表では `起点との差` の列に出る。
  文の編成番号は、出撃順を変えた組でも、すべて `--base` の番号。

良し悪しの予測や絞り込みはしない。送る数は `search plan --proposals work/orders.json` で見積もる。

#### 編成ごとの成績を調べて採用案を残す

```bash
# どの編成が伸びたか
mise exec -- uv run exercise-lab compare "$search_dir" --baseline baseline --candidate 2番目のメモリー違い
# 差の出た編成だけを再生して調べる
mise exec -- uv run exercise-lab inspect "$search_dir" --baseline baseline --candidate 2番目のメモリー違い \
  --run-index 3 --formation 2 --view damage-by-unit
# 採用案を saya-1.yaml・saya-2.yaml・saya-3.yaml に書き出す
mise exec -- uv run exercise-lab search export-formation "$search_dir" 2番目のメモリー違い --as saya
```

採否は合計スコア（「5回のうちのベスト」の期待値の差と区間）で決める。編成ごとの値は、差の理由を調べるために出す。
編成ごとのスコアは、その編成の出撃から次の編成の出撃までに入ったスコア。前の編成が残した継続ダメージも、出撃中の編成のスコアになる。

- **`compare`**: 合計の表の各行に、編成ごとの基準との差（編成1・編成2・編成3）を出す。その下の「編成ごとの成績」の表に、平均スコア・
  基準との差・ブレイク数・生存ターン・全滅した試行の割合を出す。
  - 「変更」は、その番号の編成が基準と違うか（`同じ`・`変更`・`追加`）。前の編成だけを変えた案でも、敵の残り方が変わるので後ろの編成の成績は動く。
  - 編成の数が違う候補では、無い編成を `なし` にする（0点ではない）。合計の表の差は「—」になる。
  - JSON では `comparisons[].formations` に入る。無い側は `null`。
  - そこまでの編成がすべて同じ候補どうしは、同じ seed・試行番号でその編成の成績も一致する。違えば、評価の環境が混ざった可能性があるので
    警告する（JSON の `formationMismatches`。該当が無ければ項目ごと無い）。
- **`search plan`**: 見分けられる差の目安を、変えた編成のうち最も前の番号ごとに出す。前の編成を変えるほど後ろの戦闘も変わり、ばらつきが
  大きいため。起点が複数あるときは、前から最も多くの編成が同じ起点と比べる。元にできる候補が無い番号は「まだ出せない」。
- **`inspect`**: 単発API `POST /api/v1/combined-exercise-simulations` で再生し、合計に加えて編成ごとの成績も保存した結果と照合する。
  - `--formation 2` は、その編成が出撃している間だけを要約する。`--view` の表の合計は、その編成のスコアになる。
  - 味方のユニットは `UNIT_A@1`（1番目の編成）、2回目以降の登場は `UNIT_A@3#2`（3番目の編成・2回目）と呼び分ける。表では
    「UNIT_A（編成3・2回目）」。スキルのキーには使い手の編成が、メモリーのキーには出撃中だった編成が付く。敵のIDはそのまま。
  - `--unit UNIT_A` はすべての登場に、`--unit UNIT_A@3` は3番目の編成の1体だけに当たる（表に出る `UNIT_A@3#2` も使える）。
  - `opening-order` は、編成ごとに出撃して最初の行動順を出し、`--baseline` とは同じ番号の編成どうしで並べる。
  - `delta.stages` に、編成ごとのスコア・ブレイク数・生存ターンの差が入る。
- **`search report`**: 「出撃順の編成」（起点・基準・確認試行をした候補）と、比較の表の下の「編成ごとの成績」が加わる。
- **`search export-formation`**: 編成ごとに `<ID>-1.yaml` から出撃順の番号を付けて書く。
  - 出撃順と、一緒に採用した組は、各ファイルの `note` と、出力の `start` に残る。`start` は次の探索の `starts` にそのまま写せ、同じ候補IDになる。
  - 1つでも内容の違う同じIDのファイルがあれば、どれも書かない。
  - ギアは、起点の編成に `gears` を書いたユニットと `trainingOverrides` で補ったユニットにだけ、登場するすべての編成に書く。
    起点に書いたギアの記録が無い探索（この機能より前に作ったもの）では、全員のギアを書く。

### 変更案を候補にする（`search propose`）とラベル

```bash
mise exec -- uv run exercise-lab search propose "$search_dir" - --dry-run <<'JSON'
{"parent": "saya-evie-carry", "label": "新A", "note": "白奈に速度ギア", "operations": [
  {"kind": "setGears", "index": 1, "gears": [{"stat": "ACTION_SPEED", "tier": "III", "grade": "A"}]}
]}
JSON
```

変更案を、試行を送らずに候補IDにする。入力は1件のオブジェクトか、その配列。`operations` はラウンド指示の
`proposals[].operations` と同じ（上の表）。`parent` には候補IDかラベルを書く。同じ入力の前の案で付けたラベルも
親に使える。

#### 変更後の編成で案を書く

`operations` の代わりに、変更後の編成を書ける。戦術演習は `formation`、複合戦術演習は変える編成だけを `formations` に書く。
`operations`・`formation`・`formations` は、1つの案にどれか1つだけ書く。`search propose`・`search plan`・`search repair`・`search try` で使える。

```json
{
  "parent": "baseline",
  "label": "2番目を組み直す",
  "formations": [
    {
      "formationNumber": 2,
      "units": [
        { "unitDefinitionId": "UNIT_SAYA_BUNNY", "position": { "column": 1, "row": "REAR" } },
        { "unitDefinitionId": "UNIT_SHIRANA_LUCKY", "position": { "column": 0, "row": "FRONT" } }
      ],
      "memoryDefinitionIds": ["MEM_KOI", "MEM_HEART_COLOR"]
    }
  ]
}
```

- 書いた内容は親からの操作に直してから当てる。同じ編成になる操作の列と同じ候補IDになり、許可していない変更・プール外のID・
  固定した枠は、操作で書いたときと同じ理由で違反になる。`diff` の形も同じ。
- `units` と `memoryDefinitionIds` は必ず書き、数は親の編成とそろえる（メモリーが無ければ `[]`）。`formations` に無い編成番号は親のまま。
- `gears` を省いたユニットは、親の編成にいれば親のギア、いなければ手持ちデータのギアになる。`[]` はギアなし。複合戦術演習では
  ギアが固定なので書けない。
- 親と同じ編成を書いた案は違反になる。

#### 結果とラベル

案ごとに次を返す。

- `candidateId`・`parentId`・`label`・`note`
- `status`: `DRY_RUN`（検証だけ）、`REGISTERED`（登録した）、`ALREADY_REGISTERED`（同じ候補が登録済み。
  ラベルだけ足した）、`REJECTED`（違反があり登録しない）
- `evaluated`・`completedRuns`: その候補の完了済み試行があるか、その数（全 seed）
- `problems`: 違反の理由（埋まっている枠へ動かした、許可していないギアの能力、プール外のメモリー、
  必須の制約の違反など）
- `constraints`: 設定の `constraints` ごとの判定（`status` は `SATISFIED`・`VIOLATED`・`NOT_APPLICABLE`・`NOT_JUDGED`、
  `actual` は実際の並びや相手、`margin` は余裕）。ほかの違反がある案では、`statOrder`・`targeting` を判定しない
- `diff`: 親との差分。ユニットの枠ごとの前後（ギアは手持ちデータで解決した値）と、メモリーの前後
- `diff.gearsFromRecord`: その編成を実機で組むときに、**手持ちデータの記録から**何を外して（`removed`）何を付けるか（`added`）。
  親の候補からの差ではない（親で変えたギアも含む）。変えるユニットだけを出し、`index` は `operations` の `index` と同じ
  0始まりの枠の番号。`trainingOverrides` に `gears` を書いたユニットは、書いたギアを記録とみなす。

`--dry-run` を外すと、違反の無い案を受理済みの提案として探索に保存する（試行は送らない）。違反のある案が1件でも
あれば終了コードは `1`。保存した候補は `search candidates` に `labels` 付きで並び、ラウンド指示の `candidateIds` に書ける。

ラベルは候補IDの代わりに使える名前で、次の場所で候補IDと同じように書ける。

- ラウンド指示の `candidateIds` と `proposals[].parentId`
- `search candidates --parent`・`search show`・`compare --baseline/--candidate`・`inspect --candidate/--baseline`

ラベルは探索の中で一意（1つの候補に複数付けてよい）。候補IDと紛れないよう `c-` で始まる名前は使えない（64文字まで、
前後の空白・制御文字は不可）。起点の候補には編成ID（例: `saya-evie-carry`）が自動で付く。そのため `starts` の編成IDにも同じ制約があり、ラベルにできない編成IDは `search init` が入力エラーにする。ラベルの機能より前に作った
探索も、開いたときに表を作って起点のラベルを補う。起点のラベルを付けられなかったとき（ラベルにできない編成ID、別の候補が使っているラベル）は、`search status` の `warnings` と、その編成IDで候補を指したときのエラーに理由を出す。後から付ける・付け替えるには次を使う。

```bash
mise exec -- uv run exercise-lab search label "$search_dir" "$candidate" 新A
```

`search propose` でほかの候補に付いているラベルを指定すると違反になる（付け替えは `search label` だけが行う）。
ラウンドの指示は、ラベルを候補IDに解決してから同定する。同じ `id` で再送するときは、その間にラベルを付け替えないこと。

### 制約を満たすギア案を出す（`search stat-plans`）

```bash
mise exec -- uv run exercise-lab search stat-plans "$search_dir" --parent "$baseline" \
  [--stat ACTION_SPEED] [--removable UNIT=STAT:III-A,STAT:II-B] [--max-edits N] [--limit 10] \
  [--label-prefix speed] [--proposals-out work/speed.json] [--time-limit 60] [--format table|json]
```

設定の `statOrder` と、`required` の `targeting` をすべて満たすギアの変え方を並べる。試行は送らず、候補も登録しない。

- **動かすギア:** 制約に出てくる能力のギア（`targeting` は、その指定が比べる能力）。`--stat` で絞れる。
  `gear.adjustableUnitIds` のユニットだけを変え、`gear` の許可範囲と `resourceLimits` を守る。許可した種類のギアなら、手持ちに無くても使う。
  起点が複数あって同じユニットのギアが違うときは、どの起点のギアも候補にする。ただし、許可の外のギアは起点ごとに見て、混ぜては使わない。
- **ほかの能力のギア:** 外さない。枠が足りないときに外してよいものだけを `--removable` に書く。書いた順に外す。
- **並べ方:** 変えるギアの数 → 外したほかの能力のギアの数 → 能力値の変化（`statChangePercent`。起点の値に対する百分率の合計）が
  小さい順、制約の余裕（`marginPercent`。余裕の最小値の、能力値に対する百分率）が大きい順。火力の損失は見積もらない。
  - 変えるギアの数は、ユニットごとに外した数と付けた数の大きい方を合計する。
  - 行動順と付与先の結果が同じ案は、いちばん上の1件だけを出す。起点がすでに満たすときは、起点と同じ結果の案も出さない。
  - 味方どうしの切り捨て後の速度は、なるべく全員違う値にする。それでは作れない行動順だけ、並びに関わらない味方の同じ値を許して注意を付ける。
- **計算のしかた:** ラボはギアの効果の表や能力値の式を持たない。効果量は Catalog の `gearEffects`、ギアと能力値の関係は
  `POST /api/v1/formation-stat-previews` で測った2点、開始時のバフの乗り方は開始時点プレビューから求める。
  バフの相手がギアで変わる場合（最遅の味方に+150など）は、変わった後の盤面も測って調べる。
  見積もりは案を絞るためだけに使い、出す案はすべて開始時点プレビューで判定して、満たしたものだけにする。
- **`--proposals-out`:** そのまま `search propose` に渡せる案の配列を書き出す（案が無ければ空の配列）。ラベルは `<prefix>-1` からの連番で、
  ほかの候補が使っている番号は飛ばす。登録済みの同じ候補には、前に付けた番号を使う。
- **満たせないとき:** 案を0件にして `reasons` に理由を書き、終了コード `1` を返す（起点がすでに満たすなら `0`）。

  | `kind`                   | 意味                                                                  |
  | ------------------------ | --------------------------------------------------------------------- |
  | `CONSTRAINT_UNREACHABLE` | その制約1つだけでも満たせない。`shortage` は足りない量                |
  | `CONSTRAINTS_CONFLICT`   | 1つずつなら満たせるが、`constraintIds` の組は同時に満たせない         |
  | `MAX_EDITS`              | `--max-edits` より多く変えれば満たせる                                |
  | `NOT_STEERABLE`          | ギアでは相手を動かせない並び順（HP割合など）か、`--stat` で外した能力 |
  | `NOT_FIXABLE_WITH_GEARS` | `units`・`placement`・`memories` の違反がある                         |

- **調べ切れなかったとき:** `complete` が `false` になり、`incompleteReasons` に理由を書く。このときは案が0件でも「満たせない」とは言わない。食い違いは試したプレビューに現れたときだけ分かる。開始時の効果が能力値に比例しない（頭打ちなど）と、気づかずに `complete: true` になることがある。

  | `kind`              | 意味                                                   |
  | ------------------- | ------------------------------------------------------ |
  | `TIME_LIMIT`        | `--time-limit`（既定60秒。429 などで待った時間は除く） |
  | `OPENING_LIMIT`     | 開始時のバフの相手の組が40通りを超えた                 |
  | `ESTIMATE_MISMATCH` | 見積もりとプレビューが食い違い、見落とした案があり得る |

### 崩れた案をギアで直す（`search repair`）

```bash
mise exec -- uv run exercise-lab search repair "$search_dir" work/unit.json \
  [--removable UNIT=STAT:III-A,STAT:II-B] [--max-edits N] [--proposals-out work/unit-repaired.json] \
  [--time-limit 60] [--format table|json]
```

ユニットやメモリーを替えて崩れた行動順・付与先を、最も少ないギアの変更で直す。
入力は `search propose` と同じ（標準入力なら `-`）。試行は送らず、候補も登録しない。

| `status`       | 意味                                                                           |
| -------------- | ------------------------------------------------------------------------------ |
| `OK`           | 直す必要がない。`operations` は元のまま                                        |
| `REPAIRED`     | 直した。元の `operations` の後ろに、ギアを替えるユニットの `setGears` を足した |
| `UNREPAIRABLE` | 直せない。残った違反を `problems`、理由を `reasons` に出す                     |

- **直すもの:** 必須の `statOrder`・`targeting` の違反。[`search stat-plans`](#制約を満たすギア案を出すsearch-stat-plans) と同じ計算と確かめ方で直す。
- **直さないもの:** ユニット数・配置・メモリーの制約や、ギアの調整範囲・`resourceLimits` の違反。編成そのものは変えない。
- **選び方:** 変えるギアの数 → 案が書いたギアの変更を戻した数 → 外したほかの能力のギアの数 → 能力値の変化の順に、小さいものを1つ選ぶ。
  並びに関わらない味方どうしの切り捨て後の速度が同じになるときは、変更を増やさずに注意を出す。
- **出すもの:** 足した変更の数（`gearEdits`）、変えたギア（`gearChanges`）、案が書いた変更のうち戻したもの（`undoneGears`）、直した違反（`fixed`）、
  直す前（`requested`）と直した後（`result`）の行動順と付与先。直した案の成績差には、替えたユニットやメモリーの効果とギアの効果が混ざるので、
  この2つを見分けるのに使う。
- **前の案を親にする:** `search propose` と同じく、同じ入力の前の案のラベルを `parent` に書ける。親は直した後の候補になる。
- **`--removable`:** 書き方は `search stat-plans` と同じ。案ごとに編成が違うので、書いたユニットやギアが無い案では、その分を使わない。
- **`--proposals-out`:** `OK` と `REPAIRED` の案だけを書き出す。そのまま `search propose` に渡せる。ラベルとメモは引き継ぎ、直した案はメモの後ろに
  `repair: ギア2個の変更で直した（speed-order）` のように足す。
- **終了コード:** `UNREPAIRABLE` が1件でもあれば `1`（ほかの案は `--proposals-out` に書く）。
- **`reasons`:** `kind` は `search stat-plans` と同じもの。調べ切れなかった案は `complete` が
  `false` になり、直せていなくても「直せない」とは限らない。`--time-limit` は1案ごとの上限で、429 などで待った時間は数えない。

### 別の軸の変更を組み合わせる（`search combine`）

```bash
mise exec -- uv run exercise-lab search combine "$search_dir" --base saya-carry-manners \
  --axis YMEJR,YMJER --axis 『こい』3枠,褒められたい3枠 --proposals-out work/combine.json \
  [--removable UNIT=STAT:III-A,STAT:II-B] [--max-edits N] [--time-limit 60] \
  [--limit 100] [--label-prefix combine] [--format table|json]
```

登録済みの候補を軸ごとに渡すと、各軸から1つずつ選んだ組をすべて作る。試行は送らず、候補も登録しない。
`--axis` は2つ以上書き、候補はラベルか候補IDを `,` で区切る（`,` を含むラベルの候補は候補IDで書く）。
複合戦術演習の探索では、出撃順も軸にできる（[使い方](#出撃順と編成の変更を掛け合わせる)）。

- **変更の取り出し方:** 各候補と `--base` の候補の、編成の差を使う。操作の履歴は使わないので、何段も経て作った候補や、別の候補から
  作った候補も渡せる。ユニットの数とメモリーの数は `--base` と同じであること。
- **ギアと配置はユニットに付く。** ほかの軸がユニットの並びを変えても、同じユニットに当たる。
- **`--base` を軸に書く:** 「その軸は変えない」を表す。書かなければ、その軸は必ずどれかの候補の変更を使う。

| `status`       | 意味                                                                               |
| -------------- | ---------------------------------------------------------------------------------- |
| `OK`           | そのまま使える                                                                     |
| `REPAIRED`     | 合わせると崩れたので、ギアを変えて直した。直すために変えたギアは `gearChanges`     |
| `REGISTERED`   | 登録済みの候補と同じ。`registered` にラベルと評価済みの試行数を出す                |
| `DUPLICATE`    | 先に出した組と同じ編成。`duplicateOf` はその組のラベル                             |
| `CONFLICT`     | 変更がぶつかるので作らない。`conflicts` に、どの候補のどの変更がぶつかったかを出す |
| `UNREPAIRABLE` | 直せない。残った違反を `problems`、理由を `reasons` に出す                         |

- **衝突:** どちらかを優先することはしない。同じ内容への変更（ギアは並べた順が違ってもよい）は衝突にしない。

  | `kind`                                                     | 意味                                                                                       |
  | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
  | `MEMORY_SLOT`・`UNIT_SLOT`                                 | 同じ枠を、違うメモリー・ユニットへ変えている                                               |
  | `UNIT_ORDER`                                               | ユニットの並びを、違う内容へ変えている                                                     |
  | `UNIT_POSITION`・`UNIT_GEARS`                              | 同じユニットの配置・ギアを、違う内容へ変えている                                           |
  | `REMOVED_UNIT`                                             | 片方が外したユニットの、ギア・配置・並びをもう片方が変えている                             |
  | `DUPLICATE_MEMORY`・`DUPLICATE_UNIT`・`DUPLICATE_POSITION` | 合わせると重複する（メモリーとユニットは、`space` の設定で重複を許す探索では衝突にしない） |

- **判定と修復:** 作った組は [`search repair`](#崩れた案をギアで直すsearch-repair) と同じ処理に掛ける。直すもの・選び方・`--removable`・`--max-edits`・
  `--time-limit`（1組ごと）の意味も、`fixed`・`undoneGears`・`requested`・`result`・`complete` の読み方も同じ。
  ギアを変えられない探索（`gear.mode: FIXED`）でも組み合わせられるが、崩れた組は直せない。
- **`--proposals-out`:** `OK` と `REPAIRED` の組だけを案として書き出す。そのまま `search propose` に渡せる。
- **親:** `--base` にする。`moves` で許した操作だけでは `--base` から作れない組（起点どうしの違いを含む組など）は、許した操作で
  作れる登録済みの候補を親にする（組に使った候補を先に探す）。どの候補からも作れない組は `UNREPAIRABLE` にする。
- **ラベル:** 元のラベルを `+` でつなぐ（例: `YMEJR+『こい』3枠`）。64文字を超える、ほかの候補が使っている、ラベルの無い候補を含む、の
  どれかなら `<--label-prefix>-<連番>` にする。連番を付けて64文字を超えるときは、`<--label-prefix>` の後ろを削る。
- **`--limit`:** 組の数（軸の候補の数の積）がこれを超えると、件数を示して何も作らずに止める。
- **終了コード:** `CONFLICT` か `UNREPAIRABLE` が1件でもあれば `1`（使える組は `--proposals-out` に書く）。

### 戦闘させずに候補を確かめる（`search show`）

```bash
uv run exercise-lab search show "$search_dir" "$candidate" "$other" [--run-index 0] [--format table|json]
```

候補を戦闘させずに、次の6つを表示する。候補は candidateId かラベルで指定し、複数を並べられる。

- **ユニット:** 位置・レベル・ランク・実効ギア・主な能力値（最大HP・攻撃・防御・速度・会心率）。
  - 実効ギアには出どころを付ける。`候補の上書き` は候補で調整したギア、`設定の補い` は探索設定の
    `trainingOverrides` で書いたギア、`手持ちデータ` は育成条件のギア、
    `既定値（記録なし）` は手持ちデータに記録が無いユニット（ギアなし）。記録が無くても候補でギアを上書きしていれば
    `候補の上書き` になり、そのギアで評価する（記録なしの注意は出す）。
- **手持ちデータから変えるギア:** 手持ちデータの記録からこの編成にするために、どのユニットから何を外して何を付けるか。
  JSON の `gearsFromRecord` は `search propose` の `diff.gearsFromRecord` に表示名（`displayName`）を足したもの。表には
  「ユニット」の表と同じ書き方の配置も出す。変えるギアが無い候補では表を出さない。
- **はじめの行動順:** 味方と敵を、1ターン目の最初の行動キューの順に並べる。エンジンの速度（小数）と切り捨て後の値を並べる。
- **付与先:** 能力値の順位で対象を選ぶ指定（`HIGHEST_*`・`LOWEST_*`・`FASTEST`・`SLOWEST`）が誰を選ぶか。
  戦闘開始時・1ターン目開始時に発動した指定は、エンジンが実際に選んだ相手を `開始時に発動済み` として出す
  （効果が乗った後の盤面で選び直すと別の相手になることがあるため）。発動していない指定は
  `最初の行動の直前` の盤面で選ぶ相手を出す。JSON では時点ごとに入れ物を分ける。開始時に実際に選んだ結果は
  `openingSelections`（発生順）、最初の行動の直前の盤面で選び直した結果は `beforeFirstAction` に入り、
  表に出した方を `shownSelection`（`openingSelections`・`beforeFirstAction`、契機しだいなら `null`）が
  キー名で指す。直下の `selectedUnitIds`・`selected` は従来どおり残し、常に `beforeFirstAction` と同じ
  最初の行動の直前の結果を表す（開始時の付与先ではない）。どちらの入れ物も選ばれた相手・候補・候補の値 `candidateValues` を持つ。値を比べたキーは
  `candidateValueKey`、それより先に比べるキーは `precedingOrderKeys` で、これが空でなければ候補の順は先行キーが
  決めるため値の差を選択の余裕として読めない。その指定を対象にする効果は `effectActionDefinitionIds`。
  `openingSelections` を返さない古いサーバーでは、すべて `最初の行動の直前` の相手になる。
- **制約:** 設定の `constraints` ごとの判定（制約の無い探索では表を出さない）。
- **前提の注意:** 記録のないユニット、切り捨て後の速度が同じ味方の組（実機とエンジンで順が割れるおそれがある）、
  発動の契機で対象が決まるため開始時点では解決しない指定。

評価入力は `search round` と同じ手順（敵・手持ちデータ・学園レベル）で組み立てる。
組み立てた入力で `POST /api/v1/tactical-exercise-previews` を呼び、戦闘開始時と1ターン目開始時の処理を終えた
最初の行動の直前の盤面を受け取る。値はエンジンの答えをそのまま写し、ラボで式を作り直さない。
接続先は探索の `execution.api`（`--target` で選ぶ）、アクセスキーは `--access-key`（環境変数 `MLGG_LAB_ACCESS_KEY`）。

乱数は探索の `battleSeed` と `--run-index`（既定0）に必ず固定する。固定には実行環境の識別情報
（Catalog・エンジン・乱数導出の版）が要る。探索が最初に記録した環境を先に使い、記録した試行と照合できるようにする。
次のときは、今のサーバーの環境を `GET /api/v1/evaluation-environment`（戦闘を実行しない）から読んで使う。

- 探索がまだ試行を記録していない（`search init` の直後）。
- 記録した環境が今のサーバーと違う（再配備でエンジンが変わった）。このときは記録した試行と結果が
  食い違うことがあるので、違う項目を注意に出す。

環境の取得は1回の `search show` で1度だけ行い、すべての候補に同じ環境を使う。表と JSON の `environment` に、
使った環境とその出どころ（`探索の記録`／`今のサーバー`）を出す。環境を読めないときは、固定せずに進めず止める。
プレビュー API と環境の取得は、評価 API と同じく `EVALUATION_ENDPOINT_ENABLED` の配備でだけ使える（無効なら 404 で止まる）。

### 戦闘中の付与先を数える（`search target-rate`）

```bash
uv run exercise-lab search target-rate "$search_dir" --candidate "$candidate" --candidate "$other" \
  [--phase screening] [--runs 8] [--binding SKL_ELENA_MOODMAKER_EX:TGT_HIGH] [--format table|json]
```

能力値で対象を選ぶ指定は、スキルを使う時点の値で相手が決まる。`targeting` の制約と `search show` は開始時点しか見ないので、
戦闘中のバフで別の味方が上回ると、狙いと違う相手に付いていても分からない。このコマンドは完了した試行を `inspect` と同じ
詳細再生で読み直し、狙った相手が選ばれた割合を数える。

- **対象の試行:** 完了した試行を番号の小さい順に `--runs` 件（既定8）。足りなければある分だけ数え、注意に出す。
  再生は評価の試行ではないので、探索の予算を使わない。1件ずつ再生し、保存した結果と一致しなければ止める
  （環境が変わったときの扱いも `inspect` と同じ）。
- **数える指定:** 設定の `constraints.targeting` のすべて（`required: false` と、開始時点で決まらない指定も含む）。
  `--binding <スキルIDかメモリーID>[:<指定>]` で、制約に書いていない指定も数える（能力値で対象を選ぶ指定だけ。
  指定を省くとそのスキルのすべて。狙う相手が無いので、割合は出さず回数と相手だけを出す）。
- **数え方:** その指定が相手を選んだ回数が分母、`to` の誰かが選ばれた回数が分子。複数の相手を選ぶ指定では、相手ごとの
  回数の合計は分母より多くなる。
  - 相手は、エンジンが記録した対象の確定（`TARGETS_SELECTED`）で数える。AS・EX・PS・メモリーのどれも同じで、
    かばう・引き寄せで効果の届き先が変わっても、選ばれた相手で数える。
  - `相手なし`（JSON の `noTarget`）は、選べる相手がいなかった回のうち、ログに残った分。メモリーは、相手が1人もいないと
    発動も対象の確定も記録せずに終わるので、その回は数えられず、発動しなかった回とも見分けられない。そのためメモリーでは
    `0以上` のように下限として出し（`noTargetRecorded: false`）、記録が1件も無ければ `発動なしか相手なし`（`NOT_RECORDED`）とする。
  - `不明`（`unknown`）は、PS・メモリーが発動したのに相手を選ばずに終わった回（発動直後に使用者が倒れたなど）。
    `相手なし` と同じく分母に入れない。
  - スキルが1度も使われなければ `発動なし`、持ち主が編成にいなければ `対象外`。
- **保存:** 詳細ログ（1試行およそ7.5MB）は残さず、集計だけを探索ディレクトリの `target-rates/<candidateId>.json` に残す。
  集計は指定で絞らずに残すので、集計済みの試行は、後から別の `--binding` を足しても再生し直さない。消せば次に作り直す。

探索の記録と違う環境で再生した試行は、その違いも集計と一緒に残す。照合できるのはスコアなどの結果だけで、選ばれた相手まで
元の試行と同じとは限らないため、再生し直さずに保存した集計を読むときも、`compare` に出すときも、該当する試行の数と違いを
注意に出す（JSON では候補ごとの `environmentChanges`）。

集計した候補には、`compare` の表に「付与先一致率」の列が出る。

### 候補を編成ライブラリへ書き出す（`search export-formation`）

```bash
mise exec -- uv run exercise-lab search export-formation "$search_dir" 採用案 \
  --as saya-carry-fast --note "オルガ演習の採用案" [--formations-dir DIR] [--dry-run]
```

登録済みの候補を、ギアの変更ごと編成ライブラリの1件（`<編成ID>.yaml`）にする。別の探索の `starts` にそのまま書ける。
APIは呼ばず、手持ちデータも書き換えない。

- **ギアを書くユニット:** 候補でギアを変えたユニットと、`trainingOverrides` でギアを補ったユニットだけ。実際に送ったギアを全部書く。
  ほかのユニットは書かず、次の探索でも手持ちデータに従う。
- **書かないもの:** レベル・ランク・モジュール・学園レベル。`trainingOverrides` で補っていれば、次の探索でも同じ上書きが要ることを
  `notes` に出す。
- **出どころ:** 元の探索ID・候補ID・ラベルを、ファイル先頭のコメントに残す。
- **上書きしない:** 同じIDで内容の同じ編成があれば `status` は `ALREADY_REGISTERED`（終了コード `0`）、`note` だけでも違えば
  書かずに終了コード `1`。出どころのコメントは比べない。
- **`--dry-run`:** ファイルの中身を標準出力へ、注意を標準エラーへ出す。ファイルは書かない。
- **複合戦術演習:** 編成ごとに1ファイルに分ける（[詳しく](#編成ごとの成績を調べて採用案を残す)）。
- **編成ID:** 次の探索で起点のラベルになるので、ラベルにできない名前（`c-` で始まるものなど）は使えない。

書き出した後にゲームでギアを付け替えて手持ちデータを取り直しても、書いたギアはそのまま使われる。

### 比較とログの読み方

```bash
uv run exercise-lab compare "$search_dir" --baseline "$baseline" --phase confirmation [--format table|markdown|json]
uv run exercise-lab inspect "$search_dir" --phase confirmation --baseline "$baseline" \
  --candidate "$candidate" --run-index "$run_index" --unit UNIT_SAYA_BUNNY
uv run exercise-lab inspect "$search_dir" --candidate "$candidate" --run-index 0 --run-index 1 \
  [--baseline "$baseline"] --view <見方> [--format table|markdown|json]
# 見方: opening-order・damage-by-unit・damage-by-skill・effects・critical・skill-uses
```

`compare` は seed と試行番号がそろった完了試行で平均スコア差・期待日次ベスト差を計算する。
95%区間は同じ番号を両候補から復元抽出する対応ブートストラップ。対応試行が `bestOf` 未満の場合は期待日次ベストが
`null` になる。ギア案を比較するときは `--candidate` を繰り返して候補を指定すると、目的指標の差が大きい順に並ぶ。
JSON は編成差分、候補の由来、最大改善・最大悪化・差分の中央値付近・候補スコア上位の代表試行を返す。

`--format` で出力を選ぶ（既定は `table`）。`--json` は `--format json` の別名で、JSON の内容は変わらない。

- `table`・`markdown` は、基準を先頭に置き、残りを best-of 期待値の高い順に並べる。列は 案・試行・期待値・差・95%区間・
  1戦平均の差・1戦平均の95%区間・判定。複合戦術演習では、判定の前に 編成1・編成2・編成3 が入る。
  - 案: ラベル（複数あれば `, ` でつなぐ）。無ければ candidateId の先頭12文字。
  - 試行: 基準の行は基準の完了試行数、ほかの行は基準と対応する試行数。
  - 期待値: 基準の行は基準の全完了試行で、ほかの行は対応試行での候補の best-of 期待値。
  - 差・95%区間: best-of 期待値の基準との差とその区間。
  - 1戦平均の差・1戦平均の95%区間: 平均スコアの基準との差とその区間（JSON の `meanScore`）。区間は対応試行が2件未満なら「—」。
  - 編成1・編成2・編成3: 複合戦術演習だけの、出撃順の番号ごとの平均スコアの差（JSON の `formations[].scoreDelta`）。基準か候補に
    無い編成は「—」。どの編成で伸びて、どの編成で下がったかを見る値で、判定と並び順には使わない。
  - 判定: 差の区間が0より上なら「上」、0より下なら「下」、0にかかれば「判別不能」。区間が無い（対応試行が足りない）なら「—」。
    `search round --until-separated` が途中で落とした候補には「下（8戦で打ち切り）」のように添える。1戦平均を目的にしたときなど、
    この欄の判定（全試行の best-of 期待値の差）が落とした根拠と違うときは「打ち切り（8戦の1戦平均が下）」のように根拠を書く。
    落としたときの基準が `--baseline` と違うときは、「上（起点A との比較で打ち切り: 8戦の1戦平均が下）」のように、今の基準での判定に
    落としたときの基準を添える。ほかの案と試行数が違うことがあるので、期待値どうしを比べない。落とした後に試行を足すと消える（落とす前からあった試行では
    消えない）。JSON では `stoppedEarly` に、落としたときの基準（`baselineId`）・指標・差・99%区間とともに入り、該当が無ければ項目ごと無い。
  - 付与先一致率: `search target-rate` で集計した候補だけに、`targeting` の制約ごとの割合を
    `meru-ps2: 92%（131/143、8試行）` の形で出す（集計の無い候補は「—」）。その段階で集計した試行だけの値で、「試行」の列の
    試行すべての値ではない。集計が1件も無い比較では列を出さない。JSON では `targetRates` に候補ごとの内訳が入り、
    集計が無ければ項目ごと無い。
- `table` は差を整数に、`markdown` は万単位に丸めて出す（GitHub 形式の表）。符号は丸める前の値で付けるので、`−0` は0より下、
  `+0` は0かそれより上。0ちょうどかどうかや、同じ値に見える差の順は、丸めていない JSON で確かめる。`notes.md` の結果の節は `search report` が同じ表で作る。
- 表の下に、フェーズ・seed・bestOf・ブートストラップの回数と、探索の `warnings`（記録の無いユニットなど）を出す。
- `--candidate` を省くと探索の全候補が比較先になる。`table`・`markdown` では、この段階で基準と対応する試行が
  無い候補を省き、省いた件数を表の下に出す（`--candidate` で指定した候補は試行が無くても出す。JSON は省かない）。
- 端末でない出力先（パイプ・ファイル・Claude Code の Bash）では、表を値が切れない幅まで広げて出す。
  端末では端末の幅に従う。`search show` と一覧コマンドの表も同じ。

`inspect` に代表試行の `runIndex` を渡し、必要に応じて `--evaluation-id` でその参照に絞る。
`inspect` は保存した編成と乱数・実行環境の識別情報を `POST /api/v1/tactical-exercises`（複合戦術演習では
[別のAPI](#編成ごとの成績を調べて採用案を残す)）に渡す。
リクエストの `replay` を使って詳細ログを取得し、保存したスコア・ブレイク回数・終了理由・完了ターンと照合する。
一致しなければ止める。

実行環境は `search show` と同じ順で選ぶ。探索が記録した環境でまず再生し、版が違う（422。再配備でエンジンや
Catalog の版が変わった）ときは、今のサーバーの環境を `GET /api/v1/evaluation-environment` から1度だけ読み、
その環境で再生する。版の一致は求めず、結果の照合で判断する。

- 今のサーバーの環境で再生したときは、記録した環境との違いを注意に出す。`--view` では表の下（`json` では `notes`）、
  `--view` なしでは標準エラーに出す（標準出力の JSON は変えない）。
- 今の環境で結果が一致しないときは、環境が違うことをエラーに添えて止める。
- 乱数導出の版（`seedDerivationVersion`）が違うと乱数が変わるので、再生せずに止める。

`--baseline` を指定すると同じ乱数条件で基準編成も再生し、ターン別・スキル別の差分を返す。
`--unit` と `--effect` で対象・効果の抜粋を絞り、行動順、対象選択時点の攻撃力、効果の付与先・消費者を
ログで照合する。元の詳細イベントと状態差分は `tracePath` の JSON に保存する。

`--view` を指定すると、よく使う見方を表で出す（`--format` は `table`（既定）・`markdown`・`json`。`compare` と同じく
端末でない出力先でも値を切らない）。`--view` を省くと、これまでどおり要約全体を JSON で返す（内容は変わらない）。

- `opening-order`: 試行ごとに、1ターン目の最初の行動キュー（はじめの行動順）。列は 順・陣営・ユニット・速度（エンジン）・
  速度（切り捨て）。速度（エンジン）は `search show` と同じく有効数字10桁で出す（JSON の値は丸めない）。`--baseline` を指定すると、同じ順位の基準のユニットと速度を横に並べる（行数は長い方に合わせ、
  片側にユニットが無い順位は「—」）。
- `damage-by-unit`: ユニットごとのスコア（ダメージ）と、合計に占める割合。帰属は `scoreBySkill` と同じ規則で、
  スキル起点はスキルの使い手、メモリー起点は「メモリー」の行にまとめる。
- `damage-by-skill`: スキル（メモリー）ごとのスコアと割合。PS のダメージは PS のスキル（`SKL_…_PS1` など）の行に出る。
  スキル使用に結びつかない継続ダメージ（毒など）は、付与したユニットごとに「継続ダメージ（ユニットID）」の行にまとめる
  （`scoreBySkill` のキーは `CONTINUOUS_DAMAGE:<ユニットID>`）。
- ダメージの表は、試行を複数指定すると試行ごとの値と平均を、`--baseline` を指定すると基準の平均・割合と差を並べる。
  平均の大きい順に並べ、最後に合計の行を置く。内訳の合計が試行のスコアと一致しないときは止める。
- `effects`: 付与元（ユニットかメモリー）×効果×付与先ごとの、付与回数と効果量の平均。
  - かけ直しも1回と数える。効いている時間は数えない。マーカーと、免疫で防がれた付与は入らない。
  - 毒のかけ直しは、既存の毒と統合したときも1回と数え、効果量は統合後の値を使う。期間も効果量も変わらなかったかけ直しは
    ログに残らないので入らない。
  - 回数の多い順（`--baseline` を指定すると回数の差が大きい順）に50行を出し、省いた行数と付与回数を表の下に書く。
    `--unit`・`--effect` で絞るか、`--format json` にすると全部を見られる。
- `critical`: ユニットごとの、会心の判定回数・会心した回数・会心率。判定回数には、必ず会心になる攻撃と、会心にならない攻撃も入る。
- `skill-uses`: ユニット×スキルごとの使用回数。種別は EX・AS・PS。
  - 発動条件の再確認で中断した AS・EX は数えない。チャージするスキルは、解放したときに1回と数える。
  - 一度も使わなかったスキルは行に出ない（`--baseline` を指定して片方だけが使ったスキルは、もう片方が0回になる）。
- `effects`・`critical`・`skill-uses` は全イベントから数え、`--event-limit` の影響を受けない。
  - 試行を複数指定すると1戦あたりの平均にする。会心率と効果量の平均は、全試行の合計から求める。
  - `--baseline` を指定すると基準の値と差を並べる。片方にしか無い行は、もう片方を0回にし、会心率と効果量は「—」にする。
  - `--unit` は、`effects` では付与元か付与先のどちらかに、ほかの2つではそのユニットに当たる。`--effect` は `effects` だけに効く。

### 結果を `notes.md` に書く（`search report`）

```bash
uv run exercise-lab search report "$search_dir" --baseline "$baseline" [--top 20]             # notes.md を書き直す
uv run exercise-lab search report "$search_dir" --baseline "$baseline" [--top 20] --dry-run   # 標準出力へ出すだけ
```

探索ディレクトリの `notes.md` のうち、`<!-- report:begin -->` から `<!-- report:end -->` までを探索DBから作り直す。
その外（ルール・起点・採用案・経緯の文章）は手で書く部分で、改行や末尾の空白も含めて変えない。

- **ファイルが無いとき:** ルール・起点・結果・採用案の見出しと目印を持つファイルを作る。
- **目印がちょうど1組でないとき:** 無い、片方だけ、2組以上、順が逆のどれでも、書かずに終了コード `1`。目印の入れ方を示す。
  既存の `notes.md` に使うときは、結果を入れたい場所に2行の目印を書く。目印の文字列は、説明の文章にも書かない（数に入る）。
- **節の中身:** 設定の要約と注意、候補（起点からの変更）、ラウンドと評価した環境、一次試行と確認試行の比較、
  付与先一致率（`search target-rate` で集計済みのときだけ）、予算。
  開いているラウンドや、未完了のまま閉じて埋まっていない試行があれば、節の先頭に書く。
- **比較の表:** 数値・並び・判定は、比較先を省いた `compare --format markdown` と同じ。探索全体の `warnings` は表の下ではなく「設定」に1度だけ書く。
  基準との差（`objective.metric` の値）が大きい順に `--top` 件（既定20。基準は数えない）を残し、省いた件数と、省いた中で最も良い差を書く。
  並びは `compare` と同じ期待値の順なので、候補ごとに基準と対応する試行が違うと、表の上から `--top` 件とは限らない。
  確認試行をした候補は、どちらの表でも省かない。その段階の試行や、基準と対応する試行が無いときは、比べられないことを添えて残す。
- **候補の表:** 比較の表に出した候補は必ず載せる。`--top` 件に満たなければ残りの候補で埋め、載せない件数を書く。
  起点が複数ある探索では、変更の元をたどって着く起点と比べる。
- **読み取りだけ:** 探索DBとラウンドの評価DBは写しを読むので、古い保存形式の探索でもファイルを変えない。APIも呼ばない。
- **同じ内容なら同じ出力:** 作成時刻は書かない。試行を足していなければ `status` は `UNCHANGED` で、ファイルに触らない
  （ほかは `CREATED`・`UPDATED`）。

### UIのドラフトを取り込む（`exercise-lab import-draft`）

UI は演習モードの編成を localStorage `mlgg:last-draft:exercise` へ保存している。

1. UI（`mise run ui:dev` またはデプロイ済みの Pages）で演習モードの編成を組む
2. DevTools のコンソールで `copy(localStorage.getItem("mlgg:last-draft:exercise"));` を実行する
3. クリップボードの中身を `local_storage/draft/<名前>.json` として保存する（gitignore 済み）
4. 変換する

   ```bash
   uv run exercise-lab import-draft local_storage/draft/kotoha-anis.json -o configs/formation.yaml
   ```

`-o` を省くと標準出力へ出る。生成物には**育成状態（レベル・ギア・学園レベル）を含めない** —
正本は手持ちデータ側に一本化してある。ドラフトの強化入力は読み飛ばす。

演習用ではなく通常戦闘の `mlgg:last-draft` を渡した場合、敵が2体以上のときと敵メモリーを
持つときはここで落とす。ただし**敵1体・敵メモリーなしの通常戦闘ドラフトは判別できない**
（保存形式が同じ `BattleDraft` のため）。その取り違えは `inputs.exercise.validate_against_catalog`
が捕まえる——通常戦闘の敵は `PLAYABLE` なので R-TEX-11 #1 で弾かれる。

`--library` を付けると、敵を含まない編成ライブラリ形式（`units` + `memoryDefinitionIds`）で
出す。`--note` で意図・狙いも書ける（`--library` 専用）。

```bash
uv run exercise-lab import-draft local_storage/draft/kotoha-anis.json --library \
  --note "属性デバフ特化" -o ../data/inputs/formations/kotoha-anis.yaml
```

### 編成ライブラリ（`exercise-lab formations`）

`tools/data/inputs/formations/<id>.yaml` 1ファイルが、敵に依らない味方編成1件である（ファイル名がID）。
既定の一覧先は tools ルート基準のこのディレクトリで、どこから実行しても同じ場所を見る（`--formations-dir` で変えられる）。

```yaml
note: 属性デバフ特化
units:
  - unitDefinitionId: UNIT_OLGA_NADYA_BOND
    position: { column: 0, row: FRONT }
    # 任意。書くと、手持ちデータのギアの代わりに使う。`gears: []` はギアなし。
    gears:
      - { stat: ACTION_SPEED, tier: III, grade: A }
memoryDefinitionIds:
  - MEM_GIDDY_CIRCUMSTANCES
```

育成のうち書けるのは `gears` だけで、レベル・ランク・モジュール・学園レベルの正本は手持ちデータである（書くと、参照したときに
エラーになる）。一覧の `gears` 列は、ギアを書いてあるユニットの数。
探索で選んだ候補は `search export-formation` で、ギアの変更ごと書き出せる。

```bash
uv run exercise-lab formations              # 全件
uv run exercise-lab formations --grep olga  # 部分一致
```

`tools/data/` は個人の編成置き場であり gitignore してある。公開サンプル・テストはここに依存しない。
編成ライブラリは陣営に依らないので、通常戦闘・総力戦の対戦入力からも `{ library: <id> }` で参照できる
（`battle-lab` / `total-war-lab` へこのディレクトリを `formations_dir` として渡す）。

### エディタ補完（`exercise-lab schema`）

全ラボ共通の `schema` コマンドで、`tools/.schema/` へ JSON Schema を書き出す（生成物・参照の書き方は
[tools/README.md「エディタ補完」](../README.md#エディタ補完lab-schema)）。`exercise-lab` が加えて出すのは次の6つ。

| 生成物                                    | 対象                                                                |
| ----------------------------------------- | ------------------------------------------------------------------- |
| `exercise.match.schema.json`              | 演習の編成定義（`ally` + `enemy`）                                  |
| `exercise.search.schema.json`             | 戦術演習の初期設定（`configs/evaluation.yaml`）                     |
| `combined-exercise.match.schema.json`     | 複合戦術演習の対戦入力（`encounterId` / `allyFormations`）          |
| `combined-exercise.search.schema.json`    | 複合戦術演習の探索の初期設定（`encounter` / `starts`）              |
| `exercise.proposals.schema.json`          | 戦術演習の探索の変更案（JSON。`search try`・`search propose` など） |
| `combined-exercise.proposals.schema.json` | 複合戦術演習の探索の変更案（JSON）                                  |

味方枠と敵枠には別々の enum が入るので、R-TEX-11 #1 はエディタ上で分かる。学園レベルのキー9種と、
「`ally.academyLevels` なしにユニットの `level` / `rank` / `gears` / `module` は書けない」もSchemaで表す。
味方の配置重複は JSON Schema で表せないため、エディタは通しローダーが落とす
（差異は `tests/test_schema.py` で固定してある）。**Catalog を更新したら作り直す。**

### IDを引く（`exercise-lab units` / `exercise-lab memories`）

```bash
uv run exercise-lab units --owned --player-data local_storage/player-data.json   # 手持ちだけに絞る
uv run exercise-lab units --grep 反逆                              # 表示名・キャラ名・IDの部分一致
uv run exercise-lab units --category EXERCISE_ENEMY                # 演習の敵一覧
uv run exercise-lab memories --grep 心
uv run exercise-lab units --grep コトハ --yaml                     # 編成YAMLへ貼れる形で出す
uv run exercise-lab units --attribute SHY --role SUPPORT --aptitude BACK --pool configs/evaluation.yaml
uv run exercise-lab units --grep エレーナ --detail                 # スキルの原文を読む
uv run exercise-lab memories --text 会心率 --pool configs/evaluation.yaml
```

条件を複数書いたら、すべてを満たすものを出す。1件も無ければ、条件を添えて終了コード `1` で終わる。

- **`--attribute`・`--type`・`--role`・`--aptitude`** — Catalog の値で絞る（大文字・小文字は問わない）。
  Catalog に無い値を書くと、ある値を並べて止まる。後衛の配置適性は `BACK`（配置の `REAR` ではない）。
- **`--text`・`--detail`** — `raw/units/`・`raw/memories/` の原文を読む。`--text` は効果文だけの部分一致で、
  能力値（「会心率：20%」）やスキル名の行は見ない。「上昇」と「低下」は区別しないので、`--detail` で読んで確かめる。
  - `raw/` はローカル専用で、git worktree には無い。リポジトリ直下に無ければ `--raw-dir <raw のパス>` で指定する。
    見つからなければ理由を出して止まる。この2つを使わない検索は `raw/` を読まない。
  - Catalog とは表示名で対応を取る。原文があるのはプレイアブルのユニットとメモリーで、演習の敵には無い。
    ほかの条件を満たすのに原文が無いものは、件数と名前を表の下に出す。
- **`--pool <探索の設定ファイル>`** — その設定の探索プールにあるものだけを出す。戦術演習・複合戦術演習のどちらの設定も
  読め、`search init` の前に使える。どの範囲を使ったかを表の下に出す。プールを省いた設定では、探索と同じく
  起点の編成にあるものを使う。`formationSpaces` で編成ごとにプールが違うときは、使える編成番号を `formations` 列に出す。
- **`--player-data`** — レベルとギアの数を列に出す。記録の無いユニットのギアは `記録なし` で、`0` 個とは別である。
  絞り込むのは `--owned` を付けたときだけ。
- 表の下の `※` の注記は、`--yaml` のときと1件も無いときは標準エラーへ出す。

`--yaml` の `position` は仮置きなので、貼った後に実際の配置へ直す。`--owned` のレベル列は
レベルリンク解決後の値を出し、リンク由来の値には `*` を付ける（`250*`）。

## 試行計画の対戦入力 YAML（演習）

試行計画で使う `ally` と `enemy` の書式は [`tests/fixtures/match.yaml`](tests/fixtures/match.yaml) にある。

- ユニットとメモリーは**書いた順のまま**リクエストへ載る。メモリーをID順に並べ替えない。
- `ally.academyLevels` を書くと強化計算が有効になる。書かない場合、ユニット側の
  `level` / `rank` / `gears` / `module` は指定できない（API が 422 で拒むため）。
- レベル 200・ランク 5（`LR+5`）・ギア 0 件・モジュール上書きなしのユニットは、API の省略時既定と
  同値のため `enhancement` を送らない。`rank` は既定と同値のときだけキー単体で省略する。
  `module` は1項目でも上書きがあれば送る（R-ENH-08）。
- `module` の値の単位は API と同じ（`ratio` は内部表現の小数、例 `0.1` = 10%）。非有限値は拒否する。
- 敵はちょうど 1 体・メモリーなし・強化なし。**配置は結果に影響する**。
- 未知キーは拒否する（綴り違いを既定動作へすり替えない）。

複合戦術演習の書式は [`configs/combined-exercise-match.example.yaml`](configs/combined-exercise-match.example.yaml) にあり、
決まりは [`../README.md`](../README.md)「複合戦術演習」にある。

## 手持ちデータ（`mlgg:player-data`）

1. UI の DevTools コンソールで `copy(localStorage.getItem("mlgg:player-data"));` を実行する
2. 中身を `local_storage/player-data.json` として保存する（gitignore 済み）

```python
from pathlib import Path

from exercise_lab.inputs.exercise import (
    dump_resolved_exercise_input,
    load_resolved_exercise_input,
    resolve_exercise_input,
)

resolved = resolve_exercise_input(
    Path("tests/fixtures/match.yaml"),
    player_data_path=Path("local_storage/player-data.json"),
)
print(resolved.provenance.warnings)  # 手持ちデータに無いユニットなど
request = resolved.to_request()  # {"allyFormation": ..., "enemyFormation": ...}

# 解決済み入力はJSONへ保存して読み戻せる（元ファイルを読み直さない）。
Path("resolved.json").write_text(dump_resolved_exercise_input(resolved), encoding="utf-8")
assert load_resolved_exercise_input(Path("resolved.json")).to_request() == request
```

`catalog=`（`mlgg_lab_common.inputs.catalog.CatalogClient(...).fetch_catalog()` の結果）を渡すと、
未知IDと編成プール違反をまとめて事前検証する。

手持ちデータの適用は陣営に依らない `mlgg_lab_common.inputs.player_data.apply_player_data(formation, data)`
（`FormationSpec` を渡す）が行い、ここは味方へだけ当てる。

適用規則:

- 編成に明示した値が常に優先する。手持ちデータは「書かなかった項目」（`None`）だけを埋める。
  明示した `0` 等は未指定と区別する。
- 編成に `academyLevels` が無ければ手持ちの学園レベルが入り、強化計算が有効になる。
- 枠ごとに解決する。同じユニットを2枠へ置いても、片方へ明示した値はもう片方へ移らない。
- 手持ちデータに無いユニットは警告を返し、レベル 200（リンクONならリンクレベル）・ランク 5・
  ギアなしとして扱う。
- `schemaVersion` が 1 以外のデータは読み替えず失敗させる。未知キーも拒否する
  （UI が新項目を書き始める前に、ここを先に対応させる）。
- `rank` / `module` / `linkExcluded` / `levelLink` は導入前のエクスポートに無いため、無ければ既定値で読む。
- 手持ちの `module.ratio` は UI 表示のパーセント単位（`10` = 10%）で保存されているため、API の
  小数（`0.1`）へ変換する。未上書き（`""`）の項目はキーごと送らない。

レベルの解決（`apps/ui/src/features/formation/level-link.ts` と同じ規則）:

- `levelLink.enabled` が真で `level` が 1 以上なら、ユニットはリンクレベルで評価する。
- `linkExcluded: true` のユニットだけは個別の `level` を使う。
- 手持ちデータに記録の無いユニットもリンク対象になる（UI は編集した枠だけを書き戻すため）。
- 編成に書いた `level` はリンクより優先する。

## UI統計の参照実装と fixture

`apps/ui/src/features/exercise-stats/` は `mlgg_lab_common.statistics.descriptive`（記述統計・敗北率・
ブレイク分布・ヒストグラムのビン数）と `exercise_lab.statistics.daily_best`（期待日次ベスト・
日次ベスト分位点・実効サンプル数）をTypeScriptへ移植している。UI 側のテストはここから書き出した
期待値を読む。

```bash
cd tools/exercise-lab
uv run python scripts/export_ui_parity_fixture.py
cd ../.. && mise exec -- pnpm exec prettier --write apps/ui/src/features/exercise-stats/__fixtures__/python-parity.ts
```

統計の定義を変えたら再生成し、UI のテスト（`mise run ui:test`）が通ることまで見る。標本は
スクリプト内の LCG で作るので、Python や依存の版が変わっても同じ入力が再現する。
コミット済みの fixture が再生成結果と一致することは `tests/test_ui_parity_fixture.py` が検査する。

## 開発

```bash
cd tools
uv run pytest common exercise-lab tests
uv run ruff check .
uv run ruff format --check .
```

workspace 全体のコマンドと境界の検査は [`../README.md`](../README.md) にある。
