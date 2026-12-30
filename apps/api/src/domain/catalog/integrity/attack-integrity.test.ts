import { describe, expect, it } from "vitest";
import { createEffectActionDefinition } from "../definitions/effect-action-definition-factory.js";
import type { EffectSequenceInput } from "../definitions/effect-sequence.js";
import type { AttackDefinitionInput } from "../definitions/attack-definition.js";
import { createMemoryDefinition } from "../definitions/memory-definition.js";
import {
  createSkillDefinition,
  type SkillDefinitionInput,
} from "../definitions/skill-definition.js";
import type { TargetSelectorDefinitionInput } from "../definitions/target-selector-definition.js";
import {
  buildCatalogIndex,
  CatalogIntegrityError,
  type CatalogIndex,
  type CatalogIntegrityViolation,
} from "./catalog-integrity.js";

type Step = EffectSequenceInput["steps"][number];
type Target = NonNullable<Step["target"]>;

const damage = createEffectActionDefinition(
  {
    effectActionDefinitionId: "ACT_HIT",
    kind: "DAMAGE",
    payload: {
      damageType: "PHYSICAL",
      formula: { kind: "SKILL_POWER", power: 1 },
      hitCount: 3,
      critical: { mode: "NORMAL" },
    },
  },
  "effectAction",
);
const heal = createEffectActionDefinition(
  {
    effectActionDefinitionId: "ACT_HEAL",
    kind: "HEAL",
    payload: { formula: { kind: "CONSTANT", value: 1 }, distribution: "NONE", overheal: "DISCARD" },
  },
  "effectAction",
);

const giftDamage = createEffectActionDefinition(
  {
    effectActionDefinitionId: "ACT_GIFT_HIT",
    kind: "DAMAGE",
    payload: {
      damageType: "PHYSICAL",
      formula: { kind: "SKILL_POWER", power: 1 },
      selfMarkerHits: {
        markerId: "MARKER_GIFT",
        formula: { kind: "SKILL_POWER", power: 0.5 },
        max: 2,
      },
    },
  },
  "effectAction",
);
const gift = createEffectActionDefinition(
  {
    effectActionDefinitionId: "ACT_GIFT",
    kind: "APPLY_MARKER",
    payload: {
      markerId: "MARKER_GIFT",
      stack: { policy: "ADD", max: null },
      duration: { dispellable: true, linkedEffectGroupId: null },
    },
  },
  "effectAction",
);

const binding = (targetBindingId: string): Target => ({ kind: "BINDING", targetBindingId });
const BASE = binding("TGT_BASE");
const FRONT = { kind: "POSITION_ROW", row: "FRONT" };

