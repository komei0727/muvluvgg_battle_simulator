import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// check-package-private.sh reaches GitHub and GHCR only through `curl` and
// `docker buildx imagetools inspect`, so stubs on PATH stand in for them:
// - curl answers each URL from a responses file (URL, status, body and
//   optional response headers per entry, headers written for -D) and fails to connect (exit 7, status 000) for any other URL. Every call's
//   URL and Authorization header is logged.
// - docker inspect succeeds only for the refs listed in DOCKER_OK_REFS, which
//   stands for "the manifest can be fetched with the logged-in credentials".
const SCRIPT = fileURLToPath(new URL("./check-package-private.sh", import.meta.url));
const OWNER = "komei0727";
const API_NAME = "muvluvgg-battle-simulator-api";
const UI_NAME = "muvluvgg-battle-simulator-ui";
const API_IMAGE = `ghcr.io/${OWNER}/${API_NAME}`;
const UI_IMAGE = `ghcr.io/${OWNER}/${UI_NAME}`;

const packageUrl = (name) => `https://api.github.com/users/${OWNER}/packages/container/${name}`;
const tokenUrl = (name) =>
  `https://ghcr.io/token?scope=repository:${OWNER}/${name}:pull&service=ghcr.io`;
const manifestUrl = (name) => `https://ghcr.io/v2/${OWNER}/${name}/manifests/placeholder`;

const privatePackage = (name) => ({
  [packageUrl(name)]: [200, JSON.stringify({ name, visibility: "private" })],
});

function runCheck({ images = [API_IMAGE, UI_IMAGE], responses = {}, dockerOkRefs = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "check-package-private-test-"));
  const responsesDir = join(dir, "responses");
  const entries = Object.entries(responses).map(([url, [status, body, headers = ""]], index) => {
    const bodyFile = join(dir, `body-${index}`);
    const headersFile = join(dir, `headers-${index}`);
    writeFileSync(bodyFile, body);
    writeFileSync(headersFile, `HTTP/2 ${status}\r\n${headers}\r\n`);
    return `${url}\t${status}\t${bodyFile}\t${headersFile}`;
  });
  writeFileSync(responsesDir, entries.join("\n") + "\n");
  const curlLog = join(dir, "curl.log");
  writeFileSync(curlLog, "");

  const curlStub = join(dir, "curl");
  writeFileSync(
    curlStub,
    `#!/usr/bin/env bash
out=""; fmt=""; url=""; auth="-"; dump=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -D) dump="$2"; shift 2 ;;
    -w) fmt="$2"; shift 2 ;;
    -H)
      case "$2" in Authorization:*) auth="$2" ;; esac
      shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
printf '%s\\t%s\\n' "$url" "$auth" >> "$CURL_LOG"
while IFS=$'\\t' read -r r_url r_status r_body r_headers; do
  if [ "$r_url" = "$url" ]; then
    cp "$r_body" "$out"
    [ -n "$dump" ] && cp "$r_headers" "$dump"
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
  writeFileSync(
    dockerStub,
    `#!/usr/bin/env bash
if [ "$1" = "buildx" ] && [ "$2" = "imagetools" ] && [ "$3" = "inspect" ]; then
  while IFS= read -r ref; do
    if [ -n "$ref" ] && [ "$ref" = "$4" ]; then
      echo "Name: $4"
      exit 0
    fi
  done <<< "$DOCKER_OK_REFS"
  echo "ERROR: $4: not found" >&2
  exit 1
fi
echo "unexpected docker call: $*" >&2
exit 2
`,
  );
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
    CURL_RESPONSES: responsesDir,
    CURL_LOG: curlLog,
    DOCKER_OK_REFS: dockerOkRefs.join("\n"),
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

test("fails when the package does not exist (API 404 and no manifest even with credentials)", () => {
  const { status, report } = runCheck({
    images: [API_IMAGE],
    responses: {
      [packageUrl(API_NAME)]: [404, JSON.stringify({ message: "Package not found." })],
      // Anonymous queries cannot tell "missing" from "private": GHCR denies both.
      [tokenUrl(API_NAME)]: [403, JSON.stringify({ errors: [{ code: "DENIED" }] })],
    },
  });
  assert.notEqual(status, 0);
  assert.match(report, new RegExp(`NG \`${API_IMAGE}\`.*存在しない`));
});

