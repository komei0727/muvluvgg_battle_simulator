// 利用マニュアルは public/manual/ の静的ページとして配信物に同梱される
// （01_UI要求・画面設計.md §4.1）。ディレクトリのURL（/manual/）ではなく
// index.htmlを直接指す: 末尾スラッシュ無しで開かれると相対パスの画像が
// 外れ、スラッシュを補うかどうかは配信側によって違うため。
export const MANUAL_URL = "/manual/index.html";
