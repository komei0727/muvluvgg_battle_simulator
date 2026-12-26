# Running trials

Shared by `muvluvgg-exercise-search` (戦術演習) and `muvluvgg-combined-exercise-search`
(複合戦術演習). How to use the commands: reach the servers, write and try proposals, check the budget, send rounds, read
`compare`, look into a battle, and write the results down. When to do what is in [workflow.md](workflow.md).
`<baseline>`, `<candidate>` stand for labels.

## Prerequisites

- Run every lab command as `mise exec -- uv run exercise-lab ...` from `tools/exercise-lab/`
  (paths in the configs are relative to the config file).
- The access key reaches the CLI as `MLGG_LAB_ACCESS_KEY` from `mise.local.toml`. Never put the key
  in a command or in the conversation, never pass `--access-key`, and never read or print
  `mise.local.toml`.
- `tools/data/` (formation library, player data, searches) and
  `tools/exercise-lab/configs/*.yaml` are gitignored personal data. Read them; do not commit them.
  A new git worktree does not have them.

## Servers

The config lists named servers under `execution.api.targets`. Commands use `defaultTarget`; add
`--target local` (or `--target production`) to any command that calls the API to pick another for
that run. Trials do not depend on the server, so targets that run the same versions can be mixed,
and an unfinished round can be resumed on another target: only the missing trials are sent. Switch
when the user asks, or tell them when you do. Searches created with a plain `baseUrl` reject
`--target`; run them without it.

### Start and stop the local API

1. Check whether something already answers, and which catalog it serves:

   ```bash
   lsof -nP -iTCP:3000 -sTCP:LISTEN
   mise exec -- uv run exercise-lab units --grep コトハ --base-url http://localhost:3000
   ```

   When it answers, use it as it is and never stop it: it belongs to the user or to another session.

2. When nothing listens, start it from the repository root as a background task, and wait until the
   `units` command above answers:

   ```bash
   mise run dev
   ```

   When port 3000 is taken by something else, start on another port (`PORT=3100 mise run dev`) and
   write that `baseUrl` in the config before `search init`; targets cannot be changed afterwards.

3. When the search is over, stop **only the task you started**, through that task. Never kill by port
   or process name. Tell the user when you leave a server of yours running.

The engine revision of a local server is the last commit that changed `apps/api/src` in its checkout,
with a mark when that folder has uncommitted changes. A mismatch with production therefore usually
means that the checkout is ahead of or behind the deployed version.

## Labels and proposals

Give every candidate a label. Labels replace candidate IDs in every command and in the round instruction. Use
short names that say what changed; they must be unique in the search and must not start with `c-`.

Write the proposals as a JSON array in `$search_dir/work/<name>-proposals.json`, one object per candidate: `parent`,
`label`, `note`, and **one** way to say the change:

- `operations`: the steps from the parent. Best for one or two changes.
- the whole formation after the change: `formation` (戦術演習), or `formations` with only the formations that change
  (複合戦術演習). Best when several slots change, because there is no `index` to count:

  ```json
  {
    "parent": "<baseline>",
    "label": "team-b",
    "formation": {
      "units": [
        { "unitDefinitionId": "UNIT_SAYA_BUNNY", "position": { "column": 1, "row": "REAR" } },
        { "unitDefinitionId": "UNIT_SHIRANA_LUCKY", "position": { "column": 0, "row": "FRONT" } }
      ],
      "memoryDefinitionIds": ["MEM_KOI", "MEM_HEART_COLOR"]
    }
  }
  ```

  Write every unit and memory, as many as the parent has. A unit without `gears` keeps the parent's gears when the parent
  has it, and wears its recorded gears otherwise. Both ways give the same candidate and the same refusals.

## Try a set of proposals

`search try` takes the proposals file from the check to the comparison table in one command. Use it for every screening:

