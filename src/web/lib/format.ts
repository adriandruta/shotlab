const LOCALE = 'en-GB';

const MINUS = '−';
const withMinus = (text: string) => text.replace('-', MINUS);

const grouped = (digits: number) =>
  new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const cache = new Map<number, Intl.NumberFormat>();

export function number(value: number, digits = 2): string {
  let format = cache.get(digits);
  if (!format) cache.set(digits, (format = grouped(digits)));
  const text = format.format(value);
  // Tiny negative amounts round to "-0.00".
  return withMinus(Number(text.replaceAll(',', '')) === 0 ? text.replace('-', '') : text);
}

export function signed(value: number, digits = 2): string {
  const text = number(value, digits);
  const isZero = Number(text.replaceAll(',', '').replace(MINUS, '-')) === 0;
  return value > 0 && !isZero ? `+${text}` : text;
}

/** Enough digits for small trades without turning large amounts into noise. */
export const moneyDigits = (value: number) => (Math.abs(value) < 1 && value !== 0 ? 3 : 2);
export const money = (value: number) => number(value, moneyDigits(value));
export const signedMoney = (value: number) => signed(value, moneyDigits(value));

export const percent = (value: number, digits = 2) => `${number(value, digits)}%`;
export const signedPercent = (value: number, digits = 2) => `${signed(value, digits)}%`;

export function price(value: number): string {
  if (value === 0) return '0';
  const digits = Math.max(2, 5 - Math.floor(Math.log10(Math.abs(value))));
  return Number(value.toFixed(Math.min(12, digits))).toLocaleString('en-US', {
    maximumFractionDigits: 12,
  });
}

export function compact(value: number): string {
  return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(
    value,
  );
}

export function bytes(value: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${number(value, unit === 0 || value >= 100 ? 0 : 1)} ${units[unit]}`;
}

export function duration(milliseconds: number): string {
  const seconds = milliseconds / 1000;
  if (seconds < 10) return `${number(seconds, seconds < 1 ? 2 : 1)} s`;
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const total = Math.round(seconds);
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const parts = [
    [days, 'd'],
    [hours, 'h'],
    [minutes, 'min'],
    [total % 60, 's'],
  ] as const;
  const first = parts.findIndex(([value]) => value > 0);
  return parts
    .slice(first, first + 2)
    .filter(([value]) => value > 0)
    .map(([value, unit]) => `${value} ${unit}`)
    .join(' ');
}

const dateTime = new Intl.DateTimeFormat(LOCALE, {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});
const dateOnly = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'short' });
const timeOnly = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit' });
const timeSeconds = new Intl.DateTimeFormat(LOCALE, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

export const formatDateTime = (time: number) => dateTime.format(time);
export const formatDate = (time: number) => dateOnly.format(time);
export const formatTime = (time: number) => timeOnly.format(time);
export const formatSeconds = (time: number) => timeSeconds.format(time);
export const formatMillis = (time: number) =>
  `${timeSeconds.format(time)}.${String(time % 1000).padStart(3, '0')}`;

export function formatPeriod(from: number, to: number): string {
  const sameDay = new Date(from).toDateString() === new Date(to).toDateString();
  return `${formatDateTime(from)} – ${sameDay ? formatTime(to) : formatDateTime(to)}`;
}

/** Value for <input type="datetime-local">, which has no time zone and means local time. */
export function toLocalInput(time: number): string {
  const offset = new Date(time).getTimezoneOffset() * 60_000;
  return new Date(time - offset).toISOString().slice(0, 16);
}

export const fromLocalInput = (value: string): number => new Date(value).getTime();

export const plural = (count: number, one: string, many = `${one}s`) =>
  `${number(count, 0)} ${count === 1 ? one : many}`;

/** "A, B and 3 more". */
export function listSymbols(symbols: readonly string[], limit = 8): string {
  const shown = symbols.slice(0, limit).join(', ');
  return symbols.length > limit ? `${shown} and ${symbols.length - limit} more` : shown;
}
