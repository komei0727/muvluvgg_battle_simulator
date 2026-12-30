/**
 * R-NUM-02 / R-DMG-08 #10: スキル威力の加算項を10進で合計する。
 *
 * 各値は`String(value)`の最短往復10進表記（指数表記を含む）を入力とし、桁をそろえた
 * 整数（`BigInt`）として全件を合計する。合計は0以上に制限してから一度だけ`number`へ変換する。
 * binary64で逐次加算すると、和が10進の和からずれ（`0.848 + 0.075`は`0.92299…`）、
 * 加算の順序でも結果が変わるためである。
 */
interface ExactDecimal {
  /** 値は`coefficient / 10^scale`。 */
  readonly coefficient: bigint;
  readonly scale: number;
}

const DECIMAL_PATTERN = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/;

function parseShortestDecimal(value: number): ExactDecimal {
  return parseDecimalText(String(value));
}

function parseDecimalText(text: string): ExactDecimal {
  const match = DECIMAL_PATTERN.exec(text);
  if (match === null) {
    throw new RangeError(`not a finite decimal: ${text}`);
  }
  const [, sign = "", integerPart = "0", fractionPart = "", exponentPart = "0"] = match;
  const digits = BigInt(`${sign}${integerPart}${fractionPart}`);
  const scale = fractionPart.length - Number(exponentPart);
  return scale >= 0
    ? { coefficient: digits, scale }
    : { coefficient: digits * 10n ** BigInt(-scale), scale: 0 };
}

function decimalText({ coefficient, scale }: ExactDecimal): string {
  const negative = coefficient < 0n;
  const digits = (negative ? -coefficient : coefficient).toString().padStart(scale + 1, "0");
  const integerPart = digits.slice(0, digits.length - scale);
  const fractionPart = digits.slice(digits.length - scale);
  return `${negative ? "-" : ""}${integerPart}${fractionPart.length > 0 ? `.${fractionPart}` : ""}`;
}

function exactSum(values: readonly number[]): ExactDecimal {
  const decimals = values.map(parseShortestDecimal);
  const scale = Math.max(0, ...decimals.map((decimal) => decimal.scale));
  const coefficient = decimals.reduce(
    (sum, decimal) => sum + decimal.coefficient * 10n ** BigInt(scale - decimal.scale),
    0n,
  );
  return { coefficient, scale };
}

/** 全件を10進で合計し、一度だけ`number`へ変換する（内訳表示用の加算値の合計に使う）。 */
export function sumDecimalValues(values: readonly number[]): number {
  return Number(decimalText(exactSum(values)));
}

/** 全件を10進で合計し、0以上に制限してから一度だけ`number`へ変換する。 */
export function sumDecimalValuesAtLeastZero(values: readonly number[]): number {
  const sum = exactSum(values);
  return sum.coefficient <= 0n ? 0 : Number(decimalText(sum));
}

/**
 * R-SHD-04: 10進の割合を加算した倍率`max(0, 1 + Σ値)`を、整数との積・商を正確に
 * 求められる形で表す。値は`numerator / denominator`（ともに0以上、`denominator > 0`）。
 */
export interface ExactRatio {
  readonly numerator: bigint;
  readonly denominator: bigint;
}

/** 全件を10進で合計した`max(0, 1 + Σ値)`。 */
export function exactOnePlusSumAtLeastZero(values: readonly number[]): ExactRatio {
  const sum = exactSum([1, ...values]);
  return {
    numerator: sum.coefficient <= 0n ? 0n : sum.coefficient,
    denominator: 10n ** BigInt(sum.scale),
  };
}

/** `ratio`を表示用の`number`へ一度だけ変換する。 */
export function exactRatioToNumber(ratio: ExactRatio): number {
  return Number(
    decimalText({
      coefficient: ratio.numerator,
      scale: ratio.denominator.toString().length - 1,
    }),
  );
}

/** 0以上の整数`value`と`ratio`の積を切り捨てる。 */
export function floorTimesRatio(value: number, ratio: ExactRatio): bigint {
  return (BigInt(value) * ratio.numerator) / ratio.denominator;
}

