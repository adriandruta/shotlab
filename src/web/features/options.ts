import {
  METRIC_TIMEFRAMES,
  type NatrIndicatorId,
  type SortMetricId,
  type VolumeIndicatorId,
} from '../../shared/strategy.ts';
import type { ExitReason } from '../../shared/types.ts';
import type { Option } from '../components/ui.tsx';

export function timeframeLabel(seconds: number): string {
  if (seconds < 60) return `${seconds} sec`;
  if (seconds < 3600) return `${seconds / 60} min`;
  return `${seconds / 3600} h`;
}

export const TIMEFRAMES: Option<number>[] = METRIC_TIMEFRAMES.map((value) => ({
  value,
  label: timeframeLabel(value),
}));

export const SORT_METRICS: Option<SortMetricId>[] = [
  { value: 'absoluteDelta', label: 'Absolute delta' },
  { value: 'relativeDelta', label: 'Relative delta' },
  { value: 'averagePrice', label: 'Average price' },
  { value: 'qav24h', label: 'QAV 24h' },
];

export const VOLUME_INDICATORS: Option<VolumeIndicatorId>[] = [
  { value: 'M1', label: '1 min / 3 h' },
  { value: 'M5', label: '5 min / 9 h' },
  { value: 'H1', label: '1 h / 24 h' },
];

export const NATR_INDICATORS: Option<NatrIndicatorId>[] = [
  { value: 'M1', label: '1 min candles' },
  { value: 'M5', label: '5 min candles' },
  { value: 'M15', label: '15 min candles' },
  { value: 'H1', label: '1 h candles' },
];

const HOUR = 3_600_000;
const PERFORMANCE_HOURS = [0, 0.25, 0.5, 1, 2, 3, 6, 12, 24, 72, 168, 720];
const hoursLabel = (hours: number) => {
  if (hours === 0) return 'Whole test';
  if (hours < 1) return `${hours * 60} min`;
  return hours < 48 ? `${hours} h` : `${hours / 24} days`;
};

/** Keeps an unusual imported value selectable. */
export function performanceWindows(current: number): Option<number>[] {
  const hours = new Set([...PERFORMANCE_HOURS, current / HOUR]);
  return [...hours]
    .sort((a, b) => a - b)
    .map((value) => ({ value: value * HOUR, label: hoursLabel(value) }));
}

export const EXIT_LABELS: Record<ExitReason, string> = {
  takeProfit: 'Take profit',
  stopLoss: 'Stop loss',
  secondStop: 'Second stop',
  liquidation: 'Liquidation',
  open: 'Still open',
};

export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
/** Monday first, as indexes into WEEKDAYS. */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
