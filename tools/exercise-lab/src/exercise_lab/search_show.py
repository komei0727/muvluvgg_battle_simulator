"""候補を戦闘させずに、実効ギア・はじめの行動順・能力値順の付与先を確かめる。

探索の問題から候補の評価入力を `round` と同じ手順（育成条件・敵・学園レベル）で組み立て、
開始時点プレビュー（`POST /api/v1/tactical-exercise-previews`）を呼ぶ。能力値・行動キュー・
対象選択はエンジンの答えをそのまま写し、ここで式を作り直さない。
"""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Mapping, Sequence
from typing import Any

from mlgg_lab_common.api.client import EvaluationTransport, FailureKind
from mlgg_lab_common.api.contracts import ExecutionEnvironment
from mlgg_lab_common.api.preview import PreviewApiError, request_exercise_preview
from mlgg_lab_common.experiments.search_store import SqliteSearchStore
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.search.candidate import Candidate, effective_gears, materialize
from mlgg_lab_common.search.problem import SearchProblem
from mlgg_lab_common.storage.layout import open_evaluation

from .search_round import saved_candidates
from .search_space import EXERCISE_SEARCH

# 実機は速度を切り捨てて表示・比較する。浮動小数の誤差で 1099.0 が 1098.999… になっても
# 1099 と読むための許容幅。
_FLOOR_TOLERANCE = 1e-9
STAT_KEYS = ("attack", "defense", "actionSpeed", "criticalRate", "criticalDamageBonus")


def floored_speed(speed: float) -> int:
    return math.floor(speed + _FLOOR_TOLERANCE)


def _gear_source(problem: SearchProblem, unit_id: str, override: bool) -> str:
    if override:
        return "CANDIDATE"
    # 育成条件は手持ちデータから写す。手持ちに無いユニットだけギアが `None` になる。
    if problem.training.for_unit(unit_id).gears is not None:
        return "PLAYER_DATA"
    return "DEFAULT"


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
            notes.append(
                {
                    "kind": "NO_RECORD",
                    "unitDefinitionId": slot.unit_definition_id,
                    "message": (
                        f"{names.get(slot.unit_definition_id, slot.unit_definition_id)} は"
                        "手持ちデータに記録が無く、既定の育成（ギアなし）で評価する"
                    ),
                }
            )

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
        row |= {
            "targetBindingId": entry["targetBindingId"],
            "orderKeys": entry["orderKeys"],
            "contextDependent": entry["contextDependent"],
            "selectedUnitIds": selected_ids,
            "selected": None if selected_ids is None else [name_of(uid) for uid in selected_ids],
        }
        resolutions.append(row)
        if entry["contextDependent"]:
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
        "actionOrder": order,
        "targetResolutions": resolutions,
        "notes": notes,
    }


def pinned_environment(store: SqliteSearchStore) -> ExecutionEnvironment | None:
    """探索が最初に記録した実行環境。比較・再生の対象と同じく、最初の環境に揃える。"""
    for round_ in store.rounds():
        with (
            open_evaluation(store.evaluations_dir / round_.evaluation_id) as repo,
            repo.read_transaction(),
        ):
            environment = repo.environment()
        if environment is not None:
            return environment
    return None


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
    environment = pinned_environment(store)
    entries = []
    for cid in dict.fromkeys(candidate_ids):
        candidate = registered[cid]
        match_request = EXERCISE_SEARCH.build_input(
            problem, materialize(problem, candidate)
        ).to_request()
        preview, replay_note = _fetch(transport, match_request, environment, seed, run_index)
        view = preview_view(problem=problem, candidate=candidate, preview=preview, names=names)
        if replay_note is not None:
            view["notes"].insert(0, replay_note)
        entries.append(
            {
                "candidateId": cid,
                "catalogRevision": preview["catalogRevision"],
                "replayed": replay_note is None,
                **view,
            }
        )
    return {"seed": seed, "runIndex": run_index, "candidates": entries}


def _fetch(
    transport: EvaluationTransport,
    match_request: Mapping[str, Any],
    environment: ExecutionEnvironment | None,
    seed: str,
    run_index: int,
) -> tuple[dict[str, Any], dict[str, Any] | None]:
    """乱数を探索の `(battleSeed, runIndex)` に固定して呼ぶ。

    固定には実行環境の識別情報が要る。探索がまだ試行を記録していないか、記録した環境が
    今のサーバーと違う（再配備でエンジンが変わった）ときは、乱数を固定せずに呼び、その旨を
    注意として返す。開始時に確率で発動する効果が無ければ結果は変わらない。
    """
    if environment is not None:
        replay = {
            "seed": seed,
            "runIndex": run_index,
            "expectedCatalogRevision": environment.catalog_revision,
            "expectedEngineRevision": environment.engine_revision,
            "expectedSeedDerivationVersion": environment.seed_derivation_version,
        }
        try:
            return request_exercise_preview(transport, match_request, replay), None
        except PreviewApiError as error:
            if error.failure is None or error.failure.kind is not FailureKind.ENVIRONMENT_MISMATCH:
                raise
        reason = "探索が記録した実行環境が今のサーバーと違う"
    else:
        reason = "探索がまだ試行を記録しておらず、実行環境の識別情報が無い"
    return request_exercise_preview(transport, match_request, None), {
        "kind": "NOT_REPLAYED",
        "message": (
            f"{reason}ため、乱数を (battleSeed, runIndex) に固定せずに開始した。"
            "開始時に確率で発動する効果があると、結果が試行と食い違うことがある"
        ),
    }
