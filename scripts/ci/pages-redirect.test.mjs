import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const page = read("deploy/github-pages/index.html");
const workflow = read(".github/workflows/pages-redirect.yml");

// The public URL is decided by the Worker's Custom Domain.
const [, host] = read("apps/edge/wrangler.jsonc").match(/"pattern": "([^"]+)"/) ?? [];
const publicUrl = `https://${host}/`;

test("the GitHub Pages page sends visitors to the public URL, and links to it when the refresh is blocked", () => {
  assert.ok(host);
  const [, refreshUrl] = page.match(/http-equiv="refresh" content="\d+; url=([^"]+)"/) ?? [];
  assert.equal(refreshUrl, publicUrl);
  assert.ok(page.includes(`<a href="${publicUrl}"`));
});

// Bookmarks may point below the site root, where GitHub Pages serves 404.html.
test("every path of the GitHub Pages site shows the same page", () => {
  assert.match(workflow, /cp deploy\/github-pages\/index\.html _site\/404\.html/);
});
