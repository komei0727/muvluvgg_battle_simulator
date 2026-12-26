# Search workflow

The one procedure for a formation search, shared by `muvluvgg-exercise-search` (戦術演習) and
`muvluvgg-combined-exercise-search` (複合戦術演習). Each SKILL.md adds only what is specific to its
exercise, under the same stage numbers. Commands are in [running-trials.md](running-trials.md), the
decision rules in [statistics.md](statistics.md).

| Stage                                      | What it does                                                       |
| ------------------------------------------ | ------------------------------------------------------------------ |
| [1. 前提確認](#1-前提確認)                 | Settle the pool, the fixed parts, and the goal with the user       |
| [2. 起点の分析](#2-起点の分析)             | 32 trials of the start; see where damage comes from and buffs land |
| [3. 候補作り](#3-候補作り)                 | A few candidates with a reason each                                |
| [4. 事前確認](#4-事前確認)                 | Constraints and opening order, before any battle                   |
| [5. ふるい分け](#5-ふるい分け)             | Compare on 32 trials, stop clearly worse candidates early          |
| [6. 組み合わせと確認](#6-組み合わせと確認) | Combine what survived, confirm the top three on another seed       |
| [7. 報告と記録](#7-報告と記録)             | Adopted candidate, interval, assumed training, what was not tested |

Repeat stages 3 to 5 once per axis, in the axis order of the SKILL.md.

## Before you write a script

Before writing a script, or reading the search database, a trace file, or the catalog JSON directly, look
for a command that does it: `--help` of the command and `tools/exercise-lab/README.md`. When there is none,
go ahead, and note what was missing: the final report lists it under 足りなかった機能. The direct reads that
the skills themselves tell you to do need no such note.

## 1. 前提確認

Finish all of this **before `search init`**. The pools, constraints, seeds, targets, and budget cannot be
changed afterwards.

1. **Restate the request** in one to three lines: the enemy, what is fixed, which axes are searched, the
   goal (default: the expected best of 5 attempts), and the rules every candidate must satisfy. Do not ask
   what the files already say; ask about every point that can be read two ways and would change the search.
2. **Look for earlier work:** project memory and the `notes.md` of earlier searches of the same enemy. To continue an
   unfinished search, skip `search init`: read `search status "$search_dir" --trials` (open round, finished
   trials, budget left) and its `notes.md`, and go on from there.
3. **Confirm the pool.** `space.unitPool` and `space.memoryPool` are the record of what the user can really
   use. There is no other place for it.
   - Write only units and memories that are usable now, those of the starts included. For the same user,
     start from the confirmed pools of the last config, minus everything found unusable since.
   - Show both lists to the user **by display name** and ask which are untrained or not owned; take those
     out. These commands list the names (`--base-url` picks the server, default `http://localhost:3000`):

     ```bash
     # Before a config exists: every recorded unit. Leave out --owned to see the ones without a record too.
     mise exec -- uv run exercise-lab units --owned --category PLAYABLE \
       --player-data ../data/inputs/player-data/player-data.json
     mise exec -- uv run exercise-lab memories
     # The pools of a config, the last one or the new one before `search init`:
     mise exec -- uv run exercise-lab units --pool configs/<file>.yaml \
       --player-data ../data/inputs/player-data/player-data.json
     mise exec -- uv run exercise-lab memories --pool configs/<file>.yaml
     ```

     The `gears` column counts the recorded gears; `記録なし` means no record, which is not `0`. Read the `※` lines:
     they say which part of the config was used, and which IDs the catalog does not have.

   - Being in the player data does not mean that a unit is trained: ask about recorded units too.
   - Ask about units and memories of the starts as well. When one is unusable, the start has to change.
   - Do this also when an axis is off: write the confirmed list and the date as a comment in the config.
   - When something turns out to be unusable after `search init`, stop using it in candidates, drop the candidates that contain
     it, and leave it out of the next config's pool.

4. **Ask for the real training** of every unit in the pool without a player-data record, and of every
   recorded unit the user says is out of date, before writing `trainingOverrides`. This also holds for a wide
   search that only looks for ideas. Use an assumed value only when the user asks for an evaluation with one;
   the report then names the unit and the value. Without an answer, leave the unit out of the pool.
5. **Write the config, check it, and run `search init`** (SKILL.md). Record `searchDir` and tell the user every
   entry of `warnings`. A warning about a unit that was not settled in 3 and 4 means going back: fix the config
   and initialize again before sending trials.

Ask before editing a file in `tools/data/inputs/formations/`; create a new one instead when a start must differ.

## 2. 起点の分析

1. Evaluate every start with 32 trials in one round, on the same trials. With several starts, compare them; the best
   is the **baseline** of the final report and stays so for the whole search, even when later stages
   compare against a better parent.
2. Replay two or three trials of the baseline with `inspect` (running-trials.md, "Look into the battle")
   and read, before writing any candidate:
   - which units and skills make the damage (`--view damage-by-unit`, `--view damage-by-skill`);
   - the opening order (`--view opening-order`);
   - who the important buffs and debuffs land on (`--view effects`), and which attack consumes them (`effectEvents`);
   - how often the main skills are used and how often they are critical (`--view skill-uses`, `--view critical`).

## 3. 候補作り

- Read `tools/exercise-lab/ORCHESTRATION.md` for what is known to raise scores.
- Write a **few candidates, each with a reason** taken from stage 2 (`note`): a memory that feeds the main
  attacker, a unit that restores a support the enemy breaks. Change one thing per candidate, so that a
  difference has one cause.
- Try every option of a slot only when a good one could easily be missed (typically one memory slot).
  Check the size with `search plan` first and screen with `--until-separated`.
- Give every candidate a label, and use it wherever a candidate is named.
- Use only units and memories of the confirmed pool. Search it by condition instead of reading the catalog or `raw/`:

  ```bash
  mise exec -- uv run exercise-lab units --attribute SHY --role SUPPORT --aptitude BACK --pool configs/<file>.yaml
  mise exec -- uv run exercise-lab memories --text 会心率 --pool configs/<file>.yaml
  mise exec -- uv run exercise-lab units --grep エレーナ --detail   # read the skills
  ```

  `--text` and `--detail` read the wiki text in `raw/`, which only the main checkout has: in a git worktree add
  `--raw-dir <main checkout>/raw`. `--text` finds the words, not the meaning (`会心率` also hits an effect that lowers it),
  so read the hits with `--detail` before proposing one. The text can differ from what the engine does; the trials decide.

## 4. 事前確認

Before spending trials, check with the commands the exercise supports (SKILL.md):

- `search try --dry-run` (running-trials.md, "Try a set of proposals"): no proposal is refused, the round and the
  confirmation after it fit the budget, and `proposals[].diff` of `--format json` shows only the intended change;
- the constraints and the opening order.

Replace a candidate that misses its aim instead of sending it.

## 5. ふるい分け

1. One `search try --baseline <parent>` of 32 trials with the proposals file, with `--until-separated` when some
   candidates are likely to be clearly worse. It checks the proposals and the budget, registers, sends, and prints the
   comparison. When it stops before sending, nothing was registered: fix the file or cut candidates and run it again.
2. Read the table and give every candidate a **verdict on the objective** of the config:
   - `EXPECTED_DAILY_BEST` (the default): the 判定 column of the table.
   - `MEAN_SCORE`: **not the 判定 column**, which always describes the expected best. Read 1戦平均の差
     and 1戦平均の95%区間 of the table (running-trials.md, "Read the comparison"): `上` when the whole interval
     is above zero, `下` when it is below, `判別不能` otherwise. When the table shows `+0` or a tie, decide from JSON as
     described there.

   Drop `下`. What is left, `上` or `判別不能`, **survives**. The `上` with the largest difference in the objective becomes
   the parent of the next axis; when there is no `上`, the parent stays. Everywhere in these skills, `上`, `下`, and
   `判別不能` mean this verdict.

3. `search report`, then write the reason for the round and the next decision into `notes.md`.

Look into the battle when a difference is surprising or gives the idea for the next candidate: start with the damage
views, then `skill-uses`, `critical`, and `effects` for the units that moved. Keep what
the log shows and what you conclude from it apart, and check the conclusion on another trial.

## 6. 組み合わせと確認

### Combine

Changes that survived separately were never tested together. When two or more survived, build their combinations
with `search combine` instead of by hand, then take them through stages 4 and 5:

- `--base` is the candidate that the changes have as their parent. Each `--axis` holds the alternatives for one thing;
  the base in an axis means "leave it alone".
- `登録済み` (`REGISTERED`) and `ほかの組と同じ` (`DUPLICATE`) are not in the output file. When every row says
  `登録済み`, the base is wrong: with an earlier candidate than the parent, each change includes the parent's own.
- `衝突` (`CONFLICT`): two candidates change the same thing in different ways. Decide which matters more, or write
  that one by hand.
- Exit code `1` means that some combinations are unusable; the output file still holds the usable ones, labelled
  `<label>+<label>` (`combine-<n>` when that is too long or taken).
- More than `--limit` combinations (default 100) stops before anything is built. Cut the axes to the best few
  candidates before raising it. Do the same when `search plan` says `不足`.

### Confirm

1. **Choose the finalists from one comparison:** `compare --phase screening` with the baseline of stage 2 and the survivors of every
   axis, combinations included. The axes were compared with different parents, so their differences cannot be ranked against
   each other. Rank by the difference in the objective (1戦平均の差 for `MEAN_SCORE`, unrounded from JSON on a tie), and only candidates that
   finished all the trials.
2. **Decide the number of trials before sending** (statistics.md, "Confirmation"). Never add trials after seeing the result to
   judge again.
3. Send the top three and the baseline with `phase: confirmation`, compare against the baseline, and also against the
   runner-up when the winner has more changes than it.
4. Adopt by statistics.md, which also says when the confirmation may be skipped. When no candidate has its whole interval above zero, report that nothing was shown to beat the
   baseline.

## 7. 報告と記録

1. Write the results down (running-trials.md, "Write the results down").
2. When a candidate is adopted, offer to export it to the formation library, show the `--dry-run` output, and write it
   once the user agrees. It can then be named in the `starts` of the next config:

   ```bash
   mise exec -- uv run exercise-lab search export-formation "$search_dir" <candidate> \
     --as <id> --note "<enemy>の採用案" --dry-run
   ```

   It never overwrites: `ALREADY_REGISTERED` means the same formation is already there; on a conflict pick another ID. Tell
   the user every entry of `notes`.

3. Report in Japanese with the SKILL.md's report template: the adopted candidate, the difference with its interval, the
   training values that were assumed, what was not tested, and the missing functions.
4. When something learned applies to other searches, propose the change to the user: a fact about formations goes
   into `ORCHESTRATION.md`, a step or rule into these skills. What only holds for this enemy stays in `notes.md`.

## Ask or decide

- **Ask the user:** the pool and the training (stage 1); when a request can be read two ways; when `search plan` reports
  `不足` and cutting candidates or trials would change what was asked; before a budget above about 4000; before editing an
  existing formation file or exporting one; before changing anything they called fixed.
- **Decide yourself:** labels, seeds, how to split rounds, which server to use when both run the same versions, and what to
  do with candidates that cannot be separated (keep the one with fewer changes and say so in the report).
