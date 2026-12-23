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


def test_a_memory_target_selection_is_attributed_to_the_memory_and_not_to_the_acting_unit():
    body = response()
    body["events"].append(
        event(
            10,
            "TARGETS_SELECTED",
            {
                "memoryDefinitionId": "MEM_X",
                "triggeredEffectIndex": 1,
                "bindings": [{"targetBindingId": "TGT_ALLY", "selectedTargetUnitIds": ["ally:1"]}],
                "attacks": [],
            },
            actionId="a1",
            skillUseId="s3",
        )
    )

    rows = _summarize(body, set(), set(), 12)["targetSelections"]["events"]

    assert [
        {
            key: row.get(key)
            for key in ("skillId", "memoryId", "triggeredEffectIndex", "actorUnitId")
        }
        for row in rows
    ] == [
        {
            "skillId": None,
            "memoryId": "MEM_X",
            "triggeredEffectIndex": 1,
            "actorUnitId": None,
        }
    ]
    assert rows[0]["bindings"] == [{"bindingId": "TGT_ALLY", "targetUnitIds": ["UNIT_A"]}]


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


def passive_and_poison_response():
    """PS（`PASSIVE_ACTIVATED`）と、スキル使用に結びつかない継続ダメージのスコアを含む再生。"""
    base = response(total=3500 + 700 + 300)
    base["events"] += [
        event(
            10,
            "PASSIVE_ACTIVATED",
            {"actorUnitId": "ally:1", "skillDefinitionId": "SKL_A_PS2"},
            actionId="a1",
            skillUseId="p1",
            sourceUnitId="ally:1",
        ),
        # PS のスコアは PS の skillUseId を持ち、PS の攻撃のダメージから入る
        # （実機のトレースと同じ形）。
        event(
            11,
            "DAMAGE_APPLIED",
            {},
            actionId="a1",
            skillUseId="p1",
            sourceUnitId="ally:1",
            parentSequence=10,
        ),
        event(
            12,
            "EXERCISE_SCORE_ACCUMULATED",
            {"totalScore": 4200},
            actionId="a1",
            skillUseId="p1",
            parentSequence=11,
        ),
        # 毒は付与したユニット（`sourceUnitId`）の行動枠の外で、行動の開始時に入る。
        event(13, "ACTION_STARTED", {"actorUnitId": "enemy:1", "effectiveActionType": "AS"}),
        event(
            14,
            "CONTINUOUS_DAMAGE_APPLIED",
            {"effectActionDefinitionId": "ACT_B_POISON", "continuousDamageKind": "POISON"},
            sourceUnitId="ally:2",
            parentSequence=13,
        ),
        event(15, "EXERCISE_SCORE_ACCUMULATED", {"totalScore": 4500}, parentSequence=14),
    ]
    return base


def test_passive_skills_and_continuous_damage_get_their_own_skill_rows():
    summary = _summarize(passive_and_poison_response(), set(), set(), 12)

    assert summary["scoreBySkill"] == {
        "MEM_X": 1000,
        "SKL_B_AS1": 2000,
        "SKL_A_PS1": 500,
        "SKL_A_PS2": 700,
        "CONTINUOUS_DAMAGE:UNIT_B": 300,
    }
    # ユニット別の帰属は変えない（PS は使い手、継続ダメージは付与したユニット）。
    assert summary["scoreByUnit"] == {"MEMORY": 1000, "UNIT_B": 2300, "UNIT_A": 1200}


def test_the_skill_view_labels_continuous_damage_by_the_unit_that_applied_it():
    summary = _summarize(passive_and_poison_response(), set(), set(), 12)
    replay = {"trial": {"runIndex": 0}, **summary}

    view = build_view(inspected((replay, None)), "damage-by-skill")

    rows = {row["key"]: row for row in view["rows"]}
    assert rows["CONTINUOUS_DAMAGE:UNIT_B"]["label"] == "継続ダメージ（UNIT_B）"
    assert rows["SKL_A_PS2"]["label"] == "SKL_A_PS2"
    assert view["total"]["mean"] == summary["result"]["totalScore"]
    assert "| 継続ダメージ（UNIT_B） | 300 |" in render_markdown(view)


