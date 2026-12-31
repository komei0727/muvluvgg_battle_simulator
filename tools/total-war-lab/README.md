# total-war-lab

総力戦（`TOTAL_WAR`）のラボ。`tools/` の uv workspace の1パッケージで、全体の構成・依存の向き・
開発コマンドは [`../README.md`](../README.md) にある。

対戦入力の基盤と、評価設定から試行計画を作る口（`evaluation`）を持つ。評価APIの分割実行・保存・再開は
共通基盤（`mlgg_lab_common`）が持つ。総力戦の集計（`analysis`）・評価コマンド・編成の探索（`search`・`compare`・`inspect`）・対戦記録と相手の予測
（`record`・`opponent`）・編成プールの総当たり（`environment`）・仮想アカウントの作成（`account`）・立案AI同士の対戦（`league`）を持つ。

## 対戦入力

対戦条件は「両陣営の編成列（出撃順）」で、`TotalWarRequest`（`options` を除く）と同じ形である。
規定ターン数は15で固定（R-TWR-01 #5）なので持たない。

| 検証                                                         | 根拠            |
| ------------------------------------------------------------ | --------------- |
| 各陣営1～3編成（両陣営の数は違ってよい）                     | R-TWR-01 #1     |
| 各編成1～5体・メモリー0～6件・配置重複なし（編成ごとに判定） | R-TWR-01 #2     |
| 1編成内で同じユニット・同じメモリーを置かない                | R-TWR-01 #3／#4 |
| 両陣営とも `PLAYABLE`（Catalogを渡したとき）                 | R-TWR-01 #6     |

**別の編成への同じユニット・同じメモリーは再登場として許可する。** 再登場の基礎値補正
（R-TWR-02）はAPIが掛けるので、入力では表さない。編成は出撃順のまま送り、並べ替えない。
参加枠は `(side, formationNumber, unitIndex)` で区別する（`formationNumber` は1始まり）。
ここの検証は事前検証で、最終的な受理判定はAPIが行う。

入力は次のどちらからでも作れる。

- **対戦入力ファイル（YAML）** — [`configs/match.example.yaml`](configs/match.example.yaml)。
  キーはAPIと同じ（`allyFormations` / `enemyFormations`）。各要素はインラインか
  編成ライブラリの参照 `{ library: <id> }`。
- **UIの総力戦ドラフト** — localStorage `mlgg:last-draft:total-war` の中身。3組のうち、各陣営の
  編成数（`formationCounts`）ぶんを先頭から使う。強化入力は読まない。

```python
from pathlib import Path

from total_war_lab.inputs import (
    dump_resolved_total_war_input,
    load_total_war_draft,
    load_total_war_match_file,
    resolve_total_war_input,
)

loaded = load_total_war_match_file(
    Path("configs/match.example.yaml"),
    # 編成ライブラリは全ラボ共通の置き場所を参照する。
    formations_dir=Path("../data/inputs/formations"),
)
# または: loaded = load_total_war_draft(Path("local_storage/last-draft-total-war.json"))
resolved = resolve_total_war_input(
    loaded, player_data_path=Path("../exercise-lab/local_storage/player-data.json")
)
request = resolved.to_request()  # {"allyFormations": [...], "enemyFormations": [...]}
Path("resolved.json").write_text(dump_resolved_total_war_input(resolved), encoding="utf-8")
```

手持ちデータは陣営の全編成へ編成ごとに当てる（既定は味方だけ。`player_data_sides` で変えられる）。
`configs/*.yaml`（サンプル以外）と `local_storage/` は gitignore してある。

## 評価設定から試行計画を作る

[`configs/evaluation.example.yaml`](configs/evaluation.example.yaml) を写して使う。ケースごとに対戦入力ファイル
（`match:`）かUIドラフト（`draft:`）と試行番号を書き、`plan_total_war_evaluation(path)` で解決済み入力・送信内容・参加枠を
確定した計画にする。実行・保存・再開の手順と不変条件は [`../README.md`](../README.md)「評価の実行（共通基盤）」にある。

## 評価コマンド

```bash
cd tools
uv run total-war-lab evaluate total-war-lab/configs/evaluation.example.yaml --evaluation-id example
uv run total-war-lab status data/evaluations/example
uv run total-war-lab resume data/evaluations/example      # 止まった評価の続き
uv run total-war-lab summarize data/evaluations/example   # ケース別の記述統計（APIへ接続しない）
uv run total-war-lab export data/evaluations/example      # trials.jsonl / trials.csv / summary.json / cases.json
```

集計の定義は [`src/total_war_lab/analysis.py`](src/total_war_lab/analysis.py)、オプション・終了コード・出力形式は
[`../README.md`](../README.md)「評価コマンド」にある。

総力戦は勝ち抜き戦全体を1試行として集計し、引き分け（`DRAW`）を勝敗へ換算しない。編成対戦（`stages`）の比率も分母は試行数である。

## 編成の探索（`total-war-lab search`・`compare`・`inspect`）

