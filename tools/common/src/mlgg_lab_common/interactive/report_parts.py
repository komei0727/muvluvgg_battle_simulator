"""`search report` の節のうち、形式に依らない部分。探索DBの記録だけから作る。"""

from __future__ import annotations

from collections import Counter, defaultdict
from collections.abc import Iterable, Mapping, Sequence
from typing import Any

from ..experiments.search_store import SqliteSearchStore
from ..models import Gear, Position
from ..search.candidate import (
    Candidate,
    CandidateUnit,
    CombinedCandidate,
    SearchCandidate,
    effective_gears,
)
from ..search.problem import SearchProblem
from .changes import changes_from
from .formation_diff import difference_lines, formation_changes
from .labels import candidate_name
from .profile import Phase
from .rounds import phase_seed, saved_candidates
from .trials import trial_results

ROW_LABELS = {"FRONT": "前", "REAR": "後"}
PHASES: tuple[tuple[Phase, str], ...] = (("screening", "一次"), ("confirmation", "確認"))
Labels = Mapping[str, Sequence[str]]


def markdown_cell(value: str) -> str:
    # GitHub の表では `|` が列の区切りになる。ラベルに含まれても列がずれないようにする。
    return value.replace("\\", "\\\\").replace("|", "\\|")


def markdown_table(
    header: Sequence[str], rows: Iterable[Sequence[str]], numeric: Sequence[int] = ()
) -> str:
    """GitHub 形式の表。`numeric` は右に寄せる列の番号。"""
    rules = ["---:" if index in numeric else "---" for index in range(len(header))]
    lines = [f"| {' | '.join(header)} |", f"|{'|'.join(rules)}|"]
    lines.extend(f"| {' | '.join(map(markdown_cell, row))} |" for row in rows)
    return "\n".join(lines)


def nested_list(title: str, items: Sequence[str]) -> str:
    return "\n".join([f"- {title}:", *(f"  - {item}" for item in items)])


def progress_part(
    store: SqliteSearchStore, status: Mapping[str, Any], labels: Labels, *, sent: str = "試行"
) -> str:
    """結果がまだそろっていないこと。そろっていれば空。`sent` は送った数の単位。"""
    lines = [
        f"ラウンド {_round_name(row)} が開いている（完了 {row['completedRuns']}/"
        f"{row['plannedRuns']} {sent}）。`search status` で止まった理由を確かめ、"
        "`search resume` で続きを送る"
        for row in status["rounds"]
        if row["status"] == "OPEN"
    ]
    seeds = {row["roundNumber"]: row["seed"] for row in status["rounds"]}
    missing = {
        (seeds[request.round_number], request.candidate_id, request.matchup, index)
        for request in store.requests()
        for index in request.incomplete or ()
    }
    if missing:
        # 未完了のまま閉じたラウンドの試行は、後のラウンドで埋まっていることがある。
        missing -= {
            (trial.seed, trial.candidate_id, trial.matchup, trial.result.run_index)
            for trial in trial_results(store)
        }
    if missing:
        counts = Counter(cid for _, cid, _, _ in missing)
        listed = "、".join(
            f"{candidate_name(cid, labels)} {count}" for cid, count in sorted(counts.items())
        )
        lines.append(
            "未完了のまま閉じたラウンドの試行が、"
            f"まだ {len(missing)}{sent}埋まっていない（{listed}）"
        )
    if not lines:
        return ""
    return "\n".join(
        ["**途中の結果**（試行がそろっていない）", "", *(f"- {line}" for line in lines)]
    )


def start_text(problem: SearchProblem, cid: str, labels: Labels) -> str:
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


def appearances_text(problem: SearchProblem) -> str:
    limits = problem.appearances
    if limits is None:
        return "制限なし"
    default = "制限なし" if limits.default is None else f"{limits.default}つまで"
    units = "、".join(f"{uid} は {count}つまで" for uid, count in limits.units.items())
    return default + (f"（{units}）" if units else "")


def gear_policy_text(problem: SearchProblem) -> str:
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


def place_text(position: Position) -> str:
    return f"{ROW_LABELS[position.row]}{position.column}"


def candidates_part(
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
    text = markdown_table(header, rows)
    rest = len(others) - free
    if rest > 0:
        text += (
            f"\n\n- ほかに登録済みの候補が {rest:,}件ある"
            "（`search candidates` で一覧、`--top` で表に出す数を変えられる）"
        )
    return text


def formations_part(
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
                f"{uid}（{place_text(unit.position)}"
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
    return markdown_table(["案", "編成", "ユニット", "メモリー"], rows, numeric=(1,))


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
        f"{member.unit_id} の配置: "
        f"{place_text(start.units[member.index].position)} → {place_text(after)}"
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


def _round_name(row: Mapping[str, Any]) -> str:
    return row["roundId"] or row["evaluationId"]


def rounds_part(
    store: SqliteSearchStore,
    problem: SearchProblem,
    status: Mapping[str, Any],
    *,
    sent: str = "試行",
) -> str:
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
    header = ["ラウンド", "段階", "候補数", f"{sent}数", "状態"]
    table = markdown_table(header, rows, numeric=(2, 3))
    return "\n".join([table, "", *lines]).rstrip()


def budget_part(budget: Mapping[str, int], *, sent: str = "試行") -> str:
    return (
        f"- 送った{sent} {budget['submitted']:,} / {budget['total']:,}（再送を含む）、"
        f"残り {budget['remaining']:,}（うち確認試行に確保 {budget['reservedForConfirmation']:,}、"
        f"一次試行に使える {budget['availableForScreening']:,}）"
    )


def overrides_text(problem: SearchProblem) -> str:
    overrides = problem.method.settings.get("trainingOverrides", {})
    if not overrides:
        return "- 育成の上書き: なし"
    return nested_list(
        "育成の上書き",
        [f"{unit_id}: {_training(written)}" for unit_id, written in overrides.items()],
    )
