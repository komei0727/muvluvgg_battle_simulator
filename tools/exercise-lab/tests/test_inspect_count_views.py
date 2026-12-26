"""inspect --view の effects・critical・skill-uses: 全イベントから回数を数え、起点と比べる。"""

import io

import pytest
from rich.console import Console

from combined_search import event, init, invoke, roster_of, serve, serve_replays
from exercise_lab.inspect_count_views import EFFECT_ROWS
from exercise_lab.inspect_views import build_view, print_view, render_markdown
from exercise_lab.search_inspect import _summarize

UNITS = {"ally:1": "UNIT_A", "ally:2": "UNIT_B", "enemy:1": "UNIT_E"}


def response(*events):
    """番号を順に振ったイベントの並びだけを持つ、戦術演習の再生。"""
    return {
        "result": {"totalScore": 0},
        "initialState": {
            "units": [
                {"battleUnitId": uid, "unitDefinitionId": name, "combatStats": {"attack": 1}}
                for uid, name in UNITS.items()
            ]
        },
        "stateTransitions": [],
        "events": [event(number, *args, **extra) for number, (args, extra) in enumerate(events, 1)],
    }


def e(kind, details=None, **extra):
    return (kind, details), extra


def applied(effect, target, magnitude=0.1, **extra):
    details = {
        "effectActionDefinitionId": effect,
        "targetUnitId": target,
        "effectInstanceId": "i",
        "magnitude": magnitude,
    }
    return e("EFFECT_APPLIED", details, **extra)


def critical(source, result):
    return e("CRITICAL_CHECK_RESOLVED", {"result": result}, sourceUnitId=source)


def use(skill, actor, use_id, skill_type="AS", started=True):
    """AS・EX の1回の使用。`started=False` は発動条件の再確認で中断した使用。"""
    common = {"sourceUnitId": actor, "skillUseId": use_id, "actionId": f"act-{use_id}"}
    starting = {"skillDefinitionId": skill, "skillType": skill_type, "actorUnitId": actor}
    last = "SKILL_USE_STARTED" if started else "SKILL_USE_INTERRUPTED"
    return [
        e("SKILL_USE_STARTING", starting, **common),
        e(last, {"skillDefinitionId": skill}, **common),
    ]


def passive(skill, actor, use_id, **extra):
    details = {"skillDefinitionId": skill, "actorUnitId": actor}
    return e("PASSIVE_ACTIVATED", details, sourceUnitId=actor, skillUseId=use_id, **extra)


def view_of(name, candidates, baselines=None, *, limit=12, units=(), effects=()):
    def replay(index, body):
        summary = _summarize(body, set(units), set(effects), limit)
        return {"trial": {"runIndex": index}, **summary}

    trials = [{"candidate": replay(i, body)} for i, body in enumerate(candidates)]
    for i, body in enumerate(baselines or []):
        trials[i]["baseline"] = replay(i, body)
    return build_view({"seed": "pilot", "phase": "screening", "trials": trials}, name)


def rows_of(view, *keys):
    return {tuple(row[key] for key in keys): row for row in view["rows"]}


# -- 数え方 ----------------------------------------------------------------------


@pytest.mark.parametrize("name", ["effects", "critical", "skill-uses"])
def test_the_counts_do_not_depend_on_the_event_limit(name):
    body = response(
        *[applied("ACT_X", "ally:2", sourceUnitId="ally:1")] * 5,
        *[critical("ally:1", True)] * 5,
        *[step for i in range(5) for step in use("SKL_A_AS1", "ally:1", f"u{i}")],
    )

    limited, full = (view_of(name, [body], limit=limit) for limit in (0, 100))

    assert limited == full
    assert len(limited["rows"]) == 1


def test_a_grant_is_counted_by_source_effect_and_target_with_the_mean_magnitude():
    body = response(
        applied("ACT_X", "ally:2", 0.1, sourceUnitId="ally:1"),
        # かけ直しも1回。
        applied("ACT_X", "ally:2", 0.3, sourceUnitId="ally:1"),
        applied("ACT_X", "ally:1", 0.5, sourceUnitId="ally:1"),
    )

    rows = rows_of(view_of("effects", [body]), "source", "effectId", "target")

    assert rows["UNIT_A", "ACT_X", "UNIT_B"]["count"] == 2
    assert rows["UNIT_A", "ACT_X", "UNIT_B"]["magnitude"] == pytest.approx(0.2)
    assert rows["UNIT_A", "ACT_X", "UNIT_A"]["count"] == 1


