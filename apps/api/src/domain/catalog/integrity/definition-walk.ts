export type DefinitionNode = Readonly<Record<string, unknown>>;

/**
 * 定義オブジェクトを先行順にたどり、各ノードを定義内の位置とともに`visit`へ渡す。
 * `visit`が`false`を返したノードの内側へは降りない。
 *
 * ID・対象参照の検査は「どのフィールドに置かれていても」適用する規則なので、フィールドを
 * 列挙せず汎用に走査し、参照を持つ項目が増えても検査から漏れないようにする。
 */
export function walkDefinition(
  value: unknown,
  path: string,
  visit: (node: DefinitionNode, path: string) => boolean | void,
): void {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => walkDefinition(entry, `${path}[${index}]`, visit));
    return;
  }
  if (typeof value !== "object" || value === null) {
    return;
  }
  const node = value as DefinitionNode;
  if (visit(node, path) === false) {
    return;
  }
  for (const [key, entry] of Object.entries(node)) {
    walkDefinition(entry, path === "" ? key : `${path}.${key}`, visit);
  }
}
