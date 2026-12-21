---
name: muvluvgg-exercise-search
description: Search and compare tactical-exercise (戦術演習) formations for the muvluvgg_battle_simulator repository with exercise-lab. Use when the user asks to search or compare exercise formations, or to tune speed order, memories, units, placement, or gears, or to steer which ally a buff or debuff lands on, e.g. "〜の演習編成を探索したい", "速度順を〜にしたい", "メモリーを比べて", "ギアで付与先を調整して".
---

# Search tactical-exercise formations

Run a formation search with the exercise-lab CLI, judge it with paired trials, and report it
the same way every time. Write every message to the user in Japanese; this file is in English
only for the agent.

Read the references when the step points to them:

- [references/domain-rules.md](references/domain-rules.md): speed, gear limits, opening speed
  bonuses, units without a player-data record, trial-number reuse.
- [references/statistics.md](references/statistics.md): `EXPECTED_DAILY_BEST`, intervals, when to
  drop, confirm, or skip confirmation.
- [references/targeting.md](references/targeting.md): which catalog target selectors read a stat,
  and which of them gears can steer.
- [references/config-recipes.md](references/config-recipes.md): evaluation config templates.
- [references/report-template.md](references/report-template.md): the user report and `notes.md`.

The general orchestration guide is `tools/exercise-lab/ORCHESTRATION.md`, and the command
reference is `tools/exercise-lab/README.md`. This skill narrows them to one fixed procedure.

## 1. Check the prerequisites

- Run every lab command as `mise exec -- uv run exercise-lab ...` from `tools/exercise-lab/`
  (config paths in the configs are relative to it).
- The access key reaches the CLI as `MLGG_LAB_ACCESS_KEY` from `mise.local.toml`. Never put the key
  in a command or in the conversation, never pass `--access-key`, and never read or print
  `mise.local.toml`.
- `tools/data/` (formation library, player data, searches) and
  `tools/exercise-lab/configs/*.yaml` are gitignored personal data. Read them; do not commit them.
- Check memory for an earlier search of the same exercise and reuse its rules and results.

## 2. Restate the request

Split the request into three parts and restate it to the user in one to three lines:

