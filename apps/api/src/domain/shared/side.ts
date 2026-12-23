/** `05_ドメインモデル.md` の値オブジェクト表: 味方または敵の一方を表す。 */
export type Side = "ALLY" | "ENEMY";

export function opponentOf(side: Side): Side {
  return side === "ALLY" ? "ENEMY" : "ALLY";
}
