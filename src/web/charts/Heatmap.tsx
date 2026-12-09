import { useState } from 'react';

export interface HeatCell {
  x: number;
  y: number;
  value: number;
  /** Shown in the tooltip under the value. */
  note: string;
}

interface HeatmapProps {
  label: string;
  xLabel: string;
  yLabel: string;
  xValues: number[];
  yValues: number[];
  cells: HeatCell[];
  /** Values above it are blue, below it red, at it gray. */
  midpoint: number;
  formatValue: (value: number) => string;
  formatX: (value: number) => string;
  formatY: (value: number) => string;
  /** The cell to outline, e.g. the best variant. */
  marked?: { x: number; y: number } | null;
  onSelect?: (cell: HeatCell) => void;
}

/** Steps per arm; a few distinct shades read better than a smooth ramp. */
const STEPS = 5;

/** Which shade a value gets: negative = red arm, positive = blue arm, 0 = midpoint. */
export function shadeOf(value: number, midpoint: number, low: number, high: number): number {
  if (value > midpoint && high > midpoint) {
    return Math.max(1, Math.ceil(((value - midpoint) / (high - midpoint)) * STEPS));
  }
  if (value < midpoint && low < midpoint) {
    return -Math.max(1, Math.ceil(((midpoint - value) / (midpoint - low)) * STEPS));
  }
  return 0;
}

const fill = (shade: number) =>
  shade === 0
    ? 'var(--heat-mid)'
    : `color-mix(in oklab, var(${shade > 0 ? '--heat-high' : '--heat-low'}) ${
        30 + (Math.abs(shade) - 1) * 17.5
      }%, var(--heat-mid))`;

export function Heatmap(props: HeatmapProps) {
  const { xValues, yValues, cells, midpoint, formatValue, marked, onSelect } = props;
  const [active, setActive] = useState<HeatCell | null>(null);
  const byKey = new Map(cells.map((cell) => [`${cell.x}|${cell.y}`, cell]));
  const values = cells.map((cell) => cell.value);
  const low = Math.min(midpoint, ...values);
  const high = Math.max(midpoint, ...values);
  // Highest value at the top, like every other chart.
  const rows = [...yValues].reverse();

  return (
    <figure className="heatmap" aria-label={props.label}>
      <div className="heat-body">
        <span className="heat-y-title">{props.yLabel}</span>
        <div
          className="heat-grid"
          style={{ gridTemplateColumns: `auto repeat(${xValues.length}, minmax(14px, 1fr))` }}
          onMouseLeave={() => setActive(null)}
        >
          {rows.map((y) => (
            <div key={y} className="heat-row">
              <span className="heat-tick heat-tick-y num">{props.formatY(y)}</span>
              {xValues.map((x) => {
                const cell = byKey.get(`${x}|${y}`);
                const position = `${props.xLabel} ${props.formatX(x)}, ${props.yLabel} ${props.formatY(y)}`;
                if (!cell) {
                  return (
                    <span
                      key={x}
                      className="heat-cell heat-empty"
                      title={`${position}: not tried`}
                    />
                  );
                }
                const isMarked = marked?.x === x && marked.y === y;
                return (
                  <button
                    key={x}
                    type="button"
                    className="heat-cell"
                    data-marked={isMarked || undefined}
                    style={{ background: fill(shadeOf(cell.value, midpoint, low, high)) }}
                    aria-label={`${position}: ${formatValue(cell.value)}, ${cell.note}`}
                    onMouseEnter={() => setActive(cell)}
                    onFocus={() => setActive(cell)}
                    onBlur={() => setActive(null)}
                    onClick={() => onSelect?.(cell)}
                  />
                );
              })}
            </div>
          ))}
          <div className="heat-row heat-x" aria-hidden>
            <span />
            {xValues.map((x, index) => (
              <span key={x} className="heat-tick num">
                {labelEvery(xValues.length, index) ? props.formatX(x) : ''}
              </span>
            ))}
          </div>
        </div>
      </div>
      <figcaption>
        <span className="heat-x-title">{props.xLabel}</span>
        <span className="heat-legend" aria-hidden>
          <span className="num">{formatValue(low)}</span>
          <span className="heat-ramp">
            {Array.from({ length: STEPS * 2 + 1 }, (_, i) => (
              <i key={i} style={{ background: fill(i - STEPS) }} />
            ))}
          </span>
          <span className="num">{formatValue(high)}</span>
        </span>
        <output className="heat-readout" aria-live="polite">
          {active
            ? `${props.xLabel} ${props.formatX(active.x)} · ${props.yLabel} ${props.formatY(active.y)}: ${formatValue(active.value)}, ${active.note}`
            : 'Point at a cell for its result; click it to see that variant.'}
        </output>
      </figcaption>
    </figure>
  );
}

/** Long axes label every second or fifth value, so that the numbers do not collide. */
function labelEvery(count: number, index: number): boolean {
  const every = count > 24 ? 5 : count > 12 ? 2 : 1;
  return index % every === 0 || index === count - 1;
}
