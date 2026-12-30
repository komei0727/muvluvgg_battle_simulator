"""`search report`: 探索DBから `notes.md` の結果の節（GitHub 形式の markdown）を作る。

数値はすべて探索DBと `compare` と同じ集計から取る。同じ内容の探索からは同じ文字列になるよう、
作成時刻や実行中かどうかは書かない。
"""

from __future__ import annotations

from collections import Counter, defaultdict
from collections.abc import Iterable, Mapping, Sequence
from typing import Any

from mlgg_lab_common.experiments.search_store import SqliteSearchStore
from mlgg_lab_common.interactive.changes import changes_from
from mlgg_lab_common.interactive.formation_diff import difference_lines, formation_changes
from mlgg_lab_common.interactive.labels import labels_by_candidate
from mlgg_lab_common.interactive.profile import Phase
from mlgg_lab_common.interactive.rounds import phase_seed, saved_candidates
from mlgg_lab_common.interactive.trials import trial_results
from mlgg_lab_common.models import Gear, Position
from mlgg_lab_common.search.candidate import (
    Candidate,
    CandidateUnit,
    CombinedCandidate,
    SearchCandidate,
    effective_gears,
)
from mlgg_lab_common.search.constraints import composition_results
from mlgg_lab_common.search.problem import SearchProblem

from .compare_table import (
    candidate_name,
    compare_rows,
    empty_candidate_count,
    format_man,
    markdown_cell,
    render_markdown,
)
from .search_comparison import Comparison, compare_phase, search_warnings
from .search_constraint_models import saved_stat_constraints
from .search_constraints import unjudged_results
from .search_formation_table import render_formation_markdown
from .search_show_table import ROW_LABELS
from .search_target_rate_table import rate_text

PHASES: tuple[tuple[Phase, str], ...] = (("screening", "一次"), ("confirmation", "確認"))
Labels = Mapping[str, Sequence[str]]


def render_section(
    store: SqliteSearchStore, status: Mapping[str, Any], baseline_id: str, top: int
) -> str:
    """`status` は `search status` の中身。比較の表は `top` 件までにする。"""
    problem = store.load_problem()
    labels = labels_by_candidate(store)
    comparisons = {
        phase: compare_phase(store, baseline_id, (), phase)
        for phase, _ in PHASES
        if phase == "screening" or "trials" in problem.method.settings
    }
    confirmed = {
        row["candidateId"]
        for row in _comparisons(comparisons.get("confirmation"))
        if row["candidateRuns"]
    }
    shown: dict[str, None] = {}
    tables = []
    for phase, name in PHASES:
        if phase in comparisons:
            text, candidate_ids = _comparison(comparisons[phase], top, confirmed)
            tables.append((f"{name}試行", text))
            shown.update(dict.fromkeys(candidate_ids))

    parts = [_progress(store, status, labels)]
    for heading, body in (
        ("設定", _settings(store, problem, labels, comparisons["screening"].result)),
        ("候補", _candidates(store, problem, labels, [baseline_id, *shown], top)),
        ("出撃順の編成", _formations(store, problem, labels, [baseline_id, *confirmed])),
        ("ラウンド", _rounds(store, problem, status)),
        *tables,
        ("付与先一致率", _target_rates(comparisons)),
        ("予算", _budget(status["budget"])),
    ):
        if body:
            parts.append(f"### {heading}\n\n{body}")
    return "\n\n".join(filter(None, parts)) + "\n"


def _table(
    header: Sequence[str], rows: Iterable[Sequence[str]], numeric: Sequence[int] = ()
) -> str:
    """GitHub 形式の表。`numeric` は右に寄せる列の番号。"""
    rules = ["---:" if index in numeric else "---" for index in range(len(header))]
    lines = [f"| {' | '.join(header)} |", f"|{'|'.join(rules)}|"]
    lines.extend(f"| {' | '.join(map(markdown_cell, row))} |" for row in rows)
    return "\n".join(lines)


def _nested(title: str, items: Sequence[str]) -> str:
    return "\n".join([f"- {title}:", *(f"  - {item}" for item in items)])


# -- 途中の状態 ------------------------------------------------------------------


