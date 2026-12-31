# Catalog 定義スキーマ

## 目的

本書は、[`02_仕様確認事項.md`](./02_仕様確認事項.md) の決定事項と、`raw/units/`・`raw/memories/` の実データ調査結果を踏まえ、Catalog v3 の JSON 契約を定義する。

前提文書: [`05_ドメインモデル.md`](./05_ドメインモデル.md)・[`07_戦闘ルール詳細.md`](./07_戦闘ルール詳細.md)・[`08_ドメインイベント.md`](./08_ドメインイベント.md)・[`11_インフラストラクチャ設計.md`](./11_インフラストラクチャ設計.md)

## 設計方針

### 基本方針

Catalog v3 は、Unit Skill と Memory の効果を同じ基盤で表現する。v3 は v2 から `capabilities.json` と各定義の `requiredCapabilities` を落とした版であり（`REF-023`／Issue #352）、それ以外の契約は v2 と同じである。本書に残る「v1 → v2」の記述は、その変更の由来として引き続き有効である。

効果は次の構成要素に分解する。

| 要素                      | 役割                                         |
| ------------------------- | -------------------------------------------- |
| `TriggerDefinition`       | いつ発動候補になるか                         |
| `ConditionDefinition`     | どの状態なら実行するか                       |
| `TargetBindingDefinition` | 誰を対象として束縛するか                     |
| `EffectStepDefinition`    | どの順番で何を解決するか                     |
| `EffectActionDefinition`  | HP、リソース、状態、マーカーなどへ何をするか |
| `FormulaDefinition`       | 値をどの戦闘状態から計算するか               |
| `DurationDefinition`      | いつまで有効か、何で消費・失効するか         |

任意コード、文字列式、eval 相当の拡張は許可しない。条件、式、対象選択は列挙値と構造化フィールドだけで表す。

### v1 からの主な変更

| 領域            | v1                                                                                    | v2                                                                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit            | `affinityBonus`, `criticalDamageBonus`, `extraGaugeMaximum`, `sourceReference` を必須 | `affinityBonus` と `criticalDamageBonus` は既定値で生成し、`extraGaugeMaximum` はEXスキル `cost.amount` から生成する。`sourceReference` は production Catalog から削除 |
| Skill targeting | Skill 全体に1つの `targeting`                                                         | `effectSequence.targetBindings` で複数対象束縛を定義                                                                                                                   |
| Skill effect    | `effects.json` の `kind` 列挙                                                         | `EffectStep` と `EffectAction` の構成で表現                                                                                                                            |
| 条件分岐        | AS発動条件とPS predicate中心                                                          | Step / Action 単位の `condition` と `BRANCH` step                                                                                                                      |
| 確率            | 会心・暗闇・回避中心                                                                  | `RANDOM_BRANCH` step                                                                                                                                                   |
| Memory          | 静的 `modifiers`                                                                      | `triggeredEffects` に一本化（`modifiers` 省略記法は廃止）                                                                                                              |

---

## Catalog ファイル構成

```text
apps/api/catalog/
  manifest.json
  units.json
  skills.json
  effects.json
  memories.json
  encounters.json   # 任意。複合戦術演習の固定編成
```

`effects.json` は v1 の `SkillEffectDefinition` ではなく、再利用可能な `EffectActionDefinition` を格納する。Skill / Memory の解決順、対象、条件、分岐はそれぞれの `effectSequence` が持つ。

### manifest.json

```json
{
  "schemaVersion": 3,
  "catalogRevision": "2026-07-11.1",
  "files": {
    "units.json": "sha256:...",
    "skills.json": "sha256:...",
    "effects.json": "sha256:...",
    "memories.json": "sha256:...",
    "encounters.json": "sha256:..."
  }
}
```

| フィールド        | 型      | 制約                                                                                                                                                                                                                                                 |
| ----------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion`   | integer | v3 は `3` 固定。任意フィールドの加算的追加（例: `category`／`exerciseActive`）は v3 内で許容し、version bump しない                                                                                                                                  |
| `catalogRevision` | string  | 不透明な文字列                                                                                                                                                                                                                                       |
| `files`           | object  | 上記4ファイル（`units.json`・`skills.json`・`effects.json`・`memories.json`）の sha256 を必須とする。`encounters.json` は任意で、ファイルを置く場合は sha256 も必須とする。省略時は固定編成0件として扱う。記載が無いのにファイルがある場合は拒否する |

---

## authoring source（`catalog-src/`）と生成フロー

`catalog/` は runtime loader（`loadCatalogFromDirectory()`）が読む生成物であり、手編集の対象ではない（Issue #50）。人間が編集・レビューするのは `apps/api/catalog-src/` で、ユニット・メモリ単位に分割されている。

```text
apps/api/catalog-src/
  units/
    <unitDefinitionId>/      # 例: UNIT_EVIE_ECO。バージョン単位のID。キャラクター単位ではない
      unit.json               # UnitDefinition 1件
      skills.json              # そのユニットのSkillDefinition配列
      effects.json              # そのユニットのEffectActionDefinition配列
  memories/
    <memoryDefinitionId>/    # 例: MEM_001。memories/ ディレクトリ自体が無い場合は0件として扱う
      memory.json              # MemoryDefinition 1件
      effects.json              # そのMemoryのEffectActionDefinition配列
  encounters/
    <encounterId>/             # 例: ENC_GRAND_GALGANDON。encounters/ が無い場合は0件として扱う
      encounter.json           # EncounterDefinition 1件