自分の1〜3編成（出撃順）を1つの案とし、予想される複数の相手と戦わせて、勝率の高い案を探す。設定は
[`configs/total-war-search.example.yaml`](configs/total-war-search.example.yaml) を写して `configs/evaluation.yaml` に書く。

```bash
cd tools
uv run total-war-lab search init total-war-lab/configs/evaluation.yaml   # searchDir を返す
search_dir=data/searches/<search-id>

# 使える変更を並べる（order / placement / unit / memory）。proposal をそのまま案に使える
uv run total-war-lab search candidates "$search_dir" --parent baseline --kind order
# 案の検証・見積もり・登録・一次試行・起点との比較を続けて行う
uv run total-war-lab search try "$search_dir" proposals.json --baseline baseline --round-id r1
uv run total-war-lab compare "$search_dir" --baseline baseline
# 1案1行の表で、相手別の成績まで並べて選ぶ
uv run total-war-lab compare "$search_dir" --baseline baseline --short
# 相手ごとの成績を出し、負け方の多い試合を再生する
uv run total-war-lab compare "$search_dir" --baseline baseline --candidate "<ラベル>"
uv run total-war-lab inspect "$search_dir" --candidate "<ラベル>" --result lose
# その試合の1ターン目の行動順・スキル・ダメージを読む
uv run total-war-lab inspect "$search_dir" --candidate "<ラベル>" --result lose --turns 1
# 残した案を、別の seed で確かめる
uv run total-war-lab search round "$search_dir" confirmation.json
uv run total-war-lab compare "$search_dir" --baseline baseline --phase confirmation
# notes.md に結果を書き、採用した案を adopted-1.yaml・adopted-2.yaml… として編成ライブラリへ保存する
uv run total-war-lab search report "$search_dir" --baseline baseline
uv run total-war-lab search export-formation "$search_dir" "<ラベル>" --as adopted
```

`proposals.json` は `{ parent, label, operations: [...] }` か、`formations` に編成全体を書いたもの。形は `schema` コマンドが
出す `total-war.proposals.schema.json` にある。`confirmation.json` は
`{ "id": "c1", "phase": "confirmation", "candidateIds": ["baseline", "<ラベル>"] }`。`search status`・`plan`・`propose`・
`label`・`resume` の使い方と規則は、演習の探索と同じ（[`../exercise-lab/README.md`](../exercise-lab/README.md)）。

- **1試行 = 全部の相手 × 両方の陣営で1戦ずつ。** 相手が2組なら4戦になる。行動速度が同じなら味方が先に動く（R-ORD-02）ので、
  片方の陣営だけでは勝率が偏る。`runs` は試行の数、`budget` と見積もりは戦闘の数で数える。
- **勝率は、相手ごとに両陣営を平均し、`weight` で平均した値。** 引き分けは `objective.drawValue` 勝（既定0.5）と数える。
- **比較は、相手・陣営・試行番号をそろえた差で行う。** 中断などで一部の対戦しか終わっていない試行番号は使わず、数だけ
  `partialRuns` に出す。
- 95%区間は、対応のある差に「差が +1・−1 の試行を半分ずつ、0 の試行を1つ」足してから正規近似で求める。勝率が 0% や 100% に
  寄ると全試行で差が同じになり、復元抽出の区間は幅が0になって、数戦で断定してしまうため。
- 判定は、差の区間が0より上なら「上」、下なら「下」、0にかかれば「判別不能」。`--until-separated` が途中で落とした案には
  「下（8試行で打ち切り）」のように添える。別の基準との比較で落とした案には、その基準の名前を書く。
- **育成は、自分と相手ごとに別々に当てる。** 自分は `inputs.playerData`・`inputs.academyLevels`・`trainingOverrides`、相手は
  `opponents[].playerData`・`academyLevels`。相手の手持ちデータを書かないと、レベル200・編成に書いたギアだけで
  評価し、`warnings` と比較の表に注意を出す。`opponentsFile` の相手は、育成までファイルに入っている（下の「相手の予測」）。
- **強化計算（学園レベル・モジュール・ギア）は、手持ちデータか学園レベルを書いたときに掛かる。** どちらも書かずに編成にギアだけを書くと、
  学園レベルを全系統1として掛け、その旨を注意に出す。自分も同じ規則。ギアの無いユニットにもモジュールの補正が付くので、
  片方だけに掛かっていると不公平な比較になる。条件をそろえるには、両方に `academyLevels` を書く。
- ギアは固定。同じユニットの別編成への再登場は `appearances` で上限を決める（省くと制限しない）。
- 行動順・付与先の制約（`constraints`）はまだ無い。

### どの相手に、どこで負けているか

採否は重み付きの勝率で決める。下の値は、負けた理由を読んで次の案を作るために出す。

