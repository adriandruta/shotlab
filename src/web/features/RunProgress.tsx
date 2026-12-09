import { Square } from 'lucide-react';
import { EXCHANGES, type RunRecord } from '../../shared/types.ts';
import { Button } from '../components/ui.tsx';
import { duration, formatPeriod } from '../lib/format.ts';
import { useNow } from '../lib/hooks.ts';

const STEPS = [
  'Loading markets',
  'Loading candles',
  'Loading market details',
  'Loading trades',
  'Simulating',
];
const SLOW_AFTER_MS = 45_000;

interface RunProgressProps {
  run: RunRecord;
  onCancel: (run: RunRecord) => void;
}

export function RunProgressView({ run, onCancel }: RunProgressProps) {
  const now = useNow(true);
  const { progress, request } = run;
  const elapsed = Math.max(0, now - run.createdAt);
  const queued = run.status === 'queued';
  const step = STEPS.indexOf(progress.stage);
  const percent = Math.round(progress.fraction * 100);
  return (
    <article className="panel running" aria-live="polite">
      <header>
        <div>
          <h1>
            {queued ? 'Waiting for the running test' : `Testing ${request.strategy.general.name}`}
          </h1>
          <p>
            {EXCHANGES[request.exchange].label}, {formatPeriod(run.from, run.to)}
          </p>
        </div>
        <Button icon={<Square size={13} aria-hidden />} onClick={() => onCancel(run)}>
          Cancel
        </Button>
      </header>
      <div
        className="progress"
        role="progressbar"
        aria-label="Progress"
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <i style={{ width: `${percent}%` }} />
      </div>
      {!queued && (
        <ol className="steps">
          {STEPS.map((name, index) => (
            <li key={name} data-state={index < step ? 'done' : index === step ? 'now' : 'next'}>
              {name}
              {index === step && progress.detail && (
                <small>
                  {progress.detail}
                  {progress.remainingMs !== undefined &&
                    `, about ${duration(Math.max(1000, progress.remainingMs))} left`}
                </small>
              )}
            </li>
          ))}
        </ol>
      )}
      <p className="note">
        {duration(Math.floor(elapsed / 1000) * 1000 || 1000)} so far.
        {progress.stage === 'Loading trades' &&
          elapsed > SLOW_AFTER_MS &&
          ' Exchanges limit how fast trades can be downloaded. Everything is kept, so the next test of this period starts right away.'}
      </p>
    </article>
  );
}