const SELECTORS: Readonly<Record<string, TargetSelectorDefinitionInput>> = {
  TGT_BASE: { kind: "SELECT", side: "ENEMY", count: 1, order: ["NEAREST"] },
  TGT_OTHER: { kind: "SELECT", side: "ENEMY", count: 1, order: ["LOWEST_HP_RATIO"] },
  TGT_THREE: { kind: "SELECT", side: "ENEMY", count: 3 },
  TGT_ALL: { kind: "SELECT", side: "ENEMY", count: "ALL" },
  TGT_OTHERS: {
    kind: "SELECT",
    side: "ENEMY",
    count: "ALL",
    filters: [{ kind: "EXCLUDE_RESOLVED_UNIT", reference: BASE }],
  },
  TGT_ALLIES: { kind: "SELECT", side: "ALLY", count: "ALL" },
  TGT_FRONT_ONE: { kind: "SELECT", side: "ENEMY", count: 1, filters: [FRONT] },
  TGT_FRONT_ALL: { kind: "SELECT", side: "ENEMY", count: "ALL", filters: [FRONT] },
  TGT_ALLY_ROW: {
    kind: "BINDING_DERIVED",
    side: "ALLY",
    base: BASE,
    area: { kind: "SAME_ROW_AS_BASE", includeBase: true },
  },
  TGT_FRONT_ROW: {
    kind: "BINDING_DERIVED",
    side: "ENEMY",
    base: BASE,
    filters: [FRONT],
    area: { kind: "SAME_ROW_AS_BASE", includeBase: true },
  },
  TGT_TWO_AROUND: {
    kind: "BINDING_DERIVED",
    side: "ENEMY",
    count: 2,
    base: BASE,
    area: { kind: "ADJACENT_ORTHOGONAL", includeBase: true },
  },
  TGT_ROW_OR_ADJACENT: {
    kind: "BINDING_DERIVED",
    side: "ENEMY",
    base: BASE,
    area: { kind: "SAME_ROW_AS_BASE", includeBase: true },
    fallback: {
      kind: "BINDING_DERIVED",
      side: "ENEMY",
      base: BASE,
      area: { kind: "ADJACENT_ORTHOGONAL" },
    },
  },
  TGT_ROW_OR_OTHER: {
    kind: "BINDING_DERIVED",
    side: "ENEMY",
    base: BASE,
    area: { kind: "SAME_ROW_AS_BASE", includeBase: true },
    fallback: { kind: "SELECT", side: "ENEMY", count: 1 },
  },
  TGT_ROW: {
    kind: "BINDING_DERIVED",
    side: "ENEMY",
    base: BASE,
    area: { kind: "SAME_ROW_AS_BASE", includeBase: true },
  },
  TGT_ADJACENT: {
    kind: "BINDING_DERIVED",
    side: "ENEMY",
    base: BASE,
    area: { kind: "ADJACENT_ORTHOGONAL" },
  },
  TGT_ADJACENT_TWO: {
    kind: "BINDING_DERIVED",
    side: "ENEMY",
    count: 2,
    base: BASE,
    order: ["ADJACENT_DIRECTION"],
    area: { kind: "ADJACENT_ORTHOGONAL" },
  },
  TGT_COLUMN_OTHER: {
    kind: "BINDING_DERIVED",
    side: "ENEMY",
    base: BASE,
    area: { kind: "SAME_COLUMN_AS_BASE" },
  },
};
const TRIGGER_SELECTORS: Readonly<Record<string, TargetSelectorDefinitionInput>> = {
  TGT_TRIGGER: { kind: "TRIGGER_TARGET", side: "ENEMY" },
  TGT_TRIGGER_ROW: {
    kind: "BINDING_DERIVED",
    side: "ENEMY",
    base: { kind: "TRIGGER_TARGET" },
    area: { kind: "SAME_ROW_AS_BASE", includeBase: true },
  },
};

const bindingsOf = (selectors: Readonly<Record<string, TargetSelectorDefinitionInput>>) =>
  Object.entries(selectors).map(([targetBindingId, selector]) => ({
    targetBindingId,
    selector,
    optional: true,
  }));

function hit(target: Target, attackKey?: string, effectActionDefinitionId = "ACT_HIT"): Step {
  return {
    kind: "ACTION",
    target,
    actions: [{ effectActionDefinitionId, ...(attackKey === undefined ? {} : { attackKey }) }],
  };
}

function attack(
  attackType: string,
  origin: AttackDefinitionInput["origin"],
  attackKey = "MAIN",
): AttackDefinitionInput {
  return { attackKey, attackType, origin };
}

const LAST_HIT = { kind: "LAST_RESULT", field: "wasApplied", op: "EQ", value: true };
const ALWAYS = { kind: "TRUE" };
const NEVER = { kind: "NOT", condition: ALWAYS };
const SOMETIMES = {
  kind: "TARGET_STATE",
  target: BASE,
  field: "HP_RATIO",
  op: "LT",
  value: 0.5,
};
const branch = (
  thenSteps: readonly Step[],
  elseSteps: readonly Step[] = [],
  condition: NonNullable<Step["condition"]> = SOMETIMES,
): Step => ({
  kind: "BRANCH",
  condition,
  thenSteps,
  elseSteps,
});
const onlyFrontRow = (step: Step): Step => ({
  ...step,
  targetCondition: {
    kind: "TARGET_STATE",
    target: step.target!,
    field: "POSITION_ROW",
    op: "EQ",
    value: "FRONT",
  },
});
const ADJACENT_HIT = hit(binding("TGT_ADJACENT"), "MAIN");
const ROW_HIT = hit(binding("TGT_ROW"), "MAIN");
const RANGE_FROM_BASE = [attack("RANGE", binding("TGT_BASE"))];

