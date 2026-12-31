# 総力戦の知識

編成の案を考えるときの手がかり。**ここに書いてあることは、案を試す理由にはなるが、採用する理由にはならない。** 採否は必ず
コマンドで戦わせて決める。

- **検証済み**: 戦闘のルール（実装と設計書で確かめられるもの）か、今のエンジンで測ったもの。測ったときの条件の中でだけ言える。
- **仮説**: 古いエンジンや狭い条件で出た結論、または相関から読んだ解釈。
- 項目には、根拠・条件・確かめた日を書く。直したら日付も変える。外れたと分かった仮説は消す。
- このファイルは公開される。参加者の名前と、参加者の編成は書かない。

## 検証済み: ルールから言えること

根拠は `docs/ddd/07_戦闘ルール詳細.md`。確かめた日は 2026-12-31（コミカルと、2枚抜きの無い試合の行は 2027-01-01）。

| 分かっていること                                                                                                                                                           | 根拠             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| 行動速度が同じなら、味方側が先に動く。自分がどちら側になるかは選べないので、両側の勝率を平均して見る                                                                       | R-ORD-02         |
| 勝ち残った編成は、HP・AP・PP・EXゲージ・効果を持ち越す。新しく出る編成は、HP満タン・ゲージ0で始まる                                                                        | R-TWR-04         |
| 再登場したユニットは、HP・攻撃力・防御力の基礎値が1%になる。行動速度・会心率・AP・PP・EXゲージは下がらない                                                                 | R-TWR-02         |
| 「戦闘開始時」のメモリーは、その編成が出撃したときに1回働く。勝ち残っても、もう一度は働かない                                                                              | R-TWR-05         |
| 戦闘開始時のPSは、2番目以降に出た編成では発動しない。戦闘開始時に働くPSが頼りのユニットは編成1に置く                                                                       | R-MEM-02 #3      |
| 「1ターン目には発動しない」PSは、2番目以降の編成なら出撃したターンから働く（ターン番号は戦闘の通算）。例: UNIT_ANIS_TROUBLEMAKER・UNIT_LUCIE_MAID のターン開始時の先制攻撃 | R-TWR-04 #2      |
| 編成が全滅すると、その編成のメモリーが相手に付けたデバフは消える。ユニットが付けたデバフは残る                                                                             | R-TWR-05 #5      |
| 同じ属性5体で攻撃力とHPが+25%。4体以下の編成には、属性の役が付かない（クレバーの人数による補正は付く）                                                                     | R-BON-01・03     |
| コミカルは、役を数えるときにクレバー以外のどの属性にもなる。アグレ3体とコミカル2体でも+25%が付く                                                                           | R-BON-02         |
| 両陣営の編成数が同じで、同時全滅・引き分け・2枚抜きがどれも無ければ、初戦に勝った側が総力戦に勝つ（3編成どうしの14,391戦で例外なし）                                       | R-TWR-01・04・06 |
| 15ターンで引き分け。残りの編成数やHPでは決まらない                                                                                                                         | R-TWR-06         |

- 初戦の勝者についての行は、1勝ずつ交互に取り合うことから言える。編成数が違えば成り立たない。1編成対2編成では、初戦に勝った
  1編成側が次に負けると、2枚抜きが無くても負ける。

## 検証済み: 今のエンジンで測ったこと

### 2027年1月の総当たり

条件: レベル400で同格・LR+5・モジュール最大・学園レベル120（コミカルとクレバーは30）・ギアはロールごとの既定（Ⅲ-S）・
メモリー6枚。1編成どうしは112編成（1組16戦）と、その上位28編成（別の seed で1組80戦）。3編成どうしは、同じユニットを
使わない16組×6通りの出撃順（1組6戦）と、その上位16通り（別の seed で1組40戦）。確かめた日は 2027-01-01。
**対策を探して編成を足すと順位は動く。** 探索は収束していない。

**PSの連鎖の上限（`SIMULATION_MAX_PASSIVE_DEPTH`）は、1000に上げて測った。** 測ったときの既定値は8で、そのままでは上限を超えて
`EXECUTION_LIMIT_EXCEEDED` で止まり、完走しない対戦がある。1試合でも止まると、その要求の評価は全体が失敗する。
上限内で完走する試合の結果は、上限を上げても変わらない。

