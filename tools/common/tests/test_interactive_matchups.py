"""対話型探索の共通部を、相手が複数ある形式で動かす: 予算・見積もり・打ち切り・列挙。

見本の目的は、番号ごとに全対戦の勝ちの割合を求める。
"""

import json

import httpx
import pytest
import respx

from mlgg_lab_common.experiments.layout import create_search
from mlgg_lab_common.interactive.execute import (
    RoundOptions,
    execute_round,
    status_payload,
)
from mlgg_lab_common.interactive.labels import ensure_start_labels
from mlgg_lab_common.interactive.plan import PlanSettings, plan_search
from mlgg_lab_common.interactive.profile import Difference
from mlgg_lab_common.interactive.propose import ProposeRequest, propose
from mlgg_lab_common.interactive.rounds import (
    FormationChanges,
    RoundInput,
    confirmation_reserve,
    enumerate_candidates,
    interactive_method,
)
from mlgg_lab_common.interactive.settings import CombinedMoves
from mlgg_lab_common.interactive.trials import candidate_trials
from mlgg_lab_common.search.candidate import CombinedCandidate
from mlgg_lab_common.search.problem import ComponentDescriptor, Matchup
from mlgg_lab_common.testing import FakeEvaluationServer, FakeTotalWarSearchAdapter

from .test_search_matchups import KEYS, MATCHUPS, POOL, START, build_problem

URL = "http://lab.test"
OPTIONS = RoundOptions(access_key=None, target=None, max_runs_per_request=120, max_requests=None)
SCREENING = "battle-1"


class ShareOfWins:
    ranked_by = "winRate"
    minimum_runs = 1

    def describe(self):
        return {"metric": "WIN_RATE"}

    def estimate(self, trials):
        assert all(set(trial) == set(KEYS) for trial in trials)
        return {"sampleCount": len(trials), "winRate": sum(map(share, trials)) / len(trials)}

    def difference(self, before, after, bounds):
        deltas = [share(b) - share(a) for a, b in zip(before, after, strict=True)]
        delta = sum(deltas) / len(deltas)
        return Difference(delta, (delta - 0.1, delta + 0.1) if len(deltas) > 1 else None)


def share(trial):
    wins = (
        observation["outcome"] == ("ALLY_WIN" if matchup.side == "ALLY" else "ALLY_LOSE")
        for matchup, observation in trial.items()
    )
    return sum(wins) / len(trial)


class Profile:
    unjudged_note = ""
    component = ComponentDescriptor(componentId="matchup.interactive", version="1")
    changes = FormationChanges(lambda problem: CombinedMoves)

    def adapter(self, problem):
        return FakeTotalWarSearchAdapter()

    def objective(self, problem):
        return ShareOfWins()

    def judge(self, problem, store, transport):
        return NoConstraints()

    def unjudged(self, problem, reason):
        return []


class NoConstraints:
    def results(self, candidate):
        return []


PROFILE = Profile()


class SortieServer(FakeEvaluationServer):
    """先頭の編成のユニットで勝敗が決まる。`UNIT_B` を先に出した側が勝つ。"""

    def _observe(self, path, seed, case, match, run_index):
        run = super()._observe(path, seed, case, match, run_index)
        first = match["allyFormations"][0]["units"][0]["unitDefinitionId"]
        other = match["enemyFormations"][0]["units"][0]["unitDefinitionId"]
        won = first == "UNIT_B" or (first != "UNIT_A" and other == "UNIT_A")
        return run | {"outcome": "ALLY_WIN" if won else "ALLY_LOSE"}


@pytest.fixture
def server():
    fake = SortieServer()

    def answer(request):
        exchange = fake.post_json(request.url.path, json.loads(request.content))
        return httpx.Response(exchange.status or 200, content=exchange.body)

    with respx.mock:
        respx.post(url__startswith=URL).mock(side_effect=answer)
        yield fake


SETTINGS = {
    "starts": [{"id": "team", "formations": ["first", "second"]}],
    "moves": {"replaceUnits": True, "moveUnits": True, "reorderFormations": True},
    "trials": {
        "screeningRuns": 32,
        "finalists": 1,
        "confirmationRuns": 8,
        "confirmationSeed": "confirm-1",
    },
}


def saved_problem(budget=2000):
    problem = build_problem(interactive_method(PROFILE), budget=budget).model_dump(by_alias=True)
    problem["method"]["settings"] = SETTINGS
    problem["execution"]["api"] = {"baseUrl": URL, "retryBackoffSeconds": 0}
    return type(build_problem(interactive_method(PROFILE))).model_validate(problem)


@pytest.fixture
def store(tmp_path):
    _, created = create_search(tmp_path, saved_problem(), FakeTotalWarSearchAdapter())
    with created:
        ensure_start_labels(created)
        yield created


def swap(label="swapped"):
    return ProposeRequest.model_validate(
        {
            "parent": "team",
            "label": label,
            "operations": [{"kind": "reorderFormations", "order": [2, 1]}],
        }
    )


