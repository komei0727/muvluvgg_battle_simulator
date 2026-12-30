"""戦闘中の付与先一致率: 試行を詳細再生し、能力値で対象を選ぶ指定が誰を選んだかを数える。

評価APIの結果には付与先が無いので、完了した試行を `inspect` と同じ再生で読み直す。詳細ログは
大きいので残さず、試行ごとの集計だけを候補ごとのファイルに残す。集計は指定で絞らずに全部を
数えるので、後から別の指定を見るときも同じ試行を再生し直さない。

相手はエンジンが記録した対象の確定（`TARGETS_SELECTED`）で数える。かばう・引き寄せで効果の
届き先が変わっても、選ばれた相手は変わらない。
"""

from __future__ import annotations

import json
import tempfile
from collections import Counter, defaultdict
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from mlgg_lab_common.experiments.search_store import SqliteSearchStore
from mlgg_lab_common.interactive.labels import labels_by_candidate
from mlgg_lab_common.interactive.profile import Phase
from mlgg_lab_common.interactive.replay import TraceReplayer
from mlgg_lab_common.interactive.rounds import phase_seed, saved_candidates
from mlgg_lab_common.interactive.trials import SavedTrial, trial_results
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.search.candidate import Candidate
from mlgg_lab_common.search.problem import SearchProblem

from .search_constraint_judge import ConstraintJudge
from .search_constraint_models import TargetingConstraint, saved_stat_constraints
from .search_constraints import Preview, matching_resolutions, owner_is_present
from .search_inspect import EXERCISE_REPLAY

TALLY_DIRECTORY = "target-rates"
# 集計の形を変えたら上げる。版の違うファイルは読まずに作り直す。
TALLY_FORMAT = 2
_SELECTOR_FIELDS = (
    "side",
    "unitDefinitionId",
    "skillDefinitionId",
    "memoryDefinitionId",
    "sequence",
    "triggeredEffectIndex",
    "targetBindingId",
)


# -- 1試行の集計 ----------------------------------------------------------------


def count_selections(response: Mapping[str, Any]) -> list[dict[str, Any]]:
    """詳細ログから、スキル・メモリーごとに、指定が選んだ相手の組と回数を数える。

    PS とメモリーは発動の回数（`activations`）も数える。発動したのに相手を選ばずに終わった回を
    「不明」として見分けるため。ただしメモリーは、相手が1人もいないと発動も対象の確定も記録せずに
    終わるので、その回は数えられない。AS・EX は、チャージのように使用と対象の確定が1対1でないので
    数えない。
    """
    units = {unit["battleUnitId"]: unit for unit in response["initialState"]["units"]}
    selections: dict[tuple, Counter] = defaultdict(Counter)
    activations: Counter = Counter()

    def unit_key(event: Mapping[str, Any]) -> tuple:
        user = units[event["sourceUnitId"]]
        skill = event["details"]["skillDefinitionId"]
        return user["side"], user["unitDefinitionId"], skill, None

    def memory_key(event: Mapping[str, Any]) -> tuple:
        details = event["details"]
        memory = details["memoryDefinitionId"]
        return event["sourceSide"], memory, memory, details["triggeredEffectIndex"]

    for event in response["events"]:
        kind, details = event["type"], event["details"]
        if kind == "PASSIVE_ACTIVATED":
            activations[unit_key(event)] += 1
        elif kind == "MEMORY_TRIGGERED":
            activations[memory_key(event)] += 1
        elif kind == "TARGETS_SELECTED":
            key = memory_key(event) if "memoryDefinitionId" in details else unit_key(event)
            for binding in details["bindings"]:
                targets = {
                    units[uid]["unitDefinitionId"] for uid in binding["selectedTargetUnitIds"]
                }
                selections[key][binding["targetBindingId"], tuple(sorted(targets))] += 1
    return [
        {
            "side": side,
            "owner": owner,
            "source": source,
            "triggeredEffectIndex": index,
            "activations": activations.get(key),
            "selections": [
                {"binding": binding, "targets": list(targets), "count": count}
                for (binding, targets), count in sorted(selections[key].items())
            ],
        }
        for key in sorted(selections.keys() | activations.keys(), key=str)
        for side, owner, source, index in [key]
    ]


# -- 保存 ----------------------------------------------------------------------


