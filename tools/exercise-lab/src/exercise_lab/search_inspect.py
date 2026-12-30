"""保存した試行の再生と、スコア差を調べるためのイベント要約。"""

from __future__ import annotations

import json
import tempfile
from collections import Counter
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass
from itertools import zip_longest
from pathlib import Path
from typing import Any

from mlgg_lab_common.api.client import (
    EvaluationTransport,
    FailureKind,
    HttpExchange,
    classify_exchange,
)
from mlgg_lab_common.api.contracts import ExecutionEnvironment
from mlgg_lab_common.api.preview import PreviewApiError, request_current_environment
from mlgg_lab_common.experiments.search_store import SqliteSearchStore
from mlgg_lab_common.interactive.profile import Phase
from mlgg_lab_common.interactive.rounds import phase_seed
from mlgg_lab_common.interactive.trials import SavedTrial, trial_results
from mlgg_lab_common.models import ConfigError

from .combined_analysis import survived_turns
from .inspect_roster import CONTINUOUS_DAMAGE_PREFIX, MEMORY_KEY, BattleRoster, formation_suffix
from .search_formation_results import STAGE_FIELDS
from .search_preview import environment_changed_note

SIMULATION_PATH = "/api/v1/tactical-exercises"
COMBINED_SIMULATION_PATH = "/api/v1/combined-exercise-simulations"
SUMMARY_FIELDS = ("totalScore", "breakCount", "completionReason", "completedTurn")
# `--view` 用の集計。指定しないときの JSON には載せない（従来の出力を変えない）。
VIEW_FIELDS = ("scoreByUnit", "openingOrder", "effectGrants", "skillUses")


@dataclass(frozen=True)
class Replay:
    """照合済みの再生。詳細ログは大きいので、残すかは呼び出し側が決める。"""

    response: dict[str, Any]
    body: str
    # 探索が記録した実行環境と、再生に使った環境との違い。同じ環境なら空。
    environment_differences: list[str]


class TraceReplayer:
    """保存した試行を詳細再生し、保存済みの結果と照合する。

    `inspect` と `search target-rate` が共有する。

    探索が記録した実行環境をまず使う。再配備などで版が違う（422）ときは、今のサーバーの環境を
    1度だけ読み、以後の試行にも使う（`search show` と同じ順）。版の一致は求めず、再生した結果を
    保存済みの結果と照合して判断する。乱数導出の版が違うと乱数が変わるので、そのときは再生しない。
    """

    def __init__(self, access_key: str | None, target: str | None = None) -> None:
        self._access_key = access_key
        self._target = target
        self._current: ExecutionEnvironment | None = None
        self.notes: list[dict[str, Any]] = []

    def replay(self, trial: SavedTrial) -> Replay:
        recorded = trial.environment
        with trial.settings.reading_transport(
            access_key=self._access_key, target=self._target
        ) as client:
            if self._current is None:
                exchange = _post_replay(client, trial, recorded)
                failure = classify_exchange(exchange)
                if failure is None:
                    return _verified(trial, exchange, recorded, None)
                if failure.kind is not FailureKind.ENVIRONMENT_MISMATCH:
                    raise ConfigError(f"詳細再生: {failure.kind.value} {failure.message}")
                self._current = self._read_current(client, recorded)
            exchange = _post_replay(client, trial, self._current)
        failure = classify_exchange(exchange)
        if failure is not None:
            raise ConfigError(f"詳細再生: {failure.kind.value} {failure.message}")
        return _verified(trial, exchange, self._current, recorded)

    def _read_current(
        self, transport: EvaluationTransport, recorded: ExecutionEnvironment
    ) -> ExecutionEnvironment:
        try:
            current = request_current_environment(transport)
        except PreviewApiError as error:
            raise ConfigError(f"詳細再生: {error}") from error
        if current.seed_derivation_version != recorded.seed_derivation_version:
            raise ConfigError(
                "詳細再生: 乱数導出の版が探索の記録と今のサーバーで違うため、同じ乱数で再生できない"
                f"（seedDerivationVersion: {recorded.seed_derivation_version!r} → "
                f"{current.seed_derivation_version!r}）"
            )
        self.notes.append(
            environment_changed_note(
                recorded, current, "再生した。保存済みの結果と一致することは確かめた"
            )
        )
        return current