def _progress(store: SqliteSearchStore, status: Mapping[str, Any], labels: Labels) -> str:
    """結果がまだそろっていないこと。そろっていれば空。"""
    lines = [
        f"ラウンド {_round_name(row)} が開いている（完了 {row['completedRuns']}/"
        f"{row['plannedRuns']} 試行）。`search status` で止まった理由を確かめ、"
        "`search resume` で続きを送る"
        for row in status["rounds"]
        if row["status"] == "OPEN"
    ]
    seeds = {row["roundNumber"]: row["seed"] for row in status["rounds"]}
    missing = {
        (seeds[request.round_number], request.candidate_id, index)
        for request in store.requests()
        for index in request.incomplete or ()
    }
    if missing:
        # 未完了のまま閉じたラウンドの試行は、後のラウンドで埋まっていることがある。
        missing -= {
            (trial.seed, trial.candidate_id, trial.result.run_index)
            for trial in trial_results(store)
        }
    if missing:
        counts = Counter(cid for _, cid, _ in missing)
        listed = "、".join(
            f"{candidate_name(cid, labels)} {count}" for cid, count in sorted(counts.items())
        )
        lines.append(
            f"未完了のまま閉じたラウンドの試行が、まだ {len(missing)}試行埋まっていない（{listed}）"
        )
    if not lines:
        return ""
    return "\n".join(
        ["**途中の結果**（試行がそろっていない）", "", *(f"- {line}" for line in lines)]
    )


# -- 設定 ------------------------------------------------------------------------


def _settings(
    store: SqliteSearchStore, problem: SearchProblem, labels: Labels, result: Mapping[str, Any]
) -> str:
    settings = problem.method.settings
    starts = dict.fromkeys(start.candidate_id for start in problem.starts)
    lines = [
        f"- 相手: {_enemy(problem)}",
        "- 起点: " + "、".join(_start(problem, cid, labels) for cid in starts),
        f"- 比べる基準: {candidate_name(result['baselineId'], labels)}",
        f"- 指標: {_metric_name(result['rankedBy'], result['bestOf'])}",
    ]
    if problem.is_combined:
        lines.append(f"- 登場できる編成の数: {_appearances(problem)}")
    else:
        constraints = _constraints(problem)
        lines.append(_nested("制約", constraints) if constraints else "- 制約: なし")
    lines.append(f"- ギア: {_gear_policy(problem)}")
    overrides = settings.get("trainingOverrides", {})
    lines.append(
        _nested(
            "育成の上書き",
            [f"{unit_id}: {_training(written)}" for unit_id, written in overrides.items()],
        )
        if overrides
        else "- 育成の上書き: なし"
    )
    if warnings := search_warnings(store):
        lines.append(_nested("注意", warnings))
    return "\n".join(lines)


def _enemy(problem: SearchProblem) -> str:
    if problem.is_combined:
        units = "、".join(
            f"{unit['unitDefinitionId']} {_place(Position.model_validate(unit['position']))}"
            for unit in problem.fixed["encounterUnits"]
        )
        return f"`{problem.fixed['encounterId']}`（{units}）"
    enemy = problem.fixed["enemy"]
    return f"`{enemy['unitDefinitionId']}`（{_place(Position.model_validate(enemy['position']))}）"


def _start(problem: SearchProblem, cid: str, labels: Labels) -> str:
    text = f"{candidate_name(cid, labels)}（`{cid}`）"
    if not problem.is_combined:
        return text
    # 同じ並びの起点を別の id で書いたときは、最初の id の編成を挙げる。
    formations = next(
        start["formations"]
        for start, candidate in zip(problem.method.settings["starts"], problem.starts, strict=True)
        if candidate.candidate_id == cid
    )
    return f"{text} {' → '.join(formations)}"


def _appearances(problem: SearchProblem) -> str:
    limits = problem.appearances
    if limits is None:
        return "制限なし"
    default = "制限なし" if limits.default is None else f"{limits.default}つまで"
    units = "、".join(f"{uid} は {count}つまで" for uid, count in limits.units.items())
    return default + (f"（{units}）" if units else "")


def _metric_name(ranked_by: str, best_of: int) -> str:
    return "1戦平均" if ranked_by == "meanScore" else f"{best_of}戦ベスト期待値"


def _constraints(problem: SearchProblem) -> list[str]:
    # 条件の文だけを使う。どの候補で判定しても同じなので、起点を渡す。
    results = [
        *unjudged_results(saved_stat_constraints(problem), ""),
        *composition_results(problem, problem.starts[0]),
    ]
    return [
        f"`{result.constraint_id}`{'' if result.required else '（任意）'}: {result.expected}"
        for result in results
    ]


