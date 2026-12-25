/** R-CEX-04 #1: 1編成が戦うターン数の上限。固定で、リクエストにも入力にも現れない。 */
export const COMBINED_EXERCISE_FORMATION_TURN_LIMIT = 5;

/** R-CEX-01 #1: 味方の編成数の上限。`formationNumber`は1からこの値まで。 */
export const COMBINED_EXERCISE_MAX_FORMATIONS = 3;

/**
 * 通算ターンの上限（1編成5ターン×最大3編成）。ACL（`shared/api/response-validator.ts`）が
 * 成功レスポンスの`completedTurn`をこの定数で検証するため、`entities`に置く。
 */
export const COMBINED_EXERCISE_TURN_LIMIT =
  COMBINED_EXERCISE_FORMATION_TURN_LIMIT * COMBINED_EXERCISE_MAX_FORMATIONS;
