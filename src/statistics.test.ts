import { describe, expect, it } from "vitest";
import { caidi, coefficientOfVariation, exceptionalEventGap, gini, pearson, quantile, summarize, theil } from "./statistics";

describe("statistical helpers", () => {
  it("calculates quantiles with linear interpolation", () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
  });
  it("returns zero inequality for an equal distribution", () => {
    expect(gini([5, 5, 5, 5])).toBe(0);
    expect(theil([5, 5, 5, 5])).toBe(0);
  });
  it("calculates Pearson correlation on a known linear series", () => {
    expect(pearson([1, 2, 3], [2, 4, 6])).toBeCloseTo(1);
  });
  it("summarises finite observations only", () => {
    expect(summarize([1, 2, Number.NaN]).n).toBe(2);
  });
  it("calculates the coefficient of variation", () => {
    expect(coefficientOfVariation([2, 4])).toBeCloseTo(1 / 3);
  });
  it("derives CAIDI only when SAIDI and a positive SAIFI are both available", () => {
    expect(caidi(120, 4)).toBe(30);
    expect(caidi(120, 0)).toBeNull();
    expect(caidi(null, 4)).toBeNull();
  });
  it("derives the exceptional-event difference without filling missing values", () => {
    expect(exceptionalEventGap(140, 100)).toBe(40);
    expect(exceptionalEventGap(null, 100)).toBeNull();
  });
});
