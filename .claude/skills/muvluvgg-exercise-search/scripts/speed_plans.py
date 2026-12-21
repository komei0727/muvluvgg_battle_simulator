"""Enumerate speed-gear plans that give an exercise formation a required opening speed order.

Stopgap until ELAB-012 lets exercise-lab plan speed orders itself; delete this script then.

Speed model (R-ENH-04/R-ENH-06, matching the TypeScript engine):
    speed   = floor((catalog actionSpeed + (level - 200) * levelGrowth.actionSpeed)
                    * (1 + sum of ACTION_SPEED gear %))
    opening = speed + flat speed bonuses that land before the first action queue
              (BattleStarted memories read from catalog-src, plus --bonus)
The level is the link level unless the unit is linkExcluded. A unit with no record in the
player data is evaluated at the link level (200 when the link is off) with no gears.

The gear table below copies GEAR_EFFECT_PERCENTAGE_POINTS from
apps/api/src/domain/battle/model/gear-customization-policy.ts. Because it is a copy, every
plan must be checked against the first actionQueues entry of `exercise-lab inspect`.

Rules a plan must satisfy:
- Opening speeds are strictly decreasing along the order, and the floored speeds without
  bonuses are pairwise distinct (the engine sorts unfloored values; distinct floors keep
  the order identical to the game, which truncates).
- The order matches --order, or contains one of --require as a cyclic run (OR). Enemies are
  never part of the order.
- Each unit has at most 9 gears and at most 3 ACTION_SPEED gears. ACTION_SPEED gears come
  from the whole player data inventory (gears on units outside the formation can move).
- Non-speed gears are kept. When a unit has no free slot, only the gears listed in --drop
  for that unit may be removed, in the listed order.
- --fixed units keep their gears.

Plans are sorted by gear edits, then total speed change, then the widest minimum gap.
One plan is reported per order. `operations` are exercise-lab setGears operations whose
index is the position of the unit in --unit, so pass --unit in the candidate's unit order.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from itertools import combinations_with_replacement, pairwise, permutations
from pathlib import Path

REPO = Path(__file__).resolve().parents[4]
DEFAULT_PLAYER_DATA = REPO / "tools/data/inputs/player-data/player-data.json"
DEFAULT_CATALOG_SRC = REPO / "apps/api/catalog-src"

# Percentage points x 100, so truncation stays in integer arithmetic.
SPEED_PCT100 = {
    "II": {"D": 150, "C": 262, "B": 337, "A": 449, "S": 540},
    "III": {"D": 200, "C": 350, "B": 450, "A": 600, "S": 719},
}
MAX_SLOTS = 9
MAX_PER_STAT = 3
SPEED = "ACTION_SPEED"


def gear_key(gear: dict) -> str:
    return f"{gear['tier']}-{gear['grade']}"


def speed_gear(key: str) -> dict:
    tier, grade = key.split("-")
    return {"stat": SPEED, "tier": tier, "grade": grade}


def gear_pct100(keys) -> int:
    return sum(SPEED_PCT100[k.split("-")[0]][k.split("-")[1]] for k in keys)


class Unit:
    def __init__(self, sym, unit_id, catalog, record, link):
        self.sym = sym
        self.unit_id = unit_id
        self.attributes = {catalog["attribute"], catalog.get("subAttribute")} - {None}
        self.recorded = record is not None
        record = record or {"level": 200, "linkExcluded": False, "gears": []}
        link_on = link.get("enabled") and link.get("level", 0) >= 1
        self.level = link["level"] if link_on and not record["linkExcluded"] else record["level"]
        self.base = (
            catalog["baseStats"]["actionSpeed"]
            + (self.level - 200) * catalog["levelGrowth"]["actionSpeed"]
        )
        gears = [g for g in record["gears"] if g]
        self.stock = tuple(sorted(gear_key(g) for g in gears if g["stat"] == SPEED))
        self.others = [g for g in gears if g["stat"] != SPEED]

    def speed(self, keys) -> int:
        return self.base * (10000 + gear_pct100(keys)) // 10000


def load_units(args) -> tuple[list[Unit], Counter, list[str]]:
    player = json.loads(Path(args.player_data).read_text())
    link = player.get("levelLink", {"enabled": False})
    units, warnings = [], []
    for spec in args.unit:
        sym, _, unit_id = spec.partition("=")
        if len(sym) != 1 or not unit_id:
            raise SystemExit(f"--unit must be SYM=UNIT_ID with a one-letter symbol: {spec}")
        catalog_path = Path(args.catalog_src) / "units" / unit_id / "unit.json"
        catalog = json.loads(catalog_path.read_text())
        record = player["units"].get(unit_id)
        if record is None:
            warnings.append(f"{unit_id} has no player-data record: link level, no gears")
        units.append(Unit(sym, unit_id, catalog, record, link))
    syms = [u.sym for u in units]
    if len(set(syms)) != len(syms):
        raise SystemExit("--unit symbols must be unique")
    inventory = Counter(
        gear_key(g)
        for record in player["units"].values()
        for g in record["gears"]
        if g and g["stat"] == SPEED
    )
    return units, inventory, warnings


def memory_bonuses(args, units) -> tuple[dict[str, int], list[dict], list[str]]:
    """Fixed opening bonuses per symbol, the SLOWEST rules, and warnings.

    Each SLOWEST rule is {"value", "afterBonuses"}: the slowest ally is decided after the
    fixed bonuses of the memories in earlier slots.
    """
    fixed = {u.sym: 0 for u in units}
    slowest, warnings = [], []
    for memory_id in args.memory:
        folder = Path(args.catalog_src) / "memories" / memory_id
        memory = json.loads((folder / "memory.json").read_text())
        effects = {
            e["effectActionDefinitionId"]: e
            for e in json.loads((folder / "effects.json").read_text())
        }
        for triggered in memory.get("triggeredEffects", []):
            sequence = triggered["effectSequence"]
            bindings = {
                b["targetBindingId"]: b["selector"] for b in sequence.get("targetBindings", [])
            }
            for step in sequence["steps"]:
                for action in step.get("actions", []):
                    effect = effects.get(action["effectActionDefinitionId"])
                    payload = (effect or {}).get("payload", {})
                    if effect is None or effect["kind"] != "APPLY_STAT_MOD":
                        continue
                    if payload.get("stat") != SPEED:
                        continue
                    target = step["target"]
                    selector = (
                        bindings.get(target.get("targetBindingId"))
                        if target.get("kind") == "BINDING"
                        else target
                    )
                    _apply_memory_effect(
                        memory_id, triggered, payload, selector, units, fixed, slowest, warnings
                    )
    for spec in args.bonus:
        sym, _, value = spec.partition("=")
        if sym not in fixed:
            raise SystemExit(f"--bonus names an unknown symbol: {spec}")
        fixed[sym] += int(value)
    return fixed, slowest, warnings


def _apply_memory_effect(memory_id, triggered, payload, selector, units, fixed, slowest, warnings):
    trigger = triggered["trigger"]
    formula = payload.get("formula", {})
    supported = (
        trigger.get("eventType") == "BattleStarted"
        and trigger.get("condition", {}).get("kind") == "TRUE"
        and payload.get("valueType") == "FIXED"
        and formula.get("kind") == "CONSTANT"
        and isinstance(selector, dict)
        and selector.get("kind") == "SELECT"
    )
    if not supported:
        raise SystemExit(
            f"{memory_id}: unsupported speed effect; leave it out and pass --bonus instead"
        )
    if selector.get("side") != "ALLY":
        return  # enemies are not part of the order
    value = int(formula["value"])
    filters = selector.get("filters", [])
    order = selector.get("order", [])
    if selector.get("count") == "ALL" and not order:
        for unit in units:
            if all(_matches(f, unit, memory_id) for f in filters):
                fixed[unit.sym] += value
    elif selector.get("count") == 1 and order == ["SLOWEST"] and not filters:
        slowest.append({"value": value, "afterBonuses": dict(fixed)})
    else:
        raise SystemExit(f"{memory_id}: unsupported selector; leave it out and pass --bonus")
    warnings.append(f"{memory_id}: ally speed {value:+d} ({_describe(selector)})")


def _matches(filter_def, unit, memory_id) -> bool:
    if filter_def.get("kind") == "ATTRIBUTE":
        # R-ATR-04: main or sub attribute.
        return filter_def["attribute"] in unit.attributes
    raise SystemExit(f"{memory_id}: unsupported filter {filter_def}; pass --bonus instead")


def _describe(selector) -> str:
    if selector.get("order"):
        return "/".join(selector["order"])
    attrs = [f["attribute"] for f in selector.get("filters", []) if f.get("kind") == "ATTRIBUTE"]
    return "ALL " + "/".join(attrs) if attrs else "ALL"


def parse_drops(args, units) -> dict[str, list[tuple[str, str, str]]]:
    drops = {}
    for spec in args.drop:
        sym, _, items = spec.partition("=")
        if sym not in {u.sym for u in units}:
            raise SystemExit(f"--drop names an unknown symbol: {spec}")
        order = []
        for item in items.split(","):
            stat, _, key = item.partition(":")
            tier, _, grade = key.partition("-")
            order.append((stat, tier, grade))
        drops[sym] = order
    return drops


def unit_options(unit, inventory, fixed, drop_order):
    """(speed gear keys, floored speed, edits, |speed change|, kept non-speed gears)."""
    start = unit.speed(unit.stock)
    if fixed:
        return [(unit.stock, start, 0, 0, unit.others)]
    options = []
    for n in range(MAX_PER_STAT + 1):
        keep, dropped = _keep_non_speed(unit, n, drop_order)
        if keep is None:
            continue
        for keys in combinations_with_replacement(sorted(inventory), n):
            if Counter(keys) - inventory:
                continue
            a, b = Counter(unit.stock), Counter(keys)
            swaps = max(sum((a - b).values()), sum((b - a).values()))
            value = unit.speed(keys)
            options.append((keys, value, max(swaps, dropped), abs(value - start), keep))
    return sorted(options, key=lambda o: (o[2], o[3]))


def _keep_non_speed(unit, n_speed, drop_order):
    keep = list(unit.others)
    need = len(keep) + n_speed - MAX_SLOTS
    dropped = 0
    for stat, tier, grade in drop_order:
        if dropped >= need:
            break
        for i, g in enumerate(keep):
            if (g["stat"], g["tier"], g["grade"]) == (stat, tier, grade):
                del keep[i]
                dropped += 1
                break
    return (keep, dropped) if dropped >= need else (None, None)


def wanted(order: str, args) -> bool:
    if args.order:
        return order in args.order
    if not args.require:
        return True
    doubled = order + order
    return any(len(r) <= len(order) and r in doubled for r in args.require)


def best_plan(order, units, options, inventory, bonus, max_edits):
    """Cheapest assignment whose opening order is exactly `order`, or None."""
    index = {u.sym: i for i, u in enumerate(units)}
    seq = [index[c] for c in order]
    best = None
    chosen = [None] * len(units)
    memo = {}

    def lower_bound(k, last):
        """Exact (edits, change) minimum for seq[k:] ignoring the shared inventory.

        Tuple addition keeps the lexicographic order, so this is an admissible bound.
        """
        if k == len(seq):
            return (0, 0)
        key = (k, last)
        if key not in memo:
            i = seq[k]
            found = None
            for _, value, cost, dist, _ in options[i]:
                opening = value + bonus[i]
                if opening >= last:
                    continue
                rest = lower_bound(k + 1, opening)
                if rest is None:
                    continue
                total = (cost + rest[0], dist + rest[1])
                if found is None or total < found:
                    found = total
            memo[key] = found
        return memo[key]

    def rec(k, last, used, edits, change):
        nonlocal best
        rest = lower_bound(k, last)
        if rest is None:
            return
        reach = (edits + rest[0], change + rest[1])
        if max_edits is not None and reach[0] > max_edits:
            return
        if best is not None and reach > best[0][:2]:
            return
        if k == len(seq):
            floors = [chosen[i][1] for i in range(len(units))]
            if len(set(floors)) != len(floors):
                return
            opening = [chosen[i][1] + bonus[i] for i in seq]
            gap = min((a - b for a, b in pairwise(opening)), default=0)
            metric = (edits, change, -gap)
            if best is None or metric < best[0]:
                best = (metric, tuple(chosen))
            return
        i = seq[k]
        for option in options[i]:
            keys, value, cost, dist, _ = option
            if value + bonus[i] >= last:
                continue
            total = used + Counter(keys)
            if total - inventory:
                continue
            chosen[i] = option
            rec(k + 1, value + bonus[i], total, edits + cost, change + dist)
        chosen[i] = None

    rec(0, float("inf"), Counter(), 0, 0)
    return best


def run(argv: list[str]) -> dict:
    args = build_parser().parse_args(argv)
    units, inventory, warnings = load_units(args)
    fixed_bonus, slowest_rules, memory_notes = memory_bonuses(args, units)
    if len(slowest_rules) > 1:
        raise SystemExit("only one SLOWEST memory is supported")
    drops = parse_drops(args, units)
    fixed_syms = set(args.fixed)
    options = [unit_options(u, inventory, u.sym in fixed_syms, drops.get(u.sym, [])) for u in units]
    syms = "".join(u.sym for u in units)

    plans = []
    for perm in permutations(syms):
        order = "".join(perm)
        if not wanted(order, args):
            continue
        # A SLOWEST memory lifts exactly one ally; try each and keep the consistent ones.
        scenarios = [None] if not slowest_rules else list(range(len(units)))
        best = None
        for lifted in scenarios:
            bonus = [fixed_bonus[u.sym] for u in units]
            if lifted is not None:
                bonus[lifted] += slowest_rules[0]["value"]
            found = best_plan(order, units, options, inventory, bonus, args.max_edits)
            if found is None:
                continue
            if lifted is not None and not _is_slowest(lifted, found[1], units, slowest_rules[0]):
                continue
            if best is None or found[0] < best[0][0]:
                best = (found[0], found[1], bonus)
        if best is not None:
            plans.append(_describe_plan(order, best, units))
    plans.sort(key=lambda p: (p["gearEdits"], p["speedChange"], -p["minGap"], p["order"]))

    start_speeds = {u.sym: u.speed(u.stock) for u in units}
    start_opening = {s: v + fixed_bonus[s] for s, v in start_speeds.items()}
    return {
        "units": {
            u.sym: {
                "unitId": u.unit_id,
                "level": u.level,
                "baseSpeed": u.base,
                "recorded": u.recorded,
                "speedGears": list(u.stock),
                "speed": start_speeds[u.sym],
            }
            for u in units
        },
        "openingBonuses": fixed_bonus,
        "slowestBonus": [r["value"] for r in slowest_rules],
        "startOrder": "".join(sorted(syms, key=lambda s: -start_opening[s])),
        "inventory": dict(sorted(inventory.items())),
        "warnings": warnings + memory_notes,
        "plans": plans[: args.limit],
    }


def _is_slowest(lifted, chosen, units, rule):
    before = [chosen[i][1] + rule["afterBonuses"][u.sym] for i, u in enumerate(units)]
    return all(before[lifted] < v for i, v in enumerate(before) if i != lifted)


def _describe_plan(order, best, units):
    (edits, change, neg_gap), chosen, bonus = best
    operations = []
    for i, unit in enumerate(units):
        keys, _, _, _, keep = chosen[i]
        if Counter(keys) != Counter(unit.stock) or len(keep) != len(unit.others):
            operations.append(
                {"kind": "setGears", "index": i, "gears": keep + [speed_gear(k) for k in keys]}
            )
    by_sym = {u.sym: i for i, u in enumerate(units)}
    return {
        "order": order,
        "gearEdits": edits,
        "speedChange": change,
        "minGap": -neg_gap,
        "speeds": {c: chosen[by_sym[c]][1] for c in order},
        "openingSpeeds": {c: chosen[by_sym[c]][1] + bonus[by_sym[c]] for c in order},
        "speedGears": {u.sym: list(chosen[i][0]) for i, u in enumerate(units)},
        "droppedNonSpeed": {
            u.sym: len(u.others) - len(chosen[i][4])
            for i, u in enumerate(units)
            if len(chosen[i][4]) != len(u.others)
        },
        "operations": operations,
    }


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--player-data", default=str(DEFAULT_PLAYER_DATA))
    p.add_argument("--catalog-src", default=str(DEFAULT_CATALOG_SRC))
    p.add_argument(
        "--unit", action="append", required=True,
        help="SYM=UNIT_ID, in the candidate's unit order (setGears index)",
    )  # fmt: skip
    p.add_argument("--fixed", action="append", default=[], help="symbol whose gears stay")
    p.add_argument(
        "--require", action="append", default=[],
        help="symbols that must appear consecutively in the cyclic opening order (OR)",
    )  # fmt: skip
    p.add_argument("--order", action="append", default=[], help="exact opening order(s)")
    p.add_argument(
        "--memory", action="append", default=[],
        help="memory IDs in slot order; their BattleStarted ally speed bonuses apply",
    )  # fmt: skip
    p.add_argument(
        "--bonus", action="append", default=[],
        help="SYM=N extra opening speed (opening PS or unsupported memories)",
    )  # fmt: skip
    p.add_argument(
        "--drop", action="append", default=[],
        help="SYM=STAT:TIER-GRADE,... non-speed gears that may be removed, in order",
    )  # fmt: skip
    p.add_argument("--max-edits", type=int, default=None)
    p.add_argument("--limit", type=int, default=40)
    return p


if __name__ == "__main__":
    json.dump(run(sys.argv[1:]), sys.stdout, ensure_ascii=False, indent=2)
    sys.stdout.write("\n")
