"""`search round --until-separated`: 起点を下回ると分かった案を、一次試行の途中で落とす。

指示を8戦・16戦・`runs` 戦の時点に分け、時点ごとに1つのラウンドとして送る。途中の時点では、
目的の値の差の99%区間の全体が0より下の案だけを、次の時点から外す。

- 何度も途中で判定すると、差の無い案まで「差がある」と見誤りやすくなる。そのため、判定する時点は
  増やさず、区間は `compare` の95%より広い99%を使う。
- 起点を上回って見える案は止めない。少ない試行で見えた大きな差は、試行を足すと縮むため。

判定は時点ごとに保存し、同じ指示を送り直したときは保存した判定を使う。欠けた試行が後から
埋まっても、進めた案を遡って落とさないため。
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from ..evaluation.identity import canonical_json
from ..experiments.search_store import SqliteSearchStore
from ..models import ConfigError
from ..search.runner import SearchReport, SearchStopReason
from .labels import labels_by_candidate, resolve_candidates
from .profile import SearchProfile
from .rounds import RoundInput, round_proposals, search_trials
from .trials import checkpoint_report

CHECKPOINTS = (8, 16)

# ラウンド指示と、指示を同定するハッシュを受け取って送る。
Submit = Callable[[RoundInput, str], SearchReport]


def checkpoints(runs: int) -> tuple[int, ...]:
    return (*(n for n in CHECKPOINTS if n < runs), runs)


@dataclass(frozen=True)
class _Decision:
    stopped: tuple[str, ...]
    skipped_runs: int


class UntilSeparated:
    """1つの指示の進み具合。`command` の候補は候補IDへ解決済みであること。"""

    def __init__(
        self,
        store: SqliteSearchStore,
        profile: SearchProfile,
        command: RoundInput,
        baseline: str,
    ) -> None:
        if command.phase != "screening":
            raise ConfigError(
                "--until-separated は一次試行だけで使える（確認試行は決めた試行数で行う）"
            )
        if command.run_indices is not None:
            raise ConfigError("--until-separated では runIndices ではなく runs（上限）を指定する")
        [self.baseline] = resolve_candidates(store, [baseline])
        self.store = store
        self.profile = profile
        self.limit = command.runs or search_trials(store.load_problem()).screening_runs
        self.command = command.model_copy(update={"runs": self.limit})
        self.candidate_ids = tuple(
            dict.fromkeys(
                [
                    *command.candidate_ids,
                    *(p.candidate.candidate_id for p in round_proposals(store, profile, command)),
                ]
            )
        )
        if self.baseline not in self.candidate_ids:
            raise ConfigError(f"--baseline の候補 {baseline} が、ラウンド指示の候補に無い")
        if len(self.candidate_ids) == 1:
            raise ConfigError("起点のほかに、比べる候補を1件以上指定する")
        self.checkpoints = checkpoints(self.limit)
        # どの時点のラウンドも指示全体で同定し、同じ ID で中身の違う指示を続きとみなさない。
        self.digest = hashlib.sha256(
            canonical_json(
                {
                    "command": self.command.model_dump(mode="json", by_alias=True),
                    "untilSeparated": {"baselineId": self.baseline},
                }
            ).encode()
        ).hexdigest()
        runs_by_id = {self.round_id(runs): runs for runs in self.checkpoints}
        rounds = [r for r in store.rounds() if r.submission_id in runs_by_id]
        saved = [d for d in store.decisions() if d.submission_id in runs_by_id]
        # 後の時点の ID が使われていると途中で止まるので、送る前にまとめて確かめる。元の指示の
        # ID も確かめるのは、`runs` が違うと時点の ID が1つも重ならないことがあるため。
        used = {r.submission_id: r.submission_digest for r in store.rounds() if r.submission_id}
        used |= separated_ids(store)
        for submission_id in (command.id, *runs_by_id):
            check_id(submission_id, self.digest, used)
        self._submitted = bool(rounds)
        self._decisions = {runs_by_id[d.submission_id]: _read(d.decision) for d in saved}

    def round_id(self, runs: int) -> str:
        return f"{self.command.id}-{runs}"

    @property
    def round_ids(self) -> tuple[str, ...]:
        return tuple(self.round_id(runs) for runs in self.checkpoints)

    @property
    def started(self) -> bool:
        return self._submitted or bool(self._decisions)

    @property
    def survivors(self) -> tuple[str, ...]:
        stopped = {cid for decision in self._decisions.values() for cid in decision.stopped}
        return tuple(cid for cid in self.candidate_ids if cid not in stopped)

    @property
    def finished(self) -> bool:
        """比べる案が残っていない。"""
        return self.survivors == (self.baseline,)

    def round_for(self, runs: int) -> RoundInput:
        """残っている候補を試行0〜`runs`−1 までそろえる指示。"""
        update: dict[str, Any] = {"id": self.round_id(runs), "runs": runs}
        if self._decisions:
            # 変更案は最初の時点で登録済み。
            update |= {"candidate_ids": list(self.survivors), "proposals": []}
        return self.command.model_copy(update=update)

    def run(self, submit: Submit, estimate: Submit) -> SearchReport | None:
        """残りの時点を順に送る。送る前に止まったら、その理由を返す。

        `estimate` は送らずに予算を確かめる。`None` は、比べる案がもう残っていないとき。
        """
        report = None
        if not self._submitted and not self.finished:
            # 途中で誰も落ちなくても上限まで送れることを、最初の1戦の前に確かめる。
            report = estimate(self.round_for(self.limit), self.digest)
            if report.stop_reason is not SearchStopReason.DRY_RUN:
                return report
        registered = self.store.register_instruction(self.command.id, self.digest)
        check_id(self.command.id, self.digest, {self.command.id: registered})
        for runs in self.checkpoints:
            if self.finished:
                break
            if runs in self._decisions:
                continue
            report = submit(self.round_for(runs), self.digest)
            if report.stop_reason not in (
                SearchStopReason.STEP_LIMIT_REACHED,
                SearchStopReason.ALREADY_COMPLETE,
            ):
                break
            if runs != self.limit:
                self.decide(runs)
        return report

    def decide(self, runs: int) -> None:
        """時点の試行で、起点を下回ると分かった案を決めて保存する。"""
        others = [cid for cid in self.survivors if cid != self.baseline]
        problem = self.store.load_problem()
        objective = self.profile.objective(problem)
        matchups = len(problem.trial_matchups)
        report = checkpoint_report(self.store, objective, self.baseline, others, runs)
        remaining = {
            cid: self.limit * matchups - sum(played[i] for i in range(self.limit))
            for cid, played in report.played.items()
        }
        stopped = [
            {
                "candidateId": cid,
                "delta": difference.delta,
                "confidenceInterval99": difference.interval99,
                "skippedRuns": remaining[cid],
                # 判定した時点で完了していた試行数。後から足された試行と区別する。
                "completedRuns": len(report.completed[cid]),
            }
            for cid, difference in report.differences.items()
            if difference.interval99[1] < 0
        ]
        skipped = sum(row["skippedRuns"] for row in stopped)
        if len(stopped) == len(others):
            # 比べる案が無くなると、起点の残りも送らない。
            skipped += remaining[self.baseline]
        saved = self.store.save_decision(
            self.round_id(runs),
            self.digest,
            {
                "baselineId": self.baseline,
                "runs": runs,
                "metric": report.metric,
                "stopped": stopped,
                "skippedRuns": skipped,
            },
        )
        self._decisions[runs] = _read(saved.decision)

    def summary(self) -> dict[str, Any]:
        return {
            "baselineId": self.baseline,
            "checkpoints": list(self.checkpoints),
            "stopped": stopped_candidates(self.store, self.round_ids),
            "skippedRuns": sum(d.skipped_runs for d in self._decisions.values()),
        }


def separated_ids(store: SqliteSearchStore) -> dict[str, str]:
    """途中で落とす指示と、その時点の ID。ラウンドを作らなかったものも含む。"""
    return {
        **{d.submission_id: d.submission_digest for d in store.decisions()},
        **store.instructions(),
    }


def check_id(submission_id: str, digest: str, used: Mapping[str, str | None]) -> None:
    if used.get(submission_id, digest) != digest:
        raise ConfigError(f"{submission_id}: 同じ指示IDに異なる内容")


def _read(decision: dict[str, Any]) -> _Decision:
    return _Decision(
        tuple(row["candidateId"] for row in decision["stopped"]), decision["skippedRuns"]
    )


def stopped_candidates(
    store: SqliteSearchStore, round_ids: Sequence[str] | None = None
) -> list[dict[str, Any]]:
    """途中で落とした候補を、判定した順に返す。`round_ids` を渡すと、その時点の判定だけ。"""
    labels = labels_by_candidate(store)
    return [
        {
            "candidateId": row["candidateId"],
            "labels": labels.get(row["candidateId"], []),
            "roundId": saved.submission_id,
            "runs": saved.decision["runs"],
            "baselineId": saved.decision["baselineId"],
            "metric": saved.decision["metric"],
            "delta": row["delta"],
            "confidenceInterval99": row["confidenceInterval99"],
            "skippedRuns": row["skippedRuns"],
            "completedRuns": row["completedRuns"],
        }
        for saved in store.decisions()
        if round_ids is None or saved.submission_id in round_ids
        for row in saved.decision["stopped"]
    ]


def stopped_early(store: SqliteSearchStore, result: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """`compare` の一次試行の結果のうち、途中で落としたまま試行が足されていない候補。

    複数の基準との比較で落としていれば、この比較の基準での判定を優先する。
    """
    if result["phase"] != "screening":
        return {}
    completed = {row["candidateId"]: row["candidateRuns"] for row in result["comparisons"]}
    found: dict[str, dict[str, Any]] = {}
    baseline = result["baselineId"]
    for row in sorted(stopped_candidates(store), key=lambda row: row["baselineId"] == baseline):
        cid = row["candidateId"]
        if cid in completed and completed[cid] <= row["completedRuns"]:
            found[cid] = {
                key: row[key]
                for key in (
                    "runs",
                    "roundId",
                    "baselineId",
                    "metric",
                    "delta",
                    "confidenceInterval99",
                )
            }
    return found
