// Quality statistics from the course: DPMO, sigma level, control chart, Cpk, Pareto, gap.

/** Standard normal distribution function (Chebyshev fit of erfc, error below 1.2e-7). */
export function normalCdf(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.5 * x);
  const coefficients = [0.17087277, -0.82215223, 1.48851587, -1.13520398, 0.27886807, -0.18628806, 0.09678418, 0.37409196, 1.00002368];
  const poly = coefficients.reduce((sum, c) => sum * t + c, 0);
  const tail = 0.5 * t * Math.exp(-x * x - 1.26551223 + t * poly);
  return z >= 0 ? 1 - tail : tail;
}

/** Inverse of normalCdf (Acklam's rational approximation). 0 and 1 give -Infinity and Infinity. */
export function normalInv(p: number): number {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const horner = (coefficients: number[], x: number): number => coefficients.reduce((sum, k) => sum * x + k, 0);
  // The two tails and the middle use different fits.
  if (p < 0.02425 || p > 0.97575) {
    const q = Math.sqrt(-2 * Math.log(Math.min(p, 1 - p)));
    const x = horner(c, q) / (horner(d, q) * q + 1);
    return p < 0.5 ? x : -x;
  }
  const q = p - 0.5;
  const r = q * q;
  return (horner(a, r) * q) / (horner(b, r) * r + 1);
}

/** Defects per million opportunities. No opportunities means no defects. */
export function dpmo(defects: number, units: number, opportunities: number): number {
  const total = units * opportunities;
  return total > 0 ? (defects / total) * 1e6 : 0;
}

/** Sigma level with the usual 1.5 shift, limited to 0..6 so a perfect or hopeless process stays finite. */
export function sigmaLevel(dpmoValue: number): number {
  return Math.min(6, Math.max(0, normalInv(1 - dpmoValue / 1e6) + 1.5));
}

const mean = (values: number[]): number => values.reduce((a, b) => a + b, 0) / (values.length || 1);

/** Individuals chart: sigma is the mean moving range divided by d2 = 1.128. */
export function controlLimits(values: number[]): { centre: number; ucl: number; lcl: number; sd: number } {
  const centre = mean(values);
  const sd = mean(values.slice(1).map((v, i) => Math.abs(v - values[i]))) / 1.128;
  return { centre, sd, ucl: centre + 3 * sd, lcl: centre - 3 * sd };
}

/** Capability against an upper limit only (waiting times). 0 when there is no spread to measure. */
export function cpkUpper(meanValue: number, sd: number, usl: number): number {
  return sd > 0 ? (usl - meanValue) / (3 * sd) : 0;
}

/** Causes from most to least frequent; cumulative is the running share, 0..1. */
export function pareto(counts: Record<string, number>): { cause: string; count: number; cumulative: number }[] {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  let running = 0;
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([cause, count]) => {
      running += count;
      return { cause, count, cumulative: total > 0 ? running / total : 0 };
    });
}

/** Percent difference from the target: positive is above it, negative below. */
export function gapPct(current: number, target: number): number {
  if (target === 0) return current === 0 ? 0 : 100 * Math.sign(current);
  return ((current - target) / Math.abs(target)) * 100;
}

/** Linear interpolation between the two nearest values of an ascending list; 0 for an empty list. */
export function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const at = (sorted.length - 1) * p;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}