class _Tally:
    """1候補の集計ファイル。`board` は指定を引くための、プレビューの必要な部分だけの写し。"""

    def __init__(self, path: Path, board: Preview, trials: dict[str, dict[str, Any]]) -> None:
        self._path = path
        self.board = board
        self._trials = trials

    @classmethod
    def load(cls, store: SqliteSearchStore, candidate_id: str) -> _Tally | None:
        path = store.directory / TALLY_DIRECTORY / f"{candidate_id}.json"
        try:
            saved = json.loads(path.read_text(encoding="utf-8"))
            if saved["formatVersion"] != TALLY_FORMAT:
                return None
            return cls(path, saved["board"], saved["trials"])
        except FileNotFoundError:
            return None
        except (ValueError, KeyError, TypeError) as error:
            raise ConfigError(
                f"{path}: 付与先の集計を読めない。消せば次の集計で作り直す: {error}"
            ) from error

    @classmethod
    def create(cls, store: SqliteSearchStore, candidate_id: str, preview: Preview) -> _Tally:
        board = {
            "units": [
                {"side": unit["side"], "unitDefinitionId": unit["unitDefinitionId"]}
                for unit in preview["units"]
            ],
            "targetResolutions": [
                {field: entry[field] for field in _SELECTOR_FIELDS if field in entry}
                for entry in preview["targetResolutions"]
            ],
        }
        return cls(store.directory / TALLY_DIRECTORY / f"{candidate_id}.json", board, {})

    def trials(self, seed: str) -> dict[int, dict[str, Any]]:
        return {int(index): saved for index, saved in self._trials.get(seed, {}).items()}

    def add(self, trial: SavedTrial, saved_trial: dict[str, Any]) -> None:
        """1試行ずつ保存する。途中で止まっても、再生し終えた試行の集計を失わない。"""
        self._trials.setdefault(trial.seed, {})[str(trial.result.run_index)] = saved_trial
        self._path.parent.mkdir(exist_ok=True)
        saved = {"formatVersion": TALLY_FORMAT, "board": self.board, "trials": self._trials}
        with tempfile.NamedTemporaryFile(
            dir=self._path.parent, delete=False, mode="w", encoding="utf-8"
        ) as out:
            temporary = Path(out.name)
            try:
                json.dump(saved, out, ensure_ascii=False)
                out.close()
                temporary.replace(self._path)
            finally:
                temporary.unlink(missing_ok=True)


# -- 数える指定 -----------------------------------------------------------------


@dataclass(frozen=True)
class _Watch:
    """1候補で数える1つの指定。`constraint` は `--binding` で足した指定では `None`。"""

    source: str
    side: str
    owner: str
    binding: str | None
    constraint: TargetingConstraint | None = None
    # メモリーの、指定が属する効果の番号。
    effect_indexes: frozenset[int | None] = frozenset({None})
    # 持ち主が編成にいるか。
    present: bool = True

    @property
    def records_no_target(self) -> bool:
        """相手が1人もいなかった回がログに残るか。メモリーは何も記録せずに終わる。"""
        return self.source != self.owner


def _constraint_watch(aim: TargetingConstraint, board: Preview, candidate: Candidate) -> _Watch:
    source = aim.owner if aim.skill is None else aim.skill
    if not owner_is_present(aim, board, candidate.memory_definition_ids):
        return _Watch(source, aim.side, aim.owner, aim.binding, aim, present=False)
    entries = matching_resolutions(aim, board)
    return _Watch(
        source,
        aim.side,
        aim.owner,
        entries[0]["targetBindingId"],
        aim,
        frozenset(entry.get("triggeredEffectIndex") for entry in entries),
    )


def _requested_watches(
    requests: Sequence[str], boards: Mapping[str, Preview]
) -> dict[str, list[_Watch]]:
    """`--binding` の `<スキルIDかメモリーID>[:<指定>]` を候補ごとの指定にする。

    一部の候補の編成にだけある指定は、ほかの候補では対象外。どの候補にも無ければ書き間違いとして止める。
    """
    found: dict[tuple[str, str, str, str], dict[str, set[int | None]]] = {}
    for request in requests:
        source, _, binding = request.partition(":")
        entries = [
            (cid, entry)
            for cid, board in boards.items()
            for entry in board["targetResolutions"]
            if source in (entry.get("skillDefinitionId"), entry.get("memoryDefinitionId"))
        ]
        if not entries:
            known = {
                entry.get("skillDefinitionId") or entry["memoryDefinitionId"]
                for board in boards.values()
                for entry in board["targetResolutions"]
            }
            raise ConfigError(
                f"--binding {request}: {source} に能力値で対象を選ぶ指定が無い"
                f"（指定した候補にあるもの: {', '.join(sorted(known))}）"
            )
        matched = [row for row in entries if not binding or row[1]["targetBindingId"] == binding]
        if not matched:
            names = dict.fromkeys(entry["targetBindingId"] for _, entry in entries)
            raise ConfigError(
                f"--binding {request}: {source} に指定 {binding} が無い"
                f"（あるもの: {', '.join(names)}）"
            )
        for cid, entry in matched:
            owner = entry.get("unitDefinitionId") or entry["memoryDefinitionId"]
            key = (source, entry["side"], owner, entry["targetBindingId"])
            indexes = found.setdefault(key, {}).setdefault(cid, set())
            indexes.add(entry.get("triggeredEffectIndex"))
    return {
        cid: [
            _Watch(*key, effect_indexes=frozenset(owners[cid]))
            if cid in owners
            else _Watch(*key, present=False)
            for key, owners in found.items()
        ]
        for cid in boards
    }