| 分かっていること                                         | 値                |
| -------------------------------------------------------- | ----------------- |
| 1編成どうしが、1ターン目で決まる / 2ターン目までに決まる | 75〜87% / 95〜98% |
| 初戦に勝った側が、総力戦全体でも勝つ割合                 | 72〜77%           |
| 勝ち残った編成が、次の無傷の編成にも勝つ割合             | 16〜18%           |
| どちらかの編成が2枚抜きをする試合の割合 / 3枚抜き        | 49〜56% / 約1%    |
| 同じ3編成で、出撃順だけを変えたときの平均勝率の幅        | 約20pt（14〜30）  |
| 編成1どうしの相性が70%以上の側が、総力戦全体で勝つ割合   | 69%               |

- 3編成どうしの勝ち筋は、ほぼ、初戦に勝つか、どこかで2枚抜きをするかの2つ。例外になり得る同時全滅は、32,160戦で3戦だけだった。
- 最強の1編成は無い。いちばん穴の少ない編成でも、26%しか勝てない相手がいる。

### 速度とレベル

条件: 11月の分析の代表40編成どうし・レベル400で同格（レベル差の行を除く）・ギアはロールごとの既定・メモリーは最適化していない。
確かめた日は 2026-12-31。**ほかの編成やメモリーでも同じとは限らない。**

| 分かっていること                                 | 値        |
| ------------------------------------------------ | --------- |
| 平均の行動速度が高い側の勝率（メモリーなし）     | 54%       |
| 同じく、両者が速度のメモリーを持つとき           | 62%       |
| 同じく、速度の差が150以上のとき                  | 73%       |
| 速度のメモリーを片方だけが持つとき、持つ側の勝率 | 76%       |
| レベルが30低い側の勝率 / 50低い側の勝率          | 23% / 13% |

- 速度だけで決まるわけではない。差が小さいうちは五分に近く、メモリーで差が付いたときに効く。

### 系統の相性

条件は「2027年1月の総当たり」と同じ。系統は、コミカルとクレバーを除いていちばん多い属性で決めた（同数の編成は除く）。
左の数字は、その系統の全編成（18〜31本）の平均。右は、系統ごとに平均勝率の高い5本どうし。

行の系統が、列の系統に勝つ割合（全体 / 上位どうし）:

|          |  キュート |    アグレ |    シャイ |  スマート |
| -------- | --------: | --------: | --------: | --------: |
| キュート |         – | 54% / 44% |  29% / 8% | 44% / 37% |
| アグレ   | 46% / 56% |         – | 85% / 98% | 74% / 67% |
| シャイ   | 71% / 92% |  15% / 2% |         – | 45% / 49% |
| スマート | 56% / 63% | 26% / 33% | 55% / 51% |         – |

- **キュートはアグレに有利、とは言い切れない。** 組んだばかりの編成どうしでは68%勝つが、上位どうしでは44%に下がる。
  UNIT_FLUTE_SANTA や UNIT_URUU_SUMMER の入ったアグレには負けやすい。
- シャイはアグレにほとんど勝てない。キュートには強い。
- 上の数字は系統の平均で、編成ごとの差の方が大きい。相手の編成が分かっているなら、必ずその編成と戦わせる。

## 検証済み: 有力なユニット

条件は「2027年1月の総当たり」と同じ。採用割合は、互いに読み合ったときに、そのユニットの入った編成が選ばれる割合。
左は112編成、右は上位28編成で計算した値。どちらか一方でも15%以上のもの。

| ユニット                                                           | 採用割合（112編成 / 上位28編成） |
| ------------------------------------------------------------------ | -------------------------------: |
| UNIT_URUU_SUMMER                                                   |                        78% / 60% |
| UNIT_HIIRO_FREEWOLF                                                |                        73% / 76% |
| UNIT_RAMI_SKYWING                                                  |                        55% / 31% |
| UNIT_DOROTHEA_GRACE                                                |                        40% / 44% |
| UNIT_KEI_JACKKNIFE・UNIT_ELENA_SAUNA                               |                        38% / 16% |
| UNIT_FLUTE_SANTA                                                   |                        36% / 59% |
| UNIT_LILYA_SAINT                                                   |                        24% / 39% |
| UNIT_SHIRANA_LUCKY・UNIT_LYDIA_GENIUS                              |                        17% / 15% |
| UNIT_LAYLA_ENTREPRENEUR・UNIT_LILY_SINGER・UNIT_EVIE_ECO（アグレ） |                    12% / 30〜31% |

