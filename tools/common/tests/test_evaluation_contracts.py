"""評価APIの応答検証。ケースID・試行番号で対応づけ、要求と対応しない応答を全部見つける。"""

import copy

import pytest

from mlgg_lab_common.api.contracts import (
    BATTLE_CONTRACT,
    COMBINED_EXERCISE_CONTRACT,
    TACTICAL_EXERCISE_CONTRACT,
    TOTAL_WAR_CONTRACT,
    EvaluationRequest,
    ExpectedSlot,
    RequestCase,
    ResponseContractError,
    UnsupportedFormatError,
    contract_for,
    validate_response,
)
from mlgg_lab_common.testing import (
    battle_run,
    combined_exercise_run,
    evaluation_response,
    exercise_run,
    total_war_run,
)

SLOTS = (
    ExpectedSlot("ALLY", None, 0, "UNIT_A"),
    ExpectedSlot("ALLY", None, 1, "UNIT_A"),
    ExpectedSlot("ENEMY", None, 0, "UNIT_B"),
)
TW_SLOTS = (
    ExpectedSlot("ALLY", 1, 0, "UNIT_A"),
    ExpectedSlot("ALLY", 2, 0, "UNIT_A"),
    ExpectedSlot("ENEMY", 1, 0, "UNIT_B"),
)


def battle_request(*cases: tuple[str, tuple[int, ...]]) -> EvaluationRequest:
    return EvaluationRequest(
        contract=BATTLE_CONTRACT,
        seed="s",
        cases=tuple(RequestCase(cid, {"turnLimit": 5}, runs, SLOTS) for cid, runs in cases),
    )


def runs_of(slots, *indices: int, factory=battle_run):
    return [factory(index, slots) for index in indices]


def test_runs_are_matched_by_case_id_and_run_index_not_by_position():
    request = battle_request(("a", (0, 42)), ("b", (7,)))
    # 応答のケース順・試行順を要求と逆にする。
    body = evaluation_response(
        [
            {"caseId": "b", "runs": runs_of(SLOTS, 7), "incompleteRunIndices": []},
            {"caseId": "a", "runs": runs_of(SLOTS, 42, 0), "incompleteRunIndices": []},
        ]
    )

    validated = validate_response(request, body)

    assert sorted((r.case_id, r.run_index) for r in validated.completed) == [
        ("a", 0),
        ("a", 42),
        ("b", 7),
    ]
    assert validated.environment.contract_id == BATTLE_CONTRACT.contract_id
    # 観測値は応答の試行オブジェクトそのもの。
    assert next(r for r in validated.completed if r.run_index == 42).observation == battle_run(
        42, SLOTS
    )


def test_partial_response_keeps_completed_runs_and_lists_the_rest():
    request = battle_request(("a", (0, 1, 2)))
    body = evaluation_response(
        [{"caseId": "a", "runs": runs_of(SLOTS, 1), "incompleteRunIndices": [0, 2]}]
    )

    validated = validate_response(request, body)

    assert [r.run_index for r in validated.completed] == [1]
    assert validated.incomplete == (("a", 0), ("a", 2))


def test_zero_completed_runs_is_a_valid_partial_response():
    request = battle_request(("a", (0, 1)))
    body = evaluation_response([{"caseId": "a", "runs": [], "incompleteRunIndices": [0, 1]}])

    assert validate_response(request, body).completed == ()


