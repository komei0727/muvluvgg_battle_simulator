/**
 * R-ATR-03: ユニットの属性の表示。サブ属性を持つユニットだけ「メイン（サブ）」の形で併記する。
 * 属性は公開APIの列挙値のまま出す。
 */
export function attributeLabel({
  attribute,
  subAttribute,
}: {
  readonly attribute: string;
  readonly subAttribute?: string;
}): string {
  return subAttribute === undefined ? attribute : `${attribute}（${subAttribute}）`;
}
