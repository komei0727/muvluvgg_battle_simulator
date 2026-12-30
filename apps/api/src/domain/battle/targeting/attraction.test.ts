import { describe, expect, it } from "vitest";
import { previewTargetBindings } from "./target-preview.js";
import {
  createMemoryResolutionSource,
  previewTargetOutcomes,
  probeTargets,
  resolveTargetsWithStealthConsumption,
  type ResolvedTargetBindings,
} from "./target-selection-policy.js";
import { INACTIVE_ATTRACTION, UNDECIDED_ATTRACTION, type AttractionState } from "./attraction.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { AppliedEffect } from "../model/applied-effect.js";
import type { FormationPosition } from "../model/formation-input.js";
import { createTargetBindingId } from "../../catalog/definitions/catalog-ids.js";
import type { TargetSelectorDefinition } from "../../catalog/definitions/target-selector-definition.js";
import type { Side } from "../../shared/side.js";
import { testBattleUnit } from "../../../testing/fixtures/index.js";
import { attractionEffect, selfStealthEffect } from "../../../testing/fixtures/attraction.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";

const at = (
  column: FormationPosition["column"],
  row: FormationPosition["row"],
): FormationPosition => ({ column, row });

function unit(
  id: string,
  position: FormationPosition,
  appliedEffects: readonly AppliedEffect[] = [],
  side: Side = "ENEMY",
): BattleUnit {
  return testBattleUnit({
    battleUnitId: id,
    unitDefinitionId: "UNIT_A",
    side,
    position,
    overrides: { appliedEffects },
  });
}

const ACTOR = unit("ACTOR", at("CENTER", "FRONT"), [], "ALLY");
const PRIMARY = createTargetBindingId("TGT_PRIMARY");

function select(overrides: Partial<TargetSelectorDefinition> = {}): TargetSelectorDefinition {
  return {
    kind: "SELECT",
    side: "ENEMY",
    count: 1,
    filters: [],
    order: ["DEFAULT"],
    includeDefeated: false,
    ...overrides,
  };
}

const rowOfPrimary = select({
  kind: "BINDING_DERIVED",
  count: "ALL",
  base: { kind: "BINDING", targetBindingId: PRIMARY },
  area: { kind: "SAME_ROW_AS_BASE", includeBase: true },
});

interface CommitOptions {
  readonly state?: AttractionState;
  readonly resolved?: ResolvedTargetBindings;
  readonly random?: readonly number[];
  readonly source?: Parameters<typeof resolveTargetsWithStealthConsumption>[1];
}

function commit(
  selector: TargetSelectorDefinition,
  enemies: readonly BattleUnit[],
  { state, resolved, random, source = ACTOR }: CommitOptions = {},
) {
  const result = resolveTargetsWithStealthConsumption(
    selector,
    source,
    [ACTOR, ...enemies],
    resolved,
    undefined,
    undefined,
    undefined,
    random === undefined ? undefined : new SequenceRandomSource([...random]),
    state,
  );
  return { ...result, ids: result.units.map(({ battleUnitId }) => String(battleUnitId)) };
}

const FRONT = unit("FRONT", at("CENTER", "FRONT"));
const LEFT = unit("LEFT", at("LEFT", "FRONT"));
const BACK_LEFT = unit("BACK_LEFT", at("LEFT", "BACK"));
const HOLDER = unit("HOLDER", at("CENTER", "BACK"), [attractionEffect("HOLDER")]);
const ENEMIES = [FRONT, LEFT, BACK_LEFT, HOLDER];

const commitRowOfHolder = () =>
  commit(rowOfPrimary, ENEMIES, { resolved: new Map([[PRIMARY, [HOLDER]]]) }).ids;

const attractedBy = (id: string) => ({
  kind: "ATTRACTED",
  battleUnitId: id,
  effectInstanceId: `attraction-${id}`,
});

