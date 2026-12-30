import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../run-quality-gates.sh", import.meta.url));

const COMMON = ["format:check", "ci:test"];
const QUALITY = ["typecheck", "lint", "test:coverage", "check:circular", "check-ui-fixtures"];
const UI = [
  "ui:typecheck",
  "ui:lint",
  "ui:openapi:check",
  "ui:check:circular",
  "ui:test:coverage",
  "ui:build",
  "edge:typecheck",
  "edge:lint",
  "edge:test:coverage",
  "edge:smoke",
  "ui:e2e",
];
const ALL = [...COMMON, ...QUALITY, "test:container", ...UI];

/**
 * 工程の代わりに、開始と終了だけを記録する`mise`をPATHの先頭に置いて実行する。
 * `steps`は工程名（bashのcaseのパターン）ごとの動作（bashの断片）。`cpus`は、Nodeが答える
 * 使用可能なCPU数の代役。渡さなければ本物のNodeに答えさせる。
 */
function startGate({ args = [], os = "Darwin", docker = 0, steps = {}, cpus } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "quality-gates-test-"));
  const callsFile = join(dir, "calls");
  writeFileSync(callsFile, "");
  const stub = (name, body) => {
    writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  stub("docker", `exit ${String(docker)}`);
  stub("uname", `echo ${os}`);
  stub(
    "mise",
    `if [ "$1 $3" = "exec node" ]; then
  shift 3
  ${cpus === undefined ? `exec "${process.execPath}" "$@"` : `echo ${String(cpus)}; exit`}
fi
step="$2"
[ "$1" = run ] || step="$*"
echo "start $step \${VITEST_MAX_WORKERS:-unset}" >> "${callsFile}"
case "$step" in
${Object.entries(steps)
  .map(([name, body]) => `${name}) ${body} ;;`)
  .join("\n")}
esac
echo "end $step" >> "${callsFile}"`,
  );
  const inherited = { ...process.env };
  delete inherited["VITEST_MAX_WORKERS"];
  const child = spawn("bash", [SCRIPT, ...args], {
    env: { ...inherited, PATH: `${dir}:${process.env["PATH"]}`, TMPDIR: dir, STUB: dir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const done = new Promise((resolve) => {
    child.on("close", (code) => {
      const calls = readFileSync(callsFile, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => {
          const [event, ...rest] = line.split(" ");
          const workers = event === "start" ? rest.pop() : undefined;
          return { event, step: rest.join(" "), workers };
        });
      const started = calls.filter(({ event }) => event === "start");
      resolve({
        code,
        output,
        calls,
        started: started.map(({ step }) => step),
        workersOf: (name) => started.find(({ step }) => step === name)?.workers,
        at: (event, name) => calls.findIndex((call) => call.event === event && call.step === name),
      });
    });
  });
  return { dir, child, done };
}

const runGate = (options) => startGate(options).done;

const isInstall = (step) => step.includes("playwright install");
const sorted = (steps) => [...steps].sort();

async function waitForFile(path) {
  const deadline = Date.now() + 10_000;
  while (!existsSync(path)) {
    assert.ok(Date.now() < deadline, `${path} did not appear`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

for (const args of [[], ["--serial"]]) {
  const mode = args[0] ?? "parallel";

  test(`${mode}: runs every step exactly once, after installing the browser`, async () => {
    const mac = await runGate({ args });
    assert.equal(mac.code, 0, mac.output);
    assert.match(mac.started[0], /playwright install chromium$/);
    assert.deepEqual(sorted(mac.started.slice(1)), sorted(ALL));
    assert.match(mac.output, /skip: ui:e2e:visual/);

    const linux = await runGate({ args, os: "Linux" });
    assert.equal(linux.code, 0, linux.output);
    assert.match(linux.started[0], /playwright install --with-deps chromium$/);
    assert.deepEqual(sorted(linux.started.slice(1)), sorted([...ALL, "ui:e2e:visual"]));
    assert.ok(linux.at("end", "ui:e2e") < linux.at("start", "ui:e2e:visual"));
  });
}

test("never runs test:coverage and test:container at the same time", async () => {
  const { at, code } = await runGate();
  assert.equal(code, 0);
  assert.ok(at("end", "test:coverage") < at("start", "test:container"));
});

test("keeps the order of the steps that share apps/ui's build output", async () => {
  const { calls } = await runGate();
  const ui = calls.filter(({ step }) => UI.includes(step)).map(({ event, step }) => [event, step]);
  assert.deepEqual(
    ui,
    UI.flatMap((step) => [
      ["start", step],
      ["end", step],
    ]),
  );
});

test("runs the two lanes at the same time, and one step at a time with --serial", async () => {
  const waitFor = (name) =>
    `for _ in $(seq 100); do [ -e "$STUB/${name}" ] && break; sleep 0.05; done; [ -e "$STUB/${name}" ] || exit 9`;
  const steps = {
    typecheck: `touch "$STUB/api"; ${waitFor("ui")}`,
    "format:check": `touch "$STUB/ui"; ${waitFor("api")}`,
  };
  const parallel = await runGate({ steps });
  assert.equal(parallel.code, 0, parallel.output);

  const { calls } = await runGate({ args: ["--serial"] });
  const calledSteps = calls.filter(({ step }) => !isInstall(step));
  assert.deepEqual(
    calledSteps.map(({ event, step }) => `${event} ${step}`),
    [...COMMON, ...QUALITY, "test:container", ...UI].flatMap((s) => [`start ${s}`, `end ${s}`]),
  );
});

test("splits the usable CPUs between the two Vitest runs, but not with --serial", async () => {
  const workers = async (options) => {
    const { workersOf } = await runGate(options);
    return ["test:coverage", "ui:test:coverage"].map((step) => Number(workersOf(step)));
  };
  assert.deepEqual(await workers({ cpus: 10 }), [6, 4]);
  // コンテナやtasksetで、マシンのCPUの一部しか使えない場合。
  assert.deepEqual(await workers({ cpus: 2 }), [1, 1]);
  assert.deepEqual(await workers({ cpus: 1 }), [1, 1]);

  const [api, ui] = await workers();
  assert.equal(api + ui, Math.max(2, availableParallelism()));

  const serial = await runGate({ args: ["--serial"] });
  assert.equal(serial.workersOf("test:coverage"), "unset");
});

for (const { failing, notRun, otherLane } of [
  { failing: "test:coverage", notRun: "test:container", otherLane: "ui:e2e" },
  { failing: "ui:lint", notRun: "edge:smoke", otherLane: "test:container" },
]) {
  test(`fails and shows the log when ${failing} fails, and lets the other lane finish`, async () => {
    const { code, output, started, at } = await runGate({
      steps: { [failing]: `echo "details of the failure" >&2; exit 3` },
    });
    assert.equal(code, 1, output);
    assert.match(output, /details of the failure/);
    assert.match(output, new RegExp(`FAIL.*${failing}`));
    assert.match(output, new RegExp(`not run.*${notRun}`));
    assert.ok(!started.includes(notRun));
    assert.notEqual(at("end", otherLane), -1);
  });
}

test("stops at the first failure with --serial", async () => {
  const { code, started, output } = await runGate({
    args: ["--serial"],
    steps: { lint: "exit 3" },
  });
  assert.equal(code, 1);
  assert.equal(started.at(-1), "lint");
  assert.match(output, /not run.*ui:e2e/);
});

// 止まるのを待つ時間が長いので、2つを同時に走らせる。
describe("when interrupted", { concurrency: true }, () => {
  for (const { signal, code } of [
    { signal: "SIGINT", code: 130 },
    { signal: "SIGTERM", code: 143 },
  ]) {
    test(`${signal} leaves none of the processes it started`, async () => {
      // 工程が別のプロセスグループで起動するもの（wranglerなど）と、SIGINTを無視するものを含む。
      const gate = startGate({
        steps: {
          typecheck: `set -m; sleep 300 & echo $! > "$STUB/own-group"; set +m; mv "$STUB/own-group" "$STUB/api-pid"; sleep 300`,
          "format:check": `sleep 300 & echo $! > "$STUB/no-sigint"; mv "$STUB/no-sigint" "$STUB/ui-pid"; sleep 300`,
        },
      });
      const pidFiles = ["api-pid", "ui-pid"].map((name) => join(gate.dir, name));
      let pids = [];
      try {
        await Promise.all(pidFiles.map(waitForFile));
        pids = pidFiles.map((path) => Number(readFileSync(path, "utf8")));
        assert.ok(pids.every(isAlive));

        gate.child.kill(signal);
        const result = await gate.done;
        assert.equal(result.code, code, result.output);
        assert.deepEqual(pids.filter(isAlive), []);
        assert.deepEqual(sorted(result.started.slice(1)), ["format:check", "typecheck"]);
      } finally {
        // 失敗したときに、300秒待つプロセスを残さない。
        for (const pid of pids.filter(isAlive)) process.kill(pid, "SIGKILL");
      }
    });
  }

  for (const { signal, code } of [
    { signal: "SIGINT", code: 130 },
    { signal: "SIGTERM", code: 143 },
  ]) {
    test(`${signal} while the browser is being installed leaves none of its processes`, async () => {
      const gate = startGate({
        steps: {
          "*playwright*": `sleep 300 & echo "$$ $!" > "$STUB/new"; mv "$STUB/new" "$STUB/pids"; sleep 300`,
        },
      });
      const pidFile = join(gate.dir, "pids");
      let pids = [];
      try {
        await waitForFile(pidFile);
        pids = readFileSync(pidFile, "utf8").trim().split(" ").map(Number);
        assert.ok(pids.every(isAlive));

        gate.child.kill(signal);
        const exitCode = await Promise.race([
          new Promise((resolve) => gate.child.on("exit", resolve)),
          new Promise((resolve) => setTimeout(resolve, 40_000, "still running").unref()),
        ]);
        assert.equal(exitCode, code);
        assert.deepEqual(pids.filter(isAlive), []);
      } finally {
        for (const pid of pids.filter(isAlive)) process.kill(pid, "SIGKILL");
      }
      const { started } = await gate.done;
      assert.equal(started.length, 1);
      assert.ok(isInstall(started[0]));
    });
  }
});

test("runs no step when the browser cannot be installed", async () => {
  const { code, started } = await runGate({ steps: { "*playwright*": "exit 3" } });
  assert.notEqual(code, 0);
  assert.equal(started.length, 1);
});

test("starts nothing when Docker is not available, or for an unknown option", async () => {
  const noDocker = await runGate({ docker: 1 });
  assert.equal(noDocker.code, 2);
  assert.match(noDocker.output, /Docker/);
  assert.deepEqual(noDocker.started, []);

  const unknown = await runGate({ args: ["--fast"] });
  assert.equal(unknown.code, 2);
  assert.match(unknown.output, /--fast/);
  assert.deepEqual(unknown.started, []);
});
