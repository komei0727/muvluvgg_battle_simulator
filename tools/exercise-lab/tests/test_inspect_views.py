"""inspect --view: はじめの行動順・ユニット別・スキル別のスコアを詳細再生から集計し、表にする。"""

import io

import pytest
from rich.console import Console

from exercise_lab.inspect_views import build_view, print_view, render_markdown
from exercise_lab.search_inspect import _summarize
from mlgg_lab_common.models import ConfigError


def event(sequence, kind, details=None, **extra):
    return {
        "sequence": sequence,
        "type": kind,
        "turnNumber": extra.pop("turn", 1),
        "details": details or {},
        **extra,
    }


def response(total=3500):
    return {
        "result": {"totalScore": total, "breakCount": 0},
        "initialState": {
            "units": [
                {
                    "battleUnitId": "ally:1",
                    "unitDefinitionId": "UNIT_A",
                    "combatStats": {"attack": 1},
                },
                {
                    "battleUnitId": "ally:2",
                    "unitDefinitionId": "UNIT_B",
                    "combatStats": {"attack": 1},
                },
                {
                    "battleUnitId": "enemy:1",
                    "unitDefinitionId": "UNIT_E",
                    "combatStats": {"attack": 1},
                },
            ]
        },
        "stateTransitions": [],
        "events": [
            # 戦闘開始時のメモリーが与えたスコアはメモリーの行へ。
            event(1, "MEMORY_TRIGGERED", {"memoryDefinitionId": "MEM_X"}, turn=0, skillUseId="m"),
            event(2, "EXERCISE_SCORE_ACCUMULATED", {"totalScore": 1000}, turn=0, parentSequence=1),
            event(
                3,
                "ACTION_QUEUE_CREATED",
                {
                    "cycleNumber": 1,
                    "reservations": [
                        {"battleUnitId": "ally:2", "actionSpeed": 1099.9999999999},
                        {"battleUnitId": "enemy:1", "actionSpeed": 1050},
                        {"battleUnitId": "ally:1", "actionSpeed": 1012.5},
                    ],
                },
            ),
            event(
                4,
                "ACTION_STARTED",
                {"actorUnitId": "ally:2", "effectiveActionType": "AS"},
                actionId="a1",
            ),
            event(
                5,
                "SKILL_USE_STARTING",
                {"skillDefinitionId": "SKL_B_AS1", "actorUnitId": "ally:2"},
                actionId="a1",
                skillUseId="s1",
            ),
            event(
                6,
                "EXERCISE_SCORE_ACCUMULATED",
                {"totalScore": 3000},
                actionId="a1",
                skillUseId="s1",
            ),
            # 2巡目の行動キューは、はじめの行動順に入れない。
            event(
                7,
                "ACTION_QUEUE_CREATED",
                {"cycleNumber": 2, "reservations": [{"battleUnitId": "ally:1", "actionSpeed": 1}]},
            ),
            event(
                8,
                "SKILL_USE_STARTING",
                {"skillDefinitionId": "SKL_A_PS1", "actorUnitId": "ally:1"},
                actionId="a1",
                skillUseId="s2",
            ),
            event(
                9,
                "EXERCISE_SCORE_ACCUMULATED",
                {"totalScore": 3500},
                actionId="a1",
                skillUseId="s2",
            ),
        ],
    }


def test_the_trace_is_summarized_by_unit_and_the_opening_order():
    summary = _summarize(response(), set(), set(), 12)

    assert summary["scoreByUnit"] == {"MEMORY": 1000, "UNIT_B": 2000, "UNIT_A": 500}
    assert summary["scoreBySkill"] == {"MEM_X": 1000, "SKL_B_AS1": 2000, "SKL_A_PS1": 500}
    assert summary["openingOrder"] == [
        {"order": 1, "side": "ALLY", "unitId": "UNIT_B", "actionSpeed": 1099.9999999999},
        {"order": 2, "side": "ENEMY", "unitId": "UNIT_E", "actionSpeed": 1050},
        {"order": 3, "side": "ALLY", "unitId": "UNIT_A", "actionSpeed": 1012.5},
    ]


def trial(run_index, by_unit, by_skill=None, order=None):
    total = sum(by_unit.values())
    return {
        "trial": {"runIndex": run_index},
        "result": {"totalScore": total},
        "scoreByUnit": by_unit,
        "scoreBySkill": by_skill or by_unit,
        "openingOrder": order or [],
    }


def inspected(*pairs):
    return {
        "seed": "pilot",
        "phase": "screening",
        "trials": [{"candidate": c} | ({} if b is None else {"baseline": b}) for c, b in pairs],
    }