/** 0以上の整数`value`と`ratio`の積が`limit`以下か。 */
export function timesRatioIsAtMost(value: number, ratio: ExactRatio, limit: number): boolean {
  return BigInt(value) * ratio.numerator <= BigInt(limit) * ratio.denominator;
}

/** 0以上の整数`value`を正の`ratio`で割って切り捨てる。 */
export function floorDivideByRatio(value: number, ratio: ExactRatio): bigint {
  return (BigInt(value) * ratio.denominator) / ratio.numerator;
}

/**
 * R-DMG-09: 10進の割合ごとの`1 + 値`の積を正確に求める。binary64で逐次掛けると積が付与順で
 * 変わり（`0.9×0.9×0.7`は`0.567`、`0.7×0.9×0.9`は`0.5670000000000001`）、最終の切り捨てが
 * 1ずれるためである。各`1 + 値`は0以上であること（ガードは`[-1, 0)`に限られる）。
 */
export function exactProductOfOnePlus(values: readonly number[]): ExactRatio {
  return values.reduce<ExactRatio>(
    (product, value) => {
      const factor = exactSum([1, value]);
      if (factor.coefficient < 0n) {
        throw new RangeError(`1 + value must not be negative: ${String(value)}`);
      }
      return {
        numerator: product.numerator * factor.coefficient,
        denominator: product.denominator * 10n ** BigInt(factor.scale),
      };
    },
    { numerator: 1n, denominator: 1n },
  );
}

/** 0以上の`value`を最短10進表記のまま比として読む（記録済みの倍率から再計算するため）。 */
export function exactRatioOfDecimal(value: number | string): ExactRatio {
  const decimal = typeof value === "number" ? parseShortestDecimal(value) : parseDecimalText(value);
  if (decimal.coefficient < 0n) {
    throw new RangeError(`value must not be negative: ${String(value)}`);
  }
  return { numerator: decimal.coefficient, denominator: 10n ** BigInt(decimal.scale) };
}

/**
 * 分母が10の冪の`ratio`を、桁を落とさない10進の文字列にする（R-DMG-09: `number`へ丸めると
 * 計算に使った倍率から最終ダメージを再現できない境界があるため、記録には文字列も載せる）。
 * 末尾の0は落とす。`exactRatioOfDecimal`で同じ比に戻る。
 */
export function exactRatioToDecimalText(ratio: ExactRatio): string {
  const scale = ratio.denominator.toString().length - 1;
  if (10n ** BigInt(scale) !== ratio.denominator) {
    throw new RangeError(`denominator must be a power of 10: ${ratio.denominator.toString()}`);
  }
  const text = decimalText({ coefficient: ratio.numerator, scale });
  return text.includes(".") ? text.replace(/\.?0+$/, "") : text;
}

/**
 * `value`（最短10進表記のまま読む）と`ratio`の積を10進で求め、表示用の`number`と、
 * `Math.floor`と同じ向きに切り捨てた整数を返す。`value`は負にもなる（特殊減衰した追加ダメージ、
 * R-DMG-10）。`ratio`の分母は10の冪であること（`exactProductOfOnePlus`・
 * `exactOnePlusSumAtLeastZero`の結果）。
 */
export function timesRatioExactly(
  value: number,
  ratio: ExactRatio,
): { readonly value: number; readonly floored: number } {
  const decimal = parseShortestDecimal(value);
  const product: ExactDecimal = {
    coefficient: decimal.coefficient * ratio.numerator,
    scale: decimal.scale + (ratio.denominator.toString().length - 1),
  };
  const unit = 10n ** BigInt(product.scale);
  // `BigInt`の除算は0の方向へ丸めるため、負の端数は1つ下げる。
  const towardZero = product.coefficient / unit;
  const hasNegativeFraction = product.coefficient < 0n && product.coefficient % unit !== 0n;
  return {
    value: Number(decimalText(product)),
    floored: Number(hasNegativeFraction ? towardZero - 1n : towardZero),
  };
}

/** `ratio`がちょうど1か。表示用の`number`へ丸める前の値で判定する。 */
export function exactRatioIsOne(ratio: ExactRatio): boolean {
  return ratio.numerator === ratio.denominator;
}
