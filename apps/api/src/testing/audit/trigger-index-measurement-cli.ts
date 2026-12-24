import { fileURLToPath } from "node:url";
import { loadCatalogFromDirectory } from "../../infrastructure/catalog/runtime/catalog-file-loader.js";
import {
  isPerformanceWorkload,
  measureInterleaved,
  PERFORMANCE_WORKLOADS,
  prepareWorkload,
} from "./battle-performance.js";
import {
  measureTriggerIndexCost,
  TRIGGER_INDEX_VARIANTS,
  type TriggerIndexVariant,
} from "./trigger-index-measurement.js";

/**
 * 照合索引（INDEX）と、種別で絞り込まない全走査（SCAN）の負荷を測り、JSONを標準出力へ書く。
 *
 * `measure-trigger-index cost <workload>`                       索引の構築・検索の件数と時間
 * `measure-trigger-index time <workload> <logLevel> [rounds]`   戦闘全体の時間。両条件を交互に測る
 * `measure-trigger-index rss <workload> <logLevel> <variant>`   ピークRSS
 *
 * ピークRSSはプロセスごとの値なので、1回の起動で1条件だけを実行する。
 */
const CATALOG_DIR = fileURLToPath(new URL("../../../catalog", import.meta.url));
const COST_ROUNDS = 30;
const DEFAULT_TIME_ROUNDS = 10;

const WORKLOADS = PERFORMANCE_WORKLOADS.join("|");
const USAGE = [
  `usage: measure-trigger-index cost <${WORKLOADS}>`,
  `       measure-trigger-index time <${WORKLOADS}> <SUMMARY|DETAILED> [rounds]`,
  `       measure-trigger-index rss <${WORKLOADS}> <SUMMARY|DETAILED> <INDEX|SCAN>`,
].join("\n");

function isVariant(value: string | undefined): value is TriggerIndexVariant {
  return value !== undefined && Object.hasOwn(TRIGGER_INDEX_VARIANTS, value);
}

function measure([kind, workload, logLevel, option]: readonly string[]): object | undefined {
  if (!isPerformanceWorkload(workload)) {
    return undefined;
  }
  const catalog = loadCatalogFromDirectory(CATALOG_DIR);
  if (kind === "cost") {
    const costOf = (variant: TriggerIndexVariant) =>
      measureTriggerIndexCost(catalog, workload, variant, COST_ROUNDS);
    return { INDEX: costOf("INDEX"), SCAN: costOf("SCAN") };
  }
  if (logLevel !== "SUMMARY" && logLevel !== "DETAILED") {
    return undefined;
  }
  const prepare = (variant: TriggerIndexVariant) =>
    prepareWorkload(catalog, workload, logLevel, {
      triggerIndexBuilder: TRIGGER_INDEX_VARIANTS[variant],
    });
  if (kind === "time") {
    const rounds = Number(option ?? DEFAULT_TIME_ROUNDS);
    return Number.isInteger(rounds) && rounds > 0
      ? measureInterleaved({ INDEX: prepare("INDEX"), SCAN: prepare("SCAN") }, rounds)
      : undefined;
  }
  if (kind === "rss" && isVariant(option)) {
    prepare(option).sweep.forEach((run) => run());
    // `maxRSS`はキロバイト単位。
    return { variant: option, peakRssMb: process.resourceUsage().maxRSS / 1024 };
  }
  return undefined;
}

function main(argv: readonly string[]): number {
  const result = measure(argv);
  if (result === undefined) {
    console.error(USAGE);
    return 2;
  }
  const [kind, workload, logLevel] = argv;
  console.log(
    JSON.stringify({ kind, workload, ...(kind === "cost" ? {} : { logLevel }), ...result }),
  );
  return 0;
}

const args = process.argv.slice(2);
process.exitCode = main(args[0] === "--" ? args.slice(1) : args);