def test_damage_by_unit_averages_trials_and_compares_with_the_baseline():
    result = inspected(
        (trial(0, {"UNIT_A": 600, "MEMORY": 400}), trial(0, {"UNIT_A": 500, "MEMORY": 500})),
        (trial(1, {"UNIT_A": 800, "MEMORY": 200}), trial(1, {"UNIT_A": 300, "MEMORY": 700})),
    )

    view = build_view(result, "damage-by-unit")

    rows = {row["key"]: row for row in view["rows"]}
    assert view["runIndices"] == [0, 1]
    assert rows["UNIT_A"]["values"] == {"0": 600, "1": 800}
    assert rows["UNIT_A"]["mean"] == 700 and rows["UNIT_A"]["share"] == pytest.approx(0.7)
    assert rows["UNIT_A"]["baseline"] == {"mean": 400, "share": pytest.approx(0.4)}
    assert rows["UNIT_A"]["delta"] == 300
    assert rows["MEMORY"]["label"] == "メモリー"
    # 平均の大きい順で、最後に合計。
    assert [row["key"] for row in view["rows"]] == ["UNIT_A", "MEMORY"]
    assert view["total"] == {"values": {"0": 1000, "1": 1000}, "mean": 1000, "baseline": 1000}


def test_damage_by_skill_uses_the_skill_rows():
    result = inspected((trial(0, {"UNIT_A": 10}, {"SKL_A_AS1": 7, "MEM_X": 3}), None))

    view = build_view(result, "damage-by-skill")

    assert [(row["key"], row["mean"]) for row in view["rows"]] == [("SKL_A_AS1", 7), ("MEM_X", 3)]
    assert "baseline" not in view["rows"][0]


def test_a_breakdown_that_does_not_add_up_to_the_trial_score_is_rejected():
    broken = trial(0, {"UNIT_A": 10})
    broken["result"]["totalScore"] = 11
    with pytest.raises(ConfigError, match="一致しない"):
        build_view(inspected((broken, None)), "damage-by-unit")


def test_the_opening_order_lines_up_the_baseline_order():
    order = [
        {"order": 1, "side": "ALLY", "unitId": "UNIT_B", "actionSpeed": 1099.9999999999},
        {"order": 2, "side": "ALLY", "unitId": "UNIT_A", "actionSpeed": 1012.5},
    ]
    base = [{"order": 1, "side": "ALLY", "unitId": "UNIT_A", "actionSpeed": 1100.2}]
    result = inspected((trial(3, {"A": 1}, order=order), trial(3, {"A": 1}, order=base)))

    view = build_view(result, "opening-order")

    [entry] = view["trials"]
    assert entry["runIndex"] == 3
    first, second = entry["rows"]
    assert first["flooredSpeed"] == 1100  # 浮動小数の誤差を切り捨てで落とさない
    assert first["baseline"] == {"unitId": "UNIT_A", "side": "ALLY", "flooredSpeed": 1100}
    assert second["baseline"] is None


def test_the_opening_order_keeps_baseline_ranks_beyond_the_candidate_queue():
    order = [{"order": 1, "side": "ALLY", "unitId": "UNIT_A", "actionSpeed": 1100.0}]
    base = [
        {"order": 1, "side": "ALLY", "unitId": "UNIT_A", "actionSpeed": 1100.0},
        {"order": 2, "side": "ENEMY", "unitId": "UNIT_E", "actionSpeed": 649.0},
    ]
    result = inspected((trial(0, {"A": 1}, order=order), trial(0, {"A": 1}, order=base)))

    view = build_view(result, "opening-order")

    [entry] = view["trials"]
    first, second = entry["rows"]
    assert first["unitId"] == "UNIT_A"
    # 候補にその順位のユニットが無い行は、候補側を空にして基準だけを出す。
    assert second == {
        "order": 2,
        "side": None,
        "unitId": None,
        "actionSpeed": None,
        "flooredSpeed": None,
        "baseline": {"unitId": "UNIT_E", "side": "ENEMY", "flooredSpeed": 649},
    }
    markdown = render_markdown(view)
    assert "| 2 | — | — | — | — | 敵 | UNIT_E | 649 |" in markdown


def test_tables_print_every_value_without_clipping():
    result = inspected(
        (
            trial(0, {"UNIT_VERY_LONG_IDENTIFIER_A": 123456789, "MEMORY": 1}),
            trial(0, {"MEMORY": 123456790}),
        )
    )
    view = build_view(result, "damage-by-unit")
    out = io.StringIO()

    print_view(view, console=Console(file=out, width=40))

    text = out.getvalue()
    assert "UNIT_VERY_LONG_IDENTIFIER_A" in text and "123,456,789" in text
    assert "100.0%" in text
    markdown = render_markdown(view)
    assert markdown.splitlines()[0].startswith("| 項目 |")
    assert "| 合計 |" in markdown
