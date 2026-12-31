"""対戦の採点。提出された案どうしを、立案に使っていない seed で総当たりさせる。

    <leagueDir>/scoring/0001/<回>/    1回目の採点。回ごとに1つの評価実行

seed は、全員の提出がそろってから決める。先に決まっていると、その seed に合わせて案を選べてしまう。
"""

from __future__ import annotations

import secrets
import shutil
import tempfile
from collections.abc import Iterator, Mapping
from dataclasses import dataclass
from pathlib import Path

from mlgg_lab_common.api.client import EvaluationTransport
from mlgg_lab_common.api.contracts import ExecutionEnvironment
from mlgg_lab_common.evaluation.identity import match_fingerprint
from mlgg_lab_common.evaluation.models import Budget, ExecutionSettings
from mlgg_lab_common.evaluation.plan import CaseSpec, create_plan, run_range
from mlgg_lab_common.evaluation.runner import ProgressCallback, StopReason, run_evaluation
from mlgg_lab_common.inputs.catalog import Catalog
from mlgg_lab_common.interactive.trials import SavedTrial
from mlgg_lab_common.models import SIDES, ConfigError, FormationSpec
from mlgg_lab_common.search.problem import Matchup
from mlgg_lab_common.storage.layout import create_evaluation, open_evaluation, write_manifest

from .inputs import ResolvedTotalWarInput, TotalWarMatch
from .league_store import League, Submission
from .search_comparison import objective_of
from .search_objective import WinRateObjective, WinRateSettings
from .search_space import FORMAT

# 失敗した要求の送り直しに備えて、要る数の何倍まで送ってよいか。
_RESENDS = 2


@dataclass(frozen=True)
class Meeting:
    """ある参加者から見た対戦1つ。両者から見ると、送る中身は同じになる。"""

    participant: str
    matchup: Matchup
    input: ResolvedTotalWarInput
    fingerprint: str


def meetings(plans: Mapping[str, list[FormationSpec]]) -> Iterator[Meeting]:
    """`plans` は参加者ごとの案。"""
    for own in plans:
        for other in plans:
            if own == other:
                continue
            for side in SIDES:
                ally, enemy = (own, other) if side == "ALLY" else (other, own)
                match = ResolvedTotalWarInput(
                    match=TotalWarMatch(allyFormations=plans[ally], enemyFormations=plans[enemy])
                )
                fingerprint = match_fingerprint(FORMAT, match.to_request())
                yield Meeting(own, Matchup(opponentId=other, side=side), match, fingerprint)


@dataclass(frozen=True)
class RoundScores:
    """1回の採点の結果。"""

    seed: str
    settings: WinRateSettings
    # 参加者ごとの、その参加者から見た全試合。
    trials: Mapping[str, list[SavedTrial]]

    def objective(self, participant: str) -> WinRateObjective:
        """ほかの参加者を、どれも同じ重みで数える。"""
        others = [found for found in self.trials if found != participant]
        return WinRateObjective(self.settings, dict.fromkeys(others, 1.0))

    def matchups(self, participant: str) -> list[Matchup]:
        others = self.objective(participant).weights
        return [Matchup(opponentId=other, side=side) for other in others for side in SIDES]


@dataclass(frozen=True)
class Scores:
    league: League
    # 採点した評価実行の置き場所。
    directory: Path
    version: ExecutionEnvironment
    submissions: Mapping[tuple[str, str], Submission]
    rounds: Mapping[str, RoundScores]

    def round(self, round_id: str) -> RoundScores:
        return self.rounds[self.league.round(round_id).id]