- **`compare`**: 主表の「最も苦手な相手」は、相手別の勝率が最も低い相手。基準と `--candidate` で挙げた案には、次の3つの表も出す。
  - 相手別の勝率: 相手ごとの勝率・基準との差・味方側と敵側それぞれの勝率。
  - 試合の流れ: 引き分けの率、初戦に勝った率（1戦目で相手の編成だけを倒した率）、勝ち残りの連勝（勝って残った編成が、
    次に出てきた編成にも勝った率）、相手の連勝（同じ率を相手の側から見たもの）。
  - 編成どうしの勝敗: 自分の編成Xが相手の編成Yだけを倒した率。両陣営の試合を合わせて数える。勝ち残って当たった戦も、新しく
    出て当たった戦も数えるので、消耗の影響を含む。
  - `--format json` では、案に `labels`（基準は `baselineLabels`）、編成どうしの勝敗に相手ごとの `bouts` が付く。
- **`compare --short`・`search try --short`**: 1案1行の表。相手ごとに、勝率・初戦に勝った率・編成どうしの勝敗（勝った数/戦った数）を
  横に並べる。`--candidate` を省いても全候補の相手別の値が出るので、多くの案から次に見る案を選ぶときに使う。区間は出ない。
  値は `--format json` と同じ。試行の「8（全32）」は、案の32試行のうち、基準と共通の8試行で比べたこと。
- 率には、数えた試合と95%区間を付ける。同じ試行番号の試合は同じ乱数列を使うので独立とみなさず、試行番号ごとのばらつきから
  求める。全試合の結果が同じでも幅が0にならないよう、全部当てはまった試行と1つも当てはまらない試行を2つずつ足す。
- **`inspect`**: 1つの案と1組の相手との試合をまとめ、代表の1試合を再生する。
  - 「自1-相2 負け」は、自分の編成1が相手の編成2に負けたこと。同じ流れの試合をまとめ、多い順に並べる。
  - `--opponent` を省くと最も苦手な相手、`--run-index` を省くといちばん多い流れの試合を選ぶ（同じ流れの中では、決着までの
    ターン数が中央値に近い試合）。`--result lose`・`--side enemy` で絞れる。
  - 「編成ごとの決着」の残りは、次の編成が出てくる直前の生存数とHP。次の戦へ持ち越す分になる。
  - 再生した結果（勝敗・編成ごとの決着・ユニットごとのダメージや最後のHP）が保存した結果と違えばエラーにする。詳細ログは探索ディレクトリの `traces/` に残す。
  - `--timeline` で、再生した試合の行動の流れを1スキル1行で足す。周ごとの行動順と行動速度、スキルとPSの対象ごとのダメージ・残りHP・
    撃破・回避・致死耐え、暗闇による不発、対象ごとの回復、気絶・凍結・暗闇の付与と気絶の延長、待機とその理由が出る。`--turns 1` や `--turns 1-3` で
    ターンを絞る（`--timeline` は要らない。戦闘開始時は0）。`--format json` では `timeline` に入る。`league inspect` も同じ。
  - 流れに出ないもの（能力値の上げ下げ・シールドの付与・ゲージ・かばった相手など）は、詳細ログで読む。
- **`search report`**: `notes.md` の目印の間に、相手の編成・比較・相手別の成績・相手ごとの最も多い負け方を書く。相手別の成績と
  負け方は、差の上位5件と確認試行をした案だけに出す。目印の扱いと `--dry-run` は演習の探索と同じ。
- **`search export-formation`**: 編成ごとに `<ID>-1.yaml` から出撃順の番号を付けて書く。返る `start` は、次の探索の `starts` に写せる。

### AIに案を立ててもらう（`search brief`・`search import`）

相手の予測から案作り・確認・報告までの手順は、Skill
[`muvluvgg-total-war-planning`](../../.claude/skills/muvluvgg-total-war-planning/SKILL.md) にある（Claude Code は `.claude/skills/`、Codex は
`.agents/skills/` のリンクから、同じファイルを読む）。共通の知識と作戦も、その `references/` に置く。

コマンドを動かせないAI（ブラウザ版の ChatGPT など）には、依頼文を書き出して貼り付け、返答を取り込む。どちらのコマンドも
外部のAIへは何も送らない。

```bash
skill=../../.claude/skills/muvluvgg-total-war-planning/references
# 依頼文を書き出す。--parent は編成の数と、編成ごとの体数・メモリー数の手本
uv run total-war-lab search brief "$search_dir" --parent baseline --count 3 \
  --strategy "$skill/strategies/speed-first.md" --knowledge "$skill/knowledge.md" --output "$search_dir/work/brief.md"
# 返答をそのまま保存したファイルから、変更案を作る。登録も評価もしない
uv run total-war-lab search import "$search_dir" answer.md --parent baseline --proposals-out plans.json
uv run total-war-lab search try "$search_dir" plans.json --baseline baseline --round-id ai
```

- **依頼文に必ず入るのは、ルール・守ること・使ってよいユニット（能力値つき）とメモリー・効果の原文・返答の形。**
  能力値は、開始時ステータスのAPIで測った、育成だけを当てた値（編成ボーナス・メモリーの補正の前）。相手の編成といまの編成の
  能力値も同じ基準でそろえる。試合の記録にある戦闘開始時の能力値は補正の後なので、この表より高い。
