// M/M/c queue: Poisson arrivals (lambda), exponential service (mu per server), c servers.

export function mmc(lambda: number, mu: number, c: number): { rho: number; p0: number; lq: number; wq: number; w: number } {
  const a = lambda / mu; // offered load
  const rho = a / c; // share of time each server is busy
  // Arrivals outpace service: the queue grows without limit.
  if (rho >= 1) return { rho, p0: 0, lq: Infinity, wq: Infinity, w: Infinity };
  let term = 1; // a^n / n!
  let sum = 0;
  for (let n = 0; n < c; n++) {
    sum += term;
    term *= a / (n + 1);
  }
  const p0 = 1 / (sum + term / (1 - rho)); // term is now a^c / c!
  const lq = (p0 * term * rho) / (1 - rho) ** 2;
  const wq = lambda > 0 ? lq / lambda : 0;
  return { rho, p0, lq, wq, w: wq + 1 / mu };
}