test("fails on a package API error other than 401/403/404", () => {
  const { status, report } = runCheck({
    images: [API_IMAGE],
    responses: { [packageUrl(API_NAME)]: [500, "Internal Server Error"] },
  });
  assert.notEqual(status, 0);
  assert.match(report, new RegExp(`NG \`${API_IMAGE}\`.*HTTP 500`));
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

test("when GITHUB_TOKEN cannot call the package API, passes if only authenticated pulls succeed", () => {
  const { status, report, curlCalls } = runCheck({
    images: [API_IMAGE],
    responses: {
      [packageUrl(API_NAME)]: [403, JSON.stringify({ message: "Resource not accessible" })],
      [tokenUrl(API_NAME)]: [200, JSON.stringify({ token: "anon" })],
      [manifestUrl(API_NAME)]: [403, JSON.stringify({ errors: [{ code: "DENIED" }] })],
    },
    dockerOkRefs: [`${API_IMAGE}:placeholder`],
  });
  assert.equal(status, 0);
  assert.match(report, new RegExp(`OK \`${API_IMAGE}\``));
  const anonymous = curlCalls.filter((call) => call.url.startsWith("https://ghcr.io/"));
  assert.equal(anonymous.length, 2);
  assert.ok(anonymous.every((call) => !call.auth.includes("ghs_test_token")));
});

test("when GITHUB_TOKEN cannot call the package API, fails if the manifest is pullable anonymously", () => {
  const { status, report } = runCheck({
    images: [API_IMAGE],
    responses: {
      [packageUrl(API_NAME)]: [403, "{}"],
      [tokenUrl(API_NAME)]: [200, JSON.stringify({ token: "anon" })],
      [manifestUrl(API_NAME)]: [200, JSON.stringify({ schemaVersion: 2 })],
    },
    dockerOkRefs: [`${API_IMAGE}:placeholder`],
  });
  assert.notEqual(status, 0);
  assert.match(report, new RegExp(`NG \`${API_IMAGE}\`.*認証なしで`));
});

test("when GITHUB_TOKEN cannot call the package API, fails if the anonymous check cannot reach GHCR", () => {
  const { status, report } = runCheck({
    images: [API_IMAGE],
    responses: { [packageUrl(API_NAME)]: [403, "{}"] },
    dockerOkRefs: [`${API_IMAGE}:placeholder`],
  });
  assert.notEqual(status, 0);
  assert.match(report, new RegExp(`NG \`${API_IMAGE}\`.*接続できない`));
});

test("when GITHUB_TOKEN cannot call the package API, fails if the anonymous manifest request gets no HTTP answer", () => {
  const { status, report } = runCheck({
    images: [API_IMAGE],
    responses: {
      [packageUrl(API_NAME)]: [403, "{}"],
      [tokenUrl(API_NAME)]: [200, JSON.stringify({ token: "anon" })],
    },
    dockerOkRefs: [`${API_IMAGE}:placeholder`],
  });
  assert.notEqual(status, 0);
  assert.match(report, new RegExp(`NG \`${API_IMAGE}\`.*接続できない`));
});

// The fallback passes only on an explicit GHCR denial. Anything that leaves
// the anonymous access undetermined must stop the push.
const FALLBACK_BASE = {
  [packageUrl(API_NAME)]: [403, "{}"],
};
const runFallback = (responses) =>
  runCheck({
    images: [API_IMAGE],
    responses: { ...FALLBACK_BASE, ...responses },
    dockerOkRefs: [`${API_IMAGE}:placeholder`],
  });

test("when GITHUB_TOKEN cannot call the package API, passes if GHCR denies an anonymous token with 403 DENIED", () => {
  const { status, report, curlCalls } = runFallback({
    [tokenUrl(API_NAME)]: [403, JSON.stringify({ errors: [{ code: "DENIED" }] })],
  });
  assert.equal(status, 0);
  assert.match(report, new RegExp(`OK \`${API_IMAGE}\`.*HTTP 403`));
  assert.ok(!curlCalls.some((call) => call.url === manifestUrl(API_NAME)));
});

// A 401 (or an UNAUTHORIZED code) only says the client failed to
// authenticate, which cannot be told apart from a bad anonymous token. Only a
// 403 DENIED proves that access to this package was refused.
test("when GITHUB_TOKEN cannot call the package API, fails on a 401 or an UNAUTHORIZED code from the anonymous token request", () => {
  for (const [tokenStatus, code] of [
    [401, "UNAUTHORIZED"],
    [401, "DENIED"],
    [403, "UNAUTHORIZED"],
  ]) {
    const { status, report } = runFallback({
      [tokenUrl(API_NAME)]: [tokenStatus, JSON.stringify({ errors: [{ code }] })],
    });
    assert.notEqual(status, 0, `token HTTP ${tokenStatus} ${code}`);
    assert.match(report, new RegExp(`NG \`${API_IMAGE}\`.*HTTP ${tokenStatus}`));
  }
});

test("when GITHUB_TOKEN cannot call the package API, fails on a 401 or an UNAUTHORIZED code from the anonymous manifest request", () => {
  for (const [manifestStatus, code] of [
    [401, "UNAUTHORIZED"],
    [401, "DENIED"],
    [403, "UNAUTHORIZED"],
    [403, "DENIED,UNAUTHORIZED"],
  ]) {
    const { status, report } = runFallback({
      [tokenUrl(API_NAME)]: [200, JSON.stringify({ token: "anon" })],
      [manifestUrl(API_NAME)]: [
        manifestStatus,
        JSON.stringify({ errors: code.split(",").map((c) => ({ code: c })) }),
      ],
    });
    assert.notEqual(status, 0, `manifest HTTP ${manifestStatus} ${code}`);
    assert.match(report, new RegExp(`NG \`${API_IMAGE}\`.*HTTP ${manifestStatus}`));
    assert.match(report, manifestStatus === 401 ? /認証の失敗/ : /UNAUTHORIZED.*認証の失敗/);
  }
});

test("when GITHUB_TOKEN cannot call the package API, fails on a rate limit or server error from the anonymous manifest request", () => {
  for (const manifestStatus of [404, 429, 500, 503]) {
    const { status, report } = runFallback({
      [tokenUrl(API_NAME)]: [200, JSON.stringify({ token: "anon" })],
      [manifestUrl(API_NAME)]: [manifestStatus, "{}"],
    });
    assert.notEqual(status, 0, `manifest HTTP ${manifestStatus}`);
    assert.match(report, new RegExp(`NG \`${API_IMAGE}\`.*HTTP ${manifestStatus}`));
  }
});

test("when GITHUB_TOKEN cannot call the package API, fails on a rate limit or server error from the anonymous token request", () => {
  for (const tokenStatus of [429, 500, 503]) {
    const { status, report } = runFallback({
      [tokenUrl(API_NAME)]: [tokenStatus, "{}"],
      // Without a token the registry answers 401 even for a public package.
      [manifestUrl(API_NAME)]: [401, "{}"],
    });
    assert.notEqual(status, 0, `token HTTP ${tokenStatus}`);
    assert.match(report, new RegExp(`NG \`${API_IMAGE}\`.*HTTP ${tokenStatus}`));
  }
});

test("when GITHUB_TOKEN cannot call the package API, fails if the anonymous token response is malformed", () => {
  for (const body of ["not json", JSON.stringify({}), JSON.stringify({ token: "" })]) {
    const { status, report } = runFallback({
      [tokenUrl(API_NAME)]: [200, body],
      [manifestUrl(API_NAME)]: [401, "{}"],
    });
    assert.notEqual(status, 0, body);
    assert.match(report, new RegExp(`NG \`${API_IMAGE}\`.*token`));
  }
});

test("when GITHUB_TOKEN cannot call the package API, fails without querying the manifest if the anonymous token is not a valid bearer token", () => {
  for (const token of ["   ", "\t", "abc def", "abc\ndef", "abc,def", "=abc"]) {
    const { status, report, curlCalls } = runFallback({
      [tokenUrl(API_NAME)]: [200, JSON.stringify({ token })],
      [manifestUrl(API_NAME)]: [401, JSON.stringify({ errors: [{ code: "UNAUTHORIZED" }] })],
    });
    assert.notEqual(status, 0, JSON.stringify(token));
    assert.match(report, new RegExp(`NG \`${API_IMAGE}\`.*token`));
    assert.ok(!curlCalls.some((call) => call.url === manifestUrl(API_NAME)));
  }
});

test("when GITHUB_TOKEN cannot call the package API, fails if the registry rejects the anonymous token as invalid", () => {
  for (const challenge of [
    'Bearer realm="https://ghcr.io/token",service="ghcr.io",error="invalid_token"',
    'Bearer error="invalid_token", error_description="The access token expired"',
    'Bearer realm="https://ghcr.io/token",error="invalid_request"',
  ]) {
    const { status, report } = runFallback({
      [tokenUrl(API_NAME)]: [200, JSON.stringify({ token: "anon" })],
      [manifestUrl(API_NAME)]: [
        401,
        JSON.stringify({ errors: [{ code: "UNAUTHORIZED" }] }),
        `www-authenticate: ${challenge}\r\n`,
      ],
    });
    assert.notEqual(status, 0, challenge);
    assert.match(report, new RegExp(`NG \`${API_IMAGE}\`.*(invalid_token|invalid_request)`));
  }
});

test("when GITHUB_TOKEN cannot call the package API, fails if a 403 does not say why access was refused", () => {
  for (const [manifestStatus, body] of [
    [403, "{}"],
    [403, "not json"],
    [403, JSON.stringify({ errors: [] })],
    [403, JSON.stringify({ errors: [{ code: "TOOMANYREQUESTS" }] })],
    [403, JSON.stringify({ errors: [{ code: "DENIED" }, { code: "MANIFEST_UNKNOWN" }] })],
  ]) {
    const { status, report } = runFallback({
      [tokenUrl(API_NAME)]: [200, JSON.stringify({ token: "anon" })],
      [manifestUrl(API_NAME)]: [manifestStatus, body],
    });
    assert.notEqual(status, 0, `${manifestStatus} ${body}`);
    assert.match(report, new RegExp(`NG \`${API_IMAGE}\`.*拒否理由`));
  }
});

test("when GITHUB_TOKEN cannot call the package API, fails if the anonymous token refusal does not say why", () => {
  const { status, report } = runFallback({ [tokenUrl(API_NAME)]: [403, "{}"] });
  assert.notEqual(status, 0);
  assert.match(report, new RegExp(`NG \`${API_IMAGE}\`.*拒否理由`));
});

test("when GITHUB_TOKEN cannot call the package API, passes on a 403 DENIED for a well-formed anonymous token", () => {
  const { status, report } = runFallback({
    [tokenUrl(API_NAME)]: [200, JSON.stringify({ token: "djE6a29tZWkw-._~+/==" })],
    [manifestUrl(API_NAME)]: [
      403,
      JSON.stringify({
        errors: [{ code: "DENIED", message: "requested access to the resource is denied" }],
      }),
      'www-authenticate: Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:x:pull"\r\n',
    ],
  });
  assert.equal(status, 0);
  assert.match(report, new RegExp(`OK \`${API_IMAGE}\`.*HTTP 403`));
});

test("rejects an image name that is not ghcr.io/<owner>/<name>", () => {
  const { status, report, curlCalls } = runCheck({ images: ["docker.io/library/nginx"] });
  assert.notEqual(status, 0);
  assert.match(report, /NG `docker\.io\/library\/nginx`/);
  assert.equal(curlCalls.length, 0);
});