- **相手の編成・いまの編成・作戦・知識は、指定したときだけ入る**（`--include-opponents`・`--include-start`・`--strategy`・
  `--knowledge`）。何が入ったかは出力の `includes` に出る。相手の編成は他の参加者の情報なので、外部のサービスへ貼ってよいか
  を決めてから付ける。相手の `id` は、付けても書かない。相手だけが使うユニットとメモリーの効果は、自分は使えないことを
  書いた別の章に入る。
- 何も付けなければ、知られている編成も知識も見せない依頼文になる。思い込みから外れた案を1つ作るのに使う。
- 効果の原文は `raw/` から読む。別の場所なら `--raw-dir`、省くなら `--no-effects`。
- `search import` は、返答の文章から `plans` を持つJSONを1つ取り出す。ユニットとメモリーはIDでも名前でもよい。知らない名前・
  使えない編成は、案ごとに理由を出して除き、正しい案だけを書く（除いた案があれば終了コード1）。
- 編成の数・体数・メモリー数は `--parent` と同じでなければならない。

| モジュール                  | 役割                                                     |
| --------------------------- | -------------------------------------------------------- |
| `search_config.py`          | 探索設定の読み込みと、探索問題の作成                     |
| `search_space.py`           | 固定した相手と自分の編成から、対戦入力を組み立てる       |
| `search_objective.py`       | 重み付きの勝率と、対応のある差の区間                     |
| `search_comparison.py`      | 比較に要る値を集め、表にする                             |
| `search_courses.py`         | 保存した結果から、試合の流れを自分の側から読む           |
| `search_matchups.py`        | 相手ごとの率と区間                                       |
| `search_opponent_tables.py` | 相手ごとの成績の表（端末と markdown）                    |
| `search_inspect.py`         | 代表の試合を選んで再生し、編成ごとの決着と残りをまとめる |
| `search_inspect_table.py`   | `inspect` の表                                           |
| `search_timeline.py`        | 詳細ログから行動の流れを読む                             |
| `search_timeline_table.py`  | 行動の流れを1スキル1行の文にする                         |
| `search_short_table.py`     | 1案1行の比較の表                                         |
| `search_report.py`          | 探索DBから `notes.md` の結果の節を作る                   |
| `search_brief.py`           | AIへ渡す依頼文を書く（固定文は `brief_texts/`）          |
| `search_answer.py`          | AIの返答から、変更案を作る                               |
| `search_profile.py`         | 対話型探索の共通部へ差し込む部分をまとめる               |
| `search_cli.py`             | `search`・`compare`・`inspect` の入口                    |

## 対戦記録と相手の予測（`total-war-lab record`・`opponent`）

```bash
cd tools
# 1試合を1ファイルにして data/inputs/total-war-records/ に置く。書き方は configs/total-war-record.example.yaml
uv run total-war-lab record check                 # 形とIDの誤りをすべて出す
uv run total-war-lab record list --player rival
uv run total-war-lab record player rival          # 使ったことのあるユニット・メモリーと、最後に見た能力値
# configs/opponent-prediction.example.yaml を写して書く
uv run total-war-lab opponent predict total-war-lab/configs/rival.yaml --id r2-rival
# 返った opponentsFile を探索の設定に書き、いつもどおり search init から始める
# 実際の編成が分かったら記録し、当たった割合を残す
uv run total-war-lab opponent check data/predictions/r2-rival --record <対戦記録の id>
uv run total-war-lab opponent history             # 予測の一覧と、種類ごとの平均
```

**対戦記録と予測は `tools/data/`（gitignore 対象）に置く。** ほかの参加者の名前と編成が入るので、リポジトリには入れない。

- **記録には、ゲームで見えた値だけを書く。** 編成・配置・メモリー、予測したレベル、戦闘開始時の能力値（HP・攻撃力・防御力・行動速度・
  会心率）を書ける。モジュール・ギアは見えないので、書く項目が無い。
- **使ったユニットは所持している。使っていないユニットは「不明」**で、所持していないとはみなさない。
- **予測は1つに決めず、重み付きの複数の編成で出す。** `scenarios` の種類は次の3つ。
  - `previous`: 前に見た編成と同じ。
  - `reordered`: 前に見た編成の出撃順だけを変えたもの。
  - `formations`: 編成ライブラリに書いた編成。こちらの前回への対策、所持の範囲での最善、代表的な編成に使う。1回戦の前は対戦記録が
    無いので、代表的な編成と予測したレベルだけで作る。
- **相手の側に立った探索の設定も書き出せる（`searches`）。** 前に見た編成を起点に、こちらの前回の編成（`against`）か、代表的な編成
  （`opponents`）への勝率を上げる。使えるのは、相手が使ったことのあるユニット・メモリーと `pool` に書いたもの。選んだ案は
  `search export-formation` で編成ライブラリへ書き、`scenarios` に `formations` として足す。
- **`scenarios` を変えたら、別の `--id` で `opponent predict` をやり直す。** 作成済みの予測は上書きされず、前の `opponentsFile` には
  足した編成が入らない。探索の設定には、作り直した方の `opponentsFile` を書く。

### 相手の育成の決め方

対戦に要るのは能力値なので、見えない内訳（学園レベル・モジュール・ギア）は当てにいかず、**同じ能力値になる育成**を作る。