def _gear_policy(problem: SearchProblem) -> str:
    gear = problem.gear
    if gear.mode == "FIXED":
        parts = ["固定（起点から変えない）"]
    else:
        parts = [
            "調整あり",
            "変えてよいユニットは "
            + (
                "・".join(gear.adjustable_unit_ids) or "なし"
                if gear.adjustable_unit_ids is not None
                else "全員"
            ),
        ]
        allowed = [
            f"{name} {'・'.join(values)}"
            for name, values in (
                ("能力", gear.allowed_stats),
                ("段階", gear.allowed_tiers),
                ("等級", gear.allowed_grades),
            )
            if values is not None
        ]
        if allowed:
            scope = "変えたギア" if gear.applies_to == "CHANGED" else "送るギアすべて"
            parts.append(f"使えるのは {'、'.join(allowed)}（{scope}に当てる）")
        parts.append(f"1人 {gear.max_gears_per_unit}個まで")
    parts.extend(
        " ".join(filter(None, ("編成全体で", limit.stat, limit.tier, limit.grade)))
        + f" は {limit.max_count}個まで"
        for limit in gear.resource_limits
    )
    return "、".join(parts)


def _training(written: Mapping[str, Any]) -> str:
    parts = []
    if "level" in written:
        parts.append(f"レベル {written['level']}")
    if "rank" in written:
        parts.append(f"ランク {written['rank']}")
    if "gears" in written:
        gears = [_gear(Gear.model_validate(gear)) for gear in written["gears"]]
        parts.append(f"ギア {'・'.join(gears) or 'なし'}")
    if "module" in written:
        values = [
            f"{stat} " + " ".join(f"{kind} {value}" for kind, value in bonus.items())
            for stat, bonus in written["module"].items()
        ]
        parts.append(f"モジュール {'・'.join(values)}")
    return "、".join(parts)


def _gear(gear: Gear) -> str:
    return f"{gear.stat} {gear.tier} {gear.grade}"


def _place(position: Position) -> str:
    return f"{ROW_LABELS[position.row]}{position.column}"


# -- 候補 ------------------------------------------------------------------------


def _candidates(
    store: SqliteSearchStore,
    problem: SearchProblem,
    labels: Labels,
    shown: Sequence[str],
    top: int,
) -> str:
    """比較の表に出した候補は必ず載せ、`top` 件に満たなければ残りの候補で埋める。"""
    registered = saved_candidates(store)
    starts = {start.candidate_id: start for start in problem.starts}
    roots = _roots(store, starts)
    listed = list(dict.fromkeys([*starts, *shown]))
    free = max(0, top - sum(cid not in starts for cid in listed))
    others = [cid for cid in registered if cid not in listed]
    listed.extend(others[:free])
    several = len(starts) > 1
    rows = []
    for cid in listed:
        root = roots[cid]
        change = (
            "起点そのもの"
            if cid in starts
            else "<br>".join(_changes(problem, starts[root], registered[cid]))
        )
        origin = [candidate_name(root, labels)] if several else []
        rows.append([candidate_name(cid, labels), f"`{cid}`", *origin, change])
    header = ["案", "候補ID", *(["起点"] if several else []), "起点からの変更"]
    text = _table(header, rows)
    rest = len(others) - free
    if rest > 0:
        text += (
            f"\n\n- ほかに登録済みの候補が {rest:,}件ある"
            "（`search candidates` で一覧、`--top` で表に出す数を変えられる）"
        )
    return text


def _formations(
    store: SqliteSearchStore, problem: SearchProblem, labels: Labels, shown: Iterable[str]
) -> str:
    """起点・基準・確認試行をした候補の、出撃順に並べた編成。戦術演習では空。"""
    if not problem.is_combined:
        return ""
    registered = saved_candidates(store)
    listed = dict.fromkeys(start.candidate_id for start in problem.starts)
    # `shown` は順の決まらない集合から作られるので、登録順にそろえる。
    wanted = set(shown)
    listed |= dict.fromkeys(cid for cid in registered if cid in wanted)
    rows = []
    for cid in listed:
        candidate = registered[cid]
        assert isinstance(candidate, CombinedCandidate)
        seen: Counter = Counter()
        for number, formation in enumerate(candidate.formations, start=1):
            seen.update(formation.unit_ids())
            units = [
                f"{uid}（{_place(unit.position)}"
                + (f"・{seen[uid]}回目" if seen[uid] > 1 else "")
                + "）"
                for unit in formation.units
                for uid in [unit.unit_definition_id]
            ]
            rows.append(
                [
                    candidate_name(cid, labels),
                    str(number),
                    "、".join(units),
                    "、".join(formation.memory_definition_ids) or "なし",
                ]
            )
    return _table(["案", "編成", "ユニット", "メモリー"], rows, numeric=(1,))


