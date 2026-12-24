"""制約を候補へ当てる: 設定の確認・プレビューの呼び出し・ラウンド前の判定。

プレビューは探索の `battleSeed` の試行0に乱数を固定して呼ぶ（`search show` の既定と同じ）。
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping, Sequence
from typing import Any

from mlgg_lab_common.api.client import EvaluationTransport
from mlgg_lab_common.experiments.search_store import SqliteSearchStore
from mlgg_lab_common.inputs.catalog import Catalog
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.search.candidate import Candidate
from mlgg_lab_common.search.constraints import (
    ConstraintResult,
    check_candidate,
    composition_results,
    identity,
)
from mlgg_lab_common.search.problem import (
    CompositionConstraints,
    SearchProblem,
    SearchProblemError,
    UnitCountConstraint,
)

from .search_constraint_models import (
    SearchConstraints,
    TargetingConstraint,
    saved_stat_constraints,
)
from .search_constraints import (
    Name,
    Preview,
    blocking_problems,
    describe_problem,
    matching_resolutions,
    owner_is_present,
    stat_constraint_results,
    unjudged_results,
)
from .search_preview import PreviewReplayer, pinned_environment, preview_request
from .search_space import EXERCISE_SEARCH

# 戦闘の経過で決まり、ギアで狙って動かしにくい並び順のキー。
_HARD_TO_STEER = re.compile(r"HP_RATIO|CURRENT_HP|EX_GAUGE|CUMULATIVE_DAMAGE")


class ConstraintJudge:
    """プレビューの要る制約を候補ごとに判定する。同じ候補は1度だけ問い合わせる。"""

    def __init__(
        self, problem: SearchProblem, store: SqliteSearchStore, transport: EvaluationTransport
    ) -> None:
        self._problem = problem
        self._constraints = saved_stat_constraints(problem)
        self._store = store
        self._transport = transport
        self._replayer: PreviewReplayer | None = None
        self._previews: dict[str, Preview] = {}
        # 記録した環境と今のサーバーが違うときの注意。
        self.environment_note: dict[str, Any] | None = None

    def preview(self, candidate: Candidate) -> Preview:
        """判定に使う開始時点プレビュー。"""
        cid = candidate.candidate_id
        if cid not in self._previews:
            if self._replayer is None:
                self._replayer = PreviewReplayer(
                    self._transport,
                    pinned_environment(self._store),
                    self._problem.execution.battle_seed,
                    0,
                )
            self._previews[cid], _, self.environment_note = self._replayer.fetch(
                preview_request(self._problem, candidate)
            )
        return self._previews[cid]

    def results(self, candidate: Candidate, name: Name = identity) -> list[ConstraintResult]:
        if not self._constraints:
            return []
        return stat_constraint_results(
            self._constraints, self.preview(candidate), candidate.memory_definition_ids, name
        )

    def unjudged(self, reason: str) -> list[ConstraintResult]:
        return unjudged_results(self._constraints, reason)


def round_constraint_problems(
    problem: SearchProblem, judge: ConstraintJudge, candidates: Iterable[Candidate]
) -> dict[str, list[str]]:
    """ラウンドで送る候補のうち、必須の制約に違反するものと理由。起点は判定しない。"""
    found = {}
    for candidate in candidates:
        if candidate in problem.starts:
            continue
        problems = blocking_problems(composition_results(problem, candidate))
        # ほかの違反がある候補は探索基盤が弾く。成立しない編成のプレビューは求めない。
        if not problems and not check_candidate(problem, EXERCISE_SEARCH, candidate):
            problems = blocking_problems(judge.results(candidate))
        if problems:
            found[candidate.candidate_id] = problems
    return found


# -- 作成時の確認 ---------------------------------------------------------------


def composition_constraints(
    constraints: SearchConstraints, unit_pool: Sequence[str], catalog: Catalog | None
) -> CompositionConstraints | None:
    """編成の形で判定する制約を、役割をユニットIDへ展開して取り出す。無ければ `None`。"""
    if not (constraints.units or constraints.placement or constraints.memories):
        return None
    units, problems = [], []
    for item in constraints.units:
        any_of = item.any_of
        if item.role is not None:
            if catalog is None:
                raise ConfigError(f"制約 {item.id}: role の展開には Catalog が要る")
            roles = {unit.unit_definition_id: unit.role for unit in catalog.units}
            any_of = [uid for uid in unit_pool if roles.get(uid) == item.role]
            if not any_of:
                known = sorted({roles[uid] for uid in unit_pool if roles.get(uid)})
                problems.append(
                    f"constraints.units {item.id}: 使用可能プールに役割 {item.role} の"
                    f"ユニットが無い（ある役割: {', '.join(known)}）"
                )
                continue
        units.append(
            UnitCountConstraint(
                id=item.id, anyOf=any_of, role=item.role, min=item.min, max=item.max
            )
        )
    if problems:
        raise SearchProblemError(problems)
    return CompositionConstraints(
        units=units, placement=constraints.placement, memories=constraints.memories
    )


def stat_reference_problems(problem: SearchProblem) -> list[str]:
    """行動順・付与先の制約のうち、プレビューを呼ばなくても分かる誤り。"""
    constraints = saved_stat_constraints(problem)
    pool, memory_pool = set(problem.space.unit_pool), set(problem.space.memory_pool)
    enemy = problem.fixed["enemy"]["unitDefinitionId"]
    problems = []
    for order in constraints.stat_order:
        where = f"constraints.statOrder {order.id}"
        problems.extend(
            f"{where}: {uid} が使用可能プールに無い" for uid in order.unit_ids() if uid not in pool
        )
        if not problem.space.allow_duplicate_units:
            problems.extend(
                f"{where}: 並び [{' → '.join(run)}] に同じユニットが2度ある"
                for run in order.sequence or []
                if len(set(run)) != len(run)
            )
    for aim in constraints.targeting:
        where = f"constraints.targeting {aim.id}"
        problems.extend(
            f"{where}: to の {uid} が使用可能プールにも演習の敵にも無い"
            for uid in aim.to
            if uid not in pool and uid != enemy
        )
        is_memory = aim.side == "ALLY" and aim.owner in memory_pool
        if aim.side == "ENEMY" and aim.owner != enemy:
            problems.append(f"{where}: side: ENEMY の owner は演習の敵 {enemy} だけ")
        elif aim.side == "ALLY" and not is_memory and aim.owner not in pool:
            hint = "（演習の敵のスキルなら side: ENEMY）" if aim.owner == enemy else ""
            problems.append(f"{where}: owner {aim.owner} が使用可能プールに無い{hint}")
        elif is_memory and aim.skill is not None:
            problems.append(f"{where}: owner がメモリーのときは skill を書かない")
        elif not is_memory and aim.skill is None:
            problems.append(f"{where}: owner がユニットのときは skill が要る")
    return problems


def composition_start_warnings(problem: SearchProblem) -> list[str]:
    return [
        warning
        for index, start in enumerate(problem.starts)
        for warning in _start_warnings(problem, index, composition_results(problem, start))
    ]


def check_stat_constraints(problem: SearchProblem, transport: EvaluationTransport) -> list[str]:
    """作成前に、付与先の指定が実在するかを確かめ、起点を判定して警告を返す。

    指定の誤りは `SearchProblemError`、起点の違反は警告。行動順・付与先の制約が無ければ
    APIを呼ばない。
    """
    constraints = saved_stat_constraints(problem)
    if not constraints:
        return []
    replayer = PreviewReplayer(transport, None, problem.execution.battle_seed, 0)

    def preview_of(candidate: Candidate) -> Preview:
        return replayer.fetch(preview_request(problem, candidate))[0]

    boards = [(start, preview_of(start)) for start in problem.starts]
    errors, warnings = [], []
    for aim in constraints.targeting:
        preview = next(
            (
                board
                for start, board in boards
                if owner_is_present(aim, board, start.memory_definition_ids)
            ),
            None,
        )
        if preview is None:
            preview = preview_of(_with_owner(problem, aim))
        try:
            resolutions = matching_resolutions(aim, preview)
        except ConfigError as error:
            errors.append(str(error))
            continue
        if aim.required and any(entry["contextDependent"] for entry in resolutions):
            errors.append(
                f"制約 {aim.id}: 発動の契機で対象が決まる指定で、開始時点では判定できない"
                "（書くなら required: false）"
            )
        hard = dict.fromkeys(
            key for entry in resolutions for key in entry["orderKeys"] if _HARD_TO_STEER.search(key)
        )
        if hard:
            warnings.append(
                f"制約 {aim.id}: {', '.join(hard)} で選ぶ指定は戦闘の経過で変わり、"
                "ギアでは動かしにくい"
            )
    if errors:
        raise SearchProblemError(errors)
    for index, (start, board) in enumerate(boards):
        results = stat_constraint_results(constraints, board, start.memory_definition_ids)
        warnings.extend(_start_warnings(problem, index, results))
    return warnings


def _with_owner(problem: SearchProblem, aim: TargetingConstraint) -> Candidate:
    """どの起点にもいない持ち主を、先頭の枠へ入れた編成。持つ指定を調べるためだけに使う。"""
    start = problem.starts[0]
    if aim.owner in problem.space.memory_pool:
        memories = (aim.owner, *start.memory_definition_ids[1:])
        return start.model_copy(update={"memory_definition_ids": memories})
    first = start.units[0].model_copy(update={"unit_definition_id": aim.owner, "gears": None})
    return start.model_copy(update={"units": (first, *start.units[1:])})


def _start_warnings(
    problem: SearchProblem, index: int, results: Iterable[ConstraintResult]
) -> list[str]:
    names = problem.method.settings.get("starts", [])
    start = names[index] if index < len(names) else problem.starts[index].candidate_id
    return [f"起点 {start}: {describe_problem(r)}" for r in results if r.status == "VIOLATED"]


def round_error(problems: Mapping[str, Sequence[str]], labels: Mapping[str, Sequence[str]]) -> str:
    lines = [
        f"  - {'・'.join(labels[cid]) + '（' + cid + '）' if labels.get(cid) else cid}: {reason}"
        for cid, reasons in problems.items()
        for reason in reasons
    ]
    return "制約に違反する候補があるため、試行を1件も送らない:\n" + "\n".join(lines)
