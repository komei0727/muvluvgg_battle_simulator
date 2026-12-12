import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// check-package-private.sh reaches GitHub only through `curl`, so a stub on
// PATH stands in for it: it answers each URL from a responses file (URL,
// status and body per entry) and fails to connect (exit 7, status 000) for
// any other URL. Every call's URL and Authorization header is logged. A
// `docker` stub that always fails proves the script never asks the registry.
const SCRIPT = fileURLToPath(new URL("./check-package-private.sh", import.meta.url));
const OWNER = "komei0727";
const API_NAME = "muvluvgg-battle-simulator-api";
const UI_NAME = "muvluvgg-battle-simulator-ui";
const API_IMAGE = `ghcr.io/${OWNER}/${API_NAME}`;
const UI_IMAGE = `ghcr.io/${OWNER}/${UI_NAME}`;

const packageUrl = (name) => `https://api.github.com/users/${OWNER}/packages/container/${name}`;

const privatePackage = (name) => ({
  [packageUrl(name)]: [200, JSON.stringify({ name, visibility: "private" })],
});

function runCheck({ images = [API_IMAGE, UI_IMAGE], responses = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "check-package-private-test-"));
  const responsesFile = join(dir, "responses");
  const entries = Object.entries(responses).map(([url, [status, body]], index) => {
    const bodyFile = join(dir, `body-${index}`);
    writeFileSync(bodyFile, body);
    return `${url}\t${status}\t${bodyFile}`;
  });
  writeFileSync(responsesFile, entries.join("\n") + "\n");
  const curlLog = join(dir, "curl.log");
  writeFileSync(curlLog, "");

  const curlStub = join(dir, "curl");
  writeFileSync(
    curlStub,
    `#!/usr/bin/env bash
out=""; fmt=""; url=""; auth="-"
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -w) fmt="$2"; shift 2 ;;
    -H)
      case "$2" in Authorization:*) auth="$2" ;; esac
      shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
printf '%s\\t%s\\n' "$url" "$auth" >> "$CURL_LOG"
while IFS=$'\\t' read -r r_url r_status r_body; do
  if [ "$r_url" = "$url" ]; then
    cp "$r_body" "$out"
    [ -n "$fmt" ] && printf '%s' "$r_status"
    exit 0
  fi
done < "$CURL_RESPONSES"
echo "curl: (7) Failed to connect: $url" >&2
[ -n "$fmt" ] && printf '000'
exit 7
`,
  );
  chmodSync(curlStub, 0o755);

  const dockerStub = join(dir, "docker");
  writeFileSync(dockerStub, `#!/usr/bin/env bash\necho "unexpected docker call: $*" >&2\nexit 2\n`);
  chmodSync(dockerStub, 0o755);

  const summaryFile = join(dir, "summary.md");
  const reportFile = join(dir, "report.md");
  writeFileSync(summaryFile, "");
  writeFileSync(reportFile, "");
  const env = {
    ...process.env,
    PATH: `${dir}:${process.env["PATH"] ?? ""}`,
    GITHUB_TOKEN: "ghs_test_token",
    GITHUB_STEP_SUMMARY: summaryFile,
    PACKAGE_CHECK_REPORT: reportFile,
    CURL_RESPONSES: responsesFile,
    CURL_LOG: curlLog,
  };
  delete env["GITHUB_API_URL"];
  const result = spawnSync("bash", [SCRIPT, ...images], { encoding: "utf8", env });
  return {
    ...result,
    summary: readFileSync(summaryFile, "utf8"),
    report: readFileSync(reportFile, "utf8"),
    curlCalls: readFileSync(curlLog, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [url, auth] = line.split("\t");
        return { url, auth };
      }),
  };
}

test("passes when the package API reports both packages as private", () => {
  const { status, summary, curlCalls } = runCheck({
    responses: { ...privatePackage(API_NAME), ...privatePackage(UI_NAME) },
  });
  assert.equal(status, 0);
  assert.match(summary, new RegExp(`OK \`${API_IMAGE}\`.*private`));
  assert.match(summary, new RegExp(`OK \`${UI_IMAGE}\`.*private`));
  assert.deepEqual(
    curlCalls.map((call) => call.url),
    [packageUrl(API_NAME), packageUrl(UI_NAME)],
  );
  assert.ok(curlCalls.every((call) => call.auth === "Authorization: Bearer ghs_test_token"));
});

