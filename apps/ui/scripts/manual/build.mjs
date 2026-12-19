// public/manual/（UIが /manual/ で配信するマニュアル）から配布物を作る。
//   manual-dist/戦闘シミュレーター利用マニュアル.html … 画像を埋め込んだ1ファイル版
//   manual-dist/戦闘シミュレーター利用マニュアル.pdf  … 上のHTMLを印刷用CSSで組んだPDF（A4）
// PDFはUIのimageへ入れない（改訂のたびに大きなバイナリをコミットしないため）。
//
//   mise run manual:build
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const uiRoot = path.resolve(here, "../..");
const manualDir = path.join(uiRoot, "public/manual");
const require = createRequire(path.join(uiRoot, "package.json"));
const { chromium } = require("@playwright/test");

const NAME = "戦闘シミュレーター利用マニュアル";
const distDir = path.join(uiRoot, "manual-dist");
const htmlOut = path.join(distDir, `${NAME}.html`);
const pdfOut = path.join(distDir, `${NAME}.pdf`);

async function inlineImages(html) {
  const pattern = /src="(images\/[^"]+\.png)"/g;
  const sources = [...new Set([...html.matchAll(pattern)].map((m) => m[1]))];
  let out = html;
  for (const src of sources) {
    const data = await readFile(path.join(manualDir, src));
    out = out.replaceAll(`src="${src}"`, `src="data:image/png;base64,${data.toString("base64")}"`);
  }
  // 遅延読込のままだと、印刷時に画面外の画像が読み込まれずPDFから抜けることがある。
  out = out.replaceAll(' loading="lazy"', "");
  return { html: out, count: sources.length };
}

async function main() {
  await mkdir(distDir, { recursive: true });
  const source = await readFile(path.join(manualDir, "index.html"), "utf8");
  const { html, count } = await inlineImages(source);
  await writeFile(htmlOut, html);
  console.log(`wrote ${path.relative(uiRoot, htmlOut)} (${count} images)`);

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(htmlOut).href, { waitUntil: "load" });
    await page.emulateMedia({ media: "print" });
    await page.pdf({
      path: pdfOut,
      format: "A4",
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate:
        '<div style="width:100%;font-size:8px;color:#8a94a6;text-align:center;font-family:sans-serif;">戦闘シミュレーター 利用マニュアル — <span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    });
    console.log(`wrote ${path.relative(uiRoot, pdfOut)}`);
  } finally {
    await browser.close();
  }
}

await main();
