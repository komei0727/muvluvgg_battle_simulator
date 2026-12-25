import { resolveDocsEnabled } from "./docs-enabled.js";
import type { ApiAccessKey } from "../presentation/http/protocol/access-key/access-key.js";
import { DEFAULT_TACTICAL_EXERCISE_EVALUATION_LIMITS } from "../application/simulation/evaluate-tactical-exercises-command.js";
import { DEFAULT_BATTLE_EVALUATION_LIMITS } from "../application/simulation/evaluate-battles-command.js";
import { DEFAULT_COMBINED_EXERCISE_EVALUATION_LIMITS } from "../application/simulation/evaluate-combined-exercises-command.js";
import { DEFAULT_TOTAL_WAR_EVALUATION_LIMITS } from "../application/simulation/evaluate-total-wars-command.js";
import type { EvaluationRequestLimits } from "../application/simulation/evaluation-command.js";
import {
  DEFAULT_SIMULATION_EXECUTION_LIMITS,
  type SimulationExecutionLimits,
} from "../application/simulation/battle-execution.js";

/**
 * `11_インフラストラクチャ設計.md`「設定管理」「文字列を検証済みの型付き
 * `ApplicationConfig`へ変換する」「必須値欠落、数値変換失敗、矛盾する期限は
 * 起動エラーにする」。数値環境変数を素の`Number()`で変換すると
 * `SIMULATION_TIMEOUT_MS=abc`が`NaN`へ、`WORKER_MAX_QUEUE=Infinity`が
 * 無制限へ、それぞれ検証なしで通ってしまう。
 *
 * M4で実際に起動へ配線されている数値設定（`PORT`・`SIMULATION_TIMEOUT_MS`・
 * `WORKER_MAX_QUEUE`・`SHUTDOWN_GRACE_MS`）だけを対象にする。文字列設定
 * （`HOST`・`CATALOG_PATH`・`LOG_LEVEL`）は数値変換が存在しないため対象外。
 * `HTTP_HANDLER_TIMEOUT_MS`など未実装の設定にまたがる期限順序検証は、
 * その設定自体が導入されるまで対象にできない。
 */
export class ConfigError extends Error {
  constructor(violations: readonly string[]) {
    super(
      `invalid configuration:\n${violations.map((violation) => `  - ${violation}`).join("\n")}`,
    );
    this.name = "ConfigError";
  }
}

export interface ApplicationConfig {
  readonly port: number;
  readonly host: string;
  readonly catalogDir: string;
  readonly simulationTimeoutMs: number;
  readonly workerMaxQueue: number;
  readonly shutdownGraceMs: number;
  readonly logLevel: string;
  readonly docsEnabled: boolean;
  readonly corsAllowedOrigins: readonly string[];
  /**
   * `/api/v1/*`へ要求するアクセスキー。空配列は認証無効を意味する——ローカル開発・
   * container smoke・UI fixture生成はキーなしで動かす。
   */
  readonly apiAccessKeys: readonly ApiAccessKey[];
  /**
   * `11_インフラストラクチャ設計.md`「SimulationExecutionGuard」「上限値は設定から
   * 受け取る」。Worker側のBattle実行へ`workerData`経由で配る。
   */
  readonly executionLimits: SimulationExecutionLimits;
  /**
   * `11_インフラストラクチャ設計.md`「CPU limitに合わせて`WORKER_MAX_THREADS`を
   * 設定し」。未設定はPiscina自身の既定（`os.cpus()`由来）を使う意味なので、
   * 0や既定値ではなく`undefined`のまま渡す。
   */
  readonly workerMinThreads: number | undefined;
  readonly workerMaxThreads: number | undefined;
  /**
   * 大量試行API（`POST /api/v1/{tactical-exercise,battle,total-war,combined-exercise}-evaluations`）を
   * 提供するか。
   * 既定は無効——ローカルの分析ツール向けの実行系であり、明示的に許可した環境だけで開く。
   */
  readonly evaluationEndpointEnabled: boolean;
  /** `POST /api/v1/tactical-exercise-evaluations`の要求量上限。 */
  readonly tacticalExerciseEvaluationLimits: EvaluationRequestLimits;
  /** `POST /api/v1/battle-evaluations`の要求量上限。総力戦とは別に設定する。 */
  readonly battleEvaluationLimits: EvaluationRequestLimits;
  /** `POST /api/v1/total-war-evaluations`の要求量上限。 */
  readonly totalWarEvaluationLimits: EvaluationRequestLimits;
  /** `POST /api/v1/combined-exercise-evaluations`の要求量上限。 */
  readonly combinedExerciseEvaluationLimits: EvaluationRequestLimits;
  /**
   * 大量試行の応答が載せる戦闘実装の識別情報を明示する（コンテナのビルド時に注入する
   * 想定）。未設定は起動時にリポジトリから決める意味なので`undefined`のまま渡す。
   */
  readonly engineRevision: string | undefined;
}