def _post_replay(
    client: EvaluationTransport, trial: SavedTrial, environment: ExecutionEnvironment
) -> HttpExchange:
    body = trial.match_request | {
        "replay": {
            "seed": trial.seed,
            "runIndex": trial.result.run_index,
            "expectedCatalogRevision": environment.catalog_revision,
            "expectedEngineRevision": environment.engine_revision,
            "expectedSeedDerivationVersion": environment.seed_derivation_version,
        },
    }
    return client.post_json(
        COMBINED_SIMULATION_PATH if _is_combined(trial) else SIMULATION_PATH, body
    )


def _is_combined(trial: SavedTrial) -> bool:
    return "stages" in trial.result.observation


def _stages(result: Mapping[str, Any]) -> list[dict[str, Any]]:
    return [{field: stage[field] for field in STAGE_FIELDS} for stage in result["stages"]]


def _verified(
    trial: SavedTrial,
    exchange: HttpExchange,
    environment: ExecutionEnvironment,
    recorded: ExecutionEnvironment | None,
) -> Replay:
    """保存済みの結果と照合する。

    `recorded` は今のサーバーの環境へ切り替えたときだけ渡す（不一致のエラーに違いを書く）。
    """
    try:
        response = json.loads(exchange.body or "")
        result = response["result"]
        mismatches = [
            name for name in SUMMARY_FIELDS if result[name] != trial.result.observation[name]
        ]
        if _is_combined(trial) and _stages(result) != _stages(trial.result.observation):
            mismatches.append("stages")
        if response["catalogRevision"] != environment.catalog_revision:
            mismatches.append("catalogRevision")
        if mismatches:
            changed = (
                ""
                if recorded is None
                else "。探索が記録した実行環境と今のサーバーの環境が違う"
                f"（{'; '.join(recorded.differences(environment))}）"
            )
            raise ConfigError(
                f"保存済み試行と再生結果が一致しない: {', '.join(mismatches)}{changed}"
            )
        if not response["events"] or not isinstance(response["events"], list):
            raise ConfigError("再生APIの応答に詳細イベントが無い")
        # 詳細ログの必須部分も確認してから、検証済みの再生として返す。
        for field in ("initialState", "stateTransitions"):
            response[field]
    except (ValueError, KeyError, TypeError) as error:
        raise ConfigError(f"再生APIの応答を読めない: {error}") from error
    differences = [] if recorded is None else recorded.differences(environment)
    return Replay(response, exchange.body or "", differences)


def _save_trace(store: SqliteSearchStore, trial: SavedTrial, body: str) -> Path:
    directory = store.directory / "traces"
    directory.mkdir(exist_ok=True)
    case = trial.result.case_id
    path = directory / f"{trial.evaluation_id}-{case}-{trial.result.run_index}.json"
    with tempfile.NamedTemporaryFile(
        dir=directory, delete=False, mode="w", encoding="utf-8"
    ) as out:
        temporary = Path(out.name)
        try:
            out.write(body)
            out.write("\n")
            out.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)
    return path.resolve()


