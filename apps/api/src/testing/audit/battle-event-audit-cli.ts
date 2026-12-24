import { fileURLToPath } from "node:url";
import { loadCatalogFromDirectory } from "../../infrastructure/catalog/runtime/catalog-file-loader.js";
import {
  createFileReader,
  createGitRunner,
  defaultEngineSourceDirectory,
  resolveEngineRevision,
} from "../../infrastructure/runtime/engine-revision.js";
import {
  BATTLE_EVENT_AUDIT_BASELINE,
  auditBattleEventTrial,
  loadBattleEventAuditPool,
  parseBattleEventAuditCliRequest,
  summarizeBattleEventAudit,
  type AuditEnvironment,
  type BattleEventAuditRecord,
} from "./battle-event-audit.js";
import {
  compareAuditOutputs,
  compareTriggerIndexWithScan,
  saveAuditOutputs,
} from "./battle-event-audit-output.js";

/**
 * 戦闘イベント移行の横断検証（`docs/戦闘イベント実装計画.md` 第1節「再現用の入力」）を
 * 実カタログで実行し、JSONを標準出力へ書く。
 *
 * `pnpm --filter api run audit-battle-events`                    3モード×全試行の集計
 * `pnpm --filter api run audit-battle-events TOTAL_WAR`          1モードの集計
 * `pnpm --filter api run audit-battle-events TOTAL_WAR 85`       1試行の再現情報と照合結果
 * `pnpm --filter api run audit-battle-events save <dir> [mode]`     全出力を比較基準として保存
 * `pnpm --filter api run audit-battle-events compare <dir> [mode]`  比較基準と現在の出力を照合
 * `pnpm --filter api run audit-battle-events compare-scan [mode]`   照合索引と全走査の出力・候補を照合
 *
 * 相対パスの`<dir>`は`apps/api/`から解決する。照合は差分があれば終了コード1で終わる。
 *
 * 集計には停止・詳細と要約の差・詳細の再実行差のあった試行の記録も含める。それ以外の
 * 試行は試行番号を指定して個別に出力する。
 */
const CATALOG_DIR = fileURLToPath(new URL("../../../catalog", import.meta.url));

const USAGE = [
  "usage: audit-battle-events [BATTLE|TACTICAL_EXERCISE|TOTAL_WAR [trial]]",
  "       audit-battle-events save|compare <directory> [BATTLE|TACTICAL_EXERCISE|TOTAL_WAR]",
  "       audit-battle-events compare-scan [BATTLE|TACTICAL_EXERCISE|TOTAL_WAR]",
  `  trials 0..${BATTLE_EVENT_AUDIT_BASELINE.trialCount - 1} reproduce the baseline sweep`,
].join("\n");

function currentEnvironment(): AuditEnvironment {
  const sourceDirectory = defaultEngineSourceDirectory();
  const configured = process.env["ENGINE_REVISION"];
  return {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    engineRevision: resolveEngineRevision({
      ...(configured !== undefined ? { configured } : {}),
      git: createGitRunner(sourceDirectory),
      readFile: createFileReader(sourceDirectory),
      bootId: String(process.pid),
    }),
  };
}

function main(): number {
  const request = parseBattleEventAuditCliRequest(process.argv.slice(2));
  if (request.kind === "usage") {
    console.error(USAGE);
    return 2;
  }
  const options = {
    catalog: loadCatalogFromDirectory(CATALOG_DIR),
    pool: loadBattleEventAuditPool(),
    environment: currentEnvironment(),
  };
  if (request.kind === "trial") {
    const record = auditBattleEventTrial(request.mode, request.trial, options);
    console.log(JSON.stringify(record, null, 2));
    return 0;
  }
  const trials = Array.from({ length: BATTLE_EVENT_AUDIT_BASELINE.trialCount }, (_, i) => i);
  if (request.kind === "save") {
    saveAuditOutputs(request.directory, request.modes, options, trials);
    console.log(JSON.stringify({ saved: request.modes.length * trials.length }));
    return 0;
  }
  if (request.kind === "compare" || request.kind === "compare-scan") {
    const comparison =
      request.kind === "compare"
        ? compareAuditOutputs(request.directory, request.modes, options, trials)
        : compareTriggerIndexWithScan(request.modes, options, trials);
    console.log(JSON.stringify(comparison, null, 2));
    return comparison.differences.length === 0 ? 0 : 1;
  }
  const modes = request.modes.map((mode) => {
    const records: BattleEventAuditRecord[] = [];
    for (let trial = 0; trial < BATTLE_EVENT_AUDIT_BASELINE.trialCount; trial++) {
      records.push(auditBattleEventTrial(mode, trial, options));
    }
    const notable = records.filter(
      (record) =>
        record.detail.kind === "STOPPED" ||
        record.summaryDifference !== undefined ||
        record.detailRetryDifference !== undefined,
    );
    return { mode, summary: summarizeBattleEventAudit(records), notable };
  });
  console.log(
    JSON.stringify(
      { baseline: BATTLE_EVENT_AUDIT_BASELINE, environment: options.environment, modes },
      null,
      2,
    ),
  );
  return 0;
}

process.exitCode = main();
