import { useId, useMemo, useRef, useState, type PointerEvent } from 'react';
import { Button } from '../components/ui.tsx';
import { formatDate, formatMillis, formatSeconds, formatTime } from '../lib/format.ts';
import { useWidth } from '../lib/hooks.ts';
import { indexAt, linearScale, timeTicks, valueTicks, type Domain } from './scale.ts';

export type Tone = 'main' | 'gain' | 'loss' | 'entry' | 'real';

export interface Series {
  label: string;
  tone: Tone;
  /** [time, value], sorted by time. */
  points: readonly (readonly [number, number])[];
  /** Holds each value until the next one; otherwise points are joined directly. */
  step?: boolean;
  area?: boolean;
  /** Tells lines apart without relying on their colour. */
  pattern?: 'dashed' | 'dotted';
}

export interface Marker {
  time: number;
  value: number;
  label: string;
  tone: Tone;
  /** Squares tell real trades apart from simulated ones without relying on colour. */
  shape?: 'circle' | 'square';
}

interface TimeChartProps {
  label: string;
  height: number;
  domain: Domain;
  series: Series[];
  markers?: Marker[];
  formatValue: (value: number) => string;
  /** Always keep this value in view, e.g. 0 for profit. */
  baseline?: number;
  zoomable?: boolean;
}

const MARGIN = { top: 12, right: 12, bottom: 26, left: 8 };
const LABEL_WIDTH = 7.1;
const MIN_DRAG = 8;
const MIN_SPAN = 200;

function timeLabel(time: number, step: number): string {
  const at = new Date(time);
  const midnight = at.getHours() === 0 && at.getMinutes() === 0 && at.getSeconds() === 0;
  if (step >= 86_400_000 || (midnight && step >= 60_000)) return formatDate(time);
  if (step >= 60_000) return formatTime(time);
  return step >= 1000 ? formatSeconds(time) : formatMillis(time).slice(3, -2);
}

