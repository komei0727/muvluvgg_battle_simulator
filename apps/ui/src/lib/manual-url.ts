// 利用マニュアルは public/manual/ の静的ページとして配信物に同梱される
// （01_UI要求・画面設計.md §4.1）。ディレクトリのURL（/manual/）ではなく
// index.htmlを直接指す: 末尾スラッシュ無しで開かれると相対パスの画像が外れ、
// nginxの補完リダイレクトは配信の内側のportを返し得るため。
export function resolveManualUrl(baseUrl: string): string {
  const base = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  return `${base}manual/index.html`;
}
