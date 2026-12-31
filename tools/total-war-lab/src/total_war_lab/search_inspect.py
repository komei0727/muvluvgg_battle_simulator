"""保存した試合から1つを選んで再生し、編成ごとの決着と残りをまとめる（`inspect`）。

選ぶのは、いちばん多い流れの試合。どの流れがどれだけあるかは保存した観測値から、残ったHPは再生した
詳細ログの状態から読む。行動の中身は、頼まれたときだけ `search_timeline` で読む。
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from statistics import median
from typing import Any

from mlgg_lab_common.experiments.search_store import SqliteSearchStore
from mlgg_lab_common.interactive.matchup_trials import complete_trials
from mlgg_lab_common.interactive.profile import Phase
from mlgg_lab_common.interactive.replay import ReplayApi, TraceReplayer, save_trace
from mlgg_lab_common.interactive.rounds import phase_seed
from mlgg_lab_common.interactive.trials import SavedTrial, trial_results
from mlgg_lab_common.models import ConfigError, Side
from mlgg_lab_common.search.problem import Matchup

from .search_comparison import objective_of, weakest_opponent
from .search_courses import RESULT_TEXT, Bout, Course, Result, course_of, group_by_course
from .search_matchups import opponent_report
from .search_objective import WinRateObjective
from .search_timeline import Turns, read_timeline

SIMULATION_PATH = "/api/v1/total-war-simulations"
_COMPARED = ("outcome", "completionReason", "completedTurn", "stages", "defeatedFormationCounts")
_UNIT_FIELDS = (
    "formationNumber",
    "unitIndex",
    "unitDefinitionId",
    "deployed",
    "reappearance",
    "damageDealt",
    "damageTaken",
    "healingDone",
    "finalHp",
    "maximumHp",
    "combatStatus",
)


def _mismatches(trial: SavedTrial, response: Mapping[str, Any]) -> list[str]:
    result, saved = response["result"], trial.result.observation
    found = [name for name in _COMPARED if result[name] != saved[name]]
    # 勝敗や編成の交代が同じでも、エンジンや Catalog が変わるとダメージや残りHPは変わり得る。
    replayed, units = _replayed_units(response), {_slot(unit): unit for unit in saved["units"]}
    if replayed.keys() != units.keys():
        return [*found, "units"]
    return found + [
        f"units.{field}"
        for field in _UNIT_FIELDS
        if any(replayed[slot][field] != unit[field] for slot, unit in units.items())
    ]


def _slot(unit: Mapping[str, Any]) -> tuple[str, int, int]:
    return unit["side"], unit["formationNumber"], unit["unitIndex"]


def _replayed_units(
    response: Mapping[str, Any],
) -> dict[tuple[str, int, int], dict[str, Any]]:
    """再生したユニットごとの結果を、評価APIの `units` と同じ形にする。

    `unitRoster` は、陣営・編成ごとに、編成へ書いた順に並んでいる。
    """
    summaries = {summary["battleUnitId"]: summary for summary in response["unitSummaries"]}
    placed: Counter[tuple[str, int]] = Counter()
    found = {}
    for entry in response["unitRoster"]:
        formation = entry["side"], entry["formationNumber"]
        unit = summaries[entry["battleUnitId"]] | entry | {"unitIndex": placed[formation]}
        placed[formation] += 1
        found[_slot(unit)] = unit
    return found


TOTAL_WAR_REPLAY = ReplayApi(path=lambda trial: SIMULATION_PATH, mismatches=_mismatches)


@dataclass(frozen=True)
class PlayedBattles:
    """1つの案が戦った試合と、その読み方。"""

    # エラーの文に書く、どの試合を探したか。
    name: str
    objective: WinRateObjective
    # 試行番号1つにつき行う対戦。
    matchups: Sequence[Matchup | None]
    trials: Sequence[SavedTrial]
    # 再生した詳細ログの `traces/` を置く場所。
    directory: Path


def inspect_battle(
    store: SqliteSearchStore, candidate: str, *, phase: Phase, **choice: Any
) -> dict[str, Any]:
    problem = store.load_problem()
    seed = phase_seed(problem, phase)
    played = PlayedBattles(
        f"{candidate} には、{phase}",
        objective_of(problem),
        problem.trial_matchups,
        list(trial_results(store, seed=seed, candidate_ids={candidate})),
        store.directory,
    )
    return {"candidateId": candidate, "phase": phase} | inspect_trials(played, **choice)


def inspect_trials(
    battles_played: PlayedBattles,
    *,
    opponent: str | None = None,
    side: Side | None = None,
    result: Result | None = None,
    run_index: int | None = None,
    timeline: Turns | None = None,
    access_key: str | None = None,
    target: str | None = None,
) -> dict[str, Any]:
    """`opponent` を省くと最も苦手な相手、`run_index` を省くと最も多い流れの試合を選ぶ。

    `timeline` を渡すと、そのターンの行動の流れも読む。
    """
    if run_index is not None and result is not None:
        raise ConfigError("--run-index は試合を1つに決めるので、--result と一緒に使えない")
    objective, saved = battles_played.objective, battles_played.trials
    if opponent is not None and opponent not in objective.weights:
        raise ConfigError(f"相手 {opponent} は無い（{'・'.join(objective.weights)}）")
    played = Counter(trial.result.run_index for trial in saved)
    # 比較と同じく、全部の対戦が終わった試行番号だけを数える。
    whole = [t for t in saved if played[t.result.run_index] == len(battles_played.matchups)]
    rates = {}
    if whole:
        complete = list(
            complete_trials(
                battles_played.matchups,
                [(t.matchup, t.result.run_index, t.result.observation) for t in whole],
            ).values()
        )
        rates = {
            found: opponent_report(objective, complete, found)["winRate"]
            for found in objective.weights
        }
    chosen = "NAMED"
    if opponent is None:
        opponent = weakest_opponent({found: rate["value"] for found, rate in rates.items()})
        chosen = "WEAKEST" if len(objective.weights) > 1 else "ONLY"
    if opponent is None:
        raise ConfigError(f"{battles_played.name} で全部の対戦が終わった試行が無い")
    battles = [t for t in whole if _matches(t, opponent, side)]
    groups = group_by_course([(_course(t), t) for t in battles])
    if run_index is None:
        trial = _representative(groups, result, opponent)
    else:
        trial = _given([t for t in saved if _matches(t, opponent, side)], run_index, opponent)
    own_side = _side(trial)
    course = _course(trial)

    replayer = TraceReplayer(TOTAL_WAR_REPLAY, access_key, target)
    replay = replayer.replay(trial)
    path = save_trace(battles_played.directory, trial, replay.body)
    try:
        left = _remaining(replay.response, course.bouts, own_side)
        flow = {}
        if timeline is not None:
            flow = {"timeline": read_timeline(replay.response, own_side, timeline)}
    except (IndexError, KeyError, TypeError) as error:
        raise ConfigError(f"再生APIの詳細ログを読めない: {error}") from error
    observation = trial.result.observation
    return {
        "opponent": {
            "id": opponent,
            "weight": objective.weights[opponent],
            "chosen": chosen,
        },
        # この相手との、両陣営を合わせた勝率。全部の対戦が終わった試行が無ければ `None`。
        "winRate": rates.get(opponent),
        # 数えた試合。`--side` を書いたときは、その陣営だけ。
        "battles": len(battles),
        "courses": [
            {
                "result": group.course.result,
                "text": group.course.text(),
                "bouts": [_bout(bout) for bout in group.course.bouts],
                "battles": len(group.battles),
                "share": len(group.battles) / len(battles),
                "example": {
                    "runIndex": group.battles[0].result.run_index,
                    "side": _side(group.battles[0]),
                },
            }
            for group in groups
        ],
        "trial": trial.reference(),
        # この試合で自分がついた陣営。
        "side": own_side,
        "result": course.result,
        "completionReason": observation["completionReason"],
        "completedTurn": observation["completedTurn"],
        "bouts": [
            _bout(bout)
            | {"startTurn": bout.start_turn, "endTurn": bout.end_turn, "remaining": remaining}
            for bout, remaining in zip(course.bouts, left, strict=True)
        ],
        "units": [
            {"side": "OWN" if unit["side"] == own_side else "OPPONENT"}
            | {field: unit[field] for field in _UNIT_FIELDS}
            for unit in observation["units"]
        ],
        "tracePath": str(path),
        "notes": replayer.notes,
    } | flow


def _side(trial: SavedTrial) -> Side:
    assert trial.matchup is not None
    return trial.matchup.side


def _matches(trial: SavedTrial, opponent: str, side: Side | None) -> bool:
    assert trial.matchup is not None
    return trial.matchup.opponent_id == opponent and side in (None, trial.matchup.side)


def _course(trial: SavedTrial) -> Course:
    return course_of(_side(trial), trial.result.observation)


def _bout(bout: Bout) -> dict[str, Any]:
    return {"own": bout.own, "opponent": bout.opponent, "winner": bout.winner}


def _representative(groups: Sequence[Any], result: Result | None, opponent: str) -> SavedTrial:
    """いちばん多い流れの中で、決着までの長さが真ん中に近い試合。"""
    wanted = [group for group in groups if result in (None, group.course.result)]
    if not wanted:
        what = "" if result is None else f"{RESULT_TEXT[result]}の"
        raise ConfigError(f"相手 {opponent} とは、全部の対戦が終わった{what}試行が無い")
    battles = wanted[0].battles
    usual = median(t.result.observation["completedTurn"] for t in battles)
    return min(
        battles,
        key=lambda t: (
            abs(t.result.observation["completedTurn"] - usual),
            t.result.run_index,
            _side(t) != "ALLY",
        ),
    )


def _given(battles: Sequence[SavedTrial], run_index: int, opponent: str) -> SavedTrial:
    found = [trial for trial in battles if trial.result.run_index == run_index]
    if not found:
        raise ConfigError(f"相手 {opponent} との、試行番号 {run_index} の完了した試合が無い")
    return min(found, key=lambda trial: _side(trial) != "ALLY")


def _remaining(
    response: Mapping[str, Any], bouts: Sequence[Bout], own_side: Side
) -> list[dict[str, Any]]:
    """編成どうしの戦ごとの、終わったときの残り。

    倒れた編成の次が出てくる直前（最後の戦は、戦闘の終わり）の状態で数える。ターンの終わりの回復や
    継続ダメージも含むので、次の戦へ持ち越すHPになる。
    """
    hit_points: dict[str, dict[str, float]] = {}
    for unit in response["initialState"]["units"]:
        hit_points[unit["battleUnitId"]] = dict(unit["hp"])
    states: list[dict[str, dict[str, float]]] = []
    fallen = False
    for event in response["events"]:
        if event["type"] == "FORMATION_DEFEATED":
            fallen = True
        elif event["type"] == "FORMATION_DEPLOYED" and fallen:
            fallen = False
            states.append({uid: dict(hp) for uid, hp in hit_points.items()})
        index = event.get("stateTransitionIndex")
        if index is None:
            continue
        delta = response["stateTransitions"][index]["delta"]
        for unit in delta.get("addedUnits", []):
            hit_points[unit["battleUnitId"]] = dict(unit["hp"])
        for uid, change in delta.get("units", {}).items():
            for name, key in (("hp", "current"), ("hpMaximum", "maximum")):
                if name in change:
                    hit_points[uid][key] = change[name]["after"]
    states.append(hit_points)
    if len(states) != len(bouts):
        raise ConfigError(
            f"再生した詳細ログの編成の交代（{len(states) - 1}回）が、戦闘履歴"
            f"（{len(bouts)}戦）と合わない"
        )

    def left(state: Mapping[str, Mapping[str, float]], own: bool, number: int) -> dict[str, Any]:
        found = [
            state[unit["battleUnitId"]]
            for unit in response["unitRoster"]
            if (unit["side"] == own_side) == own and unit["formationNumber"] == number
        ]
        return {
            "alive": sum(1 for hp in found if hp["current"] > 0),
            "units": len(found),
            "hp": sum(hp["current"] for hp in found),
            "maximumHp": sum(hp["maximum"] for hp in found),
        }

    return [
        {"own": left(state, True, bout.own), "opponent": left(state, False, bout.opponent)}
        for bout, state in zip(bouts, states, strict=True)
    ]