const single = (id = "TGT_BASE") => attack("SINGLE", binding(id));
const first = (id: string) => ({ kind: "FIRST_OF_BINDING", targetBindingId: id });

const blindnessShared = (step: Step): Step => ({
  ...step,
  actions: (step.actions ?? []).map((action) => ({ ...action, blindnessGroupKey: "SPLIT" })),
});

function build(
  resolution: Partial<EffectSequenceInput>,
  eventType?: string,
  targetSelector = "ANY",
): CatalogIndex {
  const input: SkillDefinitionInput = {
    skillDefinitionId: "SKL_1",
    skillType: eventType === undefined ? "AS" : "PS",
    cost: { resource: eventType === undefined ? "AP" : "PP", amount: 1 },
    ...(eventType === undefined
      ? {}
      : { triggers: [{ eventType, sourceSelector: "ANY", targetSelector }] }),
    resolution: {
      kind: "IMMEDIATE",
      targetBindings: bindingsOf(
        eventType === undefined ? SELECTORS : { ...SELECTORS, ...TRIGGER_SELECTORS },
      ),
      steps: [],
      ...resolution,
    },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {},
    metadata: { displayName: "1" },
  };
  return buildCatalogIndex({
    units: [],
    skills: [createSkillDefinition(input)],
    effectActions: [damage, heal, giftDamage, gift],
    memories: [],
  });
}

function violationsOf(run: () => unknown): readonly CatalogIntegrityViolation[] {
  try {
    run();
  } catch (error) {
    if (error instanceof CatalogIntegrityError) {
      return error.violations;
    }
    throw error;
  }
  return [];
}

type Attacks = readonly [
  attacks: readonly AttackDefinitionInput[],
  steps: readonly Step[],
  eventType?: string,
  targetSelector?: string,
];

const rulesOf = ([attacks, steps, eventType, targetSelector]: Attacks) =>
  violationsOf(() => build({ attacks, steps }, eventType, targetSelector)).map(({ rule }) => rule);