class Scoring:
    def __init__(self, league: League) -> None:
        self._league = league
        self._submissions = league.submissions()
        if waiting := league.waiting():
            raise ConfigError(f"まだ全員が提出していない: {'・'.join(waiting)}")
        self._rounds = [found.id for found in league.record.rounds]
        self._participants = [found.id for found in league.record.participants]

    @property
    def latest(self) -> Path | None:
        numbers = [p for p in self._league.scoring_dir.glob("*") if p.name.isdigit()]
        return max(numbers, key=lambda p: int(p.name), default=None)

    def settings(self) -> ExecutionSettings:
        return self._league.problem(self._rounds[0]).execution.api

    def needed(self) -> int:
        """採点を新しく始めるときに要る戦闘の数。"""
        return sum(len(self._cases(found)) for found in self._rounds) * self._league.record.runs

    def start(self, catalog: Catalog) -> None:
        """seed を決め、全部の回の評価実行を作る。送信はしない。"""
        settings = self.settings().model_copy(update={"expected_catalog_revision": None})
        latest = self.latest
        number = 1 if latest is None else int(latest.name) + 1
        secret = secrets.token_hex(8)
        runs = self._league.record.runs
        building = Path(tempfile.mkdtemp(prefix=".scoring-", dir=self._league.directory))
        try:
            for found in self._rounds:
                cases = self._cases(found)
                plan = create_plan(
                    FORMAT,
                    [CaseSpec(name, match, run_range(runs)) for name, match in cases.items()],
                    seed=f"{self._league.record.id}/{found}/scoring-{secret}",
                    budget=Budget(maxSubmittedRuns=len(cases) * runs * _RESENDS),
                    settings=settings.pinned_to(catalog),
                    evaluation_id=found,
                )
                _, repository = create_evaluation(building, plan)
                repository.close()
            self._league.scoring_dir.mkdir(exist_ok=True)
            building.rename(self._league.scoring_dir / f"{number:04d}")
        except BaseException:
            shutil.rmtree(building, ignore_errors=True)
            raise

    def run(
        self,
        transport: EvaluationTransport,
        *,
        target: str | None,
        on_progress: ProgressCallback | None,
    ) -> tuple[StopReason, str | None]:
        """まだ結果の無い試合を送る。"""
        assert self.latest is not None
        version: ExecutionEnvironment | None = None
        for found in self._rounds:
            directory = self.latest / found
            with open_evaluation(directory) as repository:
                if repository.pending_trials():
                    try:
                        report = run_evaluation(
                            repository,
                            transport,
                            on_progress=on_progress,
                            target=target,
                            expected_environment=version,
                        )
                    finally:
                        write_manifest(directory, repository)
                    if report.stop_reason is not StopReason.COMPLETED:
                        return report.stop_reason, report.detail
                version = repository.environment()
        return StopReason.COMPLETED, None

    def scores(self) -> Scores:
        latest = self.latest
        if latest is None:
            raise ConfigError("まだ採点していない。league score で採点する")
        rounds, version = {}, None
        for found in self._rounds:
            with open_evaluation(latest / found, snapshot=True) as repository:
                version = repository.environment()
                if version is None or repository.pending_trials():
                    raise ConfigError("採点が終わっていない。league score で続きから進める")
                plan = repository.load_plan()
                results = repository.results()
            cases = {case.case_id: case for case in plan.cases}
            by_case: dict[str, list] = {}
            for result in results:
                by_case.setdefault(result.case_id, []).append(result)
            trials: dict[str, list[SavedTrial]] = {name: [] for name in self._participants}
            for meeting in meetings(self._plans(found)):
                trials[meeting.participant].extend(
                    SavedTrial(
                        plan.evaluation_id,
                        meeting.participant,
                        plan.seed,
                        result,
                        version,
                        cases[meeting.fingerprint].match_request,
                        plan.settings,
                        meeting.matchup,
                    )
                    for result in by_case[meeting.fingerprint]
                )
            settings = objective_of(self._league.problem(found)).settings
            rounds[found] = RoundScores(plan.seed, settings, trials)
        assert version is not None
        return Scores(self._league, latest, version, self._submissions, rounds)

    def _plans(self, round_id: str) -> dict[str, list[FormationSpec]]:
        return {name: self._submissions[round_id, name].formations for name in self._participants}

    def _cases(self, round_id: str) -> dict[str, ResolvedTotalWarInput]:
        return {m.fingerprint: m.input for m in meetings(self._plans(round_id))}