def _summarize(
    response: dict,
    units: set[str],
    effects: set[str],
    limit: int,
    formation: int | None = None,
) -> dict:
    """再生1件の要約。

    `formation` は複合戦術演習の編成番号。その編成が出撃している間の出来事だけにする
    （編成のスコアと同じく、前の編成が残した継続ダメージもその間なら含める）。
    """
    roster = BattleRoster(response)
    unit_id = roster.name
    units = roster.matching(units)
    attacks = {
        unit["battleUnitId"]: unit["combatStats"]["attack"]
        for unit in response["initialState"]["units"]
    }
    events = response["events"]
    by_sequence = {event["sequence"]: event for event in events}
    actions = {
        event.get("actionId"): event["details"]["actorUnitId"]
        for event in events
        if event["type"] == "ACTION_STARTED" and "actionId" in event
    }
    skill_events = [
        event
        for event in events
        if "skillUseId" in event
        and (event["type"] in {"SKILL_USE_STARTING", "SKILL_USE_STARTED", "SKILL_USE_COMPLETED"})
    ]
    skills = {event["skillUseId"]: event["details"]["skillDefinitionId"] for event in skill_events}
    skill_types = {
        event["skillUseId"]: event["details"].get("skillType")
        for event in skill_events
        if event["type"] == "SKILL_USE_STARTING"
    }
    # スキル別の行に付ける使い手。PS も含める。
    casters: dict[str, str | None] = {}
    # PS は `SKILL_USE_*` を出さず、発動の事実だけが PS のスキル使用IDを持つ。
    for event in events:
        if event["type"] == "PASSIVE_ACTIVATED" and "skillUseId" in event:
            skills.setdefault(event["skillUseId"], event["details"]["skillDefinitionId"])
            casters.setdefault(event["skillUseId"], event["details"].get("actorUnitId"))
    # スキル起点のスコアはスキルの使い手へ帰属させる（`scoreBySkill` と同じ起点の判定）。
    skill_users: dict[str, str] = {}
    for event in skill_events:
        user = event["details"].get("actorUnitId") or event.get("sourceUnitId")
        if user is not None:
            skill_users.setdefault(event["skillUseId"], user)
    casters |= skill_users

    def ancestors(event: dict) -> Iterator[dict]:
        ceiling = event["sequence"]
        sequence = event.get("parentSequence")
        while sequence in by_sequence and sequence < ceiling:
            parent = by_sequence[sequence]
            yield parent
            ceiling = sequence
            sequence = parent.get("parentSequence")

    def actor(event: dict) -> str | None:
        # 多段攻撃や割込みでは行動枠のユニットと実際の発生源が異なる。
        for parent in ancestors(event):
            source = parent.get("sourceUnitId") or parent["details"].get("actorUnitId")
            if source is not None and any(
                name in parent["type"] for name in ("HIT", "DAMAGE", "SKILL_USE", "ATTACK")
            ):
                return unit_id(source)
        return unit_id(actions.get(event.get("actionId")))

    # 出撃中の編成。戦術演習では1のまま。
    active = 1

    def in_scope() -> bool:
        return formation is None or active == formation

    def relevant(*ids: str | None) -> bool:
        return in_scope() and (not units or bool(units.intersection(ids)))

    score_by_turn: Counter = Counter()
    score_by_skill: Counter = Counter()
    score_by_unit: Counter = Counter()
    opening_order: list[dict] = []
    # はじめの行動キューを記録した編成。
    opened: set[int] = set()
    # メモリーの発動（イベント番号）ごとの、メモリーIDとそのとき出撃していた編成。
    triggered_memories: dict[int, tuple[str, str]] = {}
    critical_checks: Counter = Counter()
    critical_hits: Counter = Counter()
    memory_triggers: Counter = Counter()
    # `--view` 用の回数。抜粋の上限（`limit`）では切らない。
    skill_uses: Counter = Counter()
    grants: dict[tuple[str | None, str, str | None], list[float]] = {}

    def triggering_memory(event: dict) -> tuple[str, str] | None:
        return next(
            (
                triggered_memories[parent["sequence"]]
                for parent in ancestors(event)
                if parent["type"] == "MEMORY_TRIGGERED"
            ),
            None,
        )

    def count_grant(
        event: dict, effect: str, source: str | None, target: str | None, magnitude: float
    ) -> None:
        if (effects and effect not in effects) or not relevant(source, target):
            return
        if source is None:
            # メモリーの付与は付与元のユニットを持たない。行動中でも、その行動者の付与ではない。
            memory = triggering_memory(event)
            source = None if memory is None else "".join(memory)
        total = grants.setdefault((source, effect, target), [0, 0])
        total[0] += 1
        total[1] += magnitude

    effect_instances: dict[str, dict] = {}
    queues, actions_taken, target_rows, effect_rows = [], [], [], []
    score = 0
    for event in events:
        kind, details = event["type"], event["details"]
        record = {"turn": event["turnNumber"], "sequence": event["sequence"]}
        if kind == "FORMATION_DEPLOYED":
            active = details["formationNumber"]
        number_field = {"formationNumber": active} if roster.combined else {}
        record |= number_field
        source = unit_id(event.get("sourceUnitId") or details.get("sourceUnitId"))
        if kind == "ACTION_QUEUE_CREATED" and in_scope():
            if active not in opened and (roster.combined or event["turnNumber"] == 1):
                opened.add(active)
                opening_order += [
                    number_field
                    | {
                        "order": number,
                        "side": roster.side(row["battleUnitId"]),
                        "unitId": unit_id(row["battleUnitId"]),
                        "actionSpeed": row["actionSpeed"],
                    }
                    for number, row in enumerate(details["reservations"], start=1)
                ]
            queues.append(
                record
                | {
                    "cycle": details["cycleNumber"],
                    "reservations": [
                        {"unitId": unit_id(row["battleUnitId"]), "actionSpeed": row["actionSpeed"]}
                        for row in details["reservations"]
                    ],
                }
            )
        elif kind == "ACTION_STARTED" and in_scope():
            actions_taken.append(
                record
                | {
                    "unitId": unit_id(details["actorUnitId"]),
                    "actionType": details["effectiveActionType"],
                }
            )
        elif kind == "TARGETS_SELECTED":
            bindings = [
                {
                    "bindingId": binding["targetBindingId"],
                    "targetUnitIds": [unit_id(uid) for uid in binding["selectedTargetUnitIds"]],
                }
                for binding in details["bindings"]
            ]
            # メモリーは使用者を持たない。行動中に発動しても、その行動者の選択として扱わない。
            if "memoryDefinitionId" in details:
                owner = {
                    "memoryId": details["memoryDefinitionId"],
                    "triggeredEffectIndex": details["triggeredEffectIndex"],
                }
            else:
                owner = {"skillId": details["skillDefinitionId"]}
                source = source or unit_id(actions.get(event.get("actionId")))
            if relevant(source, *(target for row in bindings for target in row["targetUnitIds"])):
                target_rows.append(
                    record
                    | owner
                    | {
                        "actorUnitId": source,
                        "bindings": bindings,
                        "allyAttackAtSelection": [
                            {"unitId": unit_id(uid), "battleUnitId": uid, "attack": value}
                            for uid, value in attacks.items()
                            if roster.in_battle(uid, active)
                        ],
                    }
                )
        elif kind == "EFFECT_APPLIED":
            effect = details["effectActionDefinitionId"]
            target = unit_id(details["targetUnitId"])
            entry = record | {
                "effectId": effect,
                "instanceId": details["effectInstanceId"],
                "sourceUnitId": source,
                "targetUnitId": target,
                "event": kind,
                "magnitude": details["magnitude"],
                "consumptionKind": details.get("consumptionKind"),
            }
            effect_instances[details["effectInstanceId"]] = entry
            count_grant(event, effect, source, target, details["magnitude"])
            if (not effects or effect in effects) and relevant(source, target):
                effect_rows.append(entry)
        elif kind == "EFFECT_MERGED":
            # 毒のかけ直しは新しい付与を作らず、統合だけを記録する。記録の効果IDは統合で残った側の
            # ものなので、かけ直した効果は親（効果の開始）から読む。
            parent = by_sequence.get(event.get("parentSequence"), event)
            effect = parent["details"].get(
                "effectActionDefinitionId", details["effectActionDefinitionId"]
            )
            count_grant(
                event, effect, source, unit_id(details["battleUnitId"]), details["magnitudeAfter"]
            )
        elif kind in {"SKILL_USE_STARTED", "CHARGE_RELEASED", "PASSIVE_ACTIVATED"}:
            # AS・EX は、発動条件の再確認を通って始まった使用だけを数える。チャージは解放で1回。
            # PS は `SKILL_USE_*` を出さないので、発動の事実で数える。
            user = unit_id(details.get("actorUnitId")) or source
            if relevant(user):
                skill_type = (
                    "PS"
                    if kind == "PASSIVE_ACTIVATED"
                    else skill_types.get(event.get("skillUseId"))
                )
                skill_uses[user, skill_type, details["skillDefinitionId"]] += 1
        elif kind == "EFFECT_CONSUMPTION_CHANGED":
            applied = effect_instances.get(details["effectInstanceId"], {})
            effect = applied.get("effectId")
            consumer = actor(event)
            if (not effects or effect in effects) and relevant(
                consumer, applied.get("sourceUnitId"), applied.get("targetUnitId")
            ):
                effect_rows.append(
                    record
                    | {
                        "effectId": effect,
                        "instanceId": details["effectInstanceId"],
                        "event": kind,
                        "appliedSequence": applied.get("sequence"),
                        "consumerUnitId": consumer,
                        "parentSequence": event.get("parentSequence"),
                        "remaining": details["after"],
                    }
                )
        elif kind in {"EFFECT_REMOVED", "EFFECT_EXPIRED"}:
            instance = details["effectInstanceId"]
            applied = effect_instances.get(instance, {})
            effect = applied.get("effectId")
            if (not effects or effect in effects) and relevant(
                applied.get("sourceUnitId"), applied.get("targetUnitId")
            ):
                effect_rows.append(
                    record
                    | {
                        "effectId": effect,
                        "instanceId": instance,
                        "event": kind,
                        "appliedSequence": applied.get("sequence"),
                        "reason": details.get("reason"),
                    }
                )
        elif kind == "CRITICAL_CHECK_RESOLVED" and source is not None and relevant(source):
            critical_checks[source] += 1
            critical_hits[source] += bool(details["result"])
        elif kind == "MEMORY_TRIGGERED":
            memory = details["memoryDefinitionId"]
            place = formation_suffix(active) if roster.combined else ""
            triggered_memories[event["sequence"]] = (memory, place)
            if in_scope():
                memory_triggers[memory + place] += 1
        elif kind in {"EXERCISE_SCORE_ACCUMULATED", "EXERCISE_SCORE_DEDUCTED"}:
            latest = details["totalScore"]
            delta = latest - score
            score = latest
            if in_scope():
                score_by_turn[str(event["turnNumber"])] += delta
                memory = triggering_memory(event)
                continuous = next(
                    (
                        parent
                        for parent in ancestors(event)
                        if parent["type"] == "CONTINUOUS_DAMAGE_APPLIED"
                    ),
                    None,
                )
                use = event.get("skillUseId")
                skill = skills.get(use)
                origin = (
                    (None if memory is None else "".join(memory))
                    or (None if skill is None else skill + roster.suffix(casters.get(use)))
                    or (
                        f"{CONTINUOUS_DAMAGE_PREFIX}{unit_id(continuous.get('sourceUnitId'))}"
                        if continuous is not None
                        else None
                    )
                    or actor(event)
                    or source
                    or kind
                )
                score_by_skill[origin] += delta
                user = unit_id(skill_users.get(use))
                score_by_unit[
                    MEMORY_KEY + memory[1] if memory else (user or actor(event) or source or kind)
                ] += delta

        transition = event.get("stateTransitionIndex")
        if transition is not None:
            state_delta = response["stateTransitions"][transition]["delta"]
            for unit in state_delta.get("addedUnits", []):
                attacks[unit["battleUnitId"]] = unit["combatStats"]["attack"]
            for uid, change in state_delta.get("units", {}).items():
                attack = change.get("combatStats", {}).get("attack")
                if attack is not None:
                    attacks[uid] = attack["after"]

    return {
        "result": response["result"],
        **({"units": roster.rows()} if roster.combined else {}),
        "eventCount": len(events),
        "scoreByTurn": dict(score_by_turn),
        "scoreBySkill": dict(score_by_skill),
        "scoreByUnit": dict(score_by_unit),
        "openingOrder": opening_order,
        "critical": {
            uid: {"checks": count, "hits": critical_hits[uid]}
            for uid, count in critical_checks.items()
        },
        "effectGrants": [
            {
                "source": grantor,
                "effectId": effect,
                "target": receiver,
                "count": count,
                "magnitudeTotal": magnitude,
            }
            for (grantor, effect, receiver), (count, magnitude) in grants.items()
        ],
        "skillUses": [
            {"unitId": user, "skillType": skill_type, "skillId": skill, "count": count}
            for (user, skill_type, skill), count in skill_uses.items()
        ],
        "memoryTriggers": dict(memory_triggers),
        "actionQueues": queues,
        "actionsTaken": actions_taken,
        "targetSelections": {"count": len(target_rows), "events": target_rows[:limit]},
        "effectEvents": {"count": len(effect_rows), "events": effect_rows[:limit]},
    }


