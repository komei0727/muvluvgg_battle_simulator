/**
 * `11_インフラストラクチャ設計.md`「配備設定」の値が`deploy/cloud-run/service.json`
 * （`gcloud run services replace`が読むKnative Service manifest）へ正しく反映されて
 * いることを検証する。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_SIMULATION_EXECUTION_LIMITS } from "../../application/simulation/battle-execution.js";

interface EnvVar {
  readonly name: string;
  readonly value?: string;
  readonly valueFrom?: {
    readonly secretKeyRef?: { readonly name: string; readonly key: string };
  };
}

interface HttpProbe {
  readonly httpGet: { readonly path: string; readonly port: number };
  readonly periodSeconds: number;
  readonly timeoutSeconds: number;
  readonly failureThreshold: number;
}

interface CloudRunServiceManifest {
  readonly apiVersion: string;
  readonly kind: string;
  readonly metadata: {
    readonly name: string;
    readonly annotations: Record<string, string>;
  };
  readonly spec: {
    readonly template: {
      readonly metadata: {
        readonly annotations: Record<string, string>;
      };
      readonly spec: {
        readonly containerConcurrency: number;
        readonly timeoutSeconds: number;
        readonly serviceAccountName?: string;
        readonly containers: ReadonlyArray<{
          readonly image: string;
          readonly ports: ReadonlyArray<{ readonly containerPort: number }>;
          readonly resources: {
            readonly limits: { readonly cpu: string; readonly memory: string };
          };
          readonly env: readonly EnvVar[];
          readonly startupProbe: HttpProbe;
          readonly livenessProbe: HttpProbe;
          readonly readinessProbe: HttpProbe;
        }>;
      };
    };
  };
}

function loadManifest(): CloudRunServiceManifest {
  const url = new URL("../../../../../deploy/cloud-run/service.json", import.meta.url);
  return JSON.parse(readFileSync(url, "utf-8")) as CloudRunServiceManifest;
}

function envValue(manifest: CloudRunServiceManifest, name: string): string | undefined {
  return manifest.spec.template.spec.containers[0]?.env.find((entry) => entry.name === name)?.value;
}

describe("Cloud Run service manifest", () => {
  it("IT-INFRA-CLOUDRUN-001: is a valid Knative Service manifest", () => {
    const manifest = loadManifest();
    expect(manifest.apiVersion).toBe("serving.knative.dev/v1");
    expect(manifest.kind).toBe("Service");
  });

  it("IT-INFRA-CLOUDRUN-002: declares the service name and public ingress", () => {
    const manifest = loadManifest();
    expect(manifest.metadata.name).toBe("muvluvgg-battle-simulator-api");
    expect(manifest.metadata.annotations["run.googleapis.com/ingress"]).toBe("all");
  });

  it("IT-INFRA-CLOUDRUN-003: declares minimum 0 and maximum 1 instances", () => {
    const manifest = loadManifest();
    const annotations = manifest.spec.template.metadata.annotations;
    expect(annotations["autoscaling.knative.dev/minScale"]).toBe("0");
    expect(annotations["autoscaling.knative.dev/maxScale"]).toBe("1");
  });

  it("IT-INFRA-CLOUDRUN-004: declares request-based billing (CPU throttling enabled)", () => {
    const manifest = loadManifest();
    expect(manifest.spec.template.metadata.annotations["run.googleapis.com/cpu-throttling"]).toBe(
      "true",
    );
  });

  it("IT-INFRA-CLOUDRUN-005: declares container concurrency 4 and a 40 second request timeout", () => {
    const manifest = loadManifest();
    expect(manifest.spec.template.spec.containerConcurrency).toBe(4);
    expect(manifest.spec.template.spec.timeoutSeconds).toBe(40);
  });

  it("IT-INFRA-CLOUDRUN-006: declares 4 vCPU and the 2 GiB memory limit", () => {
    // `LOAD-MEMORY-001`の実測: Worker 1本・並行度2で最大応答(24.1 MB)を流したときの
    // process peak RSSは837〜868 MB。V8は既定のold-space上限(64bitで約4 GB)まで
    // containerの制限を知らないため、超過はgraceful degradationではなくOOM killになる。
    const manifest = loadManifest();
    const container = manifest.spec.template.spec.containers[0];
    expect(container?.resources.limits.cpu).toBe("4");
    expect(container?.resources.limits.memory).toBe("2Gi");
  });

  it("IT-INFRA-CLOUDRUN-007: sets WORKER_MAX_QUEUE=1 and SHUTDOWN_GRACE_MS=8000", () => {
    const manifest = loadManifest();
    expect(envValue(manifest, "WORKER_MAX_QUEUE")).toBe("1");
    expect(envValue(manifest, "SHUTDOWN_GRACE_MS")).toBe("8000");
  });

  it("IT-INFRA-CLOUDRUN-008: allows no other origin, because the UI calls the API on its own origin", () => {
    const manifest = loadManifest();
    const env = manifest.spec.template.spec.containers[0]?.env.map((entry) => entry.name);
    expect(env).toContain("WORKER_MAX_QUEUE");
    expect(env).not.toContain("CORS_ALLOWED_ORIGINS");
  });

  it("IT-INFRA-CLOUDRUN-009: keeps SIMULATION_TIMEOUT_MS below the Cloud Run request timeout", () => {
    const manifest = loadManifest();
    const simulationTimeoutMs = Number(envValue(manifest, "SIMULATION_TIMEOUT_MS"));
    const requestTimeoutMs = manifest.spec.template.spec.timeoutSeconds * 1000;
    expect(simulationTimeoutMs).toBeGreaterThan(0);
    expect(simulationTimeoutMs).toBeLessThan(requestTimeoutMs);
  });

  it("IT-INFRA-CLOUDRUN-019: declares a dedicated runtime service account rather than relying on the project default Compute Engine SA", () => {
    // service.jsonが`serviceAccountName`を指定しないと、Cloud Runはproject既定の
    // Compute Engine SA(既定でroles/editorを持つ)をallUsersへ公開されたcontainer
    // のruntime identityとして使ってしまう。専用の最小権限runtime SAを常に明示する。
    const manifest = loadManifest();
    const serviceAccountName = manifest.spec.template.spec.serviceAccountName;
    expect(serviceAccountName).toBeDefined();
    expect(serviceAccountName).not.toMatch(/-compute@developer\.gserviceaccount\.com$/);
  });

  it("IT-INFRA-CLOUDRUN-010: runs production mode so Swagger UI stays disabled", () => {
    const manifest = loadManifest();
    expect(envValue(manifest, "NODE_ENV")).toBe("production");
  });

  it("IT-INFRA-CLOUDRUN-011: gates traffic behind a startupProbe on /health/live so Catalog/Worker warm-up must finish first", () => {
    const manifest = loadManifest();
    const probe = manifest.spec.template.spec.containers[0]?.startupProbe;
    expect(probe?.httpGet.path).toBe("/health/live");
    expect(probe?.httpGet.port).toBe(8080);
    expect(probe?.periodSeconds).toBeGreaterThan(0);
    expect(probe?.timeoutSeconds).toBeGreaterThan(0);
    expect(probe?.failureThreshold).toBeGreaterThan(0);
  });

  it("IT-INFRA-CLOUDRUN-012: restarts only on liveness failure (/health/live), never on transient readiness/pool saturation", () => {
    const manifest = loadManifest();
    const probe = manifest.spec.template.spec.containers[0]?.livenessProbe;
    expect(probe?.httpGet.path).toBe("/health/live");
    expect(probe?.httpGet.port).toBe(8080);
    expect(probe?.periodSeconds).toBeGreaterThan(0);
    expect(probe?.timeoutSeconds).toBeGreaterThan(0);
    expect(probe?.failureThreshold).toBeGreaterThan(0);
  });

  it("IT-INFRA-CLOUDRUN-013: probes target the same port the container listens on", () => {
    const manifest = loadManifest();
    const container = manifest.spec.template.spec.containers[0];
    const containerPort = container?.ports[0]?.containerPort;
    expect(container?.startupProbe.httpGet.port).toBe(containerPort);
    expect(container?.livenessProbe.httpGet.port).toBe(containerPort);
    expect(container?.readinessProbe.httpGet.port).toBe(containerPort);
  });

  it("IT-INFRA-CLOUDRUN-015: pins WORKER_MIN_THREADS/WORKER_MAX_THREADS to 2 instead of letting Piscina size the pool from the host's parallelism, and leaves CPU to spare when both are busy", () => {
    // Piscinaは未設定時に`minThreads = max(floor(availableParallelism/2), 1)`
    // `maxThreads = availableParallelism * 1.5`を採る。`os.availableParallelism()`は
    // hostのCPU数／affinityを見るのであって、Cloud Runの割り当てCPU（cgroup quota）
    // ではない——未設定のままだと割り当てCPUを超える本数のWorkerが起動しうる。
    const manifest = loadManifest();
    const cpuLimit = Number(manifest.spec.template.spec.containers[0]?.resources.limits.cpu);
    const minThreads = Number(envValue(manifest, "WORKER_MIN_THREADS"));
    const maxThreads = Number(envValue(manifest, "WORKER_MAX_THREADS"));

    expect(minThreads).toBe(2);
    expect(maxThreads).toBe(2);
    // Cloud RunはCPU使用率が90%を超えると、同時に渡すrequest数を自動で減らす。Workerだけで
    // そこへ届くと、軽い要求までWorkerが空くまで手前で待たされ、超過分の503も返らない。
    expect(maxThreads / cpuLimit).toBeLessThan(0.9);
  });

  it("IT-INFRA-CLOUDRUN-016: declares every SimulationExecutionGuard limit explicitly rather than depending on the code defaults", () => {
    const manifest = loadManifest();
    for (const name of [
      "SIMULATION_MAX_EVENTS",
      "SIMULATION_MAX_PASSIVE_DEPTH",
      "SIMULATION_MAX_EFFECTS_PER_SCOPE",
      "SIMULATION_MAX_EFFECT_RUNTIME_COUNTER_DEPTH",
    ]) {
      const value = Number(envValue(manifest, name));
      expect(Number.isSafeInteger(value), `${name} must be declared as an integer`).toBe(true);
      expect(value, `${name} must be positive`).toBeGreaterThan(0);
    }
  });

  it("IT-INFRA-CLOUDRUN-022: never declares a SimulationExecutionGuard limit below the code default, whose headroom the audits prove", () => {
    const manifest = loadManifest();
    for (const [name, defaultValue] of [
      ["SIMULATION_MAX_EVENTS", DEFAULT_SIMULATION_EXECUTION_LIMITS.maxTotalEvents],
      ["SIMULATION_MAX_PASSIVE_DEPTH", DEFAULT_SIMULATION_EXECUTION_LIMITS.maxPassiveDepth],
      ["SIMULATION_MAX_EFFECTS_PER_SCOPE", DEFAULT_SIMULATION_EXECUTION_LIMITS.maxEffectsPerScope],
      [
        "SIMULATION_MAX_EFFECT_RUNTIME_COUNTER_DEPTH",
        DEFAULT_SIMULATION_EXECUTION_LIMITS.maxEffectRuntimeCounterDepth,
      ],
    ] as const) {
      expect(Number(envValue(manifest, name)), name).toBeGreaterThanOrEqual(defaultValue);
    }
  });

  it("IT-INFRA-CLOUDRUN-017: accepts one request more than the Workers and the bounded queue can hold, so a light GET still gets in while every battle slot is taken", () => {
    // 4件目が戦闘なら`503 CAPACITY_EXCEEDED`になり、Catalog取得などの軽い要求なら
    // 待たせずに返せる。これより大きくしても、Workerを使う要求の受け入れ数は増えない。
    const manifest = loadManifest();
    const battleSlots =
      Number(envValue(manifest, "WORKER_MAX_THREADS")) +
      Number(envValue(manifest, "WORKER_MAX_QUEUE"));

    expect(manifest.spec.template.spec.containerConcurrency).toBe(battleSlots + 1);
  });

  it("IT-INFRA-CLOUDRUN-014: stops routing new traffic (without restarting) on /health/ready failure — shutdown, Catalog/Worker mismatch, or a degraded pool", () => {
    const manifest = loadManifest();
    const probe = manifest.spec.template.spec.containers[0]?.readinessProbe;
    expect(probe?.httpGet.path).toBe("/health/ready");
    expect(probe?.httpGet.port).toBe(8080);
    expect(probe?.periodSeconds).toBeGreaterThan(0);
    expect(probe?.timeoutSeconds).toBeGreaterThan(0);
    expect(probe?.failureThreshold).toBeGreaterThan(0);
  });

  it("IT-INFRA-CLOUDRUN-018: opens the evaluation APIs, which the UI statistics and the analysis labs use in production", () => {
    // 利用者は`API_ACCESS_KEYS`で限る（IT-INFRA-CLOUDRUN-020）。コード側の既定はfalse。
    expect(envValue(loadManifest(), "EVALUATION_ENDPOINT_ENABLED")).toBe("true");
  });

  it("IT-INFRA-CLOUDRUN-021: names the image by digest, so the deployed image is the one that passed the smoke test", () => {
    const image = loadManifest().spec.template.spec.containers[0]?.image;
    expect(image).toMatch(/\/api@\$\{IMAGE_DIGEST\}$/);
  });

  it("IT-INFRA-CLOUDRUN-020 (10_API設計.md「認証」): injects API_ACCESS_KEYS from the Secret Manager secret instead of a plain value, so production never starts with access-key authentication disabled and the keys never live in the repository", () => {
    const manifest = loadManifest();
    const entries = manifest.spec.template.spec.containers[0]?.env.filter(
      (entry) => entry.name === "API_ACCESS_KEYS",
    );
    expect(entries).toEqual([
      {
        name: "API_ACCESS_KEYS",
        valueFrom: { secretKeyRef: { name: "api-access-keys", key: "latest" } },
      },
    ]);
  });
});
