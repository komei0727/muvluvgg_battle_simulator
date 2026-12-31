# Planning workflow

Run every command from `tools/total-war-lab/`. `<...>` are placeholders; plans are named by label.

## 1. 前提確認

Settle these before `search init`; the pools, the opponents, the seeds, and the budget cannot be changed afterwards.
Ask in one message, and only what the files do not say.

1. **The match:** the date, the round, the opponent, and the time by which the formations must be submitted.
2. **The own pool.** `space.unitPool` and `space.memoryPool` are the record of what the user can really use; there is no other place
   for it. Start from the pools of the last total-war config, and otherwise from the player data. Show both lists by
   display name and ask what is untrained or not owned:

   ```bash
   mise exec -- uv run exercise-lab units --owned --category PLAYABLE \
     --player-data ../data/inputs/player-data/player-data.json
   mise exec -- uv run exercise-lab memories
   ```

   The player data does not contain memories, so the list of owned memories always comes from the user.
   Without an answer, use only memories found in the user's own formation library, and say so in the report.

3. **The training.** Leave a unit without a player-data record out of the pool unless the user gives its training
   (`trainingOverrides`).
4. **The opponent:** what the user can hand over. From the second round on, that is the formations, memories, placements, and the
   stats at the start of the battle in the log; before that, only a predicted level.

`exercise-lab units` and `memories` also find candidates by condition (`--attribute`, `--role`, `--aptitude`, `--text 会心率`,
`--grep エレーナ --detail`). `--text` and `--detail` read the wiki text in `raw/`; in a git worktree add
`--raw-dir <main checkout>/raw`. `--base-url` picks the server.

### Servers

When something already answers on port 3000, use it and never stop it. Otherwise start the API from the repository root
as a background task (`mise run dev`), and stop only that task at the end. `--target <name>` picks a server that the config lists.

## 2. 相手の予測

### From the second round on

1. Write one file per match in `tools/data/inputs/total-war-records/`, after `configs/total-war-record.example.yaml`. Write only what
   was seen; leave out what could not be read. Add the user's own side too: the opponent prepares against it.

   ```bash
   mise exec -- uv run total-war-lab record check
   mise exec -- uv run total-war-lab record player <opponent>
   ```

2. Write `configs/<match>.prediction.yaml` after `configs/opponent-prediction.example.yaml`, and predict a first draft:

   ```bash
   mise exec -- uv run total-war-lab opponent predict configs/<match>.prediction.yaml --id <match>-draft
   ```

   Never rely on one formation. Give weights to at least: the same formations again (`previous`), the same in another
   order (`reordered`), and a counter to the user's last formations (`formations`). `opponent history` shows how often each
   kind was right. The counter does not exist yet: leave it out of `scenarios` for now, and let `searches` write a search from the
   opponent's side.

3. Find the counter with the file in `searchConfigs`. This is a search like the one in stages 3 to 7, only seen from the opponent:

   ```bash
   mise exec -- uv run total-war-lab search init ../data/predictions/<match>-draft/searches/counter.yaml --id <match>-counter
   # search try, compare, and the confirmation round, as in stages 4 to 7
   mise exec -- uv run total-war-lab search export-formation "$counter_dir" <best> --as <match>-counter
   ```

4. Add the counter to `scenarios`, remove `searches`, and **predict again under a new id**:

   ```yaml
   - id: counter
     kind: formations
     weight: 1
     formations:
       [
         { library: <match>-counter-1 },
         { library: <match>-counter-2 },
         { library: <match>-counter-3 },
       ]
   ```

   ```bash
   mise exec -- uv run total-war-lab opponent predict configs/<match>.prediction.yaml --id <match>
   ```

   The files of the draft do not change when the config does, and an id cannot be used twice. Check that `opponents` of the
   output lists the counter, and use the `opponentsFile` of **this** prediction from here on, never the one of the draft.

5. Tell the user the `warnings`: which stats could not be reproduced and which units have an assumed training.

### Before the first round

There is no record. Write three to five typical formations into the library, taken from the knowledge file or from
`environment show`, and use them as `formations` scenarios with the predicted `level` and `assumptions`. Read only the section
「代表的な編成」 of the knowledge file for this. In stage 3, write the plan without the knowledge all the same and say in the report
that it was not fully blind.

## 3. 案作り

### Write the config and initialize

Write `configs/<match>.yaml` after `configs/total-war-search.example.yaml` and create the search:

```bash
mise exec -- uv run total-war-lab search init configs/<match>.yaml --id <match>
```

- `opponentsFile` is the file that the last `opponent predict` returned, the one with every scenario in it.
- `starts` are formations the user already has: the last submission when there is one. **Every plan has the same number of
  formations, units, and memories as its parent**, so start from three full formations with five units and six memories each.