```bash
mise exec -- uv run exercise-lab search try "$search_dir" "$search_dir/work/<name>-proposals.json" \
  --baseline <baseline> --round-id round-01 --runs 32 --until-separated --dry-run
```

- With `--dry-run` it checks the proposals and the budget and saves nothing. Add `--format json` and read
  `proposals[].diff`: it must show only the intended change. Then run the same command without `--dry-run`, in the
  background, and wait for it to finish; do not poll.
- The baseline joins the round by itself. Add candidates that are already registered with `--candidate <label>`; with
  those alone, leave the file out. Trials already done are reused.
- Exit code `1` before sending means that nothing was registered or sent. Either a proposal was refused (fix it, or drop
  it with `--skip-rejected`), or the budget is short: `収めるには` says how far to cut ("Check the budget").
- `--until-separated` drops clearly worse candidates early ("Stop clearly worse candidates early").
- Exit code `2` (or `130`) means it stopped in the middle: `search resume`, then **the same command again**. It registers nothing twice
  and goes on to the comparison. Use a new `--round-id` when the proposals, `--runs`, or `--baseline` change.
- Below the table it lists what was left out and why, what was dropped early, the trials sent, and the budget left. Read the table as in
  "Read the comparison".

The commands behind it, below, are for the confirmation, for a round that stopped, and for checks that need a
registered candidate before any trial (`search show`).

## Register without sending

Check, then register by running the same command without `--dry-run`:

```bash
mise exec -- uv run exercise-lab search propose "$search_dir" "$search_dir/work/<name>-proposals.json" --dry-run
```

Read each entry: `status` must be `DRY_RUN`, `problems` empty, and `diff` must show only the intended
change. Fix or drop any entry with problems, then run the same command without `--dry-run`. Exit code
`1` means at least one entry was `REJECTED`: that entry is not saved, but the valid entries of the same
input are, so fix and send only the rejected ones. `ALREADY_REGISTERED` means the same candidate exists
(the label was added to it). To move a label later, use `search label "$search_dir" <id> <label>`.

## Check the budget

`search try` makes this check itself. Use `search plan` before building many candidates, and before the confirmation:

```bash
mise exec -- uv run exercise-lab search plan "$search_dir" --candidate <baseline> \
  --candidate <candidate> --runs 32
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

## Send a round

Screening goes through `search try`. For the confirmation, name the candidates by label and put the baseline in the same round:

```json
{
  "id": "confirm-01",
  "phase": "confirmation",
  "candidateIds": ["<baseline>", "<candidate>"],
  "runs": 96
}
```

```bash
mise exec -- uv run exercise-lab search round "$search_dir" "$search_dir/work/confirm-01.json"
```

- Save each instruction as `$search_dir/work/<round-id>.json`. Run the round in the background and wait
  for it to finish; do not poll.
- `"runs": N` means trials 0 to N−1 for every candidate in the round: already-evaluated trials are
  reused and only the missing ones are sent, so put the baseline and all new candidates in one round
  with the same `runs` (e.g. baseline done on 0–31 plus new candidates with `"runs": 32` sends only the
  new ones). After the round, `execution.sentRuns` is what was actually sent (retries included).
- Exit code `2` means it stopped unfinished: check `search status "$search_dir"` and continue with
  `search resume`. When it cannot go on (for example the budget ran out), `search resume --close-partial` keeps the
  finished trials and closes the round; write in `notes.md` that trials are missing.
- For the confirmation use `"phase": "confirmation"` and the `runs` decided beforehand (statistics.md,
  "Confirmation"). The lab then uses the config's `confirmationSeed`.
- A round whose candidates are all complete sends nothing and ends with `ALREADY_COMPLETE`. Do not
  relabel a candidate between resending the same round `id`.

### Stop clearly worse candidates early

When the round has many candidates and some are likely to be clearly worse than the baseline, let the lab
stop those early with `search try --until-separated` (`search round` takes the option too, with `--baseline <baseline>` and
the baseline in its instruction).

- It judges at 8 and 16 trials and drops a candidate only when the whole 99% interval of the objective
  difference is below zero (statistics.md). Everything else, including a candidate that looks far better,
  runs to `runs`. Screening only; confirmation always runs its fixed number.
- The budget is checked for the case where nothing is dropped, so `search plan` and `--dry-run` show the most
  it can send. What was not sent stays in the budget.
- Each checkpoint is its own round (`round-01-8`, `round-01-16`, `round-01-32`). When it stops unfinished, run
  `search resume` and then **run the same command again**: `resume` finishes only the open checkpoint.
- Read `execution.untilSeparated`: `stopped` (which candidate, at how many trials, the difference and its 99%
  interval) and `skippedRuns`. Tell the user which candidates were stopped and when.
- To look at a stopped candidate after all, send an ordinary `search round` with the full `runs`; it continues
  from the trials already done.

## Read the comparison

Compare by label; the table is the default and is what to read:

```bash
mise exec -- uv run exercise-lab compare "$search_dir" --baseline <baseline> \
  --candidate <candidate> --phase screening
