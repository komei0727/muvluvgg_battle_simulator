import { monitorEventLoopDelay } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { loadCatalogFromDirectory } from "../../infrastructure/catalog/runtime/catalog-file-loader.js";
import { SimulationWorkerPool } from "../../infrastructure/worker/simulation-worker-pool.js";
import { buildServer } from "../../presentation/http/build-server.js";

/**
 * `LOAD-COMPRESS-001`が`fork()`して測る、実Worker Pool付きのサーバー。
 *
 * 別プロセスにするのは、測定対象のRSSとイベントループ遅延へ、テスト側の受信・展開の
 * 負荷や、先に測った方式の残りを混ぜないため。Workerは乱数だけを固定したfixtureを
 * 使う（`deterministic-battle-worker.ts`の注記参照）。
 */
export interface CompressionProbeListening {
  readonly kind: "listening";
  readonly port: number;
}

export interface CompressionProbeStats {
  readonly kind: "stats";
  readonly peakRssBytes: number;
  readonly eventLoopDelayP99Ms: number;
  readonly eventLoopDelayMaxMs: number;
}

/** 親から送る指示。`start`はウォームアップ後に測定値を捨てて測り直す。 */
export type CompressionProbeCommand = "start" | "stop";

const [catalogDir, workers] = process.argv.slice(2);
if (catalogDir === undefined || workers === undefined || process.send === undefined) {
  throw new Error("usage: fork(compression-probe-server, [catalogDir, workers])");
}
const send = process.send.bind(process);

const pool = await SimulationWorkerPool.create({
  catalogDir,
  catalogRevision: loadCatalogFromDirectory(catalogDir).catalogRevision,
  minThreads: Number(workers),
  maxThreads: Number(workers),
  maxQueue: 1,
  workerFileUrl: new URL(
    "../../infrastructure/worker/__fixtures__/deterministic-battle-worker.js",
    import.meta.url,
  ),
});
const app = await buildServer(pool);

const loopDelay = monitorEventLoopDelay({ resolution: 1 });
let peakRssBytes = 0;
const sampler = setInterval(() => {
  peakRssBytes = Math.max(peakRssBytes, process.memoryUsage.rss());
}, 5);

process.on("message", (command: CompressionProbeCommand) => {
  if (command === "start") {
    loopDelay.reset();
    loopDelay.enable();
    return;
  }
  loopDelay.disable();
  clearInterval(sampler);
  send({
    kind: "stats",
    peakRssBytes,
    eventLoopDelayP99Ms: loopDelay.percentile(99) / 1e6,
    eventLoopDelayMaxMs: loopDelay.max / 1e6,
  } satisfies CompressionProbeStats);
  void app
    .close()
    .then(() => pool.close())
    .then(() => process.disconnect());
});

await app.listen({ port: 0, host: "127.0.0.1" });
const address = app.server.address();
if (address === null || typeof address === "string") {
  throw new Error(`expected an AddressInfo from ${fileURLToPath(import.meta.url)}`);
}
send({ kind: "listening", port: address.port } satisfies CompressionProbeListening);
