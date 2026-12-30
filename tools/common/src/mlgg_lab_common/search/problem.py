"""探索問題（固定相手に対する味方編成の探索）の定義。

探索問題は「何を固定し、味方の何を・どの範囲で動かし、どの条件で評価するか」を自己完結で
持つ。作成時に入力（編成YAML・育成JSON）を解決して写し取り、実行途中で元ファイルを読み直さない。

- 固定条件 `fixed`: 形式別（相手編成・規定ターン数・演習対象）
- 味方の育成 `training`: 学園レベルとユニットごとのレベル・ランク・ギア・モジュール
- 探索範囲 `space`: 使用可能プール・配置・人数・固定指定
- ギア条件 `gear`: 固定／調整あり・変更可能範囲・資源制約
- 編成ごとの範囲 `formationSpaces`・登場回数の上限 `appearances`: 編成を並べる形式だけが持つ
- 試行1つで行う対戦 `matchups`: 総力戦だけが持つ
- 編成の制約 `constraints`: `space` の範囲・固定指定で書けない、ユニットの数・配置・メモリーの条件
- 起点編成 `starts`: 解決済みの候補（複数可）
- 実行条件 `execution`: 探索全体の予算・候補生成用と戦闘用のseed・接続先
- 接続情報 `method`: 手法の部品の識別子・版・手法の設定

複合戦術演習（`COMBINED_EXERCISE`）と総力戦（`TOTAL_WAR`）では、起点と候補が1〜3編成の並び
（`CombinedCandidate`）になる。候補の判定には `space` ではなく編成番号ごとの `formationSpaces` を
使い、`space` は全編成のプールの和（育成条件の写し取りとCatalogとの突き合わせに使う）を持つ。

総力戦は固定相手が1つではない。`matchups` に相手と自分の陣営の組を並べ、試行番号1つにつき、
そのすべてを1戦ずつ行う。相手の編成は `fixed` が持つ。

固定条件は形式ごとに型が違うので、共通モデルはJSONのまま持ち、解釈は各ラボのアダプター
（`search.adapter.FormatSearchAdapter`）が行う。候補（`search.candidate.Candidate`）は
味方側だけを持つので、候補操作で相手条件を変える経路は構造上ない。

目的関数・探索アルゴリズムに依存する設定は共通の項目にしない。手法の設定は
`method.settings` に不透明なJSONとして記録するだけで、共通基盤は解釈しない。
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable
from typing import Any, Literal

from pydantic import (
    ConfigDict,
    Field,
    NonNegativeInt,
    PositiveInt,
    field_validator,
    model_validator,
)
from pydantic.json_schema import SkipJsonSchema

from ..evaluation.models import Budget, ExecutionSettings
from ..models.formation import (
    MAX_FORMATION_UNITS,
    MAX_GEARS,
    MAX_MEMORIES,
    AcademyLevels,
    Column,
    Gear,
    GearGrade,
    GearStat,
    GearTier,
    ModuleOverride,
    Position,
    Row,
    Spec,
)
from ..models.participants import Side
from ..models.resolved import InputProvenance
from .candidate import MAX_COMBINED_FORMATIONS, CombinedCandidate, SearchCandidate

# 探索問題の保存形式。探索DBの保存形式（`experiments.search_store`）とは別に数える。
SEARCH_PROBLEM_FORMAT_VERSION = 1

SearchFormat = Literal["BATTLE", "TACTICAL_EXERCISE", "COMBINED_EXERCISE", "TOTAL_WAR"]
GearMode = Literal["FIXED", "ADJUSTABLE"]
GearInventory = Literal["OWNED", "UNLIMITED"]


class SearchProblemError(ValueError):
    """探索問題として成立しない。見つかった問題をすべて持つ。"""

    def __init__(self, problems: list[str]) -> None:
        self.problems = list(problems)
        super().__init__("探索問題を作れない:\n" + "\n".join(f"  - {p}" for p in self.problems))


class UnitTraining(Spec):
    """1ユニット定義の育成条件。`None` はAPIの既定値（レベル200・LR+5・ギアなし）。

    ユニットIDで引くので、入れ替えで枠へ入ったユニットにも同じ値が当たる（枠ではなく
    ユニット定義に付く）。
    """

    level: int | None = Field(default=None, ge=1)
    rank: int | None = Field(default=None, ge=0, le=5)
    gears: list[Gear] | None = Field(default=None, max_length=MAX_GEARS)
    module: ModuleOverride | None = None

    @property
    def is_specified(self) -> bool:
        return any(v is not None for v in (self.level, self.rank, self.gears, self.module))


class AllyTraining(Spec):
    """味方の育成条件。`academy_levels=None` は強化計算を使わない（`FormationSpec` と同じ意味）。"""

    academy_levels: AcademyLevels | None = Field(default=None, alias="academyLevels")
    units: dict[str, UnitTraining] = Field(default_factory=dict)

    def for_unit(self, unit_definition_id: str) -> UnitTraining:
        return self.units.get(unit_definition_id, UnitTraining())


class FixedUnit(Spec):
    """必ず編成へ入れるユニット。`position` を書くとその配置に固定する。"""

    unit_definition_id: str = Field(alias="unitDefinitionId", min_length=1)
    position: Position | None = None


class FixedMemory(Spec):
    """必ず編成へ入れるメモリー。`index` を書くとメモリー列のその位置に固定する。"""

    memory_definition_id: str = Field(alias="memoryDefinitionId", min_length=1)
    index: int | None = Field(default=None, ge=0, lt=MAX_MEMORIES)


class SearchSpace(Spec):
    """味方側の探索範囲。

    重複の既定は「許さない」: APIはR-FRM-03で同じユニットを複数枠へ置けるが、使用可能
    プールは手持ちの1体ずつを表すことが多いため、許すときは明示させる。
    """

    unit_pool: list[str] = Field(alias="unitPool", min_length=1)
    memory_pool: list[str] = Field(default_factory=list, alias="memoryPool")
    # 置いてよい配置。`None` は盤面の6か所すべて。
    allowed_positions: list[Position] | None = Field(default=None, alias="allowedPositions")
    min_units: int = Field(default=1, ge=1, le=MAX_FORMATION_UNITS, alias="minUnits")
    max_units: int = Field(
        default=MAX_FORMATION_UNITS, ge=1, le=MAX_FORMATION_UNITS, alias="maxUnits"
    )
    min_memories: int = Field(default=0, ge=0, le=MAX_MEMORIES, alias="minMemories")
    max_memories: int = Field(default=MAX_MEMORIES, ge=0, le=MAX_MEMORIES, alias="maxMemories")
    allow_duplicate_units: bool = Field(default=False, alias="allowDuplicateUnits")
    allow_duplicate_memories: bool = Field(default=False, alias="allowDuplicateMemories")
    fixed_units: list[FixedUnit] = Field(default_factory=list, alias="fixedUnits")
    fixed_memories: list[FixedMemory] = Field(default_factory=list, alias="fixedMemories")


class Matchup(Spec):
    """試行1つの中の1戦。相手と、そのとき自分（候補）がつく陣営。

    陣営で有利不利がある（行動速度が同じなら味方が先に動く、R-ORD-02）ため、相手ごとに両方の
    陣営で戦わせる。
    """

    model_config = ConfigDict(frozen=True)

    opponent_id: str = Field(alias="opponentId", min_length=1)
    side: Side


class AppearanceLimits(Spec):
    """編成を並べる形式で、1つの候補の中にユニットが登場してよい編成の数の上限。

    `default` は全ユニット、`units` はユニットごとの上限で、`units` が優先する。どちらにも
    当たらないユニットは何編成に登場してもよい（1編成の中の重複は `SearchSpace` が扱う）。
    """

    default: PositiveInt | None = None
    units: dict[str, PositiveInt] = Field(default_factory=dict)

    @model_validator(mode="after")
    def _has_a_limit(self) -> AppearanceLimits:
        if self.default is None and not self.units:
            raise ValueError("default か units が要る")
        return self

    def limit_of(self, unit_definition_id: str) -> int | None:
        return self.units.get(unit_definition_id, self.default)


class GearResourceLimit(Spec):
    """編成全体で使えるギアの数の上限。`None` の項目は「その項目を問わない」。

    例: `{tier: III, grade: S, maxCount: 4}` は「III・Sのギアは編成全体で4個まで」。
    数えるのは実際に送るギア（調整したギアと、調整しなかったユニットの育成条件のギア）。
    """

    stat: GearStat | None = None
    tier: GearTier | None = None
    grade: GearGrade | None = None
    max_count: NonNegativeInt = Field(alias="maxCount")

    def matches(self, gear: Gear) -> bool:
        return (
            (self.stat is None or gear.stat == self.stat)
            and (self.tier is None or gear.tier == self.tier)
            and (self.grade is None or gear.grade == self.grade)
        )


class GearStock(Spec):
    """保存済みの在庫台帳の1行。ギアの種類（能力・段階・等級）と、持ち主ごとの数。"""

    stat: GearStat
    tier: GearTier
    grade: GearGrade
    owners: dict[str, PositiveInt] = Field(min_length=1)


class GearPolicy(Spec):
    """ギア条件。

    - `FIXED`: 起点に書いてあるギアか、無ければ育成条件のギアを使う。候補での変更を拒否する。
    - `ADJUSTABLE`: 候補が枠ごとにギアを指定できる。指定しない枠は育成条件のギアを使う。
      許可した能力・段階・等級・個数と資源制約の範囲だけを受け入れる。

    `applies_to` は能力・段階・等級の許可を当てる範囲。`ALL` は送るギアすべて、`CHANGED` は
    育成条件のギアから変えたギア（追加・置き換え）だけで、外すことは常に許す。個数・同じ能力の
    上限・資源制約は、どちらでも送るギア全体で判定する。

    起点（`SearchProblem.starts`）にギアを書いてあるユニットは、育成条件ではなくそのギアを
    「変える前」とみなす。`adjustable_unit_ids`・能力などの許可・個数は起点から変えたユニットと
    ギアだけに掛け、起点のギアそのものには `ALL` でも掛けない。

    ギアに在庫は無いので、手持ちの数は判定しない。
    """

    mode: GearMode = "FIXED"
    # 調整してよいユニット。`None` はプールの全ユニット。
    adjustable_unit_ids: list[str] | None = Field(default=None, alias="adjustableUnitIds")
    allowed_stats: list[GearStat] | None = Field(default=None, alias="allowedStats")
    allowed_tiers: list[GearTier] | None = Field(default=None, alias="allowedTiers")
    allowed_grades: list[GearGrade] | None = Field(default=None, alias="allowedGrades")
    # 既定は `ALL`（既存の探索の判定を変えない）。
    applies_to: Literal["ALL", "CHANGED"] = Field(default="ALL", alias="appliesTo")
    # 在庫を判定していた版が保存した探索を開くためだけに残す。判定には使わない。
    inventory: SkipJsonSchema[GearInventory | None] = None
    max_gears_per_unit: int = Field(default=MAX_GEARS, ge=0, le=MAX_GEARS, alias="maxGearsPerUnit")
    resource_limits: list[GearResourceLimit] = Field(default_factory=list, alias="resourceLimits")


class CountConstraint(Spec):
    """`any_of` に挙げたもののうち、編成に入れる数の範囲。"""

    id: str = Field(min_length=1)
    any_of: list[str] = Field(alias="anyOf", min_length=1)
    min: PositiveInt | None = None
    max: NonNegativeInt | None = None

    @model_validator(mode="after")
    def _has_a_range(self) -> CountConstraint:
        if self.min is None and self.max is None:
            raise ValueError(f"制約 {self.id}: min か max が要る")
        if self.min is not None and self.max is not None and self.min > self.max:
            raise ValueError(f"制約 {self.id}: min {self.min} が max {self.max} より大きい")
        return self


class UnitCountConstraint(CountConstraint):
    # `any_of` の展開元の役割。表示にだけ使い、判定は `any_of` で行う。
    role: str | None = None


class PlacementConstraint(Spec):
    """編成に入れたときに、そのユニットを置く行・列。編成に入れることは求めない。"""

    id: str = Field(min_length=1)
    unit: str = Field(min_length=1)
    row: Row | None = None
    column: Column | None = None

    @model_validator(mode="after")
    def _has_a_place(self) -> PlacementConstraint:
        if self.row is None and self.column is None:
            raise ValueError(f"制約 {self.id}: row か column が要る")
        return self


def check_unique_ids(ids: Iterable[str]) -> None:
    repeated = [value for value, count in Counter(ids).items() if count > 1]
    if repeated:
        raise ValueError(f"制約の id が重複している: {', '.join(repeated)}")


class CompositionConstraints(Spec):
    """編成の形だけで判定できる制約。どの形式でも同じ意味を持つ。"""

    units: list[UnitCountConstraint] = Field(default_factory=list)
    placement: list[PlacementConstraint] = Field(default_factory=list)
    memories: list[CountConstraint] = Field(default_factory=list)

    @model_validator(mode="after")
    def _ids_are_unique(self) -> CompositionConstraints:
        check_unique_ids(item.id for item in (*self.units, *self.placement, *self.memories))
        return self


class ComponentDescriptor(Spec):
    """接続した部品の識別子と版。再開時に同じ部品かを確かめる。"""

    component_id: str = Field(alias="componentId", min_length=1)
    version: str = Field(min_length=1)


class MethodBinding(Spec):
    """接続する手法の部品。`settings` は手法の設定で、共通基盤は解釈せず記録だけする。"""

    proposer: ComponentDescriptor
    allocator: ComponentDescriptor
    estimator: ComponentDescriptor
    settings: dict[str, Any] = Field(default_factory=dict)


class SearchExecution(Spec):
    """実行条件。

    `candidate_seed` は候補生成・試行配分の乱数、`battle_seed` は評価APIへ送るseedで、
    互いに独立している。戦闘の乱数列は `(battle_seed, runIndex)` だけで決まり、候補ID・
    要求IDは混ぜない。`budget` は探索全体の送信試行数（再送込み）の上限。
    """

    candidate_seed: str = Field(alias="candidateSeed", min_length=1)
    battle_seed: str = Field(alias="battleSeed", min_length=1)
    budget: Budget
    api: ExecutionSettings = Field(default_factory=ExecutionSettings)


class SearchProblem(Spec):
    problem_format_version: Literal[1] = Field(
        default=SEARCH_PROBLEM_FORMAT_VERSION, alias="problemFormatVersion"
    )
    format: SearchFormat
    # 形式別の固定条件（例: 通常戦闘は `enemyFormation` と `turnLimit`）。解釈は各ラボ。
    fixed: dict[str, Any]
    # 総力戦の、試行番号1つにつき行う対戦。
    matchups: list[Matchup] | None = Field(default=None, min_length=1)
    training: AllyTraining
    space: SearchSpace
    # 編成を並べる形式の、編成番号順の範囲。長さが、候補に許す編成数の上限になる。
    formation_spaces: list[SearchSpace] | None = Field(
        default=None, alias="formationSpaces", min_length=1, max_length=MAX_COMBINED_FORMATIONS
    )
    # 編成を並べる形式の、登場回数の上限。`None` は上限なし。
    appearances: AppearanceLimits | None = None
    gear: GearPolicy = Field(default_factory=GearPolicy)
    # 在庫を判定していた版が保存した探索を開くためだけに残す。判定には使わない。
    gear_ledger: list[GearStock] | None = Field(default=None, alias="gearLedger")
    # 宣言した編成の制約。`None` は制約なし。
    constraints: CompositionConstraints | None = None
    starts: list[SearchCandidate] = Field(default_factory=list)
    execution: SearchExecution
    method: MethodBinding
    provenance: InputProvenance = Field(default_factory=InputProvenance)

    @field_validator("fixed")
    @classmethod
    def _fixed_is_not_empty(cls, value: dict[str, Any]) -> dict[str, Any]:
        if not value:
            raise ValueError("固定条件（fixed）が空")
        return value

    @property
    def is_combined(self) -> bool:
        """候補が、出撃順に並べた編成の列か。"""
        return self.format in ("COMBINED_EXERCISE", "TOTAL_WAR")

    @property
    def trial_matchups(self) -> tuple[Matchup | None, ...]:
        """試行番号1つにつき行う対戦。相手が1つに決まる形式では `None` だけ。"""
        return (None,) if self.matchups is None else tuple(self.matchups)

    @model_validator(mode="after")
    def _shape_matches_the_format(self) -> SearchProblem:
        combined = self.is_combined
        if (self.matchups is not None) != (self.format == "TOTAL_WAR"):
            raise ValueError("matchups は TOTAL_WAR だけが持ち、TOTAL_WAR には要る")
        if self.matchups is not None and len(set(self.matchups)) != len(self.matchups):
            raise ValueError("matchups が重複している")
        if any(isinstance(start, CombinedCandidate) != combined for start in self.starts):
            raise ValueError(f"形式 {self.format} と起点（starts）の形が合わない")
        if not combined:
            if self.formation_spaces is not None or self.appearances is not None:
                raise ValueError(f"{self.format} は formationSpaces・appearances を持たない")
            return self
        if self.formation_spaces is None:
            raise ValueError(f"{self.format} には formationSpaces が要る")
        # どの編成に掛けるかを書けない設定。受け取って黙って無視すると、効いていると誤解する。
        if self.constraints is not None:
            raise ValueError(f"{self.format} は constraints に対応していない")
        if self.gear.mode != "FIXED" or self.gear.resource_limits:
            raise ValueError(f"{self.format} はギア固定（資源上限なし）だけに対応している")
        return self


def dump_problem(problem: SearchProblem) -> dict[str, Any]:
    return problem.model_dump(mode="json", by_alias=True, exclude_none=True)


def load_problem(payload: dict[str, Any]) -> SearchProblem:
    version = payload.get("problemFormatVersion")
    if version != SEARCH_PROBLEM_FORMAT_VERSION:
        raise ValueError(
            f"未対応の problemFormatVersion={version!r}"
            f"（{SEARCH_PROBLEM_FORMAT_VERSION} だけを読む）"
        )
    return SearchProblem.model_validate(payload)