- UNIT_FLUTE_SANTA は、HPが15%以下になった敵か味方が出ると敵3体へ追撃する。先に動く主力と組ませると、最初のターンに
  続けて倒すことがある。
- UNIT_LILYA_SAINT は、祝福・シールド・デバフの解除で味方を残す後衛。コミカルなので、アグレにもキュートにも役を崩さず入る。
- 採用割合が低いことは、弱いことを意味しない。特定の相手への対策として働くユニットもいる。

## 仮説: 系統ごとの勝ち方

勝ち方の説明は、2026年11月の分析と、2027年1月に再生した試合から読んだもの。「落ち幅」は、2027-01-01 に測った値で、
8つの編成のそのユニットを、置ける候補（58〜70体）に1体ずつ替えたときの、勝率の変化の中央値（相手8編成、1案32戦）。
値が2つあるのは、編成によって違ったもの。

| 系統     | 勝ち方                                                                                              | 中心になるユニット（落ち幅）                                                                                                                                    |
| -------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| アグレ   | 速度で先に動き、相手が動く前に倒す。コミカルの前衛で受けながら追撃する形もある                      | UNIT_HIIRO_FREEWOLF（−25〜−44pt）・UNIT_LILY_SINGER（−13〜−29pt）・UNIT_LAYLA_ENTREPRENEUR（−13〜−25pt）・UNIT_MIKOTO_SURVIVOR（−27pt）・UNIT_EVIE_ECO（−25pt） |
| キュート | 前衛で受け、致死を耐えたり気絶させたりして数を保ち、反撃と追撃で削る                                | UNIT_CHIZURU_DOMESTIC（−31〜−33pt）・UNIT_LUNA_HUNGRY（−23pt）・UNIT_OLGA_NADYA_BOND（−8〜−15pt）                                                               |
| シャイ   | 後手。シールドとかばう効果で時間を作り、主砲1体が会心で削る。気絶と先制で相手の手数を減らす形もある | UNIT_EVIE_KYONSHI（−30〜−42pt）・UNIT_RATOROWA_ICEWITCH（−33pt）・UNIT_FEE_ACTOR（−12〜−31pt）・UNIT_SIENA_DIVA（−21pt）                                        |
| スマート | 暗闇などのデバフで相手の手を止め、それに反応する追撃で削る                                          | UNIT_RAMI_SKYWING（−34pt。シャイの編成では−48pt）・UNIT_KEI_JACKKNIFE（−34pt）・UNIT_DOROTHEA_GRACE（−27pt）                                                    |

- UNIT_URUU_SUMMER は、入っていた4編成のどれでも、抜くと勝率が大きく下がった（−23〜−37pt）。前衛に置く。
- UNIT_EVIE_KYONSHI は、2回以上動けた試合の勝率が77%、動けなければ26%。UNIT_KEI_JACKKNIFE も同じ形で75%と27%
  （2026年11月の分析）。どちらも「起きた試合の勝率」なので、原因とは限らない。

## 検証済み: 3編成の並べ方

条件は「2027年1月の総当たり」の3編成どうし。値は、同じ3編成の6通りの平均との差。

| 編成の型（例は「代表的な編成」の記号） | 1番目 | 2番目 | 3番目 |
| -------------------------------------- | ----: | ----: | ----: |
| アグレの速攻（A）                      |  +9pt |  −1pt |  −8pt |
| キュート（F）                          |  +9pt |  −5pt |  −4pt |
| スマート（D）                          | −10pt |  +3pt |  +7pt |
| シャイ（S。UNIT_LUCIE_MAID が入る）    |  −4pt |  +1pt |  +3pt |

- **出撃順で勝率が大きく変わる。** 強い編成を1番目に置けばよいわけではなく、型ごとに向く位置がある。順番は必ず全部試す。
- いちばん割合が高かったのは、アグレの速攻 → シャイ → スマートの順（A → S → G）。ただし上位4通りの差は小さい。
- UNIT_DOROTHEA_GRACE の入る6編成のうち、1番目に置いた方がよかったのは1つ（B）だけだった。連勝狙いで先頭に置く形は、
  この条件では裏付けられていない。