def test_a_memory_grant_is_not_attributed_to_the_acting_unit():
    body = response(
        e("ACTION_STARTED", {"actorUnitId": "ally:1", "effectiveActionType": "AS"}, actionId="a1"),
        e("SKILL_USE_STARTING", {"skillDefinitionId": "SKL_A_AS1"}, actionId="a1",
          skillUseId="s1", sourceUnitId="ally:1"),
        e("MEMORY_TRIGGERED", {"memoryDefinitionId": "MEM_X"}, actionId="a1", skillUseId="m1",
          parentSequence=2),
        e("EFFECT_ACTION_STARTING", {"effectActionDefinitionId": "ACT_M"}, actionId="a1",
          skillUseId="m1", parentSequence=3),
        applied("ACT_M", "ally:2", actionId="a1", skillUseId="m1", parentSequence=4),
    )  # fmt: skip

    [row] = view_of("effects", [body])["rows"]

    assert (row["source"], row["target"]) == ("MEM_X", "UNIT_B")


def test_a_poison_merge_is_a_reapplication_of_the_effect_that_was_used():
    # 統合の記録には、残った側の効果IDが入る。かけ直した側は親の効果の開始が持つ。
    merged = {
        "effectActionDefinitionId": "ACT_OLD",
        "battleUnitId": "enemy:1",
        "effectInstanceId": "i",
        "magnitudeAfter": 30,
    }
    body = response(
        applied("ACT_OLD", "enemy:1", 30, sourceUnitId="ally:1"),
        e("EFFECT_ACTION_STARTING", {"effectActionDefinitionId": "ACT_NEW"}, sourceUnitId="ally:2"),
        e("EFFECT_MERGED", merged, sourceUnitId="ally:2", parentSequence=2),
    )

    rows = rows_of(view_of("effects", [body]), "source", "effectId", "target")

    assert set(rows) == {("UNIT_A", "ACT_OLD", "UNIT_E"), ("UNIT_B", "ACT_NEW", "UNIT_E")}
    assert rows["UNIT_B", "ACT_NEW", "UNIT_E"]["magnitude"] == 30
    [only] = view_of("effects", [body], effects=["ACT_NEW"])["rows"]
    assert only["effectId"] == "ACT_NEW"


def test_an_interrupting_passive_is_counted_for_its_owner():
    body = response(
        e("ACTION_STARTED", {"actorUnitId": "ally:1", "effectiveActionType": "AS"},
          actionId="act-u1"),
        *use("SKL_A_AS1", "ally:1", "u1"),
        passive("SKL_B_PS1", "ally:2", "p1", actionId="act-u1", parentSequence=3),
        *use("SKL_A_EX", "ally:1", "u2", "EX"),
    )  # fmt: skip

    view = view_of("skill-uses", [body])

    assert [(r["unitId"], r["skillType"], r["skillId"], r["count"]) for r in view["rows"]] == [
        ("UNIT_A", "EX", "SKL_A_EX", 1),
        ("UNIT_A", "AS", "SKL_A_AS1", 1),
        ("UNIT_B", "PS", "SKL_B_PS1", 1),
    ]


def test_an_interrupted_use_is_not_counted_and_a_charge_counts_when_released():
    release = {"sourceUnitId": "ally:1", "skillUseId": "c1"}
    details = {"skillDefinitionId": "SKL_A_AS2", "actorUnitId": "ally:1"}
    body = response(
        *use("SKL_A_AS1", "ally:1", "u1", started=False),
        e("CHARGE_STARTED", details, sourceUnitId="ally:1"),
        e("SKILL_USE_STARTING", details | {"skillType": "AS"}, **release),
        e("CHARGE_RELEASED", details, **release),
    )

    rows = rows_of(view_of("skill-uses", [body]), "skillId")

    assert {key: (row["skillType"], row["count"]) for key, row in rows.items()} == {
        ("SKL_A_AS2",): ("AS", 1)
    }


