import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { SimTrade, TickWindow } from '../../shared/types.ts';
import { TimeChart, type Marker, type Series } from '../charts/TimeChart.tsx';
import { Button, Dialog, Empty, Profit } from '../components/ui.tsx';
import { api, messageOf } from '../lib/api.ts';
import {
  duration,
  formatDateTime,
  formatMillis,
  money,
  number,
  price,
  signedMoney,
  signedPercent,
} from '../lib/format.ts';
import { EXIT_LABELS } from './options.ts';

interface TradeDialogProps {
  runId: string;
  trades: readonly SimTrade[];
  trade: SimTrade;
  currency: string;
  onSelect: (trade: SimTrade) => void;
  onClose: () => void;
}

export function TradeDialog(props: TradeDialogProps) {
  const { runId, trades, trade, currency, onSelect, onClose } = props;
  const position = trades.indexOf(trade);
  const previous = trades[position - 1];
  const next = trades[position + 1];
  return (
    <Dialog
      wide
      title={`${trade.symbol}, ${trade.side === 'buy' ? 'bought' : 'sold'} ${formatDateTime(trade.entryTime)}`}
      onClose={onClose}
      footer={
        <>
          <Button
            icon={<ChevronLeft size={15} aria-hidden />}
            disabled={!previous}
            onClick={() => previous && onSelect(previous)}
          >
            Previous
          </Button>
          <span className="muted">
            Trade {position + 1} of {trades.length}
          </span>
          <Button disabled={!next} onClick={() => next && onSelect(next)}>
            Next
            <ChevronRight size={15} aria-hidden />
          </Button>
        </>
      }
    >
      <TradeChart key={trade.id} runId={runId} trade={trade} />
      <dl className="facts facts-dense">
        <Fact label="Net profit">
          <Profit value={trade.netPnl} text={`${signedMoney(trade.netPnl)} ${currency}`} />
        </Fact>
        <Fact label="Net %">
          <Profit value={trade.netPercent} text={signedPercent(trade.netPercent, 3)} />
        </Fact>
        <Fact label="Ended by">{EXIT_LABELS[trade.exitReason]}</Fact>
        <Fact label="Held">{duration(trade.exitTime - trade.entryTime)}</Fact>
        <Fact label="Entry">
          {price(trade.entryPrice)} <small>{formatMillis(trade.entryTime)}</small>
        </Fact>
        <Fact label="Exit">
          {price(trade.exitPrice)} <small>{formatMillis(trade.exitTime)}</small>
        </Fact>
        <Fact label="Size">
          {money(trade.notional)} {currency}{' '}
          <small>
            {number(trade.qty, 8).replace(/\.?0+$/, '')} {trade.symbol.replace(currency, '')}
          </small>
        </Fact>
        <Fact label="Fees and funding">
          {money(trade.fees)} {trade.funding !== 0 && <small>{signedMoney(-trade.funding)}</small>}
        </Fact>
        <Fact label="Best move">{signedPercent(trade.bestPercent)}</Fact>
        <Fact label="Worst move">{signedPercent(trade.worstPercent)}</Fact>
      </dl>
    </Dialog>
  );
}

const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <div>
    <dt>{label}</dt>
    <dd className="num">{children}</dd>
  </div>
);

function TradeChart({ runId, trade }: { runId: string; trade: SimTrade }) {
  const [ticks, setTicks] = useState<TickWindow | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    api.ticks(runId, trade.id).then(
      (value) => current && setTicks(value),
      (problem: unknown) => current && setError(messageOf(problem)),
    );
    return () => {
      current = false;
    };
  }, [runId, trade.id]);

  const series = useMemo(() => (ticks ? buildSeries(trade, ticks) : []), [trade, ticks]);
  const markers: Marker[] = [
    { time: trade.entryTime, value: trade.entryPrice, label: 'Entry', tone: 'entry' },
    {
      time: trade.exitTime,
      value: trade.exitPrice,
      label: 'Exit',
      tone: trade.netPnl > 0 ? 'gain' : 'loss',
    },
  ];

  if (error) return <Empty title="The chart could not be loaded">{<p>{error}</p>}</Empty>;
  if (!ticks) return <div className="skeleton skeleton-chart" aria-label="Loading the chart" />;
  if (ticks.time.length === 0) return <Empty title="No trades are stored for this time" />;
  return (
    <figure className="trade-chart">
      <figcaption className="legend">
        <span>
          <i className="key tone-main" /> Price
        </span>
        {trade.takeProfitPath.length > 0 && (
          <span>
            <i className="key tone-gain" data-pattern="dashed" /> Take profit
          </span>
        )}
        {trade.stopPath.length > 0 && (
          <span>
            <i className="key tone-loss" data-pattern="dotted" /> Stop
          </span>
        )}
        <span>
          <i className="key key-dot tone-entry" /> Entry
        </span>
        <span>
          <i className={`key key-dot tone-${trade.netPnl > 0 ? 'gain' : 'loss'}`} /> Exit
        </span>
        <small>Drag across the chart to zoom in.</small>
      </figcaption>
      <TimeChart
        label={`Price of ${trade.symbol} around the trade`}
        height={340}
        domain={[ticks.time[0]!, Math.max(ticks.time.at(-1)!, trade.exitTime)]}
        series={series}
        markers={markers}
        formatValue={price}
        zoomable
      />
    </figure>
  );
}

function buildSeries(trade: SimTrade, ticks: TickWindow): Series[] {
  const until = (path: [number, number][]): [number, number][] => {
    const last = path.at(-1);
    return last ? [...path, [Math.max(trade.exitTime, last[0]), last[1]]] : [];
  };
  return [
    {
      label: 'Take profit',
      tone: 'gain' as const,
      points: until(trade.takeProfitPath),
      step: true,
      pattern: 'dashed' as const,
    },
    {
      label: 'Stop',
      tone: 'loss' as const,
      points: until(trade.stopPath),
      step: true,
      pattern: 'dotted' as const,
    },
    {
      label: 'Price',
      tone: 'main' as const,
      points: ticks.time.map((time, i) => [time, ticks.price[i]!] as const),
    },
  ].filter((item) => item.points.length > 0);
}
