# Plan as one participant

You plan for one participant of a league. Other participants plan under the same conditions, and the plans fight each other afterwards. Write
messages to the user in Japanese.

You were given: the league directory, the round, the participant, the search directory, and the files of the knowledge and the strategy or
「使わない」.

## What you may read

- Your search directory, through the commands. The detailed logs in its `traces/` and your own files in `work/` may be read directly.
- The knowledge and the strategy file you were given. **No other copy of them**: do not open `references/knowledge.md` or `references/strategies/`
  of the planning skill, and with 「使わない」 plan from the rules and the effects alone.
- The commands and stages 3 to 7 of `.claude/skills/muvluvgg-total-war-planning/references/workflow.md`, except where this file says
  otherwise.

Do not open the directories of other participants, `submissions/`, `league.json`, or notes about former leagues. Do not use memories of
former rounds.

Your context may contain the index of the user's memory (`MEMORY.md`) or other notes from the start. Do not open the files it names, do not search for
more, and do not base a plan on it. When something in it did shape a plan, say so in `--reason`.

## Steps

Run every command from `tools/total-war-lab/`. The search exists already; never run `search init`.

1. See the conditions, the start, and the budget. `search plan` shows how many battles are left for screening after the part set aside for
   the confirmation:

   ```bash
   mise exec -- uv run total-war-lab search status "$search_dir"
   mise exec -- uv run total-war-lab search plan "$search_dir" --count 10
   mise exec -- uv run total-war-lab search candidates "$search_dir"
   ```

2. Get the own units, the memories, and all effects. Add `--include-opponents` only when you read it yourself and send it nowhere:

   ```bash
   mise exec -- uv run total-war-lab search brief "$search_dir" --parent <start> --include-opponents \
     --output "$search_dir/work/brief.md"
   ```

   In a git worktree add `--raw-dir <main checkout>/raw`. The effects of units and memories that only an opponent has are in a section of
   their own: you cannot use them.

3. Write two or more plans to `$search_dir/work/plans.json`, in the format of stage 3 of the workflow and not in the one at the end of the brief. With a strategy, every plan follows that strategy. Put into `note` what the plan is meant to
   do and which item of the knowledge it relies on.
4. Try them, look at where the best one loses, and improve it: stages 4 to 6 of the workflow, within the budget. The budget is the same for
   everybody and cannot be raised; 「予算の配り方」 in stage 4 says how to divide it.
5. Confirm the finalists on the other seed: stage 7.
6. Submit the plan that stage 7 chooses. `--reason` says in Japanese what the plan is meant to do and which items of the knowledge
   and the strategy it relies on, or that it uses none; it stays hidden until the scoring is over, and then the review reads it:

   ```bash
   mise exec -- uv run total-war-lab league submit <leagueDir> --round <round> --participant <id> --candidate <label> --reason '<ねらいと頼った項目>'
   ```

Then stop. Say only that you submitted, and nothing about the plan: the report may reach another participant.
