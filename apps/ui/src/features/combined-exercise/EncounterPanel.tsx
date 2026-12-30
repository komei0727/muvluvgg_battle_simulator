import { useId } from "react";
import { ENCOUNTER_VIOLATION_PATH } from "./combined-exercise-draft-validation.js";
import { findEncounter, selectEncounterOptions } from "./encounter-options.js";
import { DefinitionImage } from "../../components/DefinitionImage.js";
import { attributeLabel } from "../../lib/attribute-label.js";
import type { UiColumn, UiRow } from "../../entities/battle-draft.js";
import type { UiViolation } from "../../entities/violation.js";
import type {
  BattleSimulationCatalogResponse,
  CatalogEncounter,
} from "../../shared/api/api-contract.js";
import styles from "./EncounterPanel.module.css";

export interface EncounterPanelProps {
  readonly catalog: BattleSimulationCatalogResponse;
  /** 一覧の既定を重ねた後の固定編成。一覧に無いIDのときは盤面を出さず選び直しを求める。 */
  readonly encounterId: string | undefined;
  readonly violations: readonly UiViolation[];
  readonly disabled: boolean;
  readonly imageMap?: Readonly<Record<string, string>>;
  readonly onSelectEncounter: (encounterId: string) => void;
}

const COLUMNS: readonly UiColumn[] = [0, 1, 2];
const ROWS: readonly { readonly row: UiRow; readonly heading: string; readonly label: string }[] = [
  { row: "FRONT", heading: "FRONT / 前衛", label: "前衛" },
  { row: "REAR", heading: "REAR / 後衛", label: "後衛" },
];

function EncounterSlot({
  position,
  unit,
  catalog,
  imageMap,
}: {
  readonly position: string;
  readonly unit: CatalogEncounter["units"][number] | undefined;
  readonly catalog: BattleSimulationCatalogResponse;
  readonly imageMap?: Readonly<Record<string, string>>;
}) {
  if (unit === undefined) {
    return (
      <li className={`${styles["slot"] ?? ""} ${styles["vacant"] ?? ""}`} aria-label={position}>
        <span>空き</span>
      </li>
    );
  }
  const definition = catalog.units.find(
    (candidate) => candidate.unitDefinitionId === unit.unitDefinitionId,
  );
  const displayName = definition?.displayName ?? unit.unitDefinitionId;
  return (
    <li
      className={[styles["slot"], unit.boss ? styles["boss"] : undefined].filter(Boolean).join(" ")}
      aria-label={position}
    >
      {/* 名前は画像の下に文字で出すため、代替表示を含む画像は読み上げから外す。 */}
      <span aria-hidden="true">
        <DefinitionImage
          definitionId={unit.unitDefinitionId}
          displayName={displayName}
          kind="unit"
          {...(imageMap !== undefined ? { imageMap } : {})}
        />
      </span>
      <span className={styles["body"]}>
        <span className={styles["name"]}>{displayName}</span>
        <span className={styles["tags"]}>
          {unit.boss ? (
            <span className={`${styles["tag"] ?? ""} ${styles["bossTag"] ?? ""}`}>ボス</span>
          ) : null}
          {definition !== undefined ? (
            <>
              <span className={styles["tag"]}>{attributeLabel(definition)}</span>
              <span className={styles["tag"]}>{definition.role}</span>
            </>
          ) : null}
        </span>
      </span>
    </li>
  );
}

function EncounterBoard({
  encounter,
  catalog,
  imageMap,
}: {
  readonly encounter: CatalogEncounter;
  readonly catalog: BattleSimulationCatalogResponse;
  readonly imageMap?: Readonly<Record<string, string>>;
}) {
  return (
    <div className={styles["board"]}>
      {ROWS.map(({ row, heading, label }) => (
        <div key={row} className={styles["rowGroup"]}>
          <p className={styles["rowLabel"]}>{heading}</p>
          <ul className={styles["rowSlots"]} aria-label={label}>
            {COLUMNS.map((column) => (
              <EncounterSlot
                key={column}
                position={`${label}${String(column + 1)}`}
                unit={encounter.units.find(
                  ({ position }) => position.row === row && position.column === column,
                )}
                catalog={catalog}
                {...(imageMap !== undefined ? { imageMap } : {})}
              />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/**
 * docs/ui-design/01_UI要求・画面設計.md §5.12「敵の固定編成」（UI-AC-083）。
 *
 * 編集できる盤面（`FormationGrid`）を無効化して流用しない。押せない編集ボタンが並ぶと、
 * 条件を満たせば敵を変えられるように見えるためである（UI-CMP-060）。
 */
export function EncounterPanel({
  catalog,
  encounterId,
  violations,
  disabled,
  imageMap,
  onSelectEncounter,
}: EncounterPanelProps) {
  const headingId = useId();
  const selectId = useId();
  const errorId = useId();
  const options = selectEncounterOptions(catalog);
  const encounter = findEncounter(catalog, encounterId);
  const messages = [
    ...new Set(
      violations
        .filter(({ path, severity }) => path === ENCOUNTER_VIOLATION_PATH && severity === "error")
        .map(({ message }) => message),
    ),
  ];

  return (
    <section className={styles["side"]} aria-labelledby={headingId}>
      <div className={styles["heading"]}>
        <h3 id={headingId} className={styles["headingText"]}>
          ENEMY FORMATION
        </h3>
        <span className={styles["badge"]}>敵 / 固定編成</span>
      </div>

      {options.length === 0 ? (
        <p className={styles["notice"]}>利用できる固定編成がありません。</p>
      ) : (
        <div className={styles["field"]}>
          <label htmlFor={selectId}>固定編成</label>
          <select
            id={selectId}
            value={encounter?.encounterId ?? ""}
            disabled={disabled}
            aria-invalid={messages.length > 0}
            aria-describedby={messages.length > 0 ? errorId : undefined}
            onChange={(event) => {
              onSelectEncounter(event.target.value);
            }}
          >
            {encounter === undefined ? (
              <option value="" disabled>
                固定編成を選択
              </option>
            ) : null}
            {options.map((option) => (
              <option key={option.encounterId} value={option.encounterId}>
                {`${option.active ? "【開催中】" : ""}${option.displayName}`}
              </option>
            ))}
          </select>
          {messages.length > 0 ? (
            <p id={errorId} className={styles["fieldError"]}>
              {messages.join(" ")}
            </p>
          ) : null}
        </div>
      )}

      {encounter !== undefined ? (
        <EncounterBoard
          encounter={encounter}
          catalog={catalog}
          {...(imageMap !== undefined ? { imageMap } : {})}
        />
      ) : null}

      <p className={styles["notice"]}>
        {
          "敵の配置と強さは固定編成で決まっており、変更できません。敵のメモリーと強化もありません。味方は最大3編成で、1編成につき5ターン戦います。"
        }
      </p>
    </section>
  );
}
