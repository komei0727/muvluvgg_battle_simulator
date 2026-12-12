import { render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BattleDetailsSection } from "./BattleDetailsSection.js";
import { createActionTraceResponse, TRACE_ROSTER } from "../../test/action-trace-response.js";
import type {
  BattleSimulationCatalogResponse,
  BattleSimulationResponse,
} from "../../shared/api/api-contract.js";

const response: BattleSimulationResponse = {
  schemaVersion: 1,
  battleId: "battle-1",
  catalogRevision: "rev-1",
  result: { outcome: "ALLY_WIN", completionReason: "ENEMY_DEFEATED", completedTurn: 3 },
  initialState: { units: [] },
  finalState: { units: [] },
  unitSummaries: [],
  events: [
    {
      sequence: 1,
      type: "BATTLE_STARTED",
      category: "FACT",
      turnNumber: 0,
      cycleNumber: 0,
      rootSequence: 1,
      targetUnitIds: [],
      details: { turnLimit: 10 },
      stateVersionBefore: 0,
      stateVersionAfter: 1,
      stateTransitionIndex: 0,
    },
  ],
  stateTransitions: [
    {
      causedBySequence: 1,
      stateVersionBefore: 0,
      stateVersionAfter: 1,
      delta: { battle: { battleStatus: { before: "READY", after: "RUNNING" } } },
    },
  ],
};

function stubDownload(): Blob[] {
  const blobs: Blob[] = [];
  Object.defineProperty(URL, "createObjectURL", {
    value: vi.fn((blob: Blob) => {
      blobs.push(blob);
      return "blob:generated";
    }),
    configurable: true,
  });
  Object.defineProperty(URL, "revokeObjectURL", { value: vi.fn(), configurable: true });
  return blobs;
}

const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");

afterEach(() => {
  vi.restoreAllMocks();
  for (const [name, descriptor] of [
    ["createObjectURL", originalCreateObjectURL],
    ["revokeObjectURL", originalRevokeObjectURL],
  ] as const) {
    if (descriptor === undefined) {
      Reflect.deleteProperty(URL, name);
    } else {
      Object.defineProperty(URL, name, descriptor);
    }
  }
});

