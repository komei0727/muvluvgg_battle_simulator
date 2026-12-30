/**
 * 表示だけの整形。サーバーはR-NUM-01に従い丸めない値を返すため、桁あふれを
 * 避けてここで丸める（丸めた値を計算へ戻さない）。
 */
export function formatStatNumber(value: number): string {
  return value.toLocaleString("ja-JP", { maximumFractionDigits: 1 });
}
