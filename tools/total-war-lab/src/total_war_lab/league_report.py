"""採点の結果から、順位・作戦ごとの成績・対戦表と、変更前後の手順の比較をまとめる。

立案の良し悪しは回ごとに変わるので、参加者の成績の区間は、戦闘の数ではなく回を1件と数えて求める。
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable, Sequence
from statistics import mean
from typing import Any

from mlgg_lab_common.interactive.matchup_trials import complete_trials
from mlgg_lab_common.models import ConfigError

from .league_scoring import RoundScores, Scores
from .league_store import Submission
from .search_matchups import opponent_report, rate

# 差が無いのに「差がある」と判定してよい割合。
SIGNIFICANCE = 0.05
# 差を断定できる、いちばん少ない回の数。5回では、全部の回で同じ向きになる確率が 2/32 ある。
MINIMUM_ROUNDS = 6
# 差を整数で数えるときの1の大きさ（0.01ポイント）。
_STEPS = 10_000


class Results:
    """参加者どうしの、回ごとの成績。"""

    def __init__(self, scores: Scores) -> None:
        self._scores = scores
        self.participants = [seat.id for seat in scores.league.record.participants]
        self.rounds = list(scores.rounds)
        # （回, 参加者, 相手）→ 成績。
        self._pairs: dict[tuple[str, str, str], dict[str, Any]] = {}
        for round_id, found in scores.rounds.items():
            for name in self.participants:
                for opponent, report in _reports(found, name).items():
                    self._pairs[round_id, name, opponent] = report

    def pair(self, round_id: str, participant: str, opponent: str) -> dict[str, Any]:
        """`participant` から見た対戦1組。"""
        found = self._pairs[round_id, participant, opponent]
        return found | {"result": _result(found["winRate"])}

    def win_rate(self, round_id: str, participant: str, opponents: Iterable[str]) -> float:
        return mean(
            self._pairs[round_id, participant, other]["winRate"]["value"] for other in opponents
        )

    def others(self, *names: str) -> list[str]:
        return [found for found in self.participants if found not in names]

    def score(self, round_id: str, participant: str) -> float:
        """1回の成績。ほかの参加者への勝率の平均。"""
        return self.win_rate(round_id, participant, self.others(participant))


def _reports(found: RoundScores, participant: str) -> dict[str, dict[str, Any]]:
    objective = found.objective(participant)
    trials = list(
        complete_trials(
            found.matchups(participant),
            [
                (t.matchup, t.result.run_index, t.result.observation)
                for t in found.trials[participant]
            ],
        ).values()
    )
    return {other: opponent_report(objective, trials, other) for other in objective.weights}


def _result(win_rate: dict[str, Any]) -> str:
    low, high = win_rate["confidenceInterval95"]
    return "WIN" if low > 0.5 else "LOSE" if high < 0.5 else "EVEN"


def _over_rounds(values: Sequence[float]) -> dict[str, Any]:
    return rate((value, 1) for value in values)


def league_report(scores: Scores) -> dict[str, Any]:
    results, record = Results(scores), scores.league.record
    standings = [_standing(scores, results, seat.id) for seat in record.participants]
    standings.sort(key=lambda row: (-round(row["score"]["value"], 9), row["id"]))
    losses = [
        {"round": round_id, "participant": name, "opponent": other} | found
        for round_id in results.rounds
        for name in results.participants
        for other in results.others(name)
        if (found := results.pair(round_id, name, other))["result"] == "LOSE"
    ]
    losses.sort(
        key=lambda m: (
            results.rounds.index(m["round"]),
            m["winRate"]["value"],
            m["participant"],
            m["opponent"],
        )
    )
    return {
        "id": record.id,
        "leagueDir": str(scores.league.directory),
        "conditions": {
            "runs": record.runs,
            "rounds": [
                found.model_dump(by_alias=True, include={"id", "search", "budget", "opponents"})
                | {"accounts": {name: account.id for name, account in found.accounts.items()}}
                for found in record.rounds
            ],
        },
        "seeds": {round_id: found.seed for round_id, found in scores.rounds.items()},
        "version": {
            "catalogRevision": scores.version.catalog_revision,
            "engineRevision": scores.version.engine_revision,
        },
        "standings": standings,
        "strategies": _strategies(scores, results),
        "matchups": [
            {
                "participant": name,
                "opponent": other,
                "winRate": mean(
                    results.win_rate(round_id, name, [other]) for round_id in results.rounds
                ),
                "rounds": [
                    {"id": round_id} | results.pair(round_id, name, other)
                    for round_id in results.rounds
                ],
            }
            for name in results.participants
            for other in results.others(name)
        ],
        "losses": losses,
        "plans": [_plan(found) for found in scores.submissions.values()],
        "notes": [*_account_notes(scores), *_version_notes(scores)],
    }


def _plan(found: Submission) -> dict[str, Any]:
    return {
        "round": found.round,
        "participant": found.participant,
        "candidateId": found.candidate_id,
        "reason": found.reason,
        "formations": [
            {
                "units": [
                    unit.model_dump(
                        mode="json", by_alias=True, include={"unit_definition_id", "position"}
                    )
                    for unit in formation.units
                ],
                "memoryDefinitionIds": formation.memory_definition_ids,
            }
            for formation in found.formations
        ],
    }


def _standing(scores: Scores, results: Results, name: str) -> dict[str, Any]:
    seat = scores.league.seat(name)
    rounds = [
        {
            "id": round_id,
            "score": results.score(round_id, name),
            "submittedBattles": scores.submissions[round_id, name].submitted_battles,
        }
        for round_id in results.rounds
    ]
    pairs = [
        results.pair(round_id, name, other)["result"]
        for round_id in results.rounds
        for other in results.others(name)
    ]
    return {
        "id": name,
        "strategy": seat.strategy,
        "planner": seat.planner,
        "guideDigest": seat.guide_digest,
        "score": _over_rounds([found["score"] for found in rounds]),
        "wins": pairs.count("WIN"),
        "losses": pairs.count("LOSE"),
        "even": pairs.count("EVEN"),
        "rounds": rounds,
    }


def _strategies(scores: Scores, results: Results) -> list[dict[str, Any]]:
    """作戦ごとの、ほかの作戦への勝率。同じ作戦どうしの対戦は、作戦の強さを表さない。"""
    members: dict[str | None, list[str]] = {}
    for seat in scores.league.record.participants:
        members.setdefault(seat.strategy, []).append(seat.id)
    rows = []
    for strategy, names in members.items():
        others = results.others(*names)
        found = None
        if others:
            found = _over_rounds(
                [
                    mean(results.win_rate(round_id, name, others) for name in names)
                    for round_id in results.rounds
                ]
            )
        rows.append({"strategy": strategy, "participants": names, "score": found})
    return sorted(
        rows,
        key=lambda row: (
            row["score"] is None,
            -(row["score"] or {"value": 0})["value"],
            row["strategy"] or "",
        ),
    )


def _account_digest(scores: Scores, round_id: str, participant: str) -> str | None:
    account = scores.league.account(round_id, participant)
    return None if account is None else account.digest


def _account_notes(scores: Scores) -> list[str]:
    seats = [seat.id for seat in scores.league.record.participants]
    uneven = [
        round_id
        for round_id in scores.rounds
        if len({_account_digest(scores, round_id, name) for name in seats}) > 1
    ]
    if not uneven:
        return []
    return [
        f"参加者によってアカウントが違う回がある（{'・'.join(uneven)}）。順位と作戦ごとの成績には、"
        "所持・育成の差も入る"
    ]


def _different_accounts(scores: Scores, before: str, after: str) -> dict[str, str]:
    """2人のアカウントの中身が違う回 → 2人のアカウントの名前。"""

    def name(round_id: str, participant: str) -> str:
        account = scores.league.account(round_id, participant)
        return "なし" if account is None else account.id

    return {
        round_id: f"{name(round_id, before)} と {name(round_id, after)}"
        for round_id in scores.rounds
        if _account_digest(scores, round_id, before) != _account_digest(scores, round_id, after)
    }


def _version_notes(scores: Scores) -> list[str]:
    now = scores.version.catalog_revision, scores.version.engine_revision
    planned: dict[tuple[str, str], list[str]] = {}
    for key, submission in scores.submissions.items():
        for version in submission.versions:
            found = version.catalog_revision, version.engine_revision
            if found != now:
                planned.setdefault(found, []).append("/".join(key))
    return [
        f"採点と違う版（Catalog {catalog}・エンジン {engine}）で立案した案がある: "
        f"{'・'.join(names)}"
        for (catalog, engine), names in planned.items()
    ]


def compare_participants(scores: Scores, before: str, after: str) -> dict[str, Any]:
    """変更前と変更後の手順の、同じ対戦での成績の差。

    2人の成績は、どちらも戦った相手（ほかの参加者）への勝率で比べる。互いとの直接対決を平均に
    混ぜると、2人が別の相手と戦った成績を比べることになる。
    """
    old, new = scores.league.seat(before), scores.league.seat(after)
    if old.id == new.id:
        raise ConfigError("--before と --after に同じ参加者は書けない")
    results = Results(scores)
    others = results.others(before, after)
    pairs = {
        "versusOthers": [
            (results.win_rate(r, before, others), results.win_rate(r, after, others))
            for r in results.rounds
        ]
        if others
        else None,
        "headToHead": [
            (results.win_rate(r, before, [after]), results.win_rate(r, after, [before]))
            for r in results.rounds
        ],
    }
    found = {name: None if rows is None else _difference(rows) for name, rows in pairs.items()}
    common, direct = found["versusOthers"], found["headToHead"]
    assert direct is not None
    judged = direct if common is None else common
    notes = []
    if common is None:
        notes.append(
            "ほかの参加者がいないので、直接対決で判定した。ほかの相手にも効くかは分からない"
        )
    elif {common["verdict"], direct["verdict"]} == {"BETTER", "WORSE"}:
        notes.append("直接対決では逆の判定になる。互いの相性なので、手順の良し悪しには使わない")
    different = _different_accounts(scores, before, after)
    if different:
        names = "・".join(f"{round_id}（{pair}）" for round_id, pair in different.items())
        notes.append(
            f"2人のアカウントが違う回がある: {names}。"
            "差には所持・育成の差も入るので、手順の良し悪しは判断できない"
        )
    if old.strategy != new.strategy or old.planner != new.planner:
        notes.append("作戦か立案するAIも違うので、手引きの違いだけの差ではない")
    elif old.guide_digest == new.guide_digest and not different:
        notes.append("手引きの中身が同じなので、差は立案のばらつきを表す")
    if judged["verdict"] != "UNDECIDED":
        rows = pairs["headToHead" if common is None else "versusOthers"]
        assert rows is not None
        notes.append(_limit_of_verdict([new - old for old, new in rows], bool(different)))
    count = len(results.rounds)
    if count < MINIMUM_ROUNDS:
        notes.append(f"{count}回では差を断定できない。少なくとも{MINIMUM_ROUNDS}回は要る")
    return {
        "before": before,
        "after": after,
        "rounds": [
            {"id": round_id}
            | {
                name: None if rows is None else _change(*rows[index])
                for name, rows in pairs.items()
            }
            for index, round_id in enumerate(results.rounds)
        ],
        **found,
        "verdict": judged["verdict"],
        # 2人のアカウントの中身が違う回。あれば、判定は手順の良し悪しを表さない。
        "differentAccounts": list(different),
        "judgedBy": "headToHead" if common is None else "versusOthers",
        "notes": notes,
    }


def _limit_of_verdict(deltas: Sequence[float], different_accounts: bool) -> str:
    low, high = min(deltas) * 100, max(deltas) * 100
    # アカウントが違えば、手順が同じでも差が出る。
    subject = "所持・育成と手順を合わせた成績" if different_accounts else "手順"
    return (
        f"判定が確かめたのは、2人の{subject}に差が無いとは考えにくいことまで。勝率の平均に差があると"
        "言えるのは、差の出方が左右対称なときだけで、まれに大きく負ける場合は、少ない回では"
        f"見分けられない（回ごとの差は{low:+.1f}〜{high:+.1f}ポイント）"
    )


def _change(before: float, after: float) -> dict[str, Any]:
    return {"before": before, "after": after, "delta": after - before}


def _difference(rounds: Sequence[tuple[float, float]]) -> dict[str, Any]:
    """回ごとの（変更前, 変更後）の勝率の差。"""
    found = _change(mean(old for old, _ in rounds), mean(new for _, new in rounds))
    chance = chance_without_difference([after - before for before, after in rounds])
    verdict = "UNDECIDED"
    if chance <= SIGNIFICANCE:
        verdict = "BETTER" if found["delta"] > 0 else "WORSE"
    return found | {"pValue": chance, "verdict": verdict}


def chance_without_difference(deltas: Sequence[float]) -> float:
    """2人の手順に差が無いときに、合計の大きさが `deltas` 以上になる確率。

    手順に差が無ければ、2人を入れ替えても同じなので、どの回の差も、同じ大きさの + と - が同じ
    確率で出る。その全部の組を数える（符号反転検定）。手順に差が無いのに差があると判定する割合は、
    回の数が少なくても決めた割合を超えない。正規近似の区間は、数回では超える。

    手順に差があり、平均だけが同じ場合は対象にしない。例えば、たいてい少し勝ち、まれに大きく負ける
    手順は、平均の差が0でも小さい値になる。この場合まで抑えるには、毎回20ポイントの差でも21回以上が
    要り、立案の手間に見合わない。代わりに、判定に前提を添える。
    """
    steps = [round(delta * _STEPS) for delta in deltas]
    # 合計 → 符号の組の数。
    totals = Counter({0: 1})
    for step in steps:
        flipped: Counter[int] = Counter()
        for total, count in totals.items():
            flipped[total + step] += count
            flipped[total - step] += count
        totals = flipped
    observed = abs(sum(steps))
    return sum(n for total, n in totals.items() if abs(total) >= observed) / 2 ** len(steps)