- HP・攻撃力・防御力は、モジュールの固定値だけで合わせる。学園レベルとギアの分もここへ入るので、値そのものに意味は無い。
- 行動速度・会心率は、見えた値に最も近くなるギアの組を選ぶ。行動速度は、画面の値の端数の分だけ（1前後）ずれることがある。
- 能力値の式はラボに持たず、開始時ステータスのプレビューAPIで測る。できた育成をもう一度プレビューに通し、見えた値と1を超えて違えば
  注意を出す。注意が続くときは、レベルの見込みか記録の値が違うことが多い。
- 同じ試合の2回目以降の登場は基礎値が下がる（R-TWR-02）ので、最初の登場の値だけを使う。
- 能力値の記録が無いユニットと読めなかった項目は、同じ参加者の見えたユニットの中央値で補い、注意に名前を出す。違う値にしたいときは
  `training` に書く。
- レベルは記録の値で測る。記録に無ければ、`training` のそのユニットの `level`、設定の `level` の順に使う。`training` の `rank` も測るときに使う。
- `training` のギア・モジュールと、編成ライブラリに書いたギアは、推定より優先する。実際に使う育成で測り直し、見えた値と違えば注意に出す。
- 会心ダメージ・属性ダメージのギアは能力値に表れないので、書かなければ付けない。付いていると仮定するなら `assumptions.hiddenGears` に
  書く。

`opponents.json` には、ユニットごとに見えた値（`observed`）・書き出した育成で測った値（`reproduced`）・補った項目（`assumed`）を分けて残す。
相手によってギアが違うユニットは、`reproduced` が育成ごとに分かれ、どの相手の値かを `opponentIds` で示す。

### 答え合わせ

`opponent check` は、予測した相手ごとの当たり具合を重みで平均する。編成の組・出撃順・配置とメモリーまでの一致と、実際に使われた
ユニット・メモリーが予測に入っていた割合を出す。予測に使った記録では比べられない。`opponent history` の種類ごとの平均を見て、
次の予測の `weight` を決め直す。

| モジュール                         | 役割                                                      |
| ---------------------------------- | --------------------------------------------------------- |
| `records.py`                       | 対戦記録の形・検証と、ユニットごとの登場                  |
| `opponent_training.py`             | 見えた能力値から、同じ能力値になる育成を作る              |
| `prediction_config.py`             | 予測の設定                                                |
| `prediction.py`                    | 予測した編成に育成を当て、重み付きの相手の一覧にする      |
| `opponents_file.py`                | 相手の一覧のファイルの形（探索の `opponentsFile` も読む） |
| `prediction_files.py`              | 予測と、相手の側の探索の設定を書き出す                    |
| `prediction_check.py`              | 予測と実際の編成を比べる                                  |
| `record_cli.py`・`opponent_cli.py` | `record`・`opponent` の入口                               |

## 編成プールの総当たり（`total-war-lab environment`）

どの編成が強いかは相手の編成の分布で変わる。編成どうしの相性を表にして、有力な編成と、特定の相手にだけ強い編成を分けて見る。

```bash
cd tools
# configs/environment.example.yaml を写して書く
uv run total-war-lab environment run total-war-lab/configs/environment.yaml --dry-run   # 要る戦闘の数だけを出す
uv run total-war-lab environment run total-war-lab/configs/environment.yaml
uv run total-war-lab environment show total-war-lab/configs/environment.yaml            # --format markdown / json
```

- **1編成どうし（`solo`）と、編成を並べた作戦どうし（`teams`）を別の表にする。** どちらかだけでもよい。作戦は自分で並べて書くか
  （`entries`）、1編成の順位の上位から作る（`combine`）。`combine` は同じユニットを使わない3編成の組を、順位の合計が小さい順に取り、
  6通りの出撃順をすべて入れる。
- **条件は全編成でそろえる。** レベル・学園レベルは `conditions` の値、ギアは編成ライブラリに書いたもの、ランクとモジュールは既定
  （最大）を使う。手持ちデータは当てない。ギアのある編成と無い編成が混ざっていると注意を出す。
- **対戦は両陣営で同じ数ずつ行い、平均する。** 引き分けは0.5勝。同じ編成どうしは、同格では五分として評価しない。
- **`levelGaps` は「相手のレベル − 自分のレベル」。** 書いた差ごとに、全編成の組をもう一度評価する。
- **足りない対戦だけを評価する。** 送る対戦の中身・`seed`・試行番号が同じなら前の結果を使うので、編成を1つ足すとその編成の組だけ、
  `runs` を増やすと増やした試行だけを送る。途中で止まっても、同じコマンドで続きから進む。`budget` はコマンド1回ごとの上限。
- **`combine` の作戦の名前は「編成 > 編成 > 編成」になる。** 自分で並べた作戦に同じ形の名前を付けるなら、中身も同じにする。違えば、
  戦闘を始める前に断る。`combine` に使う編成の名前には「 > 」を入れられない。