- Allow every kind of `moves`. `appearances: { default: 1 }`, because a second appearance has 1% of its stats.
- `drawValue`: ask the user what a draw is worth in this round when it matters; the default is 0.5.
- `budget` counts battles: plans × trials × opponents × 2 sides. `search plan` shows the need.

### The plan without the knowledge

Write this one **first**, before you open the knowledge file or a strategy:

```bash
mise exec -- uv run total-war-lab search brief "$search_dir" --parent <start> --count 1 \
  --output "$search_dir/work/blind-brief.md"
```

It lists the rules, the own units with their real stats, and all effects, and shows neither the opponent nor any known
formation. Read it and write one plan from the effects alone. It keeps a plan in the race that the usual ideas would exclude.

### One plan per strategy

Now read the knowledge file and the strategy files. Write one plan for each strategy whose 「向く場面」 fits this opponent, and at
least three in total:

- [先手で初戦を取る](strategies/speed-first.md)
- [初戦を受けて2枚抜きを狙う](strategies/absorb-and-sweep.md)
- [前回の編成を狙い撃つ](strategies/counter-last.md)
- [負けにくさを優先する](strategies/hard-to-beat.md)

Write all plans to `$search_dir/work/plans.json`, each with its whole formations. Use the label for the strategy and the `note` for the
reason:

```json
[
  {
    "parent": "<start>",
    "label": "先手",
    "note": "編成1を速度に寄せ、相手の編成1が動く前に主力を落とす",
    "formations": [
      {
        "formationNumber": 1,
        "units": [
          { "unitDefinitionId": "UNIT_HIIRO_FREEWOLF", "position": { "column": 1, "row": "FRONT" } }
        ],
        "memoryDefinitionIds": ["MEM_OJOSAMA_MANNERS"]
      }
    ]
  }
]
```

`column` is 0 (left) to 2 (right), `row` is `FRONT` or `REAR`. Leave out a formation that stays as in the parent.

When the user wants plans from an AI that cannot run commands, follow [outside-ai.md](outside-ai.md) and put its plans in the same
round.

The answer format at the end of `search brief` is for an AI that cannot run commands (`search import`). `search try` takes only the format above.

## 4. 事前確認

```bash
mise exec -- uv run total-war-lab search try "$search_dir" "$search_dir/work/plans.json" \
  --baseline <start> --round-id plans --dry-run
```

Exit code `1` names every problem: fix the plan, do not drop it. When the budget is short, cut `--runs` or plans, and tell the user.
Tell the user `所要時間の目安` before a long round.

### 予算の配り方

`search plan "$search_dir" --count <plans> --runs <trials>` shows what a round of that size needs, the remaining battles and how many of them are set aside for the confirmation (`trials.finalists` plus the
starts, `trials.confirmationRuns` each). Screening can only use the rest. A trial is one battle per opponent and side, so with two
opponents it costs 4 battles.

| Step                                 | `--runs`                          | Share of the screening budget |
| ------------------------------------ | --------------------------------- | ----------------------------- |
| Many plans or variants, drop the bad | 8, or 32 with `--until-separated` | about half                    |
| The best three to five of them       | 32                                | about a third                 |
| One more look at the last candidates | 64                                | the rest                      |

Raising `--runs` for the same plan sends only the missing trials, so starting small wastes nothing.

**Do not rank plans on 4 to 8 trials.** They only show which plans are clearly bad. The best of many plans on few trials is mostly the
luckiest one: plans that won all of 4 to 8 trials fell to 70–93% on 16 to 32. Raise the leaders to the same 32 trials before you choose a
parent for the next step.

## 5. ふるい分け

Run the same command without `--dry-run`, in the background, and wait for it to finish. Then:

```bash
mise exec -- uv run total-war-lab compare "$search_dir" --baseline <start> --short
mise exec -- uv run total-war-lab compare "$search_dir" --baseline <start> --candidate <best> --candidate <second>
mise exec -- uv run total-war-lab inspect "$search_dir" --candidate <best> --result lose
mise exec -- uv run total-war-lab inspect "$search_dir" --candidate <best> --result lose --turns 1
```

- `--short` puts every plan in one row, with the win rate, the first battle, and the wins between the formations for each opponent. Pick the
  plans to look at from it. `search try` takes `--short` too.

- The weighted win rate decides. `上`, `下`, and `判別不能` in the 判定 column are the verdict on the difference to the baseline.
- Read 編成どうしの勝敗 to see which own formation beats which formation of the opponent. It shows the formation to replace and the one that
  belongs in front of a certain opponent. A low rate against a formation that is mostly met by a survivor may come from the damage it carries over.
- Read 相手別の勝率 and 試合の流れ of the best two or three: against whom they lose, whether the first battle is lost, and whether a
  survivor wins again. `inspect` shows in which battle the usual loss happens and what is left. Its replay does not count against the budget.
