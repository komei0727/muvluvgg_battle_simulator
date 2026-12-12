import { useId } from "react";
import type {
  FormationSlotInput,
  Side,
  SideEnhancementInput,
} from "../../entities/battle-draft.js";
import type { UiViolation } from "../../entities/violation.js";
import type { BattleSimulationCatalogResponse } from "../../shared/api/api-contract.js";
import { Button } from "../../components/Button.js";
import { EnhancementPanel } from "./EnhancementPanel.js";
import { FormationGrid } from "./FormationGrid.js";
import type { FormationStatPreviewView } from "./FormationGrid.js";
import type { UnitSlotBadge } from "./UnitSlot.js";
import { MemorySlot } from "./MemorySlot.js";
import { memorySlotKeyOf } from "./types.js";
import styles from "./FormationEditor.module.css";

export type { FormationStatPreviewView };

export interface FormationEditorProps {
  readonly side: Side;
  readonly slots: readonly FormationSlotInput[];
  readonly memoryDefinitionIds: readonly (string | undefined)[];
  readonly catalog: BattleSimulationCatalogResponse;
  readonly violations: readonly UiViolation[];
  readonly disabled: boolean;
  readonly imageMap?: Readonly<Record<string, string>>;
  readonly enhancement: SideEnhancementInput;
  /**
   * UI-AC-027: 枠hover／focusで見せる開始時ステータス。値の算出はサーバー側。
   * 省略時は未取得扱い —— プレビューは編成入力の付加情報であり、これが無くても
   * 編成そのものは成立する。
   */
  readonly statPreview?: FormationStatPreviewView;
  /** UI-AC-034: 補正前ステータスの表示。両陣営で1つの切替を共有する。 */
  readonly showBaseStats?: boolean;
  /** `slotKey`ごとの予告表示（総力戦の「再登場 −99%」）。検証ではなく送信を止めない。 */
  readonly slotBadges?: ReadonlyMap<string, UnitSlotBadge>;
  readonly onOpenUnitSelection: (slotKey: string) => void;
  readonly onOpenMemorySelection: (side: Side, index: number) => void;
  readonly onOpenUnitEnhancement: (slotKey: string) => void;
  /** UI-AC-032: 同一陣営内のユニット移動・入れ替えintent。 */
  readonly onMoveUnit: (fromSlotKey: string, toSlotKey: string) => void;
  readonly onEnhancementToggle: (side: Side, enabled: boolean) => void;
  readonly onAcademyLevelChange: (
    side: Side,
    group: "unitTypes" | "attributes",
    key: string,
    value: number | "",
  ) => void;
  readonly onLevelLinkToggle: (side: Side, enabled: boolean) => void;
  readonly onLevelLinkChange: (side: Side, value: number | "") => void;
  /**
   * 01_UI要求・画面設計.md §5.11: 見出しの横に「保存／呼び出し」を出す。渡さない呼び出し
   * （戦術演習の敵）にはボタンが出ない。
   */
  readonly onOpenSavedFormations?: () => void;
  /** 保存した編成を呼び出してCatalogに無い定義を空にした件数の通知。見出しの下に出す。 */
  readonly loadNotice?: { readonly id: number; readonly message: string };
}

function hasErrorFor(violations: readonly UiViolation[], slotKey: string): boolean {
  return violations.some((v) => v.slotKey === slotKey && v.severity === "error");
}

// docs/ui-design/01_UI要求・画面設計.md §5.1/§5.3, §4 page composition.
export function FormationEditor({
  side,
  slots,
  memoryDefinitionIds,
  catalog,
  violations,
  disabled,
  imageMap,
  enhancement,
  statPreview = { status: "unavailable" },
  showBaseStats = false,
  slotBadges,
  onOpenUnitSelection,
  onOpenMemorySelection,
  onOpenUnitEnhancement,
  onEnhancementToggle,
  onAcademyLevelChange,
  onLevelLinkToggle,
  onLevelLinkChange,
  onMoveUnit,
  onOpenSavedFormations,
  loadNotice,
}: FormationEditorProps) {
  const headingId = useId();
  const sideLabelEn = side === "ally" ? "ALLY" : "ENEMY";
  const sideLabelJa = side === "ally" ? "味方" : "敵";
  const sideClass = side === "ally" ? styles["ally"] : styles["enemy"];

  return (
    <section className={`${styles["side"] ?? ""} ${sideClass ?? ""}`} aria-labelledby={headingId}>
      <div className={styles["heading"]}>
        <h3 id={headingId} className={styles["headingText"]}>
          {sideLabelEn} FORMATION
        </h3>
        <div className={styles["headingActions"]}>
          {onOpenSavedFormations !== undefined ? (
            <Button
              variant="ghost"
              className={styles["savedFormationsButton"]}
              disabled={disabled}
              onClick={onOpenSavedFormations}
            >
              保存／呼び出し
            </Button>
          ) : null}
          <span className={styles["badge"]}>{sideLabelJa}</span>
        </div>
      </div>
      {/* 呼び出しの結果を読み上げる。領域を隠すとアクセシビリティツリーから外れて出た時点の
          変化が伝わらないため、領域は常に置き、見た目のある通知だけを中へ出し入れする。 */}
      <div role="status">
        {loadNotice !== undefined ? (
          // 呼び出しごとに作り直し、同じ文言の結果でも領域の中のDOMを変えて読み上げさせる。
          <p key={loadNotice.id} className={styles["loadNotice"]}>
            {loadNotice.message}
          </p>
        ) : null}
      </div>

      <FormationGrid
        slots={slots}
        catalog={catalog}
        violations={violations}
        disabled={disabled}
        {...(imageMap !== undefined ? { imageMap } : {})}
        statPreview={statPreview}
        showBaseStats={showBaseStats}
        onOpenUnitSelection={onOpenUnitSelection}
        onMoveUnit={onMoveUnit}
        onOpenUnitEnhancement={onOpenUnitEnhancement}
        enhancementEnabled={enhancement.enabled}
        {...(slotBadges !== undefined ? { slotBadges } : {})}
      />

      <div className={styles["memoryArea"]}>
        <p className={styles["subheading"]}>{sideLabelEn} MEMORY / 0-6</p>
        <div className={styles["memoryGrid"]}>
          {memoryDefinitionIds.map((memoryDefinitionId, index) => {
            const memory = catalog.memories.find(
              (m) => m.memoryDefinitionId === memoryDefinitionId,
            );
            const memorySlotKey = memorySlotKeyOf(side, index);
            return (
              <MemorySlot
                key={index}
                index={index}
                {...(memory !== undefined ? { memory } : {})}
                hasError={hasErrorFor(violations, memorySlotKey)}
                disabled={disabled}
                {...(imageMap !== undefined ? { imageMap } : {})}
                onOpen={() => {
                  onOpenMemorySelection(side, index);
                }}
              />
            );
          })}
        </div>
      </div>

      <EnhancementPanel
        side={side}
        enhancement={enhancement}
        violations={violations}
        disabled={disabled}
        onToggle={(enabled) => {
          onEnhancementToggle(side, enabled);
        }}
        onAcademyLevelChange={(group, key, value) => {
          onAcademyLevelChange(side, group, key, value);
        }}
        onLevelLinkToggle={(enabled) => {
          onLevelLinkToggle(side, enabled);
        }}
        onLevelLinkChange={(value) => {
          onLevelLinkChange(side, value);
        }}
      />
    </section>
  );
}