@pytest.mark.parametrize(
    ("mutate", "expected"),
    [
        (lambda b: b["cases"][0]["runs"].append(battle_run(9, SLOTS)), "要求していない runIndex 9"),
        (
            lambda b: b["cases"][0]["runs"].append(battle_run(0, SLOTS)),
            "runIndex 0 が完了に2回ある",
        ),
        (lambda b: b["cases"][0]["incompleteRunIndices"].append(0), "完了と未完了の両方"),
        (lambda b: b["cases"][0]["runs"].pop(), "完了にも未完了にも無い"),
        (lambda b: b["cases"].append(copy.deepcopy(b["cases"][0])), "caseId 'a' が応答に2回"),
        (lambda b: b["cases"][0].update(caseId="z"), "要求していない caseId 'z'"),
        (lambda b: b.update(seed="other"), "seed が要求と違う"),
        (lambda b: b.update(completedRuns=1), "completedRuns=1"),
        (lambda b: b.update(requestedRuns=3), "requestedRuns=3"),
        (lambda b: b.update(partial=True), "partial=True"),
        (lambda b: b.update(schemaVersion=2), "schemaVersion=2"),
        (lambda b: b["cases"][0]["runs"][0]["units"].pop(), "の集計が無い"),
        (
            lambda b: b["cases"][0]["runs"][0]["units"][1].update(unitIndex=0),
            "の集計が2件ある",
        ),
        (
            lambda b: b["cases"][0]["runs"][0]["units"][2].update(unitDefinitionId="UNIT_C"),
            "UNIT_C",
        ),
        (lambda b: b["cases"][0]["runs"][0].update(outcome="DRAW"), "契約と合わない"),
    ],
)
def test_responses_that_do_not_correspond_to_the_request_are_rejected(mutate, expected):
    request = battle_request(("a", (0, 1)))
    body = evaluation_response(
        [{"caseId": "a", "runs": runs_of(SLOTS, 0, 1), "incompleteRunIndices": []}]
    )
    mutate(body)

    with pytest.raises(ResponseContractError) as raised:
        validate_response(request, body)

    assert any(expected in problem for problem in raised.value.problems), raised.value.problems


def test_all_problems_are_reported_together():
    request = battle_request(("a", (0, 1)))
    body = evaluation_response([{"caseId": "z", "runs": [], "incompleteRunIndices": []}])
    body["seed"] = "other"

    with pytest.raises(ResponseContractError) as raised:
        validate_response(request, body)

    assert len(raised.value.problems) >= 3


def test_total_war_runs_keep_draws_stages_and_reserve_slots():
    request = EvaluationRequest(
        contract=TOTAL_WAR_CONTRACT,
        seed="s",
        cases=(RequestCase("tw", {}, (0,), TW_SLOTS),),
    )
    run = total_war_run(0, TW_SLOTS, outcome="DRAW")
    # 2編成目は控えのまま終わった（未出撃）。
    run["units"][1]["deployed"] = False
    body = evaluation_response([{"caseId": "tw", "runs": [run], "incompleteRunIndices": []}])

    validated = validate_response(request, body)

    observation = validated.completed[0].observation
    assert observation["outcome"] == "DRAW"
    assert observation["stages"] == run["stages"]
    assert [u["deployed"] for u in observation["units"]] == [True, False, True]


def test_total_war_slots_must_carry_deployment_flags():
    request = EvaluationRequest(
        contract=TOTAL_WAR_CONTRACT, seed="s", cases=(RequestCase("tw", {}, (0,), TW_SLOTS),)
    )
    run = total_war_run(0, TW_SLOTS)
    del run["units"][0]["reappearance"]
    body = evaluation_response([{"caseId": "tw", "runs": [run], "incompleteRunIndices": []}])

    with pytest.raises(ResponseContractError, match="reappearance"):
        validate_response(request, body)


def test_request_body_keeps_case_order_and_run_indices_as_given():
    request = EvaluationRequest(
        contract=BATTLE_CONTRACT,
        seed="s",
        cases=(
            RequestCase("b", {"turnLimit": 3}, (5, 1), SLOTS),
            RequestCase("a", {"turnLimit": 4}, (0,), SLOTS),
        ),
        expected_engine_revision="e1",
    )

    assert request.body() == {
        "seed": "s",
        "cases": [
            {"caseId": "b", "turnLimit": 3, "runIndices": [5, 1]},
            {"caseId": "a", "turnLimit": 4, "runIndices": [0]},
        ],
        "expectedEngineRevision": "e1",
    }


