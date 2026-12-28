const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** buildごとに名前が変わるファイルの一覧。HTML全体は、配信の途中でscriptが足されることがある。 */
function bundlesOf(html) {
  return [...new Set(html.match(/\/assets\/[^"']+\.(?:js|css)/g) ?? [])].sort().join("\n");
}

/**
 * `expectedHtml`のbuildが、続けて`inARow`回返るまで待つ。
 *
 * デプロイが行き渡るまでは、404や1つ前のbuildが混ざって返る。1回の成功で確認を始めると、
 * 途中で404を受け取るか、1つ前のbuildを確かめて合格してしまう。
 *
 * @param {object} options
 * @param {string} options.expectedHtml デプロイした`index.html`
 * @param {() => Promise<{ status: number, html: string }>} options.load 今返っているページを読む。
 *   期限は呼び出しの合間に確かめるため、応答が止まっても必ず終わること
 */
export async function waitForBuild({
  expectedHtml,
  load,
  inARow = 5,
  intervalMs = 3_000,
  // 独自ドメインの初回は、証明書の発行に数分かかることがある。
  timeoutMs = 10 * 60_000,
  now = Date.now,
  sleep = realSleep,
}) {
  const expected = bundlesOf(expectedHtml);
  if (expected === "") throw new Error("the expected page references no bundles");

  const deadline = now() + timeoutMs;
  let matches = 0;
  let lastSeen = "nothing";
  while (now() < deadline) {
    // 最初の要求の前にも待つ。DNSレコードができる前に引くと、「名前がない」という答えが
    // resolverに残り、できた後もしばらくつながらない。
    await sleep(intervalMs);
    try {
      const { status, html } = await load();
      if (status !== 200) lastSeen = `HTTP ${status}`;
      else if (bundlesOf(html) !== expected) lastSeen = "a previous build";
      else {
        matches += 1;
        if (matches >= inARow) return;
        continue;
      }
    } catch (error) {
      lastSeen = error.message;
    }
    matches = 0;
  }
  throw new Error(`the deployed build did not settle; last problem: ${lastSeen}`);
}
