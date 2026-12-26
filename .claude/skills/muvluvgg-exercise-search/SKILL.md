---
name: muvluvgg-exercise-search
description: Search and compare tactical-exercise (戦術演習) formations for the muvluvgg_battle_simulator repository with exercise-lab. Use when the user asks to search or compare exercise formations, or to tune speed order, memories, units, placement, or gears, or to steer which ally a buff or debuff lands on, e.g. "〜の演習編成を探索したい", "速度順を〜にしたい", "メモリーを比べて", "ギアで付与先を調整して". Not for combined tactical exercises (複合戦術演習, one to three formations sent in order); use muvluvgg-combined-exercise-search for those.
---

# Search tactical-exercise formations

Run a formation search with the exercise-lab CLI, judge it with paired trials, and report it
the same way every time. Write every message to the user in Japanese; this file is in English
only for the agent.

Follow [references/workflow.md](references/workflow.md): the seven stages, what to settle with the user before
`search init`, when to drop, combine, confirm, and report. The sections below have the same numbers and only add
what is specific to 戦術演習. Read before the first command:

- [references/workflow.md](references/workflow.md): the procedure.
- [references/running-trials.md](references/running-trials.md): servers, labels, budget, rounds,
  `compare`, `inspect`, `notes.md`, and environment changes.
- [references/statistics.md](references/statistics.md): `EXPECTED_DAILY_BEST`, intervals, when to
  drop, confirm, or skip confirmation.

Read when a step points to them:

- [references/domain-rules.md](references/domain-rules.md): speed, gear limits, opening speed
  bonuses, units without a player-data record, trial-number reuse.
- [references/targeting.md](references/targeting.md): which catalog target selectors read a stat,
  and which of them gears can steer.
- [references/config-recipes.md](references/config-recipes.md): evaluation config templates.
- [references/report-template.md](references/report-template.md): the user report and `notes.md`.

The command reference is `tools/exercise-lab/README.md`.

**Axis order:** unit → placement → memory → gear. Search only the axes the user asked for, in this order. A
speed order or a buff target that must hold is a constraint, not an axis: keep it satisfied in every stage.

## 1. 前提確認

Do workflow.md, stage 1, including the pool and the training, before the `search init` below.

- **Rules that a candidate must satisfy**, such as a speed order ("翠蘭 right before 沙耶"), who a buff lands on, or a
  required role, go into the config's `constraints` (config-recipes.md, section E; targeting.md for buff
  targets), so the lab rejects a candidate that breaks one before any trial.
- Points that are often unclear: whether a speed order must hold only at the opening or in every cycle
  (default: opening only, see domain-rules.md), and whether every kind of gear may be used (default: yes;
  gears have no stock).
- The configs use `production` as `defaultTarget`.

Copy the closest template from config-recipes.md to
`tools/exercise-lab/configs/evaluation.<exercise>_<topic>.yaml`, then check the format from the repository root
(`--ignore-path /dev/null` is needed because the configs are gitignored) and create the search from
`tools/exercise-lab/`:

```bash
mise exec -- pnpm exec prettier --check --ignore-path /dev/null tools/exercise-lab/configs/<file>.yaml
mise exec -- uv run exercise-lab search init configs/<file>.yaml
```

Each start candidate is labelled with its formation ID (e.g. `saya-carry-manners`). A start that breaks a
constraint is only warned about: it stays usable as the baseline. A wrong ID, skill, or selector in
`constraints` stops the command; the message lists the selectors that exist.

## 2. 起点の分析

Besides the replay, `search show` on the start lists the opening order and who each stat-ordered selector picks
at the opening (stage 4). `search target-rate` counts who was picked during the battle (stage 5).

## 3. 候補作り

- **Unit, placement, memory, single gears:** take `proposal.operations` from
  `search candidates "$search_dir" --parent <label> --kind <memory|placement|gear|unit>`. It lists every
  valid change of that kind (`--limit`, `--offset` with `nextOffset`), so it also serves to try every option of a slot. When it lists nothing, read
  `rejected` (domain-rules.md, Gears).
- **Speed orders and buff targets:** write the wish as a constraint (stage 1) and let `search stat-plans`
  build the gear operations (below).
- Pass the proposals of the unit and memory axes through `search repair` first: a new unit or
  memory can break the speed order or a buff target.