def _rate(watch: _Watch, trials: Iterable[Mapping[str, Any]]) -> dict[str, Any]:
    """指定が選んだ回数を分母、`to` の誰かが選ばれた回数を分子にした割合と、相手ごとの回数。

    選べる相手がいなかった回（`noTarget`）と、発動したのに相手を選ばなかった回（`unknown`）は
    分母に入れない。`noTargetRecorded` が偽の指定では、`noTarget` は分かっている分だけの数。
    """
    aim = watch.constraint
    accepted = None if aim is None else set(aim.to)
    total = hits = no_target = activations = 0
    targets: Counter = Counter()
    for trial in trials:
        for row in trial["selections"]:
            if (row["side"], row["owner"], row["source"]) != (
                watch.side,
                watch.owner,
                watch.source,
            ) or row["triggeredEffectIndex"] not in watch.effect_indexes:
                continue
            activations += row["activations"] or 0
            for selection in row["selections"]:
                if selection["binding"] != watch.binding:
                    continue
                count, chosen = selection["count"], selection["targets"]
                if not chosen:
                    no_target += count
                    continue
                total += count
                hits += count if accepted is not None and accepted.intersection(chosen) else 0
                targets.update(dict.fromkeys(chosen, count))
    unknown = max(0, activations - total - no_target)
    if not watch.present:
        status = "NOT_APPLICABLE"
    elif total:
        status = "COUNTED"
    elif unknown or no_target:
        status = "UNDETERMINED"
    else:
        status = "NOT_ACTIVATED" if watch.records_no_target else "NOT_RECORDED"
    return {
        "id": None if aim is None else aim.id,
        "owner": watch.owner,
        "side": watch.side,
        "source": watch.source,
        "binding": watch.binding,
        "to": None if aim is None else aim.to,
        "required": None if aim is None else aim.required,
        "status": status,
        "hits": None if aim is None else hits,
        "total": total,
        "rate": hits / total if aim is not None and total else None,
        "unknown": unknown,
        "noTarget": no_target,
        "noTargetRecorded": watch.records_no_target,
        "targets": [
            {"unitDefinitionId": uid, "count": count}
            for uid, count in sorted(targets.items(), key=lambda item: (-item[1], item[0]))
        ],
    }


def _environment_changes(trials: Mapping[int, Mapping[str, Any]]) -> list[dict[str, Any]]:
    """探索の記録と違う環境で再生した試行を、違いごとにまとめる。"""
    found: dict[tuple[str, ...], list[int]] = defaultdict(list)
    for index, trial in sorted(trials.items()):
        if trial["environmentDifferences"]:
            found[tuple(trial["environmentDifferences"])].append(index)
    return [
        {"runIndices": indexes, "differences": list(differences)}
        for differences, indexes in found.items()
    ]


def environment_notes(
    entries: Mapping[str, Mapping[str, Any]], labels: Mapping[str, Sequence[str]]
) -> list[dict[str, Any]]:
    """集計した試行を、探索の記録と違う環境で再生したことの注意。

    照合できるのはスコアなどの結果だけで、選ばれた相手が元の試行と同じかは分からない。
    保存した集計を後から読むときも同じ注意を出せるよう、試行ごとに残した違いから作る。
    """
    found: dict[tuple[str, ...], list[str]] = defaultdict(list)
    for cid, entry in entries.items():
        for change in entry["environmentChanges"]:
            name = ", ".join(labels.get(cid, [])) or cid
            found[tuple(change["differences"])].append(f"{name} {len(change['runIndices'])}試行")
    return [
        {
            "kind": "ENVIRONMENT_CHANGED",
            "differences": list(differences),
            "message": (
                f"付与先一致率のうち{'、'.join(counts)}は、探索が記録した実行環境と違う環境で再生した。"
                "スコアなどの結果は一致したが、選ばれた相手まで同じとは限らない"
                f"（{'; '.join(differences)}）"
            ),
        }
        for differences, counts in found.items()
    ]


# -- コマンド -------------------------------------------------------------------