次の2つは仮説。根拠は2026年11月の分析で、2027年1月には確かめていない。

- 4体以下の編成は大きく負け越した。
- 再登場のユニットを使う組は、強い組の中に残らなかった。

## 仮説: レベルが低い側の戦い方

根拠は2026年11月の分析の、レベル400対450（1編成どうし、学園レベル120、モジュール最大、ギアはロールごとの既定、
メモリーなし、42体に限定、当時のエンジン）。

- 素の火力で先に倒す形は、最も大きく弱くなる（−25〜−27pt）。
- 割合で効く妨害（暗闇・回避・攻撃力低下・被ダメージ減少）と、味方の速度を固定値で上げる効果
  （UNIT_CLARA_TSUNDERE の +160）は弱くなりにくい。
- 相手の編成が分かっていれば、レベルが50低くても8〜10割勝てる組み合わせがある。3編成どうしで、相手に読まれると1割ほどになる。

## 検証済み: メモリー

条件は「2027年1月の総当たり」と同じ。19編成（ユニットと配置が違うもの）のメモリーを6枚まとめて入れ替え、同じ上位28編成と
戦わせた平均勝率（1編成につき約160戦、別の seed）。「調整済み」は、その編成で探して決めた6枚。

|                   | 調整済み | 混合 | 速度 | 速攻 | 受け |
| ----------------- | -------: | ---: | ---: | ---: | ---: |
| 全体（19編成）    |      50% |  48% |  43% |  43% |  37% |
| アグレ（5編成）   |      68% |  62% |  48% |  65% |  43% |
| スマート（2編成） |      60% |  52% |  48% |  34% |  32% |
| シャイ（4編成）   |      55% |  55% |  61% |  44% |  43% |
| キュート（7編成） |      30% |  34% |  30% |  30% |  31% |

| 組   | 6枚                                                                                                                                                     |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 混合 | MEM_OJOSAMA_MANNERS・MEM_STRATEGIST_ONE_STEP_AHEAD・MEM_NEW_PATH_FOR_THE_WORLD・MEM_ELOPEMENT_FULL_THROTTLE・MEM_PEACEFUL_DAYS・MEM_SWEAT_ON_HOLY_NIGHT |
| 速度 | MEM_OJOSAMA_MANNERS・MEM_STRANGERS・MEM_NEW_PATH_FOR_THE_WORLD・MEM_ELOPEMENT_FULL_THROTTLE・MEM_FUUKI_IINKAI・MEM_PYXIS_MA_SOEUR                       |
| 速攻 | MEM_OJOSAMA_MANNERS・MEM_STRANGERS・MEM_FATHERS_AND_MY_WISH・MEM_ELOPEMENT_FULL_THROTTLE・MEM_PEACEFUL_DAYS・MEM_SURPRISE_OPERATION                     |
| 受け | MEM_STRATEGIST_ONE_STEP_AHEAD・MEM_TRUE_TO_MYSELF・MEM_CURIOUS_EQUIPMENT・MEM_HARD_WARMUP・MEM_SURPRISE_OPERATION・MEM_SWEAT_ON_HOLY_NIGHT              |

- **迷ったときの6枚は「混合」。** シャイだけは「速度」の方が高かった。
- 速度だけで6枚をそろえるより、耐える2枚を混ぜる方がよい。MEM_STRATEGIST_ONE_STEP_AHEAD は、味方のHPが50%以下になると、いちばん
  ダメージを出した敵に幻惑を付ける。MEM_SWEAT_ON_HOLY_NIGHT は、前衛1体が致死を一度だけ耐える。
- MEM_FATHERS_AND_MY_WISH は、UNIT_HIIRO_FREEWOLF の入る編成だけに入れる。「速攻」は、そのヒイロがいない編成では弱い。
- 編成に合わせて選び直す価値がある。アグレとスマートでは、調整済みの6枚が「混合」より6〜8pt高かった。

## 代表的な編成

相手の編成が分からないとき（1回戦の前）に、予想される相手として使う。2027年1月の総当たりで上位に入ったもの。
「0前」は左の前衛、「2後」は右の後衛。