def _roots(store: SqliteSearchStore, starts: Mapping[str, SearchCandidate]) -> dict[str, str]:
    """候補ごとの、変更の元をたどって着く起点。"""
    roots = {cid: cid for cid in starts}
    for proposal in store.proposals():
        if proposal.accepted and proposal.candidate_id not in roots:
            # 親は子より先に登録されている。
            [parent] = proposal.origin.parents
            roots[proposal.candidate_id] = roots[parent]
    return roots


def _changes(
    problem: SearchProblem, start: SearchCandidate, candidate: SearchCandidate
) -> list[str]:
    if not isinstance(start, Candidate) or not isinstance(candidate, Candidate):
        return difference_lines(formation_changes(problem, start, candidate), str, str)
    changes = changes_from(problem, start, "", candidate)
    lines = [
        f"メモリー{index + 1}枠: {start.memory_definition_ids[index]} → {after}"
        for index, after in changes.memories.items()
    ]
    lines.extend(
        f"ユニット{slot + 1}枠: {start.units[slot].unit_definition_id} → {member.unit_id}"
        for slot, member in changes.slots.items()
        if member.joined
    )
    if changes.order:
        lines.append(f"並び: {' → '.join(candidate.unit_ids())}")
    lines.extend(
        f"{member.unit_id} の配置: {_place(start.units[member.index].position)} → {_place(after)}"
        for member, after in changes.positions.items()
    )
    for member, gears in changes.gears.items():
        if member not in changes.regeared:
            continue
        # 入れたユニットは、手持ちの記録のギアからの変更として書く。
        worn = None if member.joined else start.units[member.index].gears
        before, after = (
            Counter(
                map(
                    _gear,
                    effective_gears(
                        problem,
                        CandidateUnit(
                            unitDefinitionId=member.unit_id,
                            position=start.units[member.index].position,
                            gears=items,
                        ),
                    ),
                )
            )
            for items in (worn, gears)
        )
        moved = [f"−{gear}" for gear in (before - after).elements()]
        moved += [f"+{gear}" for gear in (after - before).elements()]
        lines.append(f"{member.unit_id}: {'、'.join(moved)}")
    return lines or ["なし（ギアの書き方だけが違う）"]


# -- ラウンド・予算 ----------------------------------------------------------------


def _round_name(row: Mapping[str, Any]) -> str:
    return row["roundId"] or row["evaluationId"]


def _rounds(store: SqliteSearchStore, problem: SearchProblem, status: Mapping[str, Any]) -> str:
    if not status["rounds"]:
        return "ラウンドはまだ無い。"
    phases = {
        phase_seed(problem, phase): name
        for phase, name in PHASES
        if phase == "screening" or "trials" in problem.method.settings
    }
    rows = []
    environments: dict[tuple[str, str], list[str]] = defaultdict(list)
    for row in status["rounds"]:
        done, planned = row["completedRuns"], row["plannedRuns"]
        if row["status"] == "OPEN":
            state = "開いている"
        else:
            state = "完了" if done == planned else "未完了のまま閉じた"
        rows.append(
            [
                _round_name(row),
                phases.get(row["seed"], "—"),
                str(len({request["candidateId"] for request in row["requests"]})),
                str(done) if state == "完了" else f"{done}/{planned}",
                state,
            ]
        )
        with store.open_evaluation(row["evaluationId"]) as repo:
            environment = repo.environment()
        if environment is not None:
            key = (environment.engine_revision, environment.catalog_revision)
            environments[key].append(_round_name(row))
    lines = [
        f"- 評価した環境: engineRevision `{engine}`、catalogRevision `{catalog}`"
        + (f"（{'、'.join(rounds)}）" if len(environments) > 1 else "")
        for (engine, catalog), rounds in environments.items()
    ]
    table = _table(["ラウンド", "段階", "候補数", "試行数", "状態"], rows, numeric=(2, 3))
    return "\n".join([table, "", *lines]).rstrip()


def _budget(budget: Mapping[str, int]) -> str:
    return (
        f"- 送った試行 {budget['submitted']:,} / {budget['total']:,}（再送を含む）、"
        f"残り {budget['remaining']:,}（うち確認試行に確保 {budget['reservedForConfirmation']:,}、"
        f"一次試行に使える {budget['availableForScreening']:,}）"
    )