def test_every_format_has_a_contract_and_unknown_formats_are_refused():
    assert contract_for("BATTLE") is BATTLE_CONTRACT
    assert contract_for("TOTAL_WAR") is TOTAL_WAR_CONTRACT
    assert contract_for("TACTICAL_EXERCISE") is TACTICAL_EXERCISE_CONTRACT
    assert contract_for("COMBINED_EXERCISE") is COMBINED_EXERCISE_CONTRACT
    with pytest.raises(UnsupportedFormatError, match="未知"):
        contract_for("PVP")


# 戦術演習: 敵1体の参加枠と、味方枠ごとのブレイク（`allyUnitBreaks`）を持つ試行。
EX_SLOTS = (
    ExpectedSlot("ALLY", None, 0, "UNIT_A"),
    ExpectedSlot("ALLY", None, 1, "UNIT_A"),
    ExpectedSlot("ENEMY", None, 0, "UNIT_TEX"),
)


def exercise_request(*cases: tuple[str, tuple[int, ...]]) -> EvaluationRequest:
    return EvaluationRequest(
        contract=TACTICAL_EXERCISE_CONTRACT,
        seed="s",
        cases=tuple(RequestCase(cid, {}, runs, EX_SLOTS) for cid, runs in cases),
    )


def test_exercise_runs_are_validated_with_scores_and_ally_slot_breaks():
    request = exercise_request(("a", (0, 42)))
    body = evaluation_response(
        [
            {
                "caseId": "a",
                "runs": runs_of(EX_SLOTS, 42, 0, factory=exercise_run),
                "incompleteRunIndices": [],
            }
        ]
    )

    validated = validate_response(request, body)

    assert sorted(r.run_index for r in validated.completed) == [0, 42]
    observation = next(r for r in validated.completed if r.run_index == 42).observation
    assert {"totalScore", "breakCount", "allyUnitBreaks"} <= observation.keys()
    assert validated.environment.contract_id == TACTICAL_EXERCISE_CONTRACT.contract_id


def test_exercise_runs_reject_a_battle_outcome_and_mismatched_ally_breaks():
    request = exercise_request(("a", (0, 1, 2)))
    wrong_reason = exercise_run(0, EX_SLOTS)
    wrong_reason["completionReason"] = "ENEMY_DEFEATED"
    missing_slot = exercise_run(1, EX_SLOTS)
    missing_slot["allyUnitBreaks"] = missing_slot["allyUnitBreaks"][:1]
    wrong_unit = exercise_run(2, EX_SLOTS)
    wrong_unit["allyUnitBreaks"][1]["unitDefinitionId"] = "UNIT_OTHER"
    body = evaluation_response(
        [
            {
                "caseId": "a",
                "runs": [wrong_reason, missing_slot, wrong_unit],
                "incompleteRunIndices": [],
            }
        ]
    )

    with pytest.raises(ResponseContractError) as caught:
        validate_response(request, body)

    text = "\n".join(caught.value.problems)
    assert "runs[0]" in text
    assert "runIndex=1: 味方枠 1 のブレイクが無い" in text
    assert "runIndex=2: 味方枠 1 のブレイクのユニットが UNIT_OTHER" in text


def test_exercise_ally_breaks_may_not_exceed_the_break_count():
    request = exercise_request(("a", (0,)))
    run = exercise_run(0, EX_SLOTS)
    run["breakCount"] = 0
    body = evaluation_response([{"caseId": "a", "runs": [run], "incompleteRunIndices": []}])

    with pytest.raises(ResponseContractError, match="breakCount"):
        validate_response(request, body)


# 複合戦術演習: 味方3編成（UNIT_A は3回登場）と、編成番号が常に1の固定編成。
CEX_SLOTS = (
    ExpectedSlot("ALLY", 1, 0, "UNIT_A"),
    ExpectedSlot("ALLY", 1, 1, "UNIT_B"),
    ExpectedSlot("ALLY", 2, 0, "UNIT_A"),
    ExpectedSlot("ALLY", 3, 0, "UNIT_A"),
    ExpectedSlot("ENEMY", 1, 0, "UNIT_ESCORT"),
    ExpectedSlot("ENEMY", 1, 1, "UNIT_BOSS"),
)


