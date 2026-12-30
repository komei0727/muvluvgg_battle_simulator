"""チャットが指定した変更と試行を、既存の探索基盤へ接続する。"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterable, Iterator, Sequence
from dataclasses import dataclass, field
from itertools import combinations, permutations, product
from typing import Annotated, Any, Literal, get_args

from pydantic import Field, StrictInt, create_model, model_serializer, model_validator

from ..api.contracts import MAX_RUN_INDEX
from ..experiments.search_store import SqliteSearchStore, StoredRound
from ..models import ConfigError, Gear, Position, Spec
from ..models.formation import GearGrade, GearStat, GearTier
from ..search import operations as ops
from ..search.adapter import FormatSearchAdapter
from ..search.candidate import (
    Candidate,
    CombinedCandidate,
    Origin,
    SearchCandidate,
    dump_candidate,
    effective_gears,
)
from ..search.constraints import check_candidate
from ..search.method import Allocation, Proposal, SearchMethod, TrialRequest
from ..search.problem import Matchup, SearchProblem
from ..search.view import CandidateEntry, RoundSummary, SearchView
from .matchup_trials import complete_trials
from .profile import ChangeRules, Objective, Phase, SearchProfile
from .settings import CombinedMoves, SearchMoves, SearchTrials

ROUND_ID_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$"
Index = Annotated[StrictInt, Field(ge=0)]


class FormationOperation(Spec):
    """1つの編成への操作。`formationNumber`（1始まり）は、編成を並べる形式でだけ書く。"""

    formation_number: Annotated[StrictInt, Field(ge=1)] | None = Field(
        default=None, alias="formationNumber"
    )

    @model_serializer(mode="wrap")
    def _omit_missing_number(self, handler: Any) -> dict[str, Any]:
        # 保存済みの戦術演習の指示は、この出力のハッシュで照合する。書いていない項目を足さない。
        data = handler(self)
        if self.formation_number is None:
            data.pop("formationNumber", None)
            data.pop("formation_number", None)
        return data


class ReplaceMemory(FormationOperation):
    kind: Literal["replaceMemory"] = "replaceMemory"
    index: Index
    memory_id: str = Field(alias="memoryId", min_length=1)


class SwapMemories(FormationOperation):
    kind: Literal["swapMemories"] = "swapMemories"
    first: Index
    second: Index


class MoveMemory(FormationOperation):
    kind: Literal["moveMemory"] = "moveMemory"
    index: Index
    destination: Index


class ReplaceUnit(FormationOperation):
    kind: Literal["replaceUnit"] = "replaceUnit"
    index: Index
    unit_id: str = Field(alias="unitId", min_length=1)


class MoveUnit(FormationOperation):
    kind: Literal["moveUnit"] = "moveUnit"
    index: Index
    position: Position


class SwapPositions(FormationOperation):
    kind: Literal["swapPositions"] = "swapPositions"
    first: Index
    second: Index


class SetPositions(FormationOperation):
    kind: Literal["setPositions"] = "setPositions"
    positions: tuple[Position, ...]


class SetGears(FormationOperation):
    kind: Literal["setGears"] = "setGears"
    index: Index
    gears: tuple[Gear, ...] | None


class ReplaceGear(FormationOperation):
    kind: Literal["replaceGear"] = "replaceGear"
    index: Index
    gear_index: Index = Field(alias="gearIndex")
    gear: Gear | None


class UnitSlot(Spec):
    """編成番号（1始まり）と、その編成のユニットの枠（0始まり）。"""

    formation_number: Annotated[StrictInt, Field(ge=1)] = Field(alias="formationNumber")
    index: Index

    def slot(self) -> ops.FormationSlot:
        return ops.FormationSlot(self.formation_number, self.index)


class MovedUnitSlot(UnitSlot):
    # このユニットの、移った先での配置。省くと相手のいた配置。
    position: Position | None = None


class AcrossFormations(Spec):
    """編成をまたぐ操作。編成を並べる形式でだけ書ける。"""


class SwapFormations(AcrossFormations):
    kind: Literal["swapFormations"] = "swapFormations"
    formation_numbers: tuple[StrictInt, StrictInt] = Field(alias="formationNumbers")


class ReorderFormations(AcrossFormations):
    kind: Literal["reorderFormations"] = "reorderFormations"
    # 今の編成番号を、新しい出撃順に並べたもの。
    order: tuple[StrictInt, ...] = Field(min_length=1)


class SwapUnits(AcrossFormations):
    kind: Literal["swapUnits"] = "swapUnits"
    first: MovedUnitSlot
    second: MovedUnitSlot


class CopyUnit(AcrossFormations):
    kind: Literal["copyUnit"] = "copyUnit"
    source: UnitSlot
    destination: UnitSlot
    # 再登場する先での配置。省くと、その枠にいたユニットの配置。
    position: Position | None = None


Operation = Annotated[
    ReplaceMemory
    | SwapMemories
    | MoveMemory
    | ReplaceUnit
    | MoveUnit
    | SwapPositions
    | SetPositions
    | SetGears
    | ReplaceGear
    | SwapFormations
    | ReorderFormations
    | SwapUnits
    | CopyUnit,
    Field(discriminator="kind"),
]


class ProposedChange(Spec):
    parent_id: str = Field(alias="parentId", min_length=1)
    operations: list[Operation] = Field(min_length=1)


class RoundInput(Spec):
    id: str = Field(pattern=ROUND_ID_PATTERN)
    phase: Phase = "screening"
    candidate_ids: list[str] = Field(default_factory=list, alias="candidateIds")
    proposals: list[ProposedChange] = Field(default_factory=list)
    # そのフェーズの seed の試行0〜runs−1 を、どの候補にもそろえる（評価済みは再利用）。
    runs: Annotated[StrictInt, Field(gt=0, le=MAX_RUN_INDEX + 1)] | None = None
    run_indices: list[Annotated[StrictInt, Field(ge=0, le=MAX_RUN_INDEX)]] | None = Field(
        default=None, alias="runIndices", min_length=1
    )

    @model_validator(mode="after")
    def validate_round(self) -> RoundInput:
        if not self.candidate_ids and not self.proposals:
            raise ValueError("candidateIds または proposals が要る")
        if self.runs is not None and self.run_indices is not None:
            raise ValueError("runs と runIndices は同時に指定できない")
        if self.run_indices is not None and len(set(self.run_indices)) != len(self.run_indices):
            raise ValueError("runIndices が重複している")
        return self


def _proposed_change(changes: ChangeRules) -> type[ProposedChange]:
    """形式が受け付ける操作を書ける `ProposedChange`。"""
    operations = (list[changes.operation], Field(min_length=1))
    return create_model("ProposedChange", __base__=ProposedChange, operations=operations)


def parse_round(changes: ChangeRules, raw: str) -> RoundInput:
    """JSONで書いたラウンド指示。形式が受け付けない種類の操作は弾く。"""
    proposals = (list[_proposed_change(changes)], Field(default_factory=list))
    model = create_model("RoundInput", __base__=RoundInput, proposals=proposals)
    return model.model_validate_json(raw)


def phase_seed(problem: SearchProblem, phase: Phase) -> str:
    if phase == "screening":
        return problem.execution.battle_seed
    return search_trials(problem).confirmation_seed


def saved_candidates(store: SqliteSearchStore) -> dict[str, SearchCandidate]:
    return {p.candidate_id: p.candidate for p in store.proposals() if p.accepted}


class FormationChanges:
    """編成への共通の操作の規則（`ChangeRules`）。

    固有の操作がある形式は継承して、`operation` に型を、`apply_one` と `choices` に扱いを足す。
    `moves_model` は、探索に保存した `moves` を読む型を返す。
    """

    operation: Any = Operation

    def __init__(self, moves_model: Callable[[SearchProblem], type[SearchMoves]]) -> None:
        self._moves_model = moves_model

    def moves(self, problem: SearchProblem) -> SearchMoves:
        return self._moves_model(problem).model_validate(problem.method.settings["moves"])

    def apply(
        self, problem: SearchProblem, parent: SearchCandidate, operations: Sequence[Any]
    ) -> SearchCandidate:
        """操作を順に当てる。

        編成を並べる形式では、操作ごとに番号で指した編成だけを変える。番号は、その操作の時点の出撃順。
        """
        if not isinstance(parent, CombinedCandidate):
            _check_single_formation(operations)
        moves = self.moves(problem)
        candidate = parent
        for change in operations:
            candidate = self.apply_one(problem, moves, candidate, change)
        return candidate

    def apply_one(
        self, problem: SearchProblem, moves: SearchMoves, candidate: SearchCandidate, change: Any
    ) -> SearchCandidate:
        if not isinstance(candidate, CombinedCandidate):
            return _apply_to_formation(problem, moves, candidate, change)
        if isinstance(change, AcrossFormations):
            return _apply_across(moves, candidate, change)
        return _apply_to_numbered(problem, moves, candidate, change)

    def choices(self, problem: SearchProblem, parent: SearchCandidate, kind: str) -> Iterator[Any]:
        moves = self.moves(problem)
        if not isinstance(parent, CombinedCandidate):
            yield from _operations(problem, moves, parent, kind)
        elif kind == "order":
            if isinstance(moves, CombinedMoves) and moves.reorder_formations:
                for order in permutations(range(1, len(parent.formations) + 1)):
                    yield ReorderFormations(order=order)
        else:
            spaces = problem.formation_spaces or []
            for number, (space, formation) in enumerate(
                zip(spaces, parent.formations, strict=False), start=1
            ):
                view = problem.model_copy(update={"space": space})
                for change in _operations(view, moves, formation, kind):
                    yield change.model_copy(update={"formation_number": number})


def _check_single_formation(operations: Sequence[Any]) -> None:
    across = [change.kind for change in operations if isinstance(change, AcrossFormations)]
    if across:
        raise ConfigError(
            f"{'・'.join(across)}: 編成を並べる探索（複合戦術演習・総力戦）でだけ使える操作"
        )
    numbered = [
        change.kind
        for change in operations
        if isinstance(change, FormationOperation) and change.formation_number is not None
    ]
    if numbered:
        raise ConfigError(
            f"{'・'.join(numbered)}: formationNumber は編成を並べる探索"
            "（複合戦術演習・総力戦）でだけ指定する"
        )


def _apply_to_numbered(
    problem: SearchProblem,
    moves: SearchMoves,
    candidate: CombinedCandidate,
    change: FormationOperation,
) -> CombinedCandidate:
    formations = list(candidate.formations)
    if isinstance(change, SetGears | ReplaceGear):
        raise ConfigError(f"{change.kind}: 編成を並べる探索はギアを変える操作に対応していない")
    number = change.formation_number
    if number is None:
        raise ConfigError(
            f"{change.kind}: どの編成を変えるかを formationNumber（1〜{len(formations)}）で指定する"
        )
    if number > len(formations):
        raise ConfigError(f"編成{number}: 元の候補の編成は {len(formations)} つ")
    try:
        formations[number - 1] = _apply_to_formation(problem, moves, formations[number - 1], change)
    except (ConfigError, ops.OperationError) as error:
        raise ConfigError(f"編成{number}: {error}") from error
    return CombinedCandidate(formations=tuple(formations))


def _apply_across(
    moves: SearchMoves, candidate: CombinedCandidate, change: AcrossFormations
) -> CombinedCandidate:
    reorder = isinstance(moves, CombinedMoves) and moves.reorder_formations
    match change:
        case SwapFormations(formation_numbers=(first, second)):
            check_allowed(reorder, change.kind)
            order = list(range(1, len(candidate.formations) + 1))
            for number in (first, second):
                if number not in order:
                    raise ConfigError(f"編成{number}: 元の候補の編成は {len(order)} つ")
            if first == second:
                raise ConfigError(f"{change.kind}: 同じ編成どうしは入れ替えられない")
            order[first - 1], order[second - 1] = second, first
            return ops.reorder_formations(candidate, order)
        case ReorderFormations(order=order):
            check_allowed(reorder, change.kind)
            return ops.reorder_formations(candidate, order)
        case SwapUnits(first=first, second=second):
            check_allowed(moves.replace_units, change.kind)
            if first.position is not None or second.position is not None:
                check_allowed(moves.move_units, f"{change.kind} の position")
            return ops.swap_units_between(
                candidate,
                first.slot(),
                second.slot(),
                first_position=first.position,
                second_position=second.position,
            )
        case CopyUnit(source=source, destination=destination, position=position):
            check_allowed(moves.replace_units, change.kind)
            if position is not None:
                check_allowed(moves.move_units, f"{change.kind} の position")
            return ops.copy_unit(candidate, source.slot(), destination.slot(), position)
    raise AssertionError(change)


def _apply_to_formation(
    problem: SearchProblem, moves: SearchMoves, candidate: Candidate, change: FormationOperation
) -> Candidate:
    match change:
        case ReplaceMemory(index=index, memory_id=memory):
            check_allowed(moves.replace_memories, change.kind)
            return ops.replace_memory(candidate, index, memory)
        case SwapMemories(first=first, second=second):
            check_allowed(moves.reorder_memories, change.kind)
            return ops.swap_memories(candidate, first, second)
        case MoveMemory(index=index, destination=destination):
            check_allowed(moves.reorder_memories, change.kind)
            return ops.move_memory(candidate, index, destination)
        case ReplaceUnit(index=index, unit_id=unit):
            check_allowed(moves.replace_units, change.kind)
            return ops.replace_unit(candidate, index, unit)
        case MoveUnit(index=index, position=position):
            check_allowed(moves.move_units, change.kind)
            return ops.move_unit(candidate, index, position)
        case SwapPositions(first=first, second=second):
            check_allowed(moves.move_units, change.kind)
            return ops.swap_positions(candidate, first, second)
        case SetPositions(positions=positions):
            check_allowed(moves.move_units, change.kind)
            if len(positions) != len(candidate.units):
                raise ConfigError("positions は候補のユニット数と同数で指定する")
            units = tuple(
                unit.model_copy(update={"position": position})
                for unit, position in zip(candidate.units, positions, strict=True)
            )
            return candidate.model_copy(update={"units": units})
        case SetGears(index=index, gears=gears):
            check_allowed(problem.gear.mode == "ADJUSTABLE", change.kind)
            return ops.set_gears(candidate, index, gears)
        case ReplaceGear(index=index, gear_index=slot, gear=gear):
            check_allowed(problem.gear.mode == "ADJUSTABLE", change.kind)
            if index >= len(candidate.units):
                raise ConfigError(f"ユニット枠 {index} が範囲外")
            items = effective_gears(problem, candidate.units[index])
            if slot > len(items) or (slot == len(items) and gear is None):
                raise ConfigError(f"ギア枠 {slot} が範囲外")
            items[slot : slot + 1] = [] if gear is None else [gear]
            return ops.set_gears(candidate, index, items)
    raise AssertionError(change)


def check_allowed(enabled: bool, kind: str) -> None:
    """探索の設定で許していない変更を弾く。"""
    if not enabled:
        raise ConfigError(f"{kind} は初期設定で無効")


def _operations(
    problem: SearchProblem, moves: SearchMoves, parent: Candidate, kind: str
) -> Iterator[Operation]:
    memory_ids = parent.memory_definition_ids
    unit_ids = parent.unit_ids()
    if kind == "memory":
        if moves.replace_memories:
            for i, memory in product(range(len(memory_ids)), problem.space.memory_pool):
                if memory_ids[i] != memory:
                    yield ReplaceMemory(index=i, memoryId=memory)
        if moves.reorder_memories:
            for a, b in combinations(range(len(memory_ids)), 2):
                yield SwapMemories(first=a, second=b)
            for a, b in permutations(range(len(memory_ids)), 2):
                yield MoveMemory(index=a, destination=b)
    elif kind == "unit" and moves.replace_units:
        for i, unit in product(range(len(unit_ids)), problem.space.unit_pool):
            if unit_ids[i] != unit:
                yield ReplaceUnit(index=i, unitId=unit)
    elif kind == "placement" and moves.move_units:
        choices = problem.space.allowed_positions or ops.ALL_POSITIONS
        for positions in permutations(choices, len(unit_ids)):
            yield SetPositions(positions=positions)
    elif kind == "gear" and problem.gear.mode == "ADJUSTABLE":
        policy = problem.gear
        options = [
            Gear(stat=stat, tier=tier, grade=grade)
            for stat, tier, grade in product(
                get_args(GearStat) if policy.allowed_stats is None else policy.allowed_stats,
                get_args(GearTier) if policy.allowed_tiers is None else policy.allowed_tiers,
                get_args(GearGrade) if policy.allowed_grades is None else policy.allowed_grades,
            )
        ]
        for i, unit in enumerate(parent.units):
            if (
                policy.adjustable_unit_ids is not None
                and unit.unit_definition_id not in policy.adjustable_unit_ids
            ):
                continue
            gears = effective_gears(problem, unit)
            for j, current in enumerate(gears):
                if current in gears[:j]:
                    continue
                yield ReplaceGear(index=i, gearIndex=j, gear=None)
                for gear in options:
                    if gear != current:
                        yield ReplaceGear(index=i, gearIndex=j, gear=gear)
            if len(gears) < policy.max_gears_per_unit:
                for gear in options:
                    yield ReplaceGear(index=i, gearIndex=len(gears), gear=gear)


# 問題の文の先頭にある枠の位置・ギアの番号（`units[2]（UNIT_X）.gears[3]: `）。
_SLOT_PREFIX = re.compile(r"^units\[\d+\](?:（(?P<unit>[^）]+)）)?(?:\.gears\[\d+\])?: ")


def rejection_reason(problem: str) -> str:
    """候補の問題の文から枠の位置・ギアの番号を除き、同じ理由をまとめられる文にする。"""
    match = _SLOT_PREFIX.match(problem)
    if match is None:
        return problem
    rest = problem[match.end() :]
    return rest if match["unit"] is None else f"{match['unit']}: {rest}"


@dataclass
class RejectionSummary:
    """列挙で弾いた案の数と、理由ごとの件数・最初の例（変更の内容）。"""

    count: int = 0
    reasons: dict[str, int] = field(default_factory=dict)
    examples: dict[str, dict] = field(default_factory=dict)

    def add(self, problems: list[str], proposal: ProposedChange) -> None:
        self.count += 1
        for reason in dict.fromkeys(rejection_reason(p) for p in problems):
            self.reasons[reason] = self.reasons.get(reason, 0) + 1
            self.examples.setdefault(reason, proposal.model_dump(mode="json", by_alias=True))

    def dump(self) -> dict:
        ordered = sorted(self.reasons.items(), key=lambda item: -item[1])
        return {
            "count": self.count,
            "reasons": [
                {"reason": reason, "count": count, "example": self.examples[reason]}
                for reason, count in ordered
            ],
        }


def enumerate_candidates(
    problem: SearchProblem,
    adapter: FormatSearchAdapter,
    changes: ChangeRules,
    parent: SearchCandidate,
    kind: str,
    rejected: RejectionSummary | None = None,
) -> Iterator[dict]:
    """親から1操作で作れる有効な候補。`rejected` を渡すと、弾いた案をそこへ数える。"""
    seen = {parent.candidate_id}
    proposed = _proposed_change(changes)
    for change in changes.choices(problem, parent, kind):
        candidate = changes.apply(problem, parent, [change])
        cid = candidate.candidate_id
        if cid in seen:
            continue
        seen.add(cid)
        proposal = proposed(parentId=parent.candidate_id, operations=[change])
        problems = check_candidate(problem, adapter, candidate)
        if problems:
            if rejected is not None:
                rejected.add(problems, proposal)
            continue
        yield {
            "candidateId": cid,
            "candidate": dump_candidate(candidate),
            "proposal": proposal.model_dump(mode="json", by_alias=True),
        }


def search_trials(problem: SearchProblem) -> SearchTrials:
    trials = problem.method.settings.get("trials")
    if trials is None:
        raise ConfigError("この探索には確認試行の seed が設定されていない")
    return SearchTrials.model_validate(trials)


def confirmation_submitted(
    problem: SearchProblem, rounds: Iterable[RoundSummary | StoredRound]
) -> int:
    """閉じたラウンドで確認フェーズに送った試行数（再送を含む）。"""
    seed = search_trials(problem).confirmation_seed
    return sum(round_.submitted_runs or 0 for round_ in rounds if round_.seed == seed)


def confirmation_reserve(problem: SearchProblem, start_count: int, used: int) -> int:
    settings = problem.method.settings.get("trials")
    if settings is None:
        return 0
    trials = SearchTrials.model_validate(settings)
    runs = trials.confirmation_runs * len(problem.trial_matchups)
    return max(0, runs * (trials.finalists + start_count) - used)


class _Interactive:
    state_version = 1

    def __init__(
        self,
        profile: SearchProfile,
        command: RoundInput | None = None,
        proposals: tuple[Proposal, ...] = (),
        objective: Objective | None = None,
        matchups: Sequence[Matchup | None] = (None,),
    ) -> None:
        self.descriptor = profile.component
        self.command = command
        self.proposals = proposals
        self.objective = objective
        self.matchups = matchups

    def dump_state(self) -> None:
        return None

    def load_state(self, state: None) -> None:
        if state is not None:
            raise ConfigError("対話型探索のチェックポイントが不正")

    def observe(self, _feedback) -> None:
        pass

    def propose(self, _view, _rng) -> tuple[Proposal, ...]:
        return self.proposals

    def allocate(self, view: SearchView, _rng) -> Allocation:
        assert self.command is not None
        command = self.command
        trials = search_trials(view.problem)
        seed = phase_seed(view.problem, command.phase)
        reserved = 0
        if command.phase == "screening":
            reserved = confirmation_reserve(
                view.problem,
                len(view.start_candidate_ids),
                confirmation_submitted(view.problem, view.rounds),
            )
        candidate_ids = dict.fromkeys(
            [*command.candidate_ids, *(p.candidate.candidate_id for p in self.proposals)]
        )
        default = (
            trials.screening_runs if command.phase == "screening" else trials.confirmation_runs
        )
        # どの候補にも同じ番号の集合を要求する。完了済みの番号は共通基盤が再利用して送らない。
        indices = (
            tuple(range(command.runs or default))
            if command.run_indices is None
            else tuple(command.run_indices)
        )
        return Allocation(
            requests=tuple(TrialRequest(cid, run_indices=indices) for cid in candidate_ids),
            seed=seed,
            reserve_runs=reserved,
        )

    def estimate(self, entry: CandidateEntry) -> dict:
        assert self.objective is not None
        estimates = {}
        for seed in dict.fromkeys(observation.seed for observation in entry.observations):
            trials = complete_trials(
                self.matchups,
                (
                    (o.matchup, o.run_index, o.observation)
                    for o in entry.observations
                    if o.seed == seed
                ),
            )
            if trials:
                estimates[seed] = self.objective.estimate(list(trials.values()))
        return estimates


def round_proposals(
    store: SqliteSearchStore, profile: SearchProfile, command: RoundInput
) -> tuple[Proposal, ...]:
    """ラウンド指示の `proposals` を、登録済みの起点へ操作を当てた候補にする。"""
    problem = store.load_problem()
    parents = saved_candidates(store)
    proposals = []
    for change in command.proposals:
        if change.parent_id not in parents:
            raise ConfigError(f"起点候補 {change.parent_id} が見つからない")
        try:
            candidate = profile.changes.apply(problem, parents[change.parent_id], change.operations)
        except IndexError as error:
            raise ConfigError(f"{change.parent_id}: 変更する枠が範囲外") from error
        proposals.append(
            Proposal(
                candidate,
                Origin(
                    kind="PROPOSED",
                    parents=(change.parent_id,),
                    operations=tuple(op.kind for op in change.operations),
                    note={"changes": change.model_dump(mode="json", by_alias=True)["operations"]},
                ),
            )
        )
    return tuple(proposals)


def interactive_method(
    profile: SearchProfile,
    store: SqliteSearchStore | None = None,
    command: RoundInput | None = None,
) -> SearchMethod:
    component = _Interactive(profile)
    if store is not None:
        proposals = () if command is None else round_proposals(store, profile, command)
        problem = store.load_problem()
        component = _Interactive(
            profile, command, proposals, profile.objective(problem), problem.trial_matchups
        )
    return SearchMethod(component, component, component)