```

Columns: 案 (label), 試行 (paired trials), 5戦ベスト期待値, 差 and 95%区間 against the baseline,
1戦平均の差 and 1戦平均の95%区間 (the same for the mean score), and 判定 (`上` / `下` / `判別不能`). Combined
exercises also have 編成1, 編成2, 編成3 before 判定: the mean score difference of each formation, which explains a
difference and never decides one. 差, 95%区間, 判定 and the order of the rows always describe the expected
best, whatever the objective. When the objective is the expected best (`EXPECTED_DAILY_BEST`, the
default), apply `statistics.md` to the table:

- 判定 `下` is a drop.
- `下（8戦で打ち切り）` and `打ち切り（8戦の1戦平均が下）` were already dropped by `--until-separated`, whatever the objective (the second
  form names the metric and trials behind the drop when 判定 alone would not show it). With
  `上（<label> との比較で打ち切り: …）` the drop was against that other baseline, not the one of this table: the
  word before the parenthesis is the verdict here. Their trial counts can
  differ from the others, so never rank them by 期待値 or 差.

When the user asked for the mean (`objective.metric: MEAN_SCORE`), do not drop, rank, or
confirm by 判定 or by the order of the rows: a candidate can raise the mean while lowering the expected best, and the
table would mark it `下`. Read 1戦平均の差 and 1戦平均の95%区間 of the same table instead.

Apply the same rules to them: drop a candidate whose whole 1戦平均の95%区間 is below zero, take the largest
1戦平均の差 whose interval is above zero as the next parent, send the top three by 1戦平均の差 to
confirmation, and adopt the largest difference whose interval is above zero. In the report, give the mean difference with its interval as the
result and the table's expected-best columns only as reference.

The table rounds to whole numbers (`--format markdown` and `notes.md` to 万), so decide from the default table, and from the unrounded
values in JSON when the table cannot tell:

- the lower end of 1戦平均の95%区間 is `+0`: it is either exactly zero (`判別不能`) or just above it (`上`). `−0` is always below zero;
- candidates whose order matters (the next parent, the third finalist, the one to adopt) show the same 1戦平均の差.

```bash
mise exec -- uv run exercise-lab compare "$search_dir" --baseline <baseline> \
  --candidate <candidate> --phase screening --format json \
  | jq -r '.comparisons[] | [.candidateId, .pairedRuns, .meanScore.delta,
      (.meanScore.confidenceInterval95 // [] | map(tostring) | join(" 〜 "))] | @tsv'
```

With this objective the JSON rows are already sorted by the mean difference. Map `candidateId` to labels with `search candidates`.

Do not copy the table into `notes.md`; `search report` writes it there. Use `--format json`
only when a value the table does not show is needed (representative trials, `expectedBest` details).

## Look into the battle

Replay a few trials instead of writing a script. With `--baseline` the same trials of the baseline are replayed too
and the tables show the difference; leave it out to look at one candidate alone:

```bash
mise exec -- uv run exercise-lab inspect "$search_dir" --candidate <candidate> \
  --baseline <baseline> --run-index 0 --run-index 1 --view damage-by-skill
```

- `--view damage-by-unit` lists each unit's score, `damage-by-skill` each skill's (PS skills by name, damage over time as
  `継続ダメージ（<unit>）`), with the share; `opening-order` shows the opening queue. Add `--format markdown` for `notes.md`.
- To explain why the damage moved, go on to the counts, per battle and next to the baseline's:
  - `--view skill-uses`: how often each unit used each EX, AS, and PS. Look here first: fewer uses mean less damage.
  - `--view critical`: critical checks, criticals, and the rate per unit.
  - `--view effects`: how often each unit or memory put each effect on whom, and its mean magnitude. A re-application counts as
    one; how long an effect lasted is not counted. The table shows 50 rows, the largest differences first, and says how many it left
    out: narrow it with `--unit <source or target>` or `--effect <effect ID>`.
- Add `--phase confirmation` for a trial of the confirmation.
- To choose trials that explain a difference, take `runIndex` from `representativeTrials` of `compare --format json`:
  `largestGain`, `largestLoss`, `medianDelta`, and `upperTail` (a high score of the candidate, for the expected best).
- Without `--view` it prints JSON: `scoreByTurn`, `actionQueues`, `targetSelections` (who was picked, with every ally's
  attack at that moment), and `effectEvents` (each grant, consumption, and removal in order; use it for which unit consumed a buff). Narrow it with
  `--unit <unit ID>` and `--effect <effect ID>`; each list holds `--event-limit` entries (default 12) while `count` is the full
  number.

## Write the results down

Let `search report` write the results into `notes.md` in the search directory, after every round and
again before the final report:

```bash
mise exec -- uv run exercise-lab search report "$search_dir" --baseline <baseline>
```

- It rewrites only the part between `<!-- report:begin -->` and `<!-- report:end -->` (settings, candidates with
  their changes, rounds, both comparisons, budget, and what the format adds to them) and creates the file when
  there is none. Never edit that part by hand: the next run replaces it.
- Write the judgment outside the markers, as in `report-template.md`: rules, the start, why each round was
  sent, what the logs showed, the adopted candidate, what to try next. Quote numbers from the generated part.
- An error about the markers means `notes.md` was written by hand. Put the two marker lines where the results
  should go and run it again; do not write the marker text anywhere else in the file.
- `途中の結果` at the top means trials are missing: finish them with `search resume` before you conclude.
- The comparison keeps the top `--top` candidates (default 20) and every confirmed one. Give important
  candidates a label first, or the tables show only the start of their ID.
- It calls no API and never changes the search. `--dry-run` prints the part without writing it.

Then save the conclusion and any rule the user decided as a project memory (link it to earlier searches
of the same enemy).

## When the server environment changes

Every search pins the environment (`catalogRevision`, `engineRevision`,
`seedDerivationVersion`) of its first round. The engine revision is the last commit that changed
`apps/api/src`, so a pod restart or a UI-only release does not change it; an engine or catalog
release does.

- `inspect` (and `search show` in a 戦術演習 search) still works: it tries the recorded environment,
  then switches to the current server's and says so in a note (`inspect` prints it under the table, or
  on stderr without `--view`). `inspect` still checks the replay against the saved result and stops if
  they differ, and refuses to replay when `seedDerivationVersion` changed.
- A round stops with `ENVIRONMENT_MISMATCH` (`EVALUATION_STOPPED`). Trials from different
  environments are never mixed. The detail names the target and the versions that differ. If another
  target still runs the recorded versions, `search resume "$search_dir" --target <name>` finishes the
  round there. Otherwise tell the user, then start a new search with the same config
  (`search init`) and evaluate the baseline again; do not compare across the two searches.