Write the proposals as in running-trials.md, "Labels and proposals". Stage 4 needs them registered (`search show`), so
register them there ("Register without sending"); stage 5 then takes the same file with `search try`:

```json
[
  {
    "parent": "saya-carry-manners",
    "label": "speed-YJERM",
    "note": "める・エレーナの順を入れ替え",
    "operations": [
      {
        "kind": "setGears",
        "index": 2,
        "gears": [{ "stat": "ACTION_SPEED", "tier": "III", "grade": "A" }]
      }
    ]
  },
  {
    "parent": "saya-carry-manners",
    "label": "mem-koi",
    "note": "1枠目をコイに",
    "operations": [{ "kind": "replaceMemory", "index": 0, "memoryId": "MEM_KOI" }]
  }
]
```

(`setGears` replaces the unit's whole gear list; take it from `search stat-plans` rather than typing
it.)

In the `--dry-run` result, gears in `diff` are the resolved values. A required constraint that is broken
appears in `problems` with the real order or target; `constraints` lists the result of each one.

### Gear plans for a speed order or a buff target

`search stat-plans` lists the gear changes that satisfy every required `statOrder` and `targeting`
constraint of the config, fewest changes first. Each plan is already checked with the engine's
opening preview; do not compute speeds or stats yourself.

```bash
mise exec -- uv run exercise-lab search stat-plans "$search_dir" --parent saya-carry-manners \
  --removable UNIT_JUNKA_CHILDHOOD=CRITICAL_DAMAGE_BONUS:II-C,AFFINITY_BONUS:II-A \
  --label-prefix speed --proposals-out "$search_dir/work/speed-proposals.json"
mise exec -- uv run exercise-lab search propose "$search_dir" "$search_dir/work/speed-proposals.json"
```

- Only gears of the stats named by the constraints move (`--stat` narrows them), only on
  `gear.adjustableUnitIds`. Any gear kind that `gear` allows is used, whether or not the player
  data has it (gears have no stock), up to 3 of the same stat per unit.
- `--removable UNIT=STAT:III-A,...` lists the other gears a full unit may give up, in order. Ask
  the user before listing a gear they did not mention. When no plan is found and the unit that
  falls short has no free slot, this is the first thing to ask about.
- One plan is listed per opening order and target; the best ones come first (`--limit`, default
  10; `ほかにも案がある` means there are more). `--max-edits` caps the changed gears.
- The file from `--proposals-out` goes to `search propose` unchanged. To register only some plans,
  delete the other entries. Give a plan a telling label later with `search label`.
- The loss of damage is not estimated. Prefer plans that touch the carry less, and let the trials
  decide.
- `満たせない:` (exit code `1`) says why: the unit and how much its stat falls short, the constraints
  that cannot hold together, or that `--max-edits` is too small. Tell the user the reason and ask
  which constraint may give way.
- `調べ切れていない:` means the search stopped early (`--time-limit`, default 60 seconds) or its estimate
  disagreed with the engine's preview: the list may miss better plans, and an empty list does not
  prove that none exists.

### Repair proposals broken by a unit or memory change

Changing a unit or a memory often breaks the speed order or a buff target, because a new unit comes
with its own speed and its recorded gears. Write the proposals without thinking about the gears,
then pass the whole file through `search repair` before `search propose`:

```bash
mise exec -- uv run exercise-lab search repair "$search_dir" "$search_dir/work/unit-proposals.json" \
  --removable UNIT_JUNKA_CHILDHOOD=CRITICAL_DAMAGE_BONUS:II-C \
  --proposals-out "$search_dir/work/unit-repaired.json"
mise exec -- uv run exercise-lab search propose "$search_dir" "$search_dir/work/unit-repaired.json"
```

- It fixes required `statOrder` and `targeting` constraints with the fewest gear changes. It never
  changes units, placement, or memories, and registers nothing.
- `直す必要なし` (`OK`) keeps the proposal as it is; `直した` (`REPAIRED`) appends `setGears`;
  `直せない` (`UNREPAIRABLE`, exit code `1`) says what is left and why. The output file holds only
  the first two, with their labels and notes.
- Read the changed gears and the order before and after. The score difference of a repaired candidate
  mixes the new unit or memory with the gear changes: say so in the report, and note when a
  gear the proposal had written was changed (`元の案から変えた`).
