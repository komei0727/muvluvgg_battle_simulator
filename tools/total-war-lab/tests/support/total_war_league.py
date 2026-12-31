"""対戦（league）のテストで共有する、設定・手引き・提出までの操作。"""

import json
from pathlib import Path

import yaml
from total_war_search import change, invoke, run, write_config

KNOWLEDGE = """# 知識

前置き。
2行目。

## 検証済み

- 速い側が勝ちやすい。差が小さいうちは
  五分に近い。
- 4体以下の編成は弱い。

## 仮説: 相性

| 分かっていること | 値  |
| ---------------- | --- |
| 盾役は速攻に強い | 70% |
"""
STRATEGY = "# 先手\n\n## ねらい\n\n最初の戦で先に動く。\n"
CONFIG = {
    "id": "lg",
    "participants": [
        {"id": "fast", "guide": "guide", "strategy": "speed", "planner": "ai-1"},
        {"id": "wall", "guide": "guide", "strategy": "absorb"},
        {"id": "blind"},
    ],
    "rounds": [
        {"id": "r1", "search": "evaluation.yaml"},
        {"id": "r2", "search": "evaluation.yaml"},
    ],
    "scoring": {"runs": 8},
    "output": {"leaguesDir": "leagues"},
}
# 起点の1番手は UNIT_A。2つの案は、1番手を UNIT_B・UNIT_D に替える。
PLANS = [
    change({"kind": "reorderFormations", "order": [2, 1]}, label="swapped"),
    change(
        {"kind": "replaceUnit", "formationNumber": 1, "index": 0, "unitId": "UNIT_D"},
        label="other",
    ),
]
CHOICES = {"fast": "swapped", "wall": "other", "blind": "team"}


def write_guide(directory: Path, knowledge=KNOWLEDGE) -> Path:
    (directory / "strategies").mkdir(parents=True, exist_ok=True)
    (directory / "knowledge.md").write_text(knowledge, encoding="utf-8")
    for name in ("speed", "absorb"):
        (directory / "strategies" / f"{name}.md").write_text(STRATEGY, encoding="utf-8")
    ways = "# 動き方\n\n- 編成1が先に動く。\n- 編成2も先に動く。\n"
    (directory / "strategies" / "ways.md").write_text(ways, encoding="utf-8")
    return directory


def write_league(tmp_path, *, search=None, **changes) -> Path:
    write_config(tmp_path, **(search or {}))
    if not (tmp_path / "guide").exists():
        write_guide(tmp_path / "guide")
    path = tmp_path / "league.yaml"
    body = {k: v for k, v in (CONFIG | changes).items() if v is not None}
    path.write_text(yaml.safe_dump(body, allow_unicode=True), encoding="utf-8")
    return path


def open_league(tmp_path, **changes) -> Path:
    return Path(invoke("league", "init", write_league(tmp_path, **changes))["leagueDir"])


def search_dir(league, round_id, participant) -> Path:
    return league / "searches" / round_id / participant


def submit(league, round_id, participant, candidate, *flags, code=0):
    result = run(
        "league", "submit", league, "--round", round_id, "--participant", participant,
        "--candidate", candidate, *flags,
    )  # fmt: skip
    assert result.exit_code == code, (result.output, result.exception)
    return json.loads(result.stdout) if code == 0 else result.stderr


def submit_all(league, choices=CHOICES, rounds=("r1", "r2")):
    """`choices` は参加者ごとの案。回ごとに変えるなら、回の順の列で書く。"""
    for number, round_id in enumerate(rounds):
        for participant, choice in choices.items():
            invoke(
                "search", "propose", search_dir(league, round_id, participant), "-", payload=PLANS
            )
            label = choice if isinstance(choice, str) else choice[number]
            submit(league, round_id, participant, label)
    return league


GEARS = [{"stat": "ATTACK", "tier": "III", "grade": "S"}, *[None] * 8]


def write_account(tmp_path, name, units, memories=("MEM_X",), level=350, trained=None) -> Path:
    """`total-war-lab account generate` が書くものと同じ形の、小さいアカウント。"""
    directory = tmp_path / "accounts" / name
    directory.mkdir(parents=True, exist_ok=True)
    account = {
        "schemaVersion": 1,
        "account": {"id": name, "profile": "light", "gearPolicy": "fire", "seed": "s"},
        "space": {"unitPool": list(units), "memoryPool": list(memories)},
        "trained": list(units if trained is None else trained),
    }
    data = {
        "schemaVersion": 1,
        "academyLevels": {"unitTypes": {}, "attributes": {"SHY": 77}},
        "levelLink": {"enabled": True, "level": level},
        "units": {uid: {"level": level, "rank": 4, "gears": GEARS} for uid in units},
    }
    for file, body in (("account.json", account), ("player-data.json", data)):
        (directory / file).write_text(json.dumps(body), encoding="utf-8")
    return directory