def test_the_unit_and_effect_filters_keep_their_meaning():
    body = response(
        applied("ACT_X", "ally:2", sourceUnitId="ally:1"),
        applied("ACT_Y", "enemy:1", sourceUnitId="enemy:1"),
        critical("ally:1", True),
        critical("ally:2", True),
        *use("SKL_A_AS1", "ally:1", "u1"),
        *use("SKL_B_AS1", "ally:2", "u2"),
    )

    def keys(name, field, **filters):
        return [row[field] for row in view_of(name, [body], **filters)["rows"]]

    # 効果は、付与元か付与先のどちらかが当たれば残る。
    assert keys("effects", "effectId", units=["UNIT_B"]) == ["ACT_X"]
    assert keys("effects", "effectId", effects=["ACT_Y"]) == ["ACT_Y"]
    assert keys("critical", "unitId", units=["UNIT_B"]) == ["UNIT_B"]
    assert keys("skill-uses", "unitId", units=["UNIT_B"]) == ["UNIT_B"]


# -- 平均と起点との差 ----------------------------------------------------------------


def test_the_critical_rate_comes_from_the_summed_counts():
    first = response(critical("ally:1", True))
    second = response(*[critical("ally:1", False)] * 3)

    view = view_of("critical", [first, second], [second, second])

    [row] = view["rows"]
    assert (row["checks"], row["hits"], row["rate"]) == (2, 0.5, 0.25)  # 100%と0%の平均ではない
    assert row["baseline"] == {"checks": 3, "hits": 0, "rate": 0}
    assert row["delta"] == {"checks": -1, "hits": 0.5, "rate": 0.25}
    text = render_markdown(view)
    assert "| 判定回数の差 | 会心の差 | 会心率の差 |" in text
    assert "| UNIT_A | 2 | 0.5 | 25.0% | 3 | 0 | 0.0% | −1 | +0.5 | +25.0pt |" in text


def test_rows_that_only_one_side_has_count_as_zero_on_the_other():
    ours = response(
        applied("ACT_X", "ally:1", 0.2, sourceUnitId="ally:1"),
        critical("ally:1", True),
        *use("SKL_A_AS1", "ally:1", "u1"),
    )
    theirs = response(
        applied("ACT_Y", "ally:2", 0.4, sourceUnitId="ally:2"),
        critical("ally:2", True),
        *use("SKL_B_AS1", "ally:2", "u1"),
    )

    effects = rows_of(view_of("effects", [ours], [theirs]), "effectId")
    assert effects["ACT_X",]["baseline"] == {"count": 0, "magnitude": None}
    assert effects["ACT_X",]["delta"] == {"count": 1, "magnitude": None}
    assert (effects["ACT_Y",]["count"], effects["ACT_Y",]["magnitude"]) == (0, None)
    assert effects["ACT_Y",]["delta"] == {"count": -1, "magnitude": None}

    rates = rows_of(view_of("critical", [ours], [theirs]), "unitId")
    assert rates["UNIT_B",]["rate"] is None and rates["UNIT_B",]["delta"]["rate"] is None
    assert rates["UNIT_B",]["delta"]["checks"] == -1
    text = render_markdown(view_of("critical", [ours], [theirs]))
    # 片方にしか無い行も、回数の差は出す。率の差は出せない。
    assert "| UNIT_B | 0 | 0 | — | 1 | 1 | 100.0% | −1 | −1 | — |" in text

    view = view_of("skill-uses", [ours], [theirs])
    uses = rows_of(view, "skillId")
    assert uses["SKL_A_AS1",]["baseline"] == {"count": 0}
    assert uses["SKL_B_AS1",]["delta"] == {"count": -1}
    assert "| UNIT_B | AS | SKL_B_AS1 | 0 | 1 | −1 |" in render_markdown(view)


def test_counts_are_averaged_over_the_trials():
    one = response(*use("SKL_A_AS1", "ally:1", "u1"))
    two = response(*use("SKL_A_AS1", "ally:1", "u1"), *use("SKL_A_AS1", "ally:1", "u2"))

    view = view_of("skill-uses", [one, two])

    assert view["runIndices"] == [0, 1]
    assert view["rows"][0]["count"] == 1.5
    assert "| UNIT_A | AS | SKL_A_AS1 | 1.5 |" in render_markdown(view)


# -- 出力 ------------------------------------------------------------------------


def printed(view):
    out = io.StringIO()
    print_view(view, console=Console(file=out, width=40))
    return out.getvalue()


