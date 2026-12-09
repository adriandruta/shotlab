import { Empty } from '../components/ui.tsx';
import type { RunRecord } from '../../shared/types.ts';
import { ResultView } from './ResultView.tsx';
import { RunProgressView } from './RunProgress.tsx';

interface TestPageProps {
  run: RunRecord | null;
  /** The address names a test that does not exist (any more). */
  unknown: boolean;
  onCancel: (run: RunRecord) => void;
  onReuse: (run: RunRecord) => void;
  onDelete: (run: RunRecord) => void;
}

export function TestPage({ run, unknown, onCancel, onReuse, onDelete }: TestPageProps) {
  if (unknown) {
    return (
      <Empty title="This test no longer exists">
        <p>Choose another one under History, or run a new one.</p>
      </Empty>
    );
  }
  if (!run) return <Welcome />;
  if (run.status === 'queued' || run.status === 'running') {
    return <RunProgressView run={run} onCancel={onCancel} />;
  }
  if (run.status === 'done') {
    return <ResultView key={run.id} run={run} onReuse={onReuse} onDelete={onDelete} />;
  }
  return (
    <Empty title={run.status === 'cancelled' ? 'The test was cancelled' : 'The test stopped'}>
      <p>{run.error ?? 'What was downloaded so far is kept, so a new start is quicker.'}</p>
    </Empty>
  );
}

const Welcome = () => (
  <section className="welcome">
    <svg viewBox="0 0 640 170" aria-hidden className="welcome-art">
      <path
        className="buffer"
        d="M0 34H250C300 34 300 46 340 46H640V82H340C300 82 300 70 250 70H0Z"
      />
      <path className="order" d="M0 124H250C300 124 300 136 340 136H640" />
      <path
        className="price"
        d="M0 52l26-7 22 12 25-9 24 6 23-10 25 12 23-8 26 9 22-10 25 8 24 3 22 8 25-5 18 5 16 78 16-61 22-14 26 10 23-9 25 8 24-10 23 8 26-6 25 9 24-8 34 5"
      />
      <circle className="fill" cx="344" cy="136" r="6" />
      <circle className="exit" cx="360" cy="84" r="6" />
    </svg>
    <h1>Test your shots before they go live</h1>
    <p>
      ShotLab replays real trades from the exchange against your MoonTrader settings. Set them on
      the left or import an algorithm, choose a period, then press <b>Run test</b>.
    </p>
  </section>
);
