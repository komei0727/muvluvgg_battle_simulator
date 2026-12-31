"""予測した編成と、実際に出てきた編成を比べる。

値はどれも、予測した相手ごとの当たり具合を、予測の重みで平均した割合。

- `sameFormations`: 出撃順を問わず、どの編成もユニットの組が同じ
- `sameOrder`: 出撃順まで同じ
- `exact`: さらに配置とメモリーも同じ
- `units`・`memories`: 実際に使われたもののうち、予測した編成のどこかにあった割合
- `slots`: 実際の「何番目の編成にどのユニット」のうち、当たった割合
"""

from __future__ import annotations

import json
from collections import Counter
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from mlgg_lab_common.models import ConfigError, FormationSpec

from .opponents_file import OpponentsFile, PredictionBasis, load_opponents_file
from .prediction_files import OPPONENTS
from .records import MatchRecord
from .search_space import FixedOpponent

RESULT = "result.json"
RATES = {
    "sameFormations": "編成",
    "sameOrder": "出撃順",
    "exact": "配置・メモリーまで",
    "units": "ユニット",
    "slots": "編成番号とユニット",
    "memories": "メモリー",
}


def load_prediction(directory: Path) -> tuple[OpponentsFile, PredictionBasis]:
    document = load_opponents_file(directory / OPPONENTS)
    if document.prediction is None:
        raise ConfigError(f"{directory}: opponent predict で作った予測でない")
    return document, document.prediction


def check_prediction(directory: Path, records: Sequence[MatchRecord], record_id: str) -> dict:
    """比べた結果。ファイルは書かない。"""
    document, basis = load_prediction(directory)
    record = next((found for found in records if found.id == record_id), None)
    if record is None:
        raise ConfigError(f"対戦記録 {record_id} が無い")
    if basis.player not in record.players():
        raise ConfigError(f"対戦記録 {record_id} に {basis.player} がいない")
    if record_id in basis.records:
        raise ConfigError(f"対戦記録 {record_id} は、この予測を作るのに使っているので比べられない")
    graded = read_result(directory)
    if graded is not None and graded["record"] != record_id:
        raise ConfigError(f"{directory}: 対戦記録 {graded['record']} と比べた結果がすでにある")
    actual = record.side(basis.player).specs()
    scores = {opponent.id: _score(opponent, actual) for opponent in document.opponents}
    weights = {opponent.id: opponent.weight for opponent in document.opponents}
    total = sum(weights.values())
    closest = max(
        document.opponents, key=lambda o: (scores[o.id]["slots"], scores[o.id]["units"], o.weight)
    )
    predicted = {unit for opponent in document.opponents for unit in _units(opponent.formations)}
    return {
        "schemaVersion": 1,
        "player": basis.player,
        "record": record_id,
        "overall": _average(scores, weights),
        "scenarios": [
            {
                "id": scenario.id,
                "kind": scenario.kind,
                "weight": sum(weights[found] for found in scenario.opponent_ids) / total,
            }
            | _average({found: scores[found] for found in scenario.opponent_ids}, weights)
            for scenario in basis.scenarios
        ],
        "closest": {"opponentId": closest.id} | scores[closest.id],
        "unexpectedUnits": [unit for unit in _units(actual) if unit not in predicted],
    }


def write_result(directory: Path, result: Mapping[str, Any]) -> Path:
    path = directory / RESULT
    path.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return path


def read_result(directory: Path) -> dict[str, Any] | None:
    path = directory / RESULT
    if not path.is_file():
        return None
    try:
        found = json.loads(path.read_text(encoding="utf-8"))
        if found["schemaVersion"] != 1:
            raise ValueError(f"未対応の schemaVersion={found['schemaVersion']!r}")
        return found
    except (ValueError, KeyError, TypeError) as error:
        raise ConfigError(f"{path}: 比べた結果として読めない: {error}") from error


def history(predictions_dir: Path) -> dict[str, Any]:
    """予測の一覧と、比べ終えた予測の平均。1つの予測を1件と数える。"""
    if not predictions_dir.is_dir():
        raise ConfigError(f"予測のディレクトリが無い: {predictions_dir}")
    entries, results = [], []
    for path in sorted(predictions_dir.glob(f"*/{OPPONENTS}")):
        _, basis = load_prediction(path.parent)
        result = read_result(path.parent)
        entries.append(
            {
                "id": path.parent.name,
                "player": basis.player,
                "record": None if result is None else result["record"],
                "overall": None if result is None else result["overall"],
            }
        )
        if result is not None:
            results.append(result)
    by_kind: dict[str, list[Mapping[str, float]]] = {}
    for result in results:
        for scenario in result["scenarios"]:
            by_kind.setdefault(scenario["kind"], []).append(scenario)
    return {
        "predictions": entries,
        "average": _mean([result["overall"] for result in results]) if results else None,
        "byKind": [
            {"kind": kind, "count": len(found)} | _mean(found) for kind, found in by_kind.items()
        ],
    }


def _mean(rates: Sequence[Mapping[str, float]]) -> dict[str, float]:
    return {name: sum(found[name] for found in rates) / len(rates) for name in RATES}


def _average(
    scores: Mapping[str, Mapping[str, float]], weights: Mapping[str, float]
) -> dict[str, float]:
    total = sum(weights[found] for found in scores)
    return {
        name: sum(weights[found] * score[name] for found, score in scores.items()) / total
        for name in RATES
    }


def _score(opponent: FixedOpponent, actual: Sequence[FormationSpec]) -> dict[str, float]:
    predicted = opponent.formations
    before, after = [_members(f) for f in predicted], [_members(f) for f in actual]
    same_order = before == after
    exact = same_order and [_details(f) for f in predicted] == [_details(f) for f in actual]
    slots = [(n, unit) for n, members in enumerate(after) for unit in members]
    return {
        "sameFormations": float(Counter(before) == Counter(after)),
        "sameOrder": float(same_order),
        "exact": float(exact),
        "units": _found(_units(actual), _units(predicted)),
        "slots": sum(n < len(before) and unit in before[n] for n, unit in slots) / len(slots),
        "memories": _found(_memories(actual), _memories(predicted)),
    }


def _members(formation: FormationSpec) -> frozenset[str]:
    return frozenset(unit.unit_definition_id for unit in formation.units)


def _details(formation: FormationSpec) -> tuple[frozenset, list[str]]:
    # メモリーの順は発動の順に効く。
    placed = {(u.unit_definition_id, u.position.column, u.position.row) for u in formation.units}
    return frozenset(placed), formation.memory_definition_ids


def _units(formations: Sequence[FormationSpec]) -> list[str]:
    return list(dict.fromkeys(u.unit_definition_id for f in formations for u in f.units))


def _memories(formations: Sequence[FormationSpec]) -> list[str]:
    return list(dict.fromkeys(m for f in formations for m in f.memory_definition_ids))


def _found(actual: Sequence[str], predicted: Sequence[str]) -> float:
    """実際に使われたもののうち、予測にあった割合。何も使われなければ、外してはいない。"""
    return sum(one in predicted for one in actual) / len(actual) if actual else 1.0