| 記号 | 系統     | 編成                                                                                                                     |
| ---- | -------- | ------------------------------------------------------------------------------------------------------------------------ |
| A    | アグレ   | UNIT_FLUTE_SANTA 0前・UNIT_LAYLA_ENTREPRENEUR 1前・UNIT_EVIE_ECO 2前・UNIT_LILY_SINGER 1後・UNIT_HIIRO_FREEWOLF 2後      |
| B    | アグレ   | UNIT_URUU_SUMMER 0前・UNIT_DOROTHEA_GRACE 1前・UNIT_FLUTE_SANTA 0後・UNIT_LILYA_SAINT 1後・UNIT_HIIRO_FREEWOLF 2後       |
| C    | 混成     | UNIT_ELENA_SAUNA 0前・UNIT_URUU_SUMMER 1前・UNIT_HIIRO_FREEWOLF 0後・UNIT_RAMI_SKYWING 1後・UNIT_KEI_JACKKNIFE 2後       |
| D    | スマート | UNIT_SHIRANA_LUCKY 0前・UNIT_DOROTHEA_GRACE 1前・UNIT_URUU_SUMMER 2前・UNIT_RAMI_SKYWING 0後・UNIT_LYDIA_GENIUS 1後      |
| E    | キュート | UNIT_LUNA_HUNGRY 0前・UNIT_KOTOHA_REBEL 1前・UNIT_CHIZURU_DOMESTIC 2前・UNIT_LILYA_SAINT 1後・UNIT_OLGA_NADYA_BOND 2後   |
| F    | キュート | UNIT_LUNA_HUNGRY 0前・UNIT_HIIRO_LONEWOLF 1前・UNIT_CHIZURU_DOMESTIC 2前・UNIT_LILYA_SAINT 1後・UNIT_OLGA_NADYA_BOND 2後 |
| G    | スマート | UNIT_DOROTHEA_GRACE 0前・UNIT_URUU_SUMMER 1前・UNIT_LYDIA_GENIUS 2前・UNIT_RAMI_SKYWING 1後・UNIT_KEI_JACKKNIFE 2後      |
| S    | シャイ   | UNIT_LUCIE_MAID 0前・UNIT_HIIRO_LONEWOLF 1前・UNIT_RATOROWA_ICEWITCH 2前・UNIT_SIENA_DIVA 0後・UNIT_EVIE_KYONSHI 1後     |

それぞれのメモリー（下の勝率は、この6枚で測った）:

| 記号 | メモリー                                                                                                                                             |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| A    | MEM_OJOSAMA_MANNERS・MEM_STRANGERS・MEM_FATHERS_AND_MY_WISH・MEM_ELOPEMENT_FULL_THROTTLE・MEM_PEACEFUL_DAYS・MEM_SURPRISE_OPERATION                  |
| B    | MEM_OJOSAMA_MANNERS・MEM_STRATEGIST_ONE_STEP_AHEAD・MEM_FATHERS_AND_MY_WISH・MEM_ELOPEMENT_FULL_THROTTLE・MEM_PEACEFUL_DAYS・MEM_SWEAT_ON_HOLY_NIGHT |
| C    | MEM_OJOSAMA_MANNERS・MEM_STRANGERS・MEM_FATHERS_AND_MY_WISH・MEM_ELOPEMENT_FULL_THROTTLE・MEM_TIMID_REINDEER_EVE・MEM_STRATEGIST_ONE_STEP_AHEAD      |
| D    | MEM_OJOSAMA_MANNERS・MEM_STRANGERS・MEM_NEW_PATH_FOR_THE_WORLD・MEM_STRATEGIST_ONE_STEP_AHEAD・MEM_TIMID_REINDEER_EVE・MEM_SWEAT_ON_HOLY_NIGHT       |
| E    | MEM_STRATEGIST_ONE_STEP_AHEAD・MEM_TRUE_TO_MYSELF・MEM_CURIOUS_EQUIPMENT・MEM_HARD_WARMUP・MEM_SURPRISE_OPERATION・MEM_SWEAT_ON_HOLY_NIGHT           |
| F    | MEM_STRATEGIST_ONE_STEP_AHEAD・MEM_TRUE_TO_MYSELF・MEM_CURIOUS_EQUIPMENT・MEM_HARD_WARMUP・MEM_SHAPE_OF_WOVEN_BONDS・MEM_SWEAT_ON_HOLY_NIGHT         |
| G    | MEM_OJOSAMA_MANNERS・MEM_STRANGERS・MEM_NEW_PATH_FOR_THE_WORLD・MEM_ELOPEMENT_FULL_THROTTLE・MEM_TIMID_REINDEER_EVE・MEM_GIDDY_CIRCUMSTANCES         |
| S    | MEM_OJOSAMA_MANNERS・MEM_STRANGERS・MEM_NEW_PATH_FOR_THE_WORLD・MEM_TIMID_REINDEER_EVE・MEM_PEACEFUL_DAYS・MEM_GREATEST_FORTUNE                      |

