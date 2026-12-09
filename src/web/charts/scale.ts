export type Domain = [min: number, max: number];

export interface Scale {
  (value: number): number;
  invert: (pixel: number) => number;
}

export function linearScale([d0, d1]: Domain, [r0, r1]: Domain): Scale {
  const factor = (r1 - r0) / (d1 - d0 || 1);
  const scale = (value: number) => r0 + (value - d0) * factor;
  return Object.assign(scale, { invert: (pixel: number) => d0 + (pixel - r0) / (factor || 1) });
}

/** Round steps of 1, 2 or 5 times a power of ten. */
export function valueTicks([min, max]: Domain, count: number): number[] {
  if (!(max > min)) return [min];
  const rough = (max - min) / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= rough)!;
  const ticks: number[] = [];
  for (let i = Math.ceil(min / step - 1e-9); i * step <= max + step * 1e-9; i++) {
    ticks.push(Number((i * step).toPrecision(12)));
  }
  return ticks;
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const TIME_STEPS = [
  ...[0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30].map((n) => n * SECOND),
  ...[1, 2, 5, 10, 15, 30].map((n) => n * MINUTE),
  ...[1, 2, 3, 6, 12].map((n) => n * HOUR),
  ...[1, 2, 7].map((n) => n * DAY),
];

export interface TimeTicks {
  ticks: number[];
  step: number;
}

/** Ticks fall on round local times, e.g. midnight where the trader lives. */
export function timeTicks([from, to]: Domain, count: number): TimeTicks {
  const rough = (to - from) / Math.max(1, count);
  const step = TIME_STEPS.find((s) => s >= rough) ?? TIME_STEPS.at(-1)!;
  const offset = new Date(from).getTimezoneOffset() * MINUTE;
  const ticks: number[] = [];
  for (let t = Math.ceil((from - offset) / step) * step + offset; t <= to; t += step) ticks.push(t);
  return { ticks, step };
}

/** Index of the last point at or before `time`, or -1. */
export function indexAt(points: readonly (readonly [number, number])[], time: number): number {
  let low = 0;
  let high = points.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (points[middle]![0] <= time) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}