def inspect_trials(
    store: SqliteSearchStore,
    candidate: str,
    indices: Sequence[int],
    phase: Phase,
    baseline: str | None,
    evaluation_id: str | None,
    units: Sequence[str],
    effects: Sequence[str],
    limit: int,
    access_key: str | None,
    *,
    include_views: bool = False,
    target: str | None = None,
    formation: int | None = None,
) -> dict:
    """試行を詳細再生して要約する。`include_views` なら `--view` 用の集計も残す。"""
    problem = store.load_problem()
    if formation is not None and not problem.is_combined:
        raise ConfigError("--formation は複合戦術演習の探索でだけ使える")
    seed = phase_seed(problem, phase)
    ids = {candidate} if baseline is None else {candidate, baseline}
    found = {
        (trial.candidate_id, trial.result.run_index): trial
        for trial in trial_results(store, seed=seed, candidate_ids=ids, run_indices=set(indices))
        if (
            trial.candidate_id != candidate
            or evaluation_id is None
            or trial.evaluation_id == evaluation_id
        )
    }
    for cid in ids:
        for index in indices:
            if (cid, index) not in found:
                raise ConfigError(f"完了した試行が見つからない: {cid} / {phase} / {index}")
            stages = found[cid, index].result.observation.get("stages", [])
            if formation is not None and formation > len(stages):
                raise ConfigError(f"{cid} に編成{formation}は無い（編成は{len(stages)}つ）")
    replayer = TraceReplayer(access_key, target)
    entries = []
    for index in dict.fromkeys(indices):
        replays = {}
        for cid in dict.fromkeys([candidate, baseline] if baseline is not None else [candidate]):
            trial = found[cid, index]
            replay = replayer.replay(trial)
            path = _save_trace(store, trial, replay.body)
            try:
                trace = _summarize(replay.response, set(units), set(effects), limit, formation)
            except (IndexError, KeyError, TypeError) as error:
                raise ConfigError(f"再生APIの詳細ログを読めない: {error}") from error
            if not include_views:
                for field in VIEW_FIELDS:
                    trace.pop(field)
            replays[cid] = {"trial": trial.reference(), "tracePath": str(path), **trace}
        item: dict[str, Any] = {"candidate": replays[candidate]}
        if baseline is not None:
            a, b = replays[baseline], replays[candidate]
            item["baseline"] = a
            item["delta"] = {
                field: b["result"][field] - a["result"][field]
                for field in ("totalScore", "breakCount")
            }
            if problem.is_combined:
                item["delta"]["stages"] = _stage_deltas(a["result"], b["result"])
            for field in ("scoreByTurn", "scoreBySkill"):
                item["delta"][field] = {
                    key: b[field].get(key, 0) - a[field].get(key, 0)
                    for key in sorted(a[field].keys() | b[field].keys())
                }
        entries.append(item)
    # 今のサーバーの環境で再生したときの注意。`--view` なしの JSON には載せない
    # （従来の出力のまま）。
    scope = {} if formation is None else {"formationNumber": formation}
    return {"seed": seed, "phase": phase} | scope | {"trials": entries, "notes": replayer.notes}


def _stage_deltas(
    baseline: Mapping[str, Any], candidate: Mapping[str, Any]
) -> list[dict[str, Any]]:
    """編成番号ごとの成績の差。片方に無い編成は `None`（0ではない）。"""
    values = {
        "score": lambda stage: stage["score"],
        "breakCount": lambda stage: stage["breakCount"],
        "survivedTurns": survived_turns,
    }
    return [
        {"formationNumber": number}
        | {
            name: None if a is None or b is None else value(b) - value(a)
            for name, value in values.items()
        }
        for number, (a, b) in enumerate(
            zip_longest(baseline["stages"], candidate["stages"]), start=1
        )
    ]
