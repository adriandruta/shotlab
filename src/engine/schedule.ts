import type { Strategy } from '../shared/strategy.ts';
import { DAY, MINUTE } from '../shared/types.ts';

type WorkingHours = Strategy['workingHours'];

function secondsOfDay(value: string): number {
  const [hours = 0, minutes = 0, seconds = 0] = value.split(':').map(Number);
  return hours * 3600 + minutes * 60 + seconds;
}

/** Intervals whose end is not after their start run past midnight (22:00 - 02:00). */
function covers(
  intervals: { from: string; to: string }[],
  second: number,
  carry: boolean,
): boolean {
  return intervals.some(({ from, to }) => {
    const start = secondsOfDay(from);
    const end = secondsOfDay(to);
    if (start < end) return !carry && second >= start && second < end;
    return carry ? second < end : second >= start;
  });
}

export function isWorkingTime(hours: WorkingHours, time: number): boolean {
  if (!hours.enabled) return true;
  const local = time + hours.utcOffsetMinutes * MINUTE;
  const second = Math.floor((((local % DAY) + DAY) % DAY) / 1000);
  // 1970-01-01 was a Thursday (4).
  const weekday = (((Math.floor(local / DAY) + 4) % 7) + 7) % 7;
  const yesterday = (weekday + 6) % 7;
  const intervalsFor = (day: number) => {
    if (!hours.days.includes(day)) return [];
    return hours.type === 'daily' ? (hours.daily[day] ?? []) : hours.weekly;
  };
  return (
    covers(intervalsFor(weekday), second, false) || covers(intervalsFor(yesterday), second, true)
  );
}
