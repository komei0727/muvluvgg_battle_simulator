/**
 * 退役したテストケースIDの台帳。番号の再利用は過去の証跡との衝突を生むため、
 * ここに載るIDは欠番のまま維持し、復活も再割当もしない
 * （`retired-test-case-ids.test.ts` の `UT-TRACEABILITY-011` が機械検査する）。
 */

export interface RetiredTestCaseId {
  readonly id: string;
  readonly retiredIn: string;
  readonly reason: string;
}

export const RETIRED_TEST_CASE_IDS: readonly RetiredTestCaseId[] = [
  {
    id: "SCN-BTL-022",
    retiredIn: "Issue #352",
    reason:
      "未実装Capabilityの拒否シナリオ。Capability概念自体の廃止（REF-023）で検証対象が消滅した。",
  },
  {
    id: "API-CONTRACT-011",
    retiredIn: "Issue #352",
    reason: "Capability概念の廃止（REF-023）に伴い削除された。",
  },
  {
    id: "UT-CAT-ACT-038",
    retiredIn: "Issue #352",
    reason: "Capability概念の廃止（REF-023）に伴い削除された。",
  },
  {
    id: "UT-R-EFF-01-026",
    retiredIn: "Issue #352",
    reason: "Capability概念の廃止（REF-023）に伴い削除された。",
  },
  {
    id: "UT-R-HEAL-04-003",
    retiredIn: "Issue #352",
    reason: "Capability概念の廃止（REF-023）に伴い削除された。",
  },
  {
    id: "UT-PREFLIGHT-004",
    retiredIn: "Issue #352",
    reason: "Capability概念の廃止（REF-023）に伴い削除された。",
  },
  {
    id: "UT-BATTLE-015",
    retiredIn: "PR #152",
    reason: "0コストPS適用を検証する不正なテストケースだったため削除された。",
  },
  {
    id: "SCN-BTL-033",
    retiredIn: "Issue #838",
    reason:
      "最大HP1のマオ（委員会）AS1のHP消費で同時全滅を作っていたが、HP消費の整数化（R-ACTN-02・R-NUM-02）で0消費になり、本番Catalogで同時全滅を作れなくなったため削除した。同時全滅の規則はUT-R-TWR-04-003・UT-R-TWR-06-011/012が持つ。",
  },
  {
    id: "SCN-BTL-034",
    retiredIn: "Issue #838",
    reason:
      "最大HP1のマオ（委員会）AS1のHP消費で同時全滅を作っていたが、HP消費の整数化（R-ACTN-02・R-NUM-02）で0消費になり、本番Catalogで同時全滅を作れなくなったため削除した。同時全滅の規則はUT-R-TWR-04-003・UT-R-TWR-06-011/012が持つ。",
  },
  {
    id: "SCN-BTL-035",
    retiredIn: "Issue #838",
    reason:
      "最大HP1のマオ（委員会）AS1のHP消費で同時全滅を作っていたが、HP消費の整数化（R-ACTN-02・R-NUM-02）で0消費になり、本番Catalogで同時全滅を作れなくなったため削除した。同時全滅の規則はUT-R-TWR-04-003・UT-R-TWR-06-011/012が持つ。",
  },
  {
    id: "UT-R-PS-06-001",
    retiredIn: "Issue #1026",
    reason:
      "候補スタックの積み下ろし操作の単体検証。発動機会を読み取り専用にしてスタック操作を廃止した。深さ優先の順序はUT-R-PS-06-007以降とUT-R-ATM-01-011が持つ。",
  },
  {
    id: "UT-R-PS-06-002",
    retiredIn: "Issue #1026",
    reason:
      "候補スタックの積み下ろし操作の単体検証。発動機会を読み取り専用にしてスタック操作を廃止した。深さ優先の順序はUT-R-PS-06-007以降とUT-R-ATM-01-011が持つ。",
  },
  {
    id: "UT-R-PS-06-003",
    retiredIn: "Issue #1026",
    reason:
      "候補スタックの積み下ろし操作の単体検証。発動機会を読み取り専用にしてスタック操作を廃止した。深さ優先の順序はUT-R-PS-06-007以降とUT-R-ATM-01-011が持つ。",
  },
  {
    id: "UT-R-PS-06-004",
    retiredIn: "Issue #1026",
    reason:
      "候補スタックの積み下ろし操作の単体検証。発動機会を読み取り専用にしてスタック操作を廃止した。深さ優先の順序はUT-R-PS-06-007以降とUT-R-ATM-01-011が持つ。",
  },
  {
    id: "UT-R-PS-06-005",
    retiredIn: "Issue #1026",
    reason:
      "候補スタックの積み下ろし操作の単体検証。発動機会を読み取り専用にしてスタック操作を廃止した。深さ優先の順序はUT-R-PS-06-007以降とUT-R-ATM-01-011が持つ。",
  },
  {
    id: "UT-R-PS-06-006",
    retiredIn: "Issue #1026",
    reason:
      "候補スタックの積み下ろし操作の単体検証。発動機会を読み取り専用にしてスタック操作を廃止した。深さ優先の順序はUT-R-PS-06-007以降とUT-R-ATM-01-011が持つ。",
  },
];