interface PositiveIntegerSpec {
  readonly envVar: string;
  readonly defaultValue: number;
  /** 0を許容するかどうか（`WORKER_MAX_QUEUE=0`はPiscinaの正当な設定——即座に拒否する意味を持つ）。 */
  readonly min: number;
  readonly max?: number;
}

/**
 * `raw`が未設定なら既定値を返す。設定されているが安全な整数でない、
 * 空文字列（前後空白のみを含む）、または範囲外の場合は`violations`へ
 * 理由を積んで既定値を返す——呼び出し側は`violations`が空でなければ
 * 返り値をすべて捨てて`ConfigError`を送出する。
 *
 * `Number("") === 0`のため、空文字列は暗黙に`0`として受理される。
 * `raw.trim() === ""`を明示的に拒否する。また
 * `Number.isInteger`は`2 ** 53`超のような安全域外の値も真を返すため、
 * `Number.isSafeInteger`へ強化する。
 */
function parsePositiveInteger(
  raw: string | undefined,
  spec: PositiveIntegerSpec,
  violations: string[],
): number {
  if (raw === undefined) {
    return spec.defaultValue;
  }
  const value = Number(raw);
  const inRange = value >= spec.min && (spec.max === undefined || value <= spec.max);
  if (raw.trim() === "" || !Number.isSafeInteger(value) || !inRange) {
    const rangeDescription =
      spec.max === undefined
        ? `an integer >= ${spec.min}`
        : `an integer between ${spec.min} and ${spec.max}`;
    violations.push(`${spec.envVar}=${JSON.stringify(raw)} must be ${rangeDescription}`);
    return spec.defaultValue;
  }
  return value;
}

/**
 * boolean設定。`"true"`／`"false"`だけを受け、それ以外は既定へ落とさず違反にする——
 * 綴り違い（`"yes"`／`"1"`）を黙って`false`と解釈すると、意図した公開設定と実際の
 * 挙動が食い違ったまま起動してしまう。
 */
function parseBoolean(
  raw: string | undefined,
  envVar: string,
  defaultValue: boolean,
  violations: string[],
): boolean {
  if (raw === undefined) {
    return defaultValue;
  }
  if (raw === "true") {
    return true;
  }
  if (raw === "false") {
    return false;
  }
  violations.push(`${envVar}=${JSON.stringify(raw)} must be "true" or "false"`);
  return defaultValue;
}

/**
 * 「未設定」と「明示的に設定された値」を区別する必要がある数値設定用
 * （`WORKER_MIN_THREADS`/`WORKER_MAX_THREADS`は未設定時にPiscinaの既定へ委ねる）。
 * 検証規則そのものは{@link parsePositiveInteger}と同一で、既定値を持たない点だけが違う。
 */
function parseOptionalPositiveInteger(
  raw: string | undefined,
  spec: Omit<PositiveIntegerSpec, "defaultValue">,
  violations: string[],
): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const before = violations.length;
  const value = parsePositiveInteger(raw, { ...spec, defaultValue: spec.min }, violations);
  return violations.length === before ? value : undefined;
}

/**
 * `11_インフラストラクチャ設計.md`「設定管理」`CORS_ALLOWED_ORIGINS`は
 * 「各要素をtrimし、schemeとhostだけを持つ絶対originとして検証する。path、
 * query、fragment、userinfo、wildcard、重複を拒否する」。未設定は「CORSを
 * 許可するoriginがない」を意味する空配列にする（`Origin`なしrequestは
 * `build-server.ts`のCORSプラグインが別途素通しするため、空配列でも
 * 既存のCLI/server-to-server呼び出しには影響しない）。
 */
