import { describe, expect, it } from 'vitest';
import { indexAt, linearScale, timeTicks, valueTicks } from '../../src/web/charts/scale.ts';

describe('chart scales', () => {
  it('maps values to pixels and back', () => {
    const scale = linearScale([10, 20], [100, 0]);
    expect(scale(10)).toBe(100);
    expect(scale(15)).toBe(50);
    expect(scale.invert(50)).toBe(15);
  });

  it('survives a domain without extent', () => {
    expect(linearScale([5, 5], [0, 100])(5)).toBe(0);
    expect(valueTicks([5, 5], 4)).toEqual([5]);
  });

  it('places ticks on round values', () => {
    expect(valueTicks([-1.06, 0.15], 4)).toEqual([-1, -0.5, 0]);
    expect(valueTicks([0, 100], 5)).toEqual([0, 20, 40, 60, 80, 100]);
    expect(valueTicks([0.0226, 0.0231], 5)).toContain(0.0228);
  });

  it('places time ticks on round local times', () => {
    const from = new Date(2026, 2, 5, 14, 3, 20).getTime();
    const { ticks, step } = timeTicks([from, from + 3_600_000], 6);
    expect(step).toBe(600_000);
    expect(ticks).toHaveLength(6);
    expect(ticks.every((tick) => new Date(tick).getMinutes() % 10 === 0)).toBe(true);
  });

  it('puts daily ticks on midnight', () => {
    const from = new Date(2026, 2, 5, 14).getTime();
    const { ticks } = timeTicks([from, from + 5 * 86_400_000], 5);
    expect(ticks.every((tick) => new Date(tick).getHours() === 0)).toBe(true);
  });

  it('finds the point at a given time', () => {
    const points = [
      [10, 1],
      [20, 2],
      [20, 3],
      [30, 4],
    ] as const;
    expect(indexAt(points, 5)).toBe(-1);
    expect(indexAt(points, 20)).toBe(2);
    expect(indexAt(points, 25)).toBe(2);
    expect(indexAt(points, 99)).toBe(3);
    expect(indexAt([], 1)).toBe(-1);
  });
});