主なものどうしの勝率（行が列に勝つ割合。別の seed で1組80戦）:

|     |   A |   B |   C |    D |    E |    S |
| --- | --: | --: | --: | ---: | ---: | ---: |
| A   |   – | 65% |  5% |  95% |  15% | 100% |
| B   | 35% |   – | 75% |  26% |  93% | 100% |
| C   | 95% | 25% |   – |  21% |  19% |  55% |
| D   |  5% | 74% | 79% |    – |  72% |   0% |
| E   | 85% |  7% | 81% |  28% |    – |   0% |
| S   |  0% |  0% | 45% | 100% | 100% |    – |

3編成の例（同じユニットを2回使わない組）:

- A → S → G（総当たりでいちばん割合が高かった）
- F → UNIT_LUCIE_MAID 0前・UNIT_DOROTHEA_GRACE 1前・UNIT_RATOROWA_ICEWITCH 2前・UNIT_SIENA_DIVA 0後・UNIT_EVIE_KYONSHI 1後 → C

## 実機で使われている形

利用者から聞いた、実機の対人戦での使われ方（2026-12-31）。相手を予想するときに使う。強さは、総当たりの結果と合うとは限らない。

- アグレ: 高速のアタッカー（UNIT_LAYLA_ENTREPRENEUR・UNIT_MIKOTO_SURVIVOR・UNIT_HIIRO_FREEWOLF）で先に動き、
  支援（UNIT_LILY_SINGER・UNIT_SUIRAN_CHAOS）とタンクの UNIT_EVIE_ECO を合わせる。
- スマート: UNIT_YURIA_WILDCARD・UNIT_SAYA_LONGING・UNIT_KEI_JACKKNIFE の火力に、UNIT_KARINA_DOWNER のかばうや
  UNIT_SHOUKA_BEACH のダメージリンク。UNIT_RAMI_SKYWING は、ほかの属性の編成にも入る。
- シャイ: UNIT_EVIE_KYONSHI を残し、攻撃力を上げる支援（UNIT_FEE_ACTOR・UNIT_SHIRANA_SORA・UNIT_RATOROWA_ICEWITCH）を乗せて一撃で倒す。
- キュート: UNIT_CHIZURU_DOMESTIC・UNIT_LUNA_HUNGRY で受け、味方が倒れたら UNIT_ELENA_MOODMAKER が全体へ反撃する。
  UNIT_DOROTHEA_GRACE と合わせることが多い。
- クレバー: UNIT_HIIRO_LONEWOLF の先制でPPを削る。UNIT_OLGA_VETERAN は MEM_STRATEGIST_ONE_STEP_AHEAD と合わせ、
  ターン開始時に敵1体へ幻惑を付ける。

## 探し方の教訓

根拠は、2026年11月の分析と2027年1月の総当たりの経過。

- 1体ずつ入れ替える探索では、別の系統の編成にたどり着けない。系統ごとに別の起点から始める。
- 案を選ぶのに使った試行での勝率は、本当より高く出る。最後は必ず別の seed で確かめる。
- **ユニットを替えたら、配置を選び直す。** 入れ替えた10編成で配置だけを探し直すと、どれも勝率が上がった（+8〜+38pt、平均+20pt。
  選んだ値なので高めに出ている）。入れ替えただけの勝率で、そのユニットを切らない。
- 実機で名前の挙がるユニットだけで探さない。UNIT_FLUTE_SANTA・UNIT_LILYA_SAINT・UNIT_LYDIA_GENIUS・UNIT_SHIRANA_LUCKY・
  UNIT_KOTOHA_REBEL は、全ユニットを候補にして初めて見つかった。
