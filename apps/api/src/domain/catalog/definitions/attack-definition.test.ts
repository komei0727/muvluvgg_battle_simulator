import { describe, expect, it } from "vitest";
import { createEffectSequence, type EffectSequenceInput } from "./effect-sequence.js";
import { createSkillDefinition } from "./skill-definition.js";

const BASE = { kind: "BINDING", targetBindingId: "TGT_BASE" };
const MAIN = { attackKey: "MAIN", attackType: "SINGLE", origin: BASE };
const hit = (attackKey?: string) => ({
  kind: "ACTION",
  target: BASE,
  actions: [
    { effectActionDefinitionId: "ACT_HIT", ...(attackKey === undefined ? {} : { attackKey }) },
  ],
});

const blindnessShared = (step: ReturnType<typeof hit>, blindnessGroupKey = "SPLIT") => ({
  ...step,
  actions: step.actions.map((action) => ({ ...action, blindnessGroupKey })),
});

function sequence(overrides: Partial<EffectSequenceInput>) {
  return createEffectSequence(
    {
      targetBindings: [
        { targetBindingId: "TGT_BASE", selector: { kind: "SELECT", side: "ENEMY", count: 1 } },
      ],
      attacks: [MAIN],
      steps: [hit("MAIN")],
      ...overrides,
    },
    "resolution",
  );
}

describe("攻撃定義 (B32, B33)", () => {
  it("UT-CAT-ATK-010: 種別・起点とDAMAGE参照の所属を保持する", () => {
    const created = sequence({});
    expect(created.attacks).toEqual([MAIN]);
    expect(created.steps[0]).toMatchObject({ actions: [{ attackKey: "MAIN" }] });
    expect(sequence({ steps: [blindnessShared(hit("MAIN"))] }).steps[0]).toMatchObject({
      actions: [{ attackKey: "MAIN", blindnessGroupKey: "SPLIT" }],
    });
    expect(sequence({ attacks: [], steps: [hit()] })).not.toHaveProperty("attacks");
  });

  it.each<readonly [string, Partial<EffectSequenceInput>, string]>([
    ["キーの重複", { attacks: [MAIN, MAIN] }, "resolution.attacks[1].attackKey"],
    ["未定義キーの参照", { steps: [hit("EXTRA")] }, "resolution.steps[0].actions[0].attackKey"],
    [
      "攻撃に属さない参照の暗闇判定の共有",
      { attacks: [], steps: [blindnessShared(hit())] },
      "resolution.steps[0].actions[0].blindnessGroupKey",
    ],
    [
      "字種の違う共有キー",
      { steps: [blindnessShared(hit("MAIN"), "split")] },
      "resolution.steps[0].actions[0].blindnessGroupKey",
    ],
    [
      "分岐の中の未定義キー",
      {
        steps: [
          hit("MAIN"),
          { kind: "BRANCH", condition: { kind: "TRUE" }, elseSteps: [hit("EXTRA")] },
        ],
      },
      "resolution.steps[1].elseSteps[0].actions[0].attackKey",
    ],
    [
      "種別の欠落",
      { attacks: [{ attackKey: "MAIN", origin: BASE } as never] },
      "resolution.attacks[0].attackType",
    ],
    [
      "未知の種別",
      { attacks: [{ ...MAIN, attackType: "SPLASH" }] },
      "resolution.attacks[0].attackType",
    ],
    [
      "起点の欠落",
      { attacks: [{ attackKey: "MAIN", attackType: "SINGLE" } as never] },
      "resolution.attacks[0].origin",
    ],
    [
      "未宣言の束縛",
      { attacks: [{ ...MAIN, origin: { kind: "BINDING", targetBindingId: "TGT_NONE" } }] },
      "resolution.attacks[0].origin.targetBindingId",
    ],
    [
      "束縛IDの欠落",
      { attacks: [{ ...MAIN, origin: { kind: "FIRST_OF_BINDING" } }] },
      "resolution.attacks[0].origin.targetBindingId",
    ],
    [
      "複数体になり得る契機対象",
      { attacks: [{ ...MAIN, origin: { kind: "TRIGGER_TARGET" } }] },
      "resolution.attacks[0].origin.kind",
    ],
    [
      "契機の参照への束縛ID",
      { attacks: [{ ...MAIN, origin: { ...BASE, kind: "TRIGGER_SOURCE" } }] },
      "resolution.attacks[0].origin.targetBindingId",
    ],
    [
      "未知の項目",
      { attacks: [{ ...MAIN, name: "x" } as never] },
      "resolution.attacks[0]: contains unknown property: name",
    ],
  ])("UT-CAT-ATK-011: %s を位置付きで拒否する", (_name, overrides, path) => {
    expect(() => sequence(overrides)).toThrow(path);
  });

  it("UT-CAT-ATK-012: チャージ開始側は効果を解決しないため、攻撃定義を拒否する", () => {
    expect(() =>
      createSkillDefinition({
        skillDefinitionId: "SKL_1",
        skillType: "EX",
        cost: { resource: "EX_GAUGE", amount: 1 },
        resolution: {
          kind: "CHARGE",
          targetBindings: [
            { targetBindingId: "TGT_BASE", selector: { kind: "SELECT", side: "ENEMY", count: 1 } },
          ],
          attacks: [MAIN],
          steps: [],
          chargeRelease: { steps: [{ ...hit(), target: { kind: "SELF" } }] },
        },
        cooldown: { unit: "ACTION", count: 0 },
        traits: {},
        metadata: { displayName: "1" },
      }),
    ).toThrow("resolution.attacks");
  });
});
