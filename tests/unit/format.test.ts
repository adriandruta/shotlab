import { describe, expect, it } from 'vitest';
import {
  bytes,
  compact,
  duration,
  formatMillis,
  formatPeriod,
  fromLocalInput,
  money,
  number,
  percent,
  plural,
  price,
  signed,
  signedMoney,
  signedPercent,
  toLocalInput,
} from '../../src/web/lib/format.ts';

describe('numbers', () => {
  it('groups thousands and uses a real minus sign', () => {
    expect(number(1234567.891)).toBe('1,234,567.89');
    expect(number(-5.5, 1)).toBe('−5.5');
  });

  it('never shows a negative or positive zero', () => {
    expect(number(-0.001)).toBe('0.00');
    expect(signed(0.001)).toBe('0.00');
    expect(signed(-0.001)).toBe('0.00');
    expect(signed(0)).toBe('0.00');
  });

  it('adds a sign to profits and losses', () => {
    expect(signed(2)).toBe('+2.00');
    expect(signed(-2)).toBe('−2.00');
    expect(signedPercent(0.125, 3)).toBe('+0.125%');
    expect(percent(72.13, 1)).toBe('72.1%');
  });

  it('shows more digits of small amounts', () => {
    expect(money(0.0421)).toBe('0.042');
    expect(money(42.126)).toBe('42.13');
    expect(money(0)).toBe('0.00');
    expect(signedMoney(-0.5)).toBe('−0.500');
  });

  it('keeps enough digits of any price', () => {
    expect(price(60123.45)).toBe('60,123.45');
    expect(price(0.00000548)).toBe('0.00000548');
    expect(price(54.91)).toBe('54.91');
    expect(price(0)).toBe('0');
  });

  it('shortens large numbers and file sizes', () => {
    expect(compact(1_530_000)).toBe('1.5M');
    expect(bytes(512)).toBe('512 B');
    expect(bytes(1536)).toBe('1.5 KB');
    expect(bytes(300 * 1024 * 1024)).toBe('300 MB');
  });

  it('counts in singular and plural', () => {
    expect(plural(1, 'trade')).toBe('1 trade');
    expect(plural(2, 'trade')).toBe('2 trades');
    expect(plural(0, 'entry', 'entries')).toBe('0 entries');
  });
});

describe('times', () => {
  it.each([
    [55, '0.06 s'],
    [3500, '3.5 s'],
    [42_300, '42 s'],
    [60_000, '1 min'],
    [127_000, '2 min 7 s'],
    [3_600_000, '1 h'],
    [5_400_000, '1 h 30 min'],
    [86_400_000 * 3, '3 d'],
    [86_400_000 + 60_000, '1 d'],
  ])('writes %i ms as "%s"', (milliseconds, text) => {
    expect(duration(milliseconds)).toBe(text);
  });

  it('converts to the date input and back', () => {
    const time = new Date(2026, 2, 5, 14, 30).getTime();
    expect(toLocalInput(time)).toBe('2026-03-05T14:30');
    expect(fromLocalInput(toLocalInput(time))).toBe(time);
    expect(fromLocalInput('')).toBeNaN();
  });

  it('repeats the date of a period only when it changes', () => {
    const from = new Date(2026, 2, 5, 14, 30).getTime();
    expect(formatPeriod(from, from + 3_600_000)).toBe('5 Mar, 14:30 – 15:30');
    expect(formatPeriod(from, from + 86_400_000)).toBe('5 Mar, 14:30 – 6 Mar, 14:30');
    expect(formatMillis(from + 7)).toBe('14:30:00.007');
  });
});