```

### ディレクトリ粒度: バージョン単位（キャラクター単位ではない）

同一キャラクターでも衣装違い・イベント違いなどで複数バージョンのユニットが存在する（例: `raw/units/` の「ユリア・バーンズ」「生駒葵」「劉翠蘭」等は各2バージョン以上）。`unitDefinitionId`（例: `UNIT_EVIE_ECO`、キョンシーハッカー衣装は`UNIT_EVIE_KYONSHI`）はバージョン単位で一意なIDであり、`characterId`（例: `CHAR_EVIE_RENALT`）はキャラクター単位でユニット間に重複しうる。Unit名は `UNIT_<キャラクター名>_<衣装・バージョンを表す語>` の形式へ統一する（`UNIT_EVIE` のようなキャラクター名のみのIDは使わない）。`catalog-src/units/` のディレクトリ名は必ず `unitDefinitionId` を用いる。`characterId` や `characterName` でディレクトリを作ると、同一キャラクターの複数バージョンが衝突する。

`memories/` も同様に `memoryDefinitionId` 単位でディレクトリを作る。

### 生成コマンド

`catalog-src/` から `catalog/` の各ファイルと `manifest.json` を決定的に生成する（`apps/api/`配下で相対path解決するため、`apps/api/`で実行するか`pnpm --filter api run ...`を使う）。

```bash
pnpm --filter api run generate-catalog catalog-src catalog <catalogRevision>
```

- 各 `catalog-src/units/*/{unit.json,skills.json,effects.json}` ・`catalog-src/memories/*/{memory.json,effects.json}`・`catalog-src/encounters/*/encounter.json` を読み込み、ディレクトリ名昇順でユニット/メモリ/固定編成を並べて集約する。
- `encounters.json` は固定編成が0件でも `[]` として出力する。省くと、固定編成を全て消したときに古いファイルが残るためである。
- ユニットディレクトリ名が `unit.json` の `unitDefinitionId` と一致しない場合（メモリ・固定編成も同様）は生成せずエラーにする。
- 出力はリポジトリの Prettier 設定（`.prettierrc`）で整形され、`pnpm run format:check` をそのまま通過する。
- `manifest.json` の各ファイルhashは生成した内容から自動算出される。`catalogRevision` は明示指定必須（暗黙の日付生成はしない）。

同じ入力（`catalog-src/` の内容と `catalogRevision`）から再生成しても出力は毎回バイト単位で同一になる（決定的）。

### 検証コマンド

`catalog/` が `catalog-src/` から生成した内容と一致しているか（drift していないか）を確認する。

```bash
pnpm --filter api run check-catalog-src catalog-src catalog
```

`catalog/manifest.json` に記録済みの `catalogRevision` を使って再生成した結果と、実際の `catalog/*.json` を比較する。`catalog/` を直接手編集した場合や、`catalog-src/` を編集した後に生成コマンドを実行し忘れた場合に差分ファイル名を報告して失敗する。CIやコミット前チェックに組み込む想定。

生成後は必ず `pnpm --filter api run validate-catalog catalog` で Shape/Resolve/Semantic 検証も行う。

### #47（残Unit/Memory追加）での編集手順

1. `catalog-src/units/<新しいunitDefinitionId>/`（または `catalog-src/memories/<新しいmemoryDefinitionId>/`）を追加し、`raw/units/` や `raw/memories/` から変換した内容を書く。
2. `pnpm --filter api run generate-catalog catalog-src catalog <新しいcatalogRevision>` で `catalog/` を再生成する。
3. `pnpm --filter api run validate-catalog catalog` と `pnpm --filter api run check-catalog-src catalog-src catalog` が成功することを確認する。
4. 追加・変更したユニット/メモリ単位でレビューを依頼する（`catalog-src/` 側の差分がレビュー対象になる）。

変換済み件数の機械的な正本は `apps/api/src/infrastructure/catalog/source/catalog-src-inventory.test.ts`（IT-CAT-INV-001〜003）である。Unit/Memory を追加・削除する PR は、同じ PR で同テストの期待件数を更新する。

---

## ID体系

| 種別           | プレフィックス | 例               |
| -------------- | -------------- | ---------------- |
| Unit           | `UNIT_`        | `UNIT_001`       |
| Skill          | `SKL_`         | `SKL_001_AS1`    |
| EffectAction   | `ACT_`         | `ACT_001_DAMAGE` |
| Memory         | `MEM_`         | `MEM_001`        |
| Target binding | `TGT_`         | `TGT_PRIMARY`    |
| Marker         | `MARKER_`      | `MARKER_CURSE`   |
| EffectKindKey  | `KIND_`        | `KIND_ATK_UP`    |
| Encounter      | `ENC_`         | `ENC_001`        |

ID は ASCII 英数字、ハイフン、アンダースコアのみ許可する。Catalog 全体で同種 ID は一意でなければならない。

`EffectKindKey`（`EffectActionDefinition.kindKey`）だけは一意性の要件が逆で、**複数の定義が同じ値を共有することが目的**である（同種グループ、Issue #519）。詳細は「[kindKey（同種グループの鍵）](#kindkey同種グループの鍵r-sta-03--r-eff-05issue-519)」を参照。

---

## UnitDefinition

### YAML 全体像

```yaml
unitDefinitionId: UNIT_001
category: PLAYABLE # 任意。省略時 PLAYABLE。EXERCISE_ENEMY は戦術演習専用（R-TEX-11）
# exerciseActive: true — EXERCISE_ENEMY のときのみ許可かつ必須（開催中フラグ、表示専用）
attribute: COMICAL
unitType: AGILE
role: CONTROL
positionAptitudes:
  - FRONT
  - BACK
baseStats:
  maximumHp: 28375
  attack: 23221
  defense: 11781
  criticalRate: 0.25
  criticalDamageBonus: 0.5
  affinityBonus: 0.25
  actionSpeed: 780
  maximumAp: 4
  maximumPp: 4
levelGrowth:
  hp: 255
  attack: 209
  defense: 106
  actionSpeed: 2
rankGrowth:
  hp: 1419
  attack: 1161
  defense: 589
  criticalRate: 0.01
extraGaugeMaximum: 7
activeSkillDefinitionIds:
  - SKL_001_AS1
  - SKL_001_AS2
passiveSkillDefinitionIds:
  - SKL_001_PS1
  - SKL_001_PS2
extraSkillDefinitionId: SKL_001_EX
metadata:
  displayName: "【純真無垢なるジーニアス】リディア・エルドリッジ"
  characterName: "リディア・エルドリッジ"
  characterId: CHAR_LYDIA_ELDRIDGE
  affiliations: []
  tags: []
```

### フィールド詳細

| フィールド                      | 型       | 必須 | 制約                                                                                                       |
| ------------------------------- | -------- | ---- | ---------------------------------------------------------------------------------------------------------- |
| `unitDefinitionId`              | string   | ✓    | 一意                                                                                                       |
| `category`                      | enum     |      | `PLAYABLE` / `EXERCISE_ENEMY` / `COMBINED_EXERCISE_ENEMY`。省略時 `PLAYABLE`（R-TEX-11 #1、R-CEX-01 #5）   |
| `exerciseActive`                | boolean  |      | `EXERCISE_ENEMY` のときのみ許可かつ必須。表示専用の開催中フラグ（R-TEX-11 #4）                             |
| `attribute`                     | enum     | ✓    | `AGGRESSIVE` / `SHY` / `CUTE` / `SMART` / `COMICAL` / `CLEVER`                                             |
| `subAttribute`                  | enum     |      | サブ属性付きユニットのみ。`attribute` と同じ6値、`attribute` と異なる値（R-ATR-03）                        |
| `unitType`                      | enum     | ✓    | `PHYSICAL` / `ENERGY` / `AGILE`                                                                            |
| `role`                          | enum     | ✓    | `PHYSICAL_ATTACKER` / `EN_ATTACKER` / `TANK` / `SUPPORT` / `CONTROL`                                       |
| `positionAptitudes`             | enum[]   | ✓    | `FRONT` / `BACK` の1件以上                                                                                 |
| `baseStats`                     | object   | ✓    | 下表                                                                                                       |
| `baseStats.maximumHp`           | integer  | ✓    | >= 1                                                                                                       |
| `baseStats.attack`              | integer  | ✓    | >= 0                                                                                                       |
| `baseStats.defense`             | integer  | ✓    | >= 0                                                                                                       |
| `baseStats.criticalRate`        | number   | ✓    | raw の%を割合へ変換                                                                                        |
| `baseStats.criticalDamageBonus` | number   | ✓    | Catalog作成時は既定値 `0.5`。Unitごとに上書き可                                                            |
| `baseStats.affinityBonus`       | number   | ✓    | Catalog作成時は既定値 `0.25`。Unitごとに上書き可                                                           |
| `baseStats.subAffinityBonus`    | number   | ✓    | Catalog作成時は既定値 `0.15`。Unitごとに上書き可（R-ATR-03、`subAttribute` 未設定なら無効）                |
| `baseStats.actionSpeed`         | integer  | ✓    | >= 0                                                                                                       |
| `baseStats.maximumAp`           | integer  | ✓    | >= 1                                                                                                       |
| `baseStats.maximumPp`           | integer  | ✓    | >= 1                                                                                                       |
| `levelGrowth`                   | object   |      | 任意。レベル1あたりの成長値（R-ENH-05）。下4行はobject内で必須                                             |
| `levelGrowth.hp`                | integer  | ✓    | >= 0                                                                                                       |
| `levelGrowth.attack`            | integer  | ✓    | >= 0                                                                                                       |
| `levelGrowth.defense`           | integer  | ✓    | >= 0                                                                                                       |
| `levelGrowth.actionSpeed`       | integer  | ✓    | >= 0                                                                                                       |
| `rankGrowth`                    | object   |      | 任意。ユニットランク1段あたりの上昇量（R-ENH-07）。下4行はobject内で必須                                   |
| `rankGrowth.hp`                 | integer  | ✓    | >= 0                                                                                                       |
| `rankGrowth.attack`             | integer  | ✓    | >= 0                                                                                                       |
| `rankGrowth.defense`            | integer  | ✓    | >= 0                                                                                                       |
| `rankGrowth.criticalRate`       | number   | ✓    | >= 0。内部表現の小数（`baseStats.criticalRate` と同じ単位）                                                |
| `extraGaugeMaximum`             | integer  | ✓    | >= 1。Catalog作成時はEXスキル `cost.amount` と同値で生成。`COMBINED_EXERCISE_ENEMY` だけ省略できる（下記） |
| `activeSkillDefinitionIds`      | string[] | ✓    | AS選択優先順                                                                                               |
| `passiveSkillDefinitionIds`     | string[] | ✓    | 0件可。PSタイブレーカー順                                                                                  |
| `extraSkillDefinitionId`        | string   | ✓    | EXスキル1件。`COMBINED_EXERCISE_ENEMY` だけ省略できる（下記）                                              |
| `metadata`                      | object   | ✓    | 表示、所属、タグ                                                                                           |

### EXスキルを持たないユニット

`COMBINED_EXERCISE_ENEMY` のユニットは、`extraSkillDefinitionId` と `extraGaugeMaximum` をそろって省略できる。取り巻きの敵にEXスキルを持たないものがいるためである。片方だけの省略と、他のカテゴリでの省略は拒否する。省略したユニットのEXゲージの上限は0とし、満タンとは扱わない（R-CEX-01 #9）。

### v2でUnitに保持する/削除するフィールド

| v1フィールド                    | v2の扱い                                                                                                   |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `baseStats.affinityBonus`       | Unitフィールドとして保持。Catalog作成時は既定値 `0.25` で生成し、Unitごとに上書き可能                      |
| `baseStats.criticalDamageBonus` | Unitフィールドとして保持。Catalog作成時は既定値 `0.5` で生成し、Unitごとに上書き可能                       |
| `extraGaugeMaximum`             | Unitフィールドとして保持。Catalog作成時はEXスキル `cost.amount` と同値で生成し、参照整合性で一致を検証する |
| `metadata.sourceReference`      | production Catalog から削除。authoring metadata として保持                                                 |

### metadata

| フィールド      | 型       | 必須 | 制約                                                    |
| --------------- | -------- | ---- | ------------------------------------------------------- |
| `displayName`   | string   | ✓    | raw の名前                                              |
| `characterName` | string   | ✓    | 衣装名を除いたキャラクター名                            |
| `characterId`   | string   | ✓    | 正規化ID                                                |
| `affiliations`  | string[] | ✓    | 所属ID。空配列可                                        |
| `tags`          | string[] | ✓    | 任意タグ。空配列可                                      |
| `acquisition`   | object   | △    | 実装日と入手区分。`PLAYABLE` では付ける。敵では拒否する |

`affiliations` は Memory の所属フィルタで使用する。所属不明の場合は空配列にし、所属フィルタを必要とする Memory の Catalog 化時に補完する。`affiliationId`（`AFF_*`、大文字スネーク）は `catalog-src/units/<id>/unit.json` の `metadata.affiliations` が正本である。新規採番は Memory 原文の所属句を根拠に行い、表示名の字面一致だけでは補完しない。

### acquisition（実装日と入手区分）

ユニットとメモリーが、いつ、どう手に入るようになったかを表す。戦闘の計算には使わない。所持状況を組み立てる側（分析ラボ）が Catalog 一覧API から読む。

| フィールド          | 対象     | 値                                                                         |
| ------------------- | -------- | -------------------------------------------------------------------------- |
| `releasedOn`        | 両方     | 実装日（`YYYY-MM-DD`、実在する日付）。復刻があっても最初の日付             |
| `kind`              | 両方     | `STANDARD`（恒常）・`LIMITED`（限定）・`DISTRIBUTED`（配布。ユニットだけ） |
| `paid`              | メモリー | お金を払わないと手に入らないなら `true`                                    |
| `requiredAffection` | メモリー | 任意。手に入れるのに要る親愛度                                             |

`requiredAffection` は `unitDefinitionId` か `affiliationId` のどちらか一方と、`level` を持つ。`affiliationId` のときの `level` はチーム全員の合計とする。相手は `PLAYABLE` のユニットの中に居なければならない（`DANGLING_REFERENCE`）。

情報源は攻略Wikiの「キャラクター一覧」「メモリー一覧」とし、入手手段を次のように読み替える。

| 一覧の入手手段                                   | `kind`        | `paid`  |
| ------------------------------------------------ | ------------- | ------- |
| ガチャ、事前登録ガチャ                           | `STANDARD`    | —       |
| 期間限定ガチャ                                   | `LIMITED`     | —       |
| 記念ログインボーナスのユニット                   | `DISTRIBUTED` | —       |
| 期間限定販売（有償ジェム）                       | `LIMITED`     | `true`  |
| 商品の特典シリアルコード                         | `LIMITED`     | `true`  |
| ログインボーナス、期間限定のミッションのメモリー | `LIMITED`     | `false` |
| 親愛度（ユニット、チームの合計）                 | `STANDARD`    | `false` |

定義の必須項目にはしない。テスト用の定義と敵が持たないためで、`catalog-src` の付け忘れは `IT-CAT-INV-006` が検出する。

### levelGrowthとrankGrowthの求め方

どちらもSSR・レベル1の能力値から計算し、`catalog-src/units/<id>/unit.json` へ明示的に保持する。生成スクリプトでは注入しない。式はR-ENH-05 #6〜#8とR-ENH-07 #6〜#7を正本とする。

レベル1の能力値は、`apps/api/src/testing/production-unit/stat-growth-ledger.ts` の台帳へ書く。ユニットを追加するときは台帳へも追加する。`IT-CAT-PROD-018`〜`021` が台帳とCatalogを突き合わせ、次の誤りを検出する。

- 上昇量の計算違い
- `baseStats` の転記ミス。基本値はレベル1の値の24倍（レベル分が20倍、ランク分が4倍）に全ユニット共通の加算（HP 約3137、攻撃力 約2373、防御力 約1301）を足した値になり、ずれは前後13に収まる

レベル1の能力値はWikiの個別ページから取る。一覧表（「ステータス」ページ）は、初期の物理タイプの一部でHPが14、攻撃力が20だけ高い。

`levelGrowth` を持たないユニットへの現在レベル200以外の指定と、`rankGrowth` を持たないユニットへの `rank ≠ 5` の指定は、アプリケーション検証で拒否される（R-ENH-05 #5、R-ENH-07 #5）。プレイアブルユニットは全件が両方を持つ。戦術演習の敵は強化の対象外なので、どちらも持たない。

### 成長値・ランク上昇量の未確認の値

次の値は式や関係から決めきれていない。実機で確かめたら更新する。

| ユニット                   | 値                 | 状況                                                                                                |
| -------------------------- | ------------------ | --------------------------------------------------------------------------------------------------- |
| `UNIT_TARISA_TROUBLEMAKER` | 攻撃力の成長値 171 | 基本値がレベル1の値から求めた範囲より約280高く、理由が分かっていない。基本値から逆算すると177になる |
| `UNIT_FEE_ORGANIZER`       | 攻撃力の成長値 182 | レベル1の値749が段の境目（749.01）にあり、188の可能性がある                                         |

---

## SkillDefinition

### YAML 全体像

```yaml
skillDefinitionId: SKL_001_AS1
skillType: AS
cost:
  resource: AP
  amount: 1
activationCondition:
  kind: TRUE
triggers: []
resolution:
  kind: IMMEDIATE
  targetBindings:
    - targetBindingId: TGT_PRIMARY
      selector:
        kind: SELECT
        side: ENEMY
        count: 1
        order:
          - NEAREST
          - FRONT_ROW
          - LEFT_TO_RIGHT
  steps:
    - kind: ACTION
      target:
        kind: BINDING
        targetBindingId: TGT_PRIMARY
      actions:
        - effectActionDefinitionId: ACT_DAMAGE_PHYSICAL_7020
cooldown:
  unit: ACTION
  count: 1
traits:
  priorityAttack: false
  simultaneousActivationLimited: false
  exclusiveActivationGroupId: null
  accuracy:
    guaranteedHit: false
  piercing:
    defenseIgnoreRate: 0
    shieldIgnoreRate: 0
    damageReductionIgnoreRate: 0
metadata:
  displayName: "ジャマしちゃ、めっ……だよ？"
  tags: []
```

### フィールド詳細

| フィールド            | 型                        | 必須 | 制約                            |
| --------------------- | ------------------------- | ---- | ------------------------------- |
| `skillDefinitionId`   | string                    | ✓    | 一意                            |
| `skillType`           | enum                      | ✓    | `AS` / `PS` / `EX`              |
| `cost`                | object                    | ✓    | AS=`AP`, PS=`PP`, EX=`EX_GAUGE` |
| `activationCondition` | ConditionDefinition       | ✓    | Skill使用可否。通常は `TRUE`    |
| `triggers`            | TriggerDefinition[]       | ✓    | PSは1件以上。AS/EXは空配列      |
| `resolution`          | SkillResolutionDefinition | ✓    | 下記                            |
| `cooldown`            | object                    | ✓    | `unit`, `count`                 |
| `traits`              | object                    | ✓    | 先制、同時発動制限、命中、貫通  |
| `metadata`            | object                    | ✓    | `displayName`, `tags`           |

### traits

| フィールド                           | 型          | 必須 | 制約                                                                                                   |
| ------------------------------------ | ----------- | ---- | ------------------------------------------------------------------------------------------------------ |
| `priorityAttack`                     | boolean     | ✓    | 先制攻撃なら true                                                                                      |
| `simultaneousActivationLimited`      | boolean     | ✓    | 同じ発動機会（攻撃前観測は1回のスキル使用の全対象）で候補になった同時発動制限PSのうち1件だけを発動する |
| `exclusiveActivationGroupId`         | string/null | ✓    | 同タイミング排他グループ。null なら排他グループなし                                                    |
| `accuracy.guaranteedHit`             | boolean     | ✓    | 必中なら true                                                                                          |
| `piercing.defenseIgnoreRate`         | number      | ✓    | 防御力無視率。0〜1                                                                                     |
| `piercing.shieldIgnoreRate`          | number      | ✓    | シールド無視率。0〜1。各吸収体の機能しない割合（R-DMG-03）                                             |
| `piercing.damageReductionIgnoreRate` | number      | ✓    | ダメージ軽減無視率。0〜1                                                                               |
| `firstTriggerOnly`                   | boolean     | —    | PSのみ。同じ解決スコープで最初に一致した契機だけを発動判定にかける                                     |

`firstTriggerOnly: true`（`R-PS-07`、Issue #831）のPSは、同じ解決スコープでtriggerが最初に一致した契機だけを発動判定にかける。`activationCondition`は候補化の時点では評価せず、発動直前確認（`R-PS-04`）で評価する。検出時は仮保持し、発動機会の集約時に初回一致を確定する。直前確認で不成立でも初回は使い切り、同じスコープの後続の契機では発動しない。「最初に命中させた敵が元攻撃で倒れていれば、後続の命中対象へ振り替えず発動しない」を表す（`SKL_OLGA_NADYA_BOND_PS1`）。AS/EXへの宣言はCatalogロード時点で拒否する。

`exclusiveActivationGroupId` が同一の PS が同じ event / root action で同時に候補になった場合、同一グループ内で発動できるのは1件だけとする。選択順は `R-PS-02` と `R-PS-03` に従い、選ばれなかった候補は同じ event では再候補化しない。

### cost

| フィールド | 型      | 制約                                                                                                                                                        |
| ---------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `resource` | enum    | `AP` / `PP` / `EX_GAUGE`                                                                                                                                    |
| `amount`   | integer | >= 1（コスト0のAS・PS・EXは存在しない）。EXの場合、Unit の `extraGaugeMaximum` と一致しなければならない（`extraGaugeMaximum` 自体も >= 1 のため矛盾しない） |

### traits.piercing

```yaml
piercing:
  defenseIgnoreRate: 0.5
  shieldIgnoreRate: 0.5
  damageReductionIgnoreRate: 0
```

| フィールド                  | 型     | 制約 |
| --------------------------- | ------ | ---- |
| `defenseIgnoreRate`         | number | 0〜1 |
| `shieldIgnoreRate`          | number | 0〜1 |
| `damageReductionIgnoreRate` | number | 0〜1 |

v1 の `defensePiercing: true` は v2 では `defenseIgnoreRate: 0`, `shieldIgnoreRate: 1`, `damageReductionIgnoreRate: 1` など、確定ルールに応じた明示値へ移行する。raw の「防御力とシールドを50%無視」は `defenseIgnoreRate: 0.5`, `shieldIgnoreRate: 0.5` とする。

---

## SkillResolutionDefinition

### YAML 全体像

```yaml
resolution:
  kind: IMMEDIATE
  targetBindings:
    - targetBindingId: TGT_MAIN
      selector:
        kind: SELECT
        side: ENEMY
        count: 1
        order:
          - LOWEST_HP_RATIO
          - FRONT_ROW
          - LEFT_TO_RIGHT
  steps:
    - kind: ACTION
      target:
        kind: BINDING
        targetBindingId: TGT_MAIN
      actions:
        - effectActionDefinitionId: ACT_DAMAGE_EN_18020
    - kind: BRANCH
      condition:
        kind: TARGET_STATE
        target:
          kind: BINDING
          targetBindingId: TGT_MAIN
        field: IS_ALIVE
        op: EQ
        value: true
      thenSteps:
        - kind: ACTION
          target:
            kind: BINDING
            targetBindingId: TGT_MAIN
          actions:
            - effectActionDefinitionId: ACT_DAMAGE_EN_4740
      elseSteps: []
```

### フィールド詳細

| フィールド       | 型                        | 必須 | 制約                                                             |
| ---------------- | ------------------------- | ---- | ---------------------------------------------------------------- |
| `kind`           | enum                      | ✓    | `IMMEDIATE` / `CHARGE`                                           |
| `targetBindings` | TargetBindingDefinition[] | ✓    | 0件可。定義順で束縛する                                          |
| `steps`          | EffectStepDefinition[]    | ✓    | `kind: IMMEDIATE` では1件以上。`kind: CHARGE` では必ず空（下記） |
| `attacks`        | AttackDefinition[]        | —    | [攻撃定義](#effectsequenceの攻撃定義)。`DAMAGE` の所属先         |
| `chargeRelease`  | object                    | —    | `kind: CHARGE` の場合必須                                        |

### CHARGE

```yaml
resolution:
  kind: CHARGE
  # 開始側は必ず空。`targetBindings` は activationCondition のスコープとしてだけ意味を持つ
  targetBindings: []
  steps: []
  chargeRelease:
    targetBindings:
      - targetBindingId: TGT_ALL_ENEMIES
        selector:
          kind: SELECT
          side: ENEMY
          count: ALL
          order:
            - DEFAULT
    steps:
      - kind: ACTION
        target:
          kind: BINDING
          targetBindingId: TGT_ALL_ENEMIES
        actions:
          - effectActionDefinitionId: ACT_DAMAGE_EN_21200
```

`kind: CHARGE` の開始側 EffectSequence（トップレベルの `steps` / `counterUpdates`）は**必ず空**とする。`06_戦闘状態遷移.md`「チャージ開始」#1〜6 と `R-SKL-05` はコスト消費・クールタイム設定・チャージ状態化・`ChargeStarted` 発行・PS解決・行動完了だけを規定し、効果解決の手順を持たない。`resolveChargeStart` も開始側のstepを一つも解決しないため、ここにEffectActionを宣言すると、対応するDomain Event・StateDeltaごと実行時に黙って欠落する。DTOのJSON Schema（`catalog-schema.ts` の `kind` 条件付き `maxItems: 0`）とDomainのfactory（`createResolution`）の両方がロード時点で拒否する（`M7-016`／Issue #270。`counterUpdates` も同じ理由で拒否する）。開始側の `targetBindings` だけは、AS/EX の `activationCondition` が開始側bindingへスコープされるため引き続き意味を持つ。チャージ効果は `chargeRelease` にだけ宣言する。

`CHARGE` 中の「回避と自身のパッシブスキルが使用できない」は、チャージ状態の共通ルール（`R-HIT-02`・`R-HIT-04`・`R-PS-04`）として、チャージ中の所有者に対して常に適用する。制限自体はチャージ状態の有無だけで決まる。

---

### ignoresAttraction（誘引に引き付けられない宣言）

`resolution.ignoresAttraction: true` は、そのスキルの対象を誘引（`R-TGT-14`）が変えられないことを表す。省略時は引き付けられる。`false` は書けない。次のスキルに宣言する。

- 主な対象が使用者の味方で、相手への効果が付随するスキル（例: 味方を回復し、さらに敵全体へデバフ）
- 味方をかばう・引き寄せるスキル

自陣営を先に対象にして相手陣営にも効果が及ぶスキルを追加するときは、主な対象がどちらかを原文で判断する。敵が主な対象なら、`production-catalog/attraction.test.ts` の例外の一覧へ理由とともに加える（IT-CAT-ATTRACT-012が、どちらの指定も無いスキルを検出する）。

### EffectSequenceの攻撃定義

- 単体・複数体指定・範囲の種別と起点を定義し、スキル定義内で一意の `attackKey` で各DAMAGE参照と結ぶ。実人数から推定しない。通常は1参照1攻撃。同じ攻撃にまとめた参照は種別・起点を共有する。
- 起点は単体の `BINDING`、選択順先頭の `FIRST_OF_BINDING`、または契機が指す1体。範囲は起点の条件・優先順と全体の順が一致するときだけ全体の先頭を使える。それ以外は起点用の単体選択を定義する。適用順に並べ替える前に保存する。
- 読込時に参照先、重複、分岐、繰り返しを解析する。同一攻撃の参照が `REPEAT` の境界をまたぐ定義は拒否する。実行ごとの `attackId` は別に採番し、並行して進む攻撃ごとに完了を判定する。
- 同じ攻撃の分割効果でのみ `blindnessGroupKey` を指定する。省略同士は共有しない。共有定義を `skillDefinitionId`・`attackKey`・`blindnessGroupKey` で特定し、判定結果は実行をまたいで使わない。カリナEXで共有するかは実機確認待ち。

```yaml
targetBindings:
  - targetBindingId: TGT_BASE
    selector: { kind: SELECT, side: ENEMY, count: 1, order: [DEFAULT] }
  - targetBindingId: TGT_ROW
    selector:
      kind: BINDING_DERIVED
      side: ENEMY
      base: { kind: BINDING, targetBindingId: TGT_BASE }
      area: { kind: SAME_ROW_AS_BASE, includeBase: true }
attacks:
  - attackKey: MAIN
    attackType: RANGE
    origin: { kind: BINDING, targetBindingId: TGT_BASE }
steps:
  - kind: ACTION
    target: { kind: BINDING, targetBindingId: TGT_ROW }
    actions:
      - effectActionDefinitionId: ACT_EXAMPLE_DAMAGE
        attackKey: MAIN
```

| フィールド                    | 型     | 必須     | 制約                                                                                                                                         |
| ----------------------------- | ------ | -------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `attacks[].attackKey`         | string | ✓        | 大文字で始まる大文字・数字・`_`。同じ EffectSequence 内で一意                                                                                |
| `attacks[].attackType`        | enum   | ✓        | `SINGLE` / `MULTIPLE`（人数を指定した複数体） / `RANGE`                                                                                      |
| `attacks[].origin.kind`       | enum   | ✓        | `BINDING` / `FIRST_OF_BINDING` / `TRIGGER_SOURCE` / `TRIGGER_TARGET_SINGLE` / `TRIGGER_PRIMARY_TARGET`                                       |
| `origin.targetBindingId`      | string | 条件付き | `BINDING`・`FIRST_OF_BINDING` では必須、それ以外では指定不可                                                                                 |
| `actions[].attackKey`         | string | —        | `attacks` に宣言したキー。敵味方への `DAMAGE` では必須。それ以外の参照には付けられない                                                       |
| `actions[].blindnessGroupKey` | string | —        | 暗闇判定を共有する参照にだけ付ける。`attackKey` が必須で、同じ攻撃の2つ以上の参照が同じキーを持たなければ拒否する。字種は `attackKey` と同じ |

- 契機が指す1体を起点にする3種類は、反撃・追撃の対象を束縛へ置き換えると、契機の対象順・戦闘不能の扱い・解決時点が変わる場合に使う。複数体になり得る `TRIGGER_TARGET` は起点にできない。
- 1つの「攻撃する」で述べられ、起点を共有する参照だけを同じ攻撃にまとめる。「さらに隣接する敵に攻撃する」のように別に述べられた攻撃は、対象が起点の周囲でも独立した攻撃とする。同時に成立しない分岐は、種別と起点が同じなら1つの攻撃を共有し、違えば攻撃を分ける。
- 独立した周囲への攻撃で、人数の指定があれば `MULTIPLE`、無ければ `RANGE` とし、どちらも `FIRST_OF_BINDING` を使う。
- `CHARGE` の開始側には宣言できない。Memory はDAMAGEを使えないため宣言できない。

キーの重複・未定義参照、種別・起点の欠落、未宣言の束縛は定義の読み取り時に拒否する。残りはカタログ全体の検証で、攻撃定義と参照の位置を添えて報告する。

| 違反                                   | 拒否する指定                                                                                        |
| -------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `DAMAGE_WITHOUT_ATTACK_KEY`            | `attackKey` を持たない敵味方への `DAMAGE`                                                           |
| `ATTACK_KEY_ON_NON_ATTACK`             | `DAMAGE` 以外、または対象が `SELF` の `DAMAGE`（HPコスト）への `attackKey`                          |
| `UNUSED_ATTACK_DEFINITION`             | どの参照も属さない攻撃定義                                                                          |
| `ATTACK_CROSSES_REPEAT_BOUNDARY`       | 同じ攻撃の参照を囲む `REPEAT` の並びの不一致                                                        |
| `ATTACK_ORIGIN_NOT_SINGLE`             | 1体に定まらない束縛を指す `origin.kind: BINDING`                                                    |
| `ATTACK_TARGET_MISMATCH`               | 種別・起点と参照の対象の矛盾（単体と宣言した範囲、別の1体を基準にした範囲、横一列の先頭の起点など） |
| `ATTACK_ORIGIN_NOT_ATTACKED`           | 起点を攻撃せずに他の対象だけを攻撃し得る定義                                                        |
| `SELF_MARKER_HITS_ON_MULTIPLE_TARGETS` | `attackType: SINGLE` の攻撃に属さない参照から、`selfMarkerHits` を持つ `DAMAGE` を使う指定          |

`ATTACK_ORIGIN_NOT_ATTACKED` は、攻撃が実行されるすべての経路で起点も攻撃されることを求める。攻撃が一度も実行されない経路は問わない。

- 経路は `BRANCH`・`RANDOM_BRANCH` の腕と `stepCondition` の成否ごとに調べる。`TRUE` とその組み合わせだけで結果が決まる条件、重み0・確率0・確率1の抽選で、実行されないと決まる経路は除く。条件どうしの相関は見ず、独立に変わるものとして扱う。
- `targetCondition`・`hitCondition` を持つ参照は起点だけを外し得るため、範囲を選んでいても起点への攻撃とは数えない。
- 範囲の選択が起点を含むのは、人数の上限が無く、基準を含み（`includeBase`）、陣営が起点と一致し、`filters` と戦闘不能者の扱いで起点を外さない場合に限る。`filters` は起点の選択にも同じ条件があり、両方を解決開始時に選ぶときだけ認める。契機の1体の陣営は、全 `triggers` の `sourceSelector`・`targetSelector` から決まるときだけ分かるとみなす。
- `fallback` があれば、連鎖のすべての選択が上の条件を満たす必要がある。
- 起点が選択から適用までに戦闘不能になる場合は盤面で決まるため、読込時には検査しない。

関連する決定と検証条件は[決定一覧 §2](戦闘イベント決定一覧.md#topic-2)を参照。

## TargetBindingDefinition / TargetSelectorDefinition

### TargetBindingDefinition

```yaml
targetBindingId: TGT_PRIMARY
selector:
  kind: SELECT
  side: ENEMY
  count: 1
  filters: []
  order:
    - NEAREST
    - FRONT_ROW
    - LEFT_TO_RIGHT
  fallback: null
```

| フィールド        | 型                       | 必須 | 制約                                                                    |
| ----------------- | ------------------------ | ---- | ----------------------------------------------------------------------- |
| `targetBindingId` | string                   | ✓    | Skill / Memory の sequence 内で一意                                     |
| `selector`        | TargetSelectorDefinition | ✓    | 下記                                                                    |
| `optional`        | boolean                  | —    | 省略時 `false`。`true` なら0件でもAS/EXを発動不能にしない（`R-TGT-10`） |
| `evaluation`      | enum                     | —    | 省略時は解決開始時に一括評価。`ON_FIRST_REFERENCE`（`R-SKL-01` #1）     |

`optional` はAS/EXの発動可否判定（`R-ACT-02`）にだけ効く。隣接splashのような「いれば巻き込む」補助対象へ付ける。`R-TGT-05`「目の前」のように候補なしが発動不能を意味する binding には付けない。

`evaluation: ON_FIRST_REFERENCE` の binding は、解決開始時には評価せず、それを `target` に持つ最初のトップレベル `ACTION` step を解決する直前の盤面で一度だけ評価し、以後は固定する（`R-SKL-01` #1）。「味方全体を回復した後、最もHP割合の低い味方へ追加回復」（`SKL_FLUTE_INFLUENCER_EX`、SR-117）のように、先行stepの結果を見て選び直す対象に使う。selector は `SELECT` に限る。`EffectSequence` の内側では、トップレベル `ACTION` step の `target` 以外（step・対象の条件、分岐の内側、他の binding の `base`）からは参照できない。一方、AS／EXの `activationCondition` からは参照できる。発動条件の評価（行動選択時と、実行前の再確認）では、その時点の盤面で乱数・Stealthを消費せずに仮解決する（`R-ACT-02`）。この仮解決の結果は効果処理での確定に持ち越さない。解決開始時の `TargetsSelected` には載せず、初回参照の直前に確定した時点で別の `TargetsSelected` として1回だけ記録する（`R-ATM-02` #1）。参照されなければ記録しない。先行stepの結果を待たない選択には付けない（通常の binding も、AS/EXではスキル使用前のPSの後に評価される — `R-ATM-02` #1）。

### TargetSelectorDefinition

| フィールド        | 型                       | 必須     | 制約                                                                                         |
| ----------------- | ------------------------ | -------- | -------------------------------------------------------------------------------------------- |
| `kind`            | enum                     | ✓        | `SELECT` / `SELF` / `TRIGGER_SOURCE` / `TRIGGER_TARGET` / `TRIGGER_UNIT` / `BINDING_DERIVED` |
| `side`            | enum                     | 条件付き | `ALLY` / `ENEMY` / `ALL`                                                                     |
| `count`           | integer / `ALL`          | 条件付き | `SELECT` の場合必須。`BINDING_DERIVED` は任意（省略時は範囲内の全員）                        |
| `filters`         | TargetFilterDefinition[] | —        | 省略時空配列                                                                                 |
| `order`           | TargetOrderEntry[]       | —        | 省略時 `DEFAULT`。文字列（`TargetOrderKey`）とオブジェクト形式が混在できる                   |
| `area`            | AreaDefinition           | —        | 範囲指定                                                                                     |
| `base`            | TargetReference          | 条件付き | `BINDING_DERIVED` の場合必須                                                                 |
| `fallback`        | TargetSelectorDefinition | —        | 候補0件時に評価                                                                              |
| `includeDefeated` | boolean                  | —        | 省略時 false                                                                                 |
| `sideWeights`     | object                   | —        | 陣営を選ぶ重み `{ ally, enemy }`（`R-TGT-12`、後述）                                         |

### order 候補

`order`の各要素は、パラメータを持たない文字列（`TargetOrderKey`）か、`markerId`/`unitType`などパラメータを持つオブジェクト形式（`TargetOrderEntry`のうち`MARKER_COUNT`/`UNIT_TYPE_PRIORITY`/`ROLE_PRIORITY`）のいずれかで、同じ配列内に混在できる（例: `["FRONT_ROW", "NEAREST", "LEFT_TO_RIGHT"]`、`[{ kind: MARKER_COUNT, markerId: ..., direction: ASC }, "SELF_LOWEST_PRIORITY"]`）。

| 値                                | 意味                                                 |
| --------------------------------- | ---------------------------------------------------- |
| `DEFAULT`                         | 距離昇順、前列、左列                                 |
| `NEAREST`                         | 距離昇順                                             |
| `FARTHEST`                        | 距離降順                                             |
| `LOWEST_HP_RATIO`                 | HP割合が低い順                                       |
| `HIGHEST_HP_RATIO`                | HP割合が高い順                                       |
| `HIGHEST_ATTACK`                  | 攻撃力が高い順                                       |
| `LOWEST_ATTACK`                   | 攻撃力が低い順                                       |
| `HIGHEST_DEFENSE`                 | 防御力が高い順（Issue #649）                         |
| `LOWEST_DEFENSE`                  | 防御力が低い順（Issue #649）                         |
| `HIGHEST_CRITICAL_RATE`           | 会心率（戦闘中補正込み）が高い順（Issue #755）       |
| `LOWEST_MAX_HP`                   | 最大HPが低い順                                       |
| `HIGHEST_MAX_HP`                  | 最大HPが高い順                                       |
| `LOWEST_CURRENT_HP`               | 現在HP（絶対値）が低い順（Issue #674）               |
| `HIGHEST_CURRENT_HP`              | 現在HP（絶対値）が高い順（Issue #682）               |
| `HIGHEST_CUMULATIVE_DAMAGE_DEALT` | 戦闘開始からの累計与ダメージが多い順（Issue #700）   |
| `HIGHEST_EX_GAUGE_RATIO`          | EXゲージ充填率が高い順                               |
| `FASTEST`                         | 行動速度が高い順                                     |
| `SLOWEST`                         | 行動速度が低い順（Issue #820）                       |
| `FRONT_ROW`                       | 前列優先                                             |
| `BACK_ROW`                        | 後列優先                                             |
| `LEFT_TO_RIGHT`                   | 絶対左から右                                         |
| `SELF_LOWEST_PRIORITY`            | 自身を末尾へ回す（hard excludeではなく自身以外優先） |
| `ADJACENT_DIRECTION`              | 基準対象から上→左→右→下の順（Issue #831、後述）      |
| `RANDOM`                          | 候補から一様に抽選（`R-TGT-11`、Issue #903、後述）   |
| `TRIGGER_TARGET_FIRST`            | 契機の対象を先頭に置く（`R-TGT-13`、後述）           |

| kind（オブジェクト形式） | 追加フィールド                                           | 意味                                                               |
| ------------------------ | -------------------------------------------------------- | ------------------------------------------------------------------ |
| `MARKER_COUNT`           | `markerId`または`markerIds`, `direction`（`ASC`/`DESC`） | 指定Marker所持数の昇順/降順（`markerIds`は合計）                   |
| `UNIT_TYPE_PRIORITY`     | `unitType`                                               | 指定unitTypeの対象を優先                                           |
| `ROLE_PRIORITY`          | `role`                                                   | 指定Roleの対象を優先（複合戦術演習の敵の「ENアタッカー優先」など） |

`LOWEST_HP_RATIO`/`HIGHEST_HP_RATIO`の「HP割合」は、`HP_RATIO`フィルタ・`TARGET_STATE.field`・DamageModifierの`HP_RATIO_COMPARISON`と同じ基準（R-NUM-02）で、現在HP÷切り捨て後の最大HPとする。分母を切り捨て前の`combatStats.maximumHp`のまま使うと、満タンのHP割合がユニットごとに異なる値になり、同率判定が成立しない（Issue #585）。

`LOWEST_CURRENT_HP`は`LOWEST_HP_RATIO`と異なり、最大HPで正規化しない現在HPの絶対値で比較する。「最もHPが低い敵単体」のように割合ではなく残量そのものを基準にする原文向け（Issue #674）。`HIGHEST_CURRENT_HP`はその降順版で、「最もHPの多い敵」のように現在HPの絶対値が最大の対象を優先する原文向け（Issue #682）。

`ADJACENT_DIRECTION`（`R-TGT-04`）は「対象に隣接する2体」のように隣接から上限数だけ選ぶ原文向けで、`area: ADJACENT_ORTHOGONAL`と組み合わせた`BINDING_DERIVED`でだけ使える（他の`area`・`area`なしはCatalogロード時点で拒否する）。上下左右は陣営の前後ではなく共通座標（`R-POS-01`、俯瞰図）で決め、yの小さい側を上、xの小さい側を左とする。したがって敵盤面では後列が基準の上、味方盤面では前列が基準の上になる。上限は`count: 2`で書く。「対象に隣接する敵」のように全員を指す原文には`count`を付けない。

```yaml
selector:
  kind: BINDING_DERIVED
  side: ENEMY
  base: { kind: BINDING, targetBindingId: TGT_BASE }
  area: { kind: ADJACENT_ORTHOGONAL }
  order: [ADJACENT_DIRECTION]
  count: 2
```

`RANDOM`（`R-TGT-11`）は「ランダムな敵単体に」のように対象そのものを抽選する原文向けで、戦闘の乱数で候補を一様に並べ替えてから`count`件を選ぶ。`order`の唯一の要素として書き、数値の`count`（`SELECT`、または`count`を持つ`BINDING_DERIVED`）と組み合わせる。他のキーとの併用・`count: ALL`・`count`省略の`BINDING_DERIVED`はCatalogロード時点で拒否する。行動選択と発動判定は抽選しないため、AS/EXの`activationCondition`が抽選に依存する束縛（自身・`fallback`の抽選に加え、`BINDING_DERIVED`の`base`・`EXCLUDE_RESOLVED_UNIT`フィルタを通じた推移的な依存を含む）を参照する定義（`ACTIVATION_CONDITION_RANDOM_BINDING`）、AS/EXの必須束縛（`optional`でない）のうち候補が他の抽選する束縛に依存するもの（`RANDOM_DEPENDENT_REQUIRED_BINDING`。`optional: true`にすれば受け付ける）、`SELECTED_TARGET_STATE`のセレクタに`RANDOM`を書く定義も拒否する。「生存している敵が3体未満なら発動しない」のような件数の条件は、抽選しない別の束縛（例: `count: ALL`）を`TARGET_SET_COUNT`で数える。固定の候補（例: 2つのbindingのどちらか）を抽選する原文は、従来どおり`RANDOM_BRANCH`で書く（`Q-CAT-EFF-18`）。

```yaml
targetBindings:
  - targetBindingId: TGT_RANDOM
    selector: { kind: SELECT, side: ENEMY, count: 1, order: [RANDOM] }
```

`sideWeights`（`R-TGT-12`）は、抽選の前に陣営を重みの比で選ぶ。`ally`・`enemy` は使用者から見た陣営で、両方を正の数で書く。`kind: SELECT`・`side: ALL`・`count: 1`・`order: [RANDOM]` の組み合わせでだけ使え、`evaluation: ON_FIRST_REFERENCE` の binding と `fallback` の中では使えず、`fallback` も付けられない（いずれもCatalogロード時点で拒否する）。複数回の抽選は回数ぶんの binding を並べ、攻撃も回ごとに `attacks` へ1件ずつ書く。攻撃の `origin` がこの binding を指すと、敵の引き寄せ・肩代わりの範囲が最初に抽選された敵だけになる（`R-INT-02`）。

```yaml
targetBindings:
  - targetBindingId: TGT_DRAW_1
    selector:
      { kind: SELECT, side: ALL, count: 1, order: [RANDOM], sideWeights: { ally: 20, enemy: 80 } }
```

当たった相手の陣営で効果を分けるときは、`TARGET_STATE` の `SIDE` を `BRANCH` の条件に使う。先の回で倒れた相手に当たった回に、自身への付与などの付随する効果も起こさない場合は、`IS_ALIVE EQ true` を同じ条件へ `AND` で加える（倒れた相手への適用は自動でスキップされるが、別の対象への効果は残るため）。

`TRIGGER_TARGET_FIRST`（`R-TGT-13`）は `order` の先頭に書き、残りの並びを続くキーで決める（例: `[TRIGGER_TARGET_FIRST, DEFAULT]`）。契機イベントの対象を読むため、契機を持つPSとメモリーでだけ使える。先頭以外に書いた定義、`SELECTED_TARGET_STATE` のセレクタに書いた定義、AS/EXで使う定義（`TRIGGER_CONTEXT_UNAVAILABLE`）は拒否する。

`HIGHEST_CUMULATIVE_DAMAGE_DEALT`は「最も累計ダメージの多い味方」のように、戦闘開始からそのユニットが与えたダメージの累計（`BattleUnit.cumulativeDamageDealt`）が最大の対象を優先する（Issue #700）。累計は`DamageApplied`／`ContinuousDamageApplied`の`hitPointDamage + discardedDamage`を付与者へ加算した値で、シールド・サブユニットに吸収された分を含まずオーバーキル分を含む。戦闘結果の`unitSummaries[].damageDealt`と同じ定義であり、表示上の与ダメージと選ばれる対象が食い違わないよう両者を揃える（`IT-AUDIT-DMGDEALT-001`が全production戦闘で一致を検証する）。Memory由来の継続ダメージ（付与者ユニットを持たない、R-MEM-04）はどのユニットにも計上しない。一度も与ダメージが無いユニットは0として並ぶ。「自身以外を優先」と併用する場合は`["SELF_LOWEST_PRIORITY", "HIGHEST_CUMULATIVE_DAMAGE_DEALT"]`の順に書く。

### TargetFilterDefinition

```yaml
filters:
  - kind: POSITION_ROW
    row: FRONT
  - kind: UNIT_TYPE
    unitType: PHYSICAL
```

| kind                    | 追加フィールド                | 意味                                                                                                                                                                                                                                                                        |
| ----------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POSITION_ROW`          | `row`                         | `FRONT` / `BACK`                                                                                                                                                                                                                                                            |
| `POSITION_COLUMN`       | `column`                      | `LEFT` / `CENTER` / `RIGHT`                                                                                                                                                                                                                                                 |
| `POSITION_SLOT`         | `row`, `column`               | 具体位置                                                                                                                                                                                                                                                                    |
| `UNIT_TYPE`             | `unitType`                    | UnitType一致                                                                                                                                                                                                                                                                |
| `ROLE`                  | `role`                        | Role一致                                                                                                                                                                                                                                                                    |
| `ATTRIBUTE`             | `attribute`                   | Attribute一致。対象のメイン属性・サブ属性いずれかへの存在量化（R-ATR-04）                                                                                                                                                                                                   |
| `AFFILIATION`           | `affiliationId`               | 所属一致                                                                                                                                                                                                                                                                    |
| `CHARACTER`             | `characterId`                 | キャラクター一致                                                                                                                                                                                                                                                            |
| `UNIT_DEFINITION`       | `unitDefinitionId`            | 衣装/バージョン単位（`unitDefinitionId`）の一致。`CHARACTER`と異なり同一キャラクターの別バリアントを区別する（Issue #674）                                                                                                                                                  |
| `HAS_MARKER`            | `markerId`, `countCondition?` | Marker所持（`countCondition`（`op`/`value`）で所持数のしきい値も指定できる。制約は「Marker所持数の比較」）                                                                                                                                                                  |
| `HP_RATIO`              | `op`, `value`                 | HP割合比較                                                                                                                                                                                                                                                                  |
| `EXCLUDE_RESOLVED_UNIT` | `reference`                   | `reference`（`SELF`/`BINDING`）が指す解決済みユニットを除外する                                                                                                                                                                                                             |
| `MARKER_IN_AREA`        | `area`, `markerId`            | 候補自身を基準にした`area`内に指定Markerの所持者がいるか（`area`は`ADJACENT_ORTHOGONAL`/`DIRECTLY_AHEAD_OF_BASE`/`BEHIND_BASE`/`SAME_ROW_AS_BASE`/`SAME_COLUMN_AS_BASE`の5 kindのみ許可。下記`AreaDefinition`の`SINGLE`/`ALL`/`ROW`/`COLUMN`はCatalogロード時点で拒否する） |
| `AND`                   | `conditions[]`                | 全条件                                                                                                                                                                                                                                                                      |
| `OR`                    | `conditions[]`                | いずれか                                                                                                                                                                                                                                                                    |
| `NOT`                   | `condition`                   | 否定                                                                                                                                                                                                                                                                        |

### AreaDefinition

```yaml
area:
  kind: SAME_ROW_AS_BASE
  includeBase: true
```

| kind                     | 意味              |
| ------------------------ | ----------------- |
| `SINGLE`                 | 対象そのもの      |
| `ALL`                    | 候補全体          |
| `ROW`                    | 指定行            |
| `COLUMN`                 | 指定列            |
| `SAME_ROW_AS_BASE`       | base と同じ横一列 |
| `SAME_COLUMN_AS_BASE`    | base と同じ縦一列 |
| `ADJACENT_ORTHOGONAL`    | 上下左右          |
| `DIRECTLY_AHEAD_OF_BASE` | base の前方1マス  |
| `BEHIND_BASE`            | base の背後1マス  |

`target-selection-policy.ts`の`applyArea`は、この9 kindのうち`ADJACENT_ORTHOGONAL`/`DIRECTLY_AHEAD_OF_BASE`/`BEHIND_BASE`/`SAME_ROW_AS_BASE`/`SAME_COLUMN_AS_BASE`の5 kindだけを実装する（`SINGLE`/`ALL`/`ROW`/`COLUMN`は未実装で実行時に`DomainValidationError`を投げる）。`TargetFilterDefinition.MARKER_IN_AREA.area`（Issue #169/TGT-002）はこの5 kindだけをCatalogロード時点で許可し、残り4 kindを検証時点で拒否する。`TargetSelectorDefinition.area`（`base`基準の対象範囲）は同じ実行時制約を持つが、Catalogロード時点の検証はまだ実装範囲と揃っていない（production Catalogは実装済みの5 kindしか使用しておらず、現状は未検出のまま残る既存のギャップ）。

### 位置指定の authoring 規約

- `LEFT` / `CENTER` / `RIGHT` は Q-TGT-06 の共通座標に基づく俯瞰時の絶対列とする。味方・敵の向きで左右を反転しない。
- 「右列」「左列」は `POSITION_COLUMN` または `AreaDefinition.kind=COLUMN` で表す。
- 「前列」「後列」は対象側陣営の前後列を `POSITION_ROW` で表す。
- 「対象に隣接する敵」は base target から `BINDING_DERIVED` + `ADJACENT_ORTHOGONAL` で表す。
- 「攻撃してきた敵単体および隣接する敵」のように基準対象と隣接を同じ威力で1回の攻撃にする原文は、`ADJACENT_ORTHOGONAL` に `includeBase: true` を付けて1つの対象集合にする（R-TGT-04）。基準と隣接を別の `ACTION` に分けると R-EFF-07 では別々の攻撃になり、次の攻撃1回にだけ効く補正が基準にしか乗らない。`includeBase` は向き順の置き場所が無いため `order: ADJACENT_DIRECTION` とは併用できない。
- 「敵前後列」のように最近対象を基準に前後2マスを含める表現は、最近対象を base binding とし、`BINDING_DERIVED` + `SAME_COLUMN_AS_BASE` + `includeBase: true` で表す。

### 例: 範囲が空なら最も近い敵単体へフォールバック

```yaml
selector:
  kind: SELECT
  side: ENEMY
  count: ALL
  filters:
    - kind: POSITION_COLUMN
      column: RIGHT
  fallback:
    kind: SELECT
    side: ENEMY
    count: 1
    order:
      - NEAREST
      - FRONT_ROW
      - LEFT_TO_RIGHT
```

---

## EffectStepDefinition

### 種別

| kind            | 役割                                        |
| --------------- | ------------------------------------------- |
| `ACTION`        | 対象へ1つ以上の EffectAction を順に適用する |
| `BRANCH`        | 条件によって then / else の steps を選ぶ    |
| `RANDOM_BRANCH` | 確率で steps を選ぶ                         |
| `REPEAT`        | 同じ steps を指定回数繰り返す               |

### ACTION

ACTION は `stepCondition`（step 全体を一度だけ評価する gate）と `targetCondition`（`target` が解決した対象ごとに個別評価する filter）という、独立した 2 つの condition スコープを持つ（CAP_EFFECT_STEP_CONDITION_SCOPE、RES-004-CONDITION-SCOPE、Issue #230）。単一の `condition` フィールドは廃止した（互換シムなし、破壊的な一括移行）。

```yaml
kind: ACTION
stepCondition:
  kind: TRUE
targetCondition:
  kind: TRUE
target:
  kind: BINDING
  targetBindingId: TGT_PRIMARY
actions:
  - effectActionDefinitionId: ACT_DAMAGE_PHYSICAL_15600
  - effectActionDefinitionId: ACT_APPLY_STUN_ACTION_2
```

| フィールド        | 型                  | 必須 | 制約                                                                                                                                                                                                                                                                          |
| ----------------- | ------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stepCondition`   | ConditionDefinition | —    | 省略時 `TRUE`。`TARGET_STATE`/`TARGET_HAS_MARKER`/`TARGET_HAS_EFFECT` は許可しない（`targetCondition`専用スコープ）                                                                                                                                                           |
| `targetCondition` | ConditionDefinition | —    | 省略時 `TRUE`。`TRUE`/`AND`/`OR`/`NOT`/`TARGET_STATE`/`TARGET_HAS_MARKER`/`TARGET_HAS_EFFECT`/`EVENT_PAYLOAD` のみ許可し、含まれる`TARGET_STATE`/`TARGET_HAS_MARKER`/`TARGET_HAS_EFFECT`はすべてこの ACTION 自身の `target` と同じ `TargetReference` を参照しなければならない |
| `target`          | TargetReference     | ✓    | 対象参照                                                                                                                                                                                                                                                                      |
| `actions`         | object[]            | ✓    | 1件以上。定義順に解決                                                                                                                                                                                                                                                         |

`stepCondition` がfalseの場合、step全体をスキップする（`EffectStepSkipped`、直前結果を記録しない）。`stepCondition`がtrueの場合、`target`が解決した対象ごとに`targetCondition`を評価し、falseの対象だけを`actions`の適用から除外する（全対象falseなら対象0件のACTIONとして扱い、`SKIPPED`の直前結果を記録する、R-SKL-08）。この2フィールドはスキーマ上独立しているため、`stepCondition`の`TARGET_SET_COUNT`と`targetCondition`のTARGET_STATE/TARGET_HAS_MARKER/TARGET_HAS_EFFECTを同じACTIONで自由に併用できる（詳細はR-SKL-06、`TARGET_SET_COUNT`節）。`TARGET_HAS_EFFECT`を`targetCondition`へ置く用途は、`BRANCH`が条件に取れない複数体解決の対象（`TRIGGER_TARGET`等）に対して重複付与を対象ごとに防ぐことである（`Q-CAT-EFF-16`、production例: `SKL_JULIE_SNOW_PS2`）。

`actions[]` は `effectActionDefinitionId` 参照を基本とする。Catalog authoring 中だけ `inlineAction` を許可してもよいが、production Catalog では参照形式に統一する。

`actions[]` の各要素は任意の `hitCondition` を持てる（R-SKL-06 #4a、Issue #825）。攻撃を回避した敵へ攻撃後の効果を付けないための対象別の命中条件である。

```yaml
actions:
  - effectActionDefinitionId: ACT_RAMI_NEWYEAR_AS2_DAMAGE
  - effectActionDefinitionId: ACT_RAMI_NEWYEAR_AS2_DMG_DOWN
    hitCondition:
      effectActionDefinitionIds: [ACT_RAMI_NEWYEAR_AS2_DAMAGE]
```

| フィールド                               | 型       | 必須 | 制約                                                                                                                                                                                                                                                                                                                |
| ---------------------------------------- | -------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `effectActionDefinitionId`               | string   | ✓    | 適用するEffectAction                                                                                                                                                                                                                                                                                                |
| `hitCondition.effectActionDefinitionIds` | string[] | —    | 1件以上。同じEffectSequenceで定義順にこの参照より前に現れる`DAMAGE`だけを指せる（後ろにしか無い：`HIT_CONDITION_WITHOUT_PRECEDING_DAMAGE`、非DAMAGE：`TYPE_MISMATCH`、未定義：`DANGLING_REFERENCE`）。適用先の対象がいずれかから1ヒット以上命中を受けた場合だけ適用し、受けていなければその対象への適用を開始しない |
| `attackKey`                              | string   | —    | このDAMAGEが属する[攻撃定義](#effectsequenceの攻撃定義)                                                                                                                                                                                                                                                             |

`hitCondition`を持つactionは、ACTIONの`targetCondition`を計画時ではなく実際の付与先（肩代わり・引き寄せ後の防御側）で評価する。分配する`HEAL`(`EVEN`)／`MODIFY_RESOURCE`(`DISTRIBUTE`)の`hitCondition`は同じACTIONのDAMAGEを参照できない（`UNSUPPORTED_HIT_CONDITION_DISTRIBUTION`）。全actionが`hitCondition`付きのACTIONは、後続の`LAST_RESULT`等に対して直前結果を確定させるstepとは扱わない（`MISSING_PRECEDING_RESULT`）。初撃だけ・追加攻撃だけ・いずれかの命中など、スキル固有の参照範囲は列挙するDAMAGEと効果の置き場所で表す（R-SKL-06「スキル固有の参照範囲」）。

命中はシールド全吸収・ダメージ無効による0ダメージを含み、全ヒット回避（MISS）だけが不成立になる。命中履歴は対象ごと・DAMAGE定義ごとにEffectSequence解決全体で積み上がるため、同じACTION内で先に解決したDAMAGEも、先行stepのDAMAGEも参照できる（詳細はR-SKL-06）。

PS自身が攻撃せず、契機となったASの命中対象へだけ付与するPS（`SKL_CLARA_TSUNDERE_PS1`「自身が攻撃した対象」）は、`effectActionDefinitionIds`の代わりに`scope: TRIGGER_SKILL_USE`を指定する（Issue #826）。

```yaml
actions:
  - effectActionDefinitionId: ACT_CLARA_TSUNDERE_PS1_DEF_DOWN
    hitCondition:
      scope: TRIGGER_SKILL_USE
```

| フィールド           | 型   | 必須 | 制約                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------- | ---- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hitCondition.scope` | enum | —    | `TRIGGER_SKILL_USE`のみ。`effectActionDefinitionIds`と排他（どちらか一方が必須）。このPSを発動させたイベントが属するスキル使用が、適用先の対象へ1ヒット以上命中させていた場合だけ適用する（付与先は肩代わり・引き寄せの向け直し前の元の対象。攻撃の後に発動するPSは肩代わり者ではなく元の対象へ向かう）。契機のスキル使用を持たないAS／EX／Memoryでは常に不成立になるため、PS以外での指定はCatalogロード時点で拒否する（`UNSUPPORTED_HIT_CONDITION_SCOPE`） |

PS自身が攻撃する反撃・追撃PSは`scope`を使わず、そのPSのDAMAGEを`effectActionDefinitionIds`で参照する — 元のASの命中をPS自身の命中として使わないためである。

### BRANCH

```yaml
kind: BRANCH
condition:
  kind: TARGET_STATE
  target:
    kind: BINDING
    targetBindingId: TGT_PRIMARY
  field: HP_RATIO
  op: LTE
  value: 0.3
thenSteps: []
elseSteps: []
```

BRANCH には `target` が無く対象別スコープがもとから存在しないため、単一の `condition` フィールドのまま変更していない（Issue #230でACTIONにだけ`stepCondition`/`targetCondition`への分離を導入した。BRANCHの`condition`は常にR-SKL-06の`stepCondition`と同じstep-wideスコープ）。

`condition`に`TARGET_STATE`/`TARGET_HAS_MARKER`を含める場合（Issue #230）、参照する`TargetReference`は高々1体にしか解決できないもの（`SELF`/`TRIGGER_SOURCE`、または`selector.kind: SELECT`かつ`count: 1`の`BINDING`（`fallback`を持つ場合は、再帰的に辿った先すべてが同じ条件を満たす場合だけ））に限る — BRANCHは対象ごとの評価コンテキストを持たないため、複数体に解決されうる参照（`TRIGGER_TARGET`、`count`が`1`以外または`"ALL"`の`BINDING`、`BINDING_DERIVED`、`LAST_ACTION_TARGETS`/`LAST_DAMAGED_TARGETS`）はCatalogロード時点で拒否する（`BRANCH_TARGET_STATE_UNBOUNDED_REFERENCE`）。対象ごとに絞り込みたい場合はACTIONの`targetCondition`を使う。

`condition`で`TARGET_STATE IS_ALIVE`を偽と比べる形（`EQ false`・`NEQ true`・NOTで反転した`EQ true`／`NEQ false`。AND／ORの内側を含む）は拒否する（`BRANCH_NEGATED_IS_ALIVE`、R-TEX-03 #9、Issue #948）。「この攻撃で倒した場合」は`IS_DEFEATED EQ true`で表す。

### RANDOM_BRANCH

```yaml
kind: RANDOM_BRANCH
mode: WEIGHTED_ONE
branches:
  - weight: 10
    label: DAIKICHI
    steps: []
  - weight: 20
    label: CHUKICHI
    steps: []
  - weight: 30
    label: SHOKICHI
    steps: []
  - weight: 40
    label: SUEKICHI
    steps: []
```

| mode           | 意味                                     |
| -------------- | ---------------------------------------- |
| `WEIGHTED_ONE` | weight に応じて1分岐だけ選ぶ             |
| `INDEPENDENT`  | branch ごとに probability で独立判定する |

乱数消費順は branches の定義順とする。

### REPEAT

```yaml
kind: REPEAT
count: 5
steps:
  - kind: ACTION
    target:
      kind: BINDING
      targetBindingId: TGT_PRIMARY
    actions:
      - effectActionDefinitionId: ACT_DAMAGE_EN_2340
```

複数ヒット攻撃は `REPEAT` または `DAMAGE.hitCount` のどちらでも表せるが、ヒットごとに異なる追加効果を挟む場合は `REPEAT` を使う。

---

## TargetReference

```yaml
target:
  kind: BINDING
  targetBindingId: TGT_PRIMARY
```

| kind                     | 追加フィールド    | 意味                                                            |
| ------------------------ | ----------------- | --------------------------------------------------------------- |
| `BINDING`                | `targetBindingId` | targetBindings で束縛した対象                                   |
| `SELF`                   | なし              | 使用者/発動者                                                   |
| `TRIGGER_SOURCE`         | なし              | 発生元がUNITの場合のみ                                          |
| `TRIGGER_TARGET`         | なし              | 契機の全対象を元の順で参照。`targetSelector` による絞り込みなし |
| `TRIGGER_TARGET_SINGLE`  | なし              | 全経路で1体を保証する。実行時も確認                             |
| `TRIGGER_PRIMARY_TARGET` | なし              | 元使用の実処理順で先頭の敵1体                                   |
| `TRIGGER_UNIT`           | `role`            | 契機で役割を務めた1体。`TRANSFER_FROM` は回復リンクの転送元     |
| `LAST_ACTION_TARGETS`    | なし              | 直前 action の対象                                              |
| `LAST_DAMAGED_TARGETS`   | なし              | 直前にHP/シールドへダメージを受けた対象                         |

`TRIGGER_PRIMARY_TARGET`（`R-PS-04`、Issue #831）は、契機イベントが属するスキル使用が実際にEffectActionを処理した対象を処理順（＝対象優先度順）に並べたうえで、PS所有者から見た敵の先頭1体を指す。契機イベントの`targetUnitIds`は実行されなかった分岐（`BRANCH`の選ばれなかった腕）の候補も含むため、先頭の決定には使わない。元使用または先頭の敵がなければPS全体を不発とする。元スキルが自身や味方を対象に含んでいても、その分は飛ばす。所有者から見た敵を指すため、Memoryの条件・対象では使えず`MEMORY_REQUIRES_SOURCE_UNIT`として拒否する。先頭が戦闘不能でも後続の敵へ繰り上げない。「味方が攻撃した敵単体へ追撃する」PSは、この参照を追撃先にしたうえで`activationCondition`に`TARGET_STATE`（`field: IS_ALIVE`）を置き、先頭が倒れていればPS全体を発動させない。高々1体に解決されるため、`BRANCH`の`condition`からも参照できる。

`TRIGGER_UNIT`（`R-HEAL-04`）は、契機イベントの発生元・対象とは別の役割を務めたユニットを指す。役割は `role` に必ず書き、現在は `HealingTransferred` の `TRANSFER_FROM` だけがある。対応は `EVENT_DEFINITIONS` の `unitRoles` が持つ。対象・`BINDING_DERIVED.base`・計算式の `source`・`selector.kind` のどれでも同じ形で書く。条件では `TARGET_STATE`・`TARGET_HAS_EFFECT`・`TARGET_EFFECT_COUNT`・`TARGET_HAS_MARKER` の `target` に限る。

```yaml
triggers:
  - eventType: HealingTransferred
    sourceSelector: ANY
    targetSelector: SELF
    condition: { kind: EVENT_UNIT, role: TRANSFER_FROM, relation: ENEMY }
resolution:
  kind: IMMEDIATE
  steps:
    # 計算式は source: { kind: TRIGGER_UNIT, role: TRANSFER_FROM } で転送元の最大HPを読む
    - { kind: ACTION, target: { kind: TRIGGER_TARGET }, actions: [...] }
```

- 全契機がその役割を持たない定義は `EVENT_UNIT_ROLE_NOT_GUARANTEED`、契機を読めない場所への指定は `EVENT_UNIT_REFERENCE_UNSUPPORTED` で拒否する。
- 契機を読めない場所は、AS・EX、`counterUpdates`、効果の `duration`、付与後に評価する計算式（`APPLY_CONTINUOUS_DAMAGE`、`evaluation: ON_APPLY` でない `APPLY_CONTINUOUS_HEAL`、`APPLY_FOLLOW_UP_ATTACK`、`APPLY_SUBUNIT.additionalDamage`、`APPLY_DEATH_SURVIVAL`、`APPLY_REFLECT`、`damageThreshold`）、追撃とサブユニット追加ダメージが後から付与する効果である。
- `attacks[].origin.kind` には使えない。転送元を攻撃するときは、`selector.kind: TRIGGER_UNIT` の対象束縛を起点にする。

---

## EffectActionDefinition

### YAML 全体像

```yaml
effectActionDefinitionId: ACT_DAMAGE_PHYSICAL_15600
kind: DAMAGE
payload:
  damageType: PHYSICAL
  formula:
    kind: SKILL_POWER
    power: 1.56
  hitCount: 1
  link:
    enabled: false
metadata:
  tags: []
```

### 共通フィールド

| フィールド                 | 型     | 必須 | 制約             |
| -------------------------- | ------ | ---- | ---------------- |
| `effectActionDefinitionId` | string | ✓    | 一意             |
| `kind`                     | enum   | ✓    | 下表             |
| `payload`                  | object | ✓    | kindごとに異なる |
| `metadata`                 | object | ✓    | `tags`           |

### kind 一覧

| kind                        | 概要                                     |
| --------------------------- | ---------------------------------------- |
| `DAMAGE`                    | HP/シールドへダメージ                    |
| `APPLY_PIERCING_MOD`        | 後続の自身の攻撃へ一時的に防御貫通を付与 |
| `HEAL`                      | 即時回復                                 |
| `APPLY_CONTINUOUS_HEAL`     | 行動/ターン時の継続回復                  |
| `APPLY_CONTINUOUS_DAMAGE`   | 行動/ターン時の継続ダメージ（DoT）       |
| `APPLY_STAT_MOD`            | HP/攻撃力/防御力/会心率/速度などの補正   |
| `APPLY_DAMAGE_MOD`          | 与ダメージ/被ダメージ補正                |
| `APPLY_HEALING_MOD`         | 回復量増減                               |
| `APPLY_HEALING_LINK`        | 回復リンク（回復効果の転送）             |
| `MODIFY_RESOURCE`           | AP/PP/EXゲージ増減                       |
| `MODIFY_RESOURCE_CAPACITY`  | 最大APなど上限変更                       |
| `APPLY_STATUS`              | 気絶、凍結、暗闇など                     |
| `APPLY_SHIELD`              | シールド付与                             |
| `REMOVE_EFFECTS`            | 効果解除                                 |
| `EFFECT_IMMUNITY`           | 効果付与拒否                             |
| `APPLY_MARKER`              | 固有マーカー付与                         |
| `REMOVE_MARKER`             | 固有マーカー解除                         |
| `APPLY_DEATH_SURVIVAL`      | 致死耐え                                 |
| `APPLY_TARGET_REDIRECT`     | 攻撃引き寄せ                             |
| `APPLY_COVER`               | 肩代わり                                 |
| `APPLY_REFLECT`             | 反射                                     |
| `APPLY_DAMAGE_LINK`         | 継続リンク状態                           |
| `APPLY_SUBUNIT`             | サブユニット                             |
| `APPLY_ATTACK_DAMAGE_BONUS` | 攻撃のあとに発生する追加攻撃バフ         |
| `APPLY_FOLLOW_UP_ATTACK`    | 攻撃に相乗りする追撃バフ                 |
| `APPLY_SKILL_POWER_MOD`     | スキル威力の増減（乗算で合成）           |
| `APPLY_SHIELD_DAMAGE_MOD`   | シールドで受けるダメージの増減           |
| `APPLY_SKILL_POWER_BONUS`   | スキル威力の数値への加算                 |
| `COOLDOWN_MANIPULATION`     | 他スキルのクールタイム短縮・リセット     |

---

## EffectAction payload

### DAMAGE

```yaml
kind: DAMAGE
payload:
  damageType: PHYSICAL
  formula:
    kind: SKILL_POWER
    power: 1.56
  hitCount: 1
  critical:
    mode: NORMAL
  accuracy:
    mode: NORMAL
  piercing:
    defenseIgnoreRate: 0
    shieldIgnoreRate: 0
    damageReductionIgnoreRate: 0
  damageModifiers: []
  link:
    enabled: false
```

| フィールド                        | 型                               | 必須 | 制約                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------- | -------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `damageType`                      | enum                             | ✓    | `PHYSICAL` / `EN`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `formula`                         | FormulaDefinition                | ✓    | 多くは `SKILL_POWER`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `hitCount`                        | integer                          | —    | 省略時1                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `bonusHits`                       | object                           | —    | 対象の所持マーカー数に応じたヒット数の加算。`markerId`または`markerIds`（`MARKER_COUNT_SCALE`と同じ数え方）、`perStack`（正の整数）、`max`（正の整数）を持つ。対象ごとのヒット数は`hitCount + min(合算スタック数 × perStack, max)`で、ヒット列を組み立てる攻撃開始時点の所持数で決める（R-SKL-03）                                                                                                                                                                                                                                                                                                                                                      |
| `selfMarkerHits`                  | object                           | —    | 使用者自身のマーカーを1つ消費するごとに、本体のヒットの後ろへ足すヒット（R-SKL-03）。`markerId`、`formula`（足すヒットの計算式。本体の`formula`の代わりに使う）、`max`（正の整数）を持ち、足す数は、このDAMAGEの解決を始める時点の`min(使用者の所持スタック数, max)`。省略可の`precedingEffects`（`{ effectActionDefinitionId }[]`、1件以上・重複不可）は、本体のヒットの後・足すヒットの前に、本体が命中した対象へ付与する効果で、参照できるkindは`hitConfirmedEffects`と同じ。`attackType: SINGLE`の攻撃だけが使え、`damageCap`・`continueHitsAfterTargetDefeated`とは併記できない。`formula`がHPから導かれる量なら`critical`の明示が必須（R-CRT-04） |
| `critical.mode`                   | enum                             | —    | `NORMAL` / `GUARANTEED` / `PREVENTED`。省略時 `NORMAL`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `accuracy.mode`                   | enum                             | —    | `NORMAL` / `GUARANTEED`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `piercing`                        | object                           | —    | 省略時0                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `damageModifiers`                 | FormulaDefinition[]              | —    | このDAMAGEだけへ適用する追加倍率。省略時空配列                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `damageCap`                       | FormulaDefinition                | —    | 最終ダメージの上限（R-DMG-02 #5）。省略時は上限なし。すべての増減を掛けた後に適用する。`formula` がHPから導かれる量を含み、かつ `critical.mode: PREVENTED` の定義だけが持てる。原文「自身の攻撃力×M%を上限とする」は `STAT_RATIO`（`source: SKILL_SOURCE`、`stat: ATTACK`）で書き、`formula` の `MIN` では表さない                                                                                                                                                                                                                                                                                                                                      |
| `link.enabled`                    | boolean                          | —    | 即時リンクダメージ                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `hitConfirmedEffects`             | `{ effectActionDefinitionId }[]` | —    | 1件以上、重複不可。対象ごとに最初の命中が確定した時点（`HitConfirmed`の連鎖解決後・会心判定前）で、その対象へ定義順に1回だけ付与する効果（R-DMG-05 #2a）。参照できるkindは`onHitEffects`と同じ`FOLLOW_UP_ON_HIT_EFFECT_KINDS`で、参照先が存在しない／対応外kindならCatalogロード時点で拒否する。全ヒット回避した対象には付与しない。production例: `ACT_YIFEI_STORM_AS1_DAMAGE`の「ご指名」                                                                                                                                                                                                                                                              |
| `continueHitsAfterTargetDefeated` | boolean                          | —    | 省略時`false`。`true`ならこのDAMAGEで対象を撃破した後も、同じ対象への残りヒットを命中・会心判定とダメージ計算まで処理し、計算ダメージを`SUM_DAMAGE_*`へ記録する（HP・シールドへは適用せず、`DamageApplied`・`UnitDefeated`・防御介入・リンク・反射は発生しない）。開始時点で既に戦闘不能な対象はスキップする。「4ヒットの合計の40%回復」のように撃破後のヒットまで合計へ含める固有例外（`SKL_CLARA_TSUNDERE_AS1`、R-SKL-08）だけが宣言する                                                                                                                                                                                                              |

`formula` がHPから導かれる量を含む場合（`MAX_HP_RATIO`／`CURRENT_HP_RATIO`／`MISSING_HP_RATIO`／`LOST_HP_RATIO`。`source` を問わず、`MIN` 等の合成越しも含む）、`critical.mode` の**明示が必須**になる（R-CRT-04）。省略した定義はCatalogロード時点で拒否する。

原文が「HP×N%**分**のダメージを与える」型なら `PREVENTED`、「HPを消費し、**消費分**HP×N%のダメージを与える」型なら `NORMAL` を書く。`PREVENTED` の定義には有利属性の倍率も乗らない（R-ATR-02）。この区別はFormulaの形からは導けない — Catalogは「消費割合 × 倍率」を1つの比率へ掛け合わせて保持するため、`ACT_LAYLA_ENTREPRENEUR_PS2_DAMAGE_MAXHP`（会心なし）と `ACT_LILY_HERO_AS1_DAMAGE_HPCOST`（会心あり）は同じ `MAX_HP_RATIO` / `source: SKILL_SOURCE` / 1未満の比率になる。

### HEAL

```yaml
kind: HEAL
payload:
  formula:
    kind: MAX_HP_RATIO
    source:
      kind: TARGET
    ratio: 0.45
  overheal: DISCARD
```

| フィールド     | 型                | 必須 | 制約                                                                                                                                                     |
| -------------- | ----------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `formula`      | FormulaDefinition | ✓    | 回復量。`SKILL_POWER` は `回復者の攻撃力 × power`（R-HEAL-01 #1、防御力は差し引かない）                                                                  |
| `overheal`     | enum              | —    | `DISCARD` 固定で開始                                                                                                                                     |
| `distribution` | enum              | —    | `NONE`（既定、対象ごとに評価結果の全量を回復）／`EVEN`（評価結果を総回復量とみなし、同一EffectStep内でこのEffectActionが適用される対象数で等分）。M7-005 |

`distribution: EVEN` は `MODIFY_RESOURCE.operation: DISTRIBUTE` の HEAL 版であり、「威力65分のHP回復量を均等に配分して回復する」（`SKL_LUCIE_COMPANION_AS3`）のような原文をそのまま表現するために M7-005（Issue #184）で追加した。分配数（分母）は同一EffectStep内でこのEffectAction参照が実際に適用される対象数（同じEffectActionを複数回参照した場合は参照ごとに独立した分配になる）だが、`HEAL` は R-HEAL-01 に蘇生規則が無く戦闘不能の対象を一切回復しないため、`includeDefeated` の有無にかかわらず戦闘不能者を分母から除外する（`MODIFY_RESOURCE.DISTRIBUTE` は明示指定された戦闘不能の対象へ実際に適用するため分母に残す点だけが異なる）。

### APPLY_CONTINUOUS_HEAL

```yaml
kind: APPLY_CONTINUOUS_HEAL
payload:
  formula:
    kind: MAX_HP_RATIO
    source:
      kind: TARGET
    ratio: 0.1
  timing:
    eventType: ActionStarted
    targetSelector: EFFECT_OWNER
  duration:
    timeLimit:
      unit: ACTION
      count: 2
    dispellable: true
```

`evaluation`（任意、`ON_FIRE` / `ON_APPLY`、省略時 `ON_FIRE`）は回復量Formulaを評価する時点を表す。`ON_FIRE` は発火のたびに評価し直し、`ON_APPLY` は付与時に保持者に対して評価した値を毎回の回復量にする（R-HEAL-03。原文「効果付与時の不足HPの25%を継続回復する」）。

M7-005（Issue #184、R-HEAL-03）で実装したのは `timing: {eventType: ActionStarted, targetSelector: EFFECT_OWNER}`（保持者自身の行動開始時に保持者を回復する）だけであり、production Catalogの継続回復定義はすべてこの組み合わせを使う。それ以外の組み合わせは `CAP_CONTINUOUS_HEAL` が `IMPLEMENTED` でも一度も発火しないため、Catalogロード時点で `UNSUPPORTED_CONTINUOUS_HEAL_TIMING` として拒否する（`APPLY_MARKER` の未対応 `duration` と同じ扱い）。

### APPLY_CONTINUOUS_DAMAGE

Issue #44 G-02。`APPLY_CONTINUOUS_HEAL` の DAMAGE 方向の対になる kind。継続ダメージ（DoT、炎上など）を表す。

```yaml
kind: APPLY_CONTINUOUS_DAMAGE
payload:
  continuousDamageKind: BURN
  damageType: PHYSICAL
  formula:
    kind: STAT_RATIO
    source:
      kind: SKILL_SOURCE
    stat: ATTACK
    ratio: 0.3
  timing:
    eventType: ActionStarted
    targetSelector: EFFECT_OWNER
  duration:
    timeLimit:
      unit: ACTION
      count: 1
    dispellable: true
```

| フィールド             | 型                 | 必須 | 制約                                                                                               |
| ---------------------- | ------------------ | ---- | -------------------------------------------------------------------------------------------------- |
| `continuousDamageKind` | enum               | ✓    | `FIXED` / `BURN` / `POISON`                                                                        |
| `damageType`           | enum               | ✓    | `PHYSICAL` / `EN`                                                                                  |
| `formula`              | FormulaDefinition  | ✓    | 行動時に発生させるダメージ量                                                                       |
| `timing`               | object             | ✓    | `APPLY_CONTINUOUS_HEAL` と同じ形式                                                                 |
| `duration`             | DurationDefinition | ✓    | ダメージそのものの `hitCount` / `link` は持たず、`DAMAGE` の subset として通常ダメージ処理に載せる |

`continuousDamageKind`（`DMG-008`／Issue #189、`R-DOT-02`〜`R-DOT-04`）は継続ダメージの種別を表す。同じ `APPLY_CONTINUOUS_DAMAGE` でも算出式・重複規則・シールド適用可否が種別ごとに異なるため、Catalog側で判別できる必要がある。

- `FIXED`（`R-DOT-02` 固定継続ダメージ）: スナップショット攻撃力と効果定義の倍率から固定ダメージを算出し、対応するタイプありシールド→タイプなしシールド→HPの順で適用する。
- `BURN`（`R-DOT-03` 炎上）: `FIXED` と同じ固定ダメージ算出に、種別単位で最大3つまでの重複と「3つ保持時は各インスタンスのダメージをそれぞれ2倍」が加わる。上限到達時の付与は `EffectActionCompleted.resultKind: SKIPPED` になる。
- `POISON`（`R-DOT-04` 毒）: `現在HP × 効果率` を `付与時攻撃力 × 100%` で上限した割合ダメージ。再付与は既存インスタンスへ統合する（`EffectMerged`）。

省略時の既定値は置かない（必須fieldとする）— 既定値があると「炎上として書いたつもりの定義が固定継続ダメージとして黙って別規則で解決される」近似が復活するためである。`BURN` と `POISON` はシールドとサブユニットで受けない（`R-SUB-01`／`R-LNK-02`）。

`timing` は `APPLY_CONTINUOUS_HEAL` と同じく `{eventType: ActionStarted, targetSelector: EFFECT_OWNER}` だけを実装する（`R-DOT-01`「付与対象の行動開始時に発生する」）。それ以外の組み合わせは一度も発火しないため、Catalogロード時点で `UNSUPPORTED_CONTINUOUS_DAMAGE_TIMING` として拒否する。

### APPLY_STAT_MOD

```yaml
kind: APPLY_STAT_MOD
payload:
  stat: ATTACK
  valueType: RATIO
  formula:
    kind: CONSTANT
    value: 0.2
  stacking:
    mode: STACKABLE
  duration:
    timeLimit:
      unit: ACTION
      count: 2
```

`stat` 候補:

- `MAXIMUM_HP`
- `ATTACK`
- `DEFENSE`
- `CRITICAL_RATE`
- `CRITICAL_DAMAGE_BONUS`
- `AFFINITY_BONUS`
- `ACTION_SPEED`

| フィールド  | 型                 | 必須 | 制約                                                               |
| ----------- | ------------------ | ---- | ------------------------------------------------------------------ |
| `stat`      | enum               | ✓    | 下記の `stat` 候補                                                 |
| `valueType` | enum               | ✓    | `RATIO` / `FIXED`。パーセントポイント加算ステータスは `FIXED` のみ |
| `formula`   | FormulaDefinition  | ✓    | 符号付き。増加は正、減少は負                                       |
| `stacking`  | object             | ✓    | `mode`（`STACKABLE` / `NON_STACKABLE`）と任意の `max`。詳細は下記  |
| `duration`  | DurationDefinition | ✓    | —                                                                  |

`stacking.mode`（`R-EFF-05` / `R-STA-03`、`M7-012`／Issue #266）:

- `STACKABLE`（重複あり）は保持している全インスタンスを合成する。
- `NON_STACKABLE`（重複なし）は同じ `EffectKindKey` のグループ内で最も強い1件だけを合成する。グループの単位は下記の「kindKey」が決める。**原文に「重複可」の無いバフは必ず `NON_STACKABLE` とする**（`Q-CAT-EFF-16`）。
- `NON_STACKABLE` と `stacking.max` は併用できない。最強の1件しか効かないため上限に意味が無く、受理すると弱い1件の保持が後から来る強い1件の付与を拒んでしまう。
- `NON_STACKABLE` は `APPLY_STAT_MOD`・`APPLY_SHIELD_DAMAGE_MOD`・`APPLY_DAMAGE_MOD`・`APPLY_RESOURCE_GAIN_MOD` だけが宣言できる（`APPLY_DAMAGE_MOD` は `damageThreshold` との併用不可）。他の `stacking` 保持kind（`APPLY_HEALING_MOD`・`APPLY_PIERCING_MOD`・`APPLY_SKILL_POWER_MOD`・`APPLY_SKILL_POWER_BONUS`）は合成経路が全インスタンスの合算（`APPLY_SKILL_POWER_MOD`は乗算）だけを実装しており、受理しても何も変わらない「受理されるが効かない定義」になるため、Mapperは引き続き `STACKABLE` のみを許可する。

`stacking.max`（重複上限、`APPLY_MARKER` の `stack.max` に対応、`APPLY_STAT_MOD` 専用）:

- 1以上の整数、または `null`（上限なし）。省略時は `null`。
- 対象が同じ `EffectKindKey` のインスタンスを `max` 件保持している場合、それ以上の付与を行わない（`EffectApplied` を発行せず、`EffectActionCompleted.resultKind` は `SKIPPED` になる）。数える単位は定義の `kindKey`（省略時は `EffectActionDefinitionId`）であり、`kindKey` を宣言した定義群では定義をまたいで1つの上限を数える（Issue #519）。
- production例は `ACT_TARISA_TROUBLEMAKER_PS1_ATK_UP`（`max: 14`）。Marker「負けん気」の `stack.max: 14` と1対1で対応する攻撃力バフである。`kindKey` を宣言していないため、従来どおり定義ID単位で数える。

```yaml
stacking:
  mode: STACKABLE
  max: 14
```

#### kindKey（同種グループの鍵、`R-STA-03` / `R-EFF-05`、Issue #519）

効果を付与するとき、同種グループの鍵 `EffectKindKey` を次の順に決める。

1. **ユニットが付与する `NON_STACKABLE` のバフ**（ガードを除く）は、定義の中身から `BUFF:<種類>` を導く。`kindKey` は宣言しない。付与したユニット・スキル・定義が違っても、下表の内容がすべて同じなら同種になる。
2. それ以外（デバフ・ガード・メモリーの効果・`STACKABLE`）は、定義が `kindKey` を宣言していればその値、宣言が無ければ `EffectActionDefinitionId` そのものとする。

| 種別                      | 同種とみなす内容                       | 鍵の例                            |
| ------------------------- | -------------------------------------- | --------------------------------- |
| `APPLY_STAT_MOD`          | `stat`・`valueType`                    | `BUFF:ATTACK:RATIO`               |
| `APPLY_DAMAGE_MOD`        | `direction`・`damageType`・`condition` | `BUFF:DAMAGE_OUTGOING:ANY`        |
| `APPLY_SHIELD_DAMAGE_MOD` | 種別だけ                               | `BUFF:SHIELD_DAMAGE`              |
| `APPLY_RESOURCE_GAIN_MOD` | `resource`・`gainSources`              | `BUFF:RESOURCE_GAIN:EX_GAUGE:ANY` |

`condition` と `gainSources` は、同じ適用範囲なら書き方が違っても同じ鍵になるように正規化してから比べる（`buff-scope-key.ts`）。`condition` の省略は `TRUE`、`gainSources` の省略は全経路の列挙と同じとみなし、`AND`／`OR` の並び順・入れ子・重複、二重の `NOT`、比較の左右の入れ替え、マーカーの段数の省略と「1段以上」もそろえる。

バフかどうかは解除・免疫と同じ分類（`EffectSnapshot.categories` が `BUFF` を含むか）で、付与時に決まる。

`kindKey` は `EffectActionDefinition` の任意フィールドであり、`payload` ではなく `effectActionDefinitionId` と同じ定義直下に置く。

```yaml
effectActionDefinitionId: ACT_OLGA_NADYA_BOND_PS2_GUARD_30
kindKey: KIND_OLGA_NADYA_BOND_PS2_GUARD
kind: APPLY_DAMAGE_MOD
payload: ...
```

| フィールド | 型     | 必須 | 制約                                   |
| ---------- | ------ | ---- | -------------------------------------- |
| `kindKey`  | string | —    | prefix `KIND_`。ID体系の文字種に従う。 |

- 宣言する用途は、1つのスキルが同一のデバフ・ガードを実装都合で複数の定義へ分けて配る構造である。定義ID単位のままでは両方が有効になる。ユニットのスキルとメモリーが1つの重複上限を共有する場合（ヒイロの「闘志」）にも使う。
- **省略した定義は `EffectActionDefinitionId` そのものが鍵になる。** 「同じ定義からの付与だけが同種」という粒度に留まる。
- `REMOVE_EFFECTS` の `SPECIFIC_EFFECT` と `stacking.max` は、上記1.の鍵ではなく常に定義の `kindKey`（省略時は定義ID）で種類を括る。
- 定義の一意識別子ではない — 同じ鍵を複数の定義が共有するのがこの field の目的である。定義を名指しする参照（`REMOVE_EFFECTS.effectActionDefinitionIds` や `TARGET_HAS_EFFECT` 等）には引き続き `effectActionDefinitionId` を使う。

Catalogロード時点で、同じ `kindKey` を共有する定義群へ次を強制する（違反は `INCONSISTENT_EFFECT_KIND_KEY_GROUP`）。グループは単一の規則で解決されるため、規則が食い違う定義群を受理すると「どの定義から付与されたか」で結果が変わり、グループ鍵の意味が失われる。

- `stacking.mode` が混在していないこと（`STACKABLE` と `NON_STACKABLE` の混在を拒否する）。
- `stacking.max` が全定義で同じ値であること（バラバラの `max` は、同じ保持数でもどの定義で付与しようとしたかによって上限判定が変わるため拒否する）。
- `APPLY_STAT_MOD` どうしでは `stat` と `valueType` が一致していること（攻撃力バフと防御力バフのうち強い1件だけが有効になる定義ミスを弾く）。
- `NON_STACKABLE` のグループでは `kind` が一致していること（最強選択は種別を問わず鍵で絞り込むが、合成は種別ごとに別の値へ掛かる。混在を受理すると、たとえば `APPLY_SHIELD_DAMAGE_MOD` が `APPLY_STAT_MOD` に押しのけられたと記録されつつ、吸収計算では掛かってしまう）。
- `NON_STACKABLE` の `APPLY_DAMAGE_MOD` どうしでは `direction`・`damageType`・`condition`・`guard` が一致していること（最強1件を選んでからそのヒットに効くかを判定するため、適用範囲が食い違うと、効かない補正が効く補正を押しのける。`guard` は加算合成と独立倍率という別の経路に入るため、混ぜると一方の経路の補正が他方を押しのける。`R-DMG-09`）。

付与時に決まった鍵は `EffectApplied.details.kindKey` として公開APIへ出る（`08_ドメインイベント.md`）。値は `BUFF:...`・`KIND_...`・定義IDのいずれかであり、解析せず一致だけを見る。`effectActionDefinitionId` も併せて運ぶ。

`AFFINITY_BONUS` と `CRITICAL_DAMAGE_BONUS` は Unit の `baseStats` に保持する。Catalog作成時の初期値はそれぞれ `0.25` と `0.5` だが、Unitごとの上書きと `APPLY_STAT_MOD` による一時補正の対象にできる。

`valueType`（R-STA-01のステータス分類、Issue #460）:

- `CRITICAL_RATE`・`CRITICAL_DAMAGE_BONUS`・`AFFINITY_BONUS` はパーセントポイント加算ステータスであり、補正はパーセンテージの加減算としてだけ与えられる。この3つへ `valueType: RATIO` を宣言した定義はCatalogロード時点で `UNSUPPORTED_POINT_ADDITIVE_STAT_RATIO` として拒否する。
- 拒否する理由は、`RATIO`（基本値への割合乗算）と `FIXED`（値の加算）の語義をステータスによらず1つに保つためである。「`RATIO` をこの3ステータスでは加算と解釈する」設計は採らない — 同じ語が対象ステータスによって別の式を意味すると、Catalog投入時に定義を読んだだけでは結果を推測できなくなる。
- wiki原文の「会心率を10%上昇」は10パーセントポイントの上昇を意味する。`valueType: FIXED`・`formula.value: 0.1` として書く（`0.1` は会心率という比率そのものの増分であり、基本値への倍率ではない）。

### APPLY_DAMAGE_MOD

```yaml
kind: APPLY_DAMAGE_MOD
payload:
  direction: OUTGOING
  damageType: PHYSICAL
  formula:
    kind: CONSTANT
    value: 0.03
  stacking:
    mode: STACKABLE
  duration:
    timeLimit:
      unit: BATTLE
      count: 1
```

| フィールド        | 型                        | 制約                                                                                                                                                                                                                                                                                                                                       |
| ----------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `direction`       | enum                      | `OUTGOING` / `INCOMING`                                                                                                                                                                                                                                                                                                                    |
| `damageType`      | enum/null                 | `PHYSICAL` / `EN` / null                                                                                                                                                                                                                                                                                                                   |
| `formula`         | FormulaDefinition         | 符号付き。増加は正、減少は負                                                                                                                                                                                                                                                                                                               |
| `condition`       | DamageModCondition/省略可 | ヒットごとに評価する動的条件（`DMG-002`）                                                                                                                                                                                                                                                                                                  |
| `damageThreshold` | DamageThreshold/省略可    | 入射ダメージ閾値（`R-DMG-07`）。`direction: INCOMING` でだけ宣言できる                                                                                                                                                                                                                                                                     |
| `guard`           | boolean/省略可            | `true` なら原文「攻撃をX%ガードする」のガード（`R-DMG-09`）。加算合成に入らず独立倍率で掛かる。`direction: INCOMING`・`formula` が `CONSTANT` の `[-1, 0)` に限り、`damageThreshold` とは併用できない。省略・`false` は通常の補正。production例は `ACT_DOROTHEA_GRACE_PS1_GUARD` を含む全10定義（`R-DMG-09` #9、いずれも `NON_STACKABLE`） |
| `stacking`        | object                    | `mode`は`STACKABLE` / `NON_STACKABLE`。`NON_STACKABLE`は同じ`EffectKindKey`の最強1件だけを合成に含め、採用中が失効すれば次点が繰り上がる（R-EFF-05）。`damageThreshold`とは併用できない                                                                                                                                                    |
| `consumption`     | ConsumptionDefinition     | 次の攻撃など                                                                                                                                                                                                                                                                                                                               |

#### `condition`（`DMG-002`／Issue #192）

補正が「どの攻撃に対して成立するか」を、付与時点ではなく**R-DMG-04の集計時点（ヒットごと）**に評価する条件。省略時は無条件。

参照できるユニットは、そのヒットの2体だけに限る。`EffectStep` の `ConditionDefinition` が使う `TargetReference`（`BINDING`／`TRIGGER_SOURCE` など）は、補正が付与された後の無関係なスキル解決中には原理的に解決できないため、専用の2値を使う。

| `unit` の値    | 意味                                                                     |
| -------------- | ------------------------------------------------------------------------ |
| `EFFECT_OWNER` | 補正を保持しているユニット（`INCOMING`なら防御側、`OUTGOING`なら攻撃側） |
| `OPPONENT`     | そのヒットの相手（`INCOMING`なら攻撃側、`OUTGOING`なら攻撃対象）         |

| `kind`                | フィールド                            | 意味                                                                                                  |
| --------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `TRUE`                | —                                     | 常に成立                                                                                              |
| `AND` / `OR`          | `conditions[]`                        | 論理合成（非空）                                                                                      |
| `NOT`                 | `condition`                           | 否定                                                                                                  |
| `UNIT_STATE`          | `unit`, `field`, `op`, `value`        | 指定ユニットの状態比較                                                                                |
| `UNIT_HAS_MARKER`     | `unit`, `markerId`, `countCondition?` | 指定ユニットのMarker所持（`countCondition`省略で1つ以上。未所持なら`countCondition`に関わらず不成立） |
| `HP_RATIO_COMPARISON` | `left`, `op`, `right`, `evaluation?`  | 2体のHP割合同士の比較                                                                                 |

`UNIT_STATE.field` は `TARGET_STATE.field` の部分集合（`IS_ALIVE` / `HP_RATIO` / `ATTRIBUTE` / `POSITION_ROW` / `POSITION_COLUMN` / `RESOURCE_AP` / `RESOURCE_PP` / `RESOURCE_EX_GAUGE`）とする。ダメージ解決時点（`domain/battle/combat`）ではCatalogの `unitDefinitions` を引けないため、`UNIT_TYPE` / `ROLE` と、状態異常追跡を要する `HAS_STATUS` は受理しない（受理しても評価できない「効かない定義」を作らないため）。`ATTRIBUTE`は`TARGET_STATE.field`と同じくメイン属性・サブ属性への存在量化として評価する（R-ATR-04、Issue #687）。

```yaml
kind: APPLY_DAMAGE_MOD
payload:
  direction: INCOMING
  damageType: null
  formula: { kind: CONSTANT, value: -0.3 }
  condition:
    kind: UNIT_STATE
    unit: EFFECT_OWNER
    field: HP_RATIO
    op: GTE
    value: 0.65
  stacking: { mode: STACKABLE }
  duration:
    timeLimit: { unit: BATTLE, count: 1 }
```

production例:

- `SKL_KEI_JACKKNIFE_PS1`「自身のHPが最大HPの65%以上の場合にのみ被ダメージを30%減少」→ 上のYAMLそのもの
- `SKL_AOI_ELEGANT_PS2`／`SKL_OLGA_VETERAN_AS2`「Xを所持している敵から受ける攻撃の被ダメージを減少」→ `UNIT_HAS_MARKER` + `unit: OPPONENT`
- `SKL_JULIE_SNOW_PS1`「自分よりもHP割合が高い相手から攻撃された場合にのみ」→ `HP_RATIO_COMPARISON` `left: OPPONENT`, `op: GT`, `right: EFFECT_OWNER`, `evaluation: ATTACK_START`（攻撃開始時の比較をその攻撃の全ヒットへ固定する、SR-318）
- `SKL_KOTOHA_REBEL_PS2`「対象のHP割合が自身より低い敵に対してのみ与ダメージが10%増加」→ `HP_RATIO_COMPARISON` `left: OPPONENT`, `op: LT`, `right: EFFECT_OWNER`

`HP_RATIO_COMPARISON.evaluation`（任意、`ATTACK_START`）は比べるHP割合の時点を表す。省略時はヒットごとに現在のHP割合を比べる。`ATTACK_START` は攻撃開始時点（その攻撃の最初の適用を始める直前）の両者のHP割合を比べ、同じ攻撃の途中で被弾・回復してHP割合が逆転しても判定し直さない（`R-DMG-04`）。攻撃単位を持たない経路（攻撃スコープ外の単発解決）では現在のHP割合で比べる。他のHP条件を一律に開始時固定にはしないため、原文が攻撃単位の判定である定義にだけ付ける。

#### `damageThreshold`（`R-DMG-07`）

「現在HPのX%を**超える**ダメージのみ軽減する」のような、入射ダメージの大きさで適用可否が決まる被ダメージ補正を表す。構造・比較演算子は `APPLY_STATUS` の [`damageThreshold`](#damagethreshold) と同じで、`formula` の評価対象は補正の保持者自身（`source: TARGET` が保持者=被弾側を指す）。判定素材・合成・消費の規則は `R-DMG-07` を正本とする。

- `direction: OUTGOING` への宣言はCatalogロード時に拒否する — 判定素材の「確定した入射ダメージ」は被弾側のヒットにしか存在しない。
- この補正は `R-DMG-04` の通常合成に参加せず、`DamageCalculated` の `incomingDamageMultiplier` にも現れない（`finalDamage` が軽減後の値を持つ）。
- `duration.consumption {kind: INCOMING_HIT}` と組み合わせた場合、消費は軽減を実際に適用したヒットでだけ起きる（`R-DMG-07` #6）。

```yaml
kind: APPLY_DAMAGE_MOD
payload:
  direction: INCOMING
  damageType: null
  formula: { kind: CONSTANT, value: -0.5 }
  damageThreshold:
    op: GT
    formula: { kind: CURRENT_HP_RATIO, source: { kind: TARGET }, ratio: 0.2 }
  stacking: { mode: STACKABLE }
  duration:
    timeLimit: { unit: BATTLE, count: 1 }
    consumption: { kind: INCOMING_HIT, maxCount: 3 }
```

### APPLY_HEALING_MOD

Issue #44 G-01。`APPLY_DAMAGE_MOD` の回復量版。`damageType` を持たない点のみ異なる（回復は種別を持たない）。

```yaml
kind: APPLY_HEALING_MOD
payload:
  direction: INCOMING
  formula:
    kind: CONSTANT
    value: -0.2
  stacking:
    mode: STACKABLE
  duration:
    timeLimit:
      unit: ACTION
      count: 1
      owner: EFFECT_SOURCE
    dispellable: true
```

| フィールド  | 型                 | 制約                                                           |
| ----------- | ------------------ | -------------------------------------------------------------- |
| `direction` | enum               | `OUTGOING`（自身が与える回復）/ `INCOMING`（自身が受ける回復） |
| `formula`   | FormulaDefinition  | 符号付き。増加は正、減少は負                                   |
| `stacking`  | object             | `STACKABLE` のみ                                               |
| `duration`  | DurationDefinition | —                                                              |

### APPLY_HEALING_LINK

`M7-005-HEAL-LINK`（Issue #229、R-HEAL-04）。保持者が得られる回復効果を、指定した割合だけ転送先へ移し替える継続効果（`AppliedEffect`）。production例は `SKL_ELENA_MOODMAKER_AS1`（私に任せて！）の「対象が得られる回復効果を100%自身に転送する」。`APPLY_DAMAGE_LINK`（`CAP_DAMAGE_LINK_STATE`、M8）とは方向（回復／被ダメージ）も配分規則（転送＝移し替え／リンク＝同量を追加発生）も異なる別kindである。

```yaml
kind: APPLY_HEALING_LINK
payload:
  transferTo:
    kind: SELF
  transferRate: 1
  duration:
    timeLimit:
      unit: ACTION
      count: 1
      owner: EFFECT_SOURCE
    dispellable: true
```

| フィールド     | 型                 | 必須 | 制約                                                                                                                   |
| -------------- | ------------------ | ---- | ---------------------------------------------------------------------------------------------------------------------- |
| `transferTo`   | TargetReference    | ✓    | 転送先。付与時点に解決して当該インスタンスへ固定する。実装済みは `SELF`（付与者自身）のみ                              |
| `transferRate` | number             | ✓    | 転送率。`0` 以上 `1` 以下。`1` が原文の「100%転送」                                                                    |
| `duration`     | DurationDefinition | ✓    | 「自身が1回行動を終えるまでの間」は `{unit: ACTION, count: 1, owner: EFFECT_SOURCE}`（R-EFF-04、既存の同一原文と同じ） |

`transferTo` はスキーマ上 `TargetReference` の全kindを取れるが、`heal-application-service.ts` が転送先として解決できるのは付与時点に確定する `SELF` だけである。`TRIGGER_SOURCE`/`TRIGGER_TARGET`/`BINDING`/`LAST_ACTION_TARGETS`/`LAST_DAMAGED_TARGETS` は「付与は成功するが転送先が決まらない」silent partial implementationになるため、`APPLY_CONTINUOUS_HEAL` の未対応 `timing` と同じくCatalogロード時点で `UNSUPPORTED_HEALING_LINK_TRANSFER_TARGET` として拒否する。

### MODIFY_RESOURCE

```yaml
kind: MODIFY_RESOURCE
payload:
  resource: PP
  operation: ADD
  formula:
    kind: CONSTANT
    value: -2
  bounds:
    min: 0
    max: CURRENT_MAX
```

| フィールド | 型                 | 制約                                                                                                                                                                                                     |
| ---------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `resource` | enum               | `AP` / `PP` / `EX_GAUGE` / `HP`。`HP`はM7-002（Issue #185、HP_DIRECT_COST）で追加し、防御力・会心などの通常ダメージ処理を経由せずHPを直接増減する                                                        |
| `bounds`   | object（optional） | `min`/`max`はCatalog作成者が任意の有限値を指定できるが、実行側は常に対象リソースの実際の可動域`0..currentMax`と交差させてから適用する（範囲外や空区間の指定でも実行時例外にはならず、静かにclampされる） |

| operation    | 意味                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ADD`        | 現在値へ加算。減算は負値                                                                                                                                                                                                                                                                                                                                                                                                             |
| `SET`        | 指定値にする                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `SET_TO_MAX` | 最大値にする                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `DISTRIBUTE` | 対象間で分配（M7-017／Issue #271で実装）。`formula`の評価結果は対象ごとの適用量ではなく**総量**であり、同一EffectStep内でこのEffectAction**参照**が実際に適用される対象数で等分した取り分を`ADD`と同じ規約で加算する（R-ACTN-02、端数は対象ごとに切り捨て＝R-NUM-02、余りは破棄）。同じEffectActionを1つのACTION stepから複数回参照した場合（R-SKL-06 #4）は各参照が独立に総量を分配する。`HEAL`の`distribution: EVEN`のリソース版。 |

自身のHPを消費するスキルコスト（「自身の現在HPのX%を消費する」）は、`SELF` への `MODIFY_RESOURCE(resource: HP, operation: ADD)` で表す。自傷の `DAMAGE` で表すと与ダメージ・被ダメージ補正、シールド、回避の判定を受け、消費量が変わる（SR-332）。HPを減らした量は同じEffectSequenceの `HP_CONSUMED_RATIO` が読む。

### MODIFY_RESOURCE_CAPACITY

Issue #44 G-09。`MODIFY_RESOURCE` は現在値の一回限りの加減算だが、`MODIFY_RESOURCE_CAPACITY` は最大値そのものを変更し、`duration` を持つ。

```yaml
kind: MODIFY_RESOURCE_CAPACITY
payload:
  resource: AP
  operation: ADD
  formula:
    kind: CONSTANT
    value: 1
  duration:
    timeLimit:
      unit: BATTLE
      count: 1
    dispellable: false
```

| フィールド     | 型                 | 制約                                                                                                                                                                                                                                                                                                |
| -------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `resource`     | enum               | `AP` / `PP` / `EX_GAUGE` / `HP`。Mapperは`MODIFY_RESOURCE`と同じ共通`ResourceKind`（`HP`含む）を受理する。M7-002A（Issue #255）のEngine実装もこの4種すべてを対象にした — `AP`/`PP`/`EX_GAUGE`は`BattleUnit`のゲージ最大値を、`HP`は`MAXIMUM_HP`戦闘中ステータス（HPゲージの上限そのもの）を変更する |
| `operation`    | enum               | `ADD` / `SET`。`SET_TO_MAX` と `DISTRIBUTE` は上限変更に意味を持たないため許可しない。有効な`SET`が複数ある場合は付与順で後のものが基準を置き換え、`ADD`はその結果へ合算する（R-ACTN-03）                                                                                                           |
| `formula`      | FormulaDefinition  | 変更量。`APPLY_STAT_MOD`と同じ評価規約で付与時点に一度だけ評価する                                                                                                                                                                                                                                  |
| `duration`     | DurationDefinition | 恒久的な上限変更は `timeLimit.unit: BATTLE, count: 1, dispellable: false` で表す                                                                                                                                                                                                                    |
| `raiseCurrent` | `true`（省略可）   | 付与で上限が実際に増えた分だけ現在値も増やす（`07_戦闘ルール詳細.md` R-ACTN-03）。`resource: HP`（最大HPの上昇は宣言の有無によらず変更直前のHP割合を維持する — R-ACTN-03「最大HPの上昇」）と `operation: SET` には宣言できない。`false` は受理しない                                                |

### APPLY_RESOURCE_GAIN_MOD

G-05（Issue #44、実装: M7-002/Issue #185）。リソース「獲得量」自体（R-ACT-03のAP/PP消費起因のEXゲージ増加）を一定期間割合で増減させる継続効果。`APPLY_STAT_MOD`と同じ評価規約で`rateDelta`を付与時点に一度だけ評価し、結果を符号付き倍率として`AppliedEffect.magnitude`へ保持する。

```yaml
kind: APPLY_RESOURCE_GAIN_MOD
payload:
  resource: EX_GAUGE
  gainSources: [AS] # 省略時は全経路
  rateDelta:
    kind: CONSTANT
    value: -0.5
  stacking:
    mode: STACKABLE
  duration:
    dispellable: true
```

| フィールド    | 型                 | 制約                                                                                                                                                                                                                                                                                                     |
| ------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `resource`    | enum               | `EX_GAUGE`固定。合成経路（`composeResourceGainRate`／`increaseExGauge`呼び出し側）がEXゲージ増加だけを対象にするため、AP/PP/HPは受理しない（獲得イベント自体が存在せず合成先を持たないため）                                                                                                             |
| `rateDelta`   | FormulaDefinition  | 符号付き倍率（例: `+0.5`＝+50%）。付与時点で一度だけ評価する                                                                                                                                                                                                                                             |
| `gainSources` | enum[]（省略可）   | 補正を掛ける獲得経路。`AS`（AS使用）・`PS`（PS発動）・`WAIT`（AP消費を伴う待機。通常・気絶中・凍結中を含む）の部分集合。省略時は全経路。空配列・重複・未知の値は拒否する。原文が「アクティブスキルの使用で獲得するEXゲージ」のように経路を限る補正を `[AS]` で表す（`ACT_FEE_ORGANIZER_PS2_EX_GAIN_UP`） |
| `stacking`    | object             | `STACKABLE`／`NON_STACKABLE`。`STACKABLE`は保持している全インスタンスの`rateDelta`を合算し、`NON_STACKABLE`は`gainSources`まで同じものの中で最も強い1件だけを合算に含める                                                                                                                                |
| `duration`    | DurationDefinition | —                                                                                                                                                                                                                                                                                                        |

`MODIFY_RESOURCE`の一回限りの加減算には適用しない。合成後の倍率は下限を持たない（`-50%`のModifierを3個以上重ねると`-150%`のように`-100%`を下回りうる。R-FRM-03は同一UnitDefinitionの複数編成を許可するためproduction Catalogでも到達可能）が、`increaseExGauge`（`action-resolution-shared.ts`）は`amount * (1 + rate)`の結果を0で floor してから適用するため、既存のEXゲージを減少させることはない（獲得量が0になるだけ）。

### APPLY_SKILL_POWER_MOD

`07_戦闘ルール詳細.md` R-DMG-08。保持者が攻撃側になる`SKILL_POWER`ダメージのスキル威力を割合で増減させる継続効果。`rateDelta`を付与時点に一度だけ評価し、結果を符号付き割合として`AppliedEffect.magnitude`へ保持する。`APPLY_DAMAGE_MOD`（R-DMG-04）と違い他の補正と加算せず、インスタンスごとの`max(0, 1 + rateDelta)`を乗算する。

```yaml
kind: APPLY_SKILL_POWER_MOD
payload:
  rateDelta:
    kind: CONSTANT
    value: -0.75
  stacking:
    mode: STACKABLE
  duration:
    dispellable: true
    timeLimit:
      unit: ACTION
      count: 1
      owner: BATTLE
      countGrantAction: true
```

| フィールド  | 型                 | 制約                                                                                                                                |
| ----------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `rateDelta` | FormulaDefinition  | 符号付き割合（例: `-0.75`＝威力75%低下）。付与時点で一度だけ評価する                                                                |
| `stacking`  | object             | `STACKABLE`のみ許可。保持している全インスタンスを乗算する（重複なしグループの最強選択は不要）                                       |
| `duration`  | DurationDefinition | 「この行動内」は`timeLimit { unit: ACTION, count: 1, owner: BATTLE, countGrantAction: true }`で表す（付与した行動の完了で失効する） |

適用は`formula.kind: SKILL_POWER`のダメージ（追撃を含む）に限り、HP割合などそれ以外のFormula・サブユニット追加ダメージ・反射・継続ダメージ・回復には掛からない。効果分類は`rateDelta`の符号で決まり（負ならデバフ）、`DAMAGE_MOD`には含まれない。

### APPLY_SHIELD_DAMAGE_MOD

`07_戦闘ルール詳細.md` R-SHD-04（Issue #914）。保持者のシールドが受けるダメージを割合で増減させる継続効果。`formula`を付与時点に一度だけ評価し、結果を符号付き割合として`AppliedEffect.magnitude`へ保持する。保持者（防御側）だけが持ち、攻撃側に付与しても効果はない。

```yaml
kind: APPLY_SHIELD_DAMAGE_MOD
payload:
  formula:
    kind: CONSTANT
    value: 0.2
  stacking:
    mode: NON_STACKABLE
  duration:
    dispellable: true
    timeLimit:
      unit: BATTLE
      count: 1
```

| フィールド | 型                 | 制約                                                                                                                                            |
| ---------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `formula`  | FormulaDefinition  | 符号付き割合（正で増加・負で減少）。付与時点で一度だけ評価する                                                                                  |
| `stacking` | object             | `mode`は`STACKABLE` / `NON_STACKABLE`。`NON_STACKABLE`は同じ`EffectKindKey`の最強1件だけを合算に含める（R-EFF-05）。重複上限（`max`）は持たない |
| `duration` | DurationDefinition | —                                                                                                                                               |

倍率は有効な補正の合算 `max(0, 1 + Σ formula)` で、HP・サブユニットへのダメージには掛からない。効果分類は正ならデバフ・負ならバフで、`DAMAGE_MOD`には含まれない。

### APPLY_SKILL_POWER_BONUS

`07_戦闘ルール詳細.md` R-DMG-08 #9〜#11。保持者が攻撃側になる`SKILL_POWER`ダメージのスキル威力の**数値**へ加算する継続効果。`powerDelta`を付与時点に一度だけ評価し、結果を`AppliedEffect.magnitude`へ保持する。スキルごとに威力が違うため、割合の`APPLY_SKILL_POWER_MOD`では同じ効果を表せない。

```yaml
kind: APPLY_SKILL_POWER_BONUS
payload:
  powerDelta:
    kind: CONSTANT
    value: 0.075
  stacking:
    mode: STACKABLE
  duration:
    dispellable: true
    timeLimit:
      unit: TURN
      count: 1
      countGrantTurn: true
```

| フィールド   | 型                 | 制約                                                                                                                |
| ------------ | ------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `powerDelta` | FormulaDefinition  | Catalogの`power`と同じ尺度の加算値（wikiの「スキル威力を7.5上昇」は`0.075`）。付与時点で一度だけ評価する            |
| `stacking`   | object             | `STACKABLE`のみ許可。保持している全インスタンスを合計する                                                           |
| `duration`   | DurationDefinition | 「1ターンの間」は`timeLimit { unit: TURN, count: 1, countGrantTurn: true }`で表す（付与したターンの終了で失効する） |

補正後のスキル威力は`max(0, power + Σ powerDelta) × Π max(0, 1 + rateDelta)`（加算を先、`APPLY_SKILL_POWER_MOD`の乗算を後）。`power`と全`powerDelta`は10進で合計し、0以上に制限してから一度だけ数値へ変換する（R-NUM-02）。適用範囲・効果分類は`APPLY_SKILL_POWER_MOD`と同じで、多段攻撃の各ヒット・追撃・PSの反撃にも乗る。

### APPLY_STATUS

```yaml
kind: APPLY_STATUS
payload:
  status: STUN
  duration:
    timeLimit:
      unit: ACTION
      count: 2
    dispellable: true
```

`status` 候補:

- `STUN`
- `FREEZE`
- `BLIND`
- `STEALTH`
- `EVASION`
- `DAMAGE_IMMUNITY`
- `CRITICAL_GUARANTEE`
- `CRITICAL_PREVENTION`
- `GUARANTEED_HIT`
- `HIT_EVASION`
- `CONFUSION`
- `DAMAGE_TO_HEAL`
- `ATTRACTION`

凍結のダメージ解除倍率は status payload に保持する。スキルに具体の倍率が記載されていない場合は `damageAmplificationOnBreak: 0.5` を既定値として生成する。

```yaml
kind: APPLY_STATUS
payload:
  status: FREEZE
  duration:
    timeLimit:
      unit: ACTION
      count: 1
    dispellable: true
  damageAmplificationOnBreak: 0.5
```

回避は `APPLY_STATUS` の `EVASION` / `HIT_EVASION` として表す。両者は同じ「特別な回避効果」であり、判定（R-HIT-02）もヒット数の消費（R-HIT-04）も同一に扱う。確率と対象攻撃種別は status payload に、ヒット数制限は `duration.consumption`（`kind: INCOMING_HIT`、`maxCount` がヒット数）に保持する。

必中は `APPLY_STATUS` の `GUARANTEED_HIT` として表す（R-HIT-05）。保持者の攻撃を、攻撃側定義の `accuracy.mode` に関わらず必中として扱う。被効果側の絞り込み（`appliesTo`）やダメージ側のfield（`damageThreshold`/`damageAmplificationOnBreak`）は解釈しない — 指定された定義はCatalogロードではなくresolverが明示的に拒否する。

誘引（`R-TGT-14`）は `APPLY_STATUS` の `ATTRACTION` として表す。引き付けるスキルの数を `duration.consumption`（`kind: ATTRACTED_SKILL`）に書く。

```yaml
kind: APPLY_STATUS
payload:
  status: ATTRACTION
  duration:
    consumption:
      kind: ATTRACTED_SKILL
      maxCount: 2
    dispellable: true
    linkedEffectGroupId: LINK_ATTRACTION
    linkedEffectGroupRole: PARENT
    linkedEffectGroupScope: HOLDER
```

`ATTRACTION` は `ATTRACTED_SKILL` の消費だけで終わる。`timeLimit`・`expiration`・`probability` の併記、`SKILL_USE` 系の連動範囲（付け直しでインスタンスを作り直さないため）、`ATTRACTION` 以外での `ATTRACTED_SKILL` の使用は、Catalogロード時に拒否する。

混乱・幻惑は `APPLY_STATUS` の `CONFUSION` / `DAMAGE_TO_HEAL` として表す（R-CFS-01／R-CFS-02／R-DTH-01、`DMG-009`／Issue #193）。どちらも**保持者の攻撃**に働き、数値は専用の宣言に保持する。`CONFUSION` は `confusion` を、`DAMAGE_TO_HEAL` は `damageToHeal` を必須とし、対応しない `status` へ宣言するとCatalogロード時点で拒否する（既定値でfallbackすると「混乱しているのにダメージが変わらない」近似へ黙って退行するため）。被効果側の絞り込み（`appliesTo`）・ダメージ側のfield（`damageThreshold`/`damageAmplificationOnBreak`）・1未満の `probability` はいずれも解釈しないため、指定された定義はresolverが明示的に拒否する。解除カテゴリはどちらも `DEBUFF` だけで `STATUS` は付かない — `戦闘システム.md`「3. 状態異常について」が列挙する定義済み状態異常に混乱・幻惑は含まれないためである（`CRITICAL_PREVENTION` と同じ扱い）。

```yaml
kind: APPLY_STATUS
payload:
  status: CONFUSION
  duration:
    timeLimit:
      unit: ACTION
      count: 1
    dispellable: true
  confusion:
    damageReductionRate: 0.3
    lowAttackBaseDamageRate: 0.1
```

| フィールド                | 型     | 制約                                                                                                                |
| ------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------- |
| `damageReductionRate`     | number | `[0, 1]`。混乱倍率が `1 - damageReductionRate` になる（R-CFS-02）。raw原文「この際のダメージは30%減少する」＝ `0.3` |
| `lowAttackBaseDamageRate` | number | `[0, 1]`。攻撃力が実効防御力以下のとき基礎ダメージへ使う攻撃力の割合。raw原文「攻撃力×10%の値を使用し」＝ `0.1`     |

```yaml
kind: APPLY_STATUS
payload:
  status: DAMAGE_TO_HEAL
  duration:
    timeLimit:
      unit: ACTION
      count: 1
    dispellable: true
  damageToHeal:
    healRate: 0.7
```

| フィールド | 型     | 制約                                                                                       |
| ---------- | ------ | ------------------------------------------------------------------------------------------ |
| `healRate` | number | 0以上。本来のダメージ量に対する回復量の割合。raw原文「本来ダメージ値の70％となる」＝ `0.7` |

会心保証・会心不可は `APPLY_STATUS` の `CRITICAL_GUARANTEE` / `CRITICAL_PREVENTION` として表す（R-CRT-03）。`GUARANTEED_HIT` と同じく**保持者の攻撃**に働き、攻撃側定義の `critical.mode` に関わらずその攻撃を会心確定／会心不可として扱う（防御側が保持していても、その対象へ向かう攻撃の会心は変わらない）。両方を保持する場合は会心不可が勝つ。解除カテゴリは会心保証が `BUFF`、会心不可が `DEBUFF`（定義済みの状態異常ではないため `STATUS` は付かない）。被効果側の絞り込み（`appliesTo`）・ダメージ側のfield（`damageThreshold`/`damageAmplificationOnBreak`）・1未満の `probability` はいずれも解釈しないため、指定された定義はresolverが明示的に拒否する。

```yaml
kind: APPLY_STATUS
payload:
  status: EVASION
  duration:
    timeLimit:
      unit: ACTION
      count: 1
    consumption:
      kind: INCOMING_HIT
      maxCount: 1
    dispellable: true
  probability: 1.0
  appliesTo:
    incomingActionKinds:
      - DAMAGE
```

Issue #44 G-06。`DAMAGE_IMMUNITY` は既定では受けたダメージ量にかかわらず無効化するが、`damageThreshold` を指定すると、無効化するかどうかを入射ダメージ量の比較で切り替えられる。`op` は `ConditionDefinition.op`（`14_Catalog定義スキーマ.md` の [`op`](#op) 一覧）と同じ列挙を使う。`formula` の評価対象は被弾ユニット自身（`source: TARGET` がバリア保持者を指す）。

```yaml
kind: APPLY_STATUS
payload:
  status: DAMAGE_IMMUNITY
  duration:
    timeLimit:
      unit: ACTION
      count: 2
    consumption:
      kind: INCOMING_HIT
      maxCount: 2
    dispellable: true
  damageThreshold:
    op: GT
    formula:
      kind: CURRENT_HP_RATIO
      source:
        kind: TARGET
      ratio: 0.35
```

上記は「現在HPの35%を超える攻撃のみ2ヒットまで無効化する」（現在HPの35%以下の攻撃は素通しする、大技専用の壁）を表す。

| フィールド                | 型                | 制約                                      |
| ------------------------- | ----------------- | ----------------------------------------- |
| `damageThreshold.op`      | enum              | `ConditionDefinition.op` と同じ比較演算子 |
| `damageThreshold.formula` | FormulaDefinition | 入射ダメージ量と比較するしきい値          |

### EFFECT_IMMUNITY

```yaml
kind: EFFECT_IMMUNITY
payload:
  categories:
    - DEBUFF
  duration:
    timeLimit:
      unit: ACTION
      count: 1
    dispellable: true
  maxBlocks: null
```

| フィールド                  | 型                 | 制約                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `categories`                | enum[]             | `BUFF` / `DEBUFF` / `STATUS` / `MARKER` / `DAMAGE_MOD` / `SHIELD` / `SUBUNIT` / `SPECIFIC_EFFECT`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `effectActionDefinitionIds` | string[]           | `SPECIFIC_EFFECT` の場合に対象IDを指定。定義IDの完全一致で防ぎ、同じ `kindKey` の別定義は防がない                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `statusKinds`               | StatusKind[]       | `categories` が `STATUS` を含む場合だけ指定可能。省略時は `STATUS` カテゴリ全体（状態異常すべて）が対象。指定した場合はその状態異常種別だけへ免疫を絞り込む（M7-001B、Issue #243、`EFFECT_IMMUNITY_STATUS_GRANULARITY`、R-EFF-03、`CAP_SPECIFIC_IMMUNITY`）。値は`StatusKind`全体ではなく`STUN`/`FREEZE`/`BLIND`（R-STS-01により実行時に`STATUS`カテゴリへ分類される状態異常だけ、`effect-action-payload.ts`の`STATUS_AILMENT_KINDS`）に限る — `STEALTH`等それ以外を指定すると実行時の`STATUS`分類に一致せず免疫が無効になるため、Catalogロード時点で拒否する。`categories` が `STATUS` を含まない場合に指定するとCatalogロード時点で拒否する |
| `statKinds`                 | StatKind[]         | `categories` が `BUFF` または `DEBUFF` を含む場合だけ指定可能（1件以上）。指定すると、`BUFF`/`DEBUFF` での一致を「`APPLY_STAT_MOD` で `stat` が列挙に含まれる付与」へ絞り込む（R-EFF-03。例: 攻撃力バフだけを無効にする）。`DAMAGE_MOD` など他のkindは `BUFF`/`DEBUFF` に分類されても一致しない。状態異常が兼ねる `DEBUFF` 経由でも一致しないため、状態異常も拒否する場合は `STATUS` を併記する（`STATUS` 側の一致は `statKinds` で絞り込まない）。`BUFF`/`DEBUFF` のどちらも含まない場合に指定するとCatalogロード時点で拒否する                                                                                                              |
| `polarity`                  | enum               | 任意。`BUFF` / `DEBUFF`。この免疫効果自身の分類（R-EFF-03）。省略時は `BUFF`。原文が「〜を無効にするデバフ」と呼ぶ免疫は `DEBUFF` を宣言し、デバフ解除（`REMOVE_EFFECTS`）・デバフ無効・`TARGET_HAS_EFFECT` の照会でデバフとして扱わせる。`APPLY_DAMAGE_LINK.polarity` と同じ値集合だが、こちらは既定値を持つ（免疫はほぼすべて保持者を利するため）                                                                                                                                                                                                                                                                                           |
| `duration`                  | DurationDefinition | 省略時は即時効果として不正                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `maxBlocks`                 | integer/null       | null = 期間中は上限なし                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

`EFFECT_IMMUNITY` により付与を拒否した場合は `EffectApplicationRejected` を発行する（`08_ドメインイベント.md`「EffectApplicationRejected payload」）。

`SPECIFIC_EFFECT` の一致範囲は解除と異なる。`REMOVE_EFFECTS` は指定したIDと同じ `kindKey` の別定義由来の効果も解除するが、`EFFECT_IMMUNITY` は列挙したIDの付与だけを防ぐ。同じ種類の複数の定義を防ぐ場合は、それぞれのIDを列挙する。

### REMOVE_EFFECTS

Issue #44 G-04。`EFFECT_IMMUNITY` が将来の付与を一定期間ブロックするのに対し、`REMOVE_EFFECTS` は即時効果として、対象がその時点で保持している効果を解除する。「どの種類の効果を対象にするか」は同じ分類軸のため `categories` 列挙を `EFFECT_IMMUNITY` と共有する。

```yaml
kind: REMOVE_EFFECTS
payload:
  categories:
    - DEBUFF
```

| フィールド                  | 型       | 制約                                                                                                                        |
| --------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------- |
| `categories`                | enum[]   | `BUFF` / `DEBUFF` / `STATUS` / `DAMAGE_MOD` / `SHIELD` / `SUBUNIT` / `SPECIFIC_EFFECT`。1件以上（`MARKER`は不可、下記参照） |
| `effectActionDefinitionIds` | string[] | `SPECIFIC_EFFECT` の場合に対象IDを指定                                                                                      |
| `maxRemovals`               | integer? | 解除件数の上限（M7-001、`REMOVE_EFFECTS_COUNT_LIMIT`）。省略時は該当カテゴリの全件を解除する。1以上                         |
| `damageModDirections`       | enum[]?  | `OUTGOING` / `INCOMING`。`categories` が `BUFF` または `DEBUFF` を含む場合だけ指定できる。1件以上（下記参照）               |

`damageModDirections`（Issue #975）は、`BUFF`／`DEBUFF` での一致を `direction` が列挙に含まれる `APPLY_DAMAGE_MOD` だけに絞り込む（raw原文「与ダメージバフを全て解除」＝ `categories: [BUFF]`＋`damageModDirections: [OUTGOING]`）。カテゴリはどれか1つに当てはまれば一致する（OR）ため、`BUFF` だけでは攻撃力バフ・被ダメージ減少バフも、`DAMAGE_MOD` だけでは被ダメージ補正・与ダメージ減少デバフも解除してしまう。消費型（`NEXT_OUTGOING_ATTACK` など）や条件付きの補正も、`direction` が一致すれば解除する。`APPLY_SHIELD_DAMAGE_MOD` は `DAMAGE_MOD` ではないため対象外。他のカテゴリ（`SHIELD` など）と `SPECIFIC_EFFECT` での一致には影響しない。`BUFF`／`DEBUFF` を含まない宣言では黙って無視されるため、Catalogロード時点で拒否する（`EFFECT_IMMUNITY.statKinds` と同じ扱い）。

`duration` を持たない即時効果である点が `EFFECT_IMMUNITY` との違い。`Marker` の解除は `REMOVE_EFFECTS` の `categories` ではなく既存の `REMOVE_MARKER`（`markerId` 指定。M7-001で `count?`（解除スタック数の上限、省略時は全スタック解除）を追加）を使う。`REMOVE_EFFECTS` は `AppliedEffect` のみを走査するため、`categories` に `MARKER` を指定すると黙って no-op になる。これを避けるため、`REMOVE_EFFECTS` の `categories` は `MARKER` をCatalogロード時点で拒否する（`MARKER` は `EFFECT_IMMUNITY` 専用）。

M7-001（Issue #181）で `BUFF`（`REMOVE_BUFF_CATEGORY`）・`SHIELD`・`SUBUNIT`（`REMOVE_EFFECTS_CATEGORY_GAP`）を `categories` へ追加した。バフ/デバフ判定は R-EFF-05「バフは正の効果量、デバフは弱化量」に従い符号付き効果量から導き、状態異常（`STATUS`）は R-STS-01 により `DEBUFF` も兼ねる（`effect-category-classifier.ts`）。解除優先順が定義されていない場合の既定は付与順の古い順とする（R-EFF-02 #3）。

`SHIELD` は DMG-004（Issue #194）が `CAP_SHIELD` を、`SUBUNIT` は DMG-005（Issue #190）が `CAP_SUBUNIT` を `IMPLEMENTED` にしたため、どちらも実行時状態を持つ（`AppliedEffect.shield` / `AppliedEffect.subUnit`）。これを受けて M7-001A（Issue #242）が `effect-action-group-resolver.ts` の実行時拒否を解除し、両カテゴリは他のカテゴリと同じ `removeEffects` 経路でインスタンスごと解除される（シールドプールもサブユニット耐久力もインスタンス集合からの導出値のため、インスタンス除去がそのまま解除になる）。`MARKER` を `categories` に含める `REMOVE_EFFECTS`（直前の段落）だけはCatalogロード時点で拒否する。`MARKER` は `REMOVE_EFFECTS` が走査する `AppliedEffect` に原理的に含まれない（`MarkerState` は別モデル）ため、どれだけ実装が進んでも黙って no-op になる恒久的な誤りだからである。

### APPLY_DEATH_SURVIVAL

```yaml
kind: APPLY_DEATH_SURVIVAL
payload:
  trigger:
    lethalDamageOnly: true
  survivalHp:
    kind: CONSTANT
    value: 1
  healAfterSurvival:
    kind: MAX_HP_RATIO
    source: TARGET
    ratio: 0.65
  healTiming: ON_SURVIVAL
  duration:
    timeLimit:
      unit: BATTLE
      count: 1
    consumption:
      kind: LETHAL_DAMAGE
      maxCount: 1
    dispellable: true
```

| フィールド                 | 型                     | 制約                                           |
| -------------------------- | ---------------------- | ---------------------------------------------- |
| `trigger.lethalDamageOnly` | boolean                | 致死ダメージ時だけ消費する場合 true            |
| `survivalHp`               | FormulaDefinition      | 耐えた直後の最低HP。HP1耐えは `CONSTANT=1`     |
| `healAfterSurvival`        | FormulaDefinition/null | 耐えた後に回復する場合のみ指定                 |
| `healTiming`               | enum（省略可）         | `ON_SURVIVAL`（省略時）／`AFTER_ATTACK`        |
| `duration`                 | DurationDefinition     | 通常は `consumption.kind=LETHAL_DAMAGE` を持つ |

`DMG-006`（Issue #188、`R-INT-01` #5）で実行時へ配線した。実装するのは `trigger.lethalDamageOnly: true` だけであり（致死耐えはHPへ適用する量が確定した時点でのみ成立する）、`false` は `UNSUPPORTED_DEFENSIVE_INTERVENTION` としてCatalogロード時点で拒否する。`survivalHp` は致死ダメージを耐えるときに評価する。最初に耐えたときに元の `healAfterSurvival` の式を使用記録に保持し、`healTiming` が指定する回復時点で評価する。`AFTER_ATTACK` の回復式が `MAX_HP_RATIO` を使う場合、攻撃終了後の回復処理時点の最大HPを参照する。

`healTiming` は回復の時点を表す。`ON_SURVIVAL` は致死を耐えたヒットの直後、`AFTER_ATTACK` はそのヒットを含む攻撃（DAMAGE 1回）の終了後で、`healAfterSurvival` もその時点で評価する。どちらも1回の攻撃で1回だけ回復し、同じ攻撃の残りヒットで繰り返さない。原文が「全攻撃を終了してから」等と回復時点を明記する定義（`ACT_OLGA_VETERAN_PS2_DEATH_SURVIVAL`／`ACT_ROSIE_CAMPAIGN_PS2_DEATH_SURVIVAL`／`ACT_TATIANA_SAGE_PS1_DEATH_SURVIVAL`）だけが `AFTER_ATTACK` を宣言する。`healAfterSurvival: null` の定義に `healTiming` を書くとCatalogロード時に拒否する。

### APPLY_TARGET_REDIRECT

```yaml
kind: APPLY_TARGET_REDIRECT
payload:
  redirectTo:
    kind: SELF
  appliesTo:
    actionKinds:
      - DAMAGE
  duration:
    timeLimit:
      unit: ACTION
      count: 1
      owner: BATTLE
    dispellable: true
```

| フィールド              | 型                 | 制約                                                      |
| ----------------------- | ------------------ | --------------------------------------------------------- |
| `redirectTo`            | TargetReference    | 攻撃を引き寄せる対象。多くは `SELF`                       |
| `appliesTo.actionKinds` | enum[]             | `DAMAGE` / `DEBUFF` / `ANY`                               |
| `duration`              | DurationDefinition | 行動終了までなら `owner=BATTLE`, `unit=ACTION`, `count=1` |

`DMG-006`（Issue #188、`R-INT-01` #1）で実行時へ配線した。この効果は**攻撃側**が保持し（production定義の付与対象はいずれも `TRIGGER_SOURCE`、raw原文「攻撃してくる敵単体に対して…攻撃を自身に引き寄せ」）、`redirectTo` は付与時点で解決して効果インスタンスへ焼き込む。そのため実装するのは付与時点に確定する `SELF` だけであり、他の `kind` は `UNSUPPORTED_DEFENSIVE_INTERVENTION` としてCatalogロード時点で拒否する（`APPLY_HEALING_LINK.transferTo` と同じ制限）。

`appliesTo.actionKinds` も実装するのは `["DAMAGE"]` だけである。`R-INT-01` が介入の評価点として定めるのは `DamageWillBeApplied` の後だけで、デバフ付与のライフサイクルには介入の評価点自体が無いため、`DEBUFF` を含む宣言は「`EffectApplied` としては成功するが一度も作用しない」silent no-opになる（`ANY` も同じ理由で `DAMAGE` 以外には作用しない）。同じく `UNSUPPORTED_DEFENSIVE_INTERVENTION` として拒否し、デバフ側へ配線した時点で解除する。

### APPLY_COVER

```yaml
kind: APPLY_COVER
payload:
  coverer:
    kind: SELF
  damageShareRate: 1.0
  guardRate: 0.5
  appliesTo:
    actionKinds:
      - DAMAGE
  duration:
    timeLimit:
      unit: ACTION
      count: 1
      owner: BATTLE
    dispellable: true
```

| フィールド              | 型                 | 制約                                                      |
| ----------------------- | ------------------ | --------------------------------------------------------- |
| `coverer`               | TargetReference    | 肩代わりする対象                                          |
| `damageShareRate`       | number             | 肩代わりするダメージ割合。全肩代わりは `1.0`              |
| `guardRate`             | number             | 肩代わり時に軽減する割合。50%ガードは `0.5`               |
| `appliesTo.actionKinds` | enum[]             | `DAMAGE` / `ANY`                                          |
| `duration`              | DurationDefinition | 行動終了までなら `owner=BATTLE`, `unit=ACTION`, `count=1` |

`APPLY_TARGET_REDIRECT` と `APPLY_COVER` を同じ行動で付与する場合、redirect 後の攻撃対象に対して cover を評価する。

`DMG-006`（Issue #188、`R-INT-01` #2／`R-INT-02`）で実行時へ配線した。`APPLY_TARGET_REDIRECT` と同じく攻撃側が保持し、`coverer` は付与時点で解決するため実装するのは `SELF` だけ、`appliesTo.actionKinds` も同じ理由で `["DAMAGE"]` だけである。`damageShareRate` も実装するのは `1`（`R-INT-02` 第1項「防御側を肩代わり者へ変更する」）だけで、1未満は1ヒットのダメージを2体へ分割適用することになり `R-INT-02` が規定しない。どちらも外れる定義は `UNSUPPORTED_DEFENSIVE_INTERVENTION` としてCatalogロード時点で拒否する。`guardRate` は最終切り捨ての前に掛ける（`Q-DMG-01`）ため、肩代わり者が redirect 後の対象自身であっても軽減だけは成立する（`ACT_EVIE_ECO_PS1_COVER`）。

### APPLY_REFLECT

```yaml
kind: APPLY_REFLECT
payload:
  reflectTo:
    kind: TRIGGER_SOURCE
  formula:
    kind: DAMAGE_RECEIVED_RATIO
    sourceResult: LAST_DAMAGE_RECEIVED
    ratio: 0.5
  timing: AFTER_DAMAGE_APPLIED
  allowRecursiveReflect: false
  duration:
    timeLimit:
      unit: ACTION
      count: 1
    dispellable: true
```

| フィールド              | 型                 | 制約                                      |
| ----------------------- | ------------------ | ----------------------------------------- |
| `reflectTo`             | TargetReference    | 反撃・反射先。攻撃者なら `TRIGGER_SOURCE` |
| `formula`               | FormulaDefinition  | 反射ダメージ量                            |
| `timing`                | enum               | `AFTER_DAMAGE_APPLIED`                    |
| `allowRecursiveReflect` | boolean            | 通常 false                                |
| `duration`              | DurationDefinition | 省略時は即時反撃として扱わず不正          |

`DMG-006`（Issue #188、`R-INT-01` #4／`R-INT-03`）で実行時へ配線した。引き寄せ・肩代わりと違い、この効果は**防御側**（反射する側）が保持する。実装するのは `reflectTo: TRIGGER_SOURCE`（元ダメージの攻撃者）と `allowRecursiveReflect: false`（`R-INT-03` 第2項「反射からさらに反射を発生させない」）だけで、それ以外は `UNSUPPORTED_DEFENSIVE_INTERVENTION` としてCatalogロード時点で拒否する。`formula` は反射時点に評価し（production例は `DAMAGE_RECEIVED_RATIO`／`LAST_DAMAGE_RECEIVED` の75%）、`R-DMG-02` の切り捨て・最低1ダメージだけを適用する。

### APPLY_SHIELD

Issue #44 G-08。HPとは別枠のダメージ吸収プールを付与する。

```yaml
kind: APPLY_SHIELD
payload:
  formula:
    kind: STAT_RATIO
    source:
      kind: SKILL_SOURCE
    stat: ATTACK
    ratio: 0.45
  duration:
    timeLimit:
      unit: ACTION
      count: 2
      owner: EFFECT_TARGET
    dispellable: true
```

| フィールド   | 型                      | 制約                                                             |
| ------------ | ----------------------- | ---------------------------------------------------------------- |
| `formula`    | FormulaDefinition       | シールド量。R-NUM-02により付与直前に切り捨てて整数化する         |
| `duration`   | DurationDefinition      | シールドの残量が尽きる前でも失効しうる（`timeLimit` 経過で消滅） |
| `shieldType` | enum（`PHYSICAL`/`EN`） | 省略時はタイプなしシールド。DMG-004（Issue #194）で追加          |
| `decay`      | ShieldDecayDefinition   | 省略時は漸減しない。DMG-004（Issue #194）で追加                  |

#### shieldType（DMG-004、Issue #194）

R-SHD-01 のタイプ別プールを表す。`PHYSICAL`/`EN` を指定したシールドは同じダメージタイプのヒットだけを吸収し（R-SHD-02「対応しないタイプありシールドへダメージを適用しない」）、省略した場合はあらゆるダメージタイプを吸収するタイプなしシールドになる。production Catalog でタイプを明示するのは `ACT_LILY_SINGER_PS2_SHIELD`（raw原文「ENシールド」）だけである。

#### ShieldDecayDefinition（`SHIELD_DECAY_OVER_TIME`、DMG-004、Issue #194）

```yaml
decay:
  unit: ACTION
  ratio: 0.25
  owner: EFFECT_TARGET # 省略可
```

| フィールド | 型                                       | 制約                                                                       |
| ---------- | ---------------------------------------- | -------------------------------------------------------------------------- |
| `unit`     | enum（`ACTION` のみ）                    | 現状 `ACTION` だけを許可する                                               |
| `ratio`    | number                                   | `0 < ratio <= 1`。**付与時最大値**に対する1行動あたりの減少割合            |
| `owner`    | enum（`DurationTimeLimit.owner` と同じ） | 省略時 `EFFECT_TARGET`。「誰の行動で減らすか」を R-EFF-04 と同じ規約で解決 |

raw原文の例は `SKL_SHIRANA_LUCKY_EX`（薄暮の宵火）「シールドは1行動に付き最大値の25%減少する」。基準はその時点の残量ではなく付与時最大値であるため等差で減り、`ratio: 0.25` なら4行動でちょうど枯渇する。シールドを付与した行動そのものの完了では減らさず、ownerの次の行動完了から数える（R-SHD-01、Issue #829）。減少そのものは `ShieldConsumed`（`reason: DECAY`）として記録し、0になったインスタンスは `EffectExpired`（`reason: SHIELD_DEPLETED`）で失効する — 失効経路は時間制限（`TIME_LIMIT`）と共有するため、R-EFF-09 の `linkedEffectGroupId` カスケードと CombatStat 再計算も同じ振る舞いになる。

### APPLY_DAMAGE_LINK

`DMG-007`（Issue #187、R-INT-01 #3・R-LNK-01〜03）。保持者が**受けた**ダメージ（軽減後・シールド吸収前）の `linkRate` の割合を元の被害から差し引き、`linkTo` へ分配する継続効果（`AppliedEffect`）。総被害は元ダメージを超えない（`R-LNK-01`／`R-LNK-02`）。`APPLY_HEALING_LINK`（回復リンク）とは対象とする量（ダメージ／回復）が異なる別kindであり、どちらも保持者の分を減らして移し替える。

```yaml
kind: APPLY_DAMAGE_LINK
payload:
  linkTo:
    kind: SELF
  linkRate: 0.5
  polarity: BUFF
  duration:
    timeLimit:
      unit: ACTION
      count: 2
      owner: EFFECT_SOURCE
    dispellable: false
```

| フィールド | 型                 | 制約                                        |
| ---------- | ------------------ | ------------------------------------------- |
| `linkTo`   | TargetReference    | 実装済みは `SELF`（付与者自身）と `BINDING` |
| `linkRate` | number             | `0`以上`1`以下。`1` は元ダメージ全量の分配  |
| `polarity` | enum               | `BUFF` / `DEBUFF`。省略不可                 |
| `duration` | DurationDefinition | —                                           |

`polarity` が必須なのは、ダメージリンクが**同じkindのまま両向きに使われる**唯一の防御介入だからである。`APPLY_TARGET_REDIRECT`／`APPLY_COVER`（常に `DEBUFF`）や `APPLY_REFLECT`（常に `BUFF`）と違い、`ACT_CHIZURU_DOMESTIC_PS1_DAMAGE_LINK` は保持者（榊千鶴自身）の被ダメージを敵へ送るため保持者を利し、`ACT_DOROTHEA_PIONEER_PS1_LINK_TO_*` は敵2体へ付与して互いの被ダメージを増やす。`linkRate` は常に正のため `magnitude` の符号からは導けず、既定値を置くと向きを書き忘れた定義が黙って逆向きに分類され、`EFFECT_IMMUNITY` の拒否・`REMOVE_EFFECTS` の解除・`TARGET_HAS_EFFECT` の照会がすべて反対に働く（`APPLY_CONTINUOUS_DAMAGE.continuousDamageKind` と同じ「既定値を置かない」方針）。実データでは自陣・自身へ付与するリンクが `BUFF`、敵へ付与するリンクが `DEBUFF` になる。

保持者と付与者が別のユニットになるリンクでは `timeLimit.owner` に注意する。既定は `EFFECT_TARGET`（保持者自身の行動で減る）であり、`ACT_SUIRAN_CASINO_AS1_DAMAGE_LINK` のように味方全体へ付与しつつ付与者側の効果（2枚目のシールド）と同時に消滅させたい場合は、`owner: EFFECT_SOURCE` を明示して**親と同じ時計**へ揃える必要がある。省略すると素早い味方のリンクだけが親より先に失効する。

`linkTo` は付与時点に解決して `AppliedEffect.damageLink.linkToUnitId` へ焼き込む（`APPLY_HEALING_LINK.transferTo` と同じ「付与時snapshot」規約 — ダメージ適用時点にはTargetBindingもトリガーcontextも残っていない）。したがって実装済みなのは付与時点に高々1体へ確定できる参照だけである。

- `SELF`: 付与者自身。production 例は `ACT_SUIRAN_CASINO_AS1_DAMAGE_LINK`（味方が受けたダメージの50%を劉翠蘭自身へ）
- `BINDING`: **この効果アクションを使う EffectSequence** が宣言し、高々1体へ解決する TargetBinding。production 例は `ACT_DOROTHEA_PIONEER_PS1_LINK_TO_FARTHEST`／`ACT_DOROTHEA_PIONEER_PS1_LINK_TO_NEAREST`（互いを指す35%の相互リンク）と `ACT_CHIZURU_DOMESTIC_PS1_DAMAGE_LINK`（保持者は自身、リンク先は攻撃対象）

他のkindは `UNSUPPORTED_DEFENSIVE_INTERVENTION`、宣言のない（または複数体へ解決しうる）bindingを指す `BINDING` は `DAMAGE_LINK_UNBOUNDED_BINDING` として Catalog ロード時点で拒否する。`EffectActionDefinition` は自分の使われ方を知らないため、後者の検証は Skill／Memory 側から行う（`ACTIVATION_CONDITION_UNBOUNDED_REFERENCE` と同じ扱い）。

「元効果の消滅と同時にリンクも消滅する」（`SKL_SUIRAN_CASINO_AS1` の「2枚目の消滅と同時にダメージリンクも消滅する」）は `duration.linkedEffectGroupId`／`linkedEffectGroupRole` の親子連動（R-EFF-09）で表す。

### APPLY_SUBUNIT

```yaml
kind: APPLY_SUBUNIT
payload:
  durability:
    formula:
      kind: MAX_HP_RATIO
      source: { kind: SKILL_SOURCE }
      ratio: 0.35
  additionalDamage:
    formula:
      kind: SUBUNIT_ADDITIONAL_DAMAGE
      ownerAttack: CURRENT_ATTACK
      providerAttack: SOURCE_SNAPSHOT_ATTACK
      skillMultiplier: 0.312
      targetDefense: TARGET_CURRENT_DEFENSE
    damageType: EN
    debuff:
      effectActionDefinitionId: ACT_SHIRANA_SORA_AS1_SUBUNIT_SPEED_DOWN
  duration:
    dispellable: true
    timeLimit: { unit: ACTION, count: 3 }
```

`SUBUNIT_ADDITIONAL_DAMAGE` は追加ダメージの基礎値を表す。所持者の攻撃力が対象の防御力以上なら `付与者の攻撃力 × スキル倍率`（防御による減衰なし）、下回る場合だけ `サブユニット所持者の攻撃力 + 付与者の攻撃力 × スキル倍率 - 対象の防御力`（特殊減衰、Q-EFF-04）とする（Issue #704）。属性相性・与/被ダメージ補正・会心倍率はこのFormulaの外側で掛かる（R-DMG-10）。最終ダメージの丸めと最低1ダメージは通常のダメージ規則に従う。付与者の攻撃力（`providerAttack: SOURCE_SNAPSHOT_ATTACK`）は付与時点のスナップショットで、`AppliedEffect.snapshot` が保持する（継続ダメージの `sourceAttack` と同じ規約）。

| フィールド                    | 型                             | 意味                                                                                                                                                                                                                               |
| ----------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `durability.formula`          | Formula                        | 付与時の最大耐久力。R-NUM-02 で切り捨てた非負整数を最大値（`magnitude`）と初期残量の両方に置く                                                                                                                                     |
| `additionalDamage.formula`    | Formula                        | R-SUB-02 の追加ダメージ量。`SUBUNIT_ADDITIONAL_DAMAGE` を使う                                                                                                                                                                      |
| `additionalDamage.damageType` | enum（`PHYSICAL` / `EN`）      | 任意。追加ダメージ自身のダメージタイプで、R-SHD-02 のタイプありシールド選択に使う。省略時は**その追加ダメージの契機になった攻撃**（保持者が使ったDAMAGE EffectAction）のタイプを引き継ぐ。原文がタイプを明記する場合は必ず宣言する |
| `additionalDamage.debuff`     | `{ effectActionDefinitionId }` | 任意（`SUBUNIT_ADDITIONAL_DAMAGE_DEBUFF`）。追加ダメージに付随して同じ対象へ付与する `APPLY_STAT_MOD` 定義への参照。参照先が存在しない／`APPLY_STAT_MOD` でない場合はCatalogロード時点で拒否する                                   |
| `duration`                    | `DurationDefinition`           | 必須（`SUBUNIT_DURATION`）。サブユニット自身の存続期間。`timeLimit` なしは「耐久力が尽きるまで存続する」を表す                                                                                                                     |

`damageType` を任意にしたのは、raw原文が明示する定義（`ACT_SHIRANA_SORA_EX_SUBUNIT`／`AS1`・`ACT_OLGA_VETERAN_PS1_SUBUNIT`／`PS2` の「ENダメージを追加する」）と、書いていない定義（`ACT_NADYA_SUCCESSOR_*` の「ダメージを追加する」）を取り違えないためである。省略は「不明」ではなく「その攻撃と同じ種類のダメージ」という確定した意味を持つ。

`duration` は他の継続効果と同じく必須にする — 省略を許すと「期間を書き忘れた定義」と「期間を持たない定義」（`ACT_OLGA_VETERAN_PS2_SUBUNIT` の「カムラッドⅠ」）が区別できなくなるためである。耐久力が0になったインスタンスは `EffectExpired`（`reason: SUBUNIT_DEPLETED`）で失効し、失効経路は時間制限（`TIME_LIMIT`）と共有するため R-EFF-09 の `linkedEffectGroupId` カスケードと CombatStat 再計算も同じ振る舞いになる（`APPLY_SHIELD` の `SHIELD_DEPLETED` と同じ）。

### APPLY_ATTACK_DAMAGE_BONUS

R-DMG-06。保持者が行う `DAMAGE` EffectAction のあとに、実際に当てた対象ごとに1ヒットの**追加攻撃**を発生させるバフ（raw原文「攻撃時に攻撃力×15%のダメージを追加する」、production定義: `ACT_ELENA_MOODMAKER_EX_BONUS_DAMAGE`）。

```yaml
kind: APPLY_ATTACK_DAMAGE_BONUS
payload:
  formula:
    kind: STAT_RATIO
    source: { kind: SKILL_SOURCE }
    stat: ATTACK
    ratio: 0.15
  duration:
    dispellable: true
    timeLimit: { unit: BATTLE, count: 1 }
```

| フィールド | 型                   | 意味                                                                                                                                                                                          |
| ---------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `formula`  | Formula              | 追加攻撃1ヒット分のダメージ量。**付与時点に一度だけ**評価して `AppliedEffect.magnitude` へ焼き込む（R-DMG-06 #1）。`SKILL_SOURCE` は付与者を指すため、`source` には `SKILL_SOURCE` を宣言する |
| `duration` | `DurationDefinition` | 必須。追加攻撃が発生し続ける期間                                                                                                                                                              |

`stacking` フィールドは持たず常に重複可とする（`APPLY_FOLLOW_UP_ATTACK` と同じ規約。複数保持していればその数だけ追加攻撃が増える。`Q-CAT-EFF-16` の付与側ガードは置かない）。ダメージタイプは契機になった攻撃から継承するためpayloadに項を持たない。焼き込んだ値から R-DMG-10 の共通式でダメージを求める（R-DMG-06 #5）。

### APPLY_FOLLOW_UP_ATTACK

R-FUP-01（Issue #474）。保持者の次のAS/EXスキル使用の攻撃に相乗りする追撃バフ（raw原文「当該攻撃に威力Xのダメージ…を追加する」、production定義: `ACT_SUIRAN_CHAOS_PS3_FOLLOW_UP`／`ACT_CHIYURU_MAZE_PS2_FOLLOW_UP`／`ACT_FEE_ACTOR_PS1_FOLLOW_UP`）。

```yaml
kind: APPLY_FOLLOW_UP_ATTACK
payload:
  damage:
    damageType: EN
    formula:
      kind: SKILL_POWER
      power: 0.3588
  onHitEffect:
    effectActionDefinitionId: ACT_SUIRAN_CHAOS_PS3_SPEED_DOWN
  duration:
    dispellable: true
    consumption: { kind: NEXT_OUTGOING_ATTACK, maxCount: 1 }
```

| フィールド          | 型                               | 意味                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `damage.damageType` | enum（`PHYSICAL` / `EN`）        | 追撃のダメージタイプ                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `damage.formula`    | Formula                          | 追撃のスキル威力。**付与時点に一度だけ**、付与者の攻撃力 × 威力として評価し `AppliedEffect.magnitude` へ焼き込む（R-FUP-01 #7）。付与者を持たないMemoryからは付与できない                                                                                                                                                                                                                                                                                    |
| `onHitEffect`       | `{ effectActionDefinitionId }`   | 任意。`onHitEffects` に1件だけを書く場合の短縮形で、factoryが1件の `onHitEffects` へ正規化する。`onHitEffects` と同時には指定できない                                                                                                                                                                                                                                                                                                                        |
| `onHitEffects`      | `{ effectActionDefinitionId }[]` | 任意（1件以上、重複不可）。追撃ヒットが適用された対象へ**定義順に**付与する効果定義への参照。参照できるkindは `APPLY_STAT_MOD` / `APPLY_CONTINUOUS_DAMAGE` / `APPLY_DAMAGE_MOD` / `APPLY_MARKER`（`FOLLOW_UP_ON_HIT_EFFECT_KINDS`）。参照先が存在しない／対応外kindの場合はCatalogロード時点で拒否する（`SUBUNIT_ADDITIONAL_DAMAGE_DEBUFF` と同じ検証規約）。マーカーとその子効果（`linkedEffectGroupId`）を並べれば、R-EFF-09の連動グループとして付与される |
| `duration`          | `DurationDefinition`             | 必須。`consumption.kind: NEXT_OUTGOING_ATTACK` を必須とする — 「相乗りする攻撃」と「このバフを消費する攻撃」を構造的に同一へ保つため、他の期間表現はfactoryが拒否する                                                                                                                                                                                                                                                                                        |

`stacking` フィールドは持たず常に重複可とする（`APPLY_ATTACK_DAMAGE_BONUS` の追加攻撃と同じ規約。複数保持していればその数だけ追撃が増える）。`magnitude` に効果量としての意味は無い（0固定）— 追撃のダメージは付与時に焼き込まず、解決時に保持者のステータスで評価するためである。

### APPLY_MARKER

```yaml
kind: APPLY_MARKER
payload:
  markerId: MARKER_CURSE
  stack:
    policy: ADD
    max: 4
  duration:
    timeLimit:
      unit: BATTLE
      count: 1
    dispellable: false
```

| フィールド     | 型           | 制約                                            |
| -------------- | ------------ | ----------------------------------------------- |
| `markerId`     | string       | `MARKER_` prefix                                |
| `stack.policy` | enum         | `ADD` / `KEEP_EXISTING` / `REFRESH` / `REPLACE` |
| `stack.max`    | integer/null | null = 上限なし                                 |
| `decay`        | object       | 省略可。`MARKER_STACK_DECAY_OVER_TIME`（下記）  |

同じ`markerId`でも付与ごとに別の`MarkerState`（付与分）として保持し、`stack.max`は同じ保持者の付与分の合計で判定する（R-EFF-10）。`ADD`は付与分を追加し、`REFRESH`／`REPLACE`は保持する1つの付与分を作り直す。同じ`markerId`を`ADD`と`REFRESH`／`REPLACE`の両方で付与する定義は、どの付与分を作り直すかが決まらないためCatalogロード時に拒否する（`MIXED_MARKER_STACK_POLICY`、`REFRESH`／`REPLACE`側へ報告）。

#### MARKER_STACK_DECAY_OVER_TIME（Issue #674）

`APPLY_SHIELD.decay`（`SHIELD_DECAY_OVER_TIME`）と同じCOMPLETINGタイミングで、Markerのスタック数を行動ごとに一定数減らす宣言。

```yaml
kind: APPLY_MARKER
payload:
  markerId: MARKER_FIGHTING_SPIRIT
  stack:
    policy: ADD
    max: 8
  duration:
    dispellable: false
  decay:
    unit: ACTION
    amount: 1
```

| フィールド      | 型     | 必須 | 制約                                            |
| --------------- | ------ | ---- | ----------------------------------------------- |
| `unit`          | enum   | ✓    | `ACTION`のみ                                    |
| `amount`        | number | ✓    | 1以上の整数（1回あたりに減らすスタック数）      |
| `owner`         | enum   | —    | `DurationTimeLimit.owner`と同じ値集合・同じ既定 |
| `linkedEffects` | array  | —    | 省略可。`EffectActionDefinitionId`の配列        |

逓減は同じ保持者・同じ`markerId`の`decay`宣言付き付与分（`MarkerState.decayingStackCount`）から付与の古い順に`amount`スタック分を減らす。`decay`を宣言しない`APPLY_MARKER`（例: スキル側が付与する非逓減スタック）の付与分は逓減対象を持たず、巻き込まない。0になったインスタンスは`MarkerRemoved`（`reason: STACK_DECAY`）として除去する。

**`linkedEffects`（Issue #673レビュー対応）**: このMarkerが逓減で1スタック失うたびに、宣言した各`EffectActionDefinitionId`についても保持している中から1インスタンスだけを`EffectRemoved`（`reason: REMOVED`）で解除する（`REMOVE_EFFECTS`の`SPECIFIC_EFFECT`と同じ「付与順の先頭から件数指定」規則）。Markerの付与分に補正を紐づけるには`linkedEffectGroupScope: SKILL_USE`の親子連動（R-EFF-09）を使う — 逓減で消えた付与分の子だけが連動して失効する。production Catalogの「闘志」（`UNIT_HIIRO_FREEWOLF`・`MEM_FATHERS_AND_MY_WISH`）はこの親子連動で補正1組を各付与分へ紐づけ、`linkedEffects`は使わない。

除去側の一致判定（`effect-removal-service.ts`の`selectRemovableEffects`）は、`SPECIFIC_EFFECT`が名指しした`effectActionDefinitionId`自身だけでなく、定義に同じ`kindKey`を宣言した**他の**`EffectActionDefinition`由来のインスタンスも一致とする。比べるのは定義どうしの鍵であり、付与された重複なしのバフが持つ`BUFF:...`の鍵では比べない（別ユニットの同種バフまで解除してしまうため）。これにより、同じ「1スタック分のバフ」をユニット自身のスキル付与分とMemory付与分など複数の`EffectActionDefinition`（catalog-src生成が要求するディレクトリ内自己完結のため定義を分けざるを得ない場合）へ分散付与していても、`decay.linkedEffects`や`REMOVE_EFFECTS`はどちらの由来かを問わず正しく1個ずつ数える。`kindKey`未宣言の定義は`effectActionDefinitionId`自身が鍵になる（`DUPLICATE_ID`で一意）ため、この拡張は`kindKey`を明示的に共有しない既存の全`REMOVE_EFFECTS`宣言の挙動を変えない。

### COOLDOWN_MANIPULATION

Issue #129。他スキルのクールタイムを短縮・リセットする。`RESET` は対象スキルの残数を0にし、`REDUCE` は `amount` だけ減らす（0未満にはならない）。対象がREADY（未登録、または残数が既に0）の場合は残数不変のためno-opとし、`CooldownReduced`/`CooldownCompleted` を発行しない。設定scope（`R-SKL-04`「設定した行動・ターンでは減らさない」）の対象外の明示操作であり、対象スキルが今回の行動・ターンで設定されていても適用する。

```yaml
kind: COOLDOWN_MANIPULATION
payload:
  targetSkillDefinitionId: SKL_SAYA_BUNNY_AS1
  operation: RESET
```

```yaml
kind: COOLDOWN_MANIPULATION
payload:
  targetSkillDefinitionId: SKL_MERU_FLATSPIN_PS1
  operation: REDUCE
  amount: 1
```

| フィールド                | 型     | 必須     | 制約                                 |
| ------------------------- | ------ | -------- | ------------------------------------ |
| `targetSkillDefinitionId` | string | ✓        | `SKL_` prefix                        |
| `operation`               | enum   | ✓        | `RESET` / `REDUCE`                   |
| `amount`                  | number | 条件付き | `operation: REDUCE` の場合必須、>= 1 |

`targetSkillDefinitionId` の存在は Catalog 検証で拒否する（未定義のSkill IDへの参照）。加えて、対象スキルは操作元の`EffectAction`を保有するUnitと同じUnitが所有するスキルでなければならず、所有者が一致しない参照もCatalog検証で拒否する。

---

## FormulaDefinition

### 基本構造

```yaml
formula:
  kind: CONSTANT
  value: 0.2
```

Formula は数値を返す。戻り値が整数リソースやHPへ適用される場合は、適用側のルールで整数化する。

### kind 一覧

| kind                        | 追加フィールド                                                              | 意味                                                     |
| --------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------- |
| `CONSTANT`                  | `value`                                                                     | 固定値                                                   |
| `SKILL_POWER`               | `power`                                                                     | 攻撃力を基礎にしたスキル威力倍率                         |
| `SUBUNIT_ADDITIONAL_DAMAGE` | `ownerAttack`, `providerAttack`, `skillMultiplier`, `targetDefense`         | サブユニット追加ダメージ                                 |
| `STAT_RATIO`                | `source`, `stat`, `ratio`                                                   | 指定対象のstat×ratio                                     |
| `MAX_HP_RATIO`              | `source`, `ratio`                                                           | 最大HP×ratio                                             |
| `CURRENT_HP_RATIO`          | `source`, `ratio`                                                           | 現在HP×ratio                                             |
| `MISSING_HP_RATIO`          | `source`, `ratio`                                                           | 不足HP×ratio                                             |
| `LOST_HP_RATIO`             | `source`, `ratio`                                                           | 失ったHP×ratio                                           |
| `DAMAGE_DEALT_RATIO`        | `sourceResult`, `ratio`                                                     | 与えたダメージ×ratio（`sourceResult` で直前/合計を選択） |
| `DAMAGE_RECEIVED_RATIO`     | `sourceResult`, `ratio`                                                     | 受けたダメージ×ratio（`sourceResult` で直前/合計を選択） |
| `MARKER_COUNT_SCALE`        | `target`, `markerId`または`markerIds`, `perStack`, `max`                    | marker数×perStack（`markerIds`は合計）                   |
| `ALIVE_UNIT_COUNT_SCALE`    | `side`, `perUnit`, `max`                                                    | 生存数×perUnit                                           |
| `ALIVE_UNIT_RATIO`          | `side`, `ratio`                                                             | 生存数÷戦闘開始時の人数×ratio                            |
| `HP_CONSUMED_RATIO`         | `ratio`                                                                     | 同一sequenceで使用者自身が消費したHP×ratio               |
| `HP_RATIO_SCALE`            | `target`, `min`, `max`, `direction`, `lowerBoundRatio?`, `upperBoundRatio?` | HP割合でmin〜maxを線形補間                               |
| `SUM`                       | `formulas[]`                                                                | 合計                                                     |
| `PRODUCT`                   | `formulas[]`                                                                | 総乗（`DMG-002`／Issue #192で追加）                      |
| `MIN`                       | `formulas[]`                                                                | 最小                                                     |
| `MAX`                       | `formulas[]`                                                                | 最大                                                     |
| `CLAMP`                     | `formula`, `min`, `max`                                                     | 範囲制限                                                 |

### source

| kind             | 意味                           |
| ---------------- | ------------------------------ |
| `SKILL_SOURCE`   | Skill使用者                    |
| `TARGET`         | 現在action対象                 |
| `TRIGGER_SOURCE` | trigger source                 |
| `TRIGGER_TARGET` | trigger target                 |
| `TRIGGER_UNIT`   | 契機で `role` を務めたユニット |
| `BINDING`        | targetBindingIdで指定          |

### ALIVE_UNIT_RATIO（SR-056）

`side`（使用者から見た陣営、`ALIVE_UNIT_COUNT_SCALE` と同じ）の生存数を、その陣営の戦闘開始時の人数で割った値×`ratio`。戦闘不能ユニットは盤面に残るため、開始時の人数は戦闘不能を含む盤面の人数で数える。総力戦では全滅した過去の編成も同じ一覧に残るので、陣営ごとに出撃中（番号が最大）の編成だけで数える（控えは盤面に居ない、`R-TWR-03`）。複合戦術演習も同じ数え方とし、終了した編成（撤退を含む）は数えない（`R-CEX-04` #5）。人数0なら0。評価のたびに数え直すため、`damageModifiers` に置けば同じ攻撃の途中撃破も後続ヒットへ反映される。

ロージー（アーティスト）EX「生存中の敵の数が多いほどダメージが増加する（+100%まで）」は `damageModifiers: [{ kind: ALIVE_UNIT_RATIO, side: ENEMY, ratio: 1 }]` で倍率 `1 + n/N` を表す（N=3全員生存で2倍、1体撃破後は5/3倍）。敵6体前提の `perUnit` 換算（`ALIVE_UNIT_COUNT_SCALE`）は開始敵数が6でない盤面で上限に届かないため使わない。

### HP_CONSUMED_RATIO（SR-215）

同じ `EffectSequence` 解決で、使用者自身が `MODIFY_RESOURCE(resource: HP)` によって減らしたHPの合計×`ratio`。「HPを消費し、消費分×N%回復する」のように、消費前の現在HPから決まる量を消費後の効果で使う。消費stepを先に置き、この Formula を持つ効果を後に置く。EffectSequence解決の外（継続回復の発火など）では評価できず拒否する。使用者を持たない Memory からは参照できない（`R-MEM-04`）。

エレーナAS1「自身の現在HPの10%を消費し、最もHPの低い味方単体のHPを消費分×235%分回復する」は、`SELF` への `MODIFY_RESOURCE(HP, ADD, CURRENT_HP_RATIO(SKILL_SOURCE, -0.1))` の後に `HEAL(HP_CONSUMED_RATIO(2.35))` を置く。本人が回復対象でも、消費後に消費分×235%を回復する。

### HP_RATIO_SCALE（`DMG-002`／Issue #192、区間補間は Issue #680）

参照対象のHP割合で `min`〜`max` を線形補間する。raw原文の「HPが多い/少ないほど高い効果を発揮する（上限X）」をそのまま表す。

```yaml
kind: HP_RATIO_SCALE
target: { kind: TARGET }
min: 0
max: 2
direction: LOWER_HP_IS_MAX
```

| フィールド         | 型         | 制約                                                                            |
| ------------------ | ---------- | ------------------------------------------------------------------------------- |
| `target`           | source参照 | 上の「source」表と同じ（`TARGET` など）                                         |
| `min`              | number     | HP割合が `max` 側の反対端にあるときの値                                         |
| `max`              | number     | `direction` が示すHP端に到達したときの値                                        |
| `direction`        | enum       | `LOWER_HP_IS_MAX` / `HIGHER_HP_IS_MAX`                                          |
| `lowerBoundRatio?` | number     | `[0,1]`。補間区間の下端（Issue #680）。省略時 `0`                               |
| `upperBoundRatio?` | number     | `[0,1]`。補間区間の上端（Issue #680）。省略時 `1`、`lowerBoundRatio` 超過が必須 |

```text
hpRatio = clamp(対象の現在HP / 対象の最大HP, 0, 1)
normalizedHpRatio = (clamp(hpRatio, lowerBoundRatio, upperBoundRatio) - lowerBoundRatio)
                    / (upperBoundRatio - lowerBoundRatio)
LOWER_HP_IS_MAX  → min + (max - min) × (1 - normalizedHpRatio)
HIGHER_HP_IS_MAX → min + (max - min) × normalizedHpRatio
```

`min`/`max` の大小関係は問わない（`max` は「`direction` が示すHP端の値」であって上限値ではない）。被ダメージ減少のような負の補正は `min: 0`, `max: -0.5` のように書く。他のFormulaと同じく評価結果を丸めない（R-NUM-02の整数化は適用側の責務）。

`lowerBoundRatio`/`upperBoundRatio`（Issue #680）を省略すると `0`/`1` となり、従来通りHP割合の全域（0%〜100%）で補間する。raw表現が「HP10%〜40%の範囲でのみ連続的に変化する」のように0%/100%以外を起点・終点とする場合に指定する。区間外のHP割合は区間の近い側の端（`hpRatio`が`lowerBoundRatio`未満なら下端、`upperBoundRatio`超過なら上端）にクランプしてから区間内で0〜1へ正規化するため、区間外では常に`min`または`max`のどちらかの値になる。

production例:

- `SKL_MERU_SIRIUS_AS2`「敵のHPが少ないほどダメージが増加する(+200%まで)」→ `DAMAGE.damageModifiers` に `target: TARGET`, `0`〜`2`, `LOWER_HP_IS_MAX`
- `SKL_MEIYA_FATED_PS2`「攻撃対象のHPが多いほど高い効果を発揮する」→ `target: TRIGGER_TARGET`, `HIGHER_HP_IS_MAX`
- `SKL_MAO_COMMITTEE_PS2`「付与時の自身のHPが多いほど…被ダメージを最大50%減少」→ `APPLY_DAMAGE_MOD.formula` に `target: SKILL_SOURCE`, `0`〜`-0.5`, `HIGHER_HP_IS_MAX`

### PRODUCT（`DMG-002`／Issue #192）

`SUM` の乗算版。`formulas[]` の評価結果を、途中で丸めずに掛け合わせる。「基礎量 × (1 + 逓減倍率)」という形（`SKL_SENKA_CHRISTMAS_AS2`「威力35で回復する。対象のHPが少ないほど回復量が増加する（50%まで）」）を1つのFormulaで表すために追加した。

```yaml
kind: PRODUCT
formulas:
  - { kind: STAT_RATIO, source: { kind: SKILL_SOURCE }, stat: ATTACK, ratio: 0.35 }
  - kind: SUM
    formulas:
      - { kind: CONSTANT, value: 1 }
      - {
          kind: HP_RATIO_SCALE,
          target: { kind: TARGET },
          min: 0,
          max: 0.5,
          direction: LOWER_HP_IS_MAX,
        }
```

### sourceResult（`DAMAGE_DEALT_RATIO` / `DAMAGE_RECEIVED_RATIO`）

| 値                                  | 意味                                                                                     |
| ----------------------------------- | ---------------------------------------------------------------------------------------- |
| `LAST_DAMAGE_DEALT`                 | 直前に発生した `DAMAGE` 結果1件のみ                                                      |
| `LAST_DAMAGE_RECEIVED`              | 直前に受けた `DAMAGE` 結果1件のみ                                                        |
| `SUM_DAMAGE_DEALT`                  | 同一 `EffectSequence` 実行中にこれまで発生した `DAMAGE` 結果の合計（G-10、Issue #44）    |
| `SUM_DAMAGE_RECEIVED`               | 同一 `EffectSequence` 実行中にこれまで受けた `DAMAGE` 結果の合計                         |
| `TRIGGER_SKILL_USE_DAMAGE_DEALT`    | PSを発動させたスキル使用全体でPS所有者が与えた `DAMAGE` 結果の合計（PS専用、Issue #832） |
| `TRIGGER_SKILL_USE_DAMAGE_RECEIVED` | PSを発動させたスキル使用全体でPS所有者が受けた `DAMAGE` 結果の合計（PS専用、Issue #832） |

例: フルート EX「＃ぽよ・オア・トリート」の「与えたダメージの60%分自身のHPを回復する」は、列攻撃と条件付き追撃の合計与ダメージを参照する必要があるため `SUM_DAMAGE_DEALT` を使う。

```yaml
kind: DAMAGE_DEALT_RATIO
sourceResult: SUM_DAMAGE_DEALT
ratio: 0.6
```

#### `SUM_*` の集計スコープ（RES-003A／Issue #257）

`LAST_DAMAGE_*` は **1解決スコープ（=1行動）** の直前結果（R-SKL-08）だが、`SUM_*` は **1回の `EffectSequence` 解決** を単位に集計する。実行時の集計キーには、まさにその単位で採番される既存の `SkillUseId` を使う — AS/EX（`action-skill-use-resolver.ts`）、チャージ解放（`action-charge-resolver.ts`）、PS 自身の解決（`passive-activation-service.ts` の `activatePassiveCandidate`）がそれぞれ `nextSkillUseId()` で新規採番し、`scope: EFFECT_SEQUENCE` の `RuntimeCounter`（EFF-006）も同じキーを使う。

この分離により、**同じ行動中に PS 連鎖が与えたダメージは、そのスキル自身の累計へ混入しない**（PS の解決は別の `EffectSequence`＝別の `SkillUseId` に属するため）。raw 原文（例:「与えたダメージの70%分回復する」）が意図する「そのスキルが与えたダメージ」と一致する。

#### `TRIGGER_SKILL_USE_DAMAGE_*`（契機スキル使用の合計、Issue #832）

「受けたダメージの120%で反撃する」のような反撃PSは、契機になった最後の1ヒット（`LAST_DAMAGE_RECEIVED`）ではなく、**元の攻撃全体**で自身が受けた量を基礎にする。PS自身の `SUM_*` はPSの `SkillUseId` に属するため使えない。`TRIGGER_SKILL_USE_DAMAGE_*` は、PSの契機イベントが属するスキル使用の `SkillUseId` をキーに、PS所有者の与ダメージ・被ダメージ累計を読む。

- 値はいずれもシールド吸収・残HP制限前の計算ダメージ（`DamageCalculated.finalDamage`）の合計で、元スキルの全DAMAGE・全ヒット・その攻撃に属するサブユニット追加・追加攻撃・追撃を含む。本人以外への被害と、PS自身の反撃（別の `SkillUseId`）は含まない。
- AS/EXのFormula・step条件からの参照はCatalogロード時点で `TRIGGER_SKILL_USE_DAMAGE_REQUIRES_PS_SKILL` として拒否する。Memoryからの参照は他の `sourceResult` と同じく拒否する（R-MEM-04）。

**元のスキル使用の確定時点（A11-8、B27〜28）**　Formulaの `TRIGGER_SKILL_USE_DAMAGE_DEALT`・`TRIGGER_SKILL_USE_DAMAGE_RECEIVED` と、step条件の `TRIGGER_SKILL_USE_DAMAGE` には同じ規則を適用する。参照先の効果定義や入れ子の `stepCondition`・`BRANCH.condition` にだけ参照がある場合も、確定合計をPS全体の発動に必須とする。

1. **読込時**　各triggerの発行経路と通常の発動時点（R-ATM-01〜03）を照合する。元の `SkillUseId` があり、かつ発動直前までにその使用が完了または中断する経路が一つもないPS定義を拒否する。`UnitBeingAttacked` だけを契機とするPSは使用IDがあっても攻撃前に発動するため拒否する。成立可能な経路もある場合は読み込み、実際の経路で判定する。
2. **候補検出時**　元の使用IDがない場合や、元の使用が終わる前に発動する経路は候補から除外する。`DamageApplied` など効果処理中に検出し、通常の保留で完了・中断後に発動する候補は残す。この時点で途中累計を保存して使わない。
3. **発動直前**　採用した契機の使用IDに対応する合計が未確定ならPS全体を不発とする。PP・CT・同時枠を消費せず、確定待ちのために発動を延期しない。確定した合計が0なら数値0として使う。未確定を0や条件の `UNKNOWN` に置き換えない。

```yaml
# 例: ココロPS1「受けたダメージの120%分の反撃」（SKL_KOKORO_SPORTSDAY_PS1）
kind: DAMAGE_RECEIVED_RATIO
sourceResult: TRIGGER_SKILL_USE_DAMAGE_RECEIVED
ratio: 1.2
```

境界の扱いは次のとおり。

- まだ 1 件も `DAMAGE` 結果が確定していない `EffectSequence` では、空集合の合計として **0** を返す（「直前結果が存在しない」＝値そのものが無い `LAST_DAMAGE_*` とは異なり、合計は 0 として定義される）。DAMAGE step が対象 0 件に解決された場合でも、後続の `HEAL` は例外にならず 0 回復になる。
- MISS・対象不在などで適用されなかった `DAMAGE` 結果は 0 として加算する（R-SKL-08 の直前結果と同じ契約）。累計は 0 の加算で変化しないため、それまでの合計をそのまま保つ。
- `EffectSequence` の外（`continuous-heal-service.ts` の継続回復など）から評価される場合は `SUM_*` を `FormulaEvaluationContext` へ渡さず、`FormulaEvaluator` が `DomainValidationError` で明確に拒否する（暗黙の 0 にしない）。

### 例: 対象の現在HP90%、攻撃力150%上限

上限は増減をすべて掛けた後に掛かるため、`formula` の `MIN` ではなく `DAMAGE` の `damageCap` で表す（R-DMG-02 #5）。

```yaml
formula:
  kind: CURRENT_HP_RATIO
  source:
    kind: TARGET
  ratio: 0.9
critical:
  mode: PREVENTED
damageCap:
  kind: STAT_RATIO
  source:
    kind: SKILL_SOURCE
  stat: ATTACK
  ratio: 1.5
```

---

## ConditionDefinition

### 基本構造

```yaml
condition:
  kind: AND
  conditions:
    - kind: TARGET_STATE
      target:
        kind: BINDING
        targetBindingId: TGT_PRIMARY
      field: HP_RATIO
      op: LTE
      value: 0.3
    - kind: TARGET_HAS_MARKER
      target:
        kind: BINDING
        targetBindingId: TGT_PRIMARY
      markerId: MARKER_CURSE
```

### kind 一覧

| kind                       | 追加フィールド                                          | 意味                                                                                                                                                       |
| -------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TRUE`                     | なし                                                    | 常に成立                                                                                                                                                   |
| `AND`                      | `conditions[]`                                          | 全条件                                                                                                                                                     |
| `OR`                       | `conditions[]`                                          | いずれか                                                                                                                                                   |
| `NOT`                      | `condition`                                             | 否定                                                                                                                                                       |
| `TARGET_STATE`             | `target`, `field`, `op`, `value`                        | 対象状態比較                                                                                                                                               |
| `TARGET_HAS_MARKER`        | `target`, `markerId`または`markerIds`, `countCondition` | Marker所持（`markerIds`はいずれかの所持と合計）                                                                                                            |
| `EVENT_PAYLOAD`            | `field`, `op`, `value`                                  | trigger payload比較                                                                                                                                        |
| `DAMAGE_MAX_HP_RATIO`      | `field`, `op`, `value`                                  | trigger payloadの被弾量を被弾ユニットの最大HP比で比較（`R-PS-01`）                                                                                         |
| `HP_RATIO_CROSSED`         | `threshold`, `direction`                                | trigger payloadの変化前後のHPの最大HP比が閾値を上から下へ跨いだか（`R-PS-01`）                                                                             |
| `LAST_RESULT`              | `field`, `op`, `value`                                  | 直前結果比較                                                                                                                                               |
| `RUNTIME_COUNTER`          | `counter`, `op`, `value`, `modulo`                      | SkillRuntime等のcounter比較                                                                                                                                |
| `TURN_NUMBER`              | `op`, `value`, `modulo`                                 | ターン番号条件。複合戦術演習では編成内ターン数で評価する（R-CEX-03 #3）                                                                                    |
| `ALIVE_UNIT_COUNT`         | `side`, `excludeSelf`, `op`, `value`                    | 生存ユニット数の直接比較（G-03、Issue #44）                                                                                                                |
| `POSITION_RELATION`        | `target`, `relation`                                    | PS所有者から見た対象のFormation位置関係（M6、`TRIGGER_POSITION_RELATION`、Issue #144）                                                                     |
| `RESOLUTION_PHASE`         | `phase`, `negate`                                       | 現在のroot/ancestorイベントが属するBattle/Turn phase（M6、`TRIGGER_EXCLUSION_TIMING`、Issue #144）                                                         |
| `TARGET_SET_COUNT`         | `target`, `countOf`, `op`, `value`                      | 対象集合（`TargetReference`が解決する集合）の件数しきい値判定（RES-004集合条件、Issue #227）                                                               |
| `TARGET_EFFECT_COUNT`      | `target`, `categories`, `op`, `value`                   | `TARGET_HAS_EFFECT`の個数版。`op`は数値比較6種のみ（Issue #649、後述）                                                                                     |
| `SELF_MEMORY_EQUIPPED`     | `memoryDefinitionId`                                    | 自身（`owner`）を含む陣営の編成に指定メモリーが装備されているか（Issue #674）                                                                              |
| `ATTRIBUTE_ADVANTAGE`      | `target`                                                | 自身が`target`に対して有利属性か（`R-ATR-05`、Issue #762、後述）                                                                                           |
| `SELECTED_TARGET_STATE`    | `selector`, `field`, `op`, `value`                      | 評価時点に`selector`で選んだ対象の`TARGET_STATE`比較。PSの発動判定専用（`R-PS-09`、Issue #762、後述）                                                      |
| `TRIGGER_SKILL_USE_HIT`    | `target`                                                | 契機のスキル使用が`target`へ1ヒット以上命中したか。PSの発動判定専用（`R-PS-04`、Issue #831、後述）                                                         |
| `TRIGGER_SKILL_USE_TARGET` | `target`                                                | 契機のスキル使用が`target`へ実際にEffectActionを処理したか。PSの発動判定専用（`R-PS-04`、Issue #837、後述）                                                |
| `TRIGGER_SKILL_USE_DAMAGE` | `field`, `op`, `value`                                  | PS所有者が契機のスキル使用全体で与えた（`DEALT`）・受けた（`RECEIVED`）計算ダメージ合計の数値比較。PSのresolution step専用（`R-SKL-08`、Issue #832、後述） |
| `EVENT_UNIT`               | `role`, `relation`                                      | 契機で役割を務めたユニットと所有者の関係。発動条件専用（`R-HEAL-04`、後述）                                                                                |

`MARKER_COUNT_SCALE`・`MARKER_COUNT`（order）・`TARGET_HAS_MARKER`はいずれも、単一の`markerId`に代えて`markerIds`（1件以上、重複不可）を指定できる。両方の指定や、どちらも無い指定はCatalogロード時点で拒否する。`markerIds`を指定した場合、所持数は列挙したマーカーのスタック数の合計になる。`TARGET_HAS_MARKER`は、列挙したマーカーを1つも所持していなければ`countCondition`に関わらず不成立とする（単一`markerId`の不所持と同じ規約）。用途は寿命の違う同名マーカーを合算して数えることである — `MarkerState`はmarkerIdごとに1インスタンス・1 Durationしか持てないため（R-EFF-10）、寿命の違うスタックはmarkerIdを分けて付与し、所持数を問う側で合計する。

**Marker所持数の比較**: `TARGET_HAS_MARKER`・`UNIT_HAS_MARKER`・`HAS_MARKER`（filter）の`countCondition`は同じ制約に従う。

- `op`は数値比較の6種（`GT`／`GTE`／`LT`／`LTE`／`EQ`／`NEQ`）、`value`は0以上の整数だけを指定できる。
- いずれも所持を前提とする。所持していては成立し得ない`EQ 0`・`LT 0`・`LTE 0`・`LT 1`は定義の構築時に拒否する。未所持を条件にする場合は`NOT`で所持条件を否定する。
- 対象Markerを付与する`APPLY_MARKER`から分かる最大の所持数でも成立しない比較は、Catalogロード時に`MARKER_COUNT_CONDITION_NEVER_SATISFIED`で拒否する。最大の所持数は、`ADD`があればその`stack.max`の最大値（上限なしの`ADD`があれば検査しない）、`ADD`が無ければ1とし、`markerIds`では列挙したMarkerの分を合計する。

`SELF_MEMORY_EQUIPPED` は `SkillRuntime` の `counterUpdates[].trigger.condition` に限定する。所有者側のメモリー一覧を直接照合する。他の箇所への指定・未定義のメモリーIDは読み込み時に拒否する。

`ATTRIBUTE_ADVANTAGE`（`R-ATR-05`）は、条件を評価しているユニット自身から`target`への有利属性を、ダメージの属性倍率と同じ判定（防御側はメイン属性だけ、攻撃側はメインが有利でなければサブ属性で再判定）で問う。`TARGET_STATE.field: ATTRIBUTE`は対象のサブ属性も含む存在量化（`R-ATR-04`）のため、相性の代用にはならない。対象ごとに真偽が変わる条件として`TARGET_STATE`と同じスコープ表（後述「TARGET_HAS_EFFECT」節の表）に従う。

```yaml
condition:
  kind: ATTRIBUTE_ADVANTAGE
  target: { kind: BINDING, targetBindingId: TGT_ENEMY }
```

`SELECTED_TARGET_STATE`（`R-PS-09`）は、PSの発動判定（Skillの`triggers[].condition`／`counterUpdates[].trigger.condition`、PSの`activationCondition`）でだけ使える。評価時点でPS所有者を起点に`selector`を副作用なしに解決し（Stealthを消費しない）、選ばれたユニットのいずれかが`TARGET_STATE`と同じ`field`/`op`/`value`（fieldごとの`value`型も同じ）を満たせば成立、0件なら不成立とする。`selector`は`kind: SELECT`だけを受理し、TargetBindingを参照するfilter等は宣言できない（発動判定時点に解決済みbindingが無いため）。それ以外の配置（resolution step、AS/EXの`activationCondition`、効果の`expiration.conditions`・`duration.counterUpdates`）は`SELECTED_TARGET_STATE_REQUIRES_PS_TRIGGER`として、Memoryの評価文脈は`MEMORY_REQUIRES_SOURCE_UNIT`として拒否する。不成立なら発動しないため、PP消費・EXゲージ獲得・発動回数counterの更新は起きない — resolution内の`BRANCH`で効果だけを止める書き方と異なる点である。

```yaml
activationCondition:
  kind: SELECTED_TARGET_STATE
  selector: { kind: SELECT, side: ENEMY, count: 1, order: [FARTHEST] }
  field: ATTRIBUTE
  op: EQ
  value: CUTE
```

`TRIGGER_SKILL_USE_HIT`（`R-PS-04`）は、PSの契機イベントが属するスキル使用が`target`のいずれかへ1ヒット以上命中したかを問う。単位は`hitCondition`と同じで、元対象への `HitConfirmed` がなければ不成立になる（適用前の暗闇MISS・全ヒット回避は不成立、シールド全吸収・ダメージ無効は命中）。置けるのはPSの`triggers[].condition`と`activationCondition`だけで、`counterUpdates[].trigger.condition`・resolution step・AS/EXの`activationCondition`・効果の`expiration.conditions`/`duration.counterUpdates`は`TRIGGER_SKILL_USE_HIT_REQUIRES_PS_TRIGGER`として、Memoryの評価文脈は`MEMORY_REQUIRES_SOURCE_UNIT`として拒否する。「元の攻撃の先頭対象が回避した場合は発動しない」（`SKL_JULIE_SNOW_PS2`）を表す。

```yaml
activationCondition:
  kind: AND
  conditions:
    - {
        kind: TARGET_STATE,
        target: { kind: TRIGGER_PRIMARY_TARGET },
        field: IS_ALIVE,
        op: EQ,
        value: true,
      }
    - { kind: TRIGGER_SKILL_USE_HIT, target: { kind: TRIGGER_PRIMARY_TARGET } }
```

`TRIGGER_SKILL_USE_TARGET`（`R-PS-04`）は、PSの契機イベントが属するスキル使用が`target`のいずれかへ実際にEffectActionを処理したか（その使用の`EffectActionStarting`の対象に含まれるか）を問う。実行されなかった分岐の候補は含まない。契機がスキル使用に属さなければ不成立とする。「自身以外の味方のパッシブスキルを自身が受けたとき」を、他の味方の自己バフや自身を含まないPSと区別するために使う（`SKL_ROSIE_ARTIST_PS3`）。`PassiveResolved`は対象を持たないため、`targetSelector: SELF`だけでは「自身が受けた」を表せない。置ける位置と拒否規則は`TRIGGER_SKILL_USE_HIT`と同じ（同じ`TRIGGER_SKILL_USE_HIT_REQUIRES_PS_TRIGGER`・`MEMORY_REQUIRES_SOURCE_UNIT`で拒否する）。

```yaml
# 例: 「自身以外の味方のパッシブスキルを自身が受けた後に発動」（SKL_ROSIE_ARTIST_PS3）
triggers:
  - eventType: PassiveResolved
    category: FACT
    sourceSelector: OTHER_ALLY
    targetSelector: SELF
    condition: { kind: TRIGGER_SKILL_USE_TARGET, target: { kind: SELF } }
```

`EVENT_UNIT`（`R-HEAL-04`）は、契機で `role` を務めたユニットと条件の所有者の関係を判定する。`relation` は `SELF`・`ALLY`（本人を含む）・`OTHER_ALLY`・`ENEMY`。メモリーは指定した陣営から見た `ALLY`・`ENEMY` だけを使え、ほかは `MEMORY_REQUIRES_SOURCE_UNIT` で拒否する。発動条件専用で、stepの条件・失効条件・`counterUpdates` には置けない。

`TRIGGER_SKILL_USE_DAMAGE`（`R-SKL-08`）は、前述の `TRIGGER_SKILL_USE_DAMAGE_*` と同じ確定合計を `value` と比べる。例えば「攻撃で与えたダメージが10以下の場合」は元のスキル使用全体で判定する。PSのresolution step（`stepCondition`・`BRANCH.condition`）だけに置ける。PSでも前述の「元のスキル使用の確定時点」の検査を通す。trigger条件・`activationCondition`・`counterUpdates`・効果の`expiration.conditions`・AS/EXのstepへの指定はCatalogロード時点で `TRIGGER_SKILL_USE_DAMAGE_REQUIRES_PS_SKILL` として拒否する。

```yaml
# 例: タリサPS1「与えたダメージが10以下の場合、負けん気を3つ解除する」（SKL_TARISA_TROUBLEMAKER_PS1）
stepCondition: { kind: TRIGGER_SKILL_USE_DAMAGE, field: DEALT, op: LTE, value: 10 }
```

`EVENT_PAYLOAD`の`field`は、そのtriggerの`eventType`が実際に持つpayloadプロパティ名（[`08_ドメインイベント.md`](./08_ドメインイベント.md)の各payload節）を直接指す。`EffectApplied`で効果の分類を発動契機にする場合は、M7-011（Issue #265）が追加した`categories`（`BUFF`/`DEBUFF`/`STATUS`等の配列。R-STS-01により状態異常は`STATUS`と`DEBUFF`の両方を持つ）を`op: CONTAINS`で、効果の種類を見る場合は`effectKind`（`EffectActionDefinition.kind`）を`op: EQ`で判定する。状態異常の種別まで絞り込む場合は`statusKind`を`op: EQ`で見る。

「実際のpayloadプロパティ名を直接指す」の唯一の例外として、`eventType: UnitBeingAttacked`（攻撃前観測、`07_戦闘ルール詳細.md` `R-ATM-03`）の条件に限り `field: "damageType"` を受理する。このイベントの実payloadはダメージ型の**集合** `damageTypes` であり単一値フィールド `damageType` を持たないが、既存trigger定義（「ENタイプの敵から攻撃される直前」等）との互換のため、`damageType` を `damageTypes` への別名として扱い、`op`/`value` の比較を集合の各要素へ適用して**いずれかが成立すれば真**と評価する（`R-ATM-03` #7）。Catalog整合性検証はこの別名を拒否しない。他のeventTypeでは従来どおり実プロパティ名だけを受理する。

```yaml
# 例: 「敵にデバフが付与された際に発動」（SKL_KEI_JACKKNIFE_PS2）
- { kind: EVENT_PAYLOAD, field: categories, op: CONTAINS, value: DEBUFF }
# 例: 「敵に状態異常が付与された際に発動」（SKL_SIENA_DIVA_PS1）
#     effectKind: APPLY_STATUS ではSTEALTH等の有利な状態まで拾うため使わない
- { kind: EVENT_PAYLOAD, field: categories, op: CONTAINS, value: STATUS }
# 例: 「敵に気絶が付与された際に発動」（SKL_NADYA_SUCCESSOR_PS2）
- { kind: EVENT_PAYLOAD, field: statusKind, op: EQ, value: STUN }
```

`SkillUseStarting`・`SkillUseCompleted`の`isAttack`（boolean）は、そのスキルが攻撃を含むか（`07_戦闘ルール詳細.md` `R-ATM-02`）を表す（両イベントで同じ値）。原文が「アクティブスキルで**攻撃する前**に発動」のPSは`SkillUseStarting`の、「アクティブスキルで**攻撃した後**に発動」のPSは`SkillUseCompleted`の`skillType`と併せてこれを`AND`で要求し、攻撃を含まないASで発動させない（`SKL_URUU_SUMMER_PS1`、Issue #837）。自身のASだけが契機になる場合でも、攻撃ASを`skillDefinitionId IN [...]`で列挙する代わりに使える。チャージAS（`resolution.kind: CHARGE`）では`SkillUseStarting`をチャージ解放の直前に発行し、`isAttack`は`chargeRelease`から決まるため、同じtriggerのまま他の味方のチャージ解放の直前にも発動する（自身のチャージ解放では`R-SKL-05`により発動しない）。

```yaml
# 例: 「自身と同じ横一列の他の味方がアクティブスキルで攻撃する前に発動」（SKL_NINA_ZINA_FRONTRUNNER_PS2）
- kind: AND
  conditions:
    - { kind: EVENT_PAYLOAD, field: skillType, op: EQ, value: AS }
    - { kind: EVENT_PAYLOAD, field: isAttack, op: EQ, value: true }
```

`DAMAGE_MAX_HP_RATIO`は`EVENT_PAYLOAD`の変種で、`field`が指すpayloadの被弾量（数値）を`TRIGGER_TARGET`（被弾ユニット）の最大HPで割った**比率**を`op`/`value`（数値）と比較する。リテラル比較では表せない「1ヒットで最大HP×N%以上のダメージを負った際」を表す（`R-PS-01`）。`field`は被弾量を持つpayloadプロパティ名（`HitPointReduced`の`hitPointDamage`＝シールド吸収後に実際へHPを減らした量、が代表）を直接指す。trigger条件（`TriggerDefinition.condition`。Skillの`triggers[]`・`counterUpdates[].trigger`・Memoryのtriggerを含む）専用であり、`EVENT_PAYLOAD`と違いEffectStep評価器がこの条件を処理しないため、それ以外の配置 — skillType・Memoryを問わずすべてのresolution step位置、`activationCondition`、`expiration.conditions` — はCatalogロード時に拒否する（`DAMAGE_MAX_HP_RATIO_REQUIRES_TRIGGER`）。分母はイベント発生時点の最大HPで、これを記録する`HitPointReduced`・`DamageApplied`・`ContinuousDamageApplied`以外の`eventType`での使用もロード時に拒否する（`DAMAGE_MAX_HP_RATIO_UNSUPPORTED_EVENT`）。発生時点の値は内部でイベントIDに結び付けて保持し、公開ログには含めない。

```yaml
# 例: 「自身が敵からの攻撃1ヒットで、最大HP×15%以上のダメージを負った際に発動」
triggers:
  - eventType: HitPointReduced
    category: FACT
    sourceSelector: ENEMY
    targetSelector: SELF
    condition: { kind: DAMAGE_MAX_HP_RATIO, field: hitPointDamage, op: GTE, value: 0.15 }
```

`HP_RATIO_CROSSED`は「HPが50%以下になった際」を表す（`R-PS-01`）。発火イベントpayloadの`hpBefore`/`hpAfter`をそれぞれ`TRIGGER_TARGET`（HPが減ったユニット）の切り捨て後の最大HPで割り、`hpBefore`側が`threshold`を超え、かつ`hpAfter`側が`threshold`以下のときだけ成立する（ちょうど閾値は「以下」に含める）。現在HP比を見る`TARGET_STATE`の`HP_RATIO`は閾値以下にいる間の被弾すべてで成立するのに対し、こちらは跨いだ1回だけで成立する。前回の発動状態は持たないため、回復で閾値の上へ戻ってから再び跨げば再び成立する。`threshold`は0〜1、`direction`は`DOWN`だけを実装する。`DAMAGE_MAX_HP_RATIO`と同じくtrigger条件専用で、それ以外の配置はCatalogロード時に拒否する（`HP_RATIO_CROSSED_REQUIRES_TRIGGER`）。HP直接消費（`MODIFY_RESOURCE`の`resource: HP`）は`ResourceChanged`を発行するため、これを契機にしたときは`before`/`after`と、`battleUnitId`のユニットの最大HPを読む（`resource`が`HP`以外なら成立しない）。`ResourceChanged`は対象を持たないので、陣営は`sourceSelector`で絞り、`targetSelector`は`ANY`にする。`HitPointReduced`・`ContinuousDamageApplied`・`ResourceChanged`以外の`eventType`で使うと決して成立しないため、ロード時に拒否する（`HP_RATIO_CROSSED_UNSUPPORTED_EVENT`）。3種は別々の契機なので、「HPが50%以下になった際」のすべてを対象にする定義は、契機を3つ宣言する。

```yaml
# 例: 「自身のHPが50%以下になった際に発動」
triggers:
  - eventType: HitPointReduced
    category: FACT
    sourceSelector: ANY
    targetSelector: SELF
    condition: { kind: HP_RATIO_CROSSED, threshold: 0.5, direction: DOWN }
```

`TARGET_SET_COUNT`の`countOf`は集合の生存側・戦闘不能側のどちらを数えるかを選ぶ（`ALIVE`／`DEFEATED`、省略時`ALIVE` = Issue #227時点の既定の意味）。`DEFEATED`は`POST_DAMAGE_SURVIVAL_BRANCH`（`DMG-003`／Issue #196）が追加した——対象集合の大きさは実行時にしか分からないため、「この攻撃で敵を倒した場合」を`ALIVE`側のしきい値（`生存数 < 集合の大きさ`）では表せないためである。`DEFEATED`は戦術演習でブレイクを保留中の敵も数える（R-TEX-03 #9、Issue #948）。保留中の敵は`ALIVE`にも数えるため、演習では両者を足しても集合の大きさにならない。判定対象はスキル自身の対象binding（production例: `SKL_HIIRO_LONEWOLF_AS2`の`TGT_COLUMN`）とする — bindingはR-SKL-01により再評価されず同じunit集合を指し続け、状態だけが最新化されるため、DAMAGE後に撃破された構成員も数え漏らさない。

`LAST_RESULT`の`field`は`resultKind`／`effectActionKind`／`effectActionDefinitionId`／`targetUnitIds`に加えて`criticalHitCount`（直前ACTION step全体で実際に適用された会心ヒット数、`POST_DAMAGE_CRITICAL_BRANCH`／`DMG-003`／Issue #196）、`attackedTargetCount`（直前ACTION step全体で攻撃した対象の数。回避・暗闇のMISSを含み、先に戦闘不能だった対象は含まない）と、`resultKind: MISSED`の原因を表す`missReason`（暗闇なら`BLINDNESS`、全ヒット回避なら`EVASION`）を取れる。R-SKL-08を正本とする。

```yaml
# 例: 「この攻撃で会心攻撃が発生した場合」（SKL_FEE_BATH_AS2 ほか計6定義）
- { kind: LAST_RESULT, field: criticalHitCount, op: GTE, value: 1 }
# 例: 「攻撃した味方1体につき」の3体分（SKL_FLUTE_SANTA_AS1。多い方から順にBRANCHで分ける）
- { kind: LAST_RESULT, field: attackedTargetCount, op: GTE, value: 3 }
# 例: 「この攻撃で敵を倒した場合」（SKL_HIIRO_LONEWOLF_AS2）
- {
    kind: TARGET_SET_COUNT,
    target: { kind: BINDING, targetBindingId: TGT_COLUMN },
    countOf: DEFEATED,
    op: GTE,
    value: 1,
  }
```

`RUNTIME_COUNTER`の`modulo`は`TURN_NUMBER`と同じ意味を持つ。省略時は`op`/`value`のみで判定する（従来どおり）。指定時は「更新後の`value`を`modulo`で割った余りが0」を追加条件とし、N回ごとの発動を表す（`RUNTIME_COUNTER_MODULO`、Issue #143）。

### counterUpdates（RuntimeCounterの更新契機、Issue #143）

`RUNTIME_COUNTER` Conditionが参照するcounterは、`SkillDefinition.counterUpdates`（`RuntimeCounterUpdateDefinition[]`、省略時`[]`）が更新契機を宣言する。TriggerDefinition/activationConditionが参照するcounterは、必ずいずれかの`counterUpdates[].counter`と一致しなければならない。`SKILL_RUNTIME`更新は`SkillDefinition.counterUpdates`が担う。Issue #166で従来の`<skillId>_ACTIVATIONS`/`<skillId>_CUMULATIVE_DAMAGE_RATIO`も明示的な更新定義へ移行した。`AppliedEffect`スコープの`counterUpdates`は`SkillDefinition`ではなく`DurationDefinition`が宣言する（下記「counterUpdates（AppliedEffectスコープ、EFF-005）」参照）。

```yaml
counterUpdates:
  - kind: INCREMENT
    counter: SKL_EXAMPLE_PS1_TRIGGER_COUNT
    scope: SKILL_RUNTIME
    trigger:
      eventType: SkillUseCompleted
      category: FACT
      sourceSelector: SELF
      targetSelector: ANY
      condition: { kind: EVENT_PAYLOAD, field: skillType, op: EQ, value: AS }
    amount: 1
  - kind: CUMULATIVE_DAMAGE_THRESHOLD
    counter: SKL_EXAMPLE_PS2_THRESHOLD_COUNT
    scope: SKILL_RUNTIME
    trigger:
      eventType: DamageApplied
      category: FACT
      sourceSelector: ENEMY
      targetSelector: SELF
    maxHpRatio: 0.4
```

| kind                          | 追加フィールド                              | 意味                                                                                                                                                                                            |
| ----------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INCREMENT`                   | `amount`（整数、1以上）                     | `trigger`が成立するたびにcounterへ`amount`を加算する（`RUNTIME_COUNTER_MODULO`）。                                                                                                              |
| `CUMULATIVE_DAMAGE_THRESHOLD` | `maxHpRatio`（`(0, 1]`）、`maxHpOf`（任意） | `trigger`成立時の被ダメージ量を、`maxHpOf`が指すユニットの最大HP×`maxHpRatio`単位で加算し、超えた閾値の回数だけcounterを進める。端数は次回へ繰り越す（`CUMULATIVE_DAMAGE_THRESHOLD_TRIGGER`）。 |
| `RESET`                       | なし                                        | `trigger`成立時にcounterの公開値を0へ戻す（Issue #553）。`scope`は`SKILL_RUNTIME`のみ受理する。                                                                                                 |

`trigger`は`TriggerDefinition`と同じ形（`eventType`/`category`/`sourceSelector`/`targetSelector`/`condition`）で、対象の更新契機を独立に判定する。`scope`は`RuntimeCounter`の所有スコープ（`BATTLE`／`BATTLE_UNIT`／`SKILL_RUNTIME`／`APPLIED_EFFECT`／`EFFECT_SEQUENCE`、`05_ドメインモデル.md`「RuntimeCounter」参照）で、`SkillDefinition.counterUpdates`は`SKILL_RUNTIME`だけを受理する。`BATTLE`／`BATTLE_UNIT`はCatalogロード時点（`createRuntimeCounterUpdateDefinition`）で明示的に拒否する（Issue #143: 当初「Catalogとして受理するが評価器が実行時に拒否する」契約だったが、未対応スコープを実行前に検出できるよう変更した）。利用するproduction定義が現れるまではFeature Complete必須対象に含めず、必要な定義を追加する際にそのproduction経路と同じTaskで実装・検証する。

`resetScope`（省略可、`"RESOLUTION_SCOPE"`のみ）を宣言すると、そのcounterは「1解決スコープ（1行動、またはターン開始・終了など行動外のトップレベルイベント）の終了時に破棄される」（`R-EFF-11`）。省略時（既定）はBattle単位、つまり戦闘終了までcounterを保持する。破棄を `RuntimeCounterReset` に記録する。全スコープで同イベントと `DamageCalculated` を更新契機に指定する定義は読み込み時に拒否する。

```yaml
counterUpdates:
  - kind: INCREMENT
    counter: SKL_EXAMPLE_PS3_PER_ACTION_COUNT
    scope: SKILL_RUNTIME
    trigger:
      eventType: SkillUseCompleted
      category: FACT
      sourceSelector: SELF
      targetSelector: ANY
    amount: 1
    resetScope: RESOLUTION_SCOPE
```

公開値（`value`）が変わらない更新（例: 累計ダメージ閾値未到達のヒット）でも、内部端数（`carry`）が変化していれば`RuntimeCounterChanged`を発行する（`value`不変・`carry`不変（トリガー自体が不成立、または加算量0）の場合だけ何も発行しない）。可変状態の変化を必ずイベント列から追跡できるようにするため。そのcounterの初回の更新は、値が0のままでも状態にcounterを値0で作る。このため初回の`RuntimeCounterChanged`は、carryだけが動いた場合でも公開値の差分（`before: 0`→`after: 0`）を持ち、公開差分からの独立再構築でcounterが欠けないようにする。何も変わらない更新では、counter（1段目のスキル・SkillUseのエントリを含む）を作らない。

`RESET`は`amount`／`maxHpRatio`／`resetScope`のいずれも持たない（許可キーは`kind`／`counter`／`scope`／`trigger`だけ）。値0のままキー自体は残し、発行イベントは`RuntimeCounterChanged`（`after: 0`、`valueChanged: true`）を再利用する — `RuntimeCounterReset`（`resetScope: RESOLUTION_SCOPE`／`EffectSequence`完了時の破棄）はキー自体を削除するイベントであり、StateDelta・独立Reducer・state復元の規約が別物になるため兼用しない。値を保持していないcounterへの`RESET`はno-opで、イベントも発行しない（StateDeltaを伴わないキー生成を作らないため）。`scope`は`SKILL_RUNTIME`だけを受理する — `APPLIED_EFFECT`は効果インスタンス自身の失効が、`EFFECT_SEQUENCE`は解決の完了が、それぞれ破棄を必ず兼ねるため、この位置の宣言は意味を持たない。

**「N回ごと」の表し方**: 周期が1回の効果処理をまたがない契機（`SkillUseCompleted`／`PassiveActivated`など、1効果処理あたり高々1回しか進まない）では、`INCREMENT`＋trigger条件の`modulo`で周期を表せる。一方、ヒット単位で進む契機（`CriticalCheckResolved`など、1回の効果処理中にN到達を通り越しうる）では`modulo`では表せない — R-ATM-01により候補の発動は効果処理の完了まで保留される一方でcounter更新は即時に確定するため、到達後の余剰（例: 1スキル中に6会心 → N=4到達後さらに2）がそのまま次回へ繰り越され、次の発動が2会心で来てしまう。この場合は`INCREMENT`＋trigger条件`RUNTIME_COUNTER EQ N`（`modulo`なし）と、そのPSの`PassiveActivated`を契機とする`RESET`を組み合わせ、発動のたびに0から数え直す。

```yaml
counterUpdates:
  - kind: INCREMENT
    counter: SKL_EXAMPLE_PS2_TRIGGER_COUNT
    scope: SKILL_RUNTIME
    trigger:
      eventType: CriticalCheckResolved
      category: FACT
      sourceSelector: SELF
      targetSelector: ANY
    amount: 1
  - kind: RESET
    counter: SKL_EXAMPLE_PS2_TRIGGER_COUNT
    scope: SKILL_RUNTIME
    trigger:
      eventType: PassiveActivated
      category: FACT
      sourceSelector: SELF
      targetSelector: ANY
      condition: { kind: EVENT_PAYLOAD, field: skillDefinitionId, op: EQ, value: SKL_EXAMPLE_PS2 }
```

`PassiveActivated`契機の`RESET`は、そのPSの発動直後・自身のEffectSequence解決の**前**に適用される（`R-PS-05` #4→#5の間。`activatePassiveCandidate`が`PassiveActivated`発行の直後にcounter更新を検出する既存経路）。

`maxHpOf`は、閾値の基準にする最大HPの持ち主を選ぶ。

- `OWNER`（省略時）: カウンターを持つスキルの所有者。「自身が累計で最大HP×X%のダメージを受けた際」に使う。
- `TRIGGER_TARGET`: 契機のダメージを受けたユニット。最大HPは、そのダメージのイベントが記録した時点の値を使う。「味方が累計で最大HP×X%のダメージを受けた際」に使う。

`SKILL_RUNTIME`のカウンターは所有者ごとに1つで、ダメージを受けたユニットごとには分かれない。味方ごとに累計する場合は、配置（`POSITION_ROW`・`POSITION_COLUMN`）で契機を絞ったカウンターを配置の数だけ宣言する（例: `SKL_PLANENO_CEX_PS2`、Q-CAT-EFF-21）。1つのカウンターへ複数の味方のダメージを足すと、閾値に届いていない味方が契機の対象になる。

`INCREMENT`によるカウントは、`RUNTIME_COUNTER` Conditionを対象イベント自身（`counterUpdates[].trigger`と同じ`eventType`）へ直接付与し、`modulo`で周期を絞り込む。一方`CUMULATIVE_DAMAGE_THRESHOLD`は、`counterUpdates[].trigger`（`DamageApplied`など）ごとに閾値を超えたとは限らないため、`RUNTIME_COUNTER`をそのまま使うと閾値を超えていない被ダメージでも「前回超えた時のvalueがまだ条件を満たす」まま誤って再発火しうる。そのため`CUMULATIVE_DAMAGE_THRESHOLD`を消費するPSは、`counterUpdates[].trigger`ではなく`RuntimeCounterChanged`をtriggerのeventTypeとする。

ただし`RuntimeCounterChanged`は上記のとおりcarryのみの変化でも発行されるため（`valueChanged: false`）、`EVENT_PAYLOAD`で`counter`フィールドを自身のcounter IDと比較するだけでは閾値未到達の被弾ごとに誤発動する（Issue #143）。`counter`の一致に加えて`valueChanged`が`true`であることも`AND`で要求し、実際に閾値を跨いだ（`before !== after`）更新だけに絞り込む。

```yaml
triggers:
  - eventType: RuntimeCounterChanged
    category: FACT
    sourceSelector: SELF
    targetSelector: ANY
    condition:
      kind: AND
      conditions:
        - { kind: EVENT_PAYLOAD, field: counter, op: EQ, value: SKL_EXAMPLE_PS2_THRESHOLD_COUNT }
        - { kind: EVENT_PAYLOAD, field: valueChanged, op: EQ, value: true }
```

`POSITION_RELATION`の`relation`は「目の前」（`IN_FRONT_OF`、`R-TGT-05`）と「隣接」（`ADJACENT_ORTHOGONAL`、`R-TGT-04`、Issue #1156）を取る。`ADJACENT_ORTHOGONAL`は所有者と同じ陣営の上下左右1マスにいる場合に成立し、斜め・別陣営・所有者自身では成立しない（「自身に隣接する味方のHPが50%以下になった際に発動」等）。対象選択の`AreaDefinition.kind: ADJACENT_ORTHOGONAL`と同じ範囲を表す。`target`は`TargetReference`（`SELF`/`TRIGGER_SOURCE`/`TRIGGER_TARGET`、trigger文脈では`BINDING`等のEffectSequence専用kindは非対応）で、`ALLY`/`ENEMY`の`sourceSelector`/`targetSelector`と組み合わせられる。`RESOLUTION_PHASE`の`phase`は`BATTLE_START`/`TURN_START`/`TURN_END`を候補とし、`negate: true`で「これらのphase中は不成立」（除外条件）を表す。両kindとも、`condition`フィールド（`ConditionDefinition`）から他のkindと`AND`/`OR`/`NOT`で組み合わせられる（Issue #144）。

`POSITION_RELATION`は、`target`が解決する対象が複数ある場合（`TRIGGER_TARGET`が複数ユニットを指す等）はいずれか1体が`relation`を満たせば成立とし（`sourceSelector`/`targetSelector`の「いずれか1件」判定と同じ方針）、対象が不在（`target`が解決先を持たない）または戦闘不能の場合は不成立として扱う。`RESOLUTION_PHASE`は、呼び出し側が現在の解決スコープのphaseを渡さない場合（行動中など通常の解決スコープ）を「いずれの`phase`とも一致しない」の既定値として扱うため、`negate: false`の条件はcontext省略時に常に不成立、`negate: true`の条件は常に成立する。両kindとも、`TriggerDefinition.condition`／`SkillDefinition.activationCondition`の評価器（`PassiveTriggerMatcher`、`battle/triggering`）が対応し、`EffectSequence`側の`ConditionEvaluator`（M7）は未対応のまま。

`ALIVE_UNIT_COUNT` は `FormulaDefinition.ALIVE_UNIT_COUNT_SCALE` が倍率計算専用（発動可否のゲーティングに使えない）だったことを受けて追加した。`excludeSelf: true` で自身を母数から除外できる（例: 「自身以外の味方が0体なら不発」は `side: ALLY, excludeSelf: true, op: GT, value: 0` を `activationCondition` に設定する）。

`ALIVE_UNIT_COUNT`・`RUNTIME_COUNTER`・`TURN_NUMBER`・`POSITION_RELATION`・`RESOLUTION_PHASE`を評価できるのは、PSの発動判定（trigger条件・PSの`activationCondition`）だけである。AS/EXの`activationCondition`は行動選択時（`R-ACT-02`）にEffectStep評価器で評価され、この評価器はこれらのkindを扱えない。さらに行動選択は直前の効果結果・契機イベント・契機のスキル使用を持たないため、`LAST_RESULT`・`EVENT_PAYLOAD`も評価できない。AS/EXの`activationCondition`にこれらのkindを置くと（`AND`/`OR`/`NOT`の内側を含む）、Catalogロード時点で`ACTIVATION_CONDITION_UNEVALUABLE_KIND`として拒否する。評価できないkindの一覧は`condition-definition.ts`の`EFFECT_STEP_UNEVALUABLE_CONDITION_KINDS`（EffectStep評価器が扱わないkind。評価器はこの一覧以外のkindを処理することを型で保証する）と、それに`LAST_RESULT`・`EVENT_PAYLOAD`・`TRIGGER_SKILL_USE_DAMAGE`を足した`ACTION_SELECTION_UNEVALUABLE_CONDITION_KINDS`である。trigger専用kind・`SELECTED_TARGET_STATE`・`TRIGGER_SKILL_USE_HIT`/`TRIGGER_SKILL_USE_TARGET`・`TRIGGER_SKILL_USE_DAMAGE`は、それぞれの専用規則で拒否する。「生存している味方が5人以上の場合、このスキルは発動しない」のようなASの人数条件は、生存者を選ぶ`optional: true`のtargetBindingを宣言し、その大きさを`TARGET_SET_COUNT`で比べて書く（`TARGET_SET_COUNT`による発動可否の前例: `SKL_LYDIA_GENIUS_AS1`）。

```yaml
kind: ALIVE_UNIT_COUNT
side: ALLY
excludeSelf: true
op: GT
value: 0
```

`TARGET_SET_COUNT`（RES-004集合条件、Issue #227）は、`ALIVE_UNIT_COUNT`が陣営(side)単位の生存数比較しかできない制約を、Area/TargetFilterで絞り込んだ後の対象集合へ拡張する。`target`（`TargetReference`）が解決する集合（`TargetBinding`の`selector`が`filters`/`area`で絞り込んだ後の集合を含む）から、生存している（戦闘不能でない）要素数だけを数え、`op`/`value`で比較する。`EXISTS`（1体以上存在する）は`op: GTE, value: 1`、`NONE`（1体も存在しない）は`op: LT, value: 1`で表し、他の`op`/`value`の組み合わせで任意のしきい値比較（COUNT）も表現できる。評価は条件評価時点の最新Battle stateを反映する（`resolvedBindings`が保持するスナップショットではなく、都度最新の対象を引き直す）。

```yaml
# 例: SKL_LYDIA_GENIUS_AS1「対象範囲（敵右列・左列）に敵が存在しない場合は発動しない」の
# 近似解消方針（EffectStep条件としての表現。AS/EXのactivationConditionとしての利用は
# CAP_ACTION_ACTIVATION_CONDITION、Issue #180/M7-003へ引き渡す）。
kind: TARGET_SET_COUNT
target:
  kind: BINDING
  targetBindingId: TGT_COLUMNS
op: GTE
value: 1
```

`BRANCH`の`condition`、またはACTIONの`stepCondition`（`CAP_EFFECT_STEP_SET_CONDITION`）でだけ評価できる（Issue #230でACTIONの`condition`は`stepCondition`/`targetCondition`へ分離済み。`targetCondition`には含められない）。AS/EXの`activationCondition`（`CAP_ACTION_ACTIVATION_CONDITION`）やPSの`activationCondition`／`TriggerDefinition.condition`（`CAP_PASSIVE_ACTIVATION_CONDITION`）からの利用は、対象集合を解決するための`resolvedBindings`／`TargetBinding`評価の文脈が異なるため、この完了境界には含めない（Issue #227、#180（M7-003）へ引き渡す）。

`BRANCH`は`target`を持たず単一の`condition`が常にstep-wideスコープのままのため、今も`TARGET_STATE`/`TARGET_HAS_MARKER`（対象ごとに真偽が変わる対象別条件）と`TARGET_SET_COUNT`（step全体で1回だけ評価する集合条件）を`AND`/`OR`/`NOT`で同時に含められない。両者は単一のbooleanへ還元する意味論が異なり（前者は「対象ごとの適用可否フィルタ」、後者は「step自体のskip判定」）、混在させると量化の位置に依存して結果が変わってしまう。`TARGET_STATE`/`TARGET_HAS_MARKER`が参照する`TargetReference`が`step.target`と一致するかどうかは問わない — `TARGET_SET_COUNT`単独の評価経路は対象ごとの文脈を持たないため、参照先を問わず例外になる。Catalog検証（`catalog-integrity.ts`の`MIXED_STEP_TARGET_SET_CONDITION`）がロード時点で明示的に拒否する。

ACTIONは`stepCondition`（TARGET_SET_COUNTを許可）と`targetCondition`（TARGET_STATE/TARGET_HAS_MARKERを許可）という独立したスキーマフィールドへ分離済み（Issue #230、CAP_EFFECT_STEP_CONDITION_SCOPE）のため、この2種の混在は型・Catalogスキーマの両方で最初から構築不可能になり、`MIXED_STEP_TARGET_SET_CONDITION`の対象から外れた — 同じACTION stepでstep-wide gate（TARGET_SET_COUNT）とper-target filter（TARGET_STATE/TARGET_HAS_MARKER）を自由に併用できる。

### counterUpdates（AppliedEffectスコープ、EFF-005）

`DurationDefinition`は`counterUpdates`（`RuntimeCounterUpdateDefinition[]`、省略可・省略時は宣言なし扱い）を持てる（EFF-005、Issue #162）。`SkillDefinition.counterUpdates`と同じ構文（`kind`/`counter`/`trigger`/`amount`または`maxHpRatio`/`resetScope`）だが、`scope`は常に`APPLIED_EFFECT`でなければならない（他スコープはこの位置では意味を持たないため拒否する）。宣言したcounterは、同じ`DurationDefinition`の`expiration.conditions`（R-EFF-08）から`RUNTIME_COUNTER` Conditionで参照できる — 参照は宣言必須（`SkillDefinition`と同じ「未宣言counterの参照を拒否する」規則）。

```yaml
duration:
  dispellable: true
  linkedEffectGroupId: null
  counterUpdates:
    - kind: INCREMENT
      counter: ACT_EXAMPLE_HIT_COUNT
      scope: APPLIED_EFFECT
      trigger:
        eventType: DamageApplied
        category: FACT
        sourceSelector: ENEMY
        targetSelector: SELF
      amount: 1
  expiration:
    conditions:
      - { kind: RUNTIME_COUNTER, counter: ACT_EXAMPLE_HIT_COUNT, op: GTE, value: 3 }
```

`APPLY_MARKER.duration.counterUpdates`はCatalogロード時点で明示的に拒否する（`UNSUPPORTED_MARKER_DURATION`）— `MarkerState`も同じ`DurationDefinition`/`EffectDurationState`を再利用するためschema上は設定できてしまうが、Marker自身のconsumption/expiration機構が別途未実装のため、宣言してもMarkerが失効しないまま静かに無視される事態を防ぐ。`resetScope`（`RESOLUTION_SCOPE`）はこの位置では意味を持たない（`AppliedEffect`スコープのcounterは効果インスタンス自身の失効がリセットを兼ねるため、`RuntimeCounterReset`を発行しない）。利用するproduction定義は現状存在せず、明示的Scenarioでのみ検証している。

### counterUpdates（EffectSequenceスコープ、EFF-006）

`EffectSequence`は`counterUpdates`（`RuntimeCounterUpdateDefinition[]`、省略可・省略時は宣言なし扱い）を持てる（EFF-006、Issue #212）。`SkillDefinition.counterUpdates`と同じ構文だが、`scope`は常に`EFFECT_SEQUENCE`でなければならない。実行時識別子には既存の`SkillUseId`（1回の解決を一意に識別する）を再利用し、`BattleUnit.effectSequenceCounters`（`SkillUseId`→`RuntimeCounter`）が保持先となる。宣言位置は`SkillDefinition.resolution`（`kind: IMMEDIATE`）または`chargeRelease`（`kind: CHARGE`）のいずれかで、`EffectSequence`自身が解決されるたびに空のcounterから始まり、その解決が完了した時点（正常終了・中断のいずれでも）で必ず破棄・`RuntimeCounterReset`を発行する — `resetScope`はこの位置では宣言できない（`EffectSequence`は解決単位を超えて状態を持てないため、選択の余地がない）。破棄からは候補を検出しない。

```yaml
resolution:
  kind: CHARGE
  targetBindings: []
  steps:
    - kind: ACTION
      target: { kind: SELF }
      actions:
        - effectActionDefinitionId: ACT_MARKER_CHARGING
  chargeRelease:
    targetBindings:
      - targetBindingId: TGT_ALL_ENEMIES
        selector: { kind: SELECT, side: ENEMY, count: ALL, order: [DEFAULT] }
    steps:
      - kind: ACTION
        target: { kind: BINDING, targetBindingId: TGT_ALL_ENEMIES }
        actions:
          - effectActionDefinitionId: ACT_DAMAGE_EN_4740
    counterUpdates:
      - kind: INCREMENT
        counter: ACT_EXAMPLE_HIT_COUNT
        scope: EFFECT_SEQUENCE
        trigger:
          eventType: EffectActionCompleted
          category: FACT
          sourceSelector: SELF
          targetSelector: ANY
        amount: 1
```

`counterUpdates`を宣言する`EffectSequence`は、**CHARGEスキルの開始側（トップレベルの`steps`/`targetBindings`）に宣言することはできない**（`resolveChargeStart`が一度もこのEffectSequenceを解決しないため、宣言しても更新もResetも一切発生しない — Catalogロード時点で明示的に拒否する）。`chargeRelease`側（`resolveChargeRelease`が実際に解決する）にだけ宣言できる。利用するproduction定義は現状存在せず、明示的Scenarioでのみ検証している。

### TARGET_STATE field

| field               | 型      |
| ------------------- | ------- |
| `IS_ALIVE`          | boolean |
| `IS_DEFEATED`       | boolean |
| `HP_RATIO`          | number  |
| `ATTRIBUTE`         | enum    |
| `UNIT_TYPE`         | enum    |
| `ROLE`              | enum    |
| `POSITION_ROW`      | enum    |
| `POSITION_COLUMN`   | enum    |
| `HAS_STATUS`        | enum    |
| `RESOURCE_AP`       | integer |
| `RESOURCE_PP`       | integer |
| `RESOURCE_EX_GAUGE` | integer |
| `SIDE`              | enum    |

`SIDE`は使用者（PSの条件ではPSの所有者）から見た対象の陣営で、値は`ALLY`／`ENEMY`とする。絶対的な陣営ではないため、敵側のユニットが使うスキルでも同じ定義で書ける。使用者自身は`ALLY`になる。基準となるユニットがいないMemoryでは使えない（`MEMORY_REQUIRES_SOURCE_UNIT`）。

`IS_ALIVE`は「戦闘不能でない」、`IS_DEFEATED`は「戦闘不能、または戦術演習でブレイクを保留中」を表す（R-TEX-03 #9、Issue #948）。戦術演習でブレイクを保留中の敵は生存として観測される（R-TEX-06 #4.3）ため、演習では両方が同時に真になり、互いの否定ではない。スキル内の「この攻撃で敵を倒した場合」は`IS_DEFEATED EQ true`で書き、「攻撃後に対象が生存していた場合」は`IS_ALIVE EQ true`で書く。BRANCHの`condition`で`IS_ALIVE`を偽と比べる形（`EQ false`・`NEQ true`・NOTで反転した真判定）は演習で一度も成立しないため、Catalogロード時点で拒否する（`BRANCH_NEGATED_IS_ALIVE`）。効果の失効条件など分岐以外で「保持者が戦闘不能になった」を判定する`IS_ALIVE EQ false`は従来どおり受理する。`UNIT_STATE.field`は`IS_DEFEATED`を受理しない。

`HP_RATIO`（`UNIT_STATE.field`・`TargetOrderKey`の`LOWEST_HP_RATIO`/`HIGHEST_HP_RATIO`・`HP_RATIO`フィルタも同じ）は現在HP÷切り捨て後の最大HPとする（R-NUM-02、Issue #585）。`combatStats.maximumHp`は編成補正で小数を保持するため、分母をそのまま使うと満タンの割合が1.0にならない。

`UNIT_TYPE` / `ROLE` はCatalogの`UnitDefinition`を参照して解決する（M7-001E、Issue #248、`CAP_TARGET_STATE_EXTENDED_FIELD`）。ACTION step条件・BRANCH条件では`EffectStepTargetContext.unitDefinitions`が、PSのtrigger／`activationCondition`では`RuntimeCounterLookupContext.unitDefinitions`（`passive-trigger-matcher.ts`が候補検出へ、`reconfirm-passive-candidate.ts`が発動直前再確認へ、同じ参照表を渡す）が正本になる。参照表を渡さない呼び出しでこれらの`field`へ到達した場合は、黙って不成立にせず`DomainValidationError`で隔離する。

`HAS_STATUS` は「対象が保持している`APPLY_STATUS`由来の状態種別のいずれかが`op`/`value`に一致するか」という**存在量化**として評価する — 対象は気絶と暗闇を同時に保持しうるため、他の`field`のように単一値へは解決しない。

`ATTRIBUTE`も同じ形の存在量化とする（R-ATR-04、Issue #687）— 対象のメイン属性・サブ属性の集合`{attribute, subAttribute}`のいずれかが`op`/`value`に一致すれば真。サブ属性を持たない対象はメイン属性1件だけの集合として扱うため、既存の単一属性ユニットの挙動は変わらない。

`HAS_STATUS`が担うのは**個別の状態異常種別**（「対象が気絶している場合」等、R-EFF-02の照会粒度#2）だけである。「対象が状態異常にある場合」という**総称**を`op: EQ`のORで書いてはならない（`RES-004-STATUS-CONDITION`／Issue #224）— `APPLY_STATUS`由来の種別しか見ないため、同じく状態異常である炎上・毒（`APPLY_CONTINUOUS_DAMAGE`）を必ず取りこぼす。総称は`TARGET_HAS_EFFECT`の`categories: ["STATUS"]`で表す。M7-001Eがこの形で書いた4定義（`SKL_MERU_FLATSPIN_AS1`〜`AS3`・`SKL_NANAE_COMMANDER_PS1`）はIssue #224が移設済みで、`HAS_STATUS`の現行production利用は0件である。

### TARGET_HAS_EFFECT

M7-001E（Issue #248、`TARGET_STATE_QUERY_BUFF_DEBUFF`、`CAP_TARGET_EFFECT_QUERY`）。「対象が何らかのバフ／デバフ／状態異常を保持しているか」を、R-EFF-02/03の分類軸で照会する。

```yaml
condition:
  kind: TARGET_HAS_EFFECT
  target: { kind: BINDING, targetBindingId: TGT_BASE }
  categories: [DEBUFF]
  continuousDamageKinds: [POISON]
  statKinds: [ATTACK]
```

| フィールド                  | 型         | 必須 | 制約                                                                                     |
| --------------------------- | ---------- | ---- | ---------------------------------------------------------------------------------------- |
| `target`                    | object     | ✓    | `TargetReference`                                                                        |
| `categories`                | string[]   | ✓    | 1件以上。`BUFF` / `DEBUFF` / `STATUS` / `DAMAGE_MOD` / `SHIELD` / `SUBUNIT`              |
| `continuousDamageKinds`     | string[]   | —    | 1件以上。`FIXED` / `BURN` / `POISON`。**値ごと**に到達可能な`categories`が異なる（下表） |
| `statKinds`                 | string[]   | —    | 1件以上。`StatKind`。`categories`が`BUFF`または`DEBUFF`を含む場合だけ指定できる          |
| `effectActionDefinitionIds` | string[]   | —    | 1件以上。一致対象を特定のEffectAction定義由来の付与へ絞る（`DMG-007`／Issue #187）       |
| `grantedBy`                 | 付与者指定 | —    | `SELF`。PSの発動条件では `{ kind: TRIGGER_UNIT, role: TRANSFER_FROM }` も可。            |
| `dispellable`               | boolean    | —    | 指定時、一致対象を`duration.definition.dispellable`のこの値へ絞る（Issue #650レビュー）  |

判定は「`categories`のいずれかに一致する`AppliedEffect`を対象が1つ以上保持している」ことであり、絞り込み（`continuousDamageKinds`／`statKinds`／`dispellable`）はその一致へANDで重ねる。到達できない組み合わせ（例: `categories: [SHIELD]`に`statKinds`）はCatalogロード時点で拒否する — `EFFECT_IMMUNITY.statusKinds`と同じく「schemaは通るが実行時に一切一致しない定義」を作らせないためである。

`dispellable`は`REMOVE_EFFECTS`が`dispellable: false`を常に除外する（`effect-removal-service.ts`、R-EFF-01/R-EFF-02）のと同じ軸で絞り込む。「`REMOVE_EFFECTS`が実際に解除できる分だけを問う」ガード（`TARGET_EFFECT_COUNT`の節を参照）で、絞り込みを指定しない場合は解除不可な同カテゴリの効果まで一致してしまう。

`continuousDamageKinds`の到達可能性は**フィールド単位ではなく値単位**で判定する。`APPLY_CONTINUOUS_DAMAGE`は常に`DEBUFF`だが、`STATUS`になるのは`R-STS-01`が状態異常として定義する炎上・毒だけであり、固定継続ダメージ（`FIXED`）は名前付きの状態異常ではないためである。

| 値                | 実行時に分類されるcategory | 指定できる`categories`                     |
| ----------------- | -------------------------- | ------------------------------------------ |
| `FIXED`           | `DEBUFF`                   | `DEBUFF`を含むこと                         |
| `BURN` / `POISON` | `DEBUFF` + `STATUS`        | `DEBUFF`または`STATUS`のいずれかを含むこと |

したがって`categories: [STATUS]` + `continuousDamageKinds: [FIXED]`は実行時に絶対一致しないためロード時に拒否する。`[POISON, FIXED]`のように到達可能な値と不能な値を混ぜた指定も、`FIXED`側が黙って無効になるため同じく拒否する（エラーの`path`は`...continuousDamageKinds[i]`と値単位で示す）。

`categories: ["STATUS"]`は「対象が状態異常にある場合」という**総称**の照会であり、`R-STS-01`が定める5種（気絶・凍結・暗闇＝`APPLY_STATUS`、炎上・毒＝`APPLY_CONTINUOUS_DAMAGE`）すべてに一致する（`RES-004-STATUS-CONDITION`／Issue #224）。Catalog側で種別を列挙してはならない — 列挙は必ず取りこぼしうる近似になる。個別種別を問う場合だけ`continuousDamageKinds`（毒・炎上）や`TARGET_STATE.field: HAS_STATUS`（気絶・凍結・暗闇）で明示的に絞り込む。production例: `SKL_CHIYURU_MAZE_EX`（AOEの`targetCondition`。条件成立対象だけへ気絶と被ダメージ増デバフを適用する）、`SKL_MERU_FLATSPIN_AS1`〜`AS3`・`SKL_NANAE_COMMANDER_PS1`（BRANCH）。

`MARKER`と`SPECIFIC_EFFECT`は`categories`に指定できない。`MarkerState`は`AppliedEffect`ではなく`TARGET_HAS_MARKER`が照会し、`SPECIFIC_EFFECT`は分類軸ではなく`effectActionDefinitionId`の直接一致だからである。その直接一致を表す正しい場所が`effectActionDefinitionIds`（`DMG-007`／Issue #187、`EFFECT_IMMUNITY`の同名fieldと同じ参照方式）で、`categories`とはANDで重ねる。

`grantedBy: SELF`は「**自身が**付与したインスタンスだけ」に絞る（`AppliedEffect.sourceUnitId`との一致）。production例は`SKL_DOROTHEA_PIONEER_PS2`の「自身がダメージリンクを付与した敵が倒された際に発動」で、定義IDの一致だけでは同名ユニットが両陣営に居る場合に他者が付与したリンクも拾ってしまうため必要になる。「自身」を知っているのは評価元の`BattleUnit`（`context.owner`）を受け取る**Skillの**trigger条件evaluatorだけである。次の位置は評価元ユニットを持たないため、そこへ書くと黙って常に偽になる。したがって`GRANTED_BY_OUTSIDE_TRIGGER`としてCatalogロード時点で拒否する。

- EffectSequence内の条件（`stepCondition`／`targetCondition`／BRANCHの`condition`）と`activationCondition`
- **Memoryのtrigger条件**（`memory-trigger-matcher.ts`はR-MEM-04どおり`ownerSide`（陣営）だけを渡す。Memoryには「自身が付与した」に相当する付与者ユニットがそもそも存在しない）

`effectActionDefinitionIds`が実在の`EffectActionDefinition`を指しているかは、`ConditionDefinition`を置けるすべての位置を走査して`DANGLING_REFERENCE`で検証する。

- Skill: `triggers[]`／`counterUpdates[].trigger`／`activationCondition`／EffectSequence内のstep条件（BRANCH・RANDOM_BRANCH・REPEATの入れ子を含む）
- Memory: `trigger`／EffectSequence内のstep条件
- `DurationDefinition`: `expiration.conditions`（R-EFF-08）と`counterUpdates[].trigger.condition`（EFF-005）

`EFFECT_IMMUNITY`/`REMOVE_EFFECTS`のpayload参照と同じ規則である — 存在しないIDを指す条件は実行時に一切一致しないsilent no-opになるためロード時に落とす。

分類の正本は`REMOVE_EFFECTS`/`EFFECT_IMMUNITY`と同じ`effect-category-classifier.ts`の`effectCategoriesOf`ただ1つで、`grantEffect`が付与時点に`AppliedEffect.categories`（および`APPLY_STAT_MOD`の`statModStat`）へ焼き込む。`EffectApplied.payload.categories`・`EffectSnapshot.categories`も同じ値を運ぶため、独立Reducerで復元した状態でも同じ判定になる。

評価スコープは`TARGET_STATE`/`TARGET_HAS_MARKER`と同一である。BRANCHとAS/EXの`activationCondition`は、どちらも対象ごとの評価コンテキストを持たない（量化規則を持たない）ため、参照する`TargetReference`が高々1体に解決されることをCatalogロード時点で要求する。PSのtrigger／`activationCondition`だけは、`triggering/`の評価器が解決した`BattleUnitId`集合へ存在量化するため複数対象でも評価できる。

`activationCondition`が参照できる`TargetReference`の**種別**も、評価する側がskill typeごとに異なるためCatalogロード時点で制約する（`ACTIVATION_CONDITION_UNSUPPORTED_REFERENCE`）。AS/EXは行動選択時に評価されトリガーイベントも直前結果も存在しないため`SELF`と解決済み`BINDING`だけ、PSは候補判定時に解決済みTargetBindingを持たないため`SELF`/`TRIGGER_SOURCE`/`TRIGGER_TARGET`だけを許可する。CHARGEスキルの`activationCondition`は行動選択時（チャージ開始の可否判定）に評価されるため、解決される`targetBindings`は**開始側**だけであり、`chargeRelease`側のbindingは参照できない。

**相補的な条件を2つのACTION stepへ分けてはならない**。`targetCondition`は各stepの実行時点の最新stateで評価されるため、条件Xと`NOT(X)`を別stepに置くと、先行stepの効果適用が`X`を変化させた場合に両方が実行されうる（`EffectStepStarting`はもはやPS/Memory連鎖を生まないが — `R-ATM-04` — 先行stepの適用自体が状態を変えることに変わりはない）。「通常版か強化版のどちらか一方」は`BRANCH`（分岐の選択を一度だけ確定する）で表し、`TRIGGER_TARGET`のようにBRANCHで参照できない対象では「基本効果を無条件、増加分だけを条件付き」の加算形にして条件付きstepを1つに保つ（production例: `SKL_NOEL_RUMBLE_AS1`/`SKL_SHOUKA_SCHEMER_AS3`はBRANCH、`SKL_FLUTE_INFLUENCER_PS2`は加算形）。

| スコープ                          | 可否 | 備考                                                                                                                                                   |
| --------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ACTION `targetCondition`          | ✓    | 対象ごとに評価。`target`はそのstep自身の`target`と一致していなければならない                                                                           |
| BRANCH `condition`                | ✓    | 高々1体に解決される参照のみ（`BRANCH_TARGET_STATE_UNBOUNDED_REFERENCE`が保証）                                                                         |
| AS/EX `activationCondition`       | ✓    | `SELF`、または高々1体に解決される開始側`BINDING`のみ（`ACTIVATION_CONDITION_UNSUPPORTED_REFERENCE`／`ACTIVATION_CONDITION_UNBOUNDED_REFERENCE`が保証） |
| PS trigger／`activationCondition` | ✓    | `SELF`/`TRIGGER_SOURCE`/`TRIGGER_TARGET`のみ                                                                                                           |
| ACTION `stepCondition`            | ✗    | 対象ごとに真偽が変わりうるため、`TARGET_STATE`と同じ理由で除外する                                                                                     |

### TARGET_EFFECT_COUNT

Issue #649。`TARGET_HAS_EFFECT`の個数版——「対象が何らかのバフ／デバフ／状態異常を"いくつ"保持しているか」を、`TARGET_SET_COUNT`と同じ形の`op`/`value`（非負整数のしきい値比較）で問う。production例: 【自由に煌めくジョーカーカード】ユリア・バーンズの「解除可能なバフを２つ以上所持していない場合、このスキルは発動しない」ガード（`TARGET_HAS_EFFECT`の「1つ以上持っているか」という真偽判定では表せない）。この用途では`dispellable: true`を必ず添える——`REMOVE_EFFECTS`が`dispellable: false`を除外するため、指定しないと実際には解除できない同カテゴリの効果まで数えてしまう（Issue #650レビュー、`SKL_YURIA_JOKER_PS2`が実例）。

```yaml
condition:
  kind: TARGET_EFFECT_COUNT
  target: { kind: SELF }
  categories: [BUFF]
  dispellable: true
  op: GTE
  value: 2
```

| フィールド                  | 型         | 必須 | 制約                                                                          |
| --------------------------- | ---------- | ---- | ----------------------------------------------------------------------------- |
| `target`                    | object     | ✓    | `TargetReference`                                                             |
| `categories`                | string[]   | ✓    | 1件以上。`TARGET_HAS_EFFECT`と同じ値集合                                      |
| `continuousDamageKinds`     | string[]   | —    | `TARGET_HAS_EFFECT`と同じ narrowing 規約                                      |
| `statKinds`                 | string[]   | —    | `TARGET_HAS_EFFECT`と同じ narrowing 規約                                      |
| `effectActionDefinitionIds` | string[]   | —    | `TARGET_HAS_EFFECT`と同じ narrowing 規約（`DMG-007`／Issue #187）             |
| `grantedBy`                 | 付与者指定 | —    | `SELF`。PSの発動条件では `{ kind: TRIGGER_UNIT, role: TRANSFER_FROM }` も可。 |
| `dispellable`               | boolean    | —    | `TARGET_HAS_EFFECT`と同じ narrowing 規約（Issue #650レビュー）                |
| `op`                        | enum       | ✓    | `GT` / `GTE` / `LT` / `LTE` / `EQ` / `NEQ` の数値比較6種のみ（下記参照）      |
| `value`                     | integer    | ✓    | 0以上の整数（`TARGET_SET_COUNT.value`と同じ制約）                             |

一致対象の判定（`categories`／`continuousDamageKinds`／`statKinds`／`effectActionDefinitionIds`／`grantedBy`／`dispellable`の意味・到達可能性検証）は`TARGET_HAS_EFFECT`と完全に同一（`applied-effect-query.ts`の`matchesQuery`を共有する）。`TARGET_HAS_EFFECT`が「一致する`AppliedEffect`が1件以上あるか」の真偽値を返すのに対し、`TARGET_EFFECT_COUNT`は一致件数を`op`/`value`で比較する。

`op`は`TARGET_SET_COUNT`と異なり`IN`/`CONTAINS`を受理しない——`value`は常に単一の非負整数であり、`compareWithOperator`（`comparison-operator.ts`）は`IN`に配列の`expected`、`CONTAINS`に配列の`actual`を要求するため、どちらもスキーマ上は通っても実行時に必ず不成立になる（`target-selector-definition.ts`の`MARKER_COUNT_CONDITION`と同じ理由）。したがって数値比較6種（`GT`/`GTE`/`LT`/`LTE`/`EQ`/`NEQ`）だけをCatalogロード時点で許可する（`NUMERIC_COMPARISON_OPERATORS`）。

評価スコープ・カーディナリティ制約（BRANCH／AS/EX `activationCondition`は高々1体に解決される参照のみ、PS trigger／`activationCondition`は複数対象でも存在量化で評価、ACTION `stepCondition`には置けない）は`TARGET_HAS_EFFECT`と完全に同一（上の表にそのまま従う）。BRANCH・ACTIONの`stepCondition`で`TARGET_SET_COUNT`と同じ条件木に混在させることもできない（`MIXED_STEP_TARGET_SET_CONDITION`、`TARGET_HAS_EFFECT`と同じ扱い）。

### op

`GT` / `GTE` / `LT` / `LTE` / `EQ` / `NEQ` / `IN` / `CONTAINS`

---

## DurationDefinition

### 基本構造

```yaml
duration:
  timeLimit:
    unit: ACTION
    count: 2
    owner: EFFECT_TARGET
  consumption:
    kind: NEXT_INCOMING_ATTACK
    maxCount: 1
  expiration:
    conditions: []
  dispellable: true
  linkedEffectGroupId: null
  linkedEffectGroupRole: null
  reapply:
    existingRemaining:
      op: EQ
      value: 1
    count: 2
  removeOnSourceDefeated: false
```

| フィールド               | 型          | 必須 | 制約                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------ | ----------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `timeLimit`              | object      | —    | 省略時は即時効果                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `consumption`            | object      | —    | 消費型効果                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `expiration`             | object      | —    | 特殊失効                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `dispellable`            | boolean     | —    | 省略時 true                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `linkedEffectGroupId`    | string/null | —    | 親子連動                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `linkedEffectGroupRole`  | enum        | —    | `PARENT` / `CHILD`。`linkedEffectGroupId`必須。省略時は理由を問わずグループ全体へ対称にカスケードするレガシー扱い                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `linkedEffectGroupScope` | enum        | —    | `BATTLE` / `HOLDER` / `SKILL_USE` / `SKILL_USE_ANY_HOLDER`。`linkedEffectGroupId`必須。省略時`BATTLE`（同じIDのメンバーを保持ユニットを問わず連動させる）。`HOLDER`は同じ保持ユニットのメンバーとだけ連動する。`SKILL_USE`は付与分ごとに連動する — `PARENT`は自身の付与分、`CHILD`は付与時点で同じ保持ユニットへ同じスキル使用で付与された同じグループの最新の`PARENT`に紐づき、紐づく`PARENT`が無い`CHILD`は付与しない（`SKIPPED`）。`CHILD`は同じスキル・Memoryの中で`PARENT`より後に並べる。`APPLY_MARKER`の`SKILL_USE`は`stack.policy`が`ADD`／`KEEP_EXISTING`の場合だけ宣言でき、`REFRESH`／`REPLACE`は付与分を作り直して前の付与の子を親から切り離すためCatalogロード時に拒否する（`UNSUPPORTED_SKILL_USE_LINKED_GROUP_SCOPE`）（R-EFF-09）。`SKILL_USE_ANY_HOLDER`は保持ユニットを問わず、同じスキル使用で付与されたメンバーだけで連動する（キーは`linkedEffectGroupId`と付与時の`SkillUseId`）— 自身へのシールド（`PARENT`）と味方が保持するリンク（`CHILD`）のように、1回のスキル使用で別々のユニットへ付与したセットを使用ごとに独立して連動させる。付与分ごとの識別子を持たないため、同じグループの`PARENT`を1つのEffectSequenceで2つ以上参照する・`REPEAT`の中で参照する・複数体へ解決し得る対象へ付与する定義、命中時付与（DAMAGEの`hitConfirmedEffects`・追撃の`onHitEffects`・`APPLY_SUBUNIT`の`additionalDamage.debuff`）から参照する定義はCatalogロード時に拒否する（`AMBIGUOUS_SKILL_USE_ANY_HOLDER_PARENT`）。`APPLY_MARKER`の`REFRESH`／`REPLACE`も`SKILL_USE`と同じく拒否する。同じ`linkedEffectGroupId`を共有する定義はscopeを揃えなければならず、食い違いはCatalogロード時に拒否する（`INCONSISTENT_LINKED_EFFECT_GROUP_SCOPE`） |
| `reapply`                | object      | —    | 再付与時の動的期間（R-EFF-12）。`timeLimit`必須                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `removeOnSourceDefeated` | boolean     | —    | 付与者の戦闘不能で解除（R-EFF-10）。`APPLY_MARKER`／`APPLY_SHIELD`専用。省略時は宣言なし扱い                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

`removeOnSourceDefeated`（R-EFF-10、`MARKER_REMOVAL_ON_SOURCE_DEATH`、`M7-020`／Issue #279）: `true`を宣言したMarkerは、付与者（その付与分の`MarkerState.sourceUnitId`）が戦闘不能になった時点で、その付与者の付与分がスタック数を問わず解除され、`MarkerRemoved`（`reason: SOURCE_DEFEATED`）を発行する。同じ`linkedEffectGroupId`を持つ子効果はR-EFF-09のカスケードで連動して失効する。production Catalogの例は`ACT_AOI_ELEGANT_AS1_MARKER_KOUYOU`（「「高揚」は付与者が倒れると同時に解除される」）。

同じ契機は`APPLY_SHIELD`にも宣言できる（Issue #660）。付与者（`AppliedEffect.sourceUnitId`）が戦闘不能になった時点でこの`AppliedEffect`が失効し、`EffectExpired`（`reason: SOURCE_DEFEATED`）を発行する。`MarkerState`と異なりR-EFF-08の特殊失効条件と同じ`expireEffects`経路を共有する。

`APPLY_MARKER`／`APPLY_SHIELD`以外の`EffectActionDefinition`の`duration`へ宣言した場合はCatalogロード時点で拒否する（`UNSUPPORTED_SOURCE_DEFEATED_REMOVAL`）— それ以外の`AppliedEffect`には付与者の戦闘不能を判定する失効機構が無く（`ConditionDefinition`にもユニットの戦闘不能を判定するkindが存在しない）、宣言しても「付与自体は成功するのに付与者が倒れても何も起きない」silent partial implementationになるため。`expiration.conditions`（R-EFF-08）ではなく専用フィールドにしたのは、Marker側のexpiration機構自体が未実装（`UNSUPPORTED_MARKER_DURATION`）であり、Condition表現を導入すると同機構ごと実装する必要があるためである。

`linkedEffectGroupRole`（R-EFF-09）: `linkedEffectGroupId`が同じメンバー間のカスケード方向を明示する。`PARENT`が失効すると理由を問わず同グループ全体（他の`PARENT`・`CHILD`）へカスケードするが、`CHILD`が単独で失効してもカスケードしない（「子効果だけが消費条件で失効した場合、親効果は維持する」）。どちらのメンバーも`linkedEffectGroupRole`を持たないグループは従来どおり対称にカスケードする。

同じ`linkedEffectGroupId`は`APPLY_MARKER`（`MarkerState`を生成する）と非Marker種別（`AppliedEffect`を生成する）が混在して宣言できる — R-EFF-09第1項が「同じ`linkedEffectGroupId`を持つ`AppliedEffect`**と**`MarkerState`は親子連動グループとして扱う」と規定するcross-typeグループで、`M7-013`（Issue #267）が実装した。それまでは`catalog-integrity.ts`が`UNSUPPORTED_MARKER_LINKED_GROUP`としてCatalogロード時点で拒否していた。production Catalogの例は`TARISA_TROUBLEMAKER_PS1_LINK`（Marker「負けん気」＝`PARENT`、`ACT_TARISA_TROUBLEMAKER_PS1_ATK_UP`＝`CHILD`）と`AOI_ELEGANT_AS1_KOUYOU_LINK`（Marker「高揚」＝`PARENT`、`ACT_AOI_ELEGANT_AS1_KOUYOU_CRIT_DOWN`／`ACT_AOI_ELEGANT_AS1_KOUYOU_DOT`＝`CHILD`）。`dispellable: false`とカスケードは両立する — `REMOVE_EFFECTS`では解除できない子効果も、親Markerの解除には連動して失効する。

### timeLimit.unit

| unit        | 意味             |
| ----------- | ---------------- |
| `ACTION`    | owner の行動回数 |
| `TURN`      | ターン終了回数   |
| `BATTLE`    | 戦闘終了まで     |
| `HIT`       | ヒット数         |
| `SKILL_USE` | スキル使用回数   |

### timeLimit.countGrantTurn

`unit: TURN` だけに宣言できる `true`（省略可、`false` は受理しない）。R-EFF-06 #2 の例外で、付与されたターンの終了時にも残り回数を減らす。ターン開始時に付与して「そのターンの間」だけ効かせる効果を `{ unit: TURN, count: 1, countGrantTurn: true }` で表す（省略した `{ unit: TURN, count: 1 }` は次のターンの終了時まで残る）。

### timeLimit.countGrantAction

`unit: ACTION` だけに宣言できる `true`（省略可、`false` は受理しない）。`count: 1` とだけ組み合わせられる。R-EFF-04 #2 の例外で、付与された行動の完了時に、行動者・ownerを問わず残り回数を減らす。敵の攻撃行動を契機に付与し「その行動が終了するまで」効かせる引き寄せ・肩代わり・軽減・反射・防御補正を `{ unit: ACTION, count: 1, owner: BATTLE, countGrantAction: true }` で表す（省略すると、付与した行動の次に完了する誰かの行動まで残る）。行動の外（戦闘開始時・ターン開始時・ターン終了時）で付与した場合は、付与した解決フェーズの終了時に減らす。フェーズは効果へ記録しないため、2回目以降の減算契機を区別できず `count: 1` に限る。

### timeLimit.countGrantSkillUse

`unit: SKILL_USE` だけに宣言できる `true`（省略可、`false` は受理しない）。付与したスキル使用（AS/EX/PS）の効果処理の末尾、完了イベントの発行前に、行動者・ownerを問わず残り回数を減らす。「このスキル中のみ」「一時的に」と書かれ、そのスキルの攻撃だけを強化・弱化する補正を `{ unit: SKILL_USE, count: 1, countGrantSkillUse: true }` で表す。完了イベントを契機にするPSや次の行動へは持ち越さない。中断したスキル使用もスキルの終了として扱う。

### timeLimit.countTriggerSkillUse

`unit: SKILL_USE` だけに宣言できる `true`（省略可、`false` は受理しない）。`count: 1` とだけ組み合わせられ（`reapply.count` も1に限る）、`countGrantSkillUse` と `consumption.scope: ACTION` とは併記できない。`APPLY_DAMAGE_MOD`（`damageThreshold` を持たないもの）だけが宣言できる。PSを発動させた原因イベントが属するスキル使用（攻撃前観測なら、これから攻撃するスキル使用）に効果を結びつけ、そのスキル使用のヒットにだけ効かせ、その効果処理の末尾・完了イベントの発行前に、行動者・ownerを問わず残り回数を減らす（`R-EFF-04`）。「攻撃される直前に発動し、その攻撃を X% ガードする」ような「その攻撃だけ」の効果を `{ unit: SKILL_USE, count: 1, countTriggerSkillUse: true }` で表す。攻撃が来なかったときに後の別の攻撃（同じ行動で続く別ユニットの攻撃を含む）へ持ち越さない。原因イベントがスキル使用に属さない付与では、どのヒットにも効かず、付与したスキル使用の終了で減らす。参照できるのは `UnitBeingAttacked` だけを契機にするPSのstep（DAMAGEの `hitConfirmedEffects` を含む）に限り、ほかの契機のPS・AS/EX・Memoryからの参照と、`APPLY_FOLLOW_UP_ATTACK` の `onHitEffects`／`onHitEffect` からの参照（追撃の命中は契機より後の別の攻撃で起きる）はロード時に `TRIGGER_SKILL_USE_BINDING_UNSUPPORTED_TRIGGER` で拒否する（完了後のイベントを契機にすると、終了済みのスキル使用に結びつき失効しない）。production例は `ACT_OLGA_ONSEN_TEX_PS1_SELF_GUARD`。

### timeLimit.owner

| owner           | 意味       |
| --------------- | ---------- |
| `EFFECT_TARGET` | 効果対象   |
| `EFFECT_SOURCE` | 効果付与者 |
| `BATTLE`        | 戦闘全体   |

### consumption.kind

| kind                   | 意味                                                                                                            |
| ---------------------- | --------------------------------------------------------------------------------------------------------------- |
| `NEXT_OUTGOING_ATTACK` | 次に行う攻撃                                                                                                    |
| `NEXT_INCOMING_ATTACK` | 次に受ける攻撃                                                                                                  |
| `INCOMING_HIT`         | 被ヒットごと                                                                                                    |
| `OUTGOING_HIT`         | 与ヒットごと                                                                                                    |
| `STATUS_BLOCKED`       | 免疫で状態異常（気絶・凍結・暗闇・炎上・毒）を防いだとき。免疫自身は、実際に防いだ1件だけが消費する（R-EFF-07） |
| `ATTRACTED_SKILL`      | 誘引（`ATTRACTION`）が敵のスキルを引き付けたとき（`R-TGT-14`）                                                  |
| `LETHAL_DAMAGE`        | 致死ダメージを受けた攻撃                                                                                        |

`consumption.maxCount` は消費条件の成立回数上限を表す。上限に到達した効果は、該当する EffectAction の解決後に失効する。`NEXT_OUTGOING_ATTACK`／`NEXT_INCOMING_ATTACK` は1 DAMAGE EffectAction（全対象・全ヒット）を1回と数え、使い切った効果はスキル使用の最後のDAMAGE（保留した追加ヒットを含む）の解決後に失効する。それまでは同じスキル使用の後続のDAMAGEにも効く（R-EFF-07）。「Nヒットの間」ではなく「N回攻撃を受けるまで」「N攻撃の間」と書かれた効果・シールドはこの2つで表し、`INCOMING_HIT`／`OUTGOING_HIT` は明示的にヒット数で数える効果（1ヒット盾・Nヒット回避・2ヒットの被ダメージ増加等）に限る。`LETHAL_DAMAGE` も1 DAMAGE EffectActionを1回と数え、致死に達した攻撃の終了時に1回分だけ消費する（R-INT-01 #5）。

`consumption.damageType`（省略可、`PHYSICAL`／`EN`）は、そのダメージタイプの攻撃でだけ消費することを表す（「次のEN攻撃」）。省略時はタイプを問わない。効果自体の対象タイプ（`APPLY_DAMAGE_MOD.damageType`）とは独立に宣言する — 物理被ダメージ軽減をEN攻撃でも回数消費させる効果（`ACT_SHIRANA_LUCKY_PS2_GUARD`）があるため。

`consumption.onlyWhenConditionMet`（省略可、`true` のみ）は、補正の `condition` が成立したヒットでだけ消費することを表す（`R-EFF-07`）。`condition` を持つ `APPLY_DAMAGE_MOD` だけが宣言でき、`direction: INCOMING` は `kind: INCOMING_HIT`、`direction: OUTGOING` は `kind: OUTGOING_HIT` と組み合わせる。`condition` が無い定義、他の消費種別・向きの食い違い、`damageThreshold`（既に適用したヒットでだけ消費する）との併記、`APPLY_DAMAGE_MOD` 以外のkindはCatalogロード時に拒否する。

`consumption.scope`（省略可、`ATTACK`／`ACTION`）は1回分の範囲を表す。`ATTACK`（省略時）は1 DAMAGE EffectAction。`ACTION` はその攻撃を含む行動全体で、残数を使い切っても行動の完了まで失効せず、同じ行動内の別スキルの攻撃も覆う（`ACT_LAURA_MOUNTAIN_PS1_ATK_BUFF`: PSの隣接攻撃と元のAS、`ACT_ROSIE_CAMPAIGN_PS3_DMG_DOWN`: 契機になった敵の攻撃行動全体）。`maxCount: 1` とだけ組み合わせられる。

`damageType`・`scope` は `NEXT_OUTGOING_ATTACK`／`NEXT_INCOMING_ATTACK` 専用で、他の `kind` との組み合わせはCatalogロード時に拒否する。同じ定義由来のインスタンスを重ねて保持している場合は、1回の攻撃で全インスタンスを1回ずつ消費する（以前の `instancePolicy: OLDEST_ONLY` は廃止し、宣言するとロード時に拒否する）。

### reapply

R-EFF-12（`DYNAMIC_DURATION_ON_REAPPLY`、`M7-014`／Issue #268）: 同じ効果が付与対象に残っている場合だけ、初期残り回数を `timeLimit.count` の代わりに `reapply.count` にする。

| フィールド                | 型      | 必須 | 制約                                                       |
| ------------------------- | ------- | ---- | ---------------------------------------------------------- |
| `existingRemaining.op`    | enum    | ✓    | `GT` / `GTE` / `LT` / `LTE` / `EQ` / `NEQ`（数値比較のみ） |
| `existingRemaining.value` | integer | ✓    | 0以上。既存インスタンスの残り回数と比較する                |
| `count`                   | integer | ✓    | 1以上。差し替え後の初期残り回数                            |

期間単位（`timeLimit.unit`）とownerは差し替えない。`existingRemaining` の比較が常に同じ期間単位どうしになるようにするためであり、`timeLimit` を持たない（即時効果の）durationへ `reapply` を宣言することはできない。

「同じ効果」は、再付与が状態種別単位で1インスタンスへ集約される状態異常（`STUN`＝R-STS-02、`FREEZE`＝R-STS-03）だけを状態種別で、それ以外はすべて `effectActionDefinitionId` で一致させる（前者は付与元スキルを問わない）。`BLIND`（R-STS-04により複数インスタンスを独立処理）・`STEALTH`・`EVASION`・`DAMAGE_IMMUNITY` 等は集約されないため後者に含まれる — 解除・免疫判定の分類（R-STS-01の `STATUS` カテゴリ＝気絶・凍結・暗闇・炎上・毒）とは別の区別である。一致インスタンスが複数ある場合は残り回数が最大のものと比較する。

`APPLY_MARKER`（再付与は `stack.policy` が解決する、R-EFF-10）と `APPLY_STATUS` の `status: FREEZE`（再付与は新しい付与内容を一切反映しない、R-STS-03）には宣言できない。宣言しても評価されないため、`catalog-integrity.ts` が `UNSUPPORTED_DYNAMIC_DURATION_REAPPLY` としてCatalogロード時点で拒否する。

production例（`ACT_SIENA_DIVA_PS1_STUN`、raw「1行動の気絶を付与する。対象に1行動の気絶が付与されていた場合は、2行動の気絶に上書きする」）:

```yaml
duration:
  timeLimit:
    unit: ACTION
    count: 1
  dispellable: true
  reapply:
    existingRemaining:
      op: EQ
      value: 1
    count: 2
```

---

## TriggerDefinition

### 基本構造

```yaml
trigger:
  eventType: TurnStarted
  category: FACT
  sourceSelector: ANY
  targetSelector: ANY
  condition:
    kind: TRUE
```

### 発動契機の検証と正規化

[08のイベント定義](08_ドメインイベント.md)を基に、`domain/catalog/definitions` の型付き定義表で各種別・発行経路の直接指定可否、照合先、更新可否、分類、発生元、対象数、提供情報と提供時点を定義する。`category` は入力で省略可能。読込時に補完して内部では必須とし、矛盾は拒否する。新しい種別・区分の登録漏れを型検査で検出する。

| 表現したい条件       | 指定と制約                                                                                                                                                                                                                                               |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 会心成立・不成立     | `CriticalCheckResolved.result` の真偽                                                                                                                                                                                                                    |
| 実HP減少             | `DamageApplied.hitPointDamage`。`hpDamage` は受理しない                                                                                                                                                                                                  |
| 攻撃前・攻撃後       | `UnitBeingAttacked` は各適用対象、`UnitAttacked` は元の1体。「攻撃を受けた直後」は `DamageApplied` と `EvasionActivated`（R-ATM-03）                                                                                                                     |
| 暗闇によるMISS       | `EffectMissed` の `targetSelector` は `ANY` のみ                                                                                                                                                                                                         |
| 他の味方のPSを受けた | `PassiveResolved`、`OTHER_ALLY`、`TRIGGER_SKILL_USE_TARGET`（`SELF`）で正常完了時に1回                                                                                                                                                                   |
| マーカー増減         | 個別は `MarkerApplied`・`MarkerUpdated`・`MarkerRemoved`。解除操作は `EffectActionCompleted` の `removedStackCount` を使う。それ以外の原因（期間満了・逓減・連動など）による合計は `MarkerReductionSettled` の `cause`・`removedStackCount` を使う（08） |

1. 各trigger、対象指定、入れ子の効果・参照定義・計算式から要件を抽出する。発動必須情報と個別条件用の情報を区別する。提供不能な指定を拒否し、成立可能な経路を読み取り専用で保持する。条件付きの必須情報は候補検出時と直前に共通の検査を通す。発動必須情報は解決内容（`resolution`・`effectSequence` と、そこから参照する効果定義）が参照するもので、読込時と戦闘中が同じ抽出（[`trigger-context-needs.ts`](../../apps/api/src/domain/catalog/definitions/trigger-context-needs.ts)）を使う。契機の条件と `activationCondition` の参照は、得られなければその条件が成立しないだけなので含めない。役割の参照（`TRIGGER_UNIT`・`EVENT_UNIT`）は他のユニットで代用できないため、条件に書いた場合も含めて全経路の保証を求める。
2. 単体限定・先頭・指定攻撃の起点を区別し、複数対象からの選び方が不明な定義を拒否する。`RuntimeCounterChanged` の単体参照ではID・所有者・スコープから全更新経路を検証する。`SYSTEM` 発生元と `NONE` 対象の `SELF` 例外は独立に許可し、代替ユニットを生成しない。
3. `EVENT_PAYLOAD` のフィールド・型・演算子・列挙値と参照IDを検証する。更新定義、スキル種別、即時・チャージ、構造上の `isAttack` を同じ条件分岐内で照合し、成立し得ない組合せを拒否する。別のOR分岐の制約を混ぜない。参照IDの存在は全比較値に求め、イベントとの適合は条件が許す値にだけ求める（`NEQ`・`NOT` で除外する値は対象外）。
4. 省略した反射・リンクフラグはfalse、非該当の `statusKind` は `UNKNOWN`。`NEQ`・`NOT` で不明を真にしない。ANDは偽、ORは真で短絡し、最終結果が真のときだけ成立する。`BRANCH` が不明なら両枝を飛ばし後続へ進む。発動・消費・CTは維持する。
5. `HealingTransferred` の転送元条件はPSで `SELF`・`ALLY`・`OTHER_ALLY`・`ENEMY`、メモリーは陣営基準の `ALLY`・`ENEMY` に限る。効果対象、量、範囲の基準、`TARGET_STATE`、効果の保持・件数・マーカー条件から参照できる。戦闘不能でも値や位置を参照できるが、生存条件・適用先の制限は維持する。

定義表は [`catalog-event-types.ts`](../../apps/api/src/domain/catalog/definitions/catalog-event-types.ts) の `EVENT_DEFINITIONS` が唯一の正本で、読込時の検査と戦闘中の照合の両方が参照する。戦闘イベントの型との過不足は [`event-definition-conformance.ts`](../../apps/api/src/domain/battle/triggering/event-definition-conformance.ts) が型検査で検出する。記録しない内部の通知（`MarkerReductionSettled`）は `NOTICE_DEFINITIONS` に分け、同じ検査と照合を通す。違反には定義ID、条件の位置、実際の値、許容値を示す。

| 違反                                          | 拒否する指定                                                                                                 |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `EVENT_NOT_TRIGGERABLE`                       | 直接指定できない種別。読み替え先があればメッセージに示す                                                     |
| `EVENT_SELECTOR_UNMATCHABLE`                  | そのイベントの発生元・対象の持ち方では成立しない `sourceSelector`・`targetSelector`                          |
| `EVENT_PAYLOAD_UNKNOWN_FIELD`                 | イベントが持たないフィールド                                                                                 |
| `EVENT_PAYLOAD_TYPE_MISMATCH`                 | 型・演算子・列挙値の不一致                                                                                   |
| `EVENT_PAYLOAD_SKILL_TYPE_MISMATCH`           | イベントと同じ分岐の `skillType` が認めない種別のスキルID                                                    |
| `EVENT_PAYLOAD_RESOLUTION_KIND_MISMATCH`      | イベントを発行しない解決方式（即時・チャージ）のスキルID                                                     |
| `EVENT_PAYLOAD_IS_ATTACK_CONTRADICTION`       | 同じ分岐の `isAttack` と、指定した全スキルの構造上の攻撃有無との矛盾                                         |
| `RUNTIME_COUNTER_UPDATE_NOT_FOUND`            | 同じ分岐の `scope`・`skillDefinitionId` の範囲に更新定義が無いカウンターID                                   |
| `TRIGGER_NEVER_SATISFIED`                     | どの分岐も同時に満たせない条件                                                                               |
| `TRIGGER_CONTEXT_UNAVAILABLE`                 | 契機のどの経路も持たない発生元・対象・スキル使用への参照                                                     |
| `TRIGGER_TARGET_SINGLE_NOT_GUARANTEED`        | 1体と保証できない契機での `TRIGGER_TARGET_SINGLE`                                                            |
| `EVENT_UNIT_ROLE_NOT_GUARANTEED`              | 役割を持たない契機を1つでも含む定義での `TRIGGER_UNIT`・`EVENT_UNIT`                                         |
| `EVENT_UNIT_REFERENCE_UNSUPPORTED`            | 契機を読めない場所での `TRIGGER_UNIT`・`EVENT_UNIT`                                                          |
| `TRIGGER_SKILL_USE_DAMAGE_NEVER_SETTLED`      | 元スキル使用が確定する経路の無いPSでの合計ダメージ参照                                                       |
| `SELF_MEMORY_EQUIPPED_OUTSIDE_COUNTER_UPDATE` | Skillの `counterUpdates[].trigger.condition` 以外に置いた `SELF_MEMORY_EQUIPPED`                             |
| `DANGLING_REFERENCE`                          | 比較値・参照に書いたスキル・効果・メモリーの定義、またはマーカーの付与定義（`APPLY_MARKER`）がカタログに無い |

### マーカー・免疫の入力制約

- マーカーIDは選択・解除・計算・補正・追加ヒットを含め、同じカタログの付与定義と照合する。所持条件は1以上が前提で、件数比較の制約はConditionDefinitionの「Marker所持数の比較」に従う。
- `decay.linkedEffects` 内の同一ID・同一 `kindKey` の重複は拒否する。特定解除は各IDの同じキーに直接解除可能な付与分が存在し得るかを検証する。免疫はID完全一致で、どの経路でも免疫対象にならないと断定できる指定を拒否する。
  - 重複（`DUPLICATE_DECAY_LINKED_EFFECT_KIND`）は1つの一覧の中だけを見る。別のマーカーが同じ種類を指定するのは許可する。
  - 解除できない指定（`SPECIFIC_EFFECT_NEVER_REMOVABLE`）は、`decay.linkedEffects` と `REMOVE_EFFECTS` の `SPECIFIC_EFFECT` で指定したIDごとに判定する。同じ種類に、`dispellable: true` の継続効果を付与する定義（`APPLY_MARKER` を除く）が1件も無ければ拒否し、他のIDやカテゴリで解除できても許可しない。
  - 防げない指定（`SPECIFIC_EFFECT_NEVER_BLOCKABLE`）は、`EFFECT_IMMUNITY` の `SPECIFIC_EFFECT` で指定したIDごとに判定する。継続効果もマーカーも付与しない種類（`DAMAGE`・`HEAL`・`MODIFY_RESOURCE`・`REMOVE_EFFECTS`・`REMOVE_MARKER`・`COOLDOWN_MANIPULATION`）を指せば拒否し、他のIDやカテゴリで防げても許可しない。未定義のIDは `DANGLING_REFERENCE` が報告する。
- 状態異常を一つも防げない免疫への `STATUS_BLOCKED`（`STATUS_BLOCKED_NEVER_CONSUMED`）、またはその `maxCount` が有限の `maxBlocks` を超える指定（`STATUS_BLOCKED_EXCEEDS_MAX_BLOCKS`）は期間制限にかかわらず拒否する。状態異常を防げるのは、`STATUS`、`statKinds` で絞り込まない `DEBUFF`、または `SPECIFIC_EFFECT` に状態異常を付与する定義を1つ以上含む指定である。

関連する決定と検証条件は[決定一覧 §4](戦闘イベント決定一覧.md#topic-4)を参照。関連する決定と検証条件は[決定一覧 §6](戦闘イベント決定一覧.md#topic-6)を参照。

Memory の `BattleStarted` trigger は、編成内 Memory の API 指定順、同一 Memory 内の `triggeredEffects` 定義順で解決する。

`DamageWillBeApplied`・`EffectStepStarting`・`EffectActionStarting` は効果処理内部のTIMINGイベントであり、`TriggerDefinition.eventType` に使用できない（`07_戦闘ルール詳細.md` `R-ATM-04`。Catalogロード時の整合性検証で拒否する）。

---

## MemoryDefinition

### YAML 全体像

```yaml
memoryDefinitionId: MEM_001
triggeredEffects:
  - trigger:
      eventType: BattleStarted
      category: FACT
      condition:
        kind: TRUE
    effectSequence:
      targetBindings:
        - targetBindingId: TGT_ALL_ALLIES
          selector:
            kind: SELECT
            side: ALLY
            count: ALL
      steps:
        - kind: ACTION
          target:
            kind: BINDING
            targetBindingId: TGT_ALL_ALLIES
          actions:
            - effectActionDefinitionId: ACT_MEMORY_ATTACK_FIXED_250
metadata:
  displayName: "Colorful Bouquet"
  tags: []
```

### フィールド詳細

| フィールド           | 型       | 必須 | 制約                                                                                 |
| -------------------- | -------- | ---- | ------------------------------------------------------------------------------------ |
| `memoryDefinitionId` | string   | ✓    | 一意                                                                                 |
| `triggeredEffects`   | object[] | ✓    | 1件以上。v2唯一の表現                                                                |
| `metadata`           | object   | ✓    | displayName / tags / acquisition（[実装日と入手区分](#acquisition実装日と入手区分)） |

単純な「戦闘開始時に味方へ stat 補正」も、`APPLY_STAT_MOD` を持つ `triggeredEffects` として表現する（`eventType: BattleStarted`、`side: ALLY` の `selector`、`duration.timeLimit: { unit: BATTLE, count: 1 }`）。`modifiers` 省略記法は廃止した。

`triggeredEffects` の各要素は次を持つ。

| フィールド        | 型     | 必須 | 制約                                                                 |
| ----------------- | ------ | ---- | -------------------------------------------------------------------- |
| `trigger`         | object | ✓    | `TriggerDefinition`                                                  |
| `activationLimit` | object | -    | 発動回数の制限（`R-MEM-06`）。省略すると契機が成立するたびに発動する |
| `effectSequence`  | object | ✓    | `EffectSequence`                                                     |

`activationLimit` は `maxPerBattle`（1以上の整数）と `oncePerTriggerSkillUse`（既定値 `false`）の少なくとも一方を宣言する。`oncePerTriggerSkillUse` は、スキル使用に属することのない `eventType`（`TurnStarted` など）では働かないため、ロード時に拒否する（`MEMORY_ACTIVATION_LIMIT_WITHOUT_SKILL_USE`）。

`trigger` は1要素に1つなので、1つの効果に契機が複数あるとき（HPの割合が閾値を跨いだ被弾・継続ダメージ・HP消費など）は要素を分け、`sharedGroupId` に同じ値を書いて発動の実績を共有させる。同じ `sharedGroupId` の要素は2つ以上あり、同じ制限を宣言していなければならない。共有する範囲は1つのMemoryの中だけである。

```yaml
triggeredEffects:
  - trigger:
      eventType: HitPointReduced
      category: FACT
      sourceSelector: ANY
      targetSelector: ALLY
      condition: { kind: HP_RATIO_CROSSED, threshold: 0.5, direction: DOWN }
    activationLimit: { maxPerBattle: 1, sharedGroupId: ALLY_HALF_HP }
    effectSequence: # 省略
  - trigger:
      eventType: ResourceChanged
      category: FACT
      sourceSelector: ALLY
      targetSelector: ANY
      condition: { kind: HP_RATIO_CROSSED, threshold: 0.5, direction: DOWN }
    activationLimit: { maxPerBattle: 1, sharedGroupId: ALLY_HALF_HP }
    effectSequence: # 省略
```

Memory発動エンジン（`BattleStarted` での `triggeredEffects` 解決、`R-MEM-01`〜`04`）は M7-006（Issue #179）で実装した。

`R-MEM-04`「具体的な発生源 BattleUnit が必要なEffectActionをMemoryから使用する場合は、Catalog検証またはpreflightで拒否する」は、Catalog整合性検証の `MEMORY_REQUIRES_SOURCE_UNIT` が担う。Memory の `triggeredEffects` は次を宣言できない。

- 発生源ユニットを必要とするEffectAction種別: `DAMAGE`、`HEAL`、`APPLY_CONTINUOUS_HEAL`、`MODIFY_RESOURCE`、`COOLDOWN_MANIPULATION`、`APPLY_MARKER`（`MarkerState` は付与分ごとに付与者を持つ、[10_API設計.md](./10_API設計.md)）。
- 使用者を指す参照を payload に埋め込むEffectAction: `FormulaDefinition` の `SKILL_SOURCE`（`STAT_RATIO`/`MAX_HP_RATIO` などの `source`、`SUM`/`MIN`/`MAX`/`CLAMP` の入れ子内も含む）、`TargetReference` の `SELF`（例: `APPLY_HEALING_LINK.transferTo`）、`LAST_DAMAGE_*`/`SUM_DAMAGE_*` を読む `DAMAGE_DEALT_RATIO`/`DAMAGE_RECEIVED_RATIO`（直前・累計DAMAGE結果は使用者ごとに記録されるため、Memoryの解決では評価contextへ渡らない）。
- `DurationDefinition.timeLimit.owner: EFFECT_SOURCE`（減算契機が付与者の行動・ターン完了になるため）。ただし `DurationDefinition` 配下のそれ以外（`expiration.conditions` や `counterUpdates`）は**効果保持者**のスコープであり、そこに現れる `SELF` は保持者を指す正当な参照として受理する（`effect-expiration-condition-service.ts` は各効果の保持者を `owner` として評価する）。
- 対象参照 `SELF`（`R-MEM-04` が明示的に禁止）。
- 使用者を基準にする `TargetSelectorDefinition`（`kind: SELF`、`order` の `NEAREST`/`FARTHEST`/`SELF_LOWEST_PRIORITY`、`BINDING_DERIVED` 以外で `base` が暗黙に使用者になる `area`、`EXCLUDE_RESOLVED_UNIT` の `SELF` 参照）。
- 所有者を必要とする `ConditionDefinition`（`TriggerDefinition.condition` と EffectStep の各 condition の両方）: `POSITION_RELATION`、`RUNTIME_COUNTER`、`excludeSelf: true` の `ALIVE_UNIT_COUNT`、`TARGET_STATE` の `SIDE`、対象参照 `SELF`。
- `EffectSequence` スコープの `counterUpdates`（保持先が解決ユニットになるため）。

実行時（`FormulaEvaluator`・`TargetSelectionPolicy`・`EffectActionGroupResolver`）も同じ構成を明確なエラーで拒否するが、戦闘開始後に効果解決の途中で失敗させないため、Catalogロード時点で先に検出する。

`R-MEM-05`「Memoryが付与する効果は解除不可」は、Catalog整合性検証の `MEMORY_EFFECT_MUST_BE_UNDISPELLABLE` が担う。Memory の `triggeredEffects` が参照する EffectAction のうち `DurationDefinition` を持つもの（`APPLY_STAT_MOD`・`APPLY_DAMAGE_MOD`・`APPLY_MARKER` など）は、`duration.dispellable: false` を宣言しなければならない。`dispellable` の既定値は `true` のため、省略も拒否する。解除不可は実行時に付与元（`sourceSide`）で免除するのではなく定義側の `dispellable` だけで表す — `REMOVE_EFFECTS` と、解除できる効果の数を問う `TARGET_EFFECT_COUNT` の `dispellable` 絞り込みが同じ値を正本として読むためである。

## raw からの変換例

### 例1: 単体攻撃 + 気絶

raw:

```text
敵単体に威力301.2で攻撃し、対象に2行動分の気絶を付与する。
```

v2:

```yaml
targetBindings:
  - targetBindingId: TGT_PRIMARY
    selector:
      kind: SELECT
      side: ENEMY
      count: 1
      order:
        - DEFAULT
steps:
  - kind: ACTION
    target:
      kind: BINDING
      targetBindingId: TGT_PRIMARY
    actions:
      - effectActionDefinitionId: ACT_DAMAGE_PHYSICAL_30120
      - effectActionDefinitionId: ACT_STUN_ACTION_2
```

### 例2: 対象が生存していた場合に追加攻撃

raw:

```text
敵単体に威力20で2ヒット攻撃する。攻撃後に対象が生存していた場合、さらに威力53でもう一度攻撃を行う。
```

v2:

```yaml
steps:
  - kind: ACTION
    target:
      kind: BINDING
      targetBindingId: TGT_PRIMARY
    actions:
      - effectActionDefinitionId: ACT_DAMAGE_PHYSICAL_2000_HIT2
  - kind: BRANCH
    condition:
      kind: TARGET_STATE
      target:
        kind: BINDING
        targetBindingId: TGT_PRIMARY
      field: IS_ALIVE
      op: EQ
      value: true
    thenSteps:
      - kind: ACTION
        target:
          kind: BINDING
          targetBindingId: TGT_PRIMARY
        actions:
          - effectActionDefinitionId: ACT_DAMAGE_PHYSICAL_5300
    elseSteps: []
```

### 例3: Memory の敵前衛被ダメージ増加

raw:

```text
戦闘開始時に発動。敵前衛の受けるダメージを7.5%上昇させる
```

v2:

```yaml
triggeredEffects:
  - trigger:
      eventType: BattleStarted
      category: FACT
      condition:
        kind: TRUE
    effectSequence:
      targetBindings:
        - targetBindingId: TGT_ENEMY_FRONT
          selector:
            kind: SELECT
            side: ENEMY
            count: ALL
            filters:
              - kind: POSITION_ROW
                row: FRONT
      steps:
        - kind: ACTION
          target:
            kind: BINDING
            targetBindingId: TGT_ENEMY_FRONT
          actions:
            - effectActionDefinitionId: ACT_INCOMING_DAMAGE_UP_075
```

### 例4: 固有マーカー数に応じたダメージ増加

raw:

```text
この攻撃によるダメージは、対象に付与されている「警棒」1つにつき15%増加する(最大3つまで)
```

v2:

```yaml
kind: DAMAGE
payload:
  damageType: PHYSICAL
  formula:
    kind: SKILL_POWER
    power: 0.53
  damageModifiers:
    - kind: MARKER_COUNT_SCALE
      target:
        kind: TARGET
      markerId: MARKER_KEIBO
      perStack: 0.15
      max: 0.45
```

---

## EncounterDefinition

複合戦術演習の固定編成（R-CEX-01）を定義する。`catalog-src/encounters/<encounterId>/encounter.json` に1件ずつ置き、ディレクトリ名と `encounterId` を一致させる。

```yaml
encounterId: ENC_001
displayName: "固定編成の表示名"
active: true
units:
  - unitDefinitionId: UNIT_001_CEX
    position: { column: 1, row: FRONT }
    boss: true
  - unitDefinitionId: UNIT_002_CEX
    position: { column: 0, row: FRONT }
```

| フィールド                 | 型       | 必須 | 制約                                                                                 |
| -------------------------- | -------- | ---- | ------------------------------------------------------------------------------------ |
| `encounterId`              | string   | ✓    | `ENC_` で始まる一意なID                                                              |
| `displayName`              | string   | ✓    | 選択画面に出す名前                                                                   |
| `active`                   | boolean  | ✓    | 開催中かどうか。表示専用（R-CEX-01 #8）。複数の固定編成が同時に `true` でもよい      |
| `units`                    | object[] | ✓    | 1～5件。並び順が敵の `BattleUnitId` の順になる                                       |
| `units[].unitDefinitionId` | string   | ✓    | `COMBINED_EXERCISE_ENEMY` のユニット                                                 |
| `units[].position`         | object   | ✓    | `column` は0～2（絶対左から、R-POS-02）、`row` は `FRONT` / `REAR`。編成内で重複不可 |
| `units[].boss`             | boolean  |      | 省略時 `false`。ちょうど1件だけ `true` にする                                        |

編成ボーナスは定義に書かない。戦闘開始時に、ユニットの属性から通常どおり計算する（R-CEX-01 #6）。ボスの指定は、同じユニット定義を複数置いた編成でも区別できるように、ユニット定義ではなく参加枠に持たせる。

---

## 参照整合性規則

Catalog v3 検証器は次を確認する。

1. ID一意性。
2. Unit が参照する Skill が存在し、`skillType` が一致する。
3. Skill / Memory の `effectSequence.steps` が参照する `effectActionDefinitionId` が存在する。
4. `TargetReference.kind: BINDING` が同じ sequence 内の `targetBindings` に存在する。
5. `ConditionDefinition` と `FormulaDefinition` の参照 field が許可一覧に存在する。
6. `schemaVersion` が `3` である。
7. `triggeredEffects` を1件以上持つ Memory だけを許可する。
8. AS/EX の `triggers` は空、PS の `triggers` は1件以上。
9. EX Skill の `cost.resource` は `EX_GAUGE` で、`cost.amount` が Unit の `extraGaugeMaximum` と一致する。
10. `EFFECT_IMMUNITY` / `REMOVE_EFFECTS` の `payload.effectActionDefinitionIds`（`categories` に `SPECIFIC_EFFECT` を含む場合）が参照する `EffectActionDefinition` が存在する。
11. `decay.linkedEffects` に同じ種類の効果が重複せず、`decay.linkedEffects`・`REMOVE_EFFECTS` の `SPECIFIC_EFFECT` の各指定に直接解除できる効果が存在し得る（「マーカー・免疫の入力制約」）。
12. `EFFECT_IMMUNITY` の `SPECIFIC_EFFECT` の各指定が免疫の判定を受ける付与であり、`STATUS_BLOCKED` は状態異常を防げる免疫だけが、`maxBlocks` 以内の回数で宣言する（同上）。
13. `EncounterDefinition` が参照する Unit が存在し（`DANGLING_REFERENCE`）、`COMBINED_EXERCISE_ENEMY` である（`ENCOUNTER_UNIT_CATEGORY_MISMATCH`）。ボスがちょうど1体で（`ENCOUNTER_BOSS_NOT_SINGLE`）、配置が重複しない（`ENCOUNTER_POSITION_OVERLAP`）。
14. Memory の `metadata.acquisition.requiredAffection` が指すユニットまたは所属が、`PLAYABLE` の Unit の中に存在する（`DANGLING_REFERENCE`）。
15. `extraSkillDefinitionId` と `extraGaugeMaximum` の省略は `COMBINED_EXERCISE_ENEMY` だけに許し、そろって省略されている。

---

## Authoring への影響

Unit / Memory Markdown から Catalog v3 へ変換する際は、次をテンプレートへ追加する。

- Unit metadata: `characterName`, `characterId`, `affiliations`, `acquisition`
- Memory metadata: `acquisition`
- Unit generated fields: `baseStats.affinityBonus = 0.25`, `baseStats.criticalDamageBonus = 0.5`, `extraGaugeMaximum = EX skill cost.amount`
- Skill: `targetBindings`, `attacks`, `steps`（各DAMAGE参照の `attackKey`）
- EffectAction: `formula`, `duration`, `stacking`
- Memory: `triggeredEffects`
- 判断記録: raw 文のどの句が Target / Condition / Formula / Action / Duration に対応したか

production Catalog には source text を含めない。出典と転記根拠は authoring Markdown の front matter / source block / decisions block へ保持する。

---

## 既知の表現ギャップ（見送り中）

Catalog schema が表現できず、production 定義を近似で運用している既知のギャップ。着手トリガーを満たした時点で、schema 拡張と近似の解消をあわせて設計する。

### G-07 `APPLY_DAMAGE_MOD` の動的な相対比較条件

- 表現できないこと: 「対象HP割合が自身より低い敵にのみ与ダメージ+10%」のように、以後発生する個々の `DAMAGE` 解決のたびに、その時点の適用対象で条件を再評価する DamageModifier。`APPLY_DAMAGE_MOD` は付与時（skill使用時）に1回だけ評価されるモデルであり、条件内の `TargetReference` に「この DamageModifier が今まさに適用されようとしている対象」を指す kind が存在しない。
- 現在の近似: `UNIT_KOTOHA_REBEL` PS2（起死回生）は、付与時点の snapshot で条件を評価する近似で production Catalog へ定義している。
- 着手トリガー: per-hit の条件再評価を必要とする production 定義の追加。新しい `TargetReference` kind と Damage pipeline 側の評価フックの両方の設計を要する。

### G-11 `fallback` 経由の EffectAction 差し替え

- 表現できないこと: `TargetSelectorDefinition.fallback` で対象が差し替わったとき、適用する `EffectAction` 自体（威力など）を候補経路ごとに変えること。`fallback` は対象選択のみを差し替える仕組みで、`resolution.steps[].actions[]` は選択された対象の由来（通常フィルタ経由か `fallback` 経由か）を区別しない。
- 現在の近似: リディア EX（リディアたいちょうのめいれい。原文は右列・左列に敵がいない場合、威力113.76ではなく威力100の別攻撃）は、`TGT_COLUMNS` の埋め込み `fallback` で対象選択だけを表現し、`fallback` 経由の対象にも通常と同じ `ACT_LYDIA_GENIUS_EX_DAMAGE_COLUMN`（威力113.76）を適用している。どの `resolution.steps` からも参照されない死んだ定義を残さないため、威力100の専用 EffectAction は差し替え機構が実装されるまで定義しない。
- 着手トリガー: `fallback` 経由か否かを steps へ伝播するフィールド（例: `EffectStepDefinition.target.kind: BINDING` への `viaFallback` 分岐先）を含む、対象フォールバック機構の拡張設計。

### Marker 独立カタログの未実装

- 表現できないこと: `MarkerDefinition` は Unit/Skill/EffectAction/Memory のような独立した Catalog ファイルを持たず、skill/memory 定義内のインライン参照（`MarkerId`）としてのみ存在する。スタック上限・関連効果などの Marker 固有属性は、参照側の `APPLY_MARKER` payload で都度指定しており、複数スキルが同じ Marker を共有する場合の一元的な定義場所がない。
- 現在の運用: `MarkerId` の format 検証と参照整合のみを行い、Marker の属性は参照ごとに宣言する。
- 着手トリガー: 複数定義間で共有すべき Marker 固有属性（スタック上限・関連効果）の不整合が問題になる production 定義の追加。
