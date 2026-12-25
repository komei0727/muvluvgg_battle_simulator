"""複合戦術演習の記述統計。保存済みの観測値（`CombinedExerciseRun`）だけから計算する。

1試行は全編成の戦闘全体とする。編成別の成績（`stages`）を独立した試行として数えない——
比率の分母はいつも完了した試行の数である。

- 合計スコア（`totalScore`）の要約と、「5回のうちのベスト」の期待値。
- 編成ごとのスコア・生存ターン・ブレイク回数の要約と、終わり方の内訳（全滅の割合を含む）。
- 編成別スコアは負になり得る（R-CEX-06 #8）。0へ切り上げない。
- 生存ターンは、その編成が戦った編成内ターン数（`endTurn - startTurn + 1`、1〜5）。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from mlgg_lab_common.reporting import CsvColumn, FormatAnalyzer
from mlgg_lab_common.reporting.text import (
    describe_formation,
    format_frequency,
    format_numeric,
    format_ratios,
)
from mlgg_lab_common.statistics.summary import category_counts, frequency, numeric_summary

from .analysis import COMPLETION_REASONS
from .inputs.combined import MAX_FORMATIONS
from .statistics.daily_best import (
    DEFAULT_BEST_OF,
    effective_samples,
    expected_best,
    is_reliable,
)

DEFEATED = "DEFEATED"
END_REASONS = (DEFEATED, "TURN_LIMIT_REACHED")


def _survived_turns(stage: Mapping[str, Any]) -> int:
    return int(stage["endTurn"]) - int(stage["startTurn"]) + 1


def case_statistics(observations: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    scores = [int(o["totalScore"]) for o in observations]
    breaks = [int(o["breakCount"]) for o in observations]
    stages: dict[int, list[Mapping[str, Any]]] = {}
    for observation in observations:
        for stage in observation["stages"]:
            stages.setdefault(int(stage["formationNumber"]), []).append(stage)
    return {
        "totalScore": numeric_summary(scores).to_dict(),
        "expectedBest": _expected_best(scores),
        "breakCount": {
            "summary": numeric_summary(breaks).to_dict(),
            "distribution": frequency(breaks),
        },
        "formations": [
            {"formationNumber": number, **_formation_statistics(stages[number])}
            for number in sorted(stages)
        ],
    }


def _expected_best(scores: Sequence[int]) -> dict[str, Any]:
    count = len(scores)
    return {
        "bestOf": DEFAULT_BEST_OF,
        # 標本が挑戦回数に満たないと推定できない。標本の最大値で代用すると低めに偏る。
        "value": expected_best(scores, best_of=DEFAULT_BEST_OF)
        if count >= DEFAULT_BEST_OF
        else None,
        "effectiveSamples": effective_samples(count, best_of=DEFAULT_BEST_OF),
        "reliable": is_reliable(count, best_of=DEFAULT_BEST_OF),
    }


def _formation_statistics(stages: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    turns = [_survived_turns(stage) for stage in stages]
    return {
        "score": numeric_summary([int(s["score"]) for s in stages]).to_dict(),
        "survivedTurns": {
            "summary": numeric_summary(turns).to_dict(),
            "distribution": frequency(turns),
        },
        "breakCount": numeric_summary([int(s["breakCount"]) for s in stages]).to_dict(),
        "endReasons": category_counts([s["endReason"] for s in stages], END_REASONS),
    }


def describe_statistics(statistics: Mapping[str, Any]) -> list[str]:
    best = statistics["expectedBest"]
    value = "-（標本が足りない）" if best["value"] is None else f"{best['value']:.0f}"
    if best["value"] is not None and not best["reliable"]:
        value += "（試行数が少なく、値の信頼度は低い）"
    lines = [
        "合計スコア: " + format_numeric(statistics["totalScore"], digits=0),
        f"{best['bestOf']}回のうちのベストの期待値: {value}",
        "ブレイク回数: " + format_numeric(statistics["breakCount"]["summary"]),
        "ブレイク回数の分布: " + format_frequency(statistics["breakCount"]["distribution"]),
    ]
    for formation in statistics["formations"]:
        turns = formation["survivedTurns"]
        lines += [
            f"編成{formation['formationNumber']}:",
            "  スコア: " + format_numeric(formation["score"], digits=0),
            f"  生存ターン: 平均 {turns['summary']['mean']:.1f}（分布 "
            + format_frequency(turns["distribution"])
            + "）",
            "  終わり方（DEFEATED が全滅）: " + format_ratios(formation["endReasons"]),
            "  ブレイク回数: " + format_numeric(formation["breakCount"]),
        ]
    return lines


def describe_match(match: Mapping[str, Any]) -> str:
    allies = " → ".join(describe_formation(f) for f in match["allyFormations"])
    return f"味方 {allies} vs 固定編成 {match['encounterId']}"


def _stage_columns(number: int) -> tuple[CsvColumn, ...]:
    def column(name: str, read: Any, description: str) -> CsvColumn:
        def value(observation: Mapping[str, Any]) -> object:
            for stage in observation.get("stages") or []:
                if stage["formationNumber"] == number:
                    return read(stage)
            return None

        return CsvColumn(f"formation{number}_{name}", value, f"編成{number}の{description}")

    return (
        column("score", lambda s: s["score"], "スコア（負になり得る）"),
        column("break_count", lambda s: s["breakCount"], "出撃中のブレイク回数"),
        column("survived_turns", _survived_turns, "生存ターン（編成内のターン数）"),
        column(
            "end_reason",
            lambda s: s["endReason"],
            "終わり方（DEFEATED: 全滅、TURN_LIMIT_REACHED: 5ターン経過）",
        ),
    )


ANALYZER = FormatAnalyzer(
    format="COMBINED_EXERCISE",
    statistics_version=1,
    completion_reasons=COMPLETION_REASONS,
    case_statistics=case_statistics,
    describe_statistics=describe_statistics,
    describe_match=describe_match,
    csv_columns=(
        CsvColumn("total_score", lambda o: o.get("totalScore"), "全編成の合計スコア（totalScore）"),
        CsvColumn("break_count", lambda o: o.get("breakCount"), "ボスのブレイク回数（breakCount）"),
        *(column for number in range(1, MAX_FORMATIONS + 1) for column in _stage_columns(number)),
    ),
    definitions={
        "totalScore": "全編成の合計スコアの要約統計",
        "expectedBest": (
            "bestOf 回挑戦したうちの最高スコアの期待値（不偏推定）。標本が bestOf 件未満なら null。"
            "reliable は実効サンプル数 effectiveSamples が10以上か"
        ),
        "breakCount.summary": "ボスのブレイク回数の要約統計",
        "breakCount.distribution": "ボスのブレイク回数ごとの件数と比率（回数の昇順）",
        "formations": "編成ごとの成績（出撃順）。標本は完了した試行と同数",
        "formations.score": "編成別スコアの要約統計。ボスの回復が上回った試行では負になる",
        "formations.survivedTurns": "その編成が戦ったターン数（endTurn - startTurn + 1）",
        "formations.endReasons": "終わり方ごとの件数と比率。DEFEATED が全滅",
    },
)