def test_omitted_effect_rows_are_counted_and_the_json_keeps_them():
    grants = [applied(f"ACT_{i:03}", "ally:1", sourceUnitId="ally:1") for i in range(EFFECT_ROWS)]
    rare = [applied("ACT_RARE", "ally:1", sourceUnitId="ally:1")] * 3
    body = response(*grants, *rare, applied("ACT_ZZZ", "ally:1", sourceUnitId="ally:1"))

    view = view_of("effects", [body])

    assert len(view["rows"]) == EFFECT_ROWS + 2
    for text in (render_markdown(view), printed(view)):
        assert "ACT_RARE" in text and "ACT_ZZZ" not in text
        assert "2行（付与 2回）を省いた" in text
        assert "効いている時間は数えない" in text
    # 起点と比べるときは、差のある行を先に出す。
    compared = view_of("effects", [body], [response(*grants, *rare)])
    assert compared["rows"][0]["effectId"] == "ACT_ZZZ"


def test_no_omission_is_reported_when_every_row_is_shown():
    text = render_markdown(
        view_of("effects", [response(applied("ACT_X", "ally:1", 0.15, sourceUnitId="ally:2"))])
    )

    assert "| UNIT_B | ACT_X | UNIT_A | 1 | 0.15 |" in text
    assert "省いた" not in text


# -- 複合戦術演習と CLI --------------------------------------------------------------


def test_the_same_unit_in_two_formations_has_separate_rows():
    roster = roster_of([["UNIT_A"], ["UNIT_A"]], ["UNIT_BOSS"])
    states = [row | {"combatStats": {"attack": 10}} for row in roster]
    steps = [
        *use("SKL_A_AS1", "ally:1", "u1"),
        critical("ally:1", True),
        e("MEMORY_TRIGGERED", {"memoryDefinitionId": "MEM_X"}),
        applied("ACT_X", "ally:1", parentSequence=4),
        e("FORMATION_DEPLOYED", {"side": "ALLY", "formationNumber": 2}),
        *use("SKL_A_AS1", "ally:2", "u2"),
        critical("ally:2", False),
        e("MEMORY_TRIGGERED", {"memoryDefinitionId": "MEM_X"}),
        applied("ACT_X", "ally:2", parentSequence=10),
    ]
    body = response(*steps) | {
        "result": {"totalScore": 0, "stages": []},
        "unitRoster": roster,
        "initialState": {"units": states},
    }

    assert [r["unitId"] for r in view_of("skill-uses", [body])["rows"]] == [
        "UNIT_A@1",
        "UNIT_A@2#2",
    ]
    assert [r["unitId"] for r in view_of("critical", [body])["rows"]] == ["UNIT_A@1", "UNIT_A@2#2"]
    grants = rows_of(view_of("effects", [body]), "source", "target")
    assert set(grants) == {("MEM_X@1", "UNIT_A@1"), ("MEM_X@2", "UNIT_A@2#2")}
    [only] = view_of("skill-uses", [body], units=["UNIT_A@2"])["rows"]
    assert only["unitId"] == "UNIT_A@2#2"
    second = _summarize(body, set(), set(), 12, formation=2)
    assert [row["unitId"] for row in second["skillUses"]] == ["UNIT_A@2#2"]
    assert [row["target"] for row in second["effectGrants"]] == ["UNIT_A@2#2"]
    assert "UNIT_A（編成2・2回目）" in render_markdown(view_of("critical", [body]))


def test_the_command_offers_the_views_and_keeps_the_plain_json(workspace):
    directory, _ = init(workspace)
    server = serve()
    payload = {"id": "r1", "candidateIds": ["baseline"], "runs": 1}
    invoke("search", "round", directory, "-", payload=payload)
    serve_replays(server)
    flags = ["inspect", directory, "--candidate", "baseline", "--run-index", 0]

    view = invoke(*flags, "--view", "skill-uses", "--formation", 2, "--format", "json")
    assert [(row["unitId"], row["count"]) for row in view["rows"]] == [("UNIT_B@2#2", 1)]
    for name in ("effects", "critical"):
        assert invoke(*flags, "--view", name, "--format", "json")["rows"] == []
    replay = invoke(*flags)["trials"][0]["candidate"]
    assert not {"skillUses", "effectGrants"} & replay.keys()
