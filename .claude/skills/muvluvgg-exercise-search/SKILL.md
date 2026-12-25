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
- The config lists named servers under `execution.api.targets`. Commands use `defaultTarget`; add
  `--target local` (or `--target production`) to any command that calls the API to pick another for
  that run. An unfinished round can be resumed on another target: only the missing trials are sent.
  Switch when the user asks, or tell them when you do. Searches created with a plain `baseUrl`
  reject `--target`; run them without it.
- `tools/data/` (formation library, player data, searches) and
  `tools/exercise-lab/configs/*.yaml` are gitignored personal data. Read them; do not commit them.
- Check memory for an earlier search of the same exercise and reuse its rules and results.

## 2. Restate the request

Split the request into three parts and restate it to the user in one to three lines:

- **Fixed:** what must not change (units, placement, memories, a unit's gears, ...).
- **Axes:** what is searched (unit, placement, memory, speed order, gear, buff target).
- **Constraints:** rules every candidate must satisfy, such as a speed order ("翠蘭 right before
  沙耶"), who a buff lands on, or a required role. They go into the config's `constraints`.

Ask about every point that can be read two ways before going on, for example whether a speed
order must hold only at the opening or in every cycle (default: opening only, see
domain-rules.md), or whether every kind of gear may be used (default: yes; gears have no stock).

## 3. Write the config

Copy the closest template from `config-recipes.md` to
`tools/exercise-lab/configs/evaluation.<exercise>_<topic>.yaml`. Write every constraint of the
request in `constraints` (config-recipes.md, section E; targeting.md for buff targets), so the lab
rejects a candidate that breaks one before any trial. Constraints cannot be added after
`search init`. Then check the format:

```bash
mise exec -- pnpm exec prettier --check --ignore-path /dev/null tools/exercise-lab/configs/<file>.yaml
```

(`--ignore-path /dev/null` is needed because the configs are gitignored and Prettier skips
ignored files otherwise.) Ask before editing a formation file in
`tools/data/inputs/formations/`; create a new one instead when the start must differ. To start from the
adopted candidate of an earlier search, export it first (section 9) and name the new formation in `starts`.

## 4. Initialize

```bash
mise exec -- uv run exercise-lab search init configs/<file>.yaml
```

Record `searchDir`. Each start candidate is labelled with its formation ID (e.g.
`saya-carry-manners`); use that label wherever a candidate is named. Always tell the user every
entry of `warnings`; a unit with no player-data record is evaluated at the link level, LR+5,
with no gears, which can change the result. A start that breaks a constraint is only warned about:
it stays usable as the baseline. A wrong ID, skill, or selector in `constraints` stops the command;
the message lists the selectors that exist.

## 5. Build candidates

Register every candidate with `search propose` and a label before any trial is sent. Labels
replace candidate IDs in `search show`, the round instruction (`candidateIds`,
`proposals[].parentId`), `compare`, and `inspect`. Use short ASCII-or-Japanese names that say
what changed (`speed-YJERM`, `mem-koi`, `新A`); they must be unique in the search and must not
start with `c-`.

- **Memory, placement, gear, unit moves:** take `proposal.operations` from
  `search candidates "$search_dir" --parent <label> --kind <memory|placement|gear|unit>`. When it
  lists nothing, read `rejected` (domain-rules.md, Gears).
- **Speed orders and buff targets:** write the wish as a constraint (section 3) and let
  `search stat-plans` build the gear operations (below).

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

### Combine changes from different axes

When changes of different axes (speed order, memory, unit, placement) each did well, do not write their
combinations by hand. Name the registered candidates per axis and let `search combine` build every
combination of one candidate from each axis:

```bash
mise exec -- uv run exercise-lab search combine "$search_dir" --base saya-carry-manners \
  --axis speed-YMEJR,speed-YMJER,saya-carry-manners --axis mem-koi,mem-praised,saya-carry-manners \
  --proposals-out "$search_dir/work/combine.json"
mise exec -- uv run exercise-lab search propose "$search_dir" "$search_dir/work/combine.json"
```

- The change of each candidate is its difference from `--base`. Writing the base in an axis means "leave
  this axis alone"; without it, every combination changes that axis.
- `衝突` (`CONFLICT`): two candidates change the same memory slot, unit slot, placement, unit order, or gears
  in different ways, one removes a unit the other changes, or a memory, unit, or position would appear
  twice. The combination is not built. Decide which change matters more, or write that one by hand.
- `直した` (`REPAIRED`) and `直せない` (`UNREPAIRABLE`) mean the same as in `search repair`, and so do
  `--removable`, `--max-edits`, and `--time-limit`. No separate `search repair` run is needed. Say in the
  report which gears were changed to repair a combination: its score mixes their effect too.
- `登録済み` (`REGISTERED`) shows the existing label and its finished trials, and `ほかの組と同じ`
  (`DUPLICATE`) an earlier combination with the same formation. Neither is in the output file.
- Exit code `1` means some combinations conflict or cannot be repaired; the output file still holds the
  usable ones, labelled `<label>+<label>` (or `combine-<n>` when that name is too long or taken).
- More than `--limit` combinations (default 100) stops before anything is built. Cut the axes to the
  best few candidates before raising it, and check the trial budget with `search plan --proposals`
  (section 7) before registering the output file.

### Register the candidates

Write the proposals as a JSON array (one object per candidate) in
`$search_dir/work/<name>-proposals.json`, then check them without registering:

```bash
mise exec -- uv run exercise-lab search propose "$search_dir" "$search_dir/work/<name>-proposals.json" --dry-run
```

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

Read each entry: `status` must be `DRY_RUN`, `problems` empty, and `diff` must show only the
intended change (gears in `diff` are the resolved values). A required constraint that is broken
appears in `problems` with the real order or target; `constraints` lists the result of each one. Fix or drop any entry with problems,
then run the same command without `--dry-run`. Exit code `1` means at least one entry was
`REJECTED`: that entry is not saved, but the valid entries of the same input are, so fix and send
only the rejected ones. `ALREADY_REGISTERED` means the same candidate exists (the label was added
to it). To move a label later, use `search label "$search_dir" <id> <label>`.

## 6. Check candidates before trials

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

## 7. Screen

Before building many candidates, and again before every round, check that the first pass and the
confirmation after it fit the budget:

```bash
mise exec -- uv run exercise-lab search plan "$search_dir" --candidate saya-carry-manners \
  --candidate speed-YJERM --candidate mem-koi --runs 32
```

- Always name the baseline with `--candidate`; it is not added by itself. For proposals not registered
  yet add `--proposals <file>`, and for candidates not written yet `--count <n>`. It calls no API and
  sends nothing.
- `送る` is what `search round` would send for the same candidates and `runs`. `確認試行` is the most the
  confirmation can need, with the trials already finished taken off.
- `不足` (exit code `1`): `収めるには` gives the two ways to fit: how many candidates from the top of the list
  at the same `runs`, or how many `runs` for the same candidates. Drop the weakest candidates or cut the
  axes before cutting `runs`: fewer trials widen every interval. When neither fits, tell the user: the budget of a search cannot
  be raised after `search init`.
- `見分けられる差の目安` is about the smallest difference the trials can tell apart (the half width of the
  95% interval). When the gain you look for is smaller, more candidates will not help: test fewer
  candidates with more trials. It is a guide, not a pass mark.
- Tell the user `所要時間の目安` before a long round.

Send the screening round with 32 trials per candidate and the baseline on the same trials, naming
candidates by label:

```json
{
  "id": "speed-01",
  "phase": "screening",
  "candidateIds": ["saya-carry-manners", "speed-YJERM", "mem-koi"],
  "runs": 32
}
```

```bash
mise exec -- uv run exercise-lab search round "$search_dir" "$search_dir/work/speed-01.json"
```

When the round has many candidates and some are likely to be clearly worse than the baseline, let the lab
stop those early. The instruction file is the same; the baseline must be in it:

```bash
mise exec -- uv run exercise-lab search round "$search_dir" "$search_dir/work/speed-01.json" \
  --until-separated --baseline saya-carry-manners
```

- It judges at 8 and 16 trials and drops a candidate only when the whole 99% interval of the objective
  difference is below zero (statistics.md). Everything else, including a candidate that looks far better,
  runs to `runs`. Screening only; confirmation always runs its fixed number.
- The budget is checked for the case where nothing is dropped, so `search plan` and `--dry-run` show the most
  it can send. What was not sent stays in the budget.
- Each checkpoint is its own round (`speed-01-8`, `speed-01-16`, `speed-01-32`). When it stops unfinished, run
  `search resume` and then **send the same instruction again**: `resume` finishes only the open checkpoint.
- Read `execution.untilSeparated`: `stopped` (which candidate, at how many trials, the difference and its 99%
  interval) and `skippedRuns`. Tell the user which candidates were stopped and when.
- To look at a stopped candidate after all, send an ordinary `search round` with the full `runs`; it continues
  from the trials already done.

A round that contains a candidate (other than a start) breaking a required constraint sends
nothing and exits with `1`.

Save each instruction as `$search_dir/work/<round-id>.json`. Run the round in the background and
wait for it to finish; do not poll. Exit code `2` means it stopped unfinished: check
`search status "$search_dir"` and continue with `search resume`. `"runs": N` means trials 0 to
N−1 for every candidate in the round: already-evaluated trials are reused and only the missing
ones are sent, so put the baseline and all new candidates in one round with the same `runs`
(e.g. baseline done on 0–31 plus new candidates with `"runs": 32` sends only the new ones). After
the round, `execution.sentRuns` is what was actually sent (retries included). A round whose
candidates are all complete sends nothing and ends with `ALREADY_COMPLETE`. Do not relabel a
candidate between resending the same round `id`.

## 8. Judge

Compare by label; the table is the default and is what to read:

```bash
mise exec -- uv run exercise-lab compare "$search_dir" --baseline saya-carry-manners \
  --candidate speed-YJERM --candidate mem-koi --phase screening
```

Columns: 案 (label), 試行 (paired trials), 5戦ベスト期待値, 差 and 95%区間 against the baseline,
1戦平均の差, and 判定 (`上` / `下` / `判別不能`). 差, 95%区間 and 判定 always describe the expected
best, whatever the objective. When the objective is the expected best (`EXPECTED_DAILY_BEST`, the
default), apply `statistics.md` to the table:

- Drop a candidate whose whole 95% interval of the objective difference is negative (判定 `下`).
  `下（8戦で打ち切り）` and `打ち切り（8戦の1戦平均が下）` were already dropped by `--until-separated` (the second
  form names the metric and trials behind the drop when 判定 alone would not show it). With
  `上（<label> との比較で打ち切り: …）` the drop was against that other baseline, not the one of this table: the
  word before the parenthesis is the verdict here. Their trial counts can
  differ from the others, so never rank them by 期待値 or 差.
- Send the top three and the baseline to confirmation: `phase: confirmation`, the config's
  `confirmationSeed`, 96 paired trials.
- Skip confirmation only when the difference is obviously large (see statistics.md), and say
  in the report that it was skipped and why.

When the user asked for the mean (`objective.metric: MEAN_SCORE`), do not drop, rank, or
confirm by the table: a candidate can raise the mean while lowering the expected best, and the
table would mark it `下`. Read the mean difference and its interval from JSON (`rankedBy` is
`meanScore` and the comparisons are already sorted by it):

```bash
mise exec -- uv run exercise-lab compare "$search_dir" --baseline saya-carry-manners \
  --candidate speed-YJERM --candidate mem-koi --phase screening --format json \
  | jq -r '.comparisons[] | [.candidateId, .pairedRuns, .meanScore.delta,
      (.meanScore.confidenceInterval95 // [] | map(tostring) | join(" 〜 "))] | @tsv'
```

Apply the same rules to `meanScore`: drop a candidate whose whole interval is below zero, send
the top three by `meanScore.delta` to confirmation, and adopt the largest difference whose
interval is above zero. In the report, give the mean difference with its interval as the
result and the table's expected-best columns only as reference. Map `candidateId` to labels
with the table or `search show`.

Do not copy the table into `notes.md`; `search report` writes it there (section 9). Use `--format json`
only when a value the table does not show is needed (representative trials, `expectedBest` details).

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

For multi-axis searches, follow the standard sequence below before confirming.

To explain a difference, replay a few trials with the baseline instead of writing a script:

```bash
mise exec -- uv run exercise-lab inspect "$search_dir" --candidate speed-YJERM \
  --baseline saya-carry-manners --run-index 0 --run-index 1 --view damage-by-skill
```

`--view damage-by-unit` lists each unit's score, `damage-by-skill` each skill's (PS skills by
name, damage over time as `継続ダメージ（<unit>）`), with share, the baseline's, and the
difference; `opening-order` shows the opening queue of the replayed trial. Add
`--format markdown` for `notes.md`.

## 9. Record

Let `search report` write the results into `notes.md` in the search directory, after every round and
again before the final report:

```bash
mise exec -- uv run exercise-lab search report "$search_dir" --baseline saya-carry-manners
```

- It rewrites only the part between `<!-- report:begin -->` and `<!-- report:end -->` (settings, candidates with
  their changes, rounds, both comparisons, target rates, budget) and creates the file when there is none. Never
  edit that part by hand: the next run replaces it.
- Write the judgment outside the markers, as in `report-template.md`: rules, the start, why each round was
  sent, what the logs showed, the adopted candidate, what to try next. Quote numbers from the generated part.
- An error about the markers means `notes.md` was written by hand. Put the two marker lines where the results
  should go and run it again; do not write the marker text anywhere else in the file.
- `途中の結果` at the top means trials are missing: finish them with `search resume` before you conclude.
- The comparison keeps the top `--top` candidates (default 20) and every confirmed one. Give important
  candidates a label first, or the tables show only the start of their ID.
- It calls no API and never changes the search. `--dry-run` prints the part without writing it.

Then save the conclusion and any rule the user decided as a project memory (link it to earlier searches
of the same exercise).

When the adopted candidate will be the start of another search (the next exercise, or the next stage),
offer to export it to the formation library with its gear changes, and do it once the user agrees:

```bash
mise exec -- uv run exercise-lab search export-formation "$search_dir" speed-YJERM \
  --as saya-carry-fast --note "オルガ演習の採用案"
```

- Name the formation for what it is; the ID becomes the label of the start in the next search. Add
  `--dry-run` first to show the user the file.
- Only the units whose gears differ from the player data carry `gears`; everything else still follows the
  player data. Tell the user every entry of `notes`: it lists what the next config must repeat in
  `trainingOverrides`.
- It never overwrites. `ALREADY_REGISTERED` means the same formation is already there; on a conflict pick
  another ID instead of editing the existing file.
- Gear limits of the next config (`gear.mode`, `adjustableUnitIds`, `allowedStats`, ...) apply to what
  changes from the start, so the exported gears are fine even with `gear.mode: FIXED`.

## 10. Report

Report in Japanese using `report-template.md`.

## Standard sequence for a multi-axis search

1. Search the axes in the order unit → placement → memory → stats (gears). Carry the top two or
   three of each stage as the starts of the next.
2. Pass the proposals of the unit, placement, and memory stages through `search repair` before
   `search propose`: a new unit or memory can break the speed order or a buff target.
   When the gears themselves are the axis, use `search stat-plans --parent <label>` to list several
   plans instead.
3. Finally, build the cross-axis combinations of the survivors with `search combine` (it repairs them
   itself) and test them in one round on common trials.

## Ask or decide

- **Ask the user:** when the budget may run out (`search plan` reports `不足` and cutting
  candidates or trials would change what was asked), when a constraint can be read two ways, before
  editing a start formation file, before giving up a non-speed gear or changing a unit the user called
  fixed.
- **Decide yourself:** seed names, labels, how to split rounds, what to do with candidates that cannot be
  separated (keep the cheaper or the one closer to the start, and say so in the report).

## When the server environment changes

Every search pins the environment (`catalogRevision`, `engineRevision`,
`seedDerivationVersion`) of its first round. The engine revision is the last commit that changed
`apps/api/src`, so a pod restart or a UI-only release does not change it; an engine or catalog
release does.

- `search show` and `inspect` still work: they try the recorded environment, then switch to the
  current server's and say so in a note (`inspect` prints it under the table, or on stderr
  without `--view`). `inspect` still checks the replay against the saved result and stops if
  they differ, and refuses to replay when `seedDerivationVersion` changed.
- A round stops with `ENVIRONMENT_MISMATCH` (`EVALUATION_STOPPED`). Trials from different
  environments are never mixed. The detail names the target and the versions that differ. If another
  target still runs the recorded versions, `search resume "$search_dir" --target <name>` finishes the
  round there. Otherwise tell the user, then start a new search with the same config
  (`search init`) and evaluate the baseline again; do not compare across the two searches.