- **`combine` の作戦は、1編成の順位が変わると入れ替わる。** 編成を足して順位が動くと、新しく入った作戦の組も評価する。
- **版の違う結果は混ぜない。** Catalog かエンジンの版が変わると止まる（エンジンの版は、送る対戦があるときに分かる）。`--new-version` を付けると新しい版で評価し直す（前の版の結果は
  残り、その版へ戻せばまた使う）。`show` は最後に評価した版の結果を出す。

結果は `tools/data/environments/<id>/` に置く。

### 表の読み方

- **均衡の割合**: 相手に読まれても負けにくい混ぜ方（2人ゼロ和ゲームの均衡）で、その編成を選ぶ割合。互角の編成が並ぶと、均衡は1通りに
  決まらない。そのときは、いちばん偏りの少ない均衡での割合と、どれかの均衡で選ばれる割合の最大を「25.0%（最大100.0%）」のように出す。
- **残る率**: 試行番号を選び直して均衡を200回求め直したとき、1%以上で均衡に入った割合。均衡は勝率のわずかな差で入れ替わるので、割合だけで
  決めない。低いときは `runs` を増やす。
- **有力**: どれかの均衡に1%以上で入るか、残る率が50%以上。**特定の相手に強い**: 有力ではないが、有力な編成のどれかに勝ち越す（95%区間が50%より上）。
- **苦手な相手**: 勝率が50%を下回る相手を、低い順に3つまで。残りは相性表で見る。
- **レベル差ごとの変化**: 「いつもの相手」は、相手が同格の均衡のとおりに選んだときの勝率。「均衡の割合」は、相手もレベル差をふまえて選んだ
  ときの自分の混ぜ方。
- **表は、書いた編成の中での強さしか言わない。** 有力な編成に勝つ編成がプールに無ければ、有力に見える。`search` で有力な編成への対策を探し、
  見つかったら足して評価し直す。

| モジュール              | 役割                                                       |
| ----------------------- | ---------------------------------------------------------- |
| `environment_config.py` | 総当たりの設定                                             |
| `environment_pool.py`   | 編成に条件を当て、要る対戦を並べる。作戦を作る             |
| `environment_store.py`  | 結果の置き場所。足りない対戦を見つけ、新しい評価として足す |
| `environment_run.py`    | 1編成どうし → 作戦どうしの順に進める                       |
| `environment_report.py` | 相性表・分類・苦手な相手・残る率をまとめる                 |
| `equilibrium.py`        | 行列ゲームの均衡を求める                                   |
| `environment_tables.py` | 総当たりの表の中身                                         |
| `grids.py`              | 表を端末と markdown に出す（`league` と共通）              |
| `environment_cli.py`    | `environment` の入口                                       |

## 仮想アカウント（`total-war-lab account`）

立案AI同士の対戦などに使う、仮想の所持と育成を作る。実際の参加者の記録は使わない。

```bash
cd tools
# configs/total-war-accounts.example.yaml を写して書く
uv run total-war-lab account generate total-war-lab/configs/accounts.yaml --dry-run      # 所持数・ランクなどの概要だけを出す
uv run total-war-lab account generate total-war-lab/configs/accounts.yaml                # --only <id> で一部だけ
```

