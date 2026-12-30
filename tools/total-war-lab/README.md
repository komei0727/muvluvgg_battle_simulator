# total-war-lab

総力戦（`TOTAL_WAR`）のラボ。`tools/` の uv workspace の1パッケージで、全体の構成・依存の向き・
開発コマンドは [`../README.md`](../README.md) にある。

対戦入力の基盤と、評価設定から試行計画を作る口（`evaluation`）を持つ。評価APIの分割実行・保存・再開は
共通基盤（`mlgg_lab_common`）が持つ。総力戦の集計（`analysis`）・評価コマンド・編成の探索（`search`・`compare`・`inspect`）を持つ。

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
# 相手ごとの成績を出し、負け方の多い試合を再生する
uv run total-war-lab compare "$search_dir" --baseline baseline --candidate "<ラベル>"
uv run total-war-lab inspect "$search_dir" --candidate "<ラベル>" --result lose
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
  評価し、`warnings` と比較の表に注意を出す。
- **強化計算（学園レベル・モジュール・ギア）は、手持ちデータか学園レベルを書いたときに掛かる。** どちらも書かずに編成にギアだけを書くと、
  学園レベルを全系統1として掛け、その旨を注意に出す。自分も同じ規則。ギアの無いユニットにもモジュールの補正が付くので、
  片方だけに掛かっていると不公平な比較になる。条件をそろえるには、両方に `academyLevels` を書く。
- ギアは固定。同じユニットの別編成への再登場は `appearances` で上限を決める（省くと制限しない）。
- 行動順・付与先の制約（`constraints`）はまだ無い。

### どの相手に、どこで負けているか

採否は重み付きの勝率で決める。下の値は、負けた理由を読んで次の案を作るために出す。

- **`compare`**: 主表の「最も苦手な相手」は、相手別の勝率が最も低い相手。基準と `--candidate` で挙げた案には、次の2つの表も出す。
  - 相手別の勝率: 相手ごとの勝率・基準との差・味方側と敵側それぞれの勝率。
  - 試合の流れ: 引き分けの率、初戦に勝った率（1戦目で相手の編成だけを倒した率）、勝ち残りの連勝（勝って残った編成が、
    次に出てきた編成にも勝った率）、相手の連勝（同じ率を相手の側から見たもの）。
- 率には、数えた試合と95%区間を付ける。同じ試行番号の試合は同じ乱数列を使うので独立とみなさず、試行番号ごとのばらつきから
  求める。全試合の結果が同じでも幅が0にならないよう、全部当てはまった試行と1つも当てはまらない試行を2つずつ足す。
- **`inspect`**: 1つの案と1組の相手との試合をまとめ、代表の1試合を再生する。
  - 「自1-相2 負け」は、自分の編成1が相手の編成2に負けたこと。同じ流れの試合をまとめ、多い順に並べる。
  - `--opponent` を省くと最も苦手な相手、`--run-index` を省くといちばん多い流れの試合を選ぶ（同じ流れの中では、決着までの
    ターン数が中央値に近い試合）。`--result lose`・`--side enemy` で絞れる。
  - 「編成ごとの決着」の残りは、次の編成が出てくる直前の生存数とHP。次の戦へ持ち越す分になる。
  - 再生した結果（勝敗・編成ごとの決着・ユニットごとのダメージや最後のHP）が保存した結果と違えばエラーにする。詳細ログは探索ディレクトリの `traces/` に残す。
- **`search report`**: `notes.md` の目印の間に、相手の編成・比較・相手別の成績・相手ごとの最も多い負け方を書く。相手別の成績と
  負け方は、差の上位5件と確認試行をした案だけに出す。目印の扱いと `--dry-run` は演習の探索と同じ。
- **`search export-formation`**: 編成ごとに `<ID>-1.yaml` から出撃順の番号を付けて書く。返る `start` は、次の探索の `starts` に写せる。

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
| `search_report.py`          | 探索DBから `notes.md` の結果の節を作る                   |
| `search_profile.py`         | 対話型探索の共通部へ差し込む部分をまとめる               |
| `search_cli.py`             | `search`・`compare`・`inspect` の入口                    |

## エディタ補完（`total-war-lab schema`）

```bash
uv run total-war-lab schema   # tools/.schema/ へ出す（どこから実行しても同じ）
```

共通の `formation-library.schema.json` に加えて、`total-war.match.schema.json`（総力戦の対戦入力）・
`total-war.evaluation.schema.json`（`format` を固定した評価設定）・`total-war.search.schema.json`（探索設定）・
`total-war.proposals.schema.json`（探索の変更案）を出す。`configs/*.example.yaml` の先頭行が
参照の例になっている。生成物の一覧と参照の書き方は [`../README.md`](../README.md)「エディタ補完」にある。