def target_rates(
    store: SqliteSearchStore,
    candidate_ids: Sequence[str],
    phase: Phase,
    runs: int,
    bindings: Sequence[str],
    access_key: str | None,
    target: str | None = None,
) -> dict[str, Any]:
    """完了した試行を番号の小さい順に `runs` 件まで再生して数える。集計済みの試行は再生しない。"""
    problem = store.load_problem()
    aims = saved_stat_constraints(problem).targeting
    if not aims and not bindings:
        raise ConfigError(
            "数える指定が無い。設定の constraints.targeting の無い探索では、--binding で"
            "スキルIDかメモリーIDを指定する"
        )
    seed = phase_seed(problem, phase)
    registered = saved_candidates(store)
    labels = labels_by_candidate(store)
    ids = list(dict.fromkeys(candidate_ids))
    completed: dict[str, dict[int, SavedTrial]] = {cid: {} for cid in ids}
    for trial in trial_results(store, seed=seed, candidate_ids=set(ids)):
        completed[trial.candidate_id][trial.result.run_index] = trial

    def name(cid: str) -> str:
        return ", ".join(labels.get(cid, [])) or cid

    for cid, trials in completed.items():
        if not trials:
            raise ConfigError(f"{name(cid)}: {phase} の完了した試行が無い")
    tallies = _boards(store, problem, {cid: registered[cid] for cid in ids}, access_key, target)
    requested = _requested_watches(bindings, {cid: tally.board for cid, tally in tallies.items()})
    watches = {
        cid: [_constraint_watch(aim, tally.board, registered[cid]) for aim in aims] + requested[cid]
        for cid, tally in tallies.items()
    }

    replayer = TraceReplayer(EXERCISE_REPLAY, access_key, target)
    entries, notes = [], []
    for cid, tally in tallies.items():
        indexes = sorted(completed[cid])[:runs]
        saved = tally.trials(seed)
        missing = [index for index in indexes if index not in saved]
        for index in missing:
            replay = replayer.replay(completed[cid][index])
            try:
                saved[index] = {
                    "environmentDifferences": replay.environment_differences,
                    "selections": count_selections(replay.response),
                }
            except (KeyError, TypeError) as error:
                raise ConfigError(f"再生APIの詳細ログを読めない: {error}") from error
            tally.add(completed[cid][index], saved[index])
        if len(indexes) < runs:
            notes.append(
                {
                    "kind": "FEWER_RUNS",
                    "candidateId": cid,
                    "message": (
                        f"{name(cid)} は完了した{len(indexes)}試行をすべて数えた"
                        f"（--runs {runs} に足りない）"
                    ),
                }
            )
        entries.append(
            {
                "candidateId": cid,
                "labels": labels.get(cid, []),
                "runs": len(indexes),
                "runIndices": indexes,
                "replayedRunIndices": missing,
                "environmentChanges": _environment_changes({i: saved[i] for i in indexes}),
                "rates": [_rate(watch, [saved[i] for i in indexes]) for watch in watches[cid]],
            }
        )
    return {
        "seed": seed,
        "phase": phase,
        "candidates": entries,
        "notes": [
            *environment_notes({entry["candidateId"]: entry for entry in entries}, labels),
            *notes,
        ],
    }


def _boards(
    store: SqliteSearchStore,
    problem: SearchProblem,
    candidates: Mapping[str, Candidate],
    access_key: str | None,
    target: str | None,
) -> dict[str, _Tally]:
    """候補ごとの集計。まだ無い候補は、持っている指定をプレビューから写して作る。"""
    tallies = {}
    with problem.execution.api.reading_transport(access_key=access_key, target=target) as transport:
        judge = ConstraintJudge(problem, store, transport)
        for cid, candidate in candidates.items():
            tallies[cid] = _Tally.load(store, cid) or _Tally.create(
                store, cid, judge.preview(candidate)
            )
    return tallies


def saved_target_rates(
    store: SqliteSearchStore, candidate_ids: Collection[str], phase: Phase
) -> dict[str, dict[str, Any]]:
    """保存した集計から、`targeting` の制約ごとの割合を候補ごとに返す。APIは呼ばない。

    その段階で集計した試行をすべて使う。集計の無い候補は載せない。
    """
    problem = store.load_problem()
    aims = saved_stat_constraints(problem).targeting
    if not aims:
        return {}
    seed = phase_seed(problem, phase)
    registered = saved_candidates(store)
    found = {}
    for cid in candidate_ids:
        tally = _Tally.load(store, cid)
        trials = {} if tally is None else tally.trials(seed)
        if tally is None or not trials:
            continue
        found[cid] = {
            "runs": len(trials),
            "environmentChanges": _environment_changes(trials),
            "rates": [
                _rate(_constraint_watch(aim, tally.board, registered[cid]), trials.values())
                for aim in aims
            ],
        }
    return found
