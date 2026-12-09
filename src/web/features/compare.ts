import type { RunRecord } from '../../shared/types.ts';

export interface Difference {
  path: string;
  label: string;
  values: string[];
}

const NAMES: Record<string, string> = {
  strategy: '',
  qav: 'QAV',
  natr: 'NATR',
  symbolDelta: 'Symbol delta',
  otherDelta: 'Other symbols delta',
  volumeSpike: 'Volume spikes',
  shot: 'Shot',
  execution: 'Account',
  smartDownload: 'Fast mode',
  min: 'from',
  max: 'to',
  filters: '',
  sorts: 'sorting',
};

/** "takeProfit.autoPriceDown.timer" becomes "Take profit, auto price down, timer". */
export function pathLabel(path: string): string {
  const words = path
    .split('.')
    .map((part) =>
      /^\d+$/.test(part)
        ? String(Number(part) + 1)
        : (NAMES[part] ?? part.replace(/([A-Z])/g, ' $1').toLowerCase()),
    )
    .filter(Boolean)
    .join(', ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function show(value: unknown): string {
  if (value === undefined) return '–';
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (Array.isArray(value)) {
    if (value.length === 0) return 'None';
    const text = value.slice(0, 4).join(', ');
    return value.length > 4 ? `${text} and ${value.length - 4} more` : text;
  }
  if (typeof value === 'number') return String(Number(value.toPrecision(8)));
  return String(value);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** Flattens settings to one entry per value; plain lists stay together. */
function flatten(value: unknown, path: string, into: Map<string, unknown>): void {
  if (Array.isArray(value) && !value.some(isRecord)) {
    into.set(path, value);
  } else if (isRecord(value)) {
    // What is switched off has no effect, so its details do not count as a difference.
    if (value['enabled'] === false) {
      into.set(`${path}.enabled`, false);
      return;
    }
    for (const [key, item] of Object.entries(value)) {
      flatten(item, path ? `${path}.${key}` : key, into);
    }
  } else {
    into.set(path, value);
  }
}

/** Settings in which the tests differ; name and period are shown elsewhere. */
export function settingDifferences(runs: readonly RunRecord[]): Difference[] {
  const flat = runs.map(({ request }) => {
    const values = new Map<string, unknown>();
    const { strategy, exchange, execution, smartDownload } = request;
    flatten({ exchange, strategy, execution, smartDownload }, '', values);
    values.delete('strategy.general.name');
    return values;
  });
  const paths = new Set(flat.flatMap((values) => [...values.keys()]));
  return [...paths].flatMap((path) => {
    const raw = flat.map((values) => values.get(path));
    if (new Set(raw.map((value) => JSON.stringify(value))).size <= 1) return [];
    return [{ path, label: pathLabel(path), values: raw.map(show) }];
  });
}