describe("攻撃定義とDAMAGE参照の照合 (B32〜B34, B37, B38)", () => {
  const accepted: readonly (readonly [string, ...Attacks])[] = [
    ["単体", [single()], [hit(BASE, "MAIN")]],
    [
      "複数体指定は選択順の先頭が起点",
      [attack("MULTIPLE", first("TGT_THREE"))],
      [hit(binding("TGT_THREE"), "MAIN")],
    ],
    [
      "全体は同じ選択の先頭を起点にできる",
      [attack("RANGE", first("TGT_ALL"))],
      [hit(binding("TGT_ALL"), "MAIN")],
    ],
    [
      "全体でも起点だけ条件が違えば専用の単体選択",
      [attack("RANGE", BASE)],
      [hit(binding("TGT_ALL"), "MAIN")],
    ],
    ["横一列は基準の1体が起点", [attack("RANGE", BASE)], [hit(binding("TGT_ROW"), "MAIN")]],
    [
      "起点と隣接対象の2参照を1攻撃にまとめる",
      [attack("RANGE", BASE)],
      [hit(BASE, "MAIN"), hit(binding("TGT_ADJACENT_TWO"), "MAIN")],
    ],
    [
      "隣接だけの独立した攻撃は隣接の先頭が起点",
      [single(), attack("RANGE", first("TGT_ADJACENT"), "ADJACENT")],
      [hit(BASE, "MAIN"), hit(binding("TGT_ADJACENT"), "ADJACENT")],
    ],
    [
      "同じ縦列のもう1体は盤面が2行なので単体",
      [single("TGT_COLUMN_OTHER")],
      [hit(binding("TGT_COLUMN_OTHER"), "MAIN")],
    ],
    [
      "発動元への反撃",
      [attack("SINGLE", { kind: "TRIGGER_SOURCE" })],
      [hit({ kind: "TRIGGER_SOURCE" }, "MAIN")],
      "DamageApplied",
    ],
    [
      "元使用の主対象への追撃",
      [attack("SINGLE", { kind: "TRIGGER_PRIMARY_TARGET" })],
      [hit({ kind: "TRIGGER_PRIMARY_TARGET" }, "MAIN")],
      "SkillUseCompleted",
    ],
    [
      "契機の対象が必ず1体のイベント",
      [attack("SINGLE", { kind: "TRIGGER_TARGET_SINGLE" })],
      [hit({ kind: "TRIGGER_TARGET" }, "MAIN")],
      "EffectApplied",
    ],
    [
      "契機の対象を選び直した束縛",
      [single("TGT_TRIGGER")],
      [hit(binding("TGT_TRIGGER"), "MAIN")],
      "DamageApplied",
    ],
    [
      "契機の対象を基準にした範囲",
      [attack("RANGE", { kind: "TRIGGER_TARGET_SINGLE" })],
      [hit(binding("TGT_TRIGGER_ROW"), "MAIN")],
      "EffectApplied",
      "ENEMY",
    ],
    [
      "分岐ごとに種別が違えば攻撃を分ける",
      [attack("SINGLE", BASE, "MAIN_SINGLE"), attack("RANGE", BASE, "MAIN_RANGE")],
      [
        {
          kind: "BRANCH",
          condition: { kind: "TRUE" },
          thenSteps: [hit(BASE, "MAIN_SINGLE")],
          elseSteps: [hit(binding("TGT_ROW"), "MAIN_RANGE")],
        },
      ],
    ],
    [
      "通常stepと分岐をまたぐ同じ攻撃",
      [single()],
      [
        hit(BASE, "MAIN"),
        { kind: "BRANCH", condition: { kind: "TRUE" }, thenSteps: [hit(BASE, "MAIN")] },
      ],
    ],
    [
      "同じ繰り返しの中の2参照",
      [single()],
      [{ kind: "REPEAT", count: 2, steps: [hit(BASE, "MAIN"), hit(BASE, "MAIN")] }],
    ],
    [
      "分割した2参照の暗闇判定の共有",
      RANGE_FROM_BASE,
      [blindnessShared(hit(BASE, "MAIN")), blindnessShared(ADJACENT_HIT)],
    ],
    [
      "分岐のどちらでも起点を攻撃する",
      RANGE_FROM_BASE,
      [branch([hit(BASE, "MAIN"), ADJACENT_HIT], [ROW_HIT])],
    ],
    ["分岐の一方だけ攻撃する", RANGE_FROM_BASE, [branch([ROW_HIT])]],
    [
      "起点は分岐の前に攻撃済み",
      RANGE_FROM_BASE,
      [hit(BASE, "MAIN"), branch([ADJACENT_HIT]), onlyFrontRow(ROW_HIT)],
    ],
    ["起点は分岐の後に攻撃する", RANGE_FROM_BASE, [branch([ADJACENT_HIT]), hit(BASE, "MAIN")]],
    [
      "範囲の条件を起点の選択も満たす",
      [attack("RANGE", binding("TGT_FRONT_ONE"))],
      [hit(binding("TGT_FRONT_ALL"), "MAIN")],
    ],
    [
      "常に成立する条件のelseは実行されない",
      RANGE_FROM_BASE,
      [branch([ROW_HIT], [ADJACENT_HIT], ALWAYS)],
    ],
    [
      "定数の組み合わせで成立しないthenは実行されない",
      RANGE_FROM_BASE,
      [branch([ADJACENT_HIT], [ROW_HIT], { kind: "AND", conditions: [SOMETIMES, NEVER] })],
    ],
    [
      "成立しないstepの攻撃は経路に数えない",
      RANGE_FROM_BASE,
      [branch([ROW_HIT]), { ...ADJACENT_HIT, stepCondition: NEVER }],
    ],
    [
      "必ず成立する対象ごとの条件は起点を外さない",
      RANGE_FROM_BASE,
      [{ ...ROW_HIT, targetCondition: { kind: "AND", conditions: [ALWAYS, ALWAYS] } }],
    ],
    [
      "重み0の抽選枝は選ばれない",
      RANGE_FROM_BASE,
      [
        {
          kind: "RANDOM_BRANCH",
          mode: "WEIGHTED_ONE",
          branches: [
            { weight: 1, steps: [ROW_HIT] },
            { weight: 0, steps: [ADJACENT_HIT] },
          ],
        },
      ],
    ],
    [
      "確率1の独立抽選は必ず起点を攻撃する",
      RANGE_FROM_BASE,
      [
        {
          kind: "RANDOM_BRANCH",
          mode: "INDEPENDENT",
          branches: [
            { probability: 1, steps: [hit(BASE, "MAIN")] },
            { probability: 0.5, steps: [ADJACENT_HIT] },
          ],
        },
      ],
    ],
    [
      "確率0の独立抽選は攻撃しない",
      RANGE_FROM_BASE,
      [
        {
          kind: "RANDOM_BRANCH",
          mode: "INDEPENDENT",
          branches: [
            { probability: 0.5, steps: [ROW_HIT] },
            { probability: 0, steps: [ADJACENT_HIT] },
          ],
        },
      ],
    ],
  ];
  it.each(accepted.map(([name, ...attacks]) => ({ name, attacks })))(
    "UT-CAT-ATK-001: $name を受理する",
    ({ attacks }) => {
      expect(rulesOf(attacks)).toEqual([]);
    },
  );

  const rejected: readonly (readonly [string, string, ...Attacks])[] = [
    [
      "単体の攻撃が別の対象へ向かう",
      "ATTACK_TARGET_MISMATCH",
      [single()],
      [hit(binding("TGT_OTHER"), "MAIN")],
    ],
    [
      "範囲の参照を単体と宣言",
      "ATTACK_TARGET_MISMATCH",
      [single()],
      [hit(binding("TGT_ROW"), "MAIN")],
    ],
    [
      "全体選択を複数体指定と宣言",
      "ATTACK_TARGET_MISMATCH",
      [attack("MULTIPLE", first("TGT_ALL"))],
      [hit(binding("TGT_ALL"), "MAIN")],
    ],
    [
      "複数体指定を範囲と宣言",
      "ATTACK_TARGET_MISMATCH",
      [attack("RANGE", first("TGT_THREE"))],
      [hit(binding("TGT_THREE"), "MAIN")],
    ],
    [
      "単体だけの攻撃を範囲と宣言",
      "ATTACK_TARGET_MISMATCH",
      [attack("RANGE", BASE)],
      [hit(BASE, "MAIN")],
    ],
    [
      "別の1体を基準にした範囲",
      "ATTACK_TARGET_MISMATCH",
      [attack("RANGE", binding("TGT_OTHER"))],
      [hit(binding("TGT_ROW"), "MAIN")],
    ],
    [
      "横一列の先頭を起点にする",
      "ATTACK_TARGET_MISMATCH",
      [attack("RANGE", first("TGT_ROW"))],
      [hit(binding("TGT_ROW"), "MAIN")],
    ],
    [
      "起点がどの参照の対象にも入らない",
      "ATTACK_ORIGIN_NOT_ATTACKED",
      [attack("RANGE", BASE)],
      [hit(binding("TGT_ADJACENT"), "MAIN")],
    ],
    [
      "起点の1体を除いた全体選択",
      "ATTACK_ORIGIN_NOT_ATTACKED",
      [attack("RANGE", BASE)],
      [hit(binding("TGT_OTHERS"), "MAIN")],
    ],
    [
      "分岐の一方では隣接だけを攻撃する",
      "ATTACK_ORIGIN_NOT_ATTACKED",
      RANGE_FROM_BASE,
      [branch([hit(BASE, "MAIN")], [ADJACENT_HIT])],
    ],
    [
      "起点への攻撃が分岐の一方にしか無い",
      "ATTACK_ORIGIN_NOT_ATTACKED",
      RANGE_FROM_BASE,
      [branch([hit(BASE, "MAIN")]), ADJACENT_HIT],
    ],
    [
      "起点への攻撃を条件付きのstepに置く",
      "ATTACK_ORIGIN_NOT_ATTACKED",
      RANGE_FROM_BASE,
      [ADJACENT_HIT, { ...hit(BASE, "MAIN"), stepCondition: LAST_HIT }],
    ],
    [
      "対象ごとの条件が起点を外し得る",
      "ATTACK_ORIGIN_NOT_ATTACKED",
      RANGE_FROM_BASE,
      [onlyFrontRow(ROW_HIT)],
    ],
    [
      "抽選の片方では隣接だけを攻撃する",
      "ATTACK_ORIGIN_NOT_ATTACKED",
      RANGE_FROM_BASE,
      [
        {
          kind: "RANDOM_BRANCH",
          mode: "WEIGHTED_ONE",
          branches: [
            { weight: 1, steps: [ROW_HIT] },
            { weight: 1, steps: [ADJACENT_HIT] },
          ],
        },
      ],
    ],
    [
      "独立した抽選で起点への攻撃だけ外れ得る",
      "ATTACK_ORIGIN_NOT_ATTACKED",
      RANGE_FROM_BASE,
      [
        {
          kind: "RANDOM_BRANCH",
          mode: "INDEPENDENT",
          branches: [
            { probability: 0.5, steps: [hit(BASE, "MAIN")] },
            { probability: 0.5, steps: [ADJACENT_HIT] },
          ],
        },
      ],
    ],
    [
      "成立しない条件の分岐にしか起点への攻撃が無い",
      "ATTACK_ORIGIN_NOT_ATTACKED",
      RANGE_FROM_BASE,
      [branch([hit(BASE, "MAIN")], [], NEVER), ADJACENT_HIT],
    ],
    ...(
      [
        ["起点と逆の陣営の全体", "TGT_ALLIES"],
        ["起点と逆の陣営に絞った範囲", "TGT_ALLY_ROW"],
        ["起点の選択には無い条件で絞った範囲", "TGT_FRONT_ROW"],
        ["起点の選択には無い条件で絞った全体", "TGT_FRONT_ALL"],
        ["人数の上限で起点が漏れ得る範囲", "TGT_TWO_AROUND"],
        ["代替の選択が起点を含まない範囲", "TGT_ROW_OR_ADJACENT"],
      ] as const
    ).map(
      ([name, id]) =>
        [name, "ATTACK_ORIGIN_NOT_ATTACKED", RANGE_FROM_BASE, [hit(binding(id), "MAIN")]] as const,
    ),
    [
      "代替の選択が起点と無関係",
      "ATTACK_TARGET_MISMATCH",
      RANGE_FROM_BASE,
      [hit(binding("TGT_ROW_OR_OTHER"), "MAIN")],
    ],
    [
      "契機の対象の陣営が範囲の陣営と一致しない場合がある",
      "ATTACK_ORIGIN_NOT_ATTACKED",
      [attack("RANGE", { kind: "TRIGGER_TARGET_SINGLE" })],
      [hit(binding("TGT_TRIGGER_ROW"), "MAIN")],
      "EffectApplied",
    ],
    [
      "複数体の選択でも対象ごとの条件が先頭を外し得る",
      "ATTACK_ORIGIN_NOT_ATTACKED",
      [attack("MULTIPLE", first("TGT_THREE"))],
      [onlyFrontRow(hit(binding("TGT_THREE"), "MAIN"))],
    ],
    [
      "複数体の選択を単体の起点に使う",
      "ATTACK_ORIGIN_NOT_SINGLE",
      [attack("SINGLE", binding("TGT_THREE"))],
      [hit(binding("TGT_THREE"), "MAIN")],
    ],
    [
      "対象が複数になり得る契機の束縛",
      "ATTACK_ORIGIN_NOT_SINGLE",
      [single("TGT_TRIGGER")],
      [hit(binding("TGT_TRIGGER"), "MAIN")],
      "SkillUseCompleted",
    ],
    [
      "対象が複数になり得る契機の直接参照",
      "TRIGGER_TARGET_SINGLE_NOT_GUARANTEED",
      [attack("SINGLE", { kind: "TRIGGER_TARGET_SINGLE" })],
      [hit({ kind: "TRIGGER_TARGET" }, "MAIN")],
      "SkillUseCompleted",
    ],
    [
      "攻撃でない効果への指定",
      "ATTACK_KEY_ON_NON_ATTACK",
      [single()],
      [hit(BASE, "MAIN"), hit(BASE, "MAIN", "ACT_HEAL")],
    ],
    [
      "HPコスト（自身へのDAMAGE）への指定",
      "ATTACK_KEY_ON_NON_ATTACK",
      [single()],
      [hit(BASE, "MAIN"), hit({ kind: "SELF" }, "MAIN")],
    ],
    ["参照の無い攻撃定義", "UNUSED_ATTACK_DEFINITION", [single()], [hit({ kind: "SELF" })]],
    [
      "共有する相手のいない暗闇判定の共有キー",
      "BLINDNESS_GROUP_NOT_SHARED",
      RANGE_FROM_BASE,
      [blindnessShared(hit(BASE, "MAIN")), ADJACENT_HIT],
    ],
    [
      "別の攻撃にだけある同じ共有キー",
      "BLINDNESS_GROUP_NOT_SHARED",
      [single(), { ...single(), attackKey: "EXTRA" }],
      [
        blindnessShared(hit(BASE, "MAIN")),
        blindnessShared(hit(BASE, "MAIN")),
        blindnessShared(hit(BASE, "EXTRA")),
      ],
    ],
    [
      "繰り返しの内外にまたがる",
      "ATTACK_CROSSES_REPEAT_BOUNDARY",
      [single()],
      [hit(BASE, "MAIN"), { kind: "REPEAT", count: 2, steps: [hit(BASE, "MAIN")] }],
    ],
    [
      "別々の繰り返しにまたがる",
      "ATTACK_CROSSES_REPEAT_BOUNDARY",
      [single()],
      [
        { kind: "REPEAT", count: 2, steps: [hit(BASE, "MAIN")] },
        { kind: "REPEAT", count: 2, steps: [hit(BASE, "MAIN")] },
      ],
    ],
    [
      "入れ子の繰り返しにまたがる",
      "ATTACK_CROSSES_REPEAT_BOUNDARY",
      [single()],
      [
        {
          kind: "REPEAT",
          count: 2,
          steps: [hit(BASE, "MAIN"), { kind: "REPEAT", count: 2, steps: [hit(BASE, "MAIN")] }],
        },
      ],
    ],
  ];
  it.each(rejected.map(([name, rule, ...attacks]) => ({ name, rule, attacks })))(
    "UT-CAT-ATK-002: $name を $rule で拒否する",
    ({ rule, attacks }) => {
      expect(rulesOf(attacks)).toEqual([rule]);
    },
  );

  it("UT-CAT-ATK-003: 違反は攻撃定義とDAMAGE参照の位置を示す", () => {
    const branch: Step = {
      kind: "BRANCH",
      condition: { kind: "TRUE" },
      thenSteps: [{ kind: "REPEAT", count: 2, steps: [hit(BASE, "MAIN")] }],
    };
    const [violation] = violationsOf(() =>
      build({ attacks: [single()], steps: [hit(BASE, "MAIN"), branch] }),
    );
    expect(violation?.targetId).toBe("SKL_1");
    expect(violation?.message).toContain('resolution.attacks "MAIN"');
    expect(violation?.message).toContain("resolution.steps[0].actions[0]");
    expect(violation?.message).toContain("resolution.steps[1].thenSteps[0].steps[0].actions[0]");
  });

  it("UT-CAT-ATK-007: 起点を攻撃しない経路は、その経路にある参照の位置を示す", () => {
    const [violation] = violationsOf(() =>
      build({ attacks: RANGE_FROM_BASE, steps: [branch([ROW_HIT], [ADJACENT_HIT])] }),
    );
    expect(violation?.message).toContain("resolution.steps[0].elseSteps[0].actions[0]");
  });

  it("UT-CAT-ATK-004: 帰属の無いDAMAGE参照を位置付きで拒否し、攻撃以外と自身へのDAMAGEには求めない", () => {
    const violations = violationsOf(() =>
      build({
        attacks: [single()],
        steps: [
          hit(BASE, "MAIN"),
          { kind: "REPEAT", count: 2, steps: [hit(binding("TGT_OTHER"))] },
          hit(BASE, undefined, "ACT_HEAL"),
          hit({ kind: "SELF" }),
        ],
      }),
    );
    expect(violations).toEqual([
      expect.objectContaining({ targetId: "SKL_1", rule: "DAMAGE_WITHOUT_ATTACK_KEY" }),
    ]);
    expect(violations[0]?.message).toContain("resolution.steps[1].steps[0].actions[0]");
    expect(violations[0]?.message).toContain('"ACT_HIT"');
  });

  it("UT-CAT-ATK-005: チャージ解放側の攻撃も同じ規則で検査する", () => {
    const charge = (steps: readonly Step[]) =>
      buildCatalogIndex({
        units: [],
        skills: [
          createSkillDefinition({
            skillDefinitionId: "SKL_1",
            skillType: "EX",
            cost: { resource: "EX_GAUGE", amount: 1 },
            resolution: {
              kind: "CHARGE",
              steps: [],
              chargeRelease: {
                targetBindings: bindingsOf(SELECTORS),
                attacks: [single()],
                steps,
              },
            },
            cooldown: { unit: "ACTION", count: 0 },
            traits: {},
            metadata: { displayName: "1" },
          }),
        ],
        effectActions: [damage],
        memories: [],
      });
    expect(violationsOf(() => charge([hit(BASE, "MAIN")]))).toEqual([]);
    const [violation] = violationsOf(() => charge([hit(binding("TGT_OTHER"), "MAIN")]));
    expect(violation?.message).toContain("resolution.chargeRelease.steps[0].actions[0]");
  });

  it("UT-CAT-ATK-014 [R-SKL-03]: 使用者のマーカーを消費する追加ヒットは、対象が1体の攻撃でだけ使える", () => {
    const giftHit = (target: Target, attackKey?: string) => hit(target, attackKey, "ACT_GIFT_HIT");
    expect(rulesOf([[single()], [giftHit(BASE, "MAIN")]])).toEqual([]);
    expect(
      rulesOf([[attack("MULTIPLE", first("TGT_THREE"))], [giftHit(binding("TGT_THREE"), "MAIN")]]),
    ).toEqual(["SELF_MARKER_HITS_ON_MULTIPLE_TARGETS"]);
    expect(rulesOf([RANGE_FROM_BASE, [giftHit(binding("TGT_ROW"), "MAIN")]])).toEqual([
      "SELF_MARKER_HITS_ON_MULTIPLE_TARGETS",
    ]);
    // 自身へのDAMAGE（HPコスト）は攻撃ではなく、追加ヒットを足す相手がいない。
    expect(rulesOf([[], [giftHit({ kind: "SELF" })]])).toEqual([
      "SELF_MARKER_HITS_ON_MULTIPLE_TARGETS",
    ]);
  });

  it("UT-CAT-ATK-006: 攻撃を持てないメモリーの攻撃定義を拒否する", () => {
    const memory = createMemoryDefinition({
      memoryDefinitionId: "MEM_1",
      triggeredEffects: [
        {
          trigger: { eventType: "TurnStarted", sourceSelector: "ANY", targetSelector: "ANY" },
          effectSequence: {
            targetBindings: [
              {
                targetBindingId: "TGT_ALL",
                selector: { kind: "SELECT", side: "ENEMY", count: "ALL" },
              },
            ],
            attacks: [attack("RANGE", first("TGT_ALL"))],
            steps: [hit(binding("TGT_ALL"), undefined, "ACT_MARK")],
          },
        },
      ],
      metadata: { displayName: "1" },
    });
    const marker = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_MARK",
        kind: "APPLY_MARKER",
        payload: {
          markerId: "MARKER_1",
          stack: { policy: "ADD", max: null },
          duration: { dispellable: false, linkedEffectGroupId: null },
        },
      },
      "effectAction",
    );
    const violations = violationsOf(() =>
      buildCatalogIndex({ units: [], skills: [], effectActions: [marker], memories: [memory] }),
    );
    expect(violations.map(({ rule }) => rule)).toEqual(["UNUSED_ATTACK_DEFINITION"]);
  });
});
