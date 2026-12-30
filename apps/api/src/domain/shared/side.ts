/** `05_ドメインモデル.md` の値オブジェクト表: 味方または敵の一方を表す。 */
export type Side = "ALLY" | "ENEMY";

export function opponentOf(side: Side): Side {
  return side === "ALLY" ? "ENEMY" : "ALLY";
}

/** `actorSide`から見た相対陣営。 */
export function relativeSideOf(side: Side, actorSide: Side): "ALLY" | "ENEMY" {
  return side === actorSide ? "ALLY" : "ENEMY";
}
