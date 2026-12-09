import { DAY, MINUTE, type TimeRange } from '../../shared/types.ts';
import { UserError } from '../errors.ts';

/** Exchanges need a moment until the candle of a finished minute is final. */
const SETTLE_MS = 3000;
const MIN_LENGTH = 5 * MINUTE;

const floorMinute = (time: number) => Math.floor(time / MINUTE) * MINUTE;

/** Turns the requested period into whole, finished minutes. */
export function resolveRange(range: TimeRange, now: number): { from: number; to: number } {
  const latest = floorMinute(now - SETTLE_MS);
  if (range.type === 'last') return { from: latest - range.minutes * MINUTE, to: latest };
  const from = floorMinute(range.from);
  const to = Math.min(floorMinute(range.to), latest);
  if (from >= latest) throw new UserError('The selected period is in the future');
  if (to - from < MIN_LENGTH) {
    throw new UserError('The test must cover at least 5 finished minutes');
  }
  if (now - from > 5 * 365 * DAY) throw new UserError('The selected period is too long ago');
  return { from, to };
}