describe("R-TGT-14 誘引: 対象選択", () => {
  it("UT-R-TGT-14-001: 単体の指定は、優先順がどれでも所持者へ移る", () => {
    for (const order of [["DEFAULT"], ["NEAREST"], ["FRONT_ROW", "DEFAULT"]] as const) {
      const result = commit(select({ order: [...order] }), ENEMIES);
      expect(result.ids).toEqual(["HOLDER"]);
      expect(result.attraction).toEqual(attractedBy("HOLDER"));
    }
  });

  it("UT-R-TGT-14-002: 所持者が元から第一優先なら消費せず、そのスキルの残りの指定でも働かない", () => {
    const result = commit(select({ order: ["FARTHEST"] }), [FRONT, LEFT, HOLDER]);
    expect(result.ids).toEqual(["HOLDER"]);
    expect(result.attraction).toEqual(INACTIVE_ATTRACTION);

    const next = commit(select(), [FRONT, LEFT, HOLDER], { state: result.attraction });
    expect(next.ids).toEqual(["FRONT"]);
    expect(next.attraction).toEqual(INACTIVE_ATTRACTION);
  });

  it("UT-R-TGT-14-003: 複数体の指定は所持者を先頭へ移し、残りは元の優先順のまま続く", () => {
    const pair = commit(select({ count: 2 }), ENEMIES);
    expect(pair.ids).toEqual(["HOLDER", "FRONT"]);

    // 2番目で既に選ばれている場合も、先頭へ移す1回分を消費する。
    const second = commit(select({ count: 2 }), [FRONT, HOLDER]);
    expect(second.ids).toEqual(["HOLDER", "FRONT"]);
    expect(second.attraction).toEqual(attractedBy("HOLDER"));
  });

  it("UT-R-TGT-14-004: 全体の指定でも、所持者が第一優先でなければ1回分を消費する", () => {
    const result = commit(select({ count: "ALL" }), ENEMIES);
    expect(result.ids[0]).toBe("HOLDER");
    expect(new Set(result.ids)).toEqual(new Set(["HOLDER", "FRONT", "LEFT", "BACK_LEFT"]));
    expect(result.attraction).toEqual(attractedBy("HOLDER"));
  });

  it("UT-R-TGT-14-005: 主対象を基準にする範囲は、所持者を基準に選び直される", () => {
    const primary = commit(select(), ENEMIES);
    const row = commit(rowOfPrimary, ENEMIES, {
      state: primary.attraction,
      resolved: new Map([[PRIMARY, primary.units]]),
    });
    expect(new Set(row.ids)).toEqual(new Set(["HOLDER", "BACK_LEFT"]));
  });

  it("UT-R-TGT-14-006: 主対象を基準にする範囲だけに所持者が入っても引き付けない", () => {
    const enemies = [FRONT, unit("SIDE", at("RIGHT", "FRONT"), [attractionEffect("SIDE")])];
    const row = commit(rowOfPrimary, enemies, { resolved: new Map([[PRIMARY, [FRONT]]]) });
    expect(row.attraction).toEqual(UNDECIDED_ATTRACTION);
  });

  it("UT-R-TGT-14-007: 絞り込み条件に所持者が合わない指定は引き付けない", () => {
    const result = commit(
      select({ count: "ALL", filters: [{ kind: "POSITION_ROW", row: "FRONT" }] }),
      ENEMIES,
    );
    expect(new Set(result.ids)).toEqual(new Set(["FRONT", "LEFT"]));
    expect(result.attraction).toEqual(UNDECIDED_ATTRACTION);
  });

  it("UT-R-TGT-14-008: 所持者が2体いても、優先順で先の1体だけが引き付ける", () => {
    const other = unit("OTHER", at("RIGHT", "BACK"), [attractionEffect("OTHER")]);
    const [first] = commit(select({ count: "ALL" }), [HOLDER, other]).ids;
    const board = [FRONT, HOLDER, other];
    const result = commit(select(), board);
    expect(result.ids).toEqual([first]);
    const next = commit(select({ count: "ALL" }), board, { state: result.attraction });
    expect(next.attraction).toEqual(result.attraction);
  });

  it("UT-R-TGT-14-009: 第一優先の所持者以外がステルスを持つなら、両方を消費して所持者へ移る", () => {
    const hidden = unit("FRONT", at("CENTER", "FRONT"), [selfStealthEffect("FRONT")]);
    const result = commit(select(), [hidden, LEFT, HOLDER]);
    expect(result.ids).toEqual(["HOLDER"]);
    expect(result.stealthConsumption?.battleUnitId).toBe("FRONT");
    expect(result.attraction).toEqual(attractedBy("HOLDER"));
  });

  it("UT-R-TGT-14-010: 第一優先の所持者自身がステルスも持つなら、ステルスだけが働く", () => {
    const both = unit("FRONT", at("CENTER", "FRONT"), [
      selfStealthEffect("FRONT"),
      attractionEffect("FRONT"),
    ]);
    const result = commit(select(), [both, LEFT]);
    expect(result.ids).toEqual(["LEFT"]);
    expect(result.stealthConsumption?.battleUnitId).toBe("FRONT");
    expect(result.attraction).toEqual(INACTIVE_ATTRACTION);
  });

  it("UT-R-TGT-14-011: 残り0回・戦闘不能の所持者は引き付けない", () => {
    const exhausted = unit("HOLDER", at("CENTER", "BACK"), [attractionEffect("HOLDER", 0)]);
    const defeated = { ...HOLDER, currentHp: 0 };
    for (const holder of [exhausted, defeated]) {
      const result = commit(select({ includeDefeated: true }), [FRONT, holder]);
      expect(result.ids).toEqual(["FRONT"]);
      expect(result.attraction).toEqual(UNDECIDED_ATTRACTION);
    }
  });

  it("UT-R-TGT-14-012: 自陣営を対象にする指定・自身・メモリーからの指定では働かない", () => {
    const ally = unit("ALLY", at("LEFT", "FRONT"), [attractionEffect("ALLY")], "ALLY");
    const near = unit("NEAR", at("CENTER", "BACK"), [], "ALLY");
    const allySide = commit(select({ side: "ALLY", count: "ALL" }), [ally, near]);
    expect(allySide.attraction).toEqual(UNDECIDED_ATTRACTION);

    const source = createMemoryResolutionSource("ALLY");
    const memory = commit(select(), ENEMIES, { source });
    expect(memory.ids).toEqual(commit(select(), [FRONT, LEFT, BACK_LEFT], { source }).ids);
    expect(memory.attraction).toEqual(UNDECIDED_ATTRACTION);
  });

  it("UT-R-TGT-14-013: ランダムは、抽選結果が所持者なら消費せず、ほかなら消費して所持者へ移る", () => {
    const enemies = [FRONT, HOLDER];
    const results = [[0], [0.99]].map((random) =>
      commit(select({ order: ["RANDOM"] }), enemies, { random }),
    );
    expect(results.map(({ ids }) => ids)).toEqual([["HOLDER"], ["HOLDER"]]);
    expect(new Set(results.map(({ attraction }) => attraction.kind))).toEqual(
      new Set(["ATTRACTED", "INACTIVE"]),
    );
  });

  it("UT-R-TGT-14-014: 引き付けられないと宣言した状態では、どの指定でも働かない", () => {
    expect(commit(select(), ENEMIES, { state: INACTIVE_ATTRACTION }).ids).toEqual(["FRONT"]);
  });

  it("UT-R-TGT-14-015: 仮解決は本確定と同じ対象と成否を返し、盤面を変えない", () => {
    const board = [ACTOR, ...ENEMIES];
    const before = structuredClone(board);
    const probe = probeTargets(select({ count: 2 }), ACTOR, board);
    const committed = commit(select({ count: 2 }), ENEMIES);
    expect(probe.units).toEqual(committed.units);
    expect(probe.attraction).toEqual(committed.attraction);
    expect(board).toEqual(before);
  });

  it("UT-R-TGT-14-016 [R-TGT-14, R-ATM-02]: 予備選出は乱数を引かず、抽選した主対象は未確定のまま、必ず所持者を基準にする範囲は確定させる", () => {
    const preview = previewTargetBindings(
      [
        { targetBindingId: PRIMARY, selector: select({ order: ["RANDOM"] }) },
        { targetBindingId: createTargetBindingId("TGT_ROW"), selector: rowOfPrimary },
      ],
      ACTOR,
      [ACTOR, ...ENEMIES],
      undefined,
      new Set(),
    );
    expect([...preview.values()]).toEqual([
      {
        status: "UNDETERMINED",
        allyCount: { minimum: 0, maximum: 0 },
        enemyCount: { minimum: 1, maximum: 1 },
      },
      { status: "PREVIEW", targetUnitIds: commitRowOfHolder() },
    ]);
  });

  it("UT-R-TGT-14-017 [R-TGT-14, R-ATM-02]: 条件だけが参照する指定は、後続の指定の誘引に影響しない", () => {
    const conditionOnly = createTargetBindingId("TGT_CONDITION");
    const preview = previewTargetBindings(
      [
        { targetBindingId: conditionOnly, selector: select({ order: ["FARTHEST"] }) },
        { targetBindingId: PRIMARY, selector: select() },
      ],
      ACTOR,
      [ACTOR, FRONT, LEFT, HOLDER],
      undefined,
      new Set([conditionOnly]),
    );
    expect(preview.get(PRIMARY)).toEqual({ status: "PREVIEW", targetUnitIds: ["HOLDER"] });
  });

  // 誘引の所持者の数・ステルスとの重なり・選ぶ人数の組み合わせで、抽選の結果の列挙が
  // 本確定で起こり得る結果とちょうど一致することを確かめる。
  it.each([
    { name: "所持者1体", attracting: ["A"], stealthy: [] },
    { name: "所持者2体", attracting: ["A", "B"], stealthy: [] },
    { name: "所持者とステルス", attracting: ["A"], stealthy: ["B"] },
    { name: "両方を持つ1体", attracting: ["A"], stealthy: ["A"] },
    { name: "所持者2体とステルス2体", attracting: ["A", "B"], stealthy: ["B", "C"] },
  ])(
    "[R-TGT-14, R-ATM-02] 抽選の結果の列挙は本確定で起こり得る結果と一致する: $name",
    ({ attracting, stealthy }) => {
      const enemies = (["A", "B", "C", "D"] as const).map((id, index) =>
        unit(
          id,
          at((["LEFT", "CENTER", "RIGHT"] as const)[index % 3]!, index < 3 ? "FRONT" : "BACK"),
          [
            ...(attracting.includes(id) ? [attractionEffect(id)] : []),
            ...(stealthy.includes(id) ? [selfStealthEffect(id)] : []),
          ],
        ),
      );
      // 線形合同法による再現可能な乱数列。
      let seed = 1;
      const nextValue = () => {
        seed = (seed * 48271) % 2147483647;
        return seed / 2147483647;
      };
      const keyOf = (outcome: {
        readonly units: readonly BattleUnit[];
        readonly stealthConsumption?: { readonly battleUnitId: string };
        readonly attraction: AttractionState;
      }) => {
        const unitIds = outcome.units.map(({ battleUnitId }) => String(battleUnitId));
        return JSON.stringify([
          unitIds[0],
          [...unitIds].sort(),
          outcome.stealthConsumption?.battleUnitId ?? null,
          outcome.attraction,
        ]);
      };
      for (const count of [1, 2, 3, "ALL"] as const) {
        const selector = select({ order: ["RANDOM"], count });
        const actual = new Set(
          Array.from({ length: 600 }, () =>
            keyOf(commit(selector, enemies, { random: Array.from({ length: 6 }, nextValue) })),
          ),
        );
        const enumerated = new Set(
          previewTargetOutcomes(selector, ACTOR, [ACTOR, ...enemies], new Map()).map((outcome) =>
            keyOf({ ...outcome, units: outcome.selected }),
          ),
        );
        expect([...enumerated].sort()).toEqual([...actual].sort());
      }
    },
  );
});