def validate_combined(run, slots=CEX_SLOTS):
    request = EvaluationRequest(
        contract=COMBINED_EXERCISE_CONTRACT,
        seed="s",
        cases=(RequestCase("c", {}, (run["runIndex"],), slots),),
    )
    body = evaluation_response([{"caseId": "c", "runs": [run], "incompleteRunIndices": []}])
    return validate_response(request, body)


def test_combined_runs_keep_withdrawals_appearances_and_wiped_formations():
    run = combined_exercise_run(4, CEX_SLOTS, defeated=(2,))
    # ボスの回復がダメージを上回った編成のスコアは負になる（R-CEX-06 #8）。
    run["stages"][1]["score"] = -10
    run["totalScore"] = sum(stage["score"] for stage in run["stages"])

    (completed,) = validate_combined(run).completed

    observation = completed.observation
    assert observation == run
    allies = [u for u in observation["units"] if u["side"] == "ALLY"]
    assert [u["appearanceNumber"] for u in allies] == [1, 1, 2, 3]
    assert [u["combatStatus"] for u in allies] == ["WITHDRAWN", "WITHDRAWN", "DEFEATED", "ACTIVE"]
    assert [s["endReason"] for s in observation["stages"]] == [
        "TURN_LIMIT_REACHED",
        "DEFEATED",
        "TURN_LIMIT_REACHED",
    ]


@pytest.mark.parametrize("count", [1, 2])
def test_combined_runs_have_one_stage_per_requested_formation(count):
    slots = tuple(s for s in CEX_SLOTS if s.side == "ENEMY" or s.formation_number <= count)

    assert len(validate_combined(combined_exercise_run(0, slots), slots).completed) == 1


@pytest.mark.parametrize(
    ("mutate", "expected"),
    [
        (lambda r: r["stages"].pop(), "stages の編成番号 [1, 2]"),
        (lambda r: r["stages"].reverse(), "stages の編成番号 [3, 2, 1]"),
        (lambda r: r["stages"][0].update(score=0), "編成別スコアの合計"),
        (lambda r: r["stages"][0].update(breakCount=9), "編成別ブレイク数の合計"),
        (lambda r: r["stages"][0].update(endReason="WITHDRAWN"), "契約と合わない"),
        (lambda r: r["units"][2].update(formationNumber=1), "の集計が2件ある"),
        (lambda r: r["units"].pop(), "の集計が無い"),
        (lambda r: r["units"][5].update(unitDefinitionId="UNIT_OTHER"), "UNIT_OTHER"),
        (lambda r: r["units"][0].pop("appearanceNumber"), "appearanceNumber"),
        (lambda r: r["units"][0].pop("formationNumber"), "formationNumber"),
        (lambda r: r["allyUnitBreaks"][0].update(formationNumber=2), "編成1 枠0"),
        (lambda r: r["allyUnitBreaks"].pop(), "味方枠 編成3 枠0 のブレイクが無い"),
    ],
)
def test_combined_runs_that_do_not_match_the_request_are_rejected(mutate, expected):
    run = combined_exercise_run(0, CEX_SLOTS)
    mutate(run)

    with pytest.raises(ResponseContractError) as caught:
        validate_combined(run)

    assert any(expected in problem for problem in caught.value.problems), caught.value.problems


def test_only_the_combined_exercise_knows_withdrawals():
    run = exercise_run(0, EX_SLOTS)
    run["units"][0]["combatStatus"] = "WITHDRAWN"
    body = evaluation_response([{"caseId": "a", "runs": [run], "incompleteRunIndices": []}])

    with pytest.raises(ResponseContractError, match="combatStatus"):
        validate_response(exercise_request(("a", (0,))), body)