describe("BattleDetailsSection", () => {
  it("UI-CT-063: DETAILEDの結果はタブを持たず、行動トレースとJSONのダウンロードだけを出す", () => {
    render(
      <BattleDetailsSection
        response={createActionTraceResponse()}
        logLevel="DETAILED"
        roster={TRACE_ROSTER}
      />,
    );

    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "行動トレースの再生" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "JSONをダウンロード" })).toBeInTheDocument();
    // 状態遷移の一覧は無くなったため、変化の表から移る導線も出さない
    expect(screen.queryByRole("button", { name: "状態遷移で開く" })).not.toBeInTheDocument();
  });

  it("UI-CT-228: 「JSONをダウンロード」で応答全体を<battleId>.jsonとして書き出す", async () => {
    const user = userEvent.setup();
    const blobs = stubDownload();
    const fileNames: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      fileNames.push(this.download);
    });
    const traced = createActionTraceResponse("battle-42");
    render(<BattleDetailsSection response={traced} logLevel="DETAILED" roster={TRACE_ROSTER} />);

    await user.click(screen.getByRole("button", { name: "JSONをダウンロード" }));

    expect(fileNames).toEqual(["battle-42.json"]);
    expect(blobs[0]?.type).toBe("application/json;charset=utf-8");
    expect(JSON.parse((await blobs[0]?.text()) ?? "{}")).toEqual(traced);
    expect(screen.queryByText(/ダウンロードを開始できませんでした/)).not.toBeInTheDocument();
  });

  it("UI-CT-229: ダウンロードできない環境では、押したボタンの近くにその旨を出す", async () => {
    const user = userEvent.setup();
    Object.defineProperty(URL, "createObjectURL", { value: undefined, configurable: true });
    render(<BattleDetailsSection response={response} logLevel="DETAILED" />);

    await user.click(screen.getByRole("button", { name: "JSONをダウンロード" }));

    expect(screen.getByText("この環境ではダウンロードを開始できませんでした。")).toBeVisible();
  });

  // M4.5 regression fixture (apps/ui/e2e/fixtures/battle-success.ts): units
  // without resources/cooldowns/charge, and an unrecognized future event type.
  // 行動トレースはこれらの欠落や未知のイベント種別を前提にせず表示できなければならない
  // （issue #100 acceptance criterion: M4.5 fixtureを引き続き表示できる）。
  it("renders an M4.5-shaped fixture (no resources/cooldowns/charge, unknown event type) without crashing", () => {
    const legacyResponse: BattleSimulationResponse = {
      schemaVersion: 1,
      battleId: "battle-e2e-001",
      catalogRevision: "rev-1",
      result: { outcome: "ALLY_WIN", completionReason: "ENEMY_DEFEATED", completedTurn: 2 },
      initialState: {
        units: [
          {
            battleUnitId: "bu-ally-1",
            unitDefinitionId: "UNIT_ALLY_A",
            side: "ALLY",
            combatStatus: "ACTIVE",
            hp: { current: 100, maximum: 100 },
          },
          {
            battleUnitId: "bu-enemy-1",
            unitDefinitionId: "UNIT_ENEMY_A",
            side: "ENEMY",
            combatStatus: "ACTIVE",
            hp: { current: 80, maximum: 80 },
          },
        ],
      },
      finalState: {
        units: [
          {
            battleUnitId: "bu-ally-1",
            unitDefinitionId: "UNIT_ALLY_A",
            side: "ALLY",
            combatStatus: "ACTIVE",
            hp: { current: 100, maximum: 100 },
          },
          {
            battleUnitId: "bu-enemy-1",
            unitDefinitionId: "UNIT_ENEMY_A",
            side: "ENEMY",
            combatStatus: "DEFEATED",
            hp: { current: 0, maximum: 80 },
          },
        ],
      },
      events: [
        {
          sequence: 0,
          type: "TURN_STARTED",
          category: "FACT",
          turnNumber: 1,
          cycleNumber: 1,
          rootSequence: 0,
          targetUnitIds: [],
          details: { turnNumber: 1 },
          stateVersionBefore: 0,
          stateVersionAfter: 1,
        },
        {
          sequence: 1,
          type: "DAMAGE_APPLIED",
          category: "FACT",
          turnNumber: 1,
          cycleNumber: 1,
          rootSequence: 1,
          sourceUnitId: "bu-ally-1",
          targetUnitIds: ["bu-enemy-1"],
          details: {
            targetUnitId: "bu-enemy-1",
            calculatedDamage: 80,
            hitPointDamage: 80,
            hpBefore: 80,
            hpAfter: 0,
          },
          stateVersionBefore: 1,
          stateVersionAfter: 2,
          stateTransitionIndex: 0,
        },
        {
          sequence: 2,
          type: "MYSTERIOUS_FUTURE_EVENT",
          category: "FACT",
          turnNumber: 2,
          cycleNumber: 1,
          rootSequence: 2,
          sourceUnitId: "bu-ally-1",
          targetUnitIds: ["bu-enemy-1"],
          details: { note: "not yet contracted by any milestone" },
          stateVersionBefore: 2,
          stateVersionAfter: 2,
        },
      ],
      unitSummaries: [],
      stateTransitions: [
        {
          causedBySequence: 1,
          stateVersionBefore: 1,
          stateVersionAfter: 2,
          delta: { units: { "bu-enemy-1": { hp: { current: 0 }, combatStatus: "DEFEATED" } } },
        },
      ],
    };

    render(<BattleDetailsSection response={legacyResponse} logLevel="DETAILED" />);

    expect(screen.getByRole("region", { name: "行動トレースの再生" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "盤面" })).toBeInTheDocument();
  });

  // UI-CT-062: ログ方針刷新2/3（Issue #464）。`SUMMARY`実行のレスポンスは
  // イベント・状態遷移・finalStateを持たない（3/3以降）。行動トレースを出したままにすると
  // 「空だが正常」に見え、実行が失敗したのか設定の問題なのか区別できない。
  it("UI-CT-062: SUMMARYで実行した結果は行動トレースの代わりに、詳細ログで実行し直す案内を出す", () => {
    render(<BattleDetailsSection response={response} logLevel="SUMMARY" />);

    expect(screen.queryByRole("region", { name: "行動トレースの再生" })).not.toBeInTheDocument();
    expect(
      screen.getByText("詳細ログ（DETAILED）で実行すると行動トレースを閲覧できます。"),
    ).toBeInTheDocument();
  });

  it("UI-CT-205/UI-AC-071: CatalogのスキルをRoster・全イベント列と合わせて解決し、行動トレースのスキルを表示名で出す", async () => {
    const user = userEvent.setup();
    const catalog: BattleSimulationCatalogResponse = {
      schemaVersion: 1,
      catalogRevision: "rev-1",
      units: [
        {
          unitDefinitionId: "UNIT_A",
          displayName: "【先駆】味方A",
          characterName: "味方A",
          attribute: "CUTE",
          unitType: "HUMANOID",
          role: "PHYSICAL_ATTACKER",
          positionAptitudes: ["FRONT"],
        },
      ],
      memories: [],
      skills: [
        {
          skillDefinitionId: "SKL_ALLY_AS",
          displayName: "スキル",
          skillType: "AS",
          slotLabel: "AS1",
        },
      ],
    };

    render(
      <BattleDetailsSection
        response={createActionTraceResponse()}
        catalog={catalog}
        logLevel="DETAILED"
        roster={TRACE_ROSTER}
      />,
    );

    const trace = screen.getByRole("region", { name: "行動トレースの再生" });
    await user.click(
      within(trace).getByRole("button", { name: "ターン1 【先駆】味方A 【先駆】味方A-AS1" }),
    );
    // 論理名は本文に出さずツールチップへ回す
    expect(within(trace).getByText("【先駆】味方A-AS1", { selector: "h3 span" })).toHaveAttribute(
      "title",
      "SKL_ALLY_AS",
    );
    expect(trace).not.toHaveTextContent("SKL_ALLY_AS");
  });
});