- **Fixed:** what must not change (units, placement, memories, a unit's gears, ...).
- **Axes:** what is searched (unit, placement, memory, speed order, gear, buff target).
- **Constraints:** rules a candidate must satisfy that the config cannot express, such as a
  speed order ("翠蘭 right before 沙耶").

Ask about every point that can be read two ways before going on, for example whether a speed
order must hold only at the opening or in every cycle (default: opening only, see
domain-rules.md), or whether gears may move from units outside the formation (default: yes).

## 3. Write the config

Copy the closest template from `config-recipes.md` to
`tools/exercise-lab/configs/evaluation.<exercise>_<topic>.yaml`. Write the constraints the
config cannot express as comments in it. Then check the format:

```bash
mise exec -- pnpm exec prettier --check --ignore-path /dev/null tools/exercise-lab/configs/<file>.yaml
```

(`--ignore-path /dev/null` is needed because the configs are gitignored and Prettier skips
ignored files otherwise.) Ask before editing a formation file in
`tools/data/inputs/formations/`; create a new one instead when the start must differ.

## 4. Initialize

```bash
mise exec -- uv run exercise-lab search init configs/<file>.yaml
```

Record `searchDir` and each `initialCandidates[].candidateId`. Always tell the user every entry of
`warnings`; a unit with no player-data record is evaluated at the link level, LR+5, with no gears,
which can change the result.

## 5. Build candidates

- Take `proposal` objects from
  `search candidates "$search_dir" --parent <id> --kind <memory|placement|gear|unit>` and put them
  in the round instruction's `proposals`.
- For speed orders, run `scripts/speed_plans.py` (usage below) and turn each plan's
  `operations` into a proposal (`{"parentId": <start candidate>, "operations": [...]}`).
- For buff targets, see `targeting.md`; build gear proposals that move the chosen stat.
- Verify the opening order of every new speed or target candidate before spending trials:
  evaluate it in the first round, then run `inspect … --run-index 0 --view opening-order` and
  read the order (the opening order, after opening bonuses). `speed_plans.py` copies the
  engine's gear table, so its output is a plan, not proof. Drop and replace a candidate whose
  queue disagrees.

```bash
mise exec -- uv run python ../../.claude/skills/muvluvgg-exercise-search/scripts/speed_plans.py \
  --unit E=UNIT_ELENA_MOODMAKER --unit J=UNIT_JUNKA_CHILDHOOD --unit M=UNIT_MERU_BESIDE \
  --unit Y=UNIT_SAYA_BUNNY --unit R=UNIT_SUIRAN_CHAOS \
  --fixed Y --require RY --require RMY \
  --drop J=CRITICAL_DAMAGE_BONUS:II-C,AFFINITY_BONUS:II-A \
  --memory MEM_DONT_SCORCH_ME --memory MEM_OJOSAMA_MANNERS
```

- `--unit SYM=ID` in the candidate's unit order (this order is the `setGears` index).
- `--fixed` keeps a unit's gears; `--require` is a cyclic run that must appear (repeat = OR);
  `--order` asks for exact orders instead.
- `--memory` lists the formation's memories in slot order; ally speed bonuses at battle start
  are read from `apps/api/catalog-src`. An unsupported effect stops the script: leave that
  memory out and pass `--bonus SYM=N` (also for opening passive skills).
- `--drop` lists the non-speed gears a full unit may give up, in order. Ask the user before
  dropping a non-speed gear they did not mention.
- Output: one plan per order, fewest gear edits first; `speeds` are floored, `openingSpeeds`
  include the bonuses. `warnings` repeats units without a record and the bonuses applied.
- Delete this script and use the lab command once ELAB-012 lands.

## 6. Screen

Send the screening round with 32 trials per candidate (`runIndices` 0–31 or `"runs": 32`) and
the baseline on the same indices:

```bash
mise exec -- uv run exercise-lab search round "$search_dir" work/<round-id>.json
```

Save each instruction as `work/<round-id>.json` in the search directory. Run the command in the
background and wait for it to finish; do not poll. Exit code `2` means it stopped unfinished:
check `search status "$search_dir"` and continue with `search resume`. `"runs": N` means
trials 0 to N−1 for every candidate in the round: already-evaluated trials are reused and only
the missing ones are sent, so put the baseline and all new candidates in one round with the
same `runs` (e.g. baseline done on 0–31 plus new candidates with `"runs": 32` sends only the new
ones). Check the cost first with `search round --dry-run` (`execution.plannedRuns`). After a
real round, `execution.sentRuns` is what was actually sent (retries included). A round whose
candidates are all complete sends nothing and ends with `ALREADY_COMPLETE`.

## 7. Judge

Compare with `compare "$search_dir" --baseline <id> --candidate <id> ... --phase screening --json`
and apply `statistics.md`:

- Drop a candidate whose whole 95% interval of the objective difference is negative.
- Send the top three and the baseline to confirmation: `phase: confirmation`, the config's
  `confirmationSeed`, 96 paired trials.
- Skip confirmation only when the difference is obviously large (see statistics.md), and say
  in the report that it was skipped and why.

For multi-axis searches, follow the standard sequence below before confirming.

To explain a difference, replay a few trials with the baseline instead of writing a script:
`inspect "$search_dir" --candidate <id> --baseline <id> --run-index 0 --run-index 1 --view
damage-by-unit` (or `damage-by-skill`; `--format markdown` for `notes.md`). It lists each
unit's or skill's score, share, the baseline's, and the difference.

## 8. Record

Write `notes.md` in the search directory as in `report-template.md`, then save the conclusion
and any rule the user decided as a project memory (link it to earlier searches of the same
exercise).

## 9. Report

Report in Japanese using `report-template.md`.

## Standard sequence for a multi-axis search

1. Search the axes in the order unit → placement → memory → stats (gears). Carry the top two or
   three of each stage as the starts of the next.
2. After each stage, restore the constraints (for example re-plan the speed order with
   `speed_plans.py`), because a new unit or memory can break them.
3. Finally, test the cross-axis combinations of the survivors in one round on common trials.

## Ask or decide

- **Ask the user:** when the budget may run out (`budget.availableForScreening` too small for the
  planned rounds), when a constraint can be read two ways, before editing a start formation file,
  before giving up a non-speed gear or changing a unit the user called fixed.
- **Decide yourself:** seed names, how to split rounds, what to do with candidates that cannot be
  separated (keep the cheaper or the one closer to the start, and say so in the report).