def command(store, *labels, **fields):
    ids = [store.labels()[label] for label in labels]
    return RoundInput.model_validate({"id": "r1", "candidateIds": ids, **fields})


def test_a_round_counts_every_matchup_and_shows_them_apart(store, server):
    propose(store, PROFILE, [swap()], NoConstraints(), dry_run=False)

    dry = execute_round(
        store, PROFILE, command(store, "team", "swapped", runs=2), OPTIONS, dry_run=True
    )
    done = execute_round(store, PROFILE, command(store, "team", "swapped", runs=2), OPTIONS)

    team, swapped = store.labels()["team"], store.labels()["swapped"]
    rows = {row["candidateId"]: row for row in dry.payload["execution"]["candidates"]}
    assert (rows[team]["plannedRuns"], rows[team]["reusedRuns"]) == (8, 0)
    assert [
        (m["opponentId"], m["side"], m["plannedRunIndices"]) for m in rows[team]["matchups"]
    ] == [(m["opponentId"], m["side"], [0, 1]) for m in MATCHUPS]
    assert (done.exit_code, done.payload["budget"]["submitted"]) == (0, 16)
    requests = status_payload(store)["rounds"][0]["requests"]
    assert [(r["opponentId"], r["side"]) for r in requests[:4]] == [
        (m["opponentId"], m["side"]) for m in MATCHUPS
    ]
    # `UNIT_B` を先に出す並びは、どちらの陣営でも勝つ。
    rates = {
        cid: ShareOfWins().estimate(list(found.complete.values()))["winRate"]
        for cid, found in candidate_trials(store, SCREENING, {team, swapped}).items()
    }
    assert rates == {team: 0.0, swapped: 1.0}


def test_a_run_index_missing_one_matchup_is_not_compared(store, server):
    # 8戦のうち5戦で止まる。
    server.complete_limit = 5
    limited = RoundOptions(None, None, max_runs_per_request=120, max_requests=1)
    execute_round(store, PROFILE, command(store, "team", runs=2), limited)

    team = store.labels()["team"]
    found = candidate_trials(store, SCREENING, {team})[team]

    assert sum(found.played.values()) == 5
    full = [index for index, count in found.played.items() if count == len(KEYS)]
    assert sorted(found.complete) == sorted(full)
    assert all(set(trial) == set(KEYS) for trial in found.complete.values())


def test_the_plan_and_the_reserve_count_every_matchup(store, server):
    execute_round(store, PROFILE, command(store, "team", runs=4), OPTIONS)

    plan = plan_search(store, PROFILE, ["team"], [swap()], PlanSettings(runs=8))

    assert plan["matchups"] == 4
    # 一次試行: 起点の足りない4番号と、新しい案の8番号。確認試行: 1候補と起点の8番号ずつ。
    assert plan["screening"]["plannedRuns"] == (4 + 8) * 4
    assert plan["confirmation"]["plannedRuns"] == (8 + 8) * 4
    assert confirmation_reserve(store.load_problem(), start_count=1, used=0) == (8 + 8) * 4


def test_dropping_a_candidate_early_counts_the_skipped_battles(tmp_path, server):
    problem = saved_problem()
    swapped = CombinedCandidate(formations=START.formations[::-1])
    problem = problem.model_copy(update={"starts": [swapped]})
    _, created = create_search(tmp_path, problem, FakeTotalWarSearchAdapter())
    with created:
        ensure_start_labels(created)
        propose(created, PROFILE, [swap("worse")], NoConstraints(), dry_run=False)
        outcome = execute_round(
            created,
            PROFILE,
            command(created, "team", "worse", runs=32),
            OPTIONS,
            until_separated_from="team",
        )

    [dropped] = outcome.payload["stoppedCandidates"]
    assert dropped["labels"] == ["worse"]
    assert dropped["skippedRuns"] == (32 - dropped["runs"]) * 4
    # 比べる案が無くなったので、起点の残りも送らない。
    assert server.executed_runs == 2 * dropped["runs"] * 4


def test_the_changes_of_each_formation_and_the_orders_are_enumerated():
    problem = saved_problem()
    adapter = FakeTotalWarSearchAdapter()

    def listed(kind):
        return list(enumerate_candidates(problem, adapter, PROFILE.changes, START, kind))

    orders = listed("order")
    assert [c["proposal"]["operations"] for c in orders] == [
        [{"kind": "reorderFormations", "order": [2, 1]}]
    ]
    # どちらの編成にも、プールの残り1体を入れられる。
    replaced = listed("unit")
    assert {c["proposal"]["operations"][0]["formationNumber"] for c in replaced} == {1, 2}
    assert len(replaced) == 2 * (len(POOL["unitPool"]) - 1)
    placed = {c["proposal"]["operations"][0]["formationNumber"] for c in listed("placement")}
    assert placed == {1, 2}


def test_matchups_are_usable_as_keys():
    assert Matchup(opponentId="fast", side="ALLY") == KEYS[0]
    assert len({*KEYS, Matchup(opponentId="fast", side="ALLY")}) == 4