function parseCorsAllowedOrigins(raw: string | undefined, violations: string[]): readonly string[] {
  if (raw === undefined) {
    return [];
  }
  if (raw.trim() === "") {
    violations.push("CORS_ALLOWED_ORIGINS must not be empty or whitespace-only");
    return [];
  }

  const origins: string[] = [];
  const seen = new Set<string>();
  for (const rawEntry of raw.split(",")) {
    const entry = rawEntry.trim();
    if (entry === "") {
      violations.push("CORS_ALLOWED_ORIGINS must not contain an empty origin entry");
      continue;
    }
    if (entry === "*") {
      violations.push(`CORS_ALLOWED_ORIGINS=${JSON.stringify(entry)} must not be a wildcard`);
      continue;
    }

    let url: URL;
    try {
      url = new URL(entry);
    } catch {
      violations.push(`CORS_ALLOWED_ORIGINS contains an invalid origin: ${JSON.stringify(entry)}`);
      continue;
    }

    // `file:///`のようなhostを持たないURLは例外を
    // 投げず、`url.origin`が不透明originを表す文字列`"null"`になる——これを
    // そのままallowlistへ入れると、sandboxed iframeやローカルファイルなど
    // 複数の異なるopaque originが送る`Origin: null`を一括で許可してしまう。
    if (url.hostname === "" || url.origin === "null") {
      violations.push(`CORS_ALLOWED_ORIGINS entry must have a host: ${JSON.stringify(entry)}`);
      continue;
    }

    // 個別にpath/query/fragment/userinfoを
    // チェックするだけでは末尾スラッシュ（`https://example.com/`）を見逃す
    // ——`URL`の`pathname`は末尾スラッシュを`"/"`として正当な値に含めてしまう
    // ため、path無し扱いになってしまっていた。`url.origin`は仕様上
    // scheme+host（+port）だけの正規形（末尾スラッシュを含まない）なので、
    // 入力文字列自体がその正規形と完全一致するかどうかで
    // path・query・fragment・userinfo・末尾スラッシュ・大小文字揺れを
    // まとめて検出する。
    if (url.origin !== entry) {
      violations.push(
        `CORS_ALLOWED_ORIGINS entry must be an exact scheme+host origin, without a path, query, fragment, userinfo, or trailing slash: ${JSON.stringify(entry)}`,
      );
      continue;
    }

    if (seen.has(url.origin)) {
      violations.push(`CORS_ALLOWED_ORIGINS contains a duplicate origin: ${JSON.stringify(entry)}`);
      continue;
    }
    seen.add(url.origin);
    origins.push(url.origin);
  }
  return origins;
}

const ACCESS_KEY_LABEL_PATTERN = /^[a-z0-9_-]{1,32}$/;
const ACCESS_KEY_MIN_LENGTH = 32;
const ACCESS_KEY_PATTERN = /^\S+$/;

/**
 * `11_インフラストラクチャ設計.md`「設定項目」`API_ACCESS_KEYS`は`ラベル:キー`の
 * comma区切り。綴り違いを黙って受理すると、意図より弱い（あるいは誰も通れない）
 * 認証のまま起動してしまうため、曖昧な入力はすべて起動エラーにする。
 *
 * violationへはキー本体を含めない——起動失敗のログへ秘密値が残るため
 * （`11_インフラストラクチャ設計.md`「秘密値をログへ出さない」）。位置で示す。
 */
function parseApiAccessKeys(
  raw: string | undefined,
  violations: string[],
): readonly ApiAccessKey[] {
  if (raw === undefined) {
    return [];
  }
  if (raw.trim() === "") {
    violations.push("API_ACCESS_KEYS must not be empty or whitespace-only");
    return [];
  }

  const keys: ApiAccessKey[] = [];
  const seenLabels = new Set<string>();
  const seenKeys = new Set<string>();
  raw.split(",").forEach((rawEntry, index) => {
    const entryName = `API_ACCESS_KEYS entry #${index + 1}`;
    const entry = rawEntry.trim();
    const separator = entry.indexOf(":");
    if (separator < 0) {
      violations.push(`${entryName} must have the form "label:key"`);
      return;
    }
    const label = entry.slice(0, separator);
    const key = entry.slice(separator + 1);
    if (!ACCESS_KEY_LABEL_PATTERN.test(label)) {
      violations.push(`${entryName} label must match ${ACCESS_KEY_LABEL_PATTERN.source}`);
      return;
    }
    if (key.length < ACCESS_KEY_MIN_LENGTH || !ACCESS_KEY_PATTERN.test(key)) {
      violations.push(
        `${entryName} (label ${JSON.stringify(label)}) key must be at least ${ACCESS_KEY_MIN_LENGTH} non-whitespace characters`,
      );
      return;
    }
    if (seenLabels.has(label)) {
      violations.push(`${entryName} duplicates label ${JSON.stringify(label)}`);
      return;
    }
    if (seenKeys.has(key)) {
      violations.push(
        `${entryName} (label ${JSON.stringify(label)}) duplicates another entry's key`,
      );
      return;
    }
    seenLabels.add(label);
    seenKeys.add(key);
    keys.push({ label, key });
  });
  return keys;
}