# -- 比較 ------------------------------------------------------------------------


def _comparisons(comparison: Comparison | None) -> Sequence[Mapping[str, Any]]:
    return () if comparison is None else comparison.result["comparisons"]


def _comparison(comparison: Comparison, top: int, confirmed: set[str]) -> tuple[str, list[str]]:
    """`compare --format markdown` と同じ表と、そこに出した候補。"""
    result = comparison.result
    evaluated = [row for row in result["comparisons"] if row["candidateRuns"]]
    if not evaluated and not result["baselineRuns"]:
        return "この段階の試行はまだ無い。", []
    # 確認した候補は、この段階の試行や、基準と対応する試行が無くても省かない。
    unpaired = [
        row
        for row in result["comparisons"]
        if not row["pairedRuns"] and row["candidateId"] in confirmed
    ]
    unpaired_note = "、".join(
        candidate_name(row["candidateId"], comparison.labels)
        + (f"（{row['candidateRuns']}試行）" if row["candidateRuns"] else "（この段階の試行なし）")
        for row in unpaired
    )
    if not result["baselineRuns"]:
        name = candidate_name(result["baselineId"], comparison.labels)
        text = (
            f"基準 {name} の試行が無いので比べられない"
            f"（この段階の試行がある候補 {len(evaluated)}件）。"
        )
        if unpaired:
            text += f"\n\n- 確認試行をした候補: {unpaired_note}"
        return text, [row["candidateId"] for row in unpaired]
    paired = [row for row in result["comparisons"] if row["pairedRuns"]]
    rows = compare_rows(
        result | {"comparisons": paired + unpaired}, comparison.baseline_summary, comparison.labels
    )
    # `comparisons` は目的の値の差の順。表は期待値の順で、対応する試行が候補ごとに違うと
    # 差の順と一致しないので、残す候補は表の並びからは選ばない。
    kept = {row["candidateId"] for row in paired[:top]} | confirmed
    omitted = [row for row in rows if not row["baseline"] and row["candidateId"] not in kept]
    rows = [row for row in rows if row["baseline"] or row["candidateId"] in kept]
    # 探索全体の注意は「設定」に1度だけ書く。
    text = render_markdown(
        rows,
        result,
        warnings=comparison.phase_warnings,
        omitted=empty_candidate_count(result) - len(unpaired),
    )
    if comparison.combined:
        formations = render_formation_markdown(rows, result, comparison.baseline_summary)
        text += f"\n\n{formations}" if formations else ""
    if unpaired:
        text += f"\n- 基準と対応する試行が無く、比べられない: {unpaired_note}"
    if omitted:
        text += "\n" + _omission(omitted, result)
    return text, [row["candidateId"] for row in rows]


def _delta(row: Mapping[str, Any], ranked_by: str) -> float | None:
    return row["meanDelta"] if ranked_by == "meanScore" else row["delta"]


def _omission(omitted: Sequence[Mapping[str, Any]], result: Mapping[str, Any]) -> str:
    ranked_by = result["rankedBy"]
    text = f"- 差の上位に入らない候補 {len(omitted):,}件は省いた（`--top` で数を変えられる）"
    measured = [row for row in omitted if _delta(row, ranked_by) is not None]
    if not measured:
        return text
    best = max(measured, key=lambda row: _delta(row, ranked_by) or 0)
    return (
        f"{text}。省いた中で最も良い差は {best['name']} の {format_man(_delta(best, ranked_by))}"
        f"（{_metric_name(ranked_by, result['bestOf'])}、{best['pairedRuns']}試行）"
    )


def _target_rates(comparisons: Mapping[Phase, Comparison]) -> str:
    """集計済みの候補ごとの、狙った相手の割合と、実際に選ばれた相手。無ければ空。"""
    rows = [
        [
            name,
            candidate_name(cid, comparisons[phase].labels),
            rate["id"],
            "・".join(rate["to"]),
            rate_text(rate, entry["runs"]),
            "、".join(f"{t['unitDefinitionId']} {t['count']}" for t in rate["targets"]) or "—",
        ]
        for phase, name in PHASES
        if phase in comparisons
        for cid, entry in comparisons[phase].result.get("targetRates", {}).items()
        for rate in entry["rates"]
    ]
    if not rows:
        return ""
    return _table(["段階", "案", "制約", "狙う相手", "一致率", "相手ごとの回数"], rows)
