# Config template

Save as `tools/exercise-lab/configs/combined.<encounter>_<topic>.yaml` (gitignored). Paths are relative to
the config. The schema is `combined-exercise.search.schema.json` (generate it with
`mise exec -- uv run exercise-lab schema`); the commented sample is
`tools/exercise-lab/configs/combined-exercise-search.example.yaml`.

```yaml
# yaml-language-server: $schema=../../.schema/combined-exercise.search.schema.json
encounter: ENC_COMBINED_202612
starts:
  - id: evie-kotoha-fresh # the label of the start candidate
    formations: # sortie order
      - { library: evie-carry }
      - { library: kotoha-carry-manners }
      - { library: fresh-third }
inputs:
  formationsDir: ../../data/inputs/formations
  playerData: ../../data/inputs/player-data/player-data.json
moves:
  replaceUnits: true # also swaps between formations and reappearances
  moveUnits: true
  replaceMemories: true
  reorderMemories: false
  reorderFormations: true
space:
  unitPool: [] # every unit of every start, then the candidates
  memoryPool: [] # every memory of every start, then the candidates
objective: { metric: EXPECTED_DAILY_BEST, bestOf: 5 }
trials:
  screeningRuns: 32
  finalists: 3
  confirmationRuns: 96
  confirmationSeed: combined-202612-<topic>-confirmation-1
execution:
  candidateSeed: combined-202612-<topic>-candidates-1
  battleSeed: combined-202612-<topic>-screening-1
  budget: { maxSubmittedRuns: 4000 }
  api:
    defaultTarget: local
    targets:
      local: { baseUrl: "http://localhost:3000" }
      production:
        baseUrl: "https://muvluvgg-battle-simulator.com"
        maxRunsPerRequest: 10
        sendAccessKey: true
output:
  searchesDir: ../../data/searches
```

- **Everything is decided at `search init`.** The pools, moves, budget, seeds, and targets cannot be changed later, so
  put in every unit and memory you may want to try.
- **Pools:** replace the empty lists; an ID of a start that is missing from its pool is an error. Leave units
  without a record or with few gears out, unless a start uses them or the user wants them.
- **Fixed parts:** write them per formation number. The number is the place in the sortie order, so a fixed
  unit also blocks the orders that move its formation.

  ```yaml
  formationSpaces:
    - formationNumber: 1
      fixedUnits:
        - { unitDefinitionId: UNIT_SAYA_BUNNY }
  ```

- **Reappearance:** unlimited by default. `appearances: { default: 1 }` forbids it, and
  `units: { UNIT_MERU_BESIDE: 2 }` under it sets one unit. The limit also applies to the starts.
- **Training:** `trainingOverrides` fills in a unit without a record; ask the user for the real values first.
- **Seeds:** unique per search. **Budget:** ask the user before going above about 4000.
