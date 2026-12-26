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

| 案  | 5戦ベスト期待値の差 | 95%区間 | 1戦平均の差 | 1戦平均の95%区間 |
| --- | ------------------: | ------: | ----------: | ---------------: |

<基準値（5戦ベスト期待値・1戦平均）、seed、対応試行数を表の下に書く。>

<付与先を狙った探索では、`search target-rate` の一致率を制約ごとに「92%（131/143、8試行）」の形で添える。狙いから外れた回が誰に付いたかも書く。>

## 分かったこと

- <軸ごとの傾向。ログで確かめた事実と、そこからの推測を分けて書く。>

## 注意

- <search init の warnings（記録なしユニットなど）、未確認の前提、区間が0をまたぐ案。>
- <仮定した育成値: 対象のユニットと値（例: 白奈 Lv368・ギアなし）。無ければ「仮定した育成値は無い」。>
- <試していないこと: 調べなかった軸・候補。>
- <途中で打ち切った案（`--until-separated`）があれば、案・打ち切った戦数・差。>
- <残りの予算。>

## 足りなかった機能

- <コマンドに無く、スクリプトの自作や内部データの直接読み取りで補ったこと。何を知るために何をしたか。無ければ「なし」。>

<探索ディレクトリ notes.md へのリンク>
```

## notes.md

Keep it in the search directory (`tools/data/searches/<id>/notes.md`). It has two kinds of content:

- **Generated:** everything between `<!-- report:begin -->` and `<!-- report:end -->`. `search report` writes the
  settings, candidates and their changes, rounds and environment, the screening and confirmation tables,
  target rates, and the budget. Never copy these numbers by hand or edit inside the markers.
- **Handwritten:** everything else. `search report` never changes it.

Run `search report` once to create the file, then fill in the handwritten parts:

```markdown
# <演習の敵>：<探索の軸>

<起点の編成・固定するもの・探索する軸を2〜3行。設定ファイルへのリンク。>

## ルール

<ユーザー指定の制約と、その解釈を確認した結果。決めた日付も書く。>

<使用可能なユニット・メモリーを確認した日と、外したもの。後から使えないと分かったもの。仮定した育成値。>

## 起点

<起点の速度表など、判断の前提になる値。>

## 結果

<ここの目印の間は search report が書く。>

## 判断の経緯

### <ラウンドID>

<このラウンドで確かめたかったこと、結果の読み方、次の判断。[指示](work/<id>.json)・[変更案](work/<name>-proposals.json) へのリンク。>

<説明に使った `inspect --view … --format markdown` の表と、その試行の runIndex・tracePath。>

## 採用案

<採用案と理由。確認を省いた場合はその理由。次に試すこと。>
```

`## 判断の経緯` is not in the created file; add it when there is something to write.