test("fails and names the package when it is public, after still checking the other package", () => {
  const { status, report } = runCheck({
    responses: {
      [packageUrl(API_NAME)]: [200, JSON.stringify({ visibility: "public" })],
      ...privatePackage(UI_NAME),
    },
  });
  assert.notEqual(status, 0);
  assert.match(report, new RegExp(`NG \`${API_IMAGE}\`.*public`));
  assert.match(report, new RegExp(`OK \`${UI_IMAGE}\``));
});

test("fails when the UI package is public even though the API package is private", () => {
  const { status, report } = runCheck({
    responses: {
      ...privatePackage(API_NAME),
      [packageUrl(UI_NAME)]: [200, JSON.stringify({ visibility: "public" })],
    },
  });
  assert.notEqual(status, 0);
  assert.match(report, new RegExp(`NG \`${UI_IMAGE}\`.*public`));
});

// Verified in a real workflow run: the release job's GITHUB_TOKEN reads both
// packages as private and gets 404 for a missing one. Nothing else (registry
// or anonymous queries) is asked, so any other answer stops the push.
test("fails when the package does not exist (API 404)", () => {
  const { status, report, curlCalls } = runCheck({
    images: [API_IMAGE],
    responses: {
      [packageUrl(API_NAME)]: [404, JSON.stringify({ message: "Package not found." })],
    },
  });
  assert.notEqual(status, 0);
  assert.match(report, new RegExp(`NG \`${API_IMAGE}\`.*HTTP 404.*存在しない`));
  assert.equal(curlCalls.length, 1);
});

test("fails when GITHUB_TOKEN cannot read the package (API 401/403)", () => {
  for (const code of [401, 403]) {
    const { status, report, curlCalls } = runCheck({
      images: [API_IMAGE],
      responses: { [packageUrl(API_NAME)]: [code, JSON.stringify({ message: "denied" })] },
    });
    assert.notEqual(status, 0, `HTTP ${code}`);
    assert.match(report, new RegExp(`NG \`${API_IMAGE}\`.*HTTP ${code}.*読めない`));
    assert.equal(curlCalls.length, 1);
  }
});

test("fails on any other package API error", () => {
  for (const code of [429, 500, 503]) {
    const { status, report } = runCheck({
      images: [API_IMAGE],
      responses: { [packageUrl(API_NAME)]: [code, "error"] },
    });
    assert.notEqual(status, 0, `HTTP ${code}`);
    assert.match(report, new RegExp(`NG \`${API_IMAGE}\`.*HTTP ${code}`));
  }
});

test("fails when the package API cannot be reached", () => {
  const { status, report } = runCheck({ images: [API_IMAGE] });
  assert.notEqual(status, 0);
  assert.match(report, new RegExp(`NG \`${API_IMAGE}\`.*接続できない`));
});

test("fails when the package API response is not JSON", () => {
  const { status, report } = runCheck({
    images: [API_IMAGE],
    responses: { [packageUrl(API_NAME)]: [200, "<html>oops</html>"] },
  });
  assert.notEqual(status, 0);
  assert.match(report, new RegExp(`NG \`${API_IMAGE}\`.*visibility`));
});

test("fails when the package API response has no visibility", () => {
  for (const body of [{ name: API_NAME }, { visibility: null }, [{ visibility: "private" }]]) {
    const { status, report } = runCheck({
      images: [API_IMAGE],
      responses: { [packageUrl(API_NAME)]: [200, JSON.stringify(body)] },
    });
    assert.notEqual(status, 0, JSON.stringify(body));
    assert.match(report, new RegExp(`NG \`${API_IMAGE}\`.*visibility`));
  }
});

test("rejects an image name that is not ghcr.io/<owner>/<name>", () => {
  const { status, report, curlCalls } = runCheck({ images: ["docker.io/library/nginx"] });
  assert.notEqual(status, 0);
  assert.match(report, /NG `docker\.io\/library\/nginx`/);
  assert.equal(curlCalls.length, 0);
});
