"""総当たりの結果の置き場所。足りない対戦だけを、新しい評価として足していく。

    <environmentsDir>/<id>/evaluations/0001/   1回目の `environment run`
                                       0002/   足した分だけ

結果は「送る対戦の中身・seed・試行番号」で探す。どの編成の組として評価したかには依らないので、
編成を足しても、設定の並びを変えても、評価済みの対戦はそのまま使える。版（Catalog・エンジン）の
違う結果は混ぜない。
"""

from __future__ import annotations

import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path

from mlgg_lab_common.api.client import EvaluationTransport
from mlgg_lab_common.api.contracts import ExecutionEnvironment
from mlgg_lab_common.evaluation.models import Budget, ExecutionSettings
from mlgg_lab_common.evaluation.plan import CaseSpec, create_plan
from mlgg_lab_common.evaluation.runner import ProgressCallback, RunReport, run_evaluation
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.storage.layout import (
    DB_FILE,
    create_evaluation,
    open_evaluation,
    write_manifest,
)

from .environment_pool import Battle, Section
from .search_space import FORMAT

# 対戦の中身の識別子 → 試行番号 → 勝敗（味方の側から見たもの）。
Outcomes = dict[str, dict[int, str]]


@dataclass
class StoredBattles:
    # 版ごとの結果。
    by_version: dict[ExecutionEnvironment, Outcomes] = field(default_factory=dict)
    # いちばん新しい評価の版。
    latest: ExecutionEnvironment | None = None

    def of(self, version: ExecutionEnvironment | None) -> Outcomes:
        return {} if version is None else self.by_version.get(version, {})


@dataclass(frozen=True)
class Needed:
    """まだ結果の無い対戦1つ。"""

    section: Section
    gap: int
    battle: Battle
    run_indices: tuple[int, ...]


def needed(section: Section, outcomes: Outcomes) -> list[Needed]:
    """足りない対戦。同じ中身の対戦は1つにまとめる。"""
    found: dict[str, Needed] = {}
    for gap in section.gaps:
        for battle in section.battles(gap):
            done = outcomes.get(battle.fingerprint, {})
            missing = tuple(run for run in range(section.runs) if run not in done)
            if missing:
                found.setdefault(battle.fingerprint, Needed(section, gap, battle, missing))
    return list(found.values())


def battle_count(section: Section) -> int:
    fingerprints = {b.fingerprint for gap in section.gaps for b in section.battles(gap)}
    return len(fingerprints) * section.runs


class EnvironmentStore:
    def __init__(self, directory: Path) -> None:
        self.evaluations_dir = directory / "evaluations"

    def _directories(self) -> list[Path]:
        # 作りかけで止まった評価は、DBがまだ無い。
        return sorted(path.parent for path in self.evaluations_dir.glob(f"*/{DB_FILE}"))

    def read(self, seed: str) -> StoredBattles:
        stored = StoredBattles()
        for directory in self._directories():
            with open_evaluation(directory, snapshot=True) as repository:
                version = repository.environment()
                if version is None:
                    continue
                stored.latest = version
                plan = repository.load_plan()
                if plan.seed != seed:
                    continue
                fingerprints = {case.case_id: case.match_fingerprint for case in plan.cases}
                outcomes = stored.by_version.setdefault(version, {})
                for result in repository.results():
                    runs = outcomes.setdefault(fingerprints[result.case_id], {})
                    outcome = result.observation["outcome"]
                    if runs.setdefault(result.run_index, outcome) != outcome:
                        raise ConfigError(
                            f"{directory}: 同じ版・同じ seed の対戦なのに、前の評価と勝敗が違う"
                        )
        return stored

    def check_idle(self) -> None:
        for directory in self._directories():
            with open_evaluation(directory) as repository:
                if repository.is_running():
                    raise ConfigError(f"{directory}: 別の environment run が実行している")

    def evaluate(
        self,
        battles: Sequence[Needed],
        transport: EvaluationTransport,
        *,
        seed: str,
        max_submitted_runs: int,
        settings: ExecutionSettings,
        version: ExecutionEnvironment | None,
        target: str | None,
        on_progress: ProgressCallback | None,
        sleep: Callable[[float], None] = time.sleep,
    ) -> tuple[RunReport, ExecutionEnvironment | None]:
        """`version` の結果だけを受け取る。省くと、最初の応答の版に固定する。"""
        numbers = [int(p.name) for p in self.evaluations_dir.glob("*") if p.name.isdigit()]
        plan = create_plan(
            FORMAT,
            [
                CaseSpec(n.battle.fingerprint, n.section.input_of(n.gap, n.battle), n.run_indices)
                for n in battles
            ],
            seed=seed,
            budget=Budget(maxSubmittedRuns=max_submitted_runs),
            settings=settings,
            evaluation_id=f"{max(numbers, default=0) + 1:04d}",
        )
        directory, repository = create_evaluation(self.evaluations_dir, plan)
        with repository:
            try:
                report = run_evaluation(
                    repository,
                    transport,
                    sleep=sleep,
                    on_progress=on_progress,
                    target=target,
                    expected_environment=version,
                )
            finally:
                write_manifest(directory, repository)
            return report, repository.environment()