export function loadConfig(env: NodeJS.ProcessEnv): ApplicationConfig {
  const violations: string[] = [];

  const port = parsePositiveInteger(
    env["PORT"],
    { envVar: "PORT", defaultValue: 3000, min: 1, max: 65535 },
    violations,
  );
  // 既定値は50秒（本番の配備設定は`11_インフラストラクチャ設計.md`「配備設定」の
  // 30000を明示的に上書きするため、この既定値の変更は本番へ影響しない）。オルガ＆ナージャ
  // 追加後、subAttributeを持つ編成の演習評価300試行が旧既定の30秒だと打ち切られる
  // ことを実測したため引き上げた。
  const simulationTimeoutMs = parsePositiveInteger(
    env["SIMULATION_TIMEOUT_MS"],
    { envVar: "SIMULATION_TIMEOUT_MS", defaultValue: 50_000, min: 1 },
    violations,
  );
  // `11_インフラストラクチャ設計.md`「待機キューを無制限にしない」。`min: 0`は
  // `maxQueue: 0`（即座に拒否）を許容するため——`Infinity`のような無制限指定
  // だけを`Number.isFinite`が拒否する。
  const workerMaxQueue = parsePositiveInteger(
    env["WORKER_MAX_QUEUE"],
    { envVar: "WORKER_MAX_QUEUE", defaultValue: 100, min: 0 },
    violations,
  );
  // この値はPiscinaの`closeTimeout`（`node:timers/promises`の
  // `setTimeout`）へそのまま渡る。Node.jsのタイマーは32-bit符号付き整数
  // （最大`2_147_483_647`ms、約24.8日）を超えるとオーバーフローし、
  // 待機時間が実質1msへ縮む——巨大な値ほど「長く待つ」設定のつもりが
  // 「即座にタイムアウトする」設定になる。上限を明示して起動時に拒否する。
  const shutdownGraceMs = parsePositiveInteger(
    env["SHUTDOWN_GRACE_MS"],
    { envVar: "SHUTDOWN_GRACE_MS", defaultValue: 30_000, min: 0, max: 2_147_483_647 },
    violations,
  );

  const corsAllowedOrigins = parseCorsAllowedOrigins(env["CORS_ALLOWED_ORIGINS"], violations);
  const apiAccessKeys = parseApiAccessKeys(env["API_ACCESS_KEYS"], violations);

  // 実行保護の上限はいずれも`min: 1`。0は「1件目で必ず超過する」設定であり、
  // 暴走を止めるガードではなく全戦闘を止めるスイッチになるため受理しない。
  const executionLimits: SimulationExecutionLimits = {
    maxTotalEvents: parsePositiveInteger(
      env["SIMULATION_MAX_EVENTS"],
      {
        envVar: "SIMULATION_MAX_EVENTS",
        defaultValue: DEFAULT_SIMULATION_EXECUTION_LIMITS.maxTotalEvents,
        min: 1,
      },
      violations,
    ),
    maxPassiveDepth: parsePositiveInteger(
      env["SIMULATION_MAX_PASSIVE_DEPTH"],
      {
        envVar: "SIMULATION_MAX_PASSIVE_DEPTH",
        defaultValue: DEFAULT_SIMULATION_EXECUTION_LIMITS.maxPassiveDepth,
        min: 1,
      },
      violations,
    ),
    maxEffectsPerScope: parsePositiveInteger(
      env["SIMULATION_MAX_EFFECTS_PER_SCOPE"],
      {
        envVar: "SIMULATION_MAX_EFFECTS_PER_SCOPE",
        defaultValue: DEFAULT_SIMULATION_EXECUTION_LIMITS.maxEffectsPerScope,
        min: 1,
      },
      violations,
    ),
    maxEffectRuntimeCounterDepth: parsePositiveInteger(
      env["SIMULATION_MAX_EFFECT_RUNTIME_COUNTER_DEPTH"],
      {
        envVar: "SIMULATION_MAX_EFFECT_RUNTIME_COUNTER_DEPTH",
        defaultValue: DEFAULT_SIMULATION_EXECUTION_LIMITS.maxEffectRuntimeCounterDepth,
        min: 1,
      },
      violations,
    ),
  };

  // 未設定はPiscinaの既定に委ねる意味を持つため、`parsePositiveInteger`の
  // 既定値機構ではなく`undefined`を返す。
  const workerMinThreads = parseOptionalPositiveInteger(
    env["WORKER_MIN_THREADS"],
    { envVar: "WORKER_MIN_THREADS", min: 1 },
    violations,
  );
  const workerMaxThreads = parseOptionalPositiveInteger(
    env["WORKER_MAX_THREADS"],
    { envVar: "WORKER_MAX_THREADS", min: 1 },
    violations,
  );
  // Piscinaは`minThreads > maxThreads`をコンストラクタで例外にする。起動時に
  // ポートを開かずここで拒否し、Worker warm-up前に理由付きで失敗させる。
  if (
    workerMinThreads !== undefined &&
    workerMaxThreads !== undefined &&
    workerMinThreads > workerMaxThreads
  ) {
    violations.push(
      `WORKER_MIN_THREADS=${workerMinThreads} must not exceed WORKER_MAX_THREADS=${workerMaxThreads}`,
    );
  }

  const evaluationEndpointEnabled = parseBoolean(
    env["EVALUATION_ENDPOINT_ENABLED"],
    "EVALUATION_ENDPOINT_ENABLED",
    false,
    violations,
  );
  const evaluationRequestLimits = (
    prefix: string,
    defaults: EvaluationRequestLimits,
  ): EvaluationRequestLimits => ({
    maxCases: parsePositiveInteger(
      env[`${prefix}_MAX_CASES`],
      { envVar: `${prefix}_MAX_CASES`, defaultValue: defaults.maxCases, min: 1 },
      violations,
    ),
    maxTotalRuns: parsePositiveInteger(
      env[`${prefix}_MAX_TOTAL_RUNS`],
      { envVar: `${prefix}_MAX_TOTAL_RUNS`, defaultValue: defaults.maxTotalRuns, min: 1 },
      violations,
    ),
  });
  const tacticalExerciseEvaluationLimits = evaluationRequestLimits(
    "TACTICAL_EXERCISE_EVALUATION",
    DEFAULT_TACTICAL_EXERCISE_EVALUATION_LIMITS,
  );
  // 旧契約の上限名。値を黙って無視すると、設定したつもりの上限が効かない配備になる。
  const retiredEvaluationEnvVars = {
    EVALUATION_MAX_CANDIDATES: "TACTICAL_EXERCISE_EVALUATION_MAX_CASES",
    EVALUATION_MAX_TOTAL_RUNS: "TACTICAL_EXERCISE_EVALUATION_MAX_TOTAL_RUNS",
  } as const;
  for (const [retired, replacement] of Object.entries(retiredEvaluationEnvVars)) {
    if (env[retired] !== undefined) {
      violations.push(`${retired} is no longer supported; set ${replacement} instead`);
    }
  }
  const battleEvaluationLimits = evaluationRequestLimits(
    "BATTLE_EVALUATION",
    DEFAULT_BATTLE_EVALUATION_LIMITS,
  );
  const totalWarEvaluationLimits = evaluationRequestLimits(
    "TOTAL_WAR_EVALUATION",
    DEFAULT_TOTAL_WAR_EVALUATION_LIMITS,
  );
  const combinedExerciseEvaluationLimits = evaluationRequestLimits(
    "COMBINED_EXERCISE_EVALUATION",
    DEFAULT_COMBINED_EXERCISE_EVALUATION_LIMITS,
  );

  const rawEngineRevision = env["ENGINE_REVISION"];
  const engineRevision = rawEngineRevision?.trim();
  if (engineRevision === "") {
    // 空の識別子は「どの実装か分からない」ことを、分かっているかのように返してしまう。
    violations.push("ENGINE_REVISION must not be blank when set");
  }

  if (violations.length > 0) {
    throw new ConfigError(violations);
  }

  return {
    port,
    host: env["HOST"] ?? "0.0.0.0",
    catalogDir: env["CATALOG_PATH"] ?? "catalog",
    simulationTimeoutMs,
    workerMaxQueue,
    shutdownGraceMs,
    logLevel: env["LOG_LEVEL"] ?? "info",
    docsEnabled: resolveDocsEnabled(env["NODE_ENV"]),
    corsAllowedOrigins,
    apiAccessKeys,
    executionLimits,
    workerMinThreads,
    workerMaxThreads,
    evaluationEndpointEnabled,
    tacticalExerciseEvaluationLimits,
    battleEvaluationLimits,
    totalWarEvaluationLimits,
    combinedExerciseEvaluationLimits,
    engineRevision,
  };
}