def test_the_opening_order_prints_the_engine_speed_like_search_show():
    order = [{"order": 1, "side": "ALLY", "unitId": "UNIT_A", "actionSpeed": 1181.9815999999998}]
    view = build_view(inspected((trial(0, {"A": 1}, order=order), None)), "opening-order")

    # JSON は丸めない。表は `search show` と同じ書式（有効数字10桁）。
    assert view["trials"][0]["rows"][0]["actionSpeed"] == 1181.9815999999998
    assert "| 1 | 味方 | UNIT_A | 1181.9816 | 1181 |" in render_markdown(view)


def test_notes_are_printed_below_the_tables():
    view = build_view(inspected((trial(0, {"UNIT_A": 10}), None)), "damage-by-unit")
    view["notes"] = [{"kind": "ENVIRONMENT_CHANGED", "message": "環境が違う"}]
    out = io.StringIO()

    print_view(view, console=Console(file=out, width=200))

    assert out.getvalue().rstrip().endswith("注意: 環境が違う")
    assert render_markdown(view).rstrip().endswith("- 注意: 環境が違う")


def passive_parent_response(parent_shape):
    """敵の攻撃を契機にした PS のスコア。

    PS の親が発動前の資源イベントを経由する形、契機のダメージを直接指す形、攻撃の完了を指す形。
    """
    base = response(total=3500 + 700)
    via_cost = parent_shape == "VIA_COST"
    base["events"] += [
        event(20, "ACTION_STARTED", {"actorUnitId": "enemy:1", "effectiveActionType": "AS"}),
        event(21, "DAMAGE_APPLIED", {}, actionId="a2", sourceUnitId="enemy:1", parentSequence=20),
        *(
            [
                event(
                    22, "RESOURCE_CHANGED", {}, actionId="a2", skillUseId="p9", parentSequence=21
                ),
                event(
                    23,
                    "PASSIVE_POINT_CONSUMED",
                    {},
                    actionId="a2",
                    skillUseId="p9",
                    parentSequence=22,
                ),
            ]
            if via_cost
            else []
        ),
        *(
            [
                event(
                    23,
                    "UNIT_ATTACKED",
                    {"targetUnitId": "ally:1", "attackType": "SINGLE"},
                    actionId="a2",
                    sourceUnitId="enemy:1",
                    parentSequence=21,
                )
            ]
            if parent_shape == "UNIT_ATTACKED"
            else []
        ),
        event(
            24,
            "PASSIVE_ACTIVATED",
            {"actorUnitId": "ally:1", "skillDefinitionId": "SKL_A_PS9"},
            actionId="a2",
            skillUseId="p9",
            sourceUnitId="ally:1",
            parentSequence=21 if parent_shape == "TRIGGER" else 23,
        ),
        # PS 自身の攻撃を経ないスコアでも、祖先を遡る帰属が親の形で変わらないことを見る。
        event(
            25,
            "EXERCISE_SCORE_ACCUMULATED",
            {"totalScore": 4200},
            actionId="a2",
            skillUseId="p9",
            parentSequence=24,
        ),
    ]
    return base


def test_score_attribution_does_not_depend_on_how_the_passive_parent_is_linked():
    via_cost = _summarize(passive_parent_response("VIA_COST"), set(), set(), 12)
    trigger = _summarize(passive_parent_response("TRIGGER"), set(), set(), 12)

    assert via_cost["scoreBySkill"]["SKL_A_PS9"] == 700
    assert trigger["scoreByUnit"] == via_cost["scoreByUnit"]
    assert trigger["scoreBySkill"] == via_cost["scoreBySkill"]


def test_score_attribution_through_an_attack_completion_matches_the_damage_trigger():
    trigger = _summarize(passive_parent_response("TRIGGER"), set(), set(), 12)
    attacked = _summarize(passive_parent_response("UNIT_ATTACKED"), set(), set(), 12)

    assert attacked["scoreBySkill"]["SKL_A_PS9"] == 700
    assert attacked["scoreByUnit"] == trigger["scoreByUnit"]
    assert attacked["scoreBySkill"] == trigger["scoreBySkill"]
