"""探索問題と候補の制約検証。

- `candidate_problems`: 形式に依らない制約（使用可能プール・人数・配置・重複・固定指定・
  ギアの許可範囲・資源制約・宣言した編成の制約）。
- `composition_results`: 宣言した編成の制約（`SearchProblem.constraints`）ごとの判定。
- `check_candidate`: 上に加え、育成条件を当てた編成を形式別アダプターで対戦入力へ組み立て、
  形式固有の受理条件（配置重複・強化指定の組み合わせ等）を通す。評価計画へ載せる前に呼ぶ。
- `problem_problems`: 探索問題そのものの整合性（範囲の矛盾・起点編成の合法性等）。

ここは事前検証であり、最終的な受理判定はAPIが行う。問題は最初の1件で止めずにすべて返す。
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any, Literal

from ..models.formation import MAX_GEARS_PER_STAT, ConfigError, Gear, Position
from .adapter import FormatSearchAdapter, build_trial_input
from .candidate import (
    Candidate,
    CandidateUnit,
    CombinedCandidate,
    SearchCandidate,
    effective_gears,
    materialize,
)
from .gears import GearKey, gear_key
from .problem import CountConstraint, GearPolicy, SearchProblem, SearchSpace

ConstraintStatus = Literal["SATISFIED", "VIOLATED", "NOT_APPLICABLE", "NOT_JUDGED"]


def identity(definition_id: str) -> str:
    return definition_id


@dataclass(frozen=True)
class ConstraintResult:
    """宣言した制約1件を候補1つに当てた結果。

    - `NOT_APPLICABLE`: 制約の対象が編成にいない（違反ではない）
    - `NOT_JUDGED`: 判定に要る情報が無い
    """

    constraint_id: str
    kind: str
    status: ConstraintStatus
    # 求める条件と、候補の実際の値（どちらも表示用の文）。
    expected: str
    actual: str | None = None
    # 満たさない・判定しない理由。
    message: str | None = None
    # 判定が反転するまでの余裕。値の差で測れない制約では `None`。
    margin: float | None = None
    required: bool = True

    @property
    def blocks(self) -> bool:
        """この結果のままでは候補を評価へ進められないか。"""
        return self.required and self.status in ("VIOLATED", "NOT_JUDGED")

    def problem(self) -> str:
        optional = "" if self.required else "（任意）"
        return f"制約 {self.constraint_id}{optional}: {self.message}"

    def dump(self) -> dict[str, Any]:
        return {
            "id": self.constraint_id,
            "kind": self.kind,
            "required": self.required,
            "status": self.status,
            "expected": self.expected,
            "actual": self.actual,
            "margin": self.margin,
            "message": self.message,
        }


def _key(position: Position) -> tuple[int, str]:
    return (position.column, position.row)


def candidate_problems(problem: SearchProblem, candidate: SearchCandidate) -> list[str]:
    if isinstance(candidate, CombinedCandidate) != problem.is_combined:
        return [f"候補の形が探索問題の形式 {problem.format} と違う"]
    if isinstance(candidate, CombinedCandidate):
        return _combined_problems(problem, candidate)
    return _formation_problems(problem, candidate)


def _combined_problems(problem: SearchProblem, candidate: CombinedCandidate) -> list[str]:
    spaces = problem.formation_spaces or []
    problems: list[str] = []
    if len(candidate.formations) > len(spaces):
        problems.append(f"編成数 {len(candidate.formations)} が上限 {len(spaces)} を超える")
    for index, (space, formation) in enumerate(zip(spaces, candidate.formations, strict=False)):
        # その編成番号だけの探索とみなして、1編成の形式と同じ規則で判定する。
        view = problem.model_copy(
            update={
                "space": space,
                "starts": [
                    start.formations[index]
                    for start in problem.starts
                    if index < len(start.formations)
                ],
            }
        )
        problems.extend(f"編成{index + 1}: {p}" for p in _formation_problems(view, formation))
    if problem.appearances is not None:
        appearances = Counter(
            uid for formation in candidate.formations for uid in set(formation.unit_ids())
        )
        for uid, count in sorted(appearances.items()):
            limit = problem.appearances.limit_of(uid)
            if limit is not None and count > limit:
                problems.append(f"ユニット {uid} が {count} 編成にいる（登場回数の上限 {limit}）")
    return problems


def _formation_problems(problem: SearchProblem, candidate: Candidate) -> list[str]:
    space = problem.space
    problems: list[str] = []
    unit_ids = candidate.unit_ids()
    pool = set(space.unit_pool)

    problems.extend(
        f"units[{i}]: {uid} は使用可能プールに無い"
        for i, uid in enumerate(unit_ids)
        if uid not in pool
    )
    if not space.min_units <= len(unit_ids) <= space.max_units:
        problems.append(f"ユニット数 {len(unit_ids)} が {space.min_units}～{space.max_units} の外")
    if not space.allow_duplicate_units:
        problems.extend(
            f"ユニット {uid} が {n} 枠にある（重複を許していない）"
            for uid, n in Counter(unit_ids).items()
            if n > 1
        )

    positions = Counter(_key(unit.position) for unit in candidate.units)
    problems.extend(
        f"配置 column={c}, row={r} が重複している" for (c, r), n in positions.items() if n > 1
    )
    if space.allowed_positions is not None:
        allowed = {_key(p) for p in space.allowed_positions}
        problems.extend(
            f"units[{i}]: 配置 column={u.position.column}, row={u.position.row} は許可されていない"
            for i, u in enumerate(candidate.units)
            if _key(u.position) not in allowed
        )

    for fixed in space.fixed_units:
        placed = [u for u in candidate.units if u.unit_definition_id == fixed.unit_definition_id]
        if not placed:
            problems.append(f"固定ユニット {fixed.unit_definition_id} が無い")
        elif fixed.position is not None and all(
            _key(u.position) != _key(fixed.position) for u in placed
        ):
            problems.append(
                f"固定ユニット {fixed.unit_definition_id} が固定した配置"
                f"（column={fixed.position.column}, row={fixed.position.row}）に無い"
            )

    problems.extend(_memory_problems(problem, candidate))
    problems.extend(_gear_problems(problem, candidate))
    # 起点は宣言した制約を満たさなくてもよい（今の編成を基準として比べるため）。
    if candidate not in problem.starts:
        problems.extend(
            result.problem() for result in composition_results(problem, candidate) if result.blocks
        )
    return problems


def composition_results(
    problem: SearchProblem, candidate: Candidate, name: Callable[[str], str] = identity
) -> list[ConstraintResult]:
    """宣言した編成の制約ごとの判定。起点も同じ規則で判定した結果を返す。

    `name` は定義IDの表示名（既定はIDのまま）。
    """
    declared = problem.constraints
    if declared is None:
        return []
    results = [
        _count_result(
            unit,
            "UNITS",
            candidate.unit_ids(),
            "体",
            name,
            label=None if unit.role is None else f"役割 {unit.role}",
        )
        for unit in declared.units
    ]
    for place in declared.placement:
        wanted = ", ".join(
            f"{field}={value}"
            for field, value in (("column", place.column), ("row", place.row))
            if value is not None
        )
        placed = [u.position for u in candidate.units if u.unit_definition_id == place.unit]
        actual = "、".join(f"column={p.column}, row={p.row}" for p in placed) or None
        met = all(
            (place.column is None or p.column == place.column)
            and (place.row is None or p.row == place.row)
            for p in placed
        )
        expected = f"{name(place.unit)} は {wanted}"
        status: ConstraintStatus = "SATISFIED" if met else "VIOLATED"
        message = None if met else f"{expected} に置く（今は {actual}）"
        if not placed:
            status, message = "NOT_APPLICABLE", f"{name(place.unit)} が編成にいない"
        results.append(ConstraintResult(place.id, "PLACEMENT", status, expected, actual, message))
    results.extend(
        _count_result(memory, "MEMORIES", candidate.memory_definition_ids, "件", name)
        for memory in declared.memories
    )
    return results


def _count_result(
    constraint: CountConstraint,
    kind: str,
    ids: Sequence[str],
    counter: str,
    name: Callable[[str], str],
    label: str | None = None,
) -> ConstraintResult:
    found = [definition_id for definition_id in ids if definition_id in constraint.any_of]
    low, high = constraint.min, constraint.max
    if low is not None and low == high:
        wanted = f"{low}{counter}"
    else:
        wanted = "".join(
            [
                "" if low is None else f"{low}{counter}以上",
                "" if high is None else f"{high}{counter}以下",
            ]
        )
    expected = f"{label or '・'.join(map(name, constraint.any_of))} から{wanted}"
    names = "・".join(map(name, found))
    met = (low is None or len(found) >= low) and (high is None or len(found) <= high)
    now = f"{len(found)}{counter}" + (f": {names}" if found else "")
    return ConstraintResult(
        constraint.id,
        kind,
        "SATISFIED" if met else "VIOLATED",
        expected,
        now,
        None if met else f"{expected}が要る（今は{now}）",
    )


def _memory_problems(problem: SearchProblem, candidate: Candidate) -> list[str]:
    space = problem.space
    memories = list(candidate.memory_definition_ids)
    problems: list[str] = []
    pool = set(space.memory_pool)
    problems.extend(
        f"memoryDefinitionIds[{i}]: {mid} は使用可能プールに無い"
        for i, mid in enumerate(memories)
        if mid not in pool
    )
    if not space.min_memories <= len(memories) <= space.max_memories:
        problems.append(
            f"メモリー数 {len(memories)} が {space.min_memories}～{space.max_memories} の外"
        )
    if not space.allow_duplicate_memories:
        problems.extend(
            f"メモリー {mid} が {n} 件ある（重複を許していない）"
            for mid, n in Counter(memories).items()
            if n > 1
        )
    for fixed in space.fixed_memories:
        if fixed.memory_definition_id not in memories:
            problems.append(f"固定メモリー {fixed.memory_definition_id} が無い")
        elif fixed.index is not None and (
            fixed.index >= len(memories) or memories[fixed.index] != fixed.memory_definition_id
        ):
            problems.append(
                f"固定メモリー {fixed.memory_definition_id} が固定した位置 {fixed.index} に無い"
            )
    return problems


def _gear_problems(problem: SearchProblem, candidate: Candidate) -> list[str]:
    policy = problem.gear
    problems: list[str] = []
    if policy.mode == "FIXED":
        problems.extend(
            f"units[{i}]: ギア固定の探索でギアを変更している（{u.unit_definition_id}）"
            for i, u in enumerate(candidate.units)
            if _changes_gears(problem, u)
        )

    adjustable = None if policy.adjustable_unit_ids is None else set(policy.adjustable_unit_ids)
    sent = []
    for i, unit in enumerate(candidate.units):
        where = f"units[{i}]（{unit.unit_definition_id}）"
        equipped = effective_gears(problem, unit)
        sent.extend(equipped)
        problems.extend(
            f"{where}: 能力 {stat} のギア {count} 個が上限 {MAX_GEARS_PER_STAT} を超える"
            for stat, count in Counter(gear.stat for gear in equipped).items()
            if count > MAX_GEARS_PER_STAT
        )
        if policy.mode == "FIXED" or not _changes_gears(problem, unit):
            continue
        if adjustable is not None and unit.unit_definition_id not in adjustable:
            problems.append(f"{where}: ギアを調整してよいユニットではない")
        if len(equipped) > policy.max_gears_per_unit:
            problems.append(
                f"{where}: ギア {len(equipped)} 個が上限 {policy.max_gears_per_unit} を超える"
            )
        problems.extend(
            f"{where}.gears[{j}]: {value} は許可されていない"
            for j, gear in _judged_gears(problem, unit.unit_definition_id, equipped)
            for value in gear_violations(policy, gear)
        )

    # 資源上限はギア固定でも効く。ギアを変えなくても、ユニット選抜で編成全体の使用量は変わる。
    for limit in policy.resource_limits:
        used = sum(1 for gear in sent if limit.matches(gear))
        if used > limit.max_count:
            label = "・".join(
                str(v) for v in (limit.stat, limit.tier, limit.grade) if v is not None
            )
            problems.append(
                f"ギア資源の上限を超える（{label or '全ギア'}: {used} 個 > {limit.max_count} 個）"
            )
    return problems


def _gear_counts(gears: Sequence[Gear] | None) -> Counter[GearKey]:
    return Counter(map(gear_key, gears or ()))


@dataclass(frozen=True)
class StartGears:
    """起点での、そのユニットのギア。「変えたか」はこれと比べる。

    起点が複数あれば、どれか1つと同じなら変えていないとみなす（候補がどの起点から来たかは
    候補の内容に残らない）。
    """

    # 起点に書いてあるギア。
    written: list[Counter[GearKey]]
    # ギアを書いていない起点か、そのユニットのいない起点があるか（育成条件のギアのまま）。
    training: bool


def start_gears(problem: SearchProblem, unit_id: str) -> StartGears:
    written: list[Counter[GearKey]] = []
    training = not problem.starts
    for start in problem.starts:
        worn = [unit.gears for unit in start.units if unit.unit_definition_id == unit_id]
        written.extend(_gear_counts(gears) for gears in worn if gears is not None)
        training = training or not worn or None in worn
    return StartGears(written, training)


def _changes_gears(problem: SearchProblem, unit: CandidateUnit) -> bool:
    """枠のギアを起点から変えているか。

    起点にギアを書いていないユニットは、枠にギアを指定すれば変えたとみなす（中身が育成条件と
    同じでも）。起点に書いてあるユニットは、育成条件のギアへ戻すことも変更に数える。
    """
    start = start_gears(problem, unit.unit_definition_id)
    if unit.gears is None and start.training:
        return False
    return _gear_counts(effective_gears(problem, unit)) not in start.written


def gear_violations(policy: GearPolicy, gear: Gear) -> list[str]:
    """能力・段階・等級の許可から外れる項目。"""
    return [
        f"{label} {value}"
        for label, value, allowed in (
            ("能力", gear.stat, policy.allowed_stats),
            ("段階", gear.tier, policy.allowed_tiers),
            ("等級", gear.grade, policy.allowed_grades),
        )
        if allowed is not None and value not in allowed
    ]


def gear_exemptions(problem: SearchProblem, unit_id: str) -> list[Counter[GearKey]]:
    """能力・段階・等級の許可を当てないギアの数。これを超える分が変えたギア。

    起点に書いてあるギアは `appliesTo` に関係なく当てない。書いていなければ、`CHANGED` では
    育成条件のギアに当てず、`ALL` ではすべてに当てる。起点が複数あれば1つずつ返す。候補は
    変えた後のギアで見て、どれか1つと比べて許可を満たせばよい（混ぜて使うことはできない）。
    """
    start = start_gears(problem, unit_id)
    options = list(start.written)
    if start.training:
        kept = problem.gear.applies_to == "CHANGED"
        options.append(_gear_counts(problem.training.for_unit(unit_id).gears if kept else None))
    return options


def _judged_gears(
    problem: SearchProblem, unit_id: str, gears: Sequence[Gear]
) -> list[tuple[int, Gear]]:
    """能力・段階・等級の許可を当てるギアと、その送るギアの並びでの番号。

    変えていないギア（`gear_exemptions` のうち、違反が最も少なくなるもの）を多重集合として
    差し引き、残ったギア（追加・置き換え）だけを返す。同じギアを増やした分も変えたギアに数える。外したギアは送らないので判定しない。
    """
    forbidden = _gear_counts([g for g in gears if gear_violations(problem.gear, g)])
    options = gear_exemptions(problem, unit_id)
    kept = Counter(min(options, key=lambda option: (forbidden - option).total()))
    judged = []
    for j, gear in enumerate(gears):
        if kept[gear_key(gear)] > 0:
            kept[gear_key(gear)] -= 1
        else:
            judged.append((j, gear))
    return judged


def check_candidate(
    problem: SearchProblem, adapter: FormatSearchAdapter, candidate: SearchCandidate
) -> list[str]:
    """評価へ送れる候補かを確かめる。共通の制約を満たしたときだけ対戦入力を組み立てる。"""
    problems = candidate_problems(problem, candidate)
    if problems:
        return problems
    try:
        # 相手によって候補の合否は変わらないので、1戦ぶんだけ組み立てる。
        build_trial_input(
            adapter, problem, materialize(problem, candidate), problem.trial_matchups[0]
        )
    except ConfigError as error:
        return [f"対戦入力として成立しない: {error}"]
    return []


def _space_problems(space: SearchSpace) -> list[str]:
    """探索範囲そのものの矛盾（どの候補も満たせない範囲・プールに無い固定指定）。"""
    problems: list[str] = []
    if space.min_units > space.max_units:
        problems.append(f"minUnits {space.min_units} が maxUnits {space.max_units} より大きい")
    if space.min_memories > space.max_memories:
        problems.append(
            f"minMemories {space.min_memories} が maxMemories {space.max_memories} より大きい"
        )
    for label, values in (("unitPool", space.unit_pool), ("memoryPool", space.memory_pool)):
        problems.extend(f"{label}: {v} が重複している" for v, n in Counter(values).items() if n > 1)
    unit_pool, memory_pool = set(space.unit_pool), set(space.memory_pool)
    problems.extend(
        f"fixedUnits: {f.unit_definition_id} が使用可能プールに無い"
        for f in space.fixed_units
        if f.unit_definition_id not in unit_pool
    )
    problems.extend(
        f"fixedMemories: {f.memory_definition_id} が使用可能プールに無い"
        for f in space.fixed_memories
        if f.memory_definition_id not in memory_pool
    )
    if len(space.fixed_units) > space.max_units:
        problems.append("固定ユニットが maxUnits より多い")
    if len(space.fixed_memories) > space.max_memories:
        problems.append("固定メモリーが maxMemories より多い")
    if space.allowed_positions is not None:
        allowed = {_key(p) for p in space.allowed_positions}
        if len(allowed) < space.min_units:
            problems.append("許可した配置の数が minUnits より少ない")
        problems.extend(
            f"fixedUnits: {f.unit_definition_id} の固定配置が許可されていない"
            for f in space.fixed_units
            if f.position is not None and _key(f.position) not in allowed
        )
    return problems


def _formation_space_problems(problem: SearchProblem) -> list[str]:
    """編成番号ごとの範囲と、登場回数の上限の誤り。"""
    problems: list[str] = []
    unit_pool, memory_pool = set(problem.space.unit_pool), set(problem.space.memory_pool)
    for number, space in enumerate(problem.formation_spaces or [], start=1):
        found = _space_problems(space)
        found.extend(
            f"{label}: {definition_id} が全体の使用可能プールに無い"
            for label, ids, pool in (
                ("unitPool", space.unit_pool, unit_pool),
                ("memoryPool", space.memory_pool, memory_pool),
            )
            for definition_id in ids
            if definition_id not in pool
        )
        problems.extend(f"編成{number}: {p}" for p in found)
    if problem.appearances is not None:
        problems.extend(
            f"appearances.units: {uid} が使用可能プールに無い"
            for uid in problem.appearances.units
            if uid not in unit_pool
        )
    return problems


def problem_problems(problem: SearchProblem, adapter: FormatSearchAdapter) -> list[str]:
    policy, training = problem.gear, problem.training
    problems: list[str] = []
    if adapter.format != problem.format:
        problems.append(
            f"アダプターの形式 {adapter.format} は探索問題の形式 {problem.format} と違う"
        )
        return problems
    problems.extend(f"fixed: {p}" for p in adapter.fixed_problems(problem.fixed))

    problems.extend(_space_problems(problem.space))
    problems.extend(_formation_space_problems(problem))
    problems.extend(_declared_problems(problem))

    if training.academy_levels is None:
        problems.extend(
            f"training.units.{uid}: academyLevels が無い育成条件へ level / rank / gears / module は"
            " 指定できない"
            for uid, unit in training.units.items()
            if unit.is_specified
        )
        if policy.mode == "ADJUSTABLE":
            problems.append(
                "ギア調整ありの探索には training.academyLevels が要る（強化計算を使う）"
            )
    if policy.adjustable_unit_ids is not None:
        problems.extend(
            f"gear.adjustableUnitIds: {uid} が使用可能プールに無い"
            for uid in policy.adjustable_unit_ids
            if uid not in problem.space.unit_pool
        )

    if problems:
        # 範囲そのものが矛盾していると、起点編成の検証結果は読み違えやすいので出さない。
        return problems
    for index, start in enumerate(problem.starts):
        problems.extend(f"starts[{index}]: {p}" for p in check_candidate(problem, adapter, start))
    return problems


def _declared_problems(problem: SearchProblem) -> list[str]:
    """宣言した編成の制約そのものの誤り（プールに無いID・どの候補も満たせない数）。"""
    declared, space = problem.constraints, problem.space
    if declared is None:
        return []
    problems: list[str] = []
    groups: list[tuple[str, Sequence[CountConstraint], list[str], int, bool]] = [
        ("units", declared.units, space.unit_pool, space.max_units, space.allow_duplicate_units),
        (
            "memories",
            declared.memories,
            space.memory_pool,
            space.max_memories,
            space.allow_duplicate_memories,
        ),
    ]
    for section, constraints, pool, slots, duplicates in groups:
        for constraint in constraints:
            where = f"constraints.{section} {constraint.id}"
            outside = [uid for uid in constraint.any_of if uid not in pool]
            problems.extend(f"{where}: {uid} が使用可能プールに無い" for uid in outside)
            most = slots if duplicates else min(slots, len(set(constraint.any_of)))
            if not outside and constraint.min is not None and constraint.min > most:
                problems.append(
                    f"{where}: 最大でも{most}までなので、min {constraint.min} を満たせない"
                )
    problems.extend(
        f"constraints.placement {place.id}: {place.unit} が使用可能プールに無い"
        for place in declared.placement
        if place.unit not in space.unit_pool
    )
    return problems
