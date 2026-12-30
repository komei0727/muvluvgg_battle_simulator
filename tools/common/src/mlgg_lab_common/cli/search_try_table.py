"""`search try` の表の出力。比較の表は `compare`、見積もりの表は `search plan` と同じもの。"""

from __future__ import annotations

from collections.abc import Callable, Iterator, Mapping
from typing import Any

from rich.console import Console
from rich.text import Text

from ..interactive.labels import candidate_name
from ..interactive.try_candidates import TryOutcome
from .search_plan_table import SearchTableFormat, print_search_plan

_NOT_SENT = {
    "REJECTED": "使えない案があるため、1件も登録・送信していない"
    "（--skip-rejected を付けると、使えない案を除いて進む）",
    "SHORTAGE": "予算が足りないため、1件も登録・送信していない",
    "DRY_RUN": "予算に収まる。検証と見積もりだけで、何も保存していない",
}


def print_try(
    outcome: TryOutcome,
    form: SearchTableFormat,
    print_comparison: Callable[[Any], None],
    console: Console | None = None,
) -> None:
    """`print_comparison` は、形式ごとの比較の結果（`SearchProfile.compare`）を表にする。"""
    console = console or Console()
    payload = outcome.payload
    if payload["status"] in _NOT_SENT:
        print_search_plan(payload["plan"], form, console)
        console.print(Text(_NOT_SENT[payload["status"]]), soft_wrap=True)
        return
    if outcome.comparison is not None:
        print_comparison(outcome.comparison)
    for line in _lines(payload, outcome.exit_code, form):
        console.print(Text(line), soft_wrap=True)


def _lines(payload: Mapping[str, Any], exit_code: int, form: SearchTableFormat) -> Iterator[str]:
    execution, budget = payload["execution"], payload["budget"]
    if payload["status"] == "STOPPED":
        yield f"途中で止まった（{execution['stopReason']}）: {execution.get('detail') or '中断'}"
        if exit_code != 1:  # 1 は開いたラウンドが無く、再開するものが無い。
            yield "search resume で終えてから、同じコマンドをもう一度実行すると続きから進む"
    for row in payload["rejected"]:
        yield f"除いた案（{row['name']}）: {'; '.join(row['problems'])}"
    for row in execution.get("untilSeparated", {}).get("stopped", []):
        name = candidate_name(row["candidateId"], {row["candidateId"]: row["labels"]})
        yield (
            f"途中で落とした案（{name}）: {row['runs']}{form.trial}で起点を下回った"
            f"（{row['skippedRuns']:,}{form.sent}を省いた）"
        )
    yield (
        f"送った{form.sent}: {payload['sentRuns']:,}"
        f"（ラウンド {payload['roundId']} の合計。再送を含む）"
    )
    yield (
        f"残りの予算: {budget['remaining']:,}"
        f"（うち確認試行の確保 {budget['reservedForConfirmation']:,}）"
    )
