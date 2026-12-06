export interface Summary {
  n: number;
  mean: number | null;
  median: number | null;
  sd: number | null;
  mad: number | null;
  skewness: number | null;
  kurtosis: number | null;
}

export function caidi(saidi: number | null, saifi: number | null): number | null {
  if (saidi === null || saifi === null || !Number.isFinite(saidi) || !Number.isFinite(saifi) || saifi <= 0) return null;
  return saidi / saifi;
}

export function exceptionalEventGap(withExceptional: number | null, withoutExceptional: number | null): number | null {
  if (withExceptional === null || withoutExceptional === null ||
      !Number.isFinite(withExceptional) || !Number.isFinite(withoutExceptional)) return null;
  return withExceptional - withoutExceptional;
}

export function quantile(values: number[], p: number): number | null {
  if (values.length === 0 || p < 0 || p > 1) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = (sorted.length - 1) * p;
  const lower = Math.floor(index);
  const fraction = index - lower;
  return sorted[lower] + (sorted[Math.min(lower + 1, sorted.length - 1)] - sorted[lower]) * fraction;
}

export function summarize(values: number[]): Summary {
  const xs = values.filter(Number.isFinite);
  if (!xs.length) return { n: 0, mean: null, median: null, sd: null, mad: null, skewness: null, kurtosis: null };
  const mean = xs.reduce((sum, x) => sum + x, 0) / xs.length;
  const variance = xs.reduce((sum, x) => sum + (x - mean) ** 2, 0) / xs.length;
  const sd = Math.sqrt(variance);
  const median = quantile(xs, 0.5)!;
  const mad = quantile(xs.map((x) => Math.abs(x - median)), 0.5)!;
  const skewness = sd === 0 ? 0 : xs.reduce((sum, x) => sum + ((x - mean) / sd) ** 3, 0) / xs.length;
  const kurtosis = sd === 0 ? 0 : xs.reduce((sum, x) => sum + ((x - mean) / sd) ** 4, 0) / xs.length - 3;
  return { n: xs.length, mean, median, sd, mad, skewness, kurtosis };
}

export function gini(values: number[]): number | null {
  const xs = values.filter(Number.isFinite);
  if (!xs.length || xs.some((x) => x < 0)) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  const total = sorted.reduce((sum, x) => sum + x, 0);
  if (total === 0) return 0;
  const weighted = sorted.reduce((sum, x, i) => sum + (i + 1) * x, 0);
  return (2 * weighted) / (sorted.length * total) - (sorted.length + 1) / sorted.length;
}

export function pearson(x: number[], y: number[]): number | null {
  if (x.length !== y.length || x.length < 2) return null;
  const mx = x.reduce((s, v) => s + v, 0) / x.length;
  const my = y.reduce((s, v) => s + v, 0) / y.length;
  const covariance = x.reduce((s, v, i) => s + (v - mx) * (y[i] - my), 0);
  const sx = Math.sqrt(x.reduce((s, v) => s + (v - mx) ** 2, 0));
  const sy = Math.sqrt(y.reduce((s, v) => s + (v - my) ** 2, 0));
  return sx === 0 || sy === 0 ? null : covariance / (sx * sy);
}

export function theil(values: number[]): number | null {
  const xs = values.filter((x) => Number.isFinite(x) && x >= 0);
  if (!xs.length) return null;
  const mean = xs.reduce((sum, x) => sum + x, 0) / xs.length;
  if (mean === 0) return 0;
  return xs.reduce((sum, x) => x === 0 ? sum : sum + (x / mean) * Math.log(x / mean), 0) / xs.length;
}

export function coefficientOfVariation(values: number[]): number | null {
  const { mean, sd } = summarize(values);
  return mean === null || sd === null || mean === 0 ? null : sd / mean;
}

export function percentileRatio(values: number[]): number | null {
  const p10 = quantile(values, 0.1);
  const p90 = quantile(values, 0.9);
  return p10 === null || p10 === 0 || p90 === null ? null : p90 / p10;
}

export function bootstrapInterval(
  values: number[],
  statistic: (sample: number[]) => number | null,
  iterations = 1000,
  seed = 49,
): [number, number] | null {
  const xs = values.filter(Number.isFinite);
  if (!xs.length || iterations < 1) return null;
  let state = seed >>> 0;
  const random = () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const samples: number[] = [];
  for (let b = 0; b < iterations; b++) {
    const sample = Array.from({ length: xs.length }, () => xs[Math.floor(random() * xs.length)]);
    const result = statistic(sample);
    if (result !== null && Number.isFinite(result)) samples.push(result);
  }
  const lower = quantile(samples, 0.025);
  const upper = quantile(samples, 0.975);
  return lower === null || upper === null ? null : [lower, upper];
}