- `--turns 1` or `--turns 2-3` adds what happened in these turns, one line per skill: the order and speed of every unit, damage and HP left,
  evasions, defeats, stuns. `--timeline` shows the whole battle. Use it to find out **why** a formation fell. Do not write a script
  for it. Stat changes, shields, and gauges are only in the detailed log in `$search_dir/traces/`; the files are large.
- `compare` counts only the trials that both plans have, so the baseline needs as many trials as the others. `8（全32）` in the short table
  means that only 8 of the 32 trials of that plan were used.
- `--format json` has the same numbers with the `labels` of every plan. The rows are sorted by the difference, not in the order of `--candidate`.
- Exit code `2` or `130` means it stopped in the middle: `search resume "$search_dir"`, then the same command again.

Keep the best two plans that win in **different** ways as parents of stage 6. A plan whose rate is lower but that wins against the opponent
the best one loses to is worth keeping.

## 6. 周辺の探索

For a change in **one** place, let the command list the variants; do not write them by hand. For a change in several places at once (another
unit together with its memories, two units that change formations), write the whole formations as in stage 3, with the best plan
as `parent`. When the start is far behind, use the best plan as `parent` and as `--baseline` from here on: a comparison with a weak start
says 上 for everything.

In this order, each from the best plan so far:

| Axis     | `--kind`    | Why                                                                                  |
| -------- | ----------- | ------------------------------------------------------------------------------------ |
| 出撃順   | `order`     | At most five others, and the order alone can turn a match. Always try all            |
| ユニット | `unit`      | Many. Take the slots that `inspect` showed as weak, and units that no formation uses |
| 配置     | `placement` | 720 per formation. Try only a few that change who is attacked first                  |
| メモリー | `memory`    | Speed first, then what feeds the attacker                                            |

```bash
mise exec -- uv run total-war-lab search candidates "$search_dir" --parent <best> --kind order \
  | jq '[.candidates[].proposal | {parent: .parentId, operations}]' > "$search_dir/work/orders.json"
mise exec -- uv run total-war-lab search try "$search_dir" "$search_dir/work/orders.json" \
  --baseline <best> --round-id orders --until-separated
```

The command lists 50 variants by default; add `--limit 5000` for `unit`, `placement`, and `memory` and check that `nextOffset` is null.
Select in `jq` the entries that you have a reason for before trying them. Give the ones that survive a label
with `search label`. When a change fixes one opponent and breaks another, look at 相手別の勝率 before you go on.

## 7. 確認

Send the finalists, at most as many as `trials.finalists`, and the start on the confirmation seed.

**The start may stay out** only when it lost clearly: `compare --baseline <start>` in the screening says `上` for **every** finalist, by a wide
margin. The verdict is about the candidate, so `上` means that the finalist is better than the start. Then spend its battles on one more
finalist. Keep the start in every other case, and always when it is the formation the user would otherwise submit.

`<base>` below is the start, or `<best>` when the start stayed out. It must have confirmation trials: without them, `compare` and
`search report` show no confirmed result of any plan.

```json
{ "id": "confirm", "phase": "confirmation", "candidateIds": ["<start>", "<best>", "<second>"] }
```

```bash
mise exec -- uv run total-war-lab search round "$search_dir" "$search_dir/work/confirm.json"
mise exec -- uv run total-war-lab compare "$search_dir" --baseline <base> --phase confirmation \
  --candidate <best> --candidate <second>
```

When `<base>` is the start, compare the finalists with each other too:

```bash
mise exec -- uv run total-war-lab compare "$search_dir" --baseline <best> --phase confirmation --candidate <second>
```

Take the plan with the highest confirmed win rate. When the comparison between finalists says `判別不能`, take the one whose worst opponent is less bad, and say so.
Only the confirmed numbers go into the conclusion of the report.

## 8. 報告と記録

```bash
mise exec -- uv run total-war-lab search report "$search_dir" --baseline <base>
mise exec -- uv run total-war-lab search export-formation "$search_dir" <adopted> --as <match>
```

`<base>` is the one of stage 7. When the start stayed out, read how far it was behind from the screening and name it as a screening number:
`compare "$search_dir" --baseline <start> --candidate <adopted>`.

`search report` writes the numbers into `notes.md` between its markers; add the reasons outside them. Then report with
[report-template.md](report-template.md). The user submits the formations; nothing here does it.

## 9. 試合の後

When the user brings the result, record the match as in stage 2 and compare it with the prediction:

```bash
mise exec -- uv run total-war-lab opponent check ../data/predictions/<match> --record <record id>
```

Then propose changes to the knowledge file: move a hypothesis to 検証済み, correct it, or drop it, with the date and the conditions.
Write only what holds without naming a participant or their formations; the file is public. The user approves every change.
One match says little: to find out whether a change of the knowledge or a strategy really helps, use the skill
`muvluvgg-total-war-league`.
