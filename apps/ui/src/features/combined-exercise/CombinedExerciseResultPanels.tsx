import { useMemo } from "react";
import { selectCombinedExerciseRoster } from "./combined-exercise-result-projector.js";
import { CombinedExerciseSummarySection } from "./CombinedExerciseSummarySection.js";
import type { CombinedExerciseSummarySectionProps } from "./CombinedExerciseSummarySection.js";
import { BattleDetailsSection } from "../details/BattleDetailsSection.js";
import { Panel } from "../../components/Panel.js";
import type {
  BattleSimulationCatalogResponse,
  CombinedExerciseRequest,
  CombinedExerciseResponse,
} from "../../shared/api/api-contract.js";

export interface CombinedExerciseResultPanelsProps {
  readonly request: CombinedExerciseRequest;
  readonly response: CombinedExerciseResponse;
  readonly catalog?: BattleSimulationCatalogResponse;
  readonly imageMap: NonNullable<CombinedExerciseSummarySectionProps["imageMap"]>;
}

/** 1回の実行の結果（サマリと行動トレース）。単一実行と、統計からの再生が同じ画面を使う。 */
export function CombinedExerciseResultPanels({
  request,
  response,
  catalog,
  imageMap,
}: CombinedExerciseResultPanelsProps) {
  const roster = useMemo(
    () => selectCombinedExerciseRoster(response, catalog),
    [response, catalog],
  );
  const catalogProps = catalog !== undefined ? { catalog } : {};
  return (
    <>
      <Panel step="02" title="複合戦術演習サマリ" meta="SCORE / FORMATIONS / BREAKS / ROSTER">
        <CombinedExerciseSummarySection
          response={response}
          roster={roster}
          {...catalogProps}
          imageMap={imageMap}
        />
      </Panel>
      <Panel step="03" title="行動トレース" meta="ACTION TRACE">
        <BattleDetailsSection
          response={response}
          logLevel={request.options.logLevel}
          roster={roster}
          formationStages={response.result.stages}
          {...catalogProps}
        />
      </Panel>
    </>
  );
}
