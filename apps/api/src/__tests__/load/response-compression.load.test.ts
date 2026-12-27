import { execFileSync, fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { allProductionUnitIds } from "../../testing/scenario/run-production-battle.js";
import type {
  CompressionProbeCommand,
  CompressionProbeListening,
  CompressionProbeStats,
} from "../../testing/load/compression-probe-server.js";

/**
 * 応答の圧縮（`11_インフラストラクチャ設計.md`「圧縮」）が、最大級の応答を2件同時に
 * 返すときのメモリーとイベントループ遅延へ与える影響を測る。production経路
 * （`dist/`の`buildServer`＋実Worker Pool）を配備と同じWorker 2本で組み、同じ応答を
 * 無圧縮・gzip・brで返して比べる。
 *
 * サーバーは方式ごとに新しいプロセスで起動する。同じプロセスで続けて測ると、先に
 * 測った方式の残りがRSSへ積み上がり、後の方式ほど大きく見える。
 */
const apiPackageRoot = fileURLToPath(new URL("../../../", import.meta.url));
const tscBin = fileURLToPath(new URL("../../../node_modules/.bin/tsc", import.meta.url));
const CATALOG_DIR = fileURLToPath(new URL("../../../catalog", import.meta.url));
const PROBE_SERVER = fileURLToPath(
  new URL("../../../dist/testing/load/compression-probe-server.js", import.meta.url),
);

/** `11_インフラストラクチャ設計.md`「配備設定」のMemory（2 GiB）・Worker数。 */
const DEPLOYED_MEMORY_LIMIT_BYTES = 2 * 1024 * 1024 * 1024;
const DEPLOYED_WORKERS = 2;
/**
 * 2 GiBのcontainerでV8が選ぶheap上限（実測1,120 MB）。開発機では上限が数GBになり、
 * GCが遅れて配備時よりRSSが膨らむため、同じ値に固定する。
 */
const CONTAINER_HEAP_LIMIT_MB = 1_120;

const CONCURRENT_RESPONSES = 2;
const WARM_UP_ROUNDS = 2;
const MEASURED_ROUNDS = 8;
const ENCODINGS = ["identity", "gzip", "br"] as const;
type Encoding = (typeof ENCODINGS)[number];

/** 合格基準ではなく、メインスレッドで圧縮してしまうような退行だけを検出する上限。 */
const MAX_EVENT_LOOP_DELAY_MS = 3_000;

interface RawResponse {
  readonly status: number;
  readonly contentEncoding: string | undefined;
  readonly body: Buffer;
}

/** `fetch`は応答を自動で展開するため、転送されたbyte列を読める`node:http`を使う。 */
function postRaw(port: number, encoding: Encoding, payload: string): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method: "POST",
        path: "/api/v1/battle-simulations",
        headers: { "content-type": "application/json", "accept-encoding": encoding },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("error", reject);
        response.on("end", () => {
          resolve({
            status: response.statusCode ?? 0,
            contentEncoding: response.headers["content-encoding"],
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    request.on("error", reject);
    request.end(payload);
  });
}

function decode(encoding: Encoding, body: Buffer): Buffer {
  if (encoding === "gzip") return gunzipSync(body);
  return encoding === "br" ? brotliDecompressSync(body) : body;
}

function eventCount(body: Buffer): number {
  return (JSON.parse(body.toString("utf8")) as { events: unknown[] }).events.length;
}

function longestBattleRequest(unitDefinitionId: string): string {
  const formation = {
    units: [{ unitDefinitionId, position: { column: 0, row: "FRONT" } }],
    memoryDefinitionIds: [],
  };
  return JSON.stringify({
    allyFormation: formation,
    enemyFormation: formation,
    turnLimit: 99,
    options: { logLevel: "DETAILED" },
  });
}

describe("response compression baseline", () => {
  let child: ChildProcess | undefined;

  beforeAll(() => {
    execFileSync(tscBin, ["-p", "tsconfig.json"], { cwd: apiPackageRoot, stdio: "inherit" });
    expect(existsSync(PROBE_SERVER)).toBe(true);
  }, 300_000);

  afterEach(() => {
    child?.kill();
    child = undefined;
  });

  async function startServer(): Promise<{
    readonly port: number;
    command(name: CompressionProbeCommand): void;
    stop(): Promise<CompressionProbeStats>;
  }> {
    const server = fork(PROBE_SERVER, [CATALOG_DIR, String(DEPLOYED_WORKERS)], {
      execArgv: [`--max-old-space-size=${CONTAINER_HEAP_LIMIT_MB}`],
    });
    child = server;
    const [listening] = (await once(server, "message")) as [CompressionProbeListening];
    return {
      port: listening.port,
      command: (name) => server.send(name),
      stop: async () => {
        const exited = once(server, "exit");
        const stats = once(server, "message") as Promise<[CompressionProbeStats]>;
        server.send("stop" satisfies CompressionProbeCommand);
        const [result] = await stats;
        await exited;
        child = undefined;
        return result;
      },
    };
  }

  it("LOAD-COMPRESS-001 (11_インフラストラクチャ設計.md「圧縮」): returns the Catalog's largest response twice at once uncompressed, as gzip, and as br, and measures duration, event loop delay, and peak RSS so the encoding settings can be chosen from data", async () => {
    // 最大応答を出すユニットはCatalogの更新で変わるため、決め打ちせずに探す。
    const scan = await startServer();
    let largest = { unitDefinitionId: "", responseBytes: 0, eventCount: 0 };
    for (const unitDefinitionId of allProductionUnitIds(CATALOG_DIR)) {
      const { body } = await postRaw(scan.port, "identity", longestBattleRequest(unitDefinitionId));
      if (body.byteLength > largest.responseBytes) {
        largest = {
          unitDefinitionId,
          responseBytes: body.byteLength,
          eventCount: eventCount(body),
        };
      }
    }
    await scan.stop();
    const payload = longestBattleRequest(largest.unitDefinitionId);

    const perEncoding = [];
    for (const encoding of ENCODINGS) {
      const server = await startServer();
      const durationsMs: number[] = [];
      let wire: Buffer = Buffer.alloc(0);
      for (let round = 0; round < WARM_UP_ROUNDS + MEASURED_ROUNDS; round++) {
        if (round === WARM_UP_ROUNDS) server.command("start");
        const start = performance.now();
        const responses = await Promise.all(
          Array.from({ length: CONCURRENT_RESPONSES }, () =>
            postRaw(server.port, encoding, payload),
          ),
        );
        if (round >= WARM_UP_ROUNDS) durationsMs.push(performance.now() - start);
        for (const response of responses) {
          expect(response.status).toBe(200);
          expect(response.contentEncoding).toBe(encoding === "identity" ? undefined : encoding);
        }
        wire = responses[0]!.body;
      }
      const stats = await server.stop();
      expect(eventCount(decode(encoding, wire)), encoding).toBe(largest.eventCount);

      const sorted = [...durationsMs].sort((a, b) => a - b);
      perEncoding.push({
        encoding,
        wireBytes: wire.byteLength,
        ratio: Number((wire.byteLength / largest.responseBytes).toFixed(4)),
        durationMs: {
          median: Number(sorted[Math.floor(sorted.length / 2)]!.toFixed(1)),
          max: Number(sorted.at(-1)!.toFixed(1)),
        },
        eventLoopDelayMs: {
          p99: Number(stats.eventLoopDelayP99Ms.toFixed(1)),
          max: Number(stats.eventLoopDelayMaxMs.toFixed(1)),
        },
        peakRssBytes: stats.peakRssBytes,
        peakRssRatioOfLimit: Number((stats.peakRssBytes / DEPLOYED_MEMORY_LIMIT_BYTES).toFixed(3)),
      });
    }

    console.log(
      `[LOAD-COMPRESS-001] baseline ${JSON.stringify({
        testId: "LOAD-COMPRESS-001",
        largest,
        concurrentResponses: CONCURRENT_RESPONSES,
        rounds: MEASURED_ROUNDS,
        workers: DEPLOYED_WORKERS,
        heapLimitMb: CONTAINER_HEAP_LIMIT_MB,
        perEncoding,
        deployedMemoryLimitBytes: DEPLOYED_MEMORY_LIMIT_BYTES,
      })}`,
    );

    // 小さい応答しか通さないまま成功することを防ぐ。
    expect(largest.responseBytes).toBeGreaterThan(20 * 1024 * 1024);
    for (const measured of perEncoding) {
      expect(measured.peakRssBytes, measured.encoding).toBeLessThan(DEPLOYED_MEMORY_LIMIT_BYTES);
      expect(measured.eventLoopDelayMs.max, measured.encoding).toBeLessThan(
        MAX_EVENT_LOOP_DELAY_MS,
      );
      if (measured.encoding !== "identity") {
        expect(measured.ratio, measured.encoding).toBeLessThan(0.1);
      }
    }
  }, 300_000);
});
