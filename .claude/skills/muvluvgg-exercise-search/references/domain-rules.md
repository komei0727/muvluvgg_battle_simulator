# Domain rules for exercise searches

Rules confirmed in the Olga (`olga-onsen-memory-speed-20261221`) and Evie
(`evie-organizer-speed-20261221`) searches, plus facts read from the catalog. When a rule here
and the engine disagree, the engine (`search show`, `inspect`) wins; fix this file.

## Speed

Never compute a speed by hand: `search show` gives the engine's opening speeds and
`search stat-plans` finds the gears for an order.

- The level that counts is the link level (`levelLink.level` in the player data) unless the unit is
  `linkExcluded`; rank and module do not change speed.
- The game truncates the fraction. The engine sorts the unfloored value (an action queue shows
  e.g. `1178.1899`). The two orders agree as long as the floored values differ, so **never build
  a candidate whose floored speeds tie**. `search show` flags such a tie among allies in its
  notes (`FLOORED_SPEED_TIE`).

## Speed order constraints

- Judge **only the opening speed order**: the `はじめの行動順` table of `search show` (no
  trials needed; after trials, `inspect --view opening-order` shows the same queue). It already
  includes the opening bonuses below. The order in later cycles does not matter (units that ran
  out of AP drop out and EX skills cut in at turn end, so later cycles break any rule).
- Read the order **cyclically**: in 1-2-3-4-5, 5 → 1 also counts as "right before". For
  example, "翠蘭 right before 沙耶" holds when 翠蘭 is the slowest and 沙耶 the fastest.
- Leave the enemy out of the order.
- Write the order in the config's `constraints.statOrder` (config-recipes.md, section E): the lab
  judges it by these same rules and rejects a candidate that breaks it.

## Opening speed bonuses (memories)

Ally speed bonuses applied at `BattleStarted`, read from `apps/api/catalog-src/memories`. The table
helps to choose memories; `search show` and `search stat-plans` already include every opening
bonus, passive skills too.

| Memory                                                  | Target                            | Bonus | Lasts        |
| ------------------------------------------------------- | --------------------------------- | ----- | ------------ |
| お嬢様直伝マナー講座 `MEM_OJOSAMA_MANNERS`              | all allies                        | +80   | 1 action     |
| 穏やかな日々 `MEM_PEACEFUL_DAYS`                        | AGGRESSIVE allies and CUTE allies | +70   | 1 action     |
| 見知らぬ二人 `MEM_STRANGERS`                            | all allies                        | +30   | whole battle |
| 世界は今、新たな道を描いて `MEM_NEW_PATH_FOR_THE_WORLD` | the slowest ally                  | +150  | whole battle |
| `MEM_FUUKI_IINKAI`, `MEM_PYXIS_MA_SOEUR`                | all allies                        | +12   | whole battle |

- An attribute filter matches the main or the sub attribute (R-ATR-04).
- Uniform bonuses (all allies) never change the order. Per-attribute and slowest-ally bonuses
  do, so check the opening order again with `search show` after swapping such a memory in or out.
  `search stat-plans` also tries the plans that move the slowest-ally bonus to another unit, and
  `search repair` restores the order of a proposal that swaps such a memory.
- 穏やかな日々 also raises CUTE allies. The Olga search counted only 沙耶 and 翠蘭. Its 12
  穏やかな日々 candidates still met the rule (翠蘭, without speed gears, stayed the slowest), but
  エレーナ and 純夏 moved up, so their real opening orders were YJEMR or YEJMR rather than the
  orders in their labels.

## Gears

- 9 slots per unit; at most 3 gears of the same stat per unit, whatever the tier and grade.
- Gears can come from the whole player-data inventory, including units outside the formation.
  With `gear.inventory: OWNED` (the default when the config has `playerData`) the lab checks it:
  a candidate that uses more gears of one kind (stat, tier, grade) than all recorded units hold is
  rejected with `手持ちのギアが足りない（…）`. The usual causes are giving one gear to two units, and
  bringing in a unit whose gear was moved elsewhere (it brings its recorded gears along).
  `search repair` fixes both with other gears from the stock.
  - The stock is copied at `search init`. The player data records equipped gears only, so gears
    lying unequipped are not counted; ask the user when a plan fails by one or two gears.
  - `UNLIMITED` turns the check off, to try gears the user does not own. Say so in the report.
  - Searches created before this check have no stock and are not judged
    (`gearMoves` is `null`); count by hand there.
- Gears written in a start formation belong to the start: `gear.mode: FIXED`, `adjustableUnitIds`, and
  the allowed stats, tiers, and grades (also with `appliesTo: ALL`) judge only what a candidate changes
  from them. Going back to the recorded gears counts as a change. The stock still covers them.
- `diff.gearMoves` of `search propose` and the `ギアの移動` table of `search show` list which
  unit's gear goes to which unit, starting from the player data (not from the parent
  candidate). Put the adopted candidate's moves in the report.
- Keep non-speed gears unless the user allows otherwise. When a unit has a free slot, add the
  speed gear there; when all 9 are full, ask which non-speed gear may go (Olga: 純夏 gave up
  会心ダメージ II C, then 属性相性 II A, smallest value first), and pass
  them to `search stat-plans` with `--removable`.
- A unit the user names as fixed keeps every gear; remove it from `gear.adjustableUnitIds`
  so the lab rejects changes to it.
- To adjust only speed gears (speed order, buff targets), combine
  `allowedStats: [ACTION_SPEED]` with `appliesTo: CHANGED` under `gear`: the allowed stats then
  apply only to the gears a candidate adds or replaces, and removing a gear is always
  allowed. With the default `appliesTo: ALL` the limit covers the unit's whole gear list, so
  every unit holding attack or critical gears is rejected. Count limits (9 per unit, 3 per stat, `resourceLimits`) always
  cover every gear sent.
- `search candidates --parent … --kind …` reports `total` and `rejected` (count, and per reason
  the count and one example). When it lists nothing, read `rejected.reasons` (also printed to
  stderr as `0件。主な理由: …`) before changing the config. With no rejections either, stderr
  says no change of that kind could be made: the move is off in `moves`/`gear`, or the parent
  has nothing to change.

## Units without a player-data record

A unit missing from the player data is evaluated at the link level, rank LR+5, and no gears
(`search init` lists it in `warnings`). Tell the user and ask for the unit's real training;
fill it in with `trainingOverrides` (config-recipes.md, recipe D) rather than editing the player
data file. If the user cannot say, note in the report how much of the damage the unit
contributes, because a real record can change the result (Evie: 白奈 at Lv368 with no gears,
speed 1047, about 2% of the damage).

## Trials

- `"runs": N` aligns every candidate of the round on trials 0 to N−1 of the phase seed.
  Already-evaluated trials are reused (not sent, not counted against the budget), and trials
  left incomplete by a closed round are sent again. For extra trials raise N for all compared
  candidates together, e.g. 32 → 64.
- Screening and confirmation use different seeds (`battleSeed` and `confirmationSeed`).
