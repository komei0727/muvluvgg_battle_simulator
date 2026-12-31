"""編成プールの総当たりを進める。設定に書いた対戦のうち、足りない分だけを評価する。

1編成どうし → （結果の上位から作戦を作る）→ 作戦どうし、の順に進む。止まっても、同じ設定でもう一度
実行すれば続きから進む。
"""

from __future__ import annotations

import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from typing import Any

from mlgg_lab_common.api.client import EvaluationTransport
from mlgg_lab_common.api.contracts import ExecutionEnvironment
from mlgg_lab_common.evaluation.runner import ProgressCallback, StopReason
from mlgg_lab_common.inputs.catalog import Catalog
from mlgg_lab_common.models import ConfigError

from .environment_pool import Entry, NoTeamsError, Pool, Section
from .environment_report import ranked_entries, section_report
from .environment_store import EnvironmentStore, Needed, Outcomes, battle_count, needed

_TEAMS_LATER = "作戦は、1編成どうしの結果の上位から作る。1編成の評価が終わるまで数は決まらない"


@dataclass(frozen=True)
class SectionPlan:
    """1つの総当たりに要る戦闘の数。"""

    name: str
    entries: int
    # 全部の戦闘と、そのうちまだ結果の無いもの。
    battles: int
    missing: int


@dataclass(frozen=True)
class RunOutcome:
    stop_reason: StopReason
    detail: str | None


def sections_of(
    pool: Pool, outcomes: Outcomes
) -> tuple[list[tuple[Section, dict[str, Any]]], str | None]:
    """今の結果で決まる総当たりと、その集計。作戦がまだ決まらないか作れなければ、その理由も返す。"""
    found = []
    ranked: Sequence[Entry] | None = None
    if pool.solo is not None:
        report = section_report(pool.solo, outcomes)
        found.append((pool.solo, report))
        ranked = ranked_entries(pool.solo, report) if report["complete"] else None
    teams = pool.config.teams
    if teams is not None and teams.combine is not None and ranked is None:
        return found, _TEAMS_LATER
    try:
        section = pool.teams(ranked or ())
    except NoTeamsError as error:
        return found, str(error)
    if section is not None:
        found.append((section, section_report(section, outcomes)))
    return found, None


def plan_of(section: Section, outcomes: Outcomes) -> SectionPlan:
    missing = sum(len(found.run_indices) for found in needed(section, outcomes))
    return SectionPlan(section.name, len(section.entries), battle_count(section), missing)


class EnvironmentRun:
    def __init__(
        self,
        pool: Pool,
        catalog: Catalog,
        transport: EvaluationTransport,
        *,
        new_version: bool = False,
        target: str | None = None,
        on_section: Callable[[SectionPlan], None] = lambda plan: None,
        on_progress: ProgressCallback | None = None,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._pool = pool
        self._transport = transport
        self._target = target
        self._on_section = on_section
        self._on_progress = on_progress
        self._sleep = sleep
        self._settings = pool.config.api.pinned_to(catalog)
        self._store = EnvironmentStore(pool.directory)
        self._store.check_idle()
        self._remaining = pool.config.budget.max_submitted_runs
        stored = self._store.read(pool.config.seed)
        self._version = stored.latest
        # 新しい版を確かめるまで、前の版の結果は使えない。
        self._unknown_version = new_version and stored.latest is not None
        known = stored.latest
        if known and not new_version and known.catalog_revision != catalog.catalog_revision:
            raise ConfigError(
                f"Catalog の版が変わった（{known.catalog_revision} → {catalog.catalog_revision}）。"
                "版の違う結果は混ぜられない。全部の組を評価し直すなら --new-version を付ける"
            )

    def run(self) -> RunOutcome:
        ranked: Sequence[Entry] | None = None
        solo = self._pool.solo
        if solo is not None:
            stopped = self._evaluate(solo)
            if stopped is not None:
                return stopped
            ranked = ranked_entries(solo, section_report(solo, self._outcomes()))
        teams = self._pool.teams(ranked or ())
        if teams is not None:
            stopped = self._evaluate(teams)
            if stopped is not None:
                return stopped
        return RunOutcome(StopReason.COMPLETED, None)

    def _outcomes(self) -> Outcomes:
        return self._store.read(self._pool.config.seed).of(self._version)

    def _evaluate(self, section: Section) -> RunOutcome | None:
        """足りない対戦を評価する。途中で止まったら、その理由。"""
        if self._unknown_version:
            # 版は応答で初めて分かる。1戦だけ評価して確かめ、同じ版の結果が前にあれば使う。
            first = needed(section, {})[0]
            stopped = self._send([replace(first, run_indices=first.run_indices[:1])], None)
            if stopped is not None:
                return stopped
            self._unknown_version = False
        outcomes = self._outcomes()
        self._on_section(plan_of(section, outcomes))
        missing = needed(section, outcomes)
        return self._send(missing, self._version) if missing else None

    def _send(
        self, battles: Sequence[Needed], version: ExecutionEnvironment | None
    ) -> RunOutcome | None:
        if self._remaining < 1:
            return RunOutcome(StopReason.BUDGET_EXHAUSTED, "budget.maxSubmittedRuns を使い切った")
        report, found = self._store.evaluate(
            battles,
            self._transport,
            seed=self._pool.config.seed,
            max_submitted_runs=self._remaining,
            settings=self._settings,
            version=version,
            target=self._target,
            on_progress=self._on_progress,
            sleep=self._sleep,
        )
        self._remaining -= report.counters.submitted_runs
        self._version = found or self._version
        if report.stop_reason is StopReason.COMPLETED:
            return None
        return RunOutcome(report.stop_reason, report.detail)
