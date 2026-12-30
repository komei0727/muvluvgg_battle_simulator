import { describe, expect, it } from "vitest";
import {
  exactProductOfOnePlus,
  exactRatioOfDecimal,
  exactRatioToDecimalText,
  exactRatioToNumber,
  timesRatioExactly,
  sumDecimalValues,
  sumDecimalValuesAtLeastZero,
} from "./decimal-sum.js";

describe("sumDecimalValuesAtLeastZero (R-NUM-02)", () => {
  it("UT-R-NUM-02-014: sums the shortest round-trip decimals exactly and converts once", () => {
    // binary64 の 0.848 + 0.075 は 0.92299…
    expect(sumDecimalValuesAtLeastZero([0.848, 0.075])).toBe(0.923);
    // binary64 の逐次和は 0.22499999999999998。
    expect(sumDecimalValuesAtLeastZero([0.075, 0.075, 0.075])).toBe(0.225);
  });

  it("UT-R-NUM-02-015: treats an evaluated value by its shortest decimal, independently of the order", () => {
    // 1/3 は "0.3333333333333333" として足す。
    expect(sumDecimalValuesAtLeastZero([0.4, 1 / 3])).toBe(0.7333333333333333);
    const orders = [
      [0.312, 0.075, 0.075, 1 / 3],
      [0.312, 1 / 3, 0.075, 0.075],
      [0.312, 0.075, 1 / 3, 0.075],
    ];
    for (const order of orders) {
      expect(sumDecimalValuesAtLeastZero(order)).toBe(0.7953333333333333);
    }
  });

  it("UT-R-NUM-02-016 (boundary): reads exponent notation and clamps a negative total at 0", () => {
    expect(sumDecimalValuesAtLeastZero([0.5, 1e-7])).toBe(0.5000001);
    expect(sumDecimalValuesAtLeastZero([1.5e21, 0.5])).toBe(1.5e21);
    expect(sumDecimalValuesAtLeastZero([1, -1.5])).toBe(0);
    expect(sumDecimalValuesAtLeastZero([0.1, -0.1])).toBe(0);
    // 下限を設けない合計は負の値を保つ。
    expect(sumDecimalValues([-0.075, -0.075, -0.075])).toBe(-0.225);
    expect(sumDecimalValues([])).toBe(0);
  });
});

describe("exactProductOfOnePlus / timesRatioExactly (R-DMG-09)", () => {
  it("UT-R-DMG-09-014: multiplies 1 + value exactly in decimal, independently of the order", () => {
    // binary64の逐次積では 0.9×0.9×0.7 = 0.567 だが 0.7×0.9×0.9 = 0.5670000000000001 になる。
    const forward = exactProductOfOnePlus([-0.1, -0.1, -0.3]);
    const reversed = exactProductOfOnePlus([-0.3, -0.1, -0.1]);
    expect(exactRatioToNumber(forward)).toBe(0.567);
    expect(exactRatioToNumber(reversed)).toBe(0.567);
    expect(exactRatioToNumber(exactProductOfOnePlus([]))).toBe(1);
    expect(exactRatioToNumber(exactProductOfOnePlus([-1, -0.5]))).toBe(0);
  });

  it("UT-R-DMG-09-015: multiplies a non-negative value by the ratio in decimal and floors only once (10000 × 0.567 = 5670, not 5669)", () => {
    const ratio = exactProductOfOnePlus([-0.1, -0.1, -0.3]);
    // binary64では 10000 × 0.567 = 5669.999999999999 になり、切り捨てで5669になる。
    expect(timesRatioExactly(10000, ratio)).toEqual({ value: 5670, floored: 5670 });
    // 値自身の小数部も最短10進表記のまま掛ける（1001 × 0.8 = 800.8）。
    expect(timesRatioExactly(1001, exactProductOfOnePlus([-0.2]))).toEqual({
      value: 800.8,
      floored: 800,
    });
    expect(timesRatioExactly(400.5, exactProductOfOnePlus([-0.5]))).toEqual({
      value: 200.25,
      floored: 200,
    });
  });

  it("UT-R-DMG-09-020 (boundary): multiplies a negative value too and floors it downwards, like Math.floor", () => {
    const half = exactProductOfOnePlus([-0.5]);
    expect(timesRatioExactly(-1001, half)).toEqual({ value: -500.5, floored: -501 });
    expect(timesRatioExactly(-1000, half)).toEqual({ value: -500, floored: -500 });
    expect(timesRatioExactly(-0.3, half).floored).toBe(-1);
  });

  it("UT-R-DMG-09-018: writes the exact ratio as a decimal text without losing digits, and reads it back to the same ratio", () => {
    const ratio = exactProductOfOnePlus([-0.2, -1e-17]);
    // `number`では0.8に丸められる。
    expect(exactRatioToNumber(ratio)).toBe(0.8);
    expect(exactRatioToDecimalText(ratio)).toBe("0.799999999999999992");
    expect(timesRatioExactly(10000, exactRatioOfDecimal("0.799999999999999992")).floored).toBe(
      7999,
    );
    expect(exactRatioToDecimalText(exactProductOfOnePlus([]))).toBe("1");
    expect(exactRatioToDecimalText(exactProductOfOnePlus([-0.5, -0.5]))).toBe("0.25");
    expect(exactRatioToDecimalText(exactProductOfOnePlus([-1]))).toBe("0");
  });
});