- Ask the user before listing a gear in `--removable`, as for `search stat-plans`.
- For an `UNREPAIRABLE` proposal, tell the user the reason; drop it, or ask which constraint or gear may
  give way. `調べ切れていない` does not prove that no repair exists: raise `--time-limit`.

## 4. 事前確認

Run `search show` on the parent and the new candidates. It builds the same input as a round and
asks the engine for the board just before the first action, without fighting, so it costs no
trials:

```bash
mise exec -- uv run exercise-lab search show "$search_dir" saya-carry-manners speed-YJERM mem-koi
```

For each candidate, check:

- **制約:** every constraint of the config: `満たす`, `違反`, `対象外` (its owner is not in the
  formation) or `判定なし` (decided by the trigger), with the real order or target and the margin.
  `search propose` and `search round` already refuse a broken required constraint, so read this
  table for thin margins and for the `（任意）` ones.
- **はじめの行動順:** the opening order (engine speed and floored speed).
- **能力値で対象を選ぶ指定の付与先:** who each stat-ordered selector picks at the start
  (targeting.md).
- **ギアの出どころ:** `候補の上書き` only on the units the candidate meant to change, plus those whose
  gears are written in the start formation;
  `手持ちデータ`, `設定の補い` (`trainingOverrides`) or `既定値（記録なし）` elsewhere.
- **手持ちデータから変えるギア:** per unit, the gears to take off and put on, starting from the
  player data (domain-rules.md, Gears). No table means every unit keeps its recorded gears.
- **Notes:** units without a record, allies whose floored speeds tie (`FLOORED_SPEED_TIE`), and
  selectors resolved only by their trigger.

Do not send a candidate whose order, target, or gears miss the aim. Build a replacement,
register it under a new label, and check it again. Report a tie or a missing record to the user.

A round that contains a candidate (other than a start) breaking a required constraint sends
nothing and exits with `1`.

## 5. ふるい分け

When the config has `targeting` constraints, or the aim is who a buff lands on, count who was really
picked during the battle before adopting a candidate:

```bash
mise exec -- uv run exercise-lab search target-rate "$search_dir" \
  --candidate saya-carry-manners --candidate speed-YJERM --phase screening
```

- Count only the top candidates and the baseline, never the whole search: each trial (8 per candidate by
  default) is replayed one by one. It costs no trial budget, and a counted trial is not replayed again.
- `compare` then shows `付与先一致率` for the counted candidates, e.g. `meru-ps2: 92%（131/143、8試行）`. It covers
  only the replayed trials, so always quote the counts and the number of trials with it.
- When a note says trials were replayed in another environment, only the score is known to match the
  original trial, not the picked targets. Pass the note on with the rate.
- A low rate does not drop a candidate by itself: the score decides. When the rate of a wanted target is
  low, follow "Check the target during the battle" in targeting.md.

## 6. 組み合わせと確認

```bash
mise exec -- uv run exercise-lab search combine "$search_dir" --base saya-carry-manners \
  --axis speed-YMEJR,speed-YMJER,saya-carry-manners --axis mem-koi,mem-praised,saya-carry-manners \
  --proposals-out "$search_dir/work/combine.json"
```

- Changes conflict when they touch the same memory slot, unit slot, placement, unit order, or gears in different ways,
  when one removes a unit the other changes, or when a memory, unit, or position would appear twice.
- It repairs broken constraints with gears itself; no separate `search repair` run is needed. `直した`
  (`REPAIRED`), `直せない` (`UNREPAIRABLE`), `--removable`, `--max-edits`, and `--time-limit` mean the same as there.
  Say in the report which gears were changed to repair a combination: its score mixes their effect too.

## 7. 報告と記録

- Report with report-template.md. `search report` also writes the target rates of the candidates counted with
  `search target-rate`.
- An exported formation is one file, `<id>.yaml`; the ID becomes the label of the start in the next search. Only
  the units whose gears differ from the player data carry `gears`; everything else still follows the player data.
  `notes` lists what the next config must repeat in `trainingOverrides`.
- Gear limits of the next config (`gear.mode`, `adjustableUnitIds`, `allowedStats`, ...) apply to what
  changes from the start, so the exported gears are fine even with `gear.mode: FIXED`.

## Ask or decide

In addition to workflow.md: ask before giving up a non-speed gear (`--removable`).