`tools/data/accounts/<id>/` に2つのファイルを書く。どちらも、探索の設定（`search init` に渡す YAML）にそのまま使える。
立案AI同士の対戦では、写さずに、回ごとの `account`・`accounts` に名前を書く（[立案AI同士の対戦](#立案ai同士の対戦total-war-lab-league)）。

- `player-data.json`: 育成。手持ちデータと同じ形式なので、`inputs.playerData` にパスを書く。
- `account.json`: `space` の `unitPool`・`memoryPool` が所持の一覧で、探索の設定の `space` へ写す。ほかに、作ったときの条件（種・
  Catalogの版・基準日・使った割合と方針）を残す。

作り方:

- **所持は、入手区分と実装日で決まる割合で引く。** 割合（`profiles`）は、最も早く実装されたもの（`early`）と基準日のもの（`late`）を書き、
  間は均等に変わる。`favorites` に挙げた効果の高いものには、別の割合（`favorite`）を書ける。
- **恒常のコミカル・クレバーは、限定と同じ割合を使う。** 出現率がとても低いため。
- **親愛度が条件のメモリーは、条件を満たせるときだけ持つ。** ユニットが条件ならそのユニットを、所属チームの合計が条件なら、1キャラクター
  の上限を10として足りる人数を持っていること。同じキャラクターの別の姿は1人と数える。
- **ギアは方針（`gearPolicies`）で振り分ける。** 優先して育てる体数を `share` の比で役割へ分け、役割の中では、`favorites` にあるもの、ランクの
  高いものの順に選ぶ。どれだけ育てているか（体数・個数・等級）は `profiles` が決める。モジュールは既定（最大）のままにする。
- **レベルリンクと学園レベルは、課金の度合いとは別に書く。** アカウントごとに変えられる。
- **同じ設定・同じ種・同じCatalogなら、同じ結果になる。** 作った後は変えないので、同じ `id` で中身が違えば止まる。種が同じなら、所持はギアの方針
  によらず同じで、割合を上げたアカウントは元のアカウントが持つものを全部持つ。
- **割合は目安で、実際の参加者を調べた値ではない。** 大会の記録が集まったら、設定の数値を直す。

| モジュール          | 役割                       |
| ------------------- | -------------------------- |
| `account_config.py` | 設定                       |
| `accounts.py`       | 所持・ランク・ギアを決める |
| `account_files.py`  | 結果のファイルと概要       |
| `account_cli.py`    | `account` の入口           |

## 立案AI同士の対戦（`total-war-lab league`）

立案の作戦・手順・知識が本当に効いているかを、同じ条件で立案させた案どうしを戦わせて測る。進め方は Skill
[`muvluvgg-total-war-league`](../../.claude/skills/muvluvgg-total-war-league/SKILL.md) にある。

```bash
cd tools
# configs/total-war-league.example.yaml を写して書く
uv run total-war-lab league init total-war-lab/configs/league.yaml          # 回と参加者ごとに探索を作る
uv run total-war-lab league status data/leagues/<id>                        # 探索の場所・提出の有無
# 参加者ごとに、自分の探索で立案する（search try / compare / search round）
uv run total-war-lab league submit data/leagues/<id> --round r1 --participant fast --candidate <ラベル> --reason <ねらい>
uv run total-war-lab league score data/leagues/<id> --dry-run               # 要る戦闘の数だけを出す
uv run total-war-lab league score data/leagues/<id>                         # 全員の提出がそろってから
uv run total-war-lab league show data/leagues/<id>                          # --format markdown / json
uv run total-war-lab league inspect data/leagues/<id> --round r1 --participant fast --result lose
uv run total-war-lab league compare data/leagues/<id> --before old --after new
uv run total-war-lab league review data/leagues/<id> findings.yaml          # 検証と更新案を記録する
uv run total-war-lab league history                                         # 全部の対戦の検証を項目ごとに集める
```

- **条件は、探索の設定（`search init` に渡すものと同じ YAML）が決める。** 所持・育成は `space`・`inputs`・`trainingOverrides`、立案に見せる
  情報は `opponents`・`opponentsFile`・`starts`、立案に使ってよい戦闘の数は `execution.budget`。`league init` が、回と参加者ごとに
  探索を1つずつ作る。同じ設定を何回使っても、立案に使う seed は回ごとに変わる。`execution.api` は全部の回でそろえる。
- **所持・育成は、参加者ごとに変えられる。** 回に `account` を書くと全員が、`accounts` を書くとその参加者だけが、
  [仮想アカウント](#仮想アカウントtotal-war-lab-account)の所持・育成で立案する。相手・試行の数・予算は全員で同じまま。
  - 探索の設定に書いた所持（`space` の `unitPool`・`memoryPool`）・育成（`playerData`・`academyLevels`・`trainingOverrides`）・起点は使わない。
    `formationSpaces` は書けない。`appearances.units`（ユニットごとの登場回数の上限）は、持っているユニットの分だけが効く。
  - 起点（ラベルは `account`）は、育てたユニットから機械的に作る。案の形の手本で、強さは考えない。
  - **手順や作戦を比べる2人には、同じ回で同じアカウントを使わせる。** 違うと、`compare` の判定は手順ではなく
    所持・育成も合わせた成績の差になり、注意が出る。共通の相手は別のアカウントでよい。
    アカウントが参加者によって違う回があるときは、`show` も注意を出す（順位に所持・育成の差が入る）。
  - 書かなければ、今までどおり探索の設定の所持・育成を全員が使う。
- **手引き（`guide`）は、始めるときに写しを取る。** `knowledge.md` と `strategies/*.md` だけを写す。後で元を直しても、進んでいる対戦は変わらない。
  `guide` を省いた参加者は、知識も作戦も使わない。
- **全員が提出するまで、案の中身を出さない。** `submit` と `status` が出すのは、提出の有無と使った戦闘の数だけ。提出した案は `submissions/` に
  そのまま入っているので、参加者には自分の探索だけを使わせる。`--reason` に書いた案のねらいは、採点の後に `show` が編成と一緒に出す。採点を始めるまでは `--replace` で差し替えられる。
- **採点の seed は、全員の提出がそろってから乱数で決める。** 回ごとに別の seed を使い、全部の組を両陣営で `scoring.runs` 試行ずつ戦わせる。
  途中で止まっても、同じコマンドで続きから進む。
- **版の違う結果は混ぜない。** 採点の途中でエンジンの版が変わると止まる。`--new-scoring` を付けると、新しい seed で最初から採点し直す。立案と
  採点の版が違う案があれば、`show` が注意を出す。
- **知識や作戦のファイルは、どのコマンドも書き換えない。** `review` は更新案を `reviews/<参加者>.md` に書くだけで、反映は利用者の承認の後に人かAIが行う。

結果は `tools/data/leagues/<id>/` に置く。

### 結果の読み方

- **平均勝率**: その回のほかの参加者全員への勝率の平均を、さらに回で平均したもの。引き分けは、探索の設定の `objective.drawValue` 勝と数える。
- **平均勝率の95%区間**: 回を1件と数えて求める。立案の出来は回ごとに変わるので、`scoring.runs` を増やしても狭くならない。回を増やす。
  回が少ないうちは真の値を外すことがあるので、目安として読む。2人の優劣は `compare` で判定する。
- **勝ち越し・負け越し**: その回のその相手への勝率の95%区間が、50%より上・下にある対戦。どちらでもなければ五分。
- **作戦ごとの成績**: ほかの作戦を使った参加者への勝率。同じ作戦どうしの対戦は数えない。
- **`compare` の判定**: 2人が**どちらも戦った相手**（ほかの参加者）への勝率の差を回ごとに取り、「偶然の割合」が5%以下のときだけ
  「上」か「下」にする。手引きだけが違う2人を比べたときに、手引きの良し悪しの手がかりになる。
- **`compare` の偶然の割合**: 2人の手順に差が無くても、これ以上の差が出る割合。手順に差が無ければ各回の差の向きは＋と−が同じ確率で
  出るので、向きの全部の組を数えて求める（符号反転検定、両側）。5回では、全部の回で同じ向きでも6.3%になるので、差を断定するには6回以上が要る。
  回の数は始める前に決める。「上」が出るまで対戦をやり直すと、偶然の「上」を拾う。
- **「上」は、勝率の平均が上がったことまでは示さない。** 確かめているのは「2人の手順に差が無い」とは考えにくいことで、平均についても言えるのは、
  差の出方が0を中心に左右対称なときだけ。例えば、9割の回で少し（+10ポイント）勝ち、1割の回で大敗（−90ポイント）する変更は、平均の差が0でも、6回なら
  半分以上の確率で「上」になる。この場合まで見分けるには、毎回20ポイントの差があっても21回以上が要る。「上」が出たときは、`compare` が
  回ごとの差の範囲と一緒にこの前提を出すので、まれに大敗しそうな変更でないかを、内容からも確かめて決める。
- **`compare` の直接対決**: 互いとの対戦は、ほかの参加者への成績に混ぜず、別に出す。判定が逆になれば注意を出す。ほかの参加者がいない対戦では、
  直接対決だけで判定する。手引きを比べるときは、ほかの作戦の参加者を1人以上入れる。
- **成績は、この参加者どうしの中での強さしか言わない。** 大会の相手に強いかどうかは、`environment` と対戦記録で確かめる。

### 検証と更新案（`review`）

[`configs/total-war-league-review.example.yaml`](configs/total-war-league-review.example.yaml) の形で書く。`quote` は、手引きの箇条書き・
表の行・段落のうち1つだけに当てはまる文の一部で、記録にはその項目の全体が残る。勝率は書かず、`evidence` に対戦を挙げると、コマンドが採点の
結果から写す。どの根拠も五分のときは注意を出す。

記録は、手引き（`guide` に書いた参加者）ごとに `reviews/<参加者>.json`・`reviews/<参加者>.md` に分けて置く。同じ参加者について
もう一度実行したときだけ、前の記録を置き換える。

`history` は、項目の文が同じものを1つにまとめる（折り返しと表の桁ぞろえの違いは無視する）。`--guide` に今の手引きを渡すと、今も残っている項目かどうかと、
まだ確かめていない項目が分かる。1つの対戦で2人の手引きを検証すると、同じ項目は2件と数える。

| モジュール           | 役割                                                      |
| -------------------- | --------------------------------------------------------- |
| `league_config.py`   | 対戦の設定                                                |
| `league_accounts.py` | 仮想アカウントの割り当てと、そこから作る起点              |
| `league_store.py`    | 置き場所。参加者ごとの探索を作り、提出を受け付ける        |
| `league_scoring.py`  | 提出された案どうしの総当たり                              |
| `league_report.py`   | 順位・作戦ごとの成績・対戦表と、変更前後の比較            |
| `knowledge_items.py` | 知識・作戦の Markdown を、1つずつ確かめられる項目に分ける |
| `league_review.py`   | 項目ごとの検証と更新案。全部の対戦の検証を集める          |
| `league_tables.py`   | 表の中身                                                  |
| `league_cli.py`      | `league` の入口                                           |

## エディタ補完（`total-war-lab schema`）

```bash
uv run total-war-lab schema   # tools/.schema/ へ出す（どこから実行しても同じ）
```

共通の `formation-library.schema.json` に加えて、`total-war.match.schema.json`（総力戦の対戦入力）・
`total-war.evaluation.schema.json`（`format` を固定した評価設定）・`total-war.search.schema.json`（探索設定）・
`total-war.proposals.schema.json`（探索の変更案）・`total-war.record.schema.json`（対戦記録）・
`total-war.prediction.schema.json`（予測の設定）・`total-war.environment.schema.json`（総当たりの設定）・
`total-war.accounts.schema.json`（仮想アカウントの設定）・`total-war.league.schema.json`（立案AI同士の対戦の設定）・`total-war.league-review.schema.json`（対戦から分かったこと）を出す。`configs/*.example.yaml` の先頭行が
参照の例になっている。生成物の一覧と参照の書き方は [`../README.md`](../README.md)「エディタ補完」にある。
