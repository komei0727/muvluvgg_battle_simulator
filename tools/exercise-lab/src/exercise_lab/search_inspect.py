"""保存した試行の再生と、スコア差を調べるためのイベント要約。"""

from __future__ import annotations

import json
import tempfile
from collections import Counter
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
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
from mlgg_lab_common.models import ConfigError

from .search_preview import environment_changed_note
from .search_reports import SavedTrial, trial_results
from .search_round import Phase, phase_seed

SIMULATION_PATH = "/api/v1/tactical-exercises"
SUMMARY_FIELDS = ("totalScore", "breakCount", "completionReason", "completedTurn")
# メモリー起点のスコアをまとめるユニット別の行。
MEMORY_KEY = "MEMORY"
# スキル使用に結びつかない継続ダメージ（毒など）のスキル別の行。後ろに付与したユニットのIDが付く。
CONTINUOUS_DAMAGE_PREFIX = "CONTINUOUS_DAMAGE:"
# `--view` 用の集計。指定しないときの JSON には載せない（従来の出力を変えない）。
VIEW_FIELDS = ("scoreByUnit", "openingOrder")


def _side(battle_unit_id: str, sides: dict[str, str | None]) -> str:
    side = sides.get(battle_unit_id)
    if side is not None:
        return side
    return "ENEMY" if battle_unit_id.startswith("enemy:") else "ALLY"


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
    return client.post_json(SIMULATION_PATH, body)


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


def _summarize(response: dict, units: set[str], effects: set[str], limit: int) -> dict:
    roster = {
        unit["battleUnitId"]: unit["unitDefinitionId"] for unit in response["initialState"]["units"]
    }
    sides = {unit["battleUnitId"]: unit.get("side") for unit in response["initialState"]["units"]}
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
    # PS は `SKILL_USE_*` を出さず、発動の事実だけが PS のスキル使用IDを持つ。
    for event in events:
        if event["type"] == "PASSIVE_ACTIVATED" and "skillUseId" in event:
            skills.setdefault(event["skillUseId"], event["details"]["skillDefinitionId"])
    # スキル起点のスコアはスキルの使い手へ帰属させる（`scoreBySkill` と同じ起点の判定）。
    skill_users: dict[str, str] = {}
    for event in skill_events:
        user = event["details"].get("actorUnitId") or event.get("sourceUnitId")
        if user is not None:
            skill_users.setdefault(event["skillUseId"], user)

    def unit_id(battle_unit: str | None) -> str | None:
        return roster.get(battle_unit, battle_unit)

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

    def relevant(*ids: str | None) -> bool:
        return not units or bool(units.intersection(ids))

    score_by_turn: Counter = Counter()
    score_by_skill: Counter = Counter()
    score_by_unit: Counter = Counter()
    opening_order: list[dict] | None = None
    critical_checks: Counter = Counter()
    critical_hits: Counter = Counter()
    memory_triggers: Counter = Counter()
    effect_instances: dict[str, dict] = {}
    queues, actions_taken, target_rows, effect_rows = [], [], [], []
    score = 0
    for event in events:
        kind, details = event["type"], event["details"]
        record = {"turn": event["turnNumber"], "sequence": event["sequence"]}
        source = unit_id(event.get("sourceUnitId") or details.get("sourceUnitId"))
        if kind == "ACTION_QUEUE_CREATED":
            if opening_order is None and event["turnNumber"] == 1:
                opening_order = [
                    {
                        "order": number,
                        "side": _side(row["battleUnitId"], sides),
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
        elif kind == "ACTION_STARTED":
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
                            if uid.startswith("ally:")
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
            if (not effects or effect in effects) and relevant(source, target):
                effect_rows.append(entry)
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
            memory_triggers[details["memoryDefinitionId"]] += 1
        elif kind in {"EXERCISE_SCORE_ACCUMULATED", "EXERCISE_SCORE_DEDUCTED"}:
            latest = details["totalScore"]
            delta = latest - score
            score = latest
            score_by_turn[str(event["turnNumber"])] += delta
            memory = next(
                (
                    parent["details"]["memoryDefinitionId"]
                    for parent in ancestors(event)
                    if parent["type"] == "MEMORY_TRIGGERED"
                ),
                None,
            )
            continuous = next(
                (
                    parent
                    for parent in ancestors(event)
                    if parent["type"] == "CONTINUOUS_DAMAGE_APPLIED"
                ),
                None,
            )
            origin = (
                memory
                or skills.get(event.get("skillUseId"))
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
            user = unit_id(skill_users.get(event.get("skillUseId")))
            score_by_unit[MEMORY_KEY if memory else (user or actor(event) or source or kind)] += (
                delta
            )

        transition = event.get("stateTransitionIndex")
        if transition is not None:
            changes = response["stateTransitions"][transition]["delta"].get("units", {})
            for uid, change in changes.items():
                attack = change.get("combatStats", {}).get("attack")
                if attack is not None:
                    attacks[uid] = attack["after"]

    return {
        "result": response["result"],
        "eventCount": len(events),
        "scoreByTurn": dict(score_by_turn),
        "scoreBySkill": dict(score_by_skill),
        "scoreByUnit": dict(score_by_unit),
        "openingOrder": opening_order or [],
        "critical": {
            uid: {"checks": count, "hits": critical_hits[uid]}
            for uid, count in critical_checks.items()
        },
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
) -> dict:
    """試行を詳細再生して要約する。`include_views` なら `--view` 用の集計も残す。"""
    seed = phase_seed(store.load_problem(), phase)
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
    replayer = TraceReplayer(access_key, target)
    entries = []
    for index in dict.fromkeys(indices):
        replays = {}
        for cid in dict.fromkeys([candidate, baseline] if baseline is not None else [candidate]):
            trial = found[cid, index]
            replay = replayer.replay(trial)
            path = _save_trace(store, trial, replay.body)
            try:
                trace = _summarize(replay.response, set(units), set(effects), limit)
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
            for field in ("scoreByTurn", "scoreBySkill"):
                item["delta"][field] = {
                    key: b[field].get(key, 0) - a[field].get(key, 0)
                    for key in sorted(a[field].keys() | b[field].keys())
                }
        entries.append(item)
    # 今のサーバーの環境で再生したときの注意。`--view` なしの JSON には載せない
    # （従来の出力のまま）。
    return {"seed": seed, "phase": phase, "trials": entries, "notes": replayer.notes}
