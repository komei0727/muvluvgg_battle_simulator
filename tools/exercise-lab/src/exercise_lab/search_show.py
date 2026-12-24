"""候補を戦闘させずに、実効ギア・はじめの行動順・能力値順の付与先を確かめる。

探索の問題から候補の評価入力を `round` と同じ手順（育成条件・敵・学園レベル）で組み立て、
開始時点プレビュー（`POST /api/v1/tactical-exercise-previews`）を呼ぶ。能力値・行動キュー・
対象選択はエンジンの答えをそのまま写し、ここで式を作り直さない。
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping, Sequence
from typing import Any

from mlgg_lab_common.api.client import EvaluationTransport
from mlgg_lab_common.experiments.search_store import SqliteSearchStore
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.search.candidate import Candidate, effective_gears, materialize
from mlgg_lab_common.search.constraints import composition_results
from mlgg_lab_common.search.problem import SearchProblem

from .search_constraint_models import saved_stat_constraints
from .search_constraints import stat_constraint_results
from .search_preview import (
    PreviewReplayer,
    floored_speed,
    pinned_environment,
    preview_request,
)
from .search_reports import gear_moves_view
from .search_round import saved_candidates

STAT_KEYS = ("attack", "defense", "actionSpeed", "criticalRate", "criticalDamageBonus")
_TRAINING_LABELS = {"level": "レベル", "rank": "ランク", "module": "モジュール"}


def _configured(problem: SearchProblem, unit_id: str) -> dict[str, Any]:
    """探索設定の `trainingOverrides` でそのユニットに書いた項目（無ければ空）。"""
    return problem.method.settings.get("trainingOverrides", {}).get(unit_id, {})


def _gear_source(problem: SearchProblem, unit_id: str, override: bool) -> str:
    if override:
        return "CANDIDATE"
    if "gears" in _configured(problem, unit_id):
        return "TRAINING_OVERRIDE"
    # 育成条件は手持ちデータから写す。手持ちに無いユニットだけギアが `None` になる。
    if problem.training.for_unit(unit_id).gears is not None:
        return "PLAYER_DATA"
    return "DEFAULT"


_CANDIDATE_VALUE_FIELDS = ("candidateValues", "candidateValueKey", "precedingOrderKeys")


def _candidate_values(source: dict[str, Any]) -> dict[str, Any]:
    """候補の値と、それを比べたキー・先に比べるキー。サーバーが返した項目だけを写す。

    `precedingOrderKeys` が空でなければ候補の順はそれらが先に決めるので、値の差は
    選択の余裕にならない。
    """
    return {field: source[field] for field in _CANDIDATE_VALUE_FIELDS if field in source}


def preview_view(
    *,
    problem: SearchProblem,
    candidate: Candidate,
    preview: Mapping[str, Any],
    names: Mapping[str, str],
) -> dict[str, Any]:
    """1候補のプレビューを、ユニット・はじめの行動順・付与先・前提の注意へ組み立てる。"""
    states = {unit["battleUnitId"]: unit for unit in preview["units"]}
    by_slot = {
        (unit["side"], unit["formationPosition"]["column"], unit["formationPosition"]["row"]): unit
        for unit in preview["units"]
    }

    def name_of(battle_unit_id: str) -> str:
        state = states.get(battle_unit_id)
        if state is None:
            return battle_unit_id
        return names.get(state["unitDefinitionId"], state["unitDefinitionId"])

    notes: list[dict[str, Any]] = []
    formation = materialize(problem, candidate)
    units = []
    for slot, sent in zip(candidate.units, formation.units, strict=True):
        position = slot.position.model_dump(mode="json")
        state = by_slot.get(("ALLY", position["column"], position["row"]))
        if state is None:
            raise ConfigError(f"プレビューに {slot.unit_definition_id} {position} の枠が無い")
        source = _gear_source(problem, slot.unit_definition_id, slot.gears is not None)
        units.append(
            {
                "battleUnitId": state["battleUnitId"],
                "unitDefinitionId": slot.unit_definition_id,
                "displayName": names.get(slot.unit_definition_id, slot.unit_definition_id),
                "position": position,
                "level": sent.level,
                "rank": sent.rank,
                "gears": [gear.model_dump(mode="json") for gear in effective_gears(problem, slot)],
                "gearSource": source,
                "maximumHp": state["hp"]["maximum"],
                "combatStats": {key: state["combatStats"].get(key) for key in STAT_KEYS},
                "effects": [effect["effectDefinitionId"] for effect in state.get("effects", [])],
            }
        )
        if problem.training.for_unit(slot.unit_definition_id).gears is None:
            name = names.get(slot.unit_definition_id, slot.unit_definition_id)
            gears = "ギアは候補の上書き" if slot.gears is not None else "ギアなし"
            filled = [
                label
                for key, label in _TRAINING_LABELS.items()
                if key in _configured(problem, slot.unit_definition_id)
            ]
            training = (
                f"{'・'.join(filled)}を設定（trainingOverrides）で補った育成"
                if filled
                else "既定の育成"
            )
            notes.append(
                {
                    "kind": "NO_RECORD",
                    "unitDefinitionId": slot.unit_definition_id,
                    "message": (
                        f"{name} は手持ちデータに記録が無く、{training}（{gears}）で評価する"
                    ),
                }
            )

    moves = gear_moves_view(problem, candidate)
    if moves is not None:
        for move in moves:
            source, destination = move["fromUnitDefinitionId"], move["toUnitDefinitionId"]
            move["fromDisplayName"] = None if source is None else names.get(source, source)
            move["toDisplayName"] = names.get(destination, destination)

    order = []
    for number, reservation in enumerate(preview["actionQueue"], start=1):
        battle_unit_id = reservation["battleUnitId"]
        state = states.get(battle_unit_id, {})
        order.append(
            {
                "order": number,
                "battleUnitId": battle_unit_id,
                "side": state.get("side"),
                "unitDefinitionId": state.get("unitDefinitionId"),
                "displayName": name_of(battle_unit_id),
                "reservedActionKind": reservation["reservedActionKind"],
                "actionSpeed": reservation["actionSpeed"],
                "flooredSpeed": floored_speed(reservation["actionSpeed"]),
            }
        )
    ties: dict[int, list[str]] = defaultdict(list)
    for row in order:
        if row["side"] == "ALLY":
            ties[row["flooredSpeed"]].append(row["battleUnitId"])
    for speed, tied in ties.items():
        if len(tied) > 1:
            notes.append(
                {
                    "kind": "FLOORED_SPEED_TIE",
                    "battleUnitIds": tied,
                    "flooredSpeed": speed,
                    "message": (
                        f"{'・'.join(name_of(uid) for uid in tied)} は切り捨て後の速度が"
                        f"同じ {speed}。実機とエンジンで順が割れるおそれがある"
                    ),
                }
            )

    resolutions = []
    for entry in preview["targetResolutions"]:
        if entry["ownerKind"] == "UNIT":
            owner = name_of(entry["battleUnitId"])
        else:
            owner = entry["memoryDefinitionId"]
        selected_ids = entry.get("selectedUnitIds")
        row = {
            "owner": owner,
            "ownerKind": entry["ownerKind"],
            "side": entry["side"],
        }
        if entry["ownerKind"] == "UNIT":
            row |= {
                "battleUnitId": entry["battleUnitId"],
                "skillDefinitionId": entry["skillDefinitionId"],
                "skillType": entry["skillType"],
            }
        else:
            row |= {
                "memoryDefinitionId": entry["memoryDefinitionId"],
                "memoryIndex": entry["memoryIndex"],
                "triggeredEffectIndex": entry["triggeredEffectIndex"],
            }
        # 開始時に発動した指定は、効果が乗った後の盤面で選び直すと実際の相手とずれる。
        # 2つの時点の結果を時点の名前の付いた入れ物へ分けて並べ、どちらを付与先として
        # 表に出したかを `shownSelection` でそのキー名で示す。古いサーバー（開始時の項目なし）
        # では、今までどおり最初の行動の直前の盤面での相手だけを出す。
        # 直下の `selectedUnitIds`・`selected` は既存の読み手のために残し、常に
        # `beforeFirstAction` と同じ（最初の行動の直前の）結果を表す。
        opening = entry.get("openingSelections")
        before = (
            None
            if selected_ids is None
            else {
                "selectedUnitIds": selected_ids,
                "selected": [name_of(uid) for uid in selected_ids],
                "candidateUnitIds": entry.get("candidateUnitIds"),
                **_candidate_values(entry),
                "fallbackDepth": entry.get("fallbackDepth"),
            }
        )
        if opening:
            shown = "openingSelections"
        elif before is not None:
            shown = "beforeFirstAction"
        else:
            shown = None
        row |= {
            "targetBindingId": entry["targetBindingId"],
            "orderKeys": entry["orderKeys"],
            "contextDependent": entry["contextDependent"],
            "selectedUnitIds": selected_ids,
            "selected": None if before is None else before["selected"],
            "effectActionDefinitionIds": entry.get("effectActionDefinitionIds"),
            "openingSelections": None
            if opening is None
            else [
                {
                    "turnNumber": selection["turnNumber"],
                    "selectedUnitIds": selection["selectedUnitIds"],
                    "selected": [name_of(uid) for uid in selection["selectedUnitIds"]],
                    "candidateUnitIds": selection["candidateUnitIds"],
                    **_candidate_values(selection),
                    "fallbackDepth": selection["fallbackDepth"],
                }
                for selection in opening
            ],
            "beforeFirstAction": before,
            "shownSelection": shown,
        }
        resolutions.append(row)
        if entry["contextDependent"] and not opening:
            notes.append(
                {
                    "kind": "CONTEXT_DEPENDENT",
                    "owner": owner,
                    "skillDefinitionId": entry.get("skillDefinitionId"),
                    "memoryDefinitionId": entry.get("memoryDefinitionId"),
                    "targetBindingId": entry["targetBindingId"],
                    "message": (
                        f"{owner} の {entry['targetBindingId']} は発動の契機で対象が決まるため、"
                        "開始時点では解決しない"
                    ),
                }
            )

    return {
        "units": units,
        "gearMoves": moves,
        "actionOrder": order,
        "targetResolutions": resolutions,
        "notes": notes,
    }


def show_candidates(
    store: SqliteSearchStore,
    candidate_ids: Sequence[str],
    run_index: int,
    transport: EvaluationTransport,
    names: Mapping[str, str],
) -> dict[str, Any]:
    """候補ごとにプレビューを呼び、表示用の形へまとめる。"""
    problem = store.load_problem()
    registered = saved_candidates(store)
    missing = [cid for cid in candidate_ids if cid not in registered]
    if missing:
        raise ConfigError(f"候補が見つからない: {', '.join(missing)}")
    seed = problem.execution.battle_seed
    replayer = PreviewReplayer(transport, pinned_environment(store), seed, run_index)
    constraints = saved_stat_constraints(problem)

    def name_of(definition_id: str) -> str:
        return names.get(definition_id, definition_id)

    entries = []
    for cid in dict.fromkeys(candidate_ids):
        candidate = registered[cid]
        preview, environment, environment_note = replayer.fetch(preview_request(problem, candidate))
        view = preview_view(problem=problem, candidate=candidate, preview=preview, names=names)
        if environment_note is not None:
            view["notes"].insert(0, environment_note)
        results = [
            *stat_constraint_results(
                constraints, preview, candidate.memory_definition_ids, name_of
            ),
            *composition_results(problem, candidate, name_of),
        ]
        entries.append(
            {
                "candidateId": cid,
                "catalogRevision": preview["catalogRevision"],
                "environment": environment,
                **view,
                "constraints": [result.dump() for result in results],
            }
        )
    return {"seed": seed, "runIndex": run_index, "candidates": entries}
