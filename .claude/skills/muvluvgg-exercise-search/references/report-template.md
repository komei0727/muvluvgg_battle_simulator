# Report and notes templates

Write both in Japanese. Numbers: scores in 万 for differences (`+271万`), full digits for
absolute values (`181,733,137`). Name units by their in-game short name, name candidates by
their label, and give each candidate's ID once.

## Report to the user

```markdown
## 結論

<採用する案を1〜2文。基準との差と95%区間、確認試行の数。確認を省いた場合はその理由。>

| 順  | ユニット | 速度（切り捨て後） | 速度ギア | 起点からの変更 |
| --- | -------- | -----------------: | -------- | -------------- |

<変更がギア以外なら、表を「変更箇所」に置き換える。>

## 比較

| 案  | 5戦ベスト期待値の差 | 95%区間 | 1戦平均の差 | 95%区間 |
| --- | ------------------: | ------: | ----------: | ------: |

<基準値（5戦ベスト期待値・1戦平均）、seed、対応試行数を表の下に書く。>

<付与先を狙った探索では、`search target-rate` の一致率を制約ごとに「92%（131/143、8試行）」の形で添える。狙いから外れた回が誰に付いたかも書く。>

## 分かったこと

- <軸ごとの傾向。ログで確かめた事実と、そこからの推測を分けて書く。>

## 注意

- <search init の warnings（記録なしユニットなど）、未確認の前提、区間が0をまたぐ案。>
- <途中で打ち切った案（`--until-separated`）があれば、案・打ち切った戦数・差。>
- <残りの予算。>

<探索ディレクトリ notes.md へのリンク>
```

## notes.md

Keep it in the search directory (`tools/data/searches/<id>/notes.md`). Link the instruction and
the result files in `work/`.

```markdown
# <演習の敵>：<探索の軸>

<起点の編成・固定するもの・探索する軸を2〜3行。設定ファイルへのリンク。>

## ルール（ユーザー指定、<日付>）

- <制約と、その解釈を確認した結果。>

## 起点

<起点の速度表など、判断の前提になる値。>

## <ラウンドID>（round-<番号>）

seed `<seed>`、試行 <範囲>。<候補数>案・<戦数>戦。[指示](work/<id>.json)・[変更案](work/<name>-proposals.json)

<`compare --format markdown` の表（付与先を狙うときは、先に `search target-rate` で上位と基準を集計しておくと列が付く）と、次の判断。説明に使った `inspect --view … --format markdown` の表と、その試行の runIndex・tracePath。>

## 確認 <ラウンドID>

<確認の表。>

## 採用案

<採用案と理由、起点からの変更。>
```