export function TimeChart(props: TimeChartProps) {
  const { label, height, domain, series, markers = [], formatValue, baseline, zoomable } = props;
  const [container, width] = useWidth();
  const clipId = useId();
  const [zoom, setZoom] = useState<Domain | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [drag, setDrag] = useState<[number, number] | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [from, to] = zoom ?? domain;

  const values = useMemo(
    () => visibleRange(series, markers, [from, to], baseline),
    [series, markers, from, to, baseline],
  );
  const ticksY = valueTicks(values, Math.max(2, Math.floor(height / 56)));
  const axisWidth = Math.ceil(
    Math.max(0, ...ticksY.map((tick) => formatValue(tick).length)) * LABEL_WIDTH + 8,
  );
  const left = MARGIN.left;
  const right = Math.max(left + 10, width - MARGIN.right - axisWidth);
  const bottom = height - MARGIN.bottom;
  const x = linearScale([from, to], [left, right]);
  const y = linearScale(values, [bottom, MARGIN.top]);
  const { ticks: ticksX, step } = timeTicks(
    [from, to],
    Math.max(2, Math.floor((right - left) / 90)),
  );

  const pointerX = (event: PointerEvent) => {
    const box = svg.current!.getBoundingClientRect();
    return Math.min(right, Math.max(left, event.clientX - box.left));
  };

  const finishDrag = () => {
    if (drag && Math.abs(drag[1] - drag[0]) >= MIN_DRAG) {
      const next: Domain = [x.invert(Math.min(...drag)), x.invert(Math.max(...drag))];
      if (next[1] - next[0] >= MIN_SPAN) setZoom(next);
    }
    setDrag(null);
  };

  const readout = hover === null ? null : readValues(series, hover);
  const hoverX = hover === null ? 0 : x(hover);

  return (
    <div className="chart" ref={container} style={{ height }}>
      {width > 0 && (
        <svg
          ref={svg}
          width={width}
          height={height}
          role="img"
          aria-label={label}
          data-zoomable={zoomable}
          onPointerMove={(event) => {
            const at = pointerX(event);
            setHover(x.invert(at));
            if (drag) setDrag([drag[0], at]);
          }}
          onPointerLeave={() => setHover(null)}
          onPointerDown={(event) => {
            if (!zoomable || event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            setDrag([pointerX(event), pointerX(event)]);
          }}
          onPointerUp={finishDrag}
          onPointerCancel={() => setDrag(null)}
        >
          <clipPath id={clipId}>
            <rect x={left} y={0} width={right - left} height={bottom + 1} />
          </clipPath>
          <g className="grid-lines">
            {ticksY.map((tick) => (
              <g key={tick}>
                <line
                  x1={left}
                  x2={right}
                  y1={y(tick)}
                  y2={y(tick)}
                  data-zero={tick === baseline}
                />
                <text x={right + 8} y={y(tick)} dy="0.32em">
                  {formatValue(tick)}
                </text>
              </g>
            ))}
            {ticksX.map((tick) => (
              <text
                key={tick}
                x={Math.min(Math.max(x(tick), left + 18), right - 18)}
                y={height - 8}
                textAnchor="middle"
              >
                {timeLabel(tick, step)}
              </text>
            ))}
          </g>
          <g clipPath={`url(#${clipId})`}>
            {series.map((item) => {
              const path = linePath(item, x, y, [from, to]);
              if (!path) return null;
              const floor = y(Math.min(values[1], Math.max(values[0], baseline ?? values[0])));
              return (
                <g key={item.label} className={`tone-${item.tone}`}>
                  {item.area && <path className="area" d={`${path.d}V${floor}H${path.startX}Z`} />}
                  <path className="line" d={path.d} data-pattern={item.pattern} />
                </g>
              );
            })}
            {hover !== null && !drag && (
              <line className="crosshair" x1={hoverX} x2={hoverX} y1={MARGIN.top} y2={bottom} />
            )}
            {markers.map((marker) => (
              <g key={marker.label} className={`tone-${marker.tone}`}>
                {marker.shape === 'square' ? (
                  <rect
                    className="marker"
                    x={x(marker.time) - 5}
                    y={y(marker.value) - 5}
                    width={10}
                    height={10}
                    rx={1.5}
                  />
                ) : (
                  <circle className="marker" cx={x(marker.time)} cy={y(marker.value)} r={5} />
                )}
              </g>
            ))}
            {readout?.map(
              (item) =>
                !drag && (
                  <circle
                    key={item.label}
                    className={`dot tone-${item.tone}`}
                    cx={hoverX}
                    cy={y(item.value)}
                    r={4}
                  />
                ),
            )}
            {drag && (
              <rect
                className="selection"
                x={Math.min(...drag)}
                y={MARGIN.top}
                width={Math.abs(drag[1] - drag[0])}
                height={bottom - MARGIN.top}
              />
            )}
          </g>
        </svg>
      )}
      {hover !== null && !drag && readout && readout.length > 0 && (
        <div
          className="chart-tip"
          style={hoverX > width / 2 ? { right: width - hoverX + 14 } : { left: hoverX + 14 }}
        >
          <time>
            {to - from < 3_600_000 * 3 ? formatMillis(Math.round(hover)) : formatTip(hover)}
          </time>
          {readout.map((item) => (
            <span key={item.label}>
              <i className={`key tone-${item.tone}`} data-pattern={item.pattern} />
              {item.label}
              <b className="num">{formatValue(item.value)}</b>
            </span>
          ))}
        </div>
      )}
      {zoom && (
        <Button size="small" className="chart-reset" onClick={() => setZoom(null)}>
          Show all
        </Button>
      )}
    </div>
  );
}

const formatTip = (time: number) => `${formatDate(time)}, ${formatSeconds(time)}`;

/** The value of every series at `time`; a series that has already ended shows nothing. */
function readValues(series: Series[], time: number) {
  return series.flatMap(({ label, tone, pattern, points }) => {
    const index = indexAt(points, time);
    const point = points[index];
    const ended = index === points.length - 1 && point !== undefined && time > point[0] + 1;
    return point && !ended ? [{ label, tone, pattern, value: point[1] }] : [];
  });
}

function visibleRange(
  series: Series[],
  markers: Marker[],
  [from, to]: Domain,
  baseline: number | undefined,
): Domain {
  let min = baseline ?? Infinity;
  let max = baseline ?? -Infinity;
  const include = (value: number) => {
    if (value < min) min = value;
    if (value > max) max = value;
  };
  for (const { points } of series) {
    // One point on either side, because its line enters the visible part.
    const first = Math.max(0, indexAt(points, from));
    const last = Math.min(points.length - 1, indexAt(points, to) + 1);
    for (let i = first; i <= last; i++) include(points[i]![1]);
  }
  for (const marker of markers) if (marker.time >= from && marker.time <= to) include(marker.value);
  if (!Number.isFinite(min)) return [0, 1];
  const padding = (max - min) * 0.06 || Math.abs(max) * 0.001 || 1;
  return [min - padding, max + padding];
}

function linePath(
  { points, step }: Series,
  x: (value: number) => number,
  y: (value: number) => number,
  [from, to]: Domain,
): { d: string; startX: number } | null {
  const first = Math.max(0, indexAt(points, from));
  const last = Math.min(points.length - 1, indexAt(points, to) + 1);
  if (first > last) return null;
  const round = (value: number) => Math.round(value * 10) / 10;
  const startX = round(x(points[first]![0]));
  let d = `M${startX},${round(y(points[first]![1]))}`;
  for (let i = first + 1; i <= last; i++) {
    const [time, value] = points[i]!;
    d += step ? `H${round(x(time))}V${round(y(value))}` : `L${round(x(time))},${round(y(value))}`;
  }
  return { d, startX };
}
